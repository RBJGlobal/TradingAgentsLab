"""Credentials pushed by the Electron main process.

The renderer never holds raw credentials. The main process decrypts them from
the app's vault and writes them to the engine's stdin, a pipe only the main
process can write to. Requests from the renderer then name a credential
(``{"type": "stored"}``, ``"stored": true``) instead of carrying it, and the
engine looks it up here.

Wire format, one JSON object per line, at most ``MAX_LINE_BYTES``::

    {"seq": 3, "type": "secrets", "secrets": {
        "llm": {"openai": "...", "anthropic": "..."},
        "oauth_openai": {"access": "...", "expires": 1767225600000, "account_id": "..."},
        "alpaca": {"key_id": "...", "secret": "..."},
        "alpha_vantage": "...",
        "telegram_token": "...",
        "webhooks": [{"id": "...", "url": "...", "secret": "...", ...}]
    }}

Each line replaces the whole store. After applying it the engine writes
``{"ack": <seq>}`` on stdout (the handshake channel), so the main process
knows a push has landed before it reports the engine ready. When the app
closes stdin, an engine it started clears the store and stops
(``stop_engine_on_eof``); a standalone engine keeps running.

Nothing here is ever printed: ``repr`` shows a sequence number and counts,
and every value is registered with ``redact`` as it arrives.
"""

from __future__ import annotations

import _thread
import json
import os
import signal
import sys
import threading
import time
from typing import IO, Any, Callable, Optional

from . import redact

MAX_LINE_BYTES = 1024 * 1024

LLM_PROVIDERS = frozenset({"openai", "anthropic", "openrouter", "gemini", "xai", "minimax"})


def _str(value: Any) -> Optional[str]:
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return None


class SecretStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seq = 0
        self._llm: dict[str, str] = {}
        self._oauth: Optional[dict[str, Any]] = None
        self._alpaca: Optional[tuple[str, str]] = None
        self._alpha_vantage: Optional[str] = None
        self._telegram: Optional[str] = None
        self._webhooks: list[dict[str, Any]] = []

    # ---- writing (stdin) -----------------------------------------------

    def apply(self, payload: Any) -> Optional[int]:
        """Replace the store from one decoded line. Returns the seq applied,
        or None if the payload is not a valid secrets message."""
        if not isinstance(payload, dict) or payload.get("type") != "secrets":
            return None
        seq = payload.get("seq")
        secrets = payload.get("secrets")
        if not isinstance(seq, int) or isinstance(seq, bool) or seq < 1 or not isinstance(secrets, dict):
            return None

        llm: dict[str, str] = {}
        raw_llm = secrets.get("llm")
        if isinstance(raw_llm, dict):
            for name, value in raw_llm.items():
                v = _str(value)
                if name in LLM_PROVIDERS and v:
                    llm[name] = v

        oauth = None
        raw_oauth = secrets.get("oauth_openai")
        if isinstance(raw_oauth, dict) and _str(raw_oauth.get("access")):
            try:
                expires = int(raw_oauth.get("expires") or 0)
            except (TypeError, ValueError):
                expires = 0
            oauth = {
                "access": _str(raw_oauth.get("access")),
                "expires": expires,
                "account_id": _str(raw_oauth.get("account_id")) or "",
            }

        alpaca = None
        raw_alpaca = secrets.get("alpaca")
        if isinstance(raw_alpaca, dict):
            kid, sec = _str(raw_alpaca.get("key_id")), _str(raw_alpaca.get("secret"))
            if kid and sec:
                alpaca = (kid, sec)

        webhooks: list[dict[str, Any]] = []
        raw_hooks = secrets.get("webhooks")
        if isinstance(raw_hooks, list):
            webhooks = [h for h in raw_hooks if isinstance(h, dict) and _str(h.get("url"))]

        alpha_vantage = _str(secrets.get("alpha_vantage"))
        telegram = _str(secrets.get("telegram_token"))

        redact.register_many(llm.values())
        if oauth:
            redact.register(oauth["access"])
        if alpaca:
            redact.register(*alpaca)
        redact.register(alpha_vantage, telegram)
        for h in webhooks:
            redact.register(h.get("url"), h.get("secret"))

        with self._lock:
            if seq <= self._seq:
                return seq  # stale or repeated: acknowledged, not applied
            self._seq = seq
            self._llm = llm
            self._oauth = oauth
            self._alpaca = alpaca
            self._alpha_vantage = alpha_vantage
            self._telegram = telegram
            self._webhooks = webhooks
        return seq

    # ---- reading -------------------------------------------------------

    def llm_key(self, provider: str) -> Optional[str]:
        with self._lock:
            return self._llm.get(provider)

    def oauth_openai(self) -> Optional[dict[str, Any]]:
        with self._lock:
            return dict(self._oauth) if self._oauth else None

    def alpaca(self) -> Optional[tuple[str, str]]:
        with self._lock:
            return self._alpaca

    def alpha_vantage(self) -> Optional[str]:
        with self._lock:
            return self._alpha_vantage

    def telegram_token(self) -> Optional[str]:
        with self._lock:
            return self._telegram

    def webhooks(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(h) for h in self._webhooks]

    @property
    def seq(self) -> int:
        with self._lock:
            return self._seq

    def clear(self) -> None:
        """Forget every credential."""
        with self._lock:
            self.__init__()  # type: ignore[misc]

    def _reset_for_tests(self) -> None:
        self.clear()

    def __repr__(self) -> str:
        with self._lock:
            return (
                f"<SecretStore seq={self._seq} llm={len(self._llm)} "
                f"oauth={'yes' if self._oauth else 'no'} webhooks={len(self._webhooks)}>"
            )

    __str__ = __repr__


