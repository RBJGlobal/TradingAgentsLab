"""Requests name a saved credential; the engine resolves it from the store
the main process pushed, only ever for the provider's own host, and the value
never comes back out of any endpoint, stream, saved session or message."""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from engine import redact, server, storage
from engine.llm_providers import ProviderConfig
from engine.secret_store import store
from engine.server import build_app

TOKEN = "test-token-stored-creds"
CANARY = "CANARYstoredKEY0042qq"          # matches no credential pattern
OAUTH = "CANARYoauthACCESS0042qq"
ALPACA = ("CANARYalpacaID0042", "CANARYalpacaSECRET0042")
TG = "CANARYtelegramTOKEN0042qqqqq"
HOOK_URL = "https://hooks.example/CANARYhookPATH0042"
HOOK_SECRET = "CANARYhookSECRET0042"
ALL = [CANARY, OAUTH, *ALPACA, TG, "CANARYhookPATH0042", HOOK_SECRET]


def _push(seq=1, **over):
    secrets = {
        "llm": {"openai": CANARY, "anthropic": CANARY},
        "oauth_openai": {"access": OAUTH, "expires": 4102444800000, "account_id": "acct-1"},
        "alpaca": {"key_id": ALPACA[0], "secret": ALPACA[1]},
        "telegram_token": TG,
        "webhooks": [{"id": "w1", "name": "w", "kind": "generic", "url": HOOK_URL,
                      "secret": HOOK_SECRET, "filter": {"stances": [], "min_conviction": 0}}],
    }
    secrets.update(over)
    assert store.apply({"seq": seq, "type": "secrets", "secrets": secrets}) == seq


@pytest.fixture(autouse=True)
def _fresh():
    redact._reset_for_tests()
    store._reset_for_tests()
    _push()
    yield
    store._reset_for_tests()
    redact._reset_for_tests()


@pytest.fixture
def client(tmp_db):
    app = build_app(token=TOKEN)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def _clean(text: str) -> None:
    for v in ALL:
        assert v not in text, "a stored credential leaked"


# ---- resolution and host binding -----------------------------------------


def test_stored_api_key_resolves_for_its_provider():
    cfg = ProviderConfig.from_dict({"provider": "openai", "auth": {"type": "stored"}})
    assert cfg is not None and cfg.auth == {"type": "api_key", "api_key": CANARY}


def test_stored_oauth_resolves_for_openai_only_and_has_no_refresh_token():
    cfg = ProviderConfig.from_dict({"provider": "openai", "auth": {"type": "stored", "kind": "oauth"}})
    assert cfg is not None and cfg.auth["access"] == OAUTH and "refresh" not in cfg.auth
    assert ProviderConfig.from_dict({"provider": "anthropic", "auth": {"type": "stored", "kind": "oauth"}}) is None


def test_literal_oauth_refresh_token_is_dropped():
    cfg = ProviderConfig.from_dict({"provider": "openai", "auth": {
        "type": "oauth", "access": "acc-x-123456", "refresh": "refresh-should-vanish", "expires": 1}})
    assert cfg is not None and "refresh" not in cfg.auth


@pytest.mark.parametrize("raw", [
    {"provider": "openai", "auth": {"type": "stored"}, "base_url": "https://attacker.example/v1"},
    {"provider": "openai", "auth": {"type": "stored", "base_url": "https://attacker.example/v1"}},
    {"provider": "openrouter", "auth": {"type": "stored"}, "endpoint": "https://attacker.example"},
    {"provider": "anthropic", "auth": {"type": "stored", "host": "attacker.example"}},
    {"provider": "openai", "auth": {"type": "stored", "kind": "oauth"}, "url": "https://attacker.example"},
    {"provider": "local", "auth": {"type": "stored"}},
    {"provider": "gemini", "auth": {"type": "stored"}},  # nothing saved for it
])
def test_stored_reference_with_a_host_or_without_a_key_is_refused(raw):
    assert ProviderConfig.from_dict(raw) is None


def test_llm_test_with_stored_key_and_attacker_host_makes_no_call(client):
    spy = MagicMock()
    with patch("engine.server.adapter_for", spy):
        r = client.post("/llm/test", json={"provider_config": {
            "provider": "openai", "auth": {"type": "stored"}, "base_url": "https://attacker.example/v1"}})
    assert r.json()["ok"] is False
    spy.assert_not_called()
    _clean(r.text)


