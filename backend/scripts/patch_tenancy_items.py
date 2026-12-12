"""One-shot patcher for items.py tenancy. Run from backend/: python scripts/patch_tenancy_items.py"""

from pathlib import Path

path = Path("app/services/items.py")
text = path.read_text()

replacements = [
    (
        'async def get_item(db: Reader, item_id: str) -> Item:\n    row = await db.fetchone(f"SELECT {_COLUMNS} {_FROM} WHERE i.id = ?", (item_id,))',
        'async def get_item(db: Reader, user_id: str, item_id: str) -> Item:\n    row = await db.fetchone(f"SELECT {_COLUMNS} {_FROM} WHERE i.id = ? AND i.user_id = ?", (item_id, user_id))',
    ),
    (
        "async def list_items(\n    db: Database,\n    *,\n    type: str | None,",
        "async def list_items(\n    db: Database,\n    user_id: str,\n    *,\n    type: str | None,",
    ),
]

for old, new in replacements:
    if old not in text:
        raise SystemExit(f"missing block:\n{old[:120]}")
    text = text.replace(old, new, 1)

old = '''    if context_id is not None:
        await require_context(db, context_id)
    if today is not None and not _valid_day(today):
        field_error("today", "today must be YYYY-MM-DD")
    if due in ("overdue", "today", "upcoming") and today is None:
        field_error("today", "today must be YYYY-MM-DD")

    clauses = ["i.deleted_at IS NOT NULL" if trashed else "i.deleted_at IS NULL"]
    if not trashed:
        clauses.append("i.archived_at IS NOT NULL" if archived else "i.archived_at IS NULL")
    params: list[Any] = []
'''
new = '''    if context_id is not None:
        await require_context(db, user_id, context_id)
    if today is not None and not _valid_day(today):
        field_error("today", "today must be YYYY-MM-DD")
    if due in ("overdue", "today", "upcoming") and today is None:
        field_error("today", "today must be YYYY-MM-DD")

    clauses = ["i.user_id = ?", "i.deleted_at IS NOT NULL" if trashed else "i.deleted_at IS NULL"]
    if not trashed:
        clauses.append("i.archived_at IS NOT NULL" if archived else "i.archived_at IS NULL")
    params: list[Any] = [user_id]
'''
if old not in text:
    raise SystemExit("list_items body missing")
text = text.replace(old, new, 1)

old = '''async def _next_position(tx: Reader, project_id: str | None, status: str) -> float:
    row = await tx.fetchone(
        f"""
        SELECT COALESCE(MAX(position), 0) + 1024 AS pos
        FROM items
        WHERE type = 'task' AND status = ? AND {_SAME_PROJECT}
        """,
        (status, project_id, project_id),
    )
'''
new = '''async def _next_position(tx: Reader, user_id: str, project_id: str | None, status: str) -> float:
    row = await tx.fetchone(
        f"""
        SELECT COALESCE(MAX(position), 0) + 1024 AS pos
        FROM items
        WHERE user_id = ? AND type = 'task' AND status = ? AND {_SAME_PROJECT}
        """,
        (user_id, status, project_id, project_id),
    )
'''
text = text.replace(old, new, 1)

text = text.replace(
    "async def _check_parent(db: Reader, parent_id: str | None, *, child_id: str | None) -> None:",
    "async def _check_parent(db: Reader, user_id: str, parent_id: str | None, *, child_id: str | None) -> None:",
    1,
)
text = text.replace(
    '''        "SELECT type, parent_id, deleted_at, archived_at FROM items WHERE id = ?",
        (parent_id,),
''',
    '''        "SELECT type, parent_id, deleted_at, archived_at FROM items WHERE id = ? AND user_id = ?",
        (parent_id, user_id),
''',
    1,
)
text = text.replace(
    '''        "SELECT id FROM items WHERE parent_id = ? AND deleted_at IS NULL LIMIT 1",
        (child_id,),
''',
    '''        "SELECT id FROM items WHERE parent_id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1",
        (child_id, user_id),
''',
    1,
)

old = '''async def create_item(
    db: Database,
    body: ItemCreate,
    *,
    idempotency_key: str | None,
) -> tuple[Item, bool]:
'''
new = '''async def create_item(
    db: Database,
    user_id: str,
    body: ItemCreate,
    *,
    idempotency_key: str | None,
) -> tuple[Item, bool]:
'''
text = text.replace(old, new, 1)
text = text.replace(
    "return await get_item(tx, existing[\"item_id\"]), False",
    "return await get_item(tx, user_id, existing[\"item_id\"]), False",
    1,
)
old = '''        if prepared["project_id"] is not None:
            await require_active_project(tx, prepared["project_id"])
        elif prepared["context_id"] is not None:
            await require_context(tx, prepared["context_id"])
        if prepared["parent_id"] is not None:
            await _check_parent(tx, prepared["parent_id"], child_id=None)
        if prepared["type"] == "task":
            prepared["position"] = await _next_position(tx, prepared["project_id"], prepared["status"])
'''
new = '''        if prepared["project_id"] is not None:
            await require_active_project(tx, user_id, prepared["project_id"])
        elif prepared["context_id"] is not None:
            await require_context(tx, user_id, prepared["context_id"])
        if prepared["parent_id"] is not None:
            await _check_parent(tx, user_id, prepared["parent_id"], child_id=None)
        if prepared["type"] == "task":
            prepared["position"] = await _next_position(tx, user_id, prepared["project_id"], prepared["status"])
'''
text = text.replace(old, new, 1)

