"""Engine request guard: Host/Origin allowlist and constant-time token check."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from engine import server as server_mod
from engine.request_guard import host_allowed, origin_allowed
from engine.server import build_app

TOKEN = "test-token-request-guard"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def app(tmp_db):
    return build_app(token=TOKEN)


@pytest.mark.parametrize(
    "host,ok",
    [
        ("127.0.0.1", True),
        ("127.0.0.1:51234", True),
        ("localhost:5173", True),
        ("LOCALHOST:1", True),
        ("evil.example", False),
        ("evil.example:51234", False),
        ("127.0.0.1.evil.example:80", False),
        ("[::1]:51234", False),
        ("", False),
        (None, False),
    ],
)
def test_host_allowed(host, ok):
    assert host_allowed(host) is ok


@pytest.mark.parametrize(
    "origin,ok",
    [
        (None, True),
        ("null", False),
        ("http://localhost:5173", True),
        ("http://127.0.0.1:9999", True),
        ("https://evil.example", False),
        ("http://evil.example", False),
        ("http://localhost.evil.example", False),
        ("file://", True),
        ("file:///etc/passwd", False),
        ("chrome-extension://abc", False),
    ],
)
def test_origin_allowed(origin, ok):
    assert origin_allowed(origin) is ok


def test_loopback_request_with_token_passes(app):
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        assert c.get("/health", headers=AUTH).status_code == 200


def test_foreign_host_is_refused_even_with_token(app):
    # A rebinding page reaches 127.0.0.1 but sends its own name in Host.
    with TestClient(app, base_url="http://attacker.example:50000") as c:
        r = c.get("/health", headers=AUTH)
    assert r.status_code == 403


def test_web_origin_is_refused_even_with_token(app):
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        r = c.get("/health", headers={**AUTH, "Origin": "https://attacker.example"})
    assert r.status_code == 403


def test_packaged_renderer_fetch_without_origin_passes(app):
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        r = c.get("/health", headers=AUTH)
    assert r.status_code == 200


def test_null_origin_is_refused(app):
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        r = c.get("/health", headers={**AUTH, "Origin": "null"})
    assert r.status_code == 403


def test_websocket_from_packaged_renderer_origin_is_accepted(app):
    # Electron's file:// page sends exactly "file://" on WebSocket handshakes.
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        with c.websocket_connect(
            f"ws://127.0.0.1/stream?token={TOKEN}", headers={"Origin": "file://"}
        ) as ws:
            ws.send_json({"ticker": "AAPL", "trade_date": "2026-05-09"})
            assert ws.receive_json()["type"]


def test_websocket_from_web_origin_is_refused(app):
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        with pytest.raises(WebSocketDisconnect):
            with c.websocket_connect(
                f"ws://127.0.0.1/stream?token={TOKEN}", headers={"Origin": "https://attacker.example"}
            ) as ws:
                ws.receive_json()


def test_wrong_token_still_refused(app):
    with TestClient(app, base_url="http://127.0.0.1:50000") as c:
        assert c.get("/health", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_token_compare_is_constant_time(monkeypatch):
    calls = []
    real = server_mod.hmac.compare_digest

    def spy(a, b):
        calls.append((a, b))
        return real(a, b)

    monkeypatch.setattr(server_mod.hmac, "compare_digest", spy)
    assert server_mod._token_matches(TOKEN, TOKEN) is True
    assert server_mod._token_matches("x" * len(TOKEN), TOKEN) is False
    assert server_mod._token_matches(None, TOKEN) is False
    assert len(calls) == 2
