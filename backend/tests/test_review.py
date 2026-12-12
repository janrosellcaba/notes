"""Weekly review queue of stale tasks."""

from httpx import AsyncClient

TODAY = "2026-12-12"
OLD = "2026-01-01T00:00:00.000Z"


async def _task(http: AsyncClient, title: str, **body: object) -> dict:
    response = await http.post("/api/items", json={"type": "task", "title": title, **body})
    assert response.status_code == 201, response.text
    return response.json()


async def _age(app: object, item_id: str) -> None:
    await app.state.db.execute("UPDATE items SET updated_at = ? WHERE id = ?", (OLD, item_id))  # type: ignore[attr-defined]


async def _queue(http: AsyncClient) -> list[str]:
    response = await http.get("/api/items/review", params={"today": TODAY})
    assert response.status_code == 200, response.text
    return [item["title"] for item in response.json()["items"]]


async def test_review_lists_only_stale_unplanned_open_tasks(authed: tuple[object, AsyncClient]) -> None:
    app, http = authed
    stale = await _task(http, "stale")
    fresh = await _task(http, "fresh")
    planned = await _task(http, "planned", due_on="2026-12-20")
    overdue = await _task(http, "overdue", due_on="2026-12-01")
    done = await _task(http, "done", status="done")
    note = (await http.post("/api/items", json={"type": "note", "title": "note"})).json()
    child = await _task(http, "child", parent_id=stale["id"])
    for item in (stale, planned, overdue, done, note, child):
        await _age(app, item["id"])
    assert fresh["id"]

    assert sorted(await _queue(http)) == ["overdue", "stale"]


async def test_any_change_or_keep_takes_a_task_out_of_review(authed: tuple[object, AsyncClient]) -> None:
    app, http = authed
    kept = await _task(http, "kept")
    moved = await _task(http, "moved")
    for item in (kept, moved):
        await _age(app, item["id"])
    assert sorted(await _queue(http)) == ["kept", "moved"]

    response = await http.post(f"/api/items/{kept['id']}/review")
    assert response.status_code == 200
    assert response.json()["updated_at"] == OLD  # keeping does not count as an edit
    await http.patch(f"/api/items/{moved['id']}", json={"due_on": "2026-12-15"})
    assert await _queue(http) == []


async def test_only_tasks_can_be_reviewed(authed: tuple[object, AsyncClient]) -> None:
    _app, http = authed
    note = (await http.post("/api/items", json={"type": "note", "title": "n"})).json()
    response = await http.post(f"/api/items/{note['id']}/review")
    assert response.status_code == 422


async def test_review_requires_today(authed: tuple[object, AsyncClient]) -> None:
    _app, http = authed
    assert (await http.get("/api/items/review")).status_code == 422
    assert (await http.get("/api/items/review", params={"today": "nope"})).status_code == 422


async def _snapshot(app: object, item_id: str) -> tuple:
    row = await app.state.db.fetchone(  # type: ignore[attr-defined]
        "SELECT status, due_on, completed_at, updated_at, reviewed_at, deleted_at FROM items WHERE id = ?",
        (item_id,),
    )
    return tuple(row)


async def test_every_review_decision_can_be_undone_exactly(authed: tuple[object, AsyncClient]) -> None:
    app, http = authed
    decisions = [
        {"action": "done"},
        {"action": "someday"},
        {"action": "schedule", "due_on": "2026-12-20"},
        {"action": "keep"},
        {"action": "delete"},
    ]
    for decision in decisions:
        task = await _task(http, f"t-{decision['action']}")
        await _age(app, task["id"])
        before = await _snapshot(app, task["id"])
        assert [t for t in await _queue(http) if t == task["title"]]

        response = await http.post(f"/api/items/{task['id']}/review", json=decision)
        assert response.status_code == 200, response.text
        assert task["title"] not in await _queue(http)
        assert await _snapshot(app, task["id"]) != before

        undo = await http.post(f"/api/items/{task['id']}/review/undo")
        assert undo.status_code == 200, undo.text
        assert await _snapshot(app, task["id"]) == before, decision
        assert task["title"] in await _queue(http), "an undone task is back in the review"


async def test_undo_only_once_and_only_after_a_decision(authed: tuple[object, AsyncClient]) -> None:
    _app, http = authed
    task = await _task(http, "t")
    assert (await http.post(f"/api/items/{task['id']}/review/undo")).status_code == 409
    await http.post(f"/api/items/{task['id']}/review", json={"action": "done"})
    assert (await http.post(f"/api/items/{task['id']}/review/undo")).status_code == 200
    assert (await http.post(f"/api/items/{task['id']}/review/undo")).status_code == 409


async def test_schedule_needs_a_date(authed: tuple[object, AsyncClient]) -> None:
    _app, http = authed
    task = await _task(http, "t")
    response = await http.post(f"/api/items/{task['id']}/review", json={"action": "schedule"})
    assert response.status_code == 422