old = '''            INSERT INTO items (
              id, type, title, body_md, project_id, context_id, status, priority, due_on, completed_at,
              position, pinned, transcript_raw, external_url, recurrence, recurrence_weekday,
              recurrence_monthday, parent_id, starts_on, assignee, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item_id,
                prepared["type"],
'''
new = '''            INSERT INTO items (
              id, user_id, type, title, body_md, project_id, context_id, status, priority, due_on, completed_at,
              position, pinned, transcript_raw, external_url, recurrence, recurrence_weekday,
              recurrence_monthday, parent_id, starts_on, assignee, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item_id,
                user_id,
                prepared["type"],
'''
text = text.replace(old, new, 1)
text = text.replace(
    "        return await get_item(tx, item_id), True\n",
    "        return await get_item(tx, user_id, item_id), True\n",
    1,
)

# Remaining public APIs: add user_id after db and fix get_item calls.
sig_map = {
    "async def update_item(db: Database, item_id: str, changes: dict[str, Any]) -> Item:":
        "async def update_item(db: Database, user_id: str, item_id: str, changes: dict[str, Any]) -> Item:",
    "async def delete_item(db: Database, item_id: str) -> None:":
        "async def delete_item(db: Database, user_id: str, item_id: str) -> None:",
    "async def restore_item(db: Database, item_id: str) -> Item:":
        "async def restore_item(db: Database, user_id: str, item_id: str) -> Item:",
    "async def purge_item(db: Database, item_id: str) -> None:":
        "async def purge_item(db: Database, user_id: str, item_id: str) -> None:",
    "async def lookup_title(db: Database, title: str) -> Item:":
        "async def lookup_title(db: Database, user_id: str, title: str) -> Item:",
    "async def ensure_daily(db: Database, day: str) -> tuple[Item, bool]:":
        "async def ensure_daily(db: Database, user_id: str, day: str) -> tuple[Item, bool]:",
    "async def backlinks(db: Database, item_id: str) -> list[Item]:":
        "async def backlinks(db: Database, user_id: str, item_id: str) -> list[Item]:",
    "async def set_archived(db: Database, item_id: str, *, archived: bool) -> Item:":
        "async def set_archived(db: Database, user_id: str, item_id: str, *, archived: bool) -> Item:",
    "async def convert_to_task(db: Database, item_id: str) -> Item:":
        "async def convert_to_task(db: Database, user_id: str, item_id: str) -> Item:",
    "async def extract_task(db: Database, item_id: str, body: ExtractTask) -> Item:":
        "async def extract_task(db: Database, user_id: str, item_id: str, body: ExtractTask) -> Item:",
}
for old, new in sig_map.items():
    if old not in text:
        raise SystemExit(f"missing sig {old}")
    text = text.replace(old, new, 1)

# move_item signature is multi-line
old = '''async def move_item(
    db: Database,
    item_id: str,
'''
new = '''async def move_item(
    db: Database,
    user_id: str,
    item_id: str,
'''
if old not in text:
    raise SystemExit("move_item missing")
text = text.replace(old, new, 1)

# Bulk replace get_item(db, X) -> get_item(db, user_id, X) and get_item(tx, X)
import re
text = re.sub(r"await get_item\((db|tx), ([^,\n)]+)\)", r"await get_item(\1, user_id, \2)", text)

# update_item internals
text = text.replace("await require_active_project(db, project_id)", "await require_active_project(db, user_id, project_id)")
text = text.replace("await require_context(db, context_id)", "await require_context(db, user_id, context_id)")
text = text.replace(
    "await _check_parent(db, changes[\"parent_id\"], child_id=item_id)",
    "await _check_parent(db, user_id, changes[\"parent_id\"], child_id=item_id)",
)

# delete/restore/purge ownership filters
text = text.replace(
    '"UPDATE items SET deleted_at = ?, daily_on = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL",\n        (utc_now(), utc_now(), item_id),',
    '"UPDATE items SET deleted_at = ?, daily_on = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",\n        (utc_now(), utc_now(), item_id, user_id),',
)
text = text.replace(
    'row = await db.fetchone("SELECT deleted_at FROM items WHERE id = ?", (item_id,))',
    'row = await db.fetchone("SELECT deleted_at FROM items WHERE id = ? AND user_id = ?", (item_id, user_id))',
)
text = text.replace(
    '"UPDATE items SET deleted_at = NULL, updated_at = ? WHERE id = ?",\n        (utc_now(), item_id),',
    '"UPDATE items SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?",\n        (utc_now(), item_id, user_id),',
)
text = text.replace(
    'await db.execute("DELETE FROM items WHERE id = ?", (item_id,))',
    'await db.execute("DELETE FROM items WHERE id = ? AND user_id = ?", (item_id, user_id))',
)

