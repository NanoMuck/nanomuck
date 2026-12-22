"""The browser-facing trust boundary of the local daemon, applied to every route.

The daemon listens on loopback only, but loopback is reachable from every web page the user has
open and from every local process. Two attacks matter for a service that can start builds, run
project scripts and open terminals:

* **Cross-site requests.** A page on another origin can make the browser send a request to
  ``http://127.0.0.1:<port>``. A JSON body with a safe content type needs no CORS preflight, and a
  WebSocket handshake never has one. Browsers attach an ``Origin`` header to every cross-origin
  request and to every non-GET request, and a page cannot remove or forge it. Rule: a request that
  carries an ``Origin`` is served only when that origin is the IDE (the desktop webview, the
  development server, or this daemon's own page).
* **DNS rebinding.** A page on ``evil.example`` whose name is re-pointed at ``127.0.0.1`` makes
  the browser treat the daemon as same-origin with that page. The ``Host`` header still says
  ``evil.example``. Rule: only loopback host names are served.

Clients that are not browsers (command-line tools, the test client, the installer smoke test) send
no ``Origin`` and are served: they already run with the user's own privileges and could run the
tools directly. By default this is **not** a defence against another local user or a hostile local
process. That is what the optional per-launch token below is for (docs/LOCAL_TRUST.md, checklist
item SEC-2): it is off unless the daemon is started with ``NANOMUCK_TOKEN``, and the shipped
desktop app does not start it that way yet.

The guard is an ASGI middleware, so it covers HTTP and WebSocket routes alike, including routers
included later and routes that forgot to check anything themselves.

The token rule (``TokenGate``)
------------------------------
Enforced only when ``NANOMUCK_TOKEN`` is set to at least 32 hexadecimal characters. The
variable is read on every request, so a service started without it behaves exactly as before.

* Every HTTP request and WebSocket handshake must carry the token, in the header
  ``X-NanoMuck-Token`` or the query parameter ``sbtoken`` (a browser cannot put a header on a
  WebSocket or on an image, link or frame; the terminal WebSocket already uses ``token`` for its
  own per-session secret, so this token has a name of its own). It is compared in constant time.
  A missing or wrong token is answered ``401`` (WebSocket: close code 4411) before any routing.
* ``GET /api/v1/health`` stays open to a caller without the token, and then says only what the
  service is: ``{service, version, revision, tokenRequired: true}``, plus a keyed proof when the
  caller sent a ``nonce`` (so the desktop shell can tell its own child from a squatter without ever
  sending the token to an unverified listener). With the token it is the normal, full answer.
* The files of the user interface the daemon may host (GET and HEAD outside ``/api/`` and
  ``/ws/``) are public: they are the open-source build of the app and carry no project data. The
  generated documentation routes are not.
* The Host and Origin rules above run first, in an outer layer. This layer sits just inside the
  CORS layer, so a browser preflight is answered by CORS without a token (a preflight cannot carry
  one) and a 401 for the IDE's origin stays readable by the IDE.
* The token never reaches a handler (the header and the query parameter are removed from the scope
  after the check), is never put in a response, and is blanked in the server's own log lines. A
  response to a request that had the token in its address is marked ``Cache-Control: no-store``, so
  a browser's cache does not keep that address (and the token in it) on disk.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import string
from collections.abc import Callable
from urllib.parse import unquote_plus

from starlette.concurrency import run_in_threadpool
from starlette.types import ASGIApp, Receive, Scope, Send

from nanomuckd import __version__
from nanomuckd.build_info import revision as build_revision

LOOPBACK_NAMES = frozenset({"127.0.0.1", "localhost", "[::1]"})
ALLOWED_HOSTS_ENV = "NANOMUCK_ALLOWED_HOSTS"
HOST_MESSAGE = (
    "This service answers only requests addressed to the local machine (127.0.0.1 or localhost)"
)
ORIGIN_MESSAGE = (
    "Requests from other web pages are refused. Use this action from the NanoMuck IDE"
)
WEBSOCKET_REFUSED = 4403

TOKEN_ENV = "NANOMUCK_TOKEN"
TOKEN_HEADER = "X-NanoMuck-Token"
TOKEN_QUERY = "sbtoken"
MIN_TOKEN_LENGTH = 32
HEALTH_PATH = "/api/v1/health"
HEALTH_PROOF_PREFIX = "nanomuck-health-v1:"
TOKEN_MESSAGE = (
    "This request needs the NanoMuck access token. Open NanoMuck from its desktop app: "
    "a browser tab or script that was not given the token cannot use this service"
)
INVALID_TOKEN_MESSAGE = (
    "This service was started with a NANOMUCK_TOKEN that is not usable (it must be at least "
    "32 hexadecimal characters), so it refuses every request. Restart it with a valid token, or "
    "without the setting"
)
WEBSOCKET_TOKEN_REQUIRED = 4411
# Routes FastAPI adds itself. Everything else outside /api/ and /ws/ is the user interface's files.
DOCUMENTATION_PATHS = frozenset({"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"})
_TOKEN_HEADER_KEY = TOKEN_HEADER.lower().encode("ascii")
_NONCE = re.compile(r"[0-9a-f]{16,64}")


def host_name(host: str | None) -> str | None:
    """The host name of a ``Host`` header value without its port, lower-cased."""
    if not host:
        return None
    value = host.strip().lower()
    if value.startswith("["):  # [::1] or [::1]:8765
        end = value.find("]")
        return value[: end + 1] if end != -1 else None
    return value.rsplit(":", 1)[0] if value.count(":") == 1 else value


def extra_hosts() -> frozenset[str]:
    """Additional host names to accept. For the test client ("testserver") and similar harnesses
    only: a name listed here is trusted as if it were loopback."""
    raw = os.environ.get(ALLOWED_HOSTS_ENV, "")
    return frozenset(item.strip().lower() for item in raw.split(",") if item.strip())


def host_allowed(host: str | None) -> bool:
    name = host_name(host)
    return name is not None and (name in LOOPBACK_NAMES or name in extra_hosts())


class TrustBoundary:
    """Refuse requests addressed to a non-loopback host or sent by a foreign web page."""

    def __init__(self, app: ASGIApp, origin_allowed: Callable[[str | None, str | None], bool]):
        self.app = app
        self.origin_allowed = origin_allowed

    def problem(self, scope: Scope) -> str | None:
        headers = {key.decode("latin-1").lower(): value.decode("latin-1")
                   for key, value in scope.get("headers", [])}
        host = headers.get("host")
        if not host_allowed(host):
            return HOST_MESSAGE
        origin = headers.get("origin")
        if origin is not None and not self.origin_allowed(origin, host):
            return ORIGIN_MESSAGE
        return None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        problem = self.problem(scope)
        if problem is None:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await receive()  # the connect event; closing before accept refuses the handshake
            await send({"type": "websocket.close", "code": WEBSOCKET_REFUSED})
            return
        body = json.dumps({"detail": problem}).encode()
        await send({"type": "http.response.start", "status": 403, "headers": [
            (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


# ---------------------------------------------------------------------------------------------
# The optional per-launch token (SEC-2)
# ---------------------------------------------------------------------------------------------


def token_setting() -> tuple[str, str | None]:
    """How this process was told to treat tokens, read from the environment now: ``("off", None)``
    when ``NANOMUCK_TOKEN`` is unset or empty, ``("on", token)`` when it holds at least 32
    hexadecimal characters, and ``("invalid", None)`` for anything else. An unusable value must not
    quietly switch the protection off, so it makes the service refuse everything."""
    raw = os.environ.get(TOKEN_ENV, "")
    if not raw:
        return "off", None
    if len(raw) >= MIN_TOKEN_LENGTH and all(char in string.hexdigits for char in raw):
        return "on", raw
    return "invalid", None


def cors_allow_headers() -> list[str]:
    """Request headers a browser may send to the service from another origin. The token header is
    listed only when the service was started with a token (the desktop webview is another origin
    and needs it in the preflight answer); without one the answer is what it always was."""
    return ["Content-Type", TOKEN_HEADER] if token_setting()[0] != "off" else ["Content-Type"]


def health_proof(token: str, nonce: str) -> str:
    """Keyed proof that the answering service holds ``token``, without revealing it: an HMAC-SHA256
    (key: the token's text, message: a fixed prefix and the caller's nonce) in lower-case hex."""
    return hmac.new(token.encode("ascii"), (HEALTH_PROOF_PREFIX + nonce).encode("ascii"),
                    hashlib.sha256).hexdigest()


def query_pairs(query_string: bytes) -> list[tuple[bytes, str, str]]:
    """Every parameter of a query string as (raw bytes, decoded name, decoded value)."""
    pairs = []
    for raw in query_string.split(b"&"):
        if raw:
            name, _, value = raw.partition(b"=")
            pairs.append((raw, unquote_plus(name.decode("latin-1")),
                          unquote_plus(value.decode("latin-1"))))
    return pairs


def presented_tokens(scope: Scope, pairs: list[tuple[bytes, str, str]]) -> list[str]:
    """The token as the caller sent it: the first header and the first query parameter."""
    found = []
    for key, value in scope.get("headers", []):
        if key.lower() == _TOKEN_HEADER_KEY:
            found.append(value.decode("latin-1"))
            break
    for _, name, value in pairs:
        if name == TOKEN_QUERY:
            found.append(value)
            break
    return found


def token_matches(presented: list[str], expected: str) -> bool:
    """True when any presented value equals the token. Every value is compared, in constant time,
    so the answer's timing does not tell which source (or how much of it) was right."""
    wanted = expected.encode("ascii")
    matched = False
    for value in presented:
        if hmac.compare_digest(value.encode("utf-8"), wanted):
            matched = True
    return matched


