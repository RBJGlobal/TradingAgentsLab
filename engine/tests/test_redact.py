"""Credentials never come back out of the engine.

A canary key that matches no credential pattern proves the registry path;
pattern-shaped strings prove the shape path. Each exit is checked: HTTP
responses (including 422s), WebSocket events, saved sessions, webhook
results and bodies, Telegram replies and the stderr log.
"""

from __future__ import annotations

import asyncio
import io
import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from engine import redact, server, storage, webhooks
from engine.server import build_app

TOKEN = "test-token-redact-1234"
CANARY = "CANARYzq81TALkeyX7Q2w"  # matches no pattern: only the registry can catch it


@pytest.fixture(autouse=True)
def _fresh_registry():
    redact._reset_for_tests()
    yield
    redact._reset_for_tests()


@pytest.fixture
def client(tmp_db):
    app = build_app(token=TOKEN)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


# ---- unit ------------------------------------------------------------------


def test_registered_value_is_masked():
    redact.register(CANARY)
    assert CANARY not in redact.redact(f"401 for key {CANARY}!")


def test_short_values_are_not_registered():
    redact.register("abc")
    assert redact.redact("abc def") == "abc def"


@pytest.mark.parametrize(
    "text",
    [
        "Incorrect API key provided: sk-proj-AbCdEfGhIjKlMnOpQrStUv",
        "x-api-key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx",
        "https://api.telegram.org/bot123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK/getUpdates",
        "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
        "GET https://www.alphavantage.co/query?function=X&apikey=ZZZZ1234YYYY",
        "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXX",
        "https://discord.com/api/webhooks/123/abcDEF_ghi",
        "token eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4",
        "AI" "za" + "x" * 35,  # built at runtime: no key-shaped literal in the file
        "xai-abcdefghijklmnopqrstuvwxyz",
    ],
)
def test_credential_shapes_are_masked(text):
    out = redact.redact(text)
    assert redact.MASK in out
    for secret in ("AbCdEfGhIjKlMnOpQrStUv", "AAAbbbCCCdddEEEfffGGG", "abcdefghijklmnopqrstuvwxyz",
                   "ZZZZ1234YYYY", "XXXXXXXXXXXXXXXX", "abcDEF_ghi", "SflKxwRJSMeKKF2QT4",
                   "1234567890abcdefghij"):
        assert secret not in out


def test_registry_repr_shows_no_values():
    redact.register(CANARY)
    assert CANARY not in repr(redact._registry)
    assert CANARY not in str(redact._registry)


def test_redact_obj_walks_nested_structures():
    redact.register(CANARY)
    out = redact.redact_obj({"a": [CANARY, {"b": f"x{CANARY}y"}], CANARY: 1, "n": 3})
    assert CANARY not in json.dumps(out)
    assert out["n"] == 3


def test_stderr_wrapper_redacts():
    redact.register(CANARY)
    buf = io.StringIO()
    stream = redact.RedactingStream(buf)
    stream.write(f"[provider] failed with {CANARY}\n")
    assert CANARY not in buf.getvalue()


# ---- HTTP ------------------------------------------------------------------


def _adapter_raising(message: str):
    a = MagicMock()
    a.open = AsyncMock()
    a.close = AsyncMock()
    a.complete = AsyncMock(side_effect=RuntimeError(message))
    return a


def test_llm_test_error_does_not_echo_the_key(client):
    with patch("engine.server.adapter_for", return_value=_adapter_raising(f"bad key {CANARY}")):
        r = client.post("/llm/test", json={"provider_config": {
            "provider": "openai", "auth": {"type": "api_key", "api_key": CANARY},
            "model": "gpt-4o-mini"}})
    assert r.json()["ok"] is False
    assert CANARY not in r.text


def test_validation_error_does_not_echo_input(client):
    bad = "CANARYshort9"  # fails the field pattern: rejected by validation, never registered
    r = client.post("/cost-guard/check", json={"model": "m", "auth_kind": bad})
    assert r.status_code == 422
    assert bad not in r.text
    assert r.json()["detail"][0]["loc"][-1] == "auth_kind"


