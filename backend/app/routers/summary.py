"""Weekly summary: what was closed, grouped by client and project on the client side."""

from __future__ import annotations

from datetime import datetime, timedelta

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.db import Database
from app.deps import CurrentUser, get_current_user, get_db
from app.errors import field_error
from app.schemas.item import Item
from app.services import format_utc, items

router = APIRouter(prefix="/api/summary", tags=["summary"], dependencies=[Depends(get_current_user)])
MAX_RANGE = timedelta(days=62)


class Summary(BaseModel):
    completed: list[Item]
    open_by_project: dict[str, int]


def _instant(value: str, field: str) -> datetime:
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        field_error(field, f"{field} must be an ISO-8601 instant with offset")
    if moment.tzinfo is None:
        field_error(field, f"{field} must include a UTC offset")
    return moment


@router.get("", response_model=Summary)
async def summary(
    start: str,
    end: str,
    user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> Summary:
    """Tasks completed in [start, end) and open tasks per project, e.g. for a weekly client report."""
    begins, ends = _instant(start, "start"), _instant(end, "end")
    if ends <= begins or ends - begins > MAX_RANGE:
        field_error("end", "The range must be positive and at most 62 days")
    done = await items.list_completed(db, user.id, start=format_utc(begins), end=format_utc(ends))
    return Summary(completed=done, open_by_project=await items.open_counts(db, user.id))