def without_token(scope: Scope, pairs: list[tuple[bytes, str, str]]) -> Scope:
    """The scope a handler gets: the token header and query parameter removed, everything else as
    it was, so no handler, error message or log line of the application can echo the token."""
    headers = [(key, value) for key, value in scope.get("headers", [])
               if key.lower() != _TOKEN_HEADER_KEY]
    changed = {**scope, "headers": headers}
    if any(name == TOKEN_QUERY for _, name, _ in pairs):
        changed["query_string"] = b"&".join(raw for raw, name, _ in pairs if name != TOKEN_QUERY)
    return changed


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(prefix + "/")


def serves_interface_file(scope: Scope) -> bool:
    """A GET or HEAD for a path that can only be a file of the hosted user interface: not the API,
    not an event or terminal socket, not the generated documentation."""
    path = scope.get("path", "")
    return (scope["type"] == "http" and scope.get("method") in {"GET", "HEAD"}
            and not _under(path, "/api") and not _under(path, "/ws")
            and path not in DOCUMENTATION_PATHS)


def _never_cached(send: Send) -> Send:
    """``send`` with every response start carrying ``Cache-Control: no-store`` (in place of any
    other Cache-Control). A response to an address that holds the token is one a browser may keep
    in its cache under that address, which would write the token to disk."""

    async def wrapped(message: dict) -> None:
        if message["type"] == "http.response.start":
            headers = [(key, value) for key, value in message.get("headers", [])
                       if key.lower() != b"cache-control"]
            message = {**message, "headers": [*headers, (b"cache-control", b"no-store")]}
        await send(message)

    return wrapped


