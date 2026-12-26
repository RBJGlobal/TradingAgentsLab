"""Keep credentials out of everything the engine says.

Two layers:

1. **Known values.** Every credential the engine receives (LLM keys, OAuth
   access tokens, Alpaca keys, the Telegram bot token, webhook URLs and
   signing secrets) is registered here the moment it is parsed. Any later
   text that contains one of them, verbatim, has it replaced.
2. **Shapes.** Text that looks like a credential (``sk-...``, a Telegram bot
   token, a JWT, ``Bearer ...``, ``?api_key=...``, a Slack or Discord
   webhook path) is masked even if it was never registered, which covers a
   provider SDK echoing a key we did not see in that form.

``redact`` / ``redact_obj`` are applied where text leaves the engine: HTTP
responses, WebSocket events, saved sessions, webhook and Telegram messages,
and the stderr log. Registered values live in memory only and are never
printed: ``repr`` of the registry shows a count, not values.
"""

from __future__ import annotations

import re
import threading
from typing import Any, Iterable, Optional

MASK = "[redacted]"

# Shorter strings are too likely to collide with ordinary words or numbers.
_MIN_REGISTERED_LEN = 8

_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # OpenAI, Anthropic (sk-ant-), OpenRouter (sk-or-), DeepSeek, MiniMax...
    (re.compile(r"sk-[A-Za-z0-9_\-]{16,}"), MASK),
    (re.compile(r"xai-[A-Za-z0-9_\-]{20,}"), MASK),
    (re.compile(r"AIza[0-9A-Za-z_\-]{30,}"), MASK),
    # Telegram bot token, bare or inside /bot<token>/ URLs.
    (re.compile(r"(?<!\d)\d{6,12}:[A-Za-z0-9_\-]{30,}"), MASK),
    # JWT (OAuth access tokens).
    (re.compile(r"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}"), MASK),
    (re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._\-~+/]{16,}=*"), r"\1" + MASK),
    # Credentials in query strings: keep the parameter name, drop the value.
    (
        re.compile(
            r"(?i)([?&](?:api[_-]?key|apikey|key|token|access_token|refresh_token|secret|password)=)[^&\s\"'<>]+"
        ),
        r"\1" + MASK,
    ),
    # Incoming-webhook URLs are bearer credentials in their path.
    (re.compile(r"(?i)(hooks\.slack\.com/services/)[A-Za-z0-9/_\-]+"), r"\1" + MASK),
    (re.compile(r"(?i)(discord(?:app)?\.com/api/webhooks/)[A-Za-z0-9/_\-]+"), r"\1" + MASK),
)


class _Registry:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._values: set[str] = set()
        self._ordered: tuple[str, ...] = ()

    def add(self, value: Any) -> None:
        if not isinstance(value, str):
            return
        value = value.strip()
        if len(value) < _MIN_REGISTERED_LEN:
            return
        with self._lock:
            if value in self._values:
                return
            self._values.add(value)
            # Longest first, so a key that contains another is masked whole.
            self._ordered = tuple(sorted(self._values, key=len, reverse=True))

    def values(self) -> tuple[str, ...]:
        return self._ordered

    def clear(self) -> None:
        with self._lock:
            self._values.clear()
            self._ordered = ()

    def __repr__(self) -> str:
        return f"<redact registry: {len(self._values)} values>"

    __str__ = __repr__


_registry = _Registry()


def register(*values: Any) -> None:
    """Remember credential values so they are masked wherever they appear."""
    for v in values:
        _registry.add(v)


def register_many(values: Iterable[Any]) -> None:
    for v in values:
        _registry.add(v)


def _reset_for_tests() -> None:
    _registry.clear()


def redact(text: Optional[str]) -> Optional[str]:
    """Mask registered values and credential-shaped substrings in ``text``."""
    if not text or not isinstance(text, str):
        return text
    out = text
    for value in _registry.values():
        if value in out:
            out = out.replace(value, MASK)
    for pattern, repl in _PATTERNS:
        out = pattern.sub(repl, out)
    return out


def redact_obj(obj: Any) -> Any:
    """``redact`` every string inside a JSON-like structure (keys included)."""
    if isinstance(obj, str):
        return redact(obj)
    if isinstance(obj, dict):
        return {redact_obj(k): redact_obj(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [redact_obj(v) for v in obj]
    return obj


def redact_bytes(body: bytes) -> bytes:
    """``redact`` a UTF-8 body; bodies that are not text are returned as is."""
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        return body
    out = redact(text)
    return body if out == text else out.encode("utf-8")


class RedactingStream:
    """File-like wrapper (for sys.stderr) that redacts each write."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner

    def write(self, s: str) -> int:
        self._inner.write(redact(s) if isinstance(s, str) else s)
        return len(s)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


class RedactResponses:
    """ASGI middleware: redact every HTTP response body before it is sent.

    Engine responses are small JSON documents, so buffering is cheap. The
    Content-Length header is rewritten to match the redacted body.
    """

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        start: dict[str, Any] = {}
        chunks: list[bytes] = []

        async def wrapped(message: dict[str, Any]) -> None:
            kind = message.get("type")
            if kind == "http.response.start":
                start.update(message)
                return
            if kind == "http.response.body":
                chunks.append(message.get("body", b""))
                if message.get("more_body"):
                    return
                body = redact_bytes(b"".join(chunks))
                headers = [
                    (k, v) for k, v in start.get("headers", []) if k.lower() != b"content-length"
                ]
                headers.append((b"content-length", str(len(body)).encode()))
                await send({**start, "headers": headers})
                await send({"type": "http.response.body", "body": body})
                return
            await send(message)

        await self.app(scope, receive, wrapped)
