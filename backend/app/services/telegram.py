"""A one-person Telegram bot: messages become tasks, /avui sends the brief.

The bot answers only the chat in ``TELEGRAM_CHAT_ID``. Until that is set it tells
whoever sends /start their chat id, and does nothing else.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
from datetime import datetime, timedelta
from html import escape
from typing import Any

import httpx

from app.config import Settings
from app.db import Database
from app.services.brief import build_brief
from app.services.capture import capture_task, local_now, local_today

log = logging.getLogger(__name__)

API = "https://api.telegram.org"
MAX_LINES = 20
BRIEF_WINDOW = timedelta(hours=4)
BRIEF_META_KEY = "telegram_brief_sent"
STARTUP_DELAY = 2.0
HELP = (
    "Escriu una tasca i l'apunto. Mateixa sintaxi que a l'app:\n"
    "<code>Trucar a la Marta #client demà !</code>\n\n"
    "• <code>#projecte</code> projecte (n'hi ha prou amb el principi del nom)\n"
    "• <code>!</code> alta, <code>!!</code> urgent\n"
    "• <code>avui</code>, <code>demà</code>, <code>dl</code>…<code>dg</code>, <code>15/12</code> data\n"
    "• Diverses línies = diverses tasques\n\n"
    "/avui — el resum del dia"
)


def webhook_secret(settings: Settings) -> str:
    """Secret Telegram echoes in a header, derived so there is nothing else to configure."""
    return hmac.new(
        settings.session_secret.encode(), b"telegram:" + settings.telegram_bot_token.encode(), hashlib.sha256
    ).hexdigest()


async def send_message(http: httpx.AsyncClient, settings: Settings, chat_id: str, text: str) -> None:
    response = await http.post(
        f"{API}/bot{settings.telegram_bot_token}/sendMessage",
        json={"chat_id": chat_id, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True},
    )
    if response.status_code >= 400:
        log.warning("Telegram sendMessage failed: %s %s", response.status_code, response.text[:200])


async def set_webhook(http: httpx.AsyncClient, settings: Settings) -> None:
    response = await http.post(
        f"{API}/bot{settings.telegram_bot_token}/setWebhook",
        json={
            "url": f"{settings.public_origin}/api/telegram/webhook",
            "secret_token": webhook_secret(settings),
            "allowed_updates": ["message"],
        },
    )
    if response.status_code >= 400:
        log.warning("Telegram setWebhook failed: %s %s", response.status_code, response.text[:200])
    else:
        log.info("Telegram webhook registered")


async def admin_user_id(db: Database, settings: Settings) -> str | None:
    row = await db.fetchone("SELECT id FROM users WHERE username = ?", (settings.admin_username.strip(),))
    return None if row is None else str(row["id"])


def _confirmation(item: Any, parsed: Any) -> str:
    parts = [f"✅ {escape(item.title)}"]
    if parsed.project is not None:
        parts.append(f"#{escape(parsed.project.name)}")
    if item.due_on:
        parts.append(f"📅 {item.due_on[8:10]}/{item.due_on[5:7]}")
    if item.priority in ("high", "urgent"):
        parts.append("❗" if item.priority == "high" else "‼️")
    return " · ".join(parts)


async def handle_update(db: Database, http: httpx.AsyncClient, settings: Settings, update: dict[str, Any]) -> None:
    message = update.get("message")
    if not isinstance(message, dict):
        return
    chat_id = str((message.get("chat") or {}).get("id", ""))
    text = str(message.get("text") or "").strip()
    configured = settings.telegram_chat_id.strip()
    if not configured:
        if text.startswith("/start"):
            await send_message(
                http, settings, chat_id,
                f"El teu chat id és <code>{escape(chat_id)}</code>.\n"
                f"Posa <code>TELEGRAM_CHAT_ID={escape(chat_id)}</code> al .env del servidor i reinicia.",
            )
        return
    if chat_id != configured or not text:
        return
    user_id = await admin_user_id(db, settings)
    if user_id is None:
        return
    command = text.split()[0].split("@")[0].lower()
    if command in ("/start", "/help", "/ajuda"):
        await send_message(http, settings, chat_id, HELP)
        return
    if command in ("/avui", "/today", "/hoy", "/brief"):
        brief = await build_brief(db, http, settings, user_id, await local_today(db))
        await send_message(http, settings, chat_id, brief)
        return
    if command.startswith("/"):
        await send_message(http, settings, chat_id, "No conec aquesta ordre. /help")
        return
    lines = [line for line in text.splitlines() if line.strip()][:MAX_LINES]
    replies: list[str] = []
    for line in lines:
        try:
            item, parsed = await capture_task(db, user_id, line)
            replies.append(_confirmation(item, parsed))
        except Exception as exc:
            log.warning("Telegram capture failed: %s", exc)
            replies.append(f"⚠️ No s'ha pogut apuntar: {escape(line[:80])}")
    await send_message(http, settings, chat_id, "\n".join(replies))


def brief_due(now: datetime, settings: Settings, last_sent: str | None) -> bool:
    """Whether the daily brief should go out at ``now`` (local time)."""
    if not settings.telegram_brief_time.strip():
        return False
    if now.weekday() >= 5 and not settings.telegram_brief_weekends:
        return False
    today = now.date().isoformat()
    if last_sent == today:
        return False
    try:
        hour, minute = (int(part) for part in settings.telegram_brief_time.split(":"))
    except ValueError:
        return False
    at = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    return at <= now < at + BRIEF_WINDOW


async def send_brief_if_due(db: Database, http: httpx.AsyncClient, settings: Settings) -> bool:
    now = await local_now(db)
    row = await db.fetchone("SELECT value FROM app_meta WHERE key = ?", (BRIEF_META_KEY,))
    if not brief_due(now, settings, None if row is None else str(row["value"])):
        return False
    user_id = await admin_user_id(db, settings)
    if user_id is None:
        return False
    today = now.date().isoformat()
    # Mark first, so a failure never turns into a message every minute.
    await db.execute(
        "INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (BRIEF_META_KEY, today),
    )
    brief = await build_brief(db, http, settings, user_id, today)
    await send_message(http, settings, settings.telegram_chat_id.strip(), brief)
    return True


async def run(app: Any) -> None:
    """Background task: register the webhook, then check once a minute for the brief.

    Reads ``app.state`` lazily (the HTTP client can be swapped, e.g. in tests) and waits
    a moment first so the server is listening before Telegram is told about it.
    """
    await asyncio.sleep(STARTUP_DELAY)
    settings: Settings = app.state.settings
    try:
        await set_webhook(app.state.http, settings)
    except Exception as exc:
        log.warning("Telegram setWebhook error: %s", exc)
    if not settings.telegram_chat_id.strip():
        return
    while True:
        try:
            await send_brief_if_due(app.state.db, app.state.http, settings)
        except Exception as exc:
            log.warning("Morning brief failed: %s", exc)
        await asyncio.sleep(60)