# lookup_title
text = text.replace(
    'f"SELECT {_COLUMNS} {_FROM} WHERE i.deleted_at IS NULL AND i.title = ? ORDER BY i.updated_at DESC LIMIT 1",\n        (cleaned,),',
    'f"SELECT {_COLUMNS} {_FROM} WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.title = ? ORDER BY i.updated_at DESC LIMIT 1",\n        (user_id, cleaned),',
)

# daily helpers
text = text.replace(
    "async def _daily_by_day(db: Reader, day: str) -> Item | None:\n    row = await db.fetchone(\n        f\"SELECT {_COLUMNS} {_FROM} WHERE i.daily_on = ? AND i.deleted_at IS NULL\",\n        (day,),\n    )",
    "async def _daily_by_day(db: Reader, user_id: str, day: str) -> Item | None:\n    row = await db.fetchone(\n        f\"SELECT {_COLUMNS} {_FROM} WHERE i.user_id = ? AND i.daily_on = ? AND i.deleted_at IS NULL\",\n        (user_id, day),\n    )",
)
text = text.replace("existing = await _daily_by_day(db, day)", "existing = await _daily_by_day(db, user_id, day)")
text = text.replace("raced = await _daily_by_day(db, day)", "raced = await _daily_by_day(db, user_id, day)")
old = '''                INSERT INTO items (
                  id, type, title, body_md, project_id, context_id, status, priority, due_on,
                  position, pinned, transcript_raw, external_url, daily_on, created_at, updated_at
                ) VALUES (?, 'note', ?, '', NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, ?, ?, ?)
                """,
                (item_id, day, day, now, now),
'''
new = '''                INSERT INTO items (
                  id, user_id, type, title, body_md, project_id, context_id, status, priority, due_on,
                  position, pinned, transcript_raw, external_url, daily_on, created_at, updated_at
                ) VALUES (?, ?, 'note', ?, '', NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, ?, ?, ?)
                """,
                (item_id, user_id, day, day, now, now),
'''
if old not in text:
    raise SystemExit("daily insert missing")
text = text.replace(old, new, 1)

# backlinks
text = text.replace(
    "WHERE i.id != ? AND i.deleted_at IS NULL AND i.body_md LIKE ? ESCAPE '\\\\'\n",
    "WHERE i.user_id = ? AND i.id != ? AND i.deleted_at IS NULL AND i.body_md LIKE ? ESCAPE '\\\\'\n",
)
text = text.replace(
    "        (item_id, needle),\n    )\n    return [to_item(row) for row in rows]\n\n\nasync def set_archived",
    "        (user_id, item_id, needle),\n    )\n    return [to_item(row) for row in rows]\n\n\nasync def set_archived",
)

# set_archived update
text = text.replace(
    '"UPDATE items SET archived_at = ?, updated_at = ? WHERE id = ?",\n        (utc_now() if archived else None, utc_now(), item_id),',
    '"UPDATE items SET archived_at = ?, updated_at = ? WHERE id = ? AND user_id = ?",\n        (utc_now() if archived else None, utc_now(), item_id, user_id),',
)

# convert_to_task select
text = text.replace(
    'row = await tx.fetchone("SELECT * FROM items WHERE id = ?", (item_id,))',
    'row = await tx.fetchone("SELECT * FROM items WHERE id = ? AND user_id = ?", (item_id, user_id))',
)
text = text.replace(
    "position = await _next_position(tx, row[\"project_id\"], \"todo\")",
    "position = await _next_position(tx, user_id, row[\"project_id\"], \"todo\")",
)
text = text.replace(
    "position = await _next_position(tx, source[\"project_id\"], \"todo\")",
    "position = await _next_position(tx, user_id, source[\"project_id\"], \"todo\")",
)

# extract_task source select + insert
text = text.replace(
    'source = await tx.fetchone("SELECT * FROM items WHERE id = ?", (item_id,))',
    'source = await tx.fetchone("SELECT * FROM items WHERE id = ? AND user_id = ?", (item_id, user_id))',
)
old = '''            INSERT INTO items (
              id, type, title, body_md, project_id, status, priority, position,
              pinned, source_item_id, source_selection, created_at, updated_at
            ) VALUES (?, 'task', ?, '', ?, 'todo', 'none', ?, 0, ?, ?, ?, ?)
            """,
            (
                created_id,
                body.title.strip(),
                source["project_id"],
'''
new = '''            INSERT INTO items (
              id, user_id, type, title, body_md, project_id, status, priority, position,
              pinned, source_item_id, source_selection, created_at, updated_at
            ) VALUES (?, ?, 'task', ?, '', ?, 'todo', 'none', ?, 0, ?, ?, ?, ?)
            """,
            (
                created_id,
                user_id,
                body.title.strip(),
                source["project_id"],
'''
if old not in text:
    raise SystemExit("extract insert missing")
text = text.replace(old, new, 1)

path.write_text(text)
print("patched pass A", path)
PY