"""CostGuard: a client-supplied reservation id is honored only once, only
while open, and only for the provider, auth kind and cost it was made for."""

from __future__ import annotations

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from engine import cost_guard
from engine.server import build_app

TOKEN = "test-token-claim"


def _reserve(**kw):
    args = dict(model="gpt-4o-mini", auth_kind="api_key", max_tokens=400, provider="openai")
    args.update(kw)
    return cost_guard.reserve(**args).reservation_id


def _claim(rid, **kw):
    args = dict(model="gpt-4o-mini", auth_kind="api_key", max_tokens=400, provider="openai")
    args.update(kw)
    return cost_guard.claim_reservation(rid, **args)


def test_matching_reservation_claims_once(tmp_db):
    rid = _reserve()
    assert _claim(rid) is True
    assert _claim(rid) is False


def test_unknown_id_is_refused(tmp_db):
    assert _claim("res_made_up") is False
    assert _claim("") is False


def test_finalized_reservation_is_refused(tmp_db):
    rid = _reserve()
    assert cost_guard.finalize_reservation(rid, actual_cost_usd=0.01) is True
    assert _claim(rid) is False


def test_expired_reservation_is_refused(tmp_db, monkeypatch):
    rid = _reserve()
    later = cost_guard._utcnow() + timedelta(seconds=cost_guard.RESERVATION_TTL_SECONDS + 5)
    monkeypatch.setattr(cost_guard, "_utcnow", lambda: later)
    assert _claim(rid) is False


def test_other_auth_kind_is_refused(tmp_db):
    rid = _reserve(auth_kind="oauth")  # $0 reservation
    assert _claim(rid, auth_kind="api_key") is False


def test_other_provider_is_refused(tmp_db):
    rid = _reserve(provider="openai")
    assert _claim(rid, provider="anthropic", model="claude-opus-4-1") is False


def test_cheaper_reservation_cannot_cover_dearer_run(tmp_db):
    rid = _reserve(max_tokens=50)
    assert _claim(rid, max_tokens=8000) is False


def test_old_table_gets_new_columns(tmp_db):
    import sqlite3

    # A database written by an earlier release: no provider/claimed columns.
    with sqlite3.connect(tmp_db) as conn:
        conn.execute(
            "CREATE TABLE cost_reservations (id TEXT PRIMARY KEY, created_at TEXT NOT NULL,"
            " expires_at TEXT NOT NULL, est_cost_usd REAL NOT NULL, auth_kind TEXT NOT NULL,"
            " override INTEGER NOT NULL DEFAULT 0, finalized INTEGER NOT NULL DEFAULT 0,"
            " finalized_cost_usd REAL)"
        )
    cost_guard.initialize()
    with sqlite3.connect(tmp_db) as conn:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(cost_reservations)")}
    assert {"provider", "claimed"} <= cols
    rid = _reserve()
    assert _claim(rid) is True


@pytest.fixture
def client(tmp_db):
    app = build_app(token=TOKEN)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        c.headers["Authorization"] = f"Bearer {TOKEN}"
        yield c


def _first_cost_event(client, reservation_id):
    with client.websocket_connect(f"ws://127.0.0.1/stream?token={TOKEN}") as ws:
        ws.send_json(
            {
                "ticker": "NVDA",
                "trade_date": "2026-05-09",
                "reservation_id": reservation_id,
                "provider_config": {
                    "provider": "openai",
                    "auth": {"type": "api_key", "api_key": "sk-fake"},
                    "model": "gpt-4o-mini",
                    "max_tokens": 400,
                },
            }
        )
        for _ in range(5):
            event = ws.receive_json()
            if event.get("type") == "cost.blocked":
                return event
    return None


def test_ws_made_up_reservation_does_not_skip_the_cap(client):
    client.put("/cost-guard/config", json={"cap_daily_usd": 0.001})
    evt = _first_cost_event(client, "res_made_up")
    assert evt is not None and evt["over_dimension"] == "daily"


def test_ws_finalized_reservation_does_not_skip_the_cap(client):
    rid = _reserve(auth_kind="oauth")
    cost_guard.finalize_reservation(rid, actual_cost_usd=0.0)
    client.put("/cost-guard/config", json={"cap_daily_usd": 0.001})
    evt = _first_cost_event(client, rid)
    assert evt is not None and evt["over_dimension"] == "daily"
