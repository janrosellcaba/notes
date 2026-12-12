"""Google Calendar: OAuth connect/callback, calendars and read-only events."""

from __future__ import annotations

import logging
import secrets

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict

from app.config import Settings
from app.db import Database
from app.deps import CurrentUser, get_current_user, get_db, get_settings
from app.errors import AppError
from app.services import calendar

log = logging.getLogger(__name__)

STATE_COOKIE = "notes_oauth_state"
CALLBACK_PATH = "/api/oauth/google/callback"

router = APIRouter(tags=["calendar"], dependencies=[Depends(get_current_user)])


class CalendarSource(BaseModel):
    id: str
    name: str
    color: str
    active: bool


class CalendarAccount(BaseModel):
    id: str
    provider: str
    email: str
    needs_reconnect: bool
    sources: list[CalendarSource]


class CalendarAccounts(BaseModel):
    configured: bool
    accounts: list[CalendarAccount]


class SourceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active: bool


class CalendarEvent(BaseModel):
    id: str
    title: str
    start: str
    end: str
    all_day: bool
    location: str | None
    url: str | None
    calendar: str
    color: str
    account: str


class CalendarEvents(BaseModel):
    events: list[CalendarEvent]
    reconnect: list[str]


def get_http(request: Request) -> httpx.AsyncClient:
    return request.app.state.http


def _require_ready(settings: Settings) -> None:
    if not settings.google_calendar_ready:
        raise AppError(503, "Google Calendar is not configured on the server", "calendar_off")


def _back_to_settings(outcome: str) -> RedirectResponse:
    response = RedirectResponse(f"/settings?calendar={outcome}#integrations", status_code=302)
    response.delete_cookie(STATE_COOKIE, path=CALLBACK_PATH)
    return response


@router.get("/api/calendar/google/connect", include_in_schema=False)
async def connect_google(settings: Settings = Depends(get_settings)) -> RedirectResponse:
    _require_ready(settings)
    state = secrets.token_urlsafe(24)
    response = RedirectResponse(calendar.authorize_url(settings, state), status_code=302)
    response.set_cookie(
        STATE_COOKIE,
        state,
        max_age=600,
        path=CALLBACK_PATH,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )
    return response


@router.get(CALLBACK_PATH, include_in_schema=False)
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    http: httpx.AsyncClient = Depends(get_http),
    settings: Settings = Depends(get_settings),
) -> RedirectResponse:
    _require_ready(settings)
    expected = request.cookies.get(STATE_COOKIE, "")
    if error or not code or not state or not expected or not secrets.compare_digest(state, expected):
        return _back_to_settings("error")
    try:
        await calendar.connect_account(db, http, settings, user.id, code)
    except (calendar.CalendarAuthError, httpx.HTTPError, AppError) as exc:
        log.warning("Google Calendar connect failed: %s", exc)
        return _back_to_settings("error")
    return _back_to_settings("connected")


@router.get("/api/calendar/accounts", response_model=CalendarAccounts)
async def read_accounts(
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> CalendarAccounts:
    accounts = await calendar.list_accounts(db, user.id)
    return CalendarAccounts(
        configured=settings.google_calendar_ready,
        accounts=[CalendarAccount(**account) for account in accounts],
    )


@router.patch("/api/calendar/sources/{source_id}", status_code=204)
async def update_source(
    source_id: str,
    body: SourceUpdate,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> None:
    await calendar.set_source_active(db, user.id, source_id, body.active)


@router.post("/api/calendar/accounts/{account_id}/sync", status_code=204)
async def sync_account(
    account_id: str,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    http: httpx.AsyncClient = Depends(get_http),
    settings: Settings = Depends(get_settings),
) -> None:
    _require_ready(settings)
    try:
        await calendar.sync_sources(db, http, settings, user.id, account_id)
    except calendar.CalendarAuthError as exc:
        raise AppError(409, "Connect this Google account again", "calendar_reconnect") from exc


@router.delete("/api/calendar/accounts/{account_id}", status_code=204)
async def remove_account(
    account_id: str,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    http: httpx.AsyncClient = Depends(get_http),
) -> None:
    await calendar.disconnect(db, http, user.id, account_id)


@router.get("/api/calendar/events", response_model=CalendarEvents)
async def read_events(
    start: str,
    end: str,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    http: httpx.AsyncClient = Depends(get_http),
    settings: Settings = Depends(get_settings),
) -> CalendarEvents:
    """Events from every active calendar between two ISO-8601 instants (at most 62 days)."""
    if not settings.google_calendar_ready:
        return CalendarEvents(events=[], reconnect=[])
    result = await calendar.list_events(db, http, settings, user.id, start, end)
    return CalendarEvents(**result)
