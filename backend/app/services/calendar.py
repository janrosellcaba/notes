"""Read-only Google Calendar: OAuth tokens, calendar list and events.

Tokens never leave the server. Each Google account keeps its own tokens;
events are fetched live from the active calendars and merged.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote, urlencode
from uuid import uuid4

import httpx

from app.config import Settings
from app.db import Database
from app.errors import AppError
from app.services import format_utc, utc_now

log = logging.getLogger(__name__)

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
API = "https://www.googleapis.com/calendar/v3"
SCOPES = "openid email https://www.googleapis.com/auth/calendar.readonly"
REFRESH_SKEW = timedelta(seconds=60)
MAX_RANGE = timedelta(days=62)
DEFAULT_COLOR = "#4285F4"


class CalendarAuthError(Exception):
    """The account's grant is gone; the user must connect it again."""


def authorize_url(settings: Settings, state: str) -> str:
    params = {
        "client_id": settings.google_client_id.strip(),
        "redirect_uri": settings.google_callback_url,
        "response_type": "code",
        "scope": SCOPES,
        "access_type": "offline",
        # Always ask, so Google always returns a refresh token.
        "prompt": "consent select_account",
        "include_granted_scopes": "true",
        "state": state,
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def _expiry(expires_in: Any) -> str:
    seconds = int(expires_in) if isinstance(expires_in, (int, float, str)) and str(expires_in).isdigit() else 3600
    return format_utc(datetime.now(UTC) + timedelta(seconds=seconds))


async def _token_request(http: httpx.AsyncClient, data: dict[str, str]) -> dict[str, Any]:
    response = await http.post(TOKEN_URL, data=data)
    if response.status_code in (400, 401):
        raise CalendarAuthError(response.json().get("error", "invalid_grant"))
    response.raise_for_status()
    return response.json()


async def connect_account(
    db: Database, http: httpx.AsyncClient, settings: Settings, user_id: str, code: str
) -> str:
    """Exchange the OAuth code, store the account and its calendar list. Returns the email."""
    tokens = await _token_request(
        http,
        {
            "code": code,
            "client_id": settings.google_client_id.strip(),
            "client_secret": settings.google_client_secret.strip(),
            "redirect_uri": settings.google_callback_url,
            "grant_type": "authorization_code",
        },
    )
    access_token = str(tokens.get("access_token") or "")
    refresh_token = str(tokens.get("refresh_token") or "")
    if not access_token or not refresh_token:
        raise AppError(502, "Google did not return the tokens", "calendar_tokens")
    profile = await http.get(USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"})
    profile.raise_for_status()
    email = str(profile.json().get("email") or "").strip().lower()
    if not email:
        raise AppError(502, "Google did not return the account email", "calendar_email")

    now = utc_now()
    existing = await db.fetchone(
        "SELECT id FROM calendar_accounts WHERE user_id = ? AND provider = 'google' AND email = ?",
        (user_id, email),
    )
    account_id = str(existing["id"]) if existing is not None else str(uuid4())
    if existing is None:
        await db.execute(
            """
            INSERT INTO calendar_accounts
              (id, user_id, provider, email, access_token, refresh_token, expires_at, error, created_at, updated_at)
            VALUES (?, ?, 'google', ?, ?, ?, ?, NULL, ?, ?)
            """,
            (account_id, user_id, email, access_token, refresh_token, _expiry(tokens.get("expires_in")), now, now),
        )
    else:
        await db.execute(
            """
            UPDATE calendar_accounts
            SET access_token = ?, refresh_token = ?, expires_at = ?, error = NULL, updated_at = ?
            WHERE id = ?
            """,
            (access_token, refresh_token, _expiry(tokens.get("expires_in")), now, account_id),
        )
    await sync_sources(db, http, settings, user_id, account_id)
    return email


async def _account(db: Database, user_id: str, account_id: str) -> Any:
    row = await db.fetchone(
        "SELECT * FROM calendar_accounts WHERE id = ? AND user_id = ?",
        (account_id, user_id),
    )
    if row is None:
        raise AppError(404, "Calendar account not found", "not_found")
    return row


async def _access_token(db: Database, http: httpx.AsyncClient, settings: Settings, account: Any) -> str:
    expires_at = str(account["expires_at"])
    if expires_at > format_utc(datetime.now(UTC) + REFRESH_SKEW):
        return str(account["access_token"])
    try:
        tokens = await _token_request(
            http,
            {
                "client_id": settings.google_client_id.strip(),
                "client_secret": settings.google_client_secret.strip(),
                "refresh_token": str(account["refresh_token"]),
                "grant_type": "refresh_token",
            },
        )
    except CalendarAuthError as exc:
        await db.execute(
            "UPDATE calendar_accounts SET error = ?, updated_at = ? WHERE id = ?",
            ("reconnect", utc_now(), account["id"]),
        )
        raise CalendarAuthError(str(account["email"])) from exc
    access_token = str(tokens["access_token"])
    refresh_token = str(tokens.get("refresh_token") or account["refresh_token"])
    await db.execute(
        """
        UPDATE calendar_accounts
        SET access_token = ?, refresh_token = ?, expires_at = ?, error = NULL, updated_at = ?
        WHERE id = ?
        """,
        (access_token, refresh_token, _expiry(tokens.get("expires_in")), utc_now(), account["id"]),
    )
    return access_token


async def sync_sources(
    db: Database, http: httpx.AsyncClient, settings: Settings, user_id: str, account_id: str
) -> None:
    """Mirror the account's calendar list. New calendars start active if Google shows them."""
    account = await _account(db, user_id, account_id)
    token = await _access_token(db, http, settings, account)
    response = await http.get(
        f"{API}/users/me/calendarList",
        params={"minAccessRole": "reader", "maxResults": "250"},
        headers={"Authorization": f"Bearer {token}"},
    )
    response.raise_for_status()
    remote = response.json().get("items", [])
    seen: list[str] = []
    async with db.transaction() as tx:
        for entry in remote:
            remote_id = str(entry.get("id") or "")
            if not remote_id:
                continue
            seen.append(remote_id)
            name = str(entry.get("summaryOverride") or entry.get("summary") or remote_id)
            color = str(entry.get("backgroundColor") or DEFAULT_COLOR)
            active = 1 if entry.get("primary") or entry.get("selected") else 0
            await tx.execute(
                """
                INSERT INTO calendar_sources (id, account_id, remote_id, name, color, active)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (account_id, remote_id) DO UPDATE SET name = excluded.name, color = excluded.color
                """,
                (str(uuid4()), account_id, remote_id, name, color, active),
            )
        marks = ", ".join("?" for _ in seen) or "''"
        await tx.execute(
            f"DELETE FROM calendar_sources WHERE account_id = ? AND remote_id NOT IN ({marks})",
            (account_id, *seen),
        )


async def list_accounts(db: Database, user_id: str) -> list[dict[str, Any]]:
    accounts = await db.fetchall(
        "SELECT id, provider, email, error FROM calendar_accounts WHERE user_id = ? ORDER BY email",
        (user_id,),
    )
    sources = await db.fetchall(
        """
        SELECT s.id, s.account_id, s.name, s.color, s.active
        FROM calendar_sources s JOIN calendar_accounts a ON a.id = s.account_id
        WHERE a.user_id = ?
        ORDER BY s.name COLLATE NOCASE
        """,
        (user_id,),
    )
    return [
        {
            "id": account["id"],
            "provider": account["provider"],
            "email": account["email"],
            "needs_reconnect": account["error"] is not None,
            "sources": [
                {"id": s["id"], "name": s["name"], "color": s["color"], "active": bool(s["active"])}
                for s in sources
                if s["account_id"] == account["id"]
            ],
        }
        for account in accounts
    ]


async def set_source_active(db: Database, user_id: str, source_id: str, active: bool) -> None:
    row = await db.fetchone(
        """
        SELECT s.id FROM calendar_sources s JOIN calendar_accounts a ON a.id = s.account_id
        WHERE s.id = ? AND a.user_id = ?
        """,
        (source_id, user_id),
    )
    if row is None:
        raise AppError(404, "Calendar not found", "not_found")
    await db.execute("UPDATE calendar_sources SET active = ? WHERE id = ?", (1 if active else 0, source_id))


async def disconnect(db: Database, http: httpx.AsyncClient, user_id: str, account_id: str) -> None:
    account = await _account(db, user_id, account_id)
    try:
        await http.post(REVOKE_URL, data={"token": str(account["refresh_token"])})
    except httpx.HTTPError:
        log.warning("Google token revoke failed; deleting the account anyway")
    await db.execute("DELETE FROM calendar_accounts WHERE id = ?", (account_id,))


def _parse_instant(value: str, field: str) -> datetime:
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise AppError(422, f"{field} must be an ISO-8601 instant", "bad_range") from exc
    if moment.tzinfo is None:
        raise AppError(422, f"{field} needs a time zone offset", "bad_range")
    return moment


def _declined(event: dict[str, Any]) -> bool:
    return any(
        attendee.get("self") and attendee.get("responseStatus") == "declined"
        for attendee in event.get("attendees", [])
    )


def _map_event(event: dict[str, Any], source: Any, email: str) -> dict[str, Any] | None:
    if event.get("status") == "cancelled" or _declined(event):
        return None
    start = event.get("start", {})
    end = event.get("end", {})
    all_day = "date" in start and "dateTime" not in start
    begins = start.get("date") if all_day else start.get("dateTime")
    if not begins:
        return None
    ends = (end.get("date") if all_day else end.get("dateTime")) or begins
    return {
        "id": f"{source['id']}:{event.get('id')}",
        "title": str(event.get("summary") or "").strip(),
        "start": begins,
        "end": ends,
        "all_day": all_day,
        "location": event.get("location"),
        "url": event.get("htmlLink"),
        "calendar": source["name"],
        "color": source["color"],
        "account": email,
    }


async def _source_events(
    http: httpx.AsyncClient, token: str, source: Any, email: str, start: datetime, end: datetime
) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []
    page: str | None = None
    while True:
        params = {
            "timeMin": start.isoformat(),
            "timeMax": end.isoformat(),
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": "250",
        }
        if page:
            params["pageToken"] = page
        response = await http.get(
            f"{API}/calendars/{quote(str(source['remote_id']), safe='')}/events",
            params=params,
            headers={"Authorization": f"Bearer {token}"},
        )
        response.raise_for_status()
        body = response.json()
        for event in body.get("items", []):
            mapped = _map_event(event, source, email)
            if mapped is not None:
                found.append(mapped)
        page = body.get("nextPageToken")
        if not page:
            return found


async def list_events(
    db: Database, http: httpx.AsyncClient, settings: Settings, user_id: str, start: str, end: str
) -> dict[str, Any]:
    """Events of every active calendar between two instants, plus accounts that need reconnecting."""
    begins = _parse_instant(start, "start")
    ends = _parse_instant(end, "end")
    if ends <= begins or ends - begins > MAX_RANGE:
        raise AppError(422, "The range must be positive and at most 62 days", "bad_range")
    rows = await db.fetchall(
        """
        SELECT s.id, s.remote_id, s.name, s.color, a.id AS account_id
        FROM calendar_sources s JOIN calendar_accounts a ON a.id = s.account_id
        WHERE a.user_id = ? AND s.active = 1
        """,
        (user_id,),
    )
    by_account: dict[str, list[Any]] = {}
    for row in rows:
        by_account.setdefault(str(row["account_id"]), []).append(row)

    errors: list[str] = []

    async def one_account(account_id: str, sources: list[Any]) -> list[dict[str, Any]]:
        account = await _account(db, user_id, account_id)
        try:
            token = await _access_token(db, http, settings, account)
        except CalendarAuthError:
            errors.append(str(account["email"]))
            return []
        results = await asyncio.gather(
            *(_source_events(http, token, source, str(account["email"]), begins, ends) for source in sources),
            return_exceptions=True,
        )
        merged: list[dict[str, Any]] = []
        for source, result in zip(sources, results, strict=True):
            if isinstance(result, BaseException):
                log.warning("Calendar %s failed: %s", source["name"], result)
                continue
            merged.extend(result)
        return merged

    batches = await asyncio.gather(*(one_account(a, s) for a, s in by_account.items()))
    events = [event for batch in batches for event in batch]
    events.sort(key=lambda event: (event["start"], event["title"]))
    return {"events": events, "reconnect": sorted(set(errors))}