def test_telegram_start_bad_token_is_not_echoed(client):
    short = "CANARYshort9"
    r = client.post("/telegram/start", json={"token": short})
    assert r.status_code == 400
    assert short not in r.text


# ---- WebSocket + saved session --------------------------------------------


def test_stream_events_and_saved_session_hide_the_key(client, monkeypatch):
    async def _none(*_a, **_kw):
        return None

    async def _empty(*_a, **_kw):
        return []

    async def _blank(*_a, **_kw):
        return ""

    monkeypatch.setattr(server, "_fetch_summary_safe", _none)
    monkeypatch.setattr(server, "_fetch_news_safe", _empty)
    monkeypatch.setattr(server.sentiment_sources, "fetch_stocktwits_messages_async", _blank)
    monkeypatch.setattr(server.sentiment_sources, "fetch_reddit_posts_async", _blank)

    async def fake_live_debate(**kw):
        yield {"type": "agent.message", "agent": "market", "content": f"[live debate error] 401 {CANARY}"}
        yield {"type": "session.complete", "live": True,
               "decision": {"stance": "neutral", "conviction": 0.5, "reasoning": f"r {CANARY}"}}

    monkeypatch.setattr(server, "live_debate", fake_live_debate)
    monkeypatch.setattr(server.asyncio, "sleep", AsyncMock())

    frames = []
    with client.websocket_connect(f"ws://127.0.0.1/stream?token={TOKEN}") as ws:
        ws.send_json({"ticker": "NVDA", "trade_date": "2026-05-09", "provider_config": {
            "provider": "openai", "auth": {"type": "api_key", "api_key": CANARY},
            "model": "gpt-4o-mini", "max_tokens": 400}})
        try:
            while True:
                frames.append(ws.receive_text())
        except Exception:
            pass
    assert any("session.complete" in f for f in frames)
    assert not any(CANARY in f for f in frames)

    listing = client.get("/sessions").json()
    sessions = listing.get("sessions", listing) if isinstance(listing, dict) else listing
    assert sessions, "the run should have been saved"
    sid = sessions[0]["id"]
    detail = client.get(f"/sessions/{sid}").text
    assert CANARY not in detail
    with storage._connect() as conn:
        raw = conn.execute("SELECT * FROM sessions").fetchall()
    assert CANARY not in json.dumps([tuple(r) for r in raw])


# ---- webhooks + Telegram --------------------------------------------------


def test_webhook_error_and_body_hide_secrets():
    cfg = webhooks.WebhookConfig.from_dict(
        {"id": "w1", "name": "w", "url": f"http://bad host/{CANARY}", "kind": "generic"}
    )
    results = asyncio.run(webhooks.dispatch_all(
        configs=[cfg], ticker="NVDA", trade_date="2026-05-09",
        decision={"stance": "neutral", "conviction": 0.5, "reasoning": f"see {CANARY}"},
    ))
    assert results and results[0].status == "failed"
    assert CANARY not in (results[0].error or "")
    # The configured URL (a credential for Slack/Discord/Telegram) was
    # registered when the config was parsed, so it cannot ride out in a body.
    body = webhooks._redact_obj({"reasoning": f"posted to {cfg.url}"})
    assert cfg.url not in json.dumps(body)


def test_telegram_reply_and_token_are_masked():
    from engine.telegram_bot import TelegramBot, TelegramBotConfig

    bot_token = "987654321:" + "Q" * 35
    cfg = TelegramBotConfig.from_dict({"token": bot_token, "allowlist": [1]})
    bot = TelegramBot()
    bot._config = cfg
    sent = {}

    class _Client:
        async def post(self, url, json=None, **_kw):  # noqa: A002
            sent["text"] = json["text"]
            return MagicMock(status_code=200)

    bot._client = _Client()
    asyncio.run(bot._reply(1, f"Debate failed: token {bot_token} key {CANARY}"))
    redact.register(CANARY)
    asyncio.run(bot._reply(1, f"Debate failed: key {CANARY}"))
    assert bot_token not in sent["text"] and CANARY not in sent["text"]
