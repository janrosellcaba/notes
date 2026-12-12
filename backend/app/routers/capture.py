"""Inbound capture: the quick-capture endpoint and the Telegram and Fathom webhooks."""

from __future__ import annotations

import hmac
import json
import logging
from html import escape

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict

from app.db import Database
from app.deps import CurrentUser, get_current_user, get_db
from app.errors import AppError
from app.schemas.item import Item
from app.services import capture, fathom, telegram

log = logging.getLogger(__name__)
router = APIRouter(tags=["capture"])


class CaptureRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    today: str | None = None


@router.post("/api/capture", response_model=Item, status_code=201)
async def capture_line(
    body: CaptureRequest,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> Item:
    """Create a task from one line, e.g. ``Trucar a la Marta #client demà !``."""
    item, _ = await capture.capture_task(db, user.id, body.text, today=body.today)
    return item


@router.post("/api/telegram/webhook", include_in_schema=False)
async def telegram_webhook(request: Request, db: Database = Depends(get_db)) -> dict[str, bool]:
    settings = request.app.state.settings
    if not settings.telegram_ready:
        raise AppError(404, "Not found", "not_found")
    supplied = request.headers.get("x-telegram-bot-api-secret-token", "")
    if not hmac.compare_digest(supplied, telegram.webhook_secret(settings)):
        raise AppError(401, "Unauthenticated", "unauthenticated")
    try:
        update = await request.json()
    except ValueError:
        return {"ok": True}
    try:
        await telegram.handle_update(db, request.app.state.http, settings, update)
    except Exception:  # Always 200: Telegram would otherwise resend the same update forever.
        log.exception("Telegram update failed")
    return {"ok": True}


@router.post("/api/fathom/webhook", include_in_schema=False)
async def fathom_webhook(request: Request, db: Database = Depends(get_db)) -> dict[str, int]:
    settings = request.app.state.settings
    if not settings.fathom_webhook_secret.strip():
        raise AppError(404, "Not found", "not_found")
    raw = await request.body()
    event_id = fathom.verify_signature(
        settings.fathom_webhook_secret, {k.lower(): v for k, v in request.headers.items()}, raw
    )
    if await fathom.already_seen(db, "fathom", event_id):
        return {"created": 0}
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise AppError(422, "Body is not JSON", "bad_payload") from exc
    user_id = await telegram.admin_user_id(db, settings)
    if user_id is None or not isinstance(payload, dict):
        raise AppError(422, "Nothing to do", "bad_payload")
    meeting, created = await fathom.tasks_from_meeting(db, settings, user_id, payload)
    await fathom.mark_seen(db, "fathom", event_id)
    if created and settings.telegram_ready and settings.telegram_chat_id.strip():
        lines = [f"🎙️ <b>{escape(meeting)}</b>: {len(created)} tasques de Fathom", *(f"• {escape(t)}" for t in created)]
        try:
            await telegram.send_message(request.app.state.http, settings, settings.telegram_chat_id.strip(), "\n".join(lines))
        except Exception:
            log.warning("Telegram notice for Fathom failed")
    return {"created": len(created)}
