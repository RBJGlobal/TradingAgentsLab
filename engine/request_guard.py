"""Host and Origin allowlist for the loopback engine.

The engine binds to 127.0.0.1 and every route already needs the per-launch
bearer token. This middleware adds a second, independent check on where a
request comes from:

* ``Host`` must name the loopback interface (``127.0.0.1`` or ``localhost``,
  any port). A web page that re-points its own domain name at 127.0.0.1
  (DNS rebinding) still sends its own domain in ``Host``, so it is refused
  before any route runs.
* ``Origin``, when present, must be the packaged renderer or a loopback
  ``http`` origin (the Vite dev server). The packaged renderer is a
  ``file://`` page: Electron sends no Origin on its fetches and the exact
  value ``file://`` on its WebSocket handshakes (checked on a packaged
  build). ``null`` is refused: a sandboxed frame on any web page sends it.
  Requests without an ``Origin`` header (the Electron main process,
  tests, curl) are allowed; they still need the token.

It is plain ASGI so it covers HTTP and the ``/stream`` WebSocket alike.
"""

from __future__ import annotations

from typing import Any, Awaitable, Callable, Iterable, Optional
from urllib.parse import urlsplit

ALLOWED_HOSTNAMES = frozenset({"127.0.0.1", "localhost"})

Scope = dict[str, Any]
Receive = Callable[[], Awaitable[dict[str, Any]]]
Send = Callable[[dict[str, Any]], Awaitable[None]]


def _header(scope: Scope, name: bytes) -> Optional[str]:
    for key, value in scope.get("headers") or []:
        if key.lower() == name:
            return value.decode("latin-1")
    return None


def host_allowed(host: Optional[str], allowed: Iterable[str] = ALLOWED_HOSTNAMES) -> bool:
    """True when the Host header names an allowed loopback hostname."""
    if not host:
        return False
    # Host is "name" or "name:port". IPv6 literals are not served (the engine
    # binds 127.0.0.1 only), so a bracketed host is simply not in the list.
    hostname = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
    return hostname.strip().lower() in set(allowed)


def origin_allowed(origin: Optional[str], allowed: Iterable[str] = ALLOWED_HOSTNAMES) -> bool:
    """True for no Origin, the file:// renderer, or a loopback http origin.

    The packaged renderer's fetches carry no Origin and its WebSocket
    handshake sends "file://" (measured on a packaged build). "null" is
    refused: it is also what a sandboxed frame on any web page sends.
    """
    if origin is None or origin == "file://":
        return True
    try:
        parts = urlsplit(origin)
    except ValueError:
        return False
    if parts.scheme != "http":
        return False
    return (parts.hostname or "").lower() in set(allowed)


class LoopbackGuard:
    def __init__(self, app: Callable[..., Awaitable[None]], allowed_hostnames: Iterable[str] = ALLOWED_HOSTNAMES) -> None:
        self.app = app
        self.allowed = frozenset(h.lower() for h in allowed_hostnames)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope.get("type")
        if kind not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        ok = host_allowed(_header(scope, b"host"), self.allowed) and origin_allowed(
            _header(scope, b"origin"), self.allowed
        )
        if ok:
            await self.app(scope, receive, send)
            return
        if kind == "websocket":
            # Close before accept: the handshake fails with 403.
            await send({"type": "websocket.close", "code": 1008})
            return
        body = b'{"detail":"forbidden"}'
        await send(
            {
                "type": "http.response.start",
                "status": 403,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
