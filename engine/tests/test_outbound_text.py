"""Model text leaving the app (webhooks, Telegram) carries no addresses,
images, formatting or mention pings, and chat apps are told not to preview."""

from __future__ import annotations

import asyncio
import re
import unicodedata

import pytest

from engine import telegram_bot, webhooks
from engine.outbound_text import plain_text

EVIL = (
    "Strong quarter. ![chart](https://track.example/beacon.png?u=1) "
    "See [the filing](https://login.example/login) or <https://auto.example/x> "
    "and https://bare.example/path?q=1 www.www-site.example "
    '<img src="https://img.example/p.gif"> [ref][1]\n[1]: https://ref.example\n'
    "@everyone **buy** _now_ `code` <!channel> <https://slack.example|click>"
)
HOSTS = ["track.example", "login.example", "auto.example", "bare.example",
         "www-site.example", "img.example", "ref.example", "slack.example"]


def test_plain_text_drops_addresses_images_and_formatting():
    out = plain_text(EVIL)
    for h in HOSTS:
        assert h not in out
    for ch in "*_`[]<>|":
        assert ch not in out
    assert "(image: chart)" in out
    assert "the filing" in out
    assert "@everyone" not in out
    assert "Strong quarter." in out


@pytest.mark.parametrize("bad", ["javascript:alert(1)", "data:text/html;base64,AAAA"])
def test_plain_text_drops_script_schemes(bad):
    out = plain_text(bad).lower()
    assert "javascript:" not in out and "data:" not in out


SPELLINGS = [
    "h*ttps://evil.example/x",
    "https:/*/evil.example/x",
    "ht`tps://evil.example/x",
    "**https:**//evil.example/x",
    "h**t*tps://evil.example/x",
    "https:vbscript://evil.example",
    "h\u200bttps://evil.example/x",
    "\uff48ttps://evil.example/x",
    "see evil.example/login",
    "visit evil.example today",
    "t.me/evilchannel",
    "tg://resolve?domain=evilbot",
    "mailto:a@evil.example",
    "203.0.113.7/login",
    "evil.lol",
    "x.icu/path",
    "evil.community",
    "\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444",
    "EVIL.TO",
    "9https://evil%2Ecom/x",
    "9https://2130706433/x",
    "9https://0x7f000001/",
    "9tg:resolve?domain=x",
    "evil\ufe0f.com",
    "evil\u034f.com",
    "evil\U000e0100.com",
    "evil\u3002com",
    "evil%2Ecom",
    "\u2764.ws/a",
    "example.\u092d\u093e\u0930\u0924",
    "x.com",
]


def _no_domain_dot(out: str) -> bool:
    """No dot between two non-space characters, except decimals and a lone
    letter after the dot (the filter's own exceptions)."""
    for m in re.finditer(r"(?<=\S)\.(?=[^\s()\]}>,;:!?\"'.\u2026])", out):
        i = m.start()
        left, right = out[i - 1], out[i + 1]
        if left.isdigit() and right.isdigit():
            continue
        after = out[i + 2] if i + 2 < len(out) else " "
        if right.isalpha() and not (after.isalnum() or unicodedata.category(after).startswith("M")):
            continue
        return False
    return True


@pytest.mark.parametrize("bad", SPELLINGS)
def test_plain_text_leaves_no_address_however_spelled(bad):
    out = plain_text(f"Source: {bad} end")
    assert "203.0.113" not in out and "://" not in out
    # Nothing a chat app could read as a domain: no "name.word" is left.
    assert not re.search(r"(?i)https?:", out)
    assert _no_domain_dot(out), out
    assert out.startswith("Source:") and out.endswith("end")


@pytest.mark.parametrize("bad", ["@everyone", "@every*one", "@ev\u200beryone", "@here", "@channel", "@evilbot"])
def test_plain_text_leaves_no_mention(bad):
    out = plain_text(f"hi {bad}")
    assert not re.search(r"@\w", out)


def test_plain_text_keeps_ordinary_prose():
    prose = (
        "Data: revenue rose 3.5% to $1.2B, e.g. U.S. sales; BRK.B stayed flat.\n"
        "Signal: mixed. File: 10-K. P/E < 15 now,\nand > 20 later."
    )
    assert plain_text(prose) == prose.replace("<", "").replace(">", "").replace("  ", " ")


def test_plain_text_is_bounded():
    import time
    t = time.time()
    out = plain_text("a." * 50_000 + "@")
    assert time.time() - t < 2
    assert out.endswith("(text shortened)")


def test_plain_text_is_stable():
    out = plain_text(EVIL + " " + " ".join(SPELLINGS))
    assert plain_text(out) == out


def test_plain_text_handles_empty():
    assert plain_text(None) == ""
    assert plain_text("") == ""


DECISION = {"stance": "neutral", "conviction": 0.5, "reasoning": EVIL}


def _payload(kind):
    cfg = webhooks.WebhookConfig.from_dict({"id": "w", "name": "w", "kind": kind, "url": "https://hooks.example/x"})
    kw = dict(ticker="NVDA", trade_date="2026-05-09", decision=DECISION)
    if kind == "slack":
        return webhooks._slack_payload(**kw)
    if kind == "discord":
        return webhooks._discord_payload(**kw)
    if kind == "telegram":
        return webhooks._telegram_payload(chat_id="1", **kw)
    return webhooks._generic_payload(config=cfg, session_id="s", live=True, provider="p",
                                     model="m", estimated_cost_usd=0.0, **kw)


@pytest.mark.parametrize("kind", ["slack", "discord", "telegram", "generic"])
def test_webhook_payloads_carry_no_model_addresses(kind):
    text = str(_payload(kind))
    for h in HOSTS:
        assert h not in text


def test_chat_apps_are_told_not_to_preview_or_ping():
    assert _payload("slack")["unfurl_links"] is False
    assert _payload("slack")["unfurl_media"] is False
    assert _payload("discord")["flags"] == 4
    assert _payload("discord")["allowed_mentions"] == {"parse": []}
    assert _payload("telegram")["link_preview_options"] == {"is_disabled": True}


def test_telegram_bot_messages_are_plain():
    msg = telegram_bot._format_agent_message({"agent": "news", "content": EVIL})
    reply = telegram_bot._format_decision_reply(
        ticker="NVDA", trade_date="2026-05-09", decision=DECISION,
        cost_usd=0.0, live=True, cap_usd=1.0, spent_today=0.0)
    for text in (msg, reply):
        for h in HOSTS:
            assert h not in text


def test_telegram_bot_reply_disables_previews():
    sent = {}

    class _Client:
        async def post(self, url, json=None, **_kw):
            sent.update(json)

            class R:
                status_code = 200
            return R()

    bot = telegram_bot.TelegramBot()
    bot._client = _Client()
    bot._config = telegram_bot.TelegramBotConfig.from_dict({"token": "1" * 9 + ":" + "A" * 35, "allowlist": [1]})
    asyncio.run(bot._reply(1, "hello"))
    assert sent["link_preview_options"] == {"is_disabled": True}
