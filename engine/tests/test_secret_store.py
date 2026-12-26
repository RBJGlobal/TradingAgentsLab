"""The credential store fed by the main process over stdin."""

from __future__ import annotations

import io
import json

import pytest

from engine import redact
from engine.secret_store import MAX_LINE_BYTES, SecretStore, read_pushes

KEY = "CANARYstoreKEY0001xyz"


@pytest.fixture(autouse=True)
def _fresh_redact():
    redact._reset_for_tests()
    yield
    redact._reset_for_tests()


def _line(seq, secrets, kind="secrets"):
    return (json.dumps({"seq": seq, "type": kind, "secrets": secrets}) + "\n").encode()


def _run(lines: bytes, store=None):
    store = store or SecretStore()
    out = io.StringIO()
    read_pushes(io.BytesIO(lines), store, out)
    acks = [json.loads(x)["ack"] for x in out.getvalue().splitlines()]
    return store, acks


def test_push_is_applied_and_acknowledged():
    store, acks = _run(_line(1, {
        "llm": {"openai": KEY, "bogus": "x" * 20},
        "oauth_openai": {"access": "acc-" + KEY, "expires": 5, "account_id": "acct"},
        "alpaca": {"key_id": "PKID00000001", "secret": "SECRETVALUE0001"},
        "alpha_vantage": "AVKEY0000000001",
        "telegram_token": "123456789:" + "A" * 35,
        "webhooks": [{"id": "w1", "url": "https://hooks.example/x", "secret": "s3cretvalue"}, {"id": "bad"}],
    }))
    assert acks == [1]
    assert store.llm_key("openai") == KEY
    assert store.llm_key("bogus") is None
    assert store.oauth_openai() == {"access": "acc-" + KEY, "expires": 5, "account_id": "acct"}
    assert store.alpaca() == ("PKID00000001", "SECRETVALUE0001")
    assert store.alpha_vantage() == "AVKEY0000000001"
    assert store.telegram_token().startswith("123456789:")
    assert [h["id"] for h in store.webhooks()] == ["w1"]


def test_each_push_replaces_the_whole_store():
    store, acks = _run(_line(1, {"llm": {"openai": KEY}}) + _line(2, {"llm": {"anthropic": KEY}}))
    assert acks == [1, 2]
    assert store.llm_key("openai") is None
    assert store.llm_key("anthropic") == KEY


def test_stale_push_is_acknowledged_but_not_applied():
    store, acks = _run(_line(2, {"llm": {"openai": KEY}}) + _line(1, {"llm": {}}))
    assert acks == [2, 1]
    assert store.llm_key("openai") == KEY


@pytest.mark.parametrize("bad", [
    b"not json\n",
    b'{"seq": 1, "type": "other", "secrets": {}}\n',
    b'{"seq": "1", "type": "secrets", "secrets": {}}\n',
    b'{"seq": 0, "type": "secrets", "secrets": {}}\n',
    b'{"seq": true, "type": "secrets", "secrets": {}}\n',
    b'{"seq": 1, "type": "secrets", "secrets": []}\n',
    b"\xff\xfe\n",
])
def test_invalid_lines_are_dropped(bad, capsys):
    store, acks = _run(bad + _line(3, {"llm": {"openai": KEY}}))
    assert acks == [3]
    assert store.llm_key("openai") == KEY
    assert KEY not in capsys.readouterr().err


def test_oversized_line_is_dropped_without_echo(capsys):
    huge = b'{"seq": 1, "type": "secrets", "secrets": {"llm": {"openai": "' + b"Z" * (MAX_LINE_BYTES + 10) + b'"}}}\n'
    store, acks = _run(huge + _line(2, {"llm": {"openai": KEY}}))
    assert acks == [2]
    assert store.llm_key("openai") == KEY
    assert "ZZZZ" not in capsys.readouterr().err


def test_eof_keeps_the_last_store():
    store, _ = _run(_line(1, {"llm": {"openai": KEY}}))
    assert store.llm_key("openai") == KEY  # reader returned on EOF; values kept


def test_values_are_registered_for_redaction():
    _run(_line(1, {"llm": {"openai": KEY}}))
    assert KEY not in redact.redact(f"error mentioning {KEY}")


def test_repr_never_shows_values():
    store, _ = _run(_line(1, {"llm": {"openai": KEY}, "telegram_token": "123456789:" + "B" * 35}))
    for text in (repr(store), str(store), f"{store}", f"{store!r}"):
        assert KEY not in text and "BBBB" not in text
    assert "seq=1" in repr(store)
