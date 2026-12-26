"""A run that ends without session.complete still counts toward the caps.

Such a run writes no sessions row, so its real (partial) cost is settled on
the reservation with unrecorded=1 and added to spend. A completed run is
settled with unrecorded=0, since its sessions row carries the cost.
"""

from __future__ import annotations

import sqlite3

import pytest

from engine import cost_guard, live_debate
from engine.live_debate import _Agent
from engine.tests.test_live_debate_failure_paths import _FakeAdapter, _api_key_config


def _open_caps():
    cost_guard.update_config(
        enabled=True, cap_daily_usd=100.0, cap_weekly_usd=100.0,
        cap_monthly_usd=100.0, cap_sessions_per_day=100,
    )


def _row(rid):
    with sqlite3.connect(str(cost_guard._db_path)) as conn:
        return conn.execute(
            "SELECT finalized, finalized_cost_usd, unrecorded FROM cost_reservations WHERE id=?",
            (rid,),
        ).fetchone()


def test_unrecorded_finalized_cost_counts_and_recorded_does_not(tmp_db):
    _open_caps()
    a = cost_guard.reserve(model="gpt-4o-mini", auth_kind="api_key", max_tokens=400, override=False)
    b = cost_guard.reserve(model="gpt-4o-mini", auth_kind="api_key", max_tokens=400, override=False)
    assert cost_guard.finalize_reservation(a.reservation_id, actual_cost_usd=0.25, unrecorded=True)
    assert cost_guard.finalize_reservation(b.reservation_id, actual_cost_usd=0.40)
    spend, _ = cost_guard.get_state()
    assert spend.daily_usd == pytest.approx(0.25)
    assert spend.monthly_usd == pytest.approx(0.25)
    # Settling again changes nothing.
    assert not cost_guard.finalize_reservation(a.reservation_id, actual_cost_usd=9.0, unrecorded=True)
    assert cost_guard.get_state()[0].daily_usd == pytest.approx(0.25)


def test_a_run_swept_after_its_ttl_still_records_its_cost(tmp_db):
    _open_caps()
    r = cost_guard.reserve(model="gpt-4o-mini", auth_kind="api_key", max_tokens=400, override=False)
    with sqlite3.connect(str(cost_guard._db_path)) as conn:
        conn.execute("UPDATE cost_reservations SET finalized = 1 WHERE id = ?", (r.reservation_id,))
    assert cost_guard.finalize_reservation(r.reservation_id, actual_cost_usd=0.3, unrecorded=True)
    assert cost_guard.get_state()[0].daily_usd == pytest.approx(0.3)


def test_old_database_gains_the_column(tmp_db):
    cost_guard.initialize()
    with sqlite3.connect(str(cost_guard._db_path)) as conn:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(cost_reservations)")}
    assert "unrecorded" in cols


@pytest.mark.asyncio
async def test_a_run_stopped_partway_is_settled_as_unrecorded(monkeypatch, tmp_db):
    _open_caps()
    r = cost_guard.reserve(model="gpt-4o-mini", auth_kind="api_key", max_tokens=400, override=False)
    fake = _FakeAdapter(script=[("Trend is bullish.", 100_000, 50_000), ("never reached", 1, 1)])
    monkeypatch.setattr(live_debate, "_AGENTS", [
        _Agent(name="technical_analyst", phase="analysts", system_prompt="t"),
        _Agent(name="portfolio_manager", phase="decision", system_prompt="p"),
    ])
    monkeypatch.setattr(live_debate, "adapter_for", lambda _cfg: fake)
    gen = live_debate.live_debate(
        ticker="NVDA", trade_date="2026-05-24", summary=None, headlines=None,
        config=_api_key_config(), reservation_id=r.reservation_id,
    )
    async for ev in gen:
        if ev.get("type") == "agent.message":
            break
    await gen.aclose()  # the user stopped the run
    finalized, cost, unrecorded = _row(r.reservation_id)
    assert finalized == 1 and unrecorded == 1 and cost > 0
    assert cost_guard.get_state()[0].daily_usd == pytest.approx(cost)