store = SecretStore()


# ---- stdin reader ----------------------------------------------------------

_stdout_lock = threading.Lock()


def write_line(obj: dict[str, Any], out: Optional[IO[str]] = None) -> None:
    """Write one JSON line on the handshake channel (stdout)."""
    stream = out or sys.stdout
    with _stdout_lock:
        stream.write(json.dumps(obj, separators=(",", ":")) + "\n")
        stream.flush()


def read_pushes(
    source: IO[bytes],
    target: SecretStore = store,
    out: Optional[IO[str]] = None,
    on_eof: Optional[Callable[[], None]] = None,
) -> None:
    """Apply every line from ``source`` until EOF, acknowledging each.

    Lines over MAX_LINE_BYTES or that are not valid messages are dropped
    without echoing their content. On EOF ``on_eof`` runs if given (the app's
    engine clears its credentials and stops: the main process is gone);
    otherwise the store keeps its last state (a hand-started development
    engine).
    """
    while True:
        line = source.readline(MAX_LINE_BYTES + 1)
        if not line:
            if on_eof is not None:
                on_eof()
                return
            sys.stderr.write("[secrets] main process pipe closed; keeping the current credentials\n")
            return
        if len(line) > MAX_LINE_BYTES and not line.endswith(b"\n"):
            # Oversized: discard the rest of this line.
            while True:
                rest = source.readline(MAX_LINE_BYTES)
                if not rest or rest.endswith(b"\n"):
                    break
            sys.stderr.write("[secrets] dropped an oversized message\n")
            continue
        try:
            payload = json.loads(line.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            sys.stderr.write("[secrets] dropped a malformed message\n")
            continue
        seq = target.apply(payload)
        if seq is None:
            sys.stderr.write("[secrets] dropped an invalid message\n")
            continue
        write_line({"ack": seq}, out)


def stop_engine_on_eof() -> None:
    """The main process has gone: drop the credentials and stop the engine."""
    store.clear()
    sys.stderr.write("[secrets] main process pipe closed; clearing credentials and stopping\n")
    sys.stderr.flush()
    # Interrupt the main thread like Ctrl-C: uvicorn shuts down cleanly and
    # the atexit handlers (pidfile removal) run. An interrupt that lands
    # while the server is still starting can be lost, so SIGTERM follows if
    # the process is still here, and a hard exit after that.
    _thread.interrupt_main()
    threading.Thread(target=_stop_if_still_running, name="secrets-eof-stop", daemon=True).start()


def _stop_if_still_running() -> None:
    time.sleep(3)
    os.kill(os.getpid(), signal.SIGTERM)
    time.sleep(5)
    os._exit(0)


def start_reader(
    source: Optional[IO[bytes]] = None,
    out: Optional[IO[str]] = None,
    on_eof: Optional[Callable[[], None]] = None,
) -> threading.Thread:
    src = source if source is not None else sys.stdin.buffer
    t = threading.Thread(target=read_pushes, args=(src, store, out, on_eof), name="secret-pushes", daemon=True)
    t.start()
    return t