async def _refuse(scope: Scope, receive: Receive, send: Send, status: int, message: str) -> None:
    if scope["type"] == "websocket":
        await receive()  # the connect event; closing before accept refuses the handshake
        await send({"type": "websocket.close", "code": WEBSOCKET_TOKEN_REQUIRED})
        return
    body = json.dumps({"detail": message}).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
               (b"cache-control", b"no-store")]
    if status == 401:
        headers.append((b"www-authenticate", b'NanoMuck-Token realm="nanomuckd"'))
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class TokenGate:
    """Refuse every request that lacks the per-launch token, when the service was started with one.

    Added just inside the CORS layer and inside ``TrustBoundary`` (see the module docstring)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        state, token = token_setting()
        if state == "off":
            await self.app(scope, receive, send)
            return
        install_log_redaction()
        if token is None:  # "invalid": refuse rather than run unprotected
            await _refuse(scope, receive, send, 503, INVALID_TOKEN_MESSAGE)
            return
        pairs = query_pairs(scope.get("query_string", b""))
        if token_matches(presented_tokens(scope, pairs), token):
            if scope["type"] == "http" and any(name == TOKEN_QUERY for _, name, _ in pairs):
                send = _never_cached(send)  # the address holds the token: no cache may keep it
            await self.app(without_token(scope, pairs), receive, send)
            return
        if (scope["type"] == "http" and scope.get("method") == "GET"
                and scope.get("path") == HEALTH_PATH):
            await self._open_health(send, pairs, token)
            return
        if serves_interface_file(scope):
            await self.app(scope, receive, send)
            return
        await _refuse(scope, receive, send, 401, TOKEN_MESSAGE)

    @staticmethod
    async def _open_health(send: Send, pairs: list[tuple[bytes, str, str]], token: str) -> None:
        """What anyone may learn without the token: which service this is, and that it wants one."""
        answer: dict[str, object] = {
            "service": "nanomuckd", "version": __version__,
            "revision": await run_in_threadpool(build_revision), "tokenRequired": True}
        nonce = next((value for _, name, value in pairs if name == "nonce"), None)
        if nonce is not None and _NONCE.fullmatch(nonce):
            answer["proof"] = health_proof(token, nonce)
        body = json.dumps(answer).encode()
        await send({"type": "http.response.start", "status": 200, "headers": [
            (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
            (b"cache-control", b"no-store")]})
        await send({"type": "http.response.body", "body": body})


# ---------------------------------------------------------------------------------------------
# Keeping the token out of the server's own log lines
# ---------------------------------------------------------------------------------------------

# uvicorn writes the request line (path and query string) of every request and WebSocket
# handshake. A token in a query string would reach the log, and the packaged service logs to a
# file. The terminal socket's own `token` parameter is blanked too.
_QUERY_SECRET = re.compile(r"(?i)([?&](?:sbtoken|token)=)[^&\s\"']*")
_LOG_NAMES = ("uvicorn", "uvicorn.access", "uvicorn.error")


def redact_secrets(text: str) -> str:
    return _QUERY_SECRET.sub(r"\1[redacted]", text)


class RedactTokens(logging.Filter):
    """Blank the value of ``sbtoken=`` and ``token=`` in a log record's message and arguments."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact_secrets(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(redact_secrets(item) if isinstance(item, str) else item
                                for item in record.args)
        elif isinstance(record.args, dict):
            record.args = {key: redact_secrets(item) if isinstance(item, str) else item
                           for key, item in record.args.items()}
        return True


def install_log_redaction() -> None:
    """Attach the filter to uvicorn's loggers (once); it survives uvicorn setting up its logging."""
    for name in _LOG_NAMES:
        logger = logging.getLogger(name)
        if not any(isinstance(item, RedactTokens) for item in logger.filters):
            logger.addFilter(RedactTokens())


if token_setting()[0] != "off":
    install_log_redaction()
