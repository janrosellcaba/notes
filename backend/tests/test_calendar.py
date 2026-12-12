"""Google Calendar integration against a fake Google."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from httpx import AsyncClient

from tests.conftest import running_app
from tests.helpers import ADMIN_PASSWORD, ADMIN_USERNAME, build_settings

RANGE = {"start": "2026-12-01T00:00:00+01:00", "end": "2027-01-01T00:00:00+01:00"}


class FakeGoogle:
    def __init__(self) -> None:
        self.refresh_ok = True
        self.refresh_ttl = 3600
        self.refreshes = 0
        self.revoked: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith("https://oauth2.googleapis.com/token"):
            form = parse_qs(request.content.decode())
            if form["grant_type"] == ["authorization_code"]:
                assert form["code"] == ["good-code"]
                assert form["redirect_uri"] == ["https://notes.janrosell.com/api/oauth/google/callback"]
                # Already expired, so the next call must refresh.
                return httpx.Response(200, json={"access_token": "a1", "refresh_token": "r1", "expires_in": 0})
            self.refreshes += 1
            if not self.refresh_ok:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": "a2", "expires_in": self.refresh_ttl})
        if url.startswith("https://oauth2.googleapis.com/revoke"):
            self.revoked.append(parse_qs(request.content.decode())["token"][0])
            return httpx.Response(200)
        if url.startswith("https://openidconnect.googleapis.com/v1/userinfo"):
            return httpx.Response(200, json={"email": "Jan@Example.com"})
        if "/users/me/calendarList" in url:
            return httpx.Response(
                200,
                json={
                    "items": [
                        {"id": "jan@example.com", "summary": "Jan", "primary": True, "backgroundColor": "#123456"},
                        {"id": "team#group@x", "summary": "Team", "selected": False, "backgroundColor": "#abcdef"},
                    ]
                },
            )
        if "/calendars/" in url and url.split("?")[0].endswith("/events"):
            assert request.headers["authorization"] == "Bearer a2"
            assert "team%23group%40x" not in url, "inactive calendars are not fetched"
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "id": "e1",
                            "summary": "Client call",
                            "start": {"dateTime": "2026-12-14T10:00:00+01:00"},
                            "end": {"dateTime": "2026-12-14T11:00:00+01:00"},
                            "htmlLink": "https://calendar.google.com/e1",
                        },
                        {"id": "e2", "summary": "Holiday", "start": {"date": "2026-12-25"}, "end": {"date": "2026-12-26"}},
                        {"id": "e3", "status": "cancelled", "start": {"date": "2026-12-20"}},
                        {
                            "id": "e4",
                            "summary": "Declined",
                            "start": {"dateTime": "2026-12-15T10:00:00+01:00"},
                            "end": {"dateTime": "2026-12-15T11:00:00+01:00"},
                            "attendees": [{"self": True, "responseStatus": "declined"}],
                        },
                    ]
                },
            )
        return httpx.Response(404, text=f"unexpected {url}")


@pytest.fixture
async def google(tmp_path: Path, admin_password_hash: str) -> AsyncIterator[tuple[AsyncClient, FakeGoogle]]:
    settings = build_settings(
        tmp_path,
        admin_password_hash,
        google_client_id="client-id",
        google_client_secret="client-secret",
    )
    fake = FakeGoogle()
    async with running_app(settings) as (app, http):
        fake.app = app  # type: ignore[attr-defined]
        await app.state.http.aclose()  # type: ignore[attr-defined]
        app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))  # type: ignore[attr-defined]
        login = await http.post("/api/auth/login", json={"username": ADMIN_USERNAME, "password": ADMIN_PASSWORD})
        assert login.status_code == 200
        yield http, fake


async def _connect(http: AsyncClient) -> None:
    start = await http.get("/api/calendar/google/connect")
    assert start.status_code == 302
    location = urlparse(start.headers["location"])
    query = parse_qs(location.query)
    assert location.netloc == "accounts.google.com"
    assert query["access_type"] == ["offline"]
    assert "calendar.readonly" in query["scope"][0]
    done = await http.get(
        "/api/oauth/google/callback", params={"code": "good-code", "state": query["state"][0]}
    )
    assert done.status_code == 302
    assert done.headers["location"].startswith("/settings?calendar=connected")


async def test_connect_lists_calendars_and_events(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, fake = google
    await _connect(http)

    accounts = (await http.get("/api/calendar/accounts")).json()
    assert accounts["configured"] is True
    [account] = accounts["accounts"]
    assert account["email"] == "jan@example.com"
    assert {(s["name"], s["active"]) for s in account["sources"]} == {("Jan", True), ("Team", False)}
    assert "refresh_token" not in json.dumps(accounts)

    events = (await http.get("/api/calendar/events", params=RANGE)).json()
    assert events["reconnect"] == []
    assert [(e["title"], e["all_day"]) for e in events["events"]] == [("Client call", False), ("Holiday", True)]
    assert events["events"][0]["color"] == "#123456"
    assert fake.refreshes == 1


async def test_callback_rejects_a_forged_state(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, _fake = google
    await http.get("/api/calendar/google/connect")
    response = await http.get("/api/oauth/google/callback", params={"code": "good-code", "state": "forged"})
    assert response.headers["location"].startswith("/settings?calendar=error")
    assert (await http.get("/api/calendar/accounts")).json()["accounts"] == []


async def test_toggling_a_calendar(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, _fake = google
    await _connect(http)
    account = (await http.get("/api/calendar/accounts")).json()["accounts"][0]
    jan = next(s for s in account["sources"] if s["name"] == "Jan")
    assert (await http.patch(f"/api/calendar/sources/{jan['id']}", json={"active": False})).status_code == 204
    assert (await http.get("/api/calendar/events", params=RANGE)).json()["events"] == []


async def test_revoked_grant_asks_to_reconnect(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, fake = google
    fake.refresh_ttl = 0
    await _connect(http)
    fake.refresh_ok = False
    events = (await http.get("/api/calendar/events", params=RANGE)).json()
    assert events == {"events": [], "reconnect": ["jan@example.com"]}
    assert (await http.get("/api/calendar/accounts")).json()["accounts"][0]["needs_reconnect"] is True


async def test_disconnect_revokes_and_forgets(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, fake = google
    await _connect(http)
    account = (await http.get("/api/calendar/accounts")).json()["accounts"][0]
    assert (await http.delete(f"/api/calendar/accounts/{account['id']}")).status_code == 204
    assert fake.revoked == ["r1"]
    assert (await http.get("/api/calendar/accounts")).json()["accounts"] == []


async def test_range_is_bounded(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, _fake = google
    too_long = {"start": "2026-01-01T00:00:00Z", "end": "2026-06-01T00:00:00Z"}
    assert (await http.get("/api/calendar/events", params=too_long)).status_code == 422
    naive = {"start": "2026-12-01T00:00:00", "end": "2026-12-02T00:00:00"}
    assert (await http.get("/api/calendar/events", params=naive)).status_code == 422


async def test_calendar_off_without_credentials(authed: tuple[object, AsyncClient]) -> None:
    _app, http = authed
    assert (await http.get("/api/calendar/accounts")).json() == {"configured": False, "accounts": []}
    assert (await http.get("/api/calendar/google/connect")).status_code == 503
    assert (await http.get("/api/calendar/events", params=RANGE)).json() == {"events": [], "reconnect": []}


async def test_calendar_needs_login(client: tuple[object, AsyncClient]) -> None:
    _app, http = client
    assert (await http.get("/api/calendar/accounts")).status_code == 401
    assert (await http.get("/api/oauth/google/callback", params={"code": "x", "state": "y"})).status_code == 401


async def test_deleting_the_account_forgets_its_calendars(google: tuple[AsyncClient, FakeGoogle]) -> None:
    http, fake = google
    await _connect(http)
    response = await http.request("DELETE", "/api/auth/account", json={"password": ADMIN_PASSWORD})
    assert response.status_code == 204, response.text
    db = fake.app.state.db  # type: ignore[attr-defined]
    assert (await db.fetchone("SELECT COUNT(*) AS n FROM calendar_accounts"))["n"] == 0
    assert (await db.fetchone("SELECT COUNT(*) AS n FROM calendar_sources"))["n"] == 0
