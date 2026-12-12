"""Fathom "new meeting content ready" webhooks: your action items become tasks.

Signature scheme per https://developers.fathom.ai/webhooks — HMAC-SHA256 over
``{webhook-id}.{webhook-timestamp}.{raw body}`` with the base64-decoded part of the
``whsec_`` secret; ``webhook-signature`` holds space-separated ``v1,<base64>`` values.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import time
from typing import Any

from app.config import Settings
from app.db import Database
from app.errors import AppError
from app.services import utc_now
from app.services.capture import active_projects, project_in_text
from app.services.items import TITLE_MAX, create_item
from app.schemas.item import ItemCreate

TOLERANCE_SECONDS = 300


def verify_signature(secret: str, headers: dict[str, str], body: bytes, *, now: float | None = None) -> str:
    """Return the webhook id when the request is authentic; raise 401 otherwise."""
    event_id = headers.get("webhook-id", "")
    stamp = headers.get("webhook-timestamp", "")
    signatures = headers.get("webhook-signature", "")
    if not event_id or not stamp or not signatures:
        raise AppError(401, "Missing webhook signature", "bad_signature")
    try:
        sent_at = int(stamp)
    except ValueError as exc:
        raise AppError(401, "Bad webhook timestamp", "bad_signature") from exc
    if abs((now if now is not None else time.time()) - sent_at) > TOLERANCE_SECONDS:
        raise AppError(401, "Webhook timestamp is too old", "bad_signature")
    raw_secret = secret.strip()
    if raw_secret.startswith("whsec_"):
        raw_secret = raw_secret[len("whsec_"):]
    try:
        key = base64.b64decode(raw_secret)
    except ValueError as exc:
        raise AppError(500, "FATHOM_WEBHOOK_SECRET is not valid base64", "bad_config") from exc
    signed = f"{event_id}.{stamp}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    for candidate in signatures.split():
        _, _, value = candidate.partition(",")
        if value and hmac.compare_digest(value, expected):
            return event_id
    raise AppError(401, "Webhook signature does not match", "bad_signature")


def _mine(item: dict[str, Any], payload: dict[str, Any], settings: Settings) -> bool:
    if item.get("completed"):
        return False
    email = str(((item.get("assignee") or {}).get("email")) or "").lower()
    if not email:
        return False
    wanted = {e.strip().lower() for e in settings.fathom_assignee_emails.split(",") if e.strip()}
    if not wanted:
        recorder = str(((payload.get("recorded_by") or {}).get("email")) or "").lower()
        wanted = {recorder} if recorder else set()
    return email in wanted


def _domain_words(payload: dict[str, Any]) -> str:
    """External invitee domains without the TLD, e.g. ``metalografica`` for metalografica.com."""
    words = []
    for invitee in payload.get("calendar_invitees") or []:
        if invitee.get("is_external") and invitee.get("email_domain"):
            words.append(re.sub(r"\.[a-z]{2,}(\.[a-z]{2})?$", "", str(invitee["email_domain"]).lower()))
    return " ".join(words)


async def already_seen(db: Database, source: str, event_id: str) -> bool:
    row = await db.fetchone("SELECT 1 FROM webhook_events WHERE source = ? AND event_id = ?", (source, event_id))
    return row is not None


async def mark_seen(db: Database, source: str, event_id: str) -> None:
    """Recorded after the work is done, so a failed delivery is retried by the sender."""
    await db.execute(
        "INSERT OR IGNORE INTO webhook_events (source, event_id, received_at) VALUES (?, ?, ?)",
        (source, event_id, utc_now()),
    )


async def tasks_from_meeting(
    db: Database, settings: Settings, user_id: str, payload: dict[str, Any]
) -> tuple[str, list[str]]:
    """Create a task for each open action item assigned to you. Returns (meeting title, task titles)."""
    meeting = str(payload.get("meeting_title") or payload.get("title") or "Reunió").strip()
    candidates = await active_projects(db, user_id)
    project = project_in_text(meeting, candidates) or project_in_text(_domain_words(payload), candidates)
    share = payload.get("share_url") or payload.get("url")
    created: list[str] = []
    for item in payload.get("action_items") or []:
        if not isinstance(item, dict) or not _mine(item, payload, settings):
            continue
        title = " ".join(str(item.get("description") or "").split())[:TITLE_MAX]
        if not title:
            continue
        playback = item.get("recording_playback_url")
        stamp = item.get("recording_timestamp")
        source = f"[{meeting}]({share})" if share else meeting
        moment = f" · [{stamp}]({playback})" if playback and stamp else ""
        body = ItemCreate(
            type="task",
            title=title,
            body_md=f"Fathom: {source}{moment}",
            project_id=project.id if project else None,
            external_url=str(playback) if playback else None,
        )
        await create_item(db, user_id, body, idempotency_key=None)
        created.append(title)
    return meeting, created
