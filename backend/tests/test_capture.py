"""Quick capture from anywhere: parser, /api/capture, Telegram bot and Fathom webhook."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from collections.abc import AsyncIterator
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from httpx import AsyncClient

from app.schemas.project import ContextRef, Project
from app.services.capture import parse_date_token, parse_quick_task, project_in_text
from app.services.fathom import verify_signature
from app.services.telegram import brief_due, webhook_secret
from tests.conftest import running_app
from tests.helpers import ADMIN_PASSWORD, ADMIN_USERNAME, build_settings

TODAY = "2026-12-12"  # a Saturday


def _project(pid: str, name: str) -> Project:
    ctx = ContextRef(id="c", slug="feina", name="Feina", color="#000000")
    return Project(
        id=pid, name=name, color="#000", color_override=None, context=ctx,
        archived_at=None, created_at="", updated_at="",
    )


PROJECTS = [_project("p1", "Metalogràfica"), _project("p2", "Dot intern"), _project("p3", "Dotze")]


def test_parse_matches_the_frontend_rules() -> None:
    parsed = parse_quick_task("Trucar a la Marta #metalo demà !", PROJECTS, TODAY)
    assert parsed.title == "Trucar a la Marta"
    assert parsed.project is not None and parsed.project.id == "p1"
    assert parsed.due_on == "2026-12-13"
    assert parsed.priority == "high"
    # Ambiguous prefix stays in the title; !! is urgent.
    parsed = parse_quick_task("revisar #dot !!", PROJECTS, TODAY)
    assert parsed.project is None and parsed.title == "revisar #dot" and parsed.priority == "urgent"


def test_dates() -> None:
    assert parse_date_token("dissabte", TODAY) == "2026-12-19"  # never today
    assert parse_date_token("dl", TODAY) == "2026-12-14"
    assert parse_date_token("avui", TODAY) == TODAY
    assert parse_date_token("1/1", TODAY) == "2027-01-01"  # past day rolls over
    assert parse_date_token("31/12", TODAY) == "2026-12-31"
    assert parse_date_token("30/2", TODAY) is None
    assert parse_date_token("mar", TODAY) is None  # Catalan word, not martes


def test_project_in_text_prefers_longest_and_refuses_ties() -> None:
    assert project_in_text("Seguiment METALOGRAFICA setmanal", PROJECTS).id == "p1"  # type: ignore[union-attr]
    assert project_in_text("Reunió Dotze", PROJECTS).id == "p3"  # type: ignore[union-attr]
    assert project_in_text("Res a veure", PROJECTS) is None


def test_brief_schedule() -> None:
    tz = ZoneInfo("Europe/Madrid")
    settings = build_settings(Path("/tmp"), "x", telegram_bot_token="t", telegram_chat_id="1")
    monday = datetime(2026, 12, 14, 8, 31, tzinfo=tz)
    assert brief_due(monday, settings, None)
    assert not brief_due(monday, settings, "2026-12-14")
    assert not brief_due(monday.replace(hour=8, minute=0), settings, None)
    assert not brief_due(monday.replace(hour=13), settings, None)
    assert not brief_due(datetime(2026, 12, 12, 9, 0, tzinfo=tz), settings, None)  # Saturday


async def test_capture_endpoint(authed: tuple[object, AsyncClient]) -> None:
    _, http = authed
    project = (await http.post("/api/projects", json={"name": "Metalogràfica", "context_id": "ctx_job1"})).json()
    response = await http.post("/api/capture", json={"text": "Enviar oferta #metal dl !!", "today": TODAY})
    assert response.status_code == 201, response.text
    item = response.json()
    assert item["title"] == "Enviar oferta"
    assert item["project"]["id"] == project["id"]
    assert item["due_on"] == "2026-12-14"
    assert item["priority"] == "urgent"
    assert (await http.post("/api/capture", json={"text": "   "})).status_code == 422


class FakeTelegram:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/sendMessage"):
            self.sent.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True})


@pytest.fixture
async def bot(tmp_path: Path, admin_password_hash: str) -> AsyncIterator[tuple[object, AsyncClient, FakeTelegram]]:
    settings = build_settings(
        tmp_path, admin_password_hash, telegram_bot_token="123:abc", telegram_chat_id="42",
        fathom_webhook_secret="whsec_" + base64.b64encode(b"fathom-key").decode(),
    )
    async with running_app(settings) as (app, http):
        fake = FakeTelegram()
        app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))  # type: ignore[attr-defined]
        login = await http.post("/api/auth/login", json={"username": ADMIN_USERNAME, "password": ADMIN_PASSWORD})
        assert login.status_code == 200
        yield app, http, fake


def _update(chat: int, text: str) -> dict:
    return {"update_id": 1, "message": {"message_id": 1, "chat": {"id": chat}, "text": text}}


async def test_telegram_requires_the_secret(bot) -> None:
    _, http, fake = bot
    response = await http.post("/api/telegram/webhook", json=_update(42, "hola"))
    assert response.status_code == 401
    assert fake.sent == []


async def test_telegram_captures_each_line_and_ignores_strangers(bot) -> None:
    app, http, fake = bot
    headers = {"X-Telegram-Bot-Api-Secret-Token": webhook_secret(app.state.settings)}
    await http.post("/api/projects", json={"name": "Metalogràfica", "context_id": "ctx_job1"})
    await http.post("/api/telegram/webhook", json=_update(7, "intrús"), headers=headers)
    assert fake.sent == []
    response = await http.post(
        "/api/telegram/webhook", json=_update(42, "Pressupost #metalo demà !\nComprar paper"), headers=headers
    )
    assert response.status_code == 200
    assert len(fake.sent) == 1 and fake.sent[0]["chat_id"] == "42"
    assert "Pressupost" in fake.sent[0]["text"] and "#Metalogràfica" in fake.sent[0]["text"]
    titles = {i["title"] for i in (await http.get("/api/items", params={"type": "task"})).json()["items"]}
    assert {"Pressupost", "Comprar paper"} <= titles
    assert "intrús" not in titles


async def test_telegram_brief_command(bot) -> None:
    app, http, fake = bot
    headers = {"X-Telegram-Bot-Api-Secret-Token": webhook_secret(app.state.settings)}
    await http.post("/api/capture", json={"text": "Tasca d'avui avui"})
    await http.post("/api/telegram/webhook", json=_update(42, "/avui"), headers=headers)
    assert "Bon dia" in fake.sent[-1]["text"]
    assert "Tasca d&#x27;avui" in fake.sent[-1]["text"] or "Tasca d'avui" in fake.sent[-1]["text"]


def _sign(secret: str, event_id: str, stamp: str, body: bytes) -> str:
    key = base64.b64decode(secret.removeprefix("whsec_"))
    digest = hmac.new(key, f"{event_id}.{stamp}.".encode() + body, hashlib.sha256).digest()
    return "v1," + base64.b64encode(digest).decode()


def test_fathom_signature() -> None:
    secret = "whsec_" + base64.b64encode(b"k").decode()
    body = b'{"a":1}'
    headers = {"webhook-id": "m1", "webhook-timestamp": "1000", "webhook-signature": "v1,bogus " + _sign(secret, "m1", "1000", body)}
    assert verify_signature(secret, headers, body, now=1100) == "m1"
    with pytest.raises(Exception):
        verify_signature(secret, headers, b'{"a":2}', now=1100)
    with pytest.raises(Exception):
        verify_signature(secret, headers, body, now=2000)  # outside the 5-minute window


async def test_fathom_webhook_creates_my_open_action_items_once(bot) -> None:
    app, http, fake = bot
    project = (await http.post("/api/projects", json={"name": "Metalogràfica", "context_id": "ctx_job1"})).json()
    payload = {
        "title": "Weekly",
        "meeting_title": "Seguiment setmanal",
        "share_url": "https://fathom.video/share/x",
        "url": "https://fathom.video/x",
        "recorded_by": {"name": "Jan", "email": "jan@dot.com", "email_domain": "dot.com", "team": None},
        "calendar_invitees": [
            {"name": "Marta", "email": "marta@metalografica.com", "email_domain": "metalografica.com", "is_external": True}
        ],
        "action_items": [
            {"description": "Send revised proposal", "user_generated": False, "completed": False,
             "recording_timestamp": "00:10:45", "recording_playback_url": "https://fathom.video/x?t=645",
             "assignee": {"name": "Jan", "email": "JAN@dot.com", "team": None}},
            {"description": "Already done", "user_generated": False, "completed": True,
             "recording_timestamp": "00:11:00", "recording_playback_url": "https://fathom.video/x?t=660",
             "assignee": {"name": "Jan", "email": "jan@dot.com", "team": None}},
            {"description": "Client's homework", "user_generated": False, "completed": False,
             "recording_timestamp": "00:12:00", "recording_playback_url": "https://fathom.video/x?t=720",
             "assignee": {"name": "Marta", "email": "marta@metalografica.com", "team": None}},
        ],
    }
    body = json.dumps(payload).encode()
    stamp = str(int(time.time()))
    secret = app.state.settings.fathom_webhook_secret
    headers = {
        "content-type": "application/json",
        "webhook-id": "msg_1",
        "webhook-timestamp": stamp,
        "webhook-signature": _sign(secret, "msg_1", stamp, body),
    }
    first = await http.post("/api/fathom/webhook", content=body, headers=headers)
    assert first.status_code == 200, first.text
    assert first.json() == {"created": 1}
    again = await http.post("/api/fathom/webhook", content=body, headers=headers)
    assert again.json() == {"created": 0}
    tasks = (await http.get("/api/items", params={"type": "task"})).json()["items"]
    assert [t["title"] for t in tasks] == ["Send revised proposal"]
    assert tasks[0]["project"]["id"] == project["id"]  # matched by the client's email domain
    assert "fathom.video/x?t=645" in tasks[0]["body_md"]
    assert "Send revised proposal" in fake.sent[-1]["text"]
    bad = dict(headers, **{"webhook-id": "msg_2"})
    assert (await http.post("/api/fathom/webhook", content=body, headers=bad)).status_code == 401
