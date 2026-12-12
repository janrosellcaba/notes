"""The morning brief: today's meetings, what is due, what is late and what needs a review."""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime, time, timedelta
from html import escape
from typing import Any

import httpx

from app.config import Settings
from app.db import Database
from app.services import calendar, format_utc
from app.services.capture import user_timezone
from app.services.items import list_stale_tasks

log = logging.getLogger(__name__)

WEEKDAYS_CA = ("dilluns", "dimarts", "dimecres", "dijous", "divendres", "dissabte", "diumenge")
OVERDUE_SHOWN = 5
REVIEW_DAYS = 14

_OPEN_TASKS = """
    SELECT i.title, i.priority, i.due_on, p.name AS project
    FROM items i LEFT JOIN projects p ON p.id = i.project_id
    WHERE i.user_id = ? AND i.type = 'task' AND i.deleted_at IS NULL AND i.archived_at IS NULL
      AND i.status IN ('todo', 'in_progress')
"""
_PRIORITY_ORDER = """
    CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END
"""


def _task_line(row: Any) -> str:
    flag = {"urgent": "‼️ ", "high": "❗ "}.get(str(row["priority"]), "")
    project = f" <i>· {escape(str(row['project']))}</i>" if row["project"] else ""
    return f"• {flag}{escape(str(row['title']))}{project}"


def _event_line(event: dict[str, Any], tz: Any) -> str:
    title = escape(event["title"] or "(sense títol)")
    if event["all_day"]:
        return f"• <b>Tot el dia</b> {title}"
    start = datetime.fromisoformat(event["start"]).astimezone(tz)
    end = datetime.fromisoformat(event["end"]).astimezone(tz)
    return f"• <b>{start:%H:%M}–{end:%H:%M}</b> {title}"


async def build_brief(
    db: Database, http: httpx.AsyncClient, settings: Settings, user_id: str, today: str
) -> str:
    """The brief as Telegram HTML."""
    tz = await user_timezone(db)
    day = date.fromisoformat(today)
    lines = [f"☀️ <b>Bon dia!</b> {WEEKDAYS_CA[day.weekday()]} {day.day}/{day.month}"]

    begins = datetime.combine(day, time.min, tzinfo=tz)
    events: list[dict[str, Any]] = []
    reconnect: list[str] = []
    try:
        found = await calendar.list_events(
            db, http, settings, user_id, begins.isoformat(), (begins + timedelta(days=1)).isoformat()
        )
        events = [e for e in found["events"] if not e["all_day"] or e["start"][:10] <= today < e["end"][:10]]
        reconnect = found["reconnect"]
    except Exception as exc:  # The brief still goes out without the calendar.
        log.warning("Brief calendar failed: %s", exc)
    if events:
        lines += ["", f"📅 <b>Agenda</b> ({len(events)})", *(_event_line(e, tz) for e in events)]
    if reconnect:
        lines += ["", f"⚠️ Torna a connectar el calendari: {escape(', '.join(reconnect))}"]

    due = await db.fetchall(f"{_OPEN_TASKS} AND i.due_on = ? ORDER BY {_PRIORITY_ORDER}, i.position", (user_id, today))
    lines += ["", f"✅ <b>Per avui</b> ({len(due)})"]
    lines += [_task_line(row) for row in due] or ["• Res amb data d'avui."]

    late = await db.fetchall(
        f"{_OPEN_TASKS} AND i.due_on < ? ORDER BY i.due_on, {_PRIORITY_ORDER}", (user_id, today)
    )
    if late:
        lines += ["", f"⏰ <b>Endarrerides</b> ({len(late)})"]
        lines += [_task_line(row) for row in late[:OVERDUE_SHOWN]]
        if len(late) > OVERDUE_SHOWN:
            lines.append(f"• … i {len(late) - OVERDUE_SHOWN} més")

    stale_before = format_utc(datetime.now(UTC) - timedelta(days=REVIEW_DAYS))
    stale = await list_stale_tasks(db, user_id, stale_before=stale_before, today=today)
    if stale:
        lines += ["", f"🧹 {len(stale)} tasques per revisar a {settings.public_origin}/review"]
    return "\n".join(lines)
