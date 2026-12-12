# Notes API — guide for agents

Personal task and notes app. Base URL: the origin serving this file (e.g. `https://notes.janrosell.com`).
Full machine-readable schema: `GET /openapi.json`. Interactive docs for humans: `/docs`.

## Auth

Send the API token on every request:

```
Authorization: Bearer <API_TOKEN>
```

The token acts as the owner account. `401` means a missing or wrong token.
Do not send an `Origin` header from scripts: writes with a foreign `Origin` are refused (`403 bad_origin`).

## Data model

- **Context** — top-level area (a client or "personal"). `GET /api/contexts`.
- **Project** — belongs to one context. `GET /api/projects` returns `{ "projects": [...] }`.
- **Item** — one table for `task`, `note` and `meeting`. An item without `project_id` lives in the **Inbox**.

Task fields that matter:

| Field | Values |
| --- | --- |
| `status` | `backlog`, `todo` (default), `in_progress`, `done`, `cancelled` |
| `priority` | `none` (default), `low`, `medium`, `high`, `urgent` |
| `due_on` | calendar date `YYYY-MM-DD` (no time) |
| `project_id` | project id, or `null` for Inbox |
| `parent_id` | parent task id, to make a subtask |
| `body_md` | Markdown description |

Timestamps (`created_at`, `updated_at`, `completed_at`) are UTC ISO-8601 strings.

## Common recipes

Find a project id by name (match on `name`, case-insensitive):

```
GET /api/projects
```

Create a task (add `Idempotency-Key: <uuid>` to make retries safe):

```
POST /api/items
{ "type": "task", "title": "Send the offer", "project_id": "<id or null>", "due_on": "2026-12-15", "priority": "high" }
```

Or capture one line the way the user types it. The server resolves the project, date and
priority in the user's timezone and keeps the rest as the title:

```
POST /api/capture
{ "text": "Send the offer #metalo dl !" }
```

Syntax: `#project` (accents/case ignored, a unique prefix is enough), `!` high, `!!` urgent,
`avui`/`demà`/`today`/`tomorrow`, a weekday (`dl`…`dg`, `monday`, `lunes`; never today), or
`15/12` (a past date rolls to next year). Unknown `#words` stay in the title.

List open tasks (done and cancelled are excluded unless `include_done=true`):

```
GET /api/items?type=task&project_id=<id>&limit=200
GET /api/items?type=task&due=overdue&today=2026-12-12
```

`due` is one of `overdue`, `today`, `upcoming`, `none`; pass `today` as the user's local date.
Results are paginated: when `next_cursor` is not null, repeat the call with `cursor=<next_cursor>`.

Complete, reschedule or move a task (send only the fields that change):

```
PATCH /api/items/{id}
{ "status": "done" }
{ "due_on": "2026-12-20" }
{ "project_id": "<id>" }
```

Full-text search across titles, bodies and transcripts:

```
GET /api/search?q=offer&limit=20
```

Review stale tasks — open, top-level, untouched for `days` days (default 14), and not
planned for today or later. Oldest first:

```
GET /api/items/review?today=2026-12-12&days=14
```

Decide on each task with one call (`action`: `done`, `schedule` + `due_on`, `keep`, `someday`
→ backlog, `delete` → trash). Every decision can be undone exactly, which puts the task back
in the review:

```
POST /api/items/{id}/review
{ "action": "schedule", "due_on": "2026-12-20" }
POST /api/items/{id}/review/undo
```

Ask the user before deciding for them.

Block time for a task (local wall time; the due date follows it, default 60 minutes).
`"scheduled_at": null` removes the block:

```
PATCH /api/items/{id}
{ "scheduled_at": "2026-12-14T10:30", "duration_min": 90 }
```

Weekly summary — tasks completed in a range plus open tasks per project id:

```
GET /api/summary?start=2026-12-07T00:00:00%2B01:00&end=2026-12-14T00:00:00%2B01:00
```

Delete moves an item to the trash (restorable for a while):

```
DELETE /api/items/{id}
POST /api/items/{id}/restore
```

## Rules of thumb

- Read before you write: list projects first, never invent ids.
- Prefer `PATCH` with the smallest body; unknown fields are rejected with `422`.
- Errors are JSON: `{ "detail": "...", "code": "..." }`.