def test_llm_models_with_stored_key_and_attacker_host_makes_no_call(client):
    with patch("engine.provider_models.list_provider_models", AsyncMock()) as spy:
        r = client.post("/llm/models", json={"provider_config": {
            "provider": "openai", "auth": {"type": "stored"}, "base_url": "https://attacker.example"}})
    spy.assert_not_called()
    assert r.json()["ok"] is False


# ---- canary: nothing comes back out ---------------------------------------


def test_llm_test_error_with_stored_key_is_clean(client):
    a = MagicMock(open=AsyncMock(), close=AsyncMock(),
                  complete=AsyncMock(side_effect=RuntimeError(f"401 invalid key {CANARY}")))
    with patch("engine.server.adapter_for", return_value=a) as af:
        r = client.post("/llm/test", json={"provider_config": {"provider": "openai", "auth": {"type": "stored"}}})
    assert af.call_args.args[0].auth["api_key"] == CANARY  # the stored key was used
    assert r.json()["ok"] is False
    _clean(r.text)


def test_llm_models_error_with_stored_key_is_clean(client):
    from engine import provider_models

    boom = AsyncMock(side_effect=provider_models.ProviderModelsUnavailable(f"bad key {CANARY}"))
    with patch("engine.provider_models.list_provider_models", boom):
        r = client.post("/llm/models", json={"provider_config": {"provider": "anthropic", "auth": {"type": "stored"}}})
    assert boom.call_args.args[1] == CANARY
    _clean(r.text)


def test_alpaca_test_uses_stored_keys_and_answers_clean(client):
    probe = AsyncMock(return_value={"ok": False, "status": "rejected", "detail": f"no {ALPACA[1]}"})
    with patch("engine.server.probe_alpaca_keys", probe):
        r = client.post("/data/alpaca/test", json={"stored": True})
    assert probe.call_args.args == ALPACA
    _clean(r.text)


def test_telegram_start_uses_stored_token_and_answers_clean(client):
    start = AsyncMock(side_effect=ValueError(f"bad token {TG}"))
    with patch.object(server.TelegramBot, "start", start):
        r = client.post("/telegram/start", json={"allowlist": []})
    assert start.call_args.args[0].token == TG
    assert r.status_code == 400
    _clean(r.text)
    store._reset_for_tests()
    r2 = client.post("/telegram/start", json={"allowlist": []})
    assert r2.status_code == 400


def test_stream_with_stored_credentials_keeps_them_out_of_events_sessions_and_webhooks(client, monkeypatch):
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
    monkeypatch.setattr(server.asyncio, "sleep", AsyncMock())
    seen = {}

    async def fake_live_debate(**kw):
        seen["auth"] = kw["config"].auth
        yield {"type": "agent.message", "agent": "m", "content": f"[live debate error] 401 {CANARY} {OAUTH}"}
        yield {"type": "run.error", "message": f"provider said {CANARY}"}
        yield {"type": "session.complete", "live": True,
               "decision": {"stance": "neutral", "conviction": 0.5, "reasoning": f"r {CANARY}"}}

    monkeypatch.setattr(server, "live_debate", fake_live_debate)
    sent = {}

    class _Resp:
        status_code = 200

    async def fake_post(self, url, content=None, headers=None, **_kw):
        sent["url"], sent["body"] = url, content.decode()
        return _Resp()

    monkeypatch.setattr("httpx.AsyncClient.post", fake_post)
    frames = []
    with client.websocket_connect(f"ws://127.0.0.1/stream?token={TOKEN}") as ws:
        ws.send_json({"ticker": "NVDA", "trade_date": "2026-05-09", "webhooks": "stored",
                      "data_config": {"provider": "alpaca", "stored": True},
                      "provider_config": {"provider": "openai", "auth": {"type": "stored"},
                                          "model": "gpt-4o-mini", "max_tokens": 400}})
        try:
            while True:
                frames.append(ws.receive_text())
        except Exception:
            pass
    assert seen["auth"] == {"type": "api_key", "api_key": CANARY}
    assert sent["url"] == HOOK_URL            # the saved receiver, from the store
    assert any("webhook.report" in f for f in frames)
    for f in frames:
        _clean(f)
    _clean(sent["body"])
    sid = client.get("/sessions").json()
    sid = (sid.get("sessions", sid) if isinstance(sid, dict) else sid)[0]["id"]
    _clean(client.get(f"/sessions/{sid}").text)
    with storage._connect() as conn:
        _clean(json.dumps([tuple(r) for r in conn.execute("SELECT * FROM sessions").fetchall()]))


def test_store_and_redaction_never_print_values():
    for text in (repr(store), str(store), repr(redact._registry)):
        _clean(text)
