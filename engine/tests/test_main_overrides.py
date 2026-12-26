"""The frozen engine ignores token and port overrides from its environment."""

from __future__ import annotations

import sys

from engine import __main__ as entry


def test_dev_engine_honors_overrides(monkeypatch):
    monkeypatch.delattr(sys, "frozen", raising=False)
    monkeypatch.setenv("TAL_ENGINE_TOKEN", "dev-token-value")
    monkeypatch.setenv("TAL_ENGINE_PORT", "45678")
    assert entry._dev_override("TAL_ENGINE_TOKEN") == "dev-token-value"
    assert entry._pick_port() == 45678


def test_frozen_engine_ignores_overrides(monkeypatch):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("TAL_ENGINE_TOKEN", "attacker-chosen")
    monkeypatch.setenv("TAL_ENGINE_PORT", "45678")
    assert entry._dev_override("TAL_ENGINE_TOKEN") is None
    assert entry._dev_override("TAL_ENGINE_PORT") is None
