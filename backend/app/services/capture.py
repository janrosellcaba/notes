"""Quick capture from anywhere: one line of text becomes a task.

The syntax mirrors ``frontend/src/lib/quickParse.ts`` so the app, the Telegram bot,
an iPhone Shortcut and AI agents all understand the same line:

    #project        project by name (accents, case and spaces ignored; unique prefix ok)
    !  / !!         high / urgent priority
    avui, demà      today, tomorrow (also es/en: hoy, mañana, today, tomorrow…)
    dl … dg         next weekday, never today (also dilluns, lunes, monday…)
    15/12, 15/12/27 a calendar date; a day/month already past rolls to next year

Unrecognised words stay in the title.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.config import DEFAULT_TIMEZONE
from app.db import Database, Transaction
from app.errors import field_error
from app.schemas.item import Item, ItemCreate
from app.schemas.project import Project
from app.services import items, projects

Reader = Database | Transaction

RELATIVE = {
    "avui": 0, "hoy": 0, "today": 0,
    "dema": 1, "manana": 1, "tomorrow": 1, "tmrw": 1,
    "passatdema": 2,
}

# Python weekday(): Monday = 0. Short es/en forms are left out on purpose:
# "mon", "mar", "dom"… collide with everyday Catalan words (món, mar).
WEEKDAYS = {
    "dl": 0, "dilluns": 0, "lunes": 0, "monday": 0,
    "dm": 1, "dimarts": 1, "martes": 1, "tuesday": 1,
    "dc": 2, "dimecres": 2, "miercoles": 2, "wednesday": 2,
    "dj": 3, "dijous": 3, "jueves": 3, "thursday": 3,
    "dv": 4, "divendres": 4, "viernes": 4, "friday": 4,
    "ds": 5, "dissabte": 5, "sabado": 5, "saturday": 5,
    "dg": 6, "diumenge": 6, "domingo": 6, "sunday": 6,
}

DATE_RE = re.compile(r"^(\d{1,2})/(\d{1,2})(?:/(\d{2}|\d{4}))?$")
CAPTURE_MAX = 500


@dataclass
class QuickParse:
    title: str
    project: Project | None = None
    priority: str | None = None
    due_on: str | None = None
    tokens: list[str] = field(default_factory=list)


def normalize_name(value: str) -> str:
    stripped = "".join(
        char for char in unicodedata.normalize("NFD", value) if not unicodedata.combining(char)
    )
    return re.sub(r"[^a-z0-9]", "", stripped.lower())


def _iso(year: int, month: int, day: int) -> str | None:
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def parse_date_token(token: str, today: str) -> str | None:
    base = date.fromisoformat(today)
    key = normalize_name(token)
    if key in RELATIVE:
        return (base + timedelta(days=RELATIVE[key])).isoformat()
    if key in WEEKDAYS:
        delta = (WEEKDAYS[key] - base.weekday()) % 7 or 7
        return (base + timedelta(days=delta)).isoformat()
    match = DATE_RE.match(token)
    if match is None:
        return None
    day, month = int(match[1]), int(match[2])
    if match[3]:
        year = 2000 + int(match[3]) if len(match[3]) == 2 else int(match[3])
        return _iso(year, month, day)
    candidate = _iso(base.year, month, day)
    if candidate is None:
        return None
    return _iso(base.year + 1, month, day) if candidate < today else candidate


def match_project(query: str, candidates: list[Project]) -> Project | None:
    key = normalize_name(query)
    if not key:
        return None
    exact = [p for p in candidates if normalize_name(p.name) == key]
    if len(exact) == 1:
        return exact[0]
    prefix = [p for p in candidates if normalize_name(p.name).startswith(key)]
    return prefix[0] if len(prefix) == 1 else None


def project_in_text(text: str, candidates: list[Project]) -> Project | None:
    """The project whose name appears in free text, such as a meeting title.

    Names shorter than three characters are ignored; the longest match wins and a
    tie means no match, so a guess never lands on the wrong client.
    """
    haystack = normalize_name(text)
    found = [p for p in candidates if len(normalize_name(p.name)) >= 3 and normalize_name(p.name) in haystack]
    if not found:
        return None
    found.sort(key=lambda p: len(normalize_name(p.name)), reverse=True)
    if len(found) > 1 and len(normalize_name(found[0].name)) == len(normalize_name(found[1].name)):
        return None
    return found[0]


def parse_quick_task(text: str, candidates: list[Project], today: str) -> QuickParse:
    result = QuickParse(title="")
    kept: list[str] = []
    for word in text.split():
        if result.project is None and word.startswith("#") and len(word) > 1:
            project = match_project(word[1:], candidates)
            if project is not None:
                result.project = project
                result.tokens.append(word)
                continue
        if result.priority is None and word in ("!", "!!", "!!!"):
            result.priority = "high" if word == "!" else "urgent"
            result.tokens.append(word)
            continue
        if result.due_on is None:
            due = parse_date_token(word, today)
            if due is not None:
                result.due_on = due
                result.tokens.append(word)
                continue
        kept.append(word)
    result.title = " ".join(kept)
    return result


async def user_timezone(db: Reader) -> ZoneInfo:
    row = await db.fetchone("SELECT value FROM app_meta WHERE key = 'timezone'")
    name = DEFAULT_TIMEZONE if row is None else str(row["value"])
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(DEFAULT_TIMEZONE)


async def local_now(db: Reader) -> datetime:
    return datetime.now(await user_timezone(db))


async def local_today(db: Reader) -> str:
    return (await local_now(db)).date().isoformat()


async def active_projects(db: Database, user_id: str) -> list[Project]:
    return await projects.list_projects(db, user_id, context_id=None, include_archived=False)


async def capture_task(
    db: Database,
    user_id: str,
    text: str,
    *,
    today: str | None = None,
    body_md: str = "",
    external_url: str | None = None,
) -> tuple[Item, QuickParse]:
    """Create a task from one line of quick-capture text."""
    line = " ".join(text.split())
    if not line:
        field_error("text", "Write something to capture")
    if len(line) > CAPTURE_MAX:
        field_error("text", f"Keep it under {CAPTURE_MAX} characters")
    day = today or await local_today(db)
    try:
        date.fromisoformat(day)
    except ValueError:
        field_error("today", "today must be YYYY-MM-DD")
    parsed = parse_quick_task(line, await active_projects(db, user_id), day)
    if not parsed.title:
        # Only tokens were sent (e.g. "#client demà"): keep the words as the title.
        parsed.title = line
    body = ItemCreate(
        type="task",
        title=parsed.title,
        body_md=body_md,
        project_id=parsed.project.id if parsed.project else None,
        priority=parsed.priority,  # type: ignore[arg-type]
        due_on=parsed.due_on,
        external_url=external_url,
    )
    item, _ = await items.create_item(db, user_id, body, idempotency_key=None)
    return item, parsed
