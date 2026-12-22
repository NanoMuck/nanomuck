"""The optional per-launch access token (SEC-2, docs/LOCAL_TRUST.md): trust.py, TokenGate.

Three kinds of test, all from source (evidence class S, nothing here proves the desktop shell):

* the flag OFF (NANOMUCK_TOKEN unset), which must be exactly what the daemon always was;
* the flag ON in process: missing, wrong and right token over HTTP and WebSocket, every route of the
  enumerated inventory, the order of the rules, what a handler can see, and that the token is never
  echoed;
* a real service in a child process with a token: the CORS preflight for the token header, the
  WebSocket handshake, and the service's own log, which must never contain the token.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from nanomuckd import __version__, trust
from nanomuckd.app import IDE_ORIGINS, app
from nanomuckd.build_info import revision as build_revision
from nanomuckd.runtime.wsl import WslRuntime
from nanomuckd.service_life import SHELL_PID
from nanomuckd.trust import (
    HEALTH_PATH,
    HEALTH_PROOF_PREFIX,
    HOST_MESSAGE,
    INVALID_TOKEN_MESSAGE,
    ORIGIN_MESSAGE,
    TOKEN_ENV,
    TOKEN_HEADER,
    TOKEN_MESSAGE,
    TOKEN_QUERY,
    WEBSOCKET_REFUSED,
    WEBSOCKET_TOKEN_REQUIRED,
    RedactTokens,
    TokenGate,
    cors_allow_headers,
    health_proof,
    install_log_redaction,
    query_pairs,
    redact_secrets,
    token_matches,
    token_setting,
)
from starlette.testclient import WebSocketDisconnect

REPO = Path(__file__).resolve().parents[2]
LOOPBACK = "http://127.0.0.1:8765"
LOOPBACK_HOST = {"Host": "127.0.0.1:8765"}
TOKEN = "0123456789abcdef" * 4
OTHER = "f0e1d2c3b4a59687" * 4  # a wrong token (no text in common with the nonce, which is logged)
NONCE = "fedcba9876543210" * 2
# HMAC-SHA256(key = TOKEN, message = "nanomuck-health-v1:" + NONCE), computed once by hand with
# Python's hmac. src-tauri/src/launch_trust.rs has the same constant in its own test, so the two
# sides agree.
PROOF_VECTOR = "358c3f4b48b75cc72836667e87e2c9ed8cca0ba25e53d34ebe11d2ddc85531ef"
IDE = "http://tauri.localhost"
EVIL = "https://evil.example"
# What every full health answer has (it may have more: the release pair of UPD-1 was added to it).
CORE_HEALTH_KEYS = {
    "status",
    "daemon",
    "version",
    "revision",
    "apiVersion",
    "uptimeSeconds",
    "runtime",
}
TOKEN_FIELDS = {"service", "tokenRequired", "proof"}


@pytest.fixture
def plain(monkeypatch):
    """The daemon as it always was: no token configured."""
    monkeypatch.delenv(TOKEN_ENV, raising=False)
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    return TestClient(app, base_url=LOOPBACK)


@pytest.fixture
def client(monkeypatch):
    """The daemon started with a token, addressed the way the desktop app addresses it."""
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    return TestClient(app, base_url=LOOPBACK)


def http_routes() -> list[tuple[str, str]]:
    """Every (method, concrete path) of the OpenAPI document (the same inventory as in
    test_trust_boundary)."""
    result = []
    for path, operations in app.openapi()["paths"].items():
        concrete = re.sub(r"\{[^}]+\}", "x", path)
        for method in operations:
            if method.upper() in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
                result.append((method.upper(), concrete))
    return sorted(result)


def all_routes() -> list[tuple[str, object]]:
    """(absolute path, route) for every route of the application, including those of routers that
    were included (FastAPI keeps an included router whole). An unknown kind of route fails loudly:
    a guard that silently skips what it cannot read is no guard."""
    found: list[tuple[str, object]] = []

    def walk(routes, prefix: str) -> None:
        for route in routes:
            if hasattr(route, "original_router"):
                walk(
                    route.original_router.routes,
                    prefix + getattr(route.include_context, "prefix", ""),
                )
            else:
                assert hasattr(route, "path"), f"unknown kind of route: {type(route).__name__}"
                found.append((prefix + route.path, route))

    walk(app.routes, "")
    return found


def websocket_routes() -> list[str]:
    return sorted(
        re.sub(r"\{[^}]+\}", "x", path)
        for path, route in all_routes()
        if type(route).__name__ in {"APIWebSocketRoute", "WebSocketRoute"}
    )


def refused_socket_code(client: TestClient, path: str, **kwargs) -> int:
    with pytest.raises(WebSocketDisconnect) as refused:
        with client.websocket_connect(path, **kwargs):
            pass
    return refused.value.code


# ---------------------------------------------------------------------------------------------
# A tiny ASGI harness: the gate in front of a recorder, and the real application driven by hand
# ---------------------------------------------------------------------------------------------


class Recorder:
    """An application that remembers the scopes it was given and answers 204."""

    def __init__(self) -> None:
        self.scopes: list[dict] = []

    async def __call__(self, scope, receive, send) -> None:
        self.scopes.append(scope)
        if scope["type"] == "http":
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})


def make_scope(kind="http", path="/api/v1/x", method="GET", query=b"", headers=()):
    scope = {
        "type": kind,
        "asgi": {"version": "3.0"},
        "path": path,
        "raw_path": path.encode(),
        "query_string": query,
        "root_path": "",
        "scheme": "ws" if kind == "websocket" else "http",
        "headers": [(b"host", b"127.0.0.1:8765"), *headers],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8765),
    }
    if kind == "http":
        scope.update({"method": method, "http_version": "1.1"})
    return scope


async def drive(application, scope) -> list[dict]:
    """Run one HTTP request (no body) or one WebSocket connect through an ASGI application."""
    sent: list[dict] = []
    events = [
        {"type": "websocket.connect"}
        if scope["type"] == "websocket"
        else {"type": "http.request", "body": b"", "more_body": False}
    ]

    async def receive():
        return events.pop(0) if events else {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    await application(scope, receive, send)
    return sent


def status_of(messages: list[dict]) -> int | None:
    return next((m["status"] for m in messages if m["type"] == "http.response.start"), None)


def body_of(messages: list[dict]) -> bytes:
    return b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")


# =============================================================================================
# 1. The flag is OFF: the daemon is what it always was
# =============================================================================================


@pytest.mark.parametrize(
    "value,state",
    [
        (None, "off"),
        ("", "off"),
        ("0" * 32, "on"),
        ("ABCDEF0123456789" * 2, "on"),
        (TOKEN, "on"),
        ("a" * 200, "on"),
        ("0" * 31, "invalid"),
        ("abc", "invalid"),
        ("g" * 40, "invalid"),
        (" " + "0" * 32, "invalid"),
        ("0" * 32 + "\n", "invalid"),
        ("0" * 31 + "é", "invalid"),
    ],
)
def test_the_token_setting_reads_the_environment_strictly(monkeypatch, value, state):
    if value is None:
        monkeypatch.delenv(TOKEN_ENV, raising=False)
    else:
        monkeypatch.setenv(TOKEN_ENV, value)
    found, token = token_setting()
    assert found == state
    assert token == (value if state == "on" else None)


async def test_without_a_token_every_scope_passes_through_untouched(monkeypatch):
    monkeypatch.delenv(TOKEN_ENV, raising=False)
    recorder = Recorder()
    gate = TokenGate(recorder)
    scopes = [
        make_scope(
            query=f"{TOKEN_QUERY}=junk&a=1".encode(),
            headers=[(TOKEN_HEADER.lower().encode(), b"junk")],
        ),
        make_scope("websocket", "/ws/v1/events", query=b"sbtoken=junk"),
        make_scope(path="/api/v1/health"),
        make_scope(path="/openapi.json"),
        make_scope(method="POST", path="/"),
        {"type": "lifespan"},
    ]
    for scope in scopes:
        await drive(gate, scope)
    assert len(recorder.scopes) == len(scopes)
    assert all(seen is given for seen, given in zip(recorder.scopes, scopes, strict=True)), (
        "a service without a token must hand the very same scope to the application"
    )


def test_without_a_token_health_is_the_full_answer_and_ignores_token_input(plain):
    baseline = plain.get("/api/v1/health")
    assert baseline.status_code == 200
    body = baseline.json()
    assert CORE_HEALTH_KEYS <= set(body)
    assert not TOKEN_FIELDS & set(body)
    # Token-shaped input changes nothing.
    for kwargs in (
        {"headers": {TOKEN_HEADER: OTHER}},
        {"params": {TOKEN_QUERY: OTHER, "nonce": NONCE}},
    ):
        again = plain.get("/api/v1/health", **kwargs)
        assert again.status_code == 200 and set(again.json()) == set(body)


def test_without_a_token_the_cors_answer_does_not_mention_the_token_header(plain):
    assert cors_allow_headers() == ["Content-Type"]
    answer = plain.options(
        "/api/v1/projects/open",
        headers={
            "Origin": IDE,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert answer.status_code == 200
    assert TOKEN_HEADER.lower() not in answer.headers["access-control-allow-headers"].lower()
    # ... and the header is not allowed across origins, as before.
    refused = plain.options(
        "/api/v1/projects/open",
        headers={
            "Origin": IDE,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": f"content-type, {TOKEN_HEADER}",
        },
    )
    assert refused.status_code == 400


def test_without_a_token_routes_answer_the_same_whatever_token_input_they_get(plain):
    for path in (
        "/api/v1/runtime/wsl",
        "/api/v1/tools/verilator",
        "/api/v1/projects/settings-schema",
    ):
        plain_answer = plain.get(path)
        with_junk = plain.get(path, headers={TOKEN_HEADER: OTHER}, params={TOKEN_QUERY: OTHER})
        assert plain_answer.status_code == with_junk.status_code != 401, path
        assert plain_answer.json().keys() == with_junk.json().keys(), path


def test_the_gate_is_installed_in_the_real_application():
    names = [item.cls.__name__ for item in app.user_middleware]
    assert names[0] == "TrustBoundary", "the Host and Origin rules stay the outermost layer"
    assert names.index("TokenGate") == names.index("CORSMiddleware") + 1, (
        "the gate sits just inside the CORS layer: a preflight cannot carry a token"
    )


# =============================================================================================
# 2. The flag is ON
# =============================================================================================


@pytest.mark.parametrize("value", ["abc", "g" * 40, "0" * 31, " " + "0" * 32])
def test_an_unusable_token_setting_refuses_everything_instead_of_running_unprotected(
    monkeypatch, value
):
    monkeypatch.setenv(TOKEN_ENV, value)
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    client = TestClient(app, base_url=LOOPBACK)
    for method, path in (
        ("GET", "/api/v1/health"),
        ("GET", "/api/v1/runtime/wsl"),
        ("POST", "/api/v1/projects"),
        ("GET", "/"),
    ):
        answer = client.request(method, path, headers={TOKEN_HEADER: value})
        assert answer.status_code == 503, (method, path)
        assert answer.json() == {"detail": INVALID_TOKEN_MESSAGE}
        assert value.strip() not in answer.text
    assert (
        refused_socket_code(client, "/ws/v1/events", headers=LOOPBACK_HOST)
        == WEBSOCKET_TOKEN_REQUIRED
    )


def test_a_missing_or_wrong_token_is_a_401_before_routing(client):
    cases = [
        ("GET", "/api/v1/runtime/wsl", {}),
        ("GET", "/api/v1/runtime/wsl", {TOKEN_HEADER: OTHER}),
        ("GET", "/api/v1/runtime/wsl", {TOKEN_HEADER: ""}),
        ("GET", "/api/v1/runtime/wsl", {TOKEN_HEADER: TOKEN[:-1]}),
        ("GET", "/api/v1/runtime/wsl", {TOKEN_HEADER: TOKEN + "0"}),
        ("POST", "/api/v1/projects", {}),
        ("PUT", "/api/v1/projects/file", {}),
        ("DELETE", "/api/v1/projects/file", {}),
        ("GET", "/api/v1/this-route-does-not-exist", {}),
        ("GET", "/api", {}),
        ("GET", "/api/", {}),
        ("GET", "/ws/v1/anything", {}),
        ("GET", "/openapi.json", {}),
        ("GET", "/docs", {}),
        ("GET", "/docs/oauth2-redirect", {}),
        ("GET", "/redoc", {}),
        ("POST", "/", {}),
        ("PUT", "/index.html", {}),
        ("GET", "/api/v1/health/", {}),
        ("HEAD", "/api/v1/health", {}),
        ("POST", "/api/v1/health", {}),
        ("OPTIONS", "/api/v1/runtime/wsl", {}),
    ]
    for method, path, headers in cases:
        answer = client.request(method, path, headers=headers)
        assert answer.status_code == 401, (method, path, headers)
        assert answer.headers["www-authenticate"].startswith("NanoMuck-Token")
        assert answer.headers["cache-control"] == "no-store"
        if method != "HEAD":
            assert answer.json() == {"detail": TOKEN_MESSAGE}, (method, path)


def test_the_right_token_is_served_in_the_header_or_in_the_query(client):
    assert client.get("/api/v1/runtime/wsl", headers={TOKEN_HEADER: TOKEN}).status_code == 200
    assert (
        client.get("/api/v1/runtime/wsl", headers={TOKEN_HEADER.lower(): TOKEN}).status_code == 200
    )
    assert client.get("/api/v1/runtime/wsl", params={TOKEN_QUERY: TOKEN}).status_code == 200
    assert (
        client.get(f"/api/v1/runtime/wsl?other=1&{TOKEN_QUERY}={TOKEN}&more=2").status_code == 200
    )
    assert (
        client.get(f"/api/v1/runtime/wsl?{TOKEN_QUERY}=%30{TOKEN[1:]}").status_code == 200
    )  # percent-encoded
    assert client.get("/api/v1/runtime/wsl", params={TOKEN_QUERY: OTHER}).status_code == 401
    assert client.get("/api/v1/runtime/wsl", params={"token": TOKEN}).status_code == 401, (
        "`token` is the terminal socket's own per-session parameter, not this service's token"
    )
    assert client.get("/api/v1/runtime/wsl", params={TOKEN_QUERY.upper(): TOKEN}).status_code == 401
    # Either place is enough; the first of each is the one that counts.
    assert (
        client.get(
            "/api/v1/runtime/wsl", headers={TOKEN_HEADER: OTHER}, params={TOKEN_QUERY: TOKEN}
        ).status_code
        == 200
    )
    assert (
        client.get(f"/api/v1/runtime/wsl?{TOKEN_QUERY}={OTHER}&{TOKEN_QUERY}={TOKEN}").status_code
        == 401
    )


def test_websockets_need_the_token_in_the_handshake(client):
    for path in ("/ws/v1/events", "/ws/v1/events?other=1", f"/ws/v1/events?{TOKEN_QUERY}={OTHER}"):
        assert (
            refused_socket_code(client, path, headers=LOOPBACK_HOST) == WEBSOCKET_TOKEN_REQUIRED
        ), path
    assert (
        refused_socket_code(client, "/ws/v1/events", headers={**LOOPBACK_HOST, TOKEN_HEADER: OTHER})
        == WEBSOCKET_TOKEN_REQUIRED
    )
    for path, headers in (
        (f"/ws/v1/events?{TOKEN_QUERY}={TOKEN}", LOOPBACK_HOST),
        ("/ws/v1/events", {**LOOPBACK_HOST, TOKEN_HEADER: TOKEN}),
    ):
        with client.websocket_connect(path, headers=headers) as socket_:
            assert socket_.receive_json()["type"] == "connection.ready"


def test_the_terminal_socket_keeps_its_own_token_apart_from_the_services(client):
    # The service's token and the terminal session's secret are two parameters. With the service's
    # token and a wrong terminal token the terminal handler itself runs and refuses (4401); without
    # the service's token nothing runs and the answer is the gate's (4411), even if the `token`
    # parameter happens to hold the service's token (it is not where the service looks).
    terminal = "/ws/v1/terminals/term-none"
    ide = {**LOOPBACK_HOST, "Origin": IDE}
    assert (
        refused_socket_code(client, f"{terminal}?token=whatever", headers=ide)
        == WEBSOCKET_TOKEN_REQUIRED
    )
    assert (
        refused_socket_code(client, f"{terminal}?token=whatever&{TOKEN_QUERY}={TOKEN}", headers=ide)
        == 4401
    )
    assert (
        refused_socket_code(client, f"{terminal}?token={TOKEN}", headers=ide)
        == WEBSOCKET_TOKEN_REQUIRED
    )


def test_health_stays_open_but_says_only_what_the_service_is(client, monkeypatch):
    monkeypatch.delenv(TOKEN_ENV)
    plain_keys = set(
        client.get("/api/v1/health").json()
    )  # what the service answers without a token
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    for kwargs in ({}, {"headers": {TOKEN_HEADER: OTHER}}, {"params": {TOKEN_QUERY: OTHER}}):
        answer = client.get("/api/v1/health", **kwargs)
        assert answer.status_code == 200
        assert answer.json() == {
            "service": "nanomuckd",
            "version": __version__,
            "revision": build_revision(),
            "tokenRequired": True,
        }
        assert answer.headers["cache-control"] == "no-store"
    full = client.get("/api/v1/health", headers={TOKEN_HEADER: TOKEN}).json()
    assert CORE_HEALTH_KEYS <= set(full) == plain_keys, (
        "with the token it is the normal, full answer"
    )
    assert set(client.get("/api/v1/health", params={TOKEN_QUERY: TOKEN}).json()) == plain_keys


def test_health_proves_possession_of_the_token_without_revealing_it(client):
    assert (
        health_proof(TOKEN, NONCE)
        == PROOF_VECTOR
        == hmac.new(
            TOKEN.encode(), f"nanomuck-health-v1:{NONCE}".encode(), hashlib.sha256
        ).hexdigest()
    )
    answer = client.get("/api/v1/health", params={"nonce": NONCE}).json()
    assert answer["proof"] == PROOF_VECTOR
    assert TOKEN not in str(answer) and set(answer) == {
        "service",
        "version",
        "revision",
        "tokenRequired",
        "proof",
    }
    # Another token, another nonce: another proof.
    assert (
        health_proof(OTHER, NONCE) != PROOF_VECTOR and health_proof(TOKEN, "0" * 16) != PROOF_VECTOR
    )
    # A nonce that is not 16 to 64 lower-case hex characters gets no proof (and no error).
    for nonce in ("", "abc", "F" * 16, "g" * 20, "0" * 65, "0" * 15):
        assert "proof" not in client.get("/api/v1/health", params={"nonce": nonce}).json(), nonce
    # With the token the answer is the full one and a nonce changes nothing.
    assert (
        "proof"
        not in client.get(
            "/api/v1/health", params={"nonce": NONCE}, headers={TOKEN_HEADER: TOKEN}
        ).json()
    )


def test_every_route_of_the_inventory_refuses_without_the_token(client):
    routes = http_routes()
    sockets = websocket_routes()
    assert (
        len(routes) > 100 and len([r for r in routes if r[0] != "GET"]) > 60 and len(sockets) >= 2
    )
    served = []
    for method, path in routes:
        if (method, path) == ("GET", "/api/v1/health"):
            continue  # the one open route, tested above
        for headers in ({}, {TOKEN_HEADER: OTHER}):
            answer = client.request(method, path, headers=headers)
            if answer.status_code != 401 or answer.json().get("detail") != TOKEN_MESSAGE:
                served.append(f"{method} {path} -> {answer.status_code}")
    assert not served, "routes that answered a caller without the token:\n" + "\n".join(served)
    for path in sockets:
        for headers in (LOOPBACK_HOST, {**LOOPBACK_HOST, TOKEN_HEADER: OTHER}):
            assert refused_socket_code(client, path, headers=headers) == WEBSOCKET_TOKEN_REQUIRED, (
                path
            )


def test_the_host_and_origin_rules_still_run_first(client):
    routes = http_routes()
    for headers, message in (
        ({"Origin": EVIL}, ORIGIN_MESSAGE),
        ({"Host": "evil.example:8765", "Origin": "http://evil.example:8765"}, HOST_MESSAGE),
        ({"Host": "evil.example:8765"}, HOST_MESSAGE),
    ):
        for method, path in routes:
            for extra in ({}, {TOKEN_HEADER: TOKEN}):
                answer = client.request(method, path, headers={**headers, **extra})
                assert answer.status_code == 403 and answer.json() == {"detail": message}, (
                    method,
                    path,
                    headers,
                    extra,
                )
    for headers in ({"Origin": EVIL}, {"Host": "evil.example:8765"}):
        for extra in ({}, {TOKEN_HEADER: TOKEN}):
            assert (
                refused_socket_code(
                    client, "/ws/v1/events", headers={**LOOPBACK_HOST, **headers, **extra}
                )
                == WEBSOCKET_REFUSED
            )


def test_a_refusal_for_the_ide_stays_readable_by_the_ide(client):
    answer = client.get("/api/v1/runtime/wsl", headers={"Origin": IDE})
    assert answer.status_code == 401 and answer.headers["access-control-allow-origin"] == IDE
    health = client.get("/api/v1/health", headers={"Origin": IDE})
    assert health.status_code == 200 and health.headers["access-control-allow-origin"] == IDE
    assert health.json()["tokenRequired"] is True
    # A foreign page still gets nothing readable.
    assert (
        "access-control-allow-origin"
        not in client.get("/api/v1/health", headers={"Origin": EVIL}).headers
    )


def test_a_preflight_is_answered_without_a_token(client):
    answer = client.options(
        "/api/v1/projects/open",
        headers={
            "Origin": IDE,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert answer.status_code == 200 and answer.headers["access-control-allow-origin"] == IDE


def test_the_token_header_is_listed_for_cors_only_when_a_token_is_configured(monkeypatch):
    monkeypatch.delenv(TOKEN_ENV, raising=False)
    assert cors_allow_headers() == ["Content-Type"]
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    assert cors_allow_headers() == ["Content-Type", TOKEN_HEADER]
    monkeypatch.setenv(TOKEN_ENV, "abc")
    assert TOKEN_HEADER in cors_allow_headers(), (
        "an unusable token still needs the header in the preflight answer"
    )


def test_the_files_of_the_hosted_interface_are_public_and_the_rest_is_not(client):
    root = client.get("/")
    assert root.status_code != 401, "the hosted UI must load before it can be given the token"
    assert client.get("/index.html").status_code != 401
    assert client.get("/assets/does-not-exist.js").status_code != 401
    assert client.request("HEAD", "/").status_code != 401
    for path in (
        "/openapi.json",
        "/docs",
        "/redoc",
        "/docs/oauth2-redirect",
        "/api/v1/runtime/wsl",
    ):
        assert client.get(path).status_code == 401, path


def test_every_route_outside_api_and_ws_is_documentation_or_the_interface():
    # The public rule in TokenGate says "a GET or HEAD outside /api and /ws is a file of the hosted
    # interface". That is only true while no other route lives there: this pins it.
    paths = [path for path, _ in all_routes()]
    assert len([path for path in paths if path.startswith("/api/")]) > 100, (
        "the walk reached the routers"
    )
    outside = {path for path in paths if not path.startswith(("/api/", "/ws/"))}
    assert outside <= trust.DOCUMENTATION_PATHS | {""}, (
        f"unexpected route(s) outside /api and /ws: {outside}"
    )
    assert trust.DOCUMENTATION_PATHS <= outside, (
        "FastAPI's documentation routes are what the list names"
    )


async def test_odd_paths_cannot_reach_a_handler_without_the_token(monkeypatch):
    # httpx tidies a URL before sending it, so these go into the application as ASGI scopes.
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    marker = b"distributionName"  # a field of GET /api/v1/runtime/wsl, answered only by its handler
    reached = await drive(
        app,
        make_scope(
            path="/api/v1/runtime/wsl", headers=[(TOKEN_HEADER.lower().encode(), TOKEN.encode())]
        ),
    )
    assert status_of(reached) == 200 and marker in body_of(reached), (
        "control: the handler answers with the token"
    )
    for path in (
        "//api/v1/runtime/wsl",
        "/./api/v1/runtime/wsl",
        "/static/../api/v1/runtime/wsl",
        "/%2e/api/v1/runtime/wsl",
        "/API/v1/runtime/wsl",
        "/api/v1/runtime/wsl/",
        "/api/v1/runtime/wsl;x",
        "/api/v1/runtime//wsl",
        "/ /api/v1/runtime/wsl",
        "/index.html/../../api/v1/runtime/wsl",
    ):
        answer = await drive(app, make_scope(path=path))
        assert marker not in body_of(answer), path
        assert status_of(answer) in {401, 404, 405, 307}, (path, status_of(answer))


async def test_the_application_never_sees_the_token(monkeypatch):
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    recorder = Recorder()
    gate = TokenGate(recorder)
    original = make_scope(
        query=f"a=1&{TOKEN_QUERY}={TOKEN}&b=%20c&token=terminal-secret&{TOKEN_QUERY}={OTHER}&".encode(),
        headers=[
            (b"x-other", b"kept"),
            (TOKEN_HEADER.lower().encode(), TOKEN.encode()),
            (b"accept", b"*/*"),
        ],
    )
    snapshot = (list(original["headers"]), original["query_string"])
    assert status_of(await drive(gate, original)) == 204
    seen = recorder.scopes[0]
    assert seen is not original
    assert seen["headers"] == [
        (b"host", b"127.0.0.1:8765"),
        (b"x-other", b"kept"),
        (b"accept", b"*/*"),
    ]
    assert seen["query_string"] == b"a=1&b=%20c&token=terminal-secret", (
        "only the service's token is removed, in order"
    )
    assert TOKEN.encode() not in repr(seen).encode()
    assert (list(original["headers"]), original["query_string"]) == snapshot, (
        "the caller's scope is not edited"
    )
    # A request that carries the token only in the header keeps its query byte for byte.
    recorder.scopes.clear()
    only_header = make_scope(
        query=b"x=1&&y=%41", headers=[(TOKEN_HEADER.lower().encode(), TOKEN.encode())]
    )
    await drive(gate, only_header)
    assert recorder.scopes[0]["query_string"] == b"x=1&&y=%41"


async def test_a_response_to_an_address_that_holds_the_token_is_never_cached(monkeypatch):
    # A browser keeps a cacheable response under its address, and the address would hold the token.
    monkeypatch.setenv(TOKEN_ENV, TOKEN)

    async def with_caching(scope, receive, send):
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"image/png"),
                    (b"Cache-Control", b"max-age=3600"),
                    (b"etag", b'"abc"'),
                ],
            }
        )
        await send({"type": "http.response.body", "body": b"x"})

    def cache_headers(messages):
        start = next(m for m in messages if m["type"] == "http.response.start")
        return [value for key, value in start["headers"] if key.lower() == b"cache-control"]

    gate = TokenGate(with_caching)
    by_address = await drive(gate, make_scope(query=f"{TOKEN_QUERY}={TOKEN}".encode()))
    assert cache_headers(by_address) == [b"no-store"], "one header: the application's is replaced"
    start = next(m for m in by_address if m["type"] == "http.response.start")
    assert (b"etag", b'"abc"') in start["headers"], "nothing else is touched"
    assert body_of(by_address) == b"x"
    # A token in a header is in no address: the application's own caching stays as it was.
    in_header = [(TOKEN_HEADER.lower().encode(), TOKEN.encode())]
    by_header = await drive(gate, make_scope(headers=in_header))
    assert cache_headers(by_header) == [b"max-age=3600"]
    # A refusal is never cached either.
    refused = await drive(gate, make_scope(query=f"{TOKEN_QUERY}={OTHER}".encode()))
    assert status_of(refused) == 401 and cache_headers(refused) == [b"no-store"]


async def test_a_websocket_application_never_sees_the_token(monkeypatch):
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    recorder = Recorder()
    await drive(
        TokenGate(recorder),
        make_scope("websocket", "/ws/v1/events", query=f"{TOKEN_QUERY}={TOKEN}".encode()),
    )
    assert len(recorder.scopes) == 1 and recorder.scopes[0]["query_string"] == b""


def test_the_token_is_compared_in_constant_time(monkeypatch):
    calls = []
    real = hmac.compare_digest

    def spy(first, second):
        calls.append((first, second))
        return real(first, second)

    monkeypatch.setattr(trust.hmac, "compare_digest", spy)
    assert token_matches([TOKEN], TOKEN) is True
    assert calls == [(TOKEN.encode(), TOKEN.encode())], "bytes against bytes, never ==, never str"
    calls.clear()
    assert token_matches([TOKEN, OTHER, ""], TOKEN) is True
    assert len(calls) == 3, (
        "every presented value is compared, so the time does not say which one matched"
    )
    calls.clear()
    assert token_matches(["é" * 40], TOKEN) is False and len(calls) == 1
    assert token_matches([], TOKEN) is False
    # And it is what the live gate calls.
    calls.clear()
    monkeypatch.setenv(TOKEN_ENV, TOKEN)
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    TestClient(app, base_url=LOOPBACK).get("/api/v1/runtime/wsl", headers={TOKEN_HEADER: OTHER})
    assert (OTHER.encode(), TOKEN.encode()) in calls


def test_the_token_is_never_echoed(client):
    secret = "SECRET-PRESENTED-VALUE-0123456789abcdef"
    probes = [
        client.get("/api/v1/runtime/wsl", headers={TOKEN_HEADER: secret}),
        client.get("/api/v1/runtime/wsl", params={TOKEN_QUERY: secret}),
        client.get("/api/v1/health", headers={TOKEN_HEADER: secret}),
        client.get("/api/v1/health", params={"nonce": NONCE}),
        client.post("/api/v1/projects", headers={TOKEN_HEADER: secret}, json={"x": secret}),
        # Handlers that do run (and refuse the request) must not repeat the token either:
        client.get(
            "/api/v1/projects/files", headers={TOKEN_HEADER: TOKEN}
        ),  # missing parameter: 422
        client.get(f"/api/v1/projects/files?{TOKEN_QUERY}={TOKEN}"),  # the token in the URL: 422
        client.post("/api/v1/projects", headers={TOKEN_HEADER: TOKEN}, content=b"{not json"),
    ]
    assert [p.status_code for p in probes[:4]] == [401, 401, 200, 200]
    assert {p.status_code for p in probes[5:]} <= {400, 422}
    for answer in probes:
        text = answer.text + repr(dict(answer.headers))
        assert TOKEN not in text and secret not in text and OTHER not in text


# =============================================================================================
# 3. The server's own log lines
# =============================================================================================


@pytest.mark.parametrize(
    "line,expected",
    [
        (
            "GET /api/v1/jobs/x/artifacts/a.png?sbtoken=ABC123 HTTP/1.1",
            "GET /api/v1/jobs/x/artifacts/a.png?sbtoken=[redacted] HTTP/1.1",
        ),
        ("/ws/v1/events?sbtoken=ABC123", "/ws/v1/events?sbtoken=[redacted]"),
        ("/x?a=1&sbtoken=ABC&b=2", "/x?a=1&sbtoken=[redacted]&b=2"),
        (
            "/ws/v1/terminals/t?token=term%2Bsecret&sbtoken=ABC",
            "/ws/v1/terminals/t?token=[redacted]&sbtoken=[redacted]",
        ),
        ("/x?SBTOKEN=ABC", "/x?SBTOKEN=[redacted]"),
        ("/x?notatoken=ABC&mysbtoken=ABC", "/x?notatoken=ABC&mysbtoken=ABC"),
        ("no query at all", "no query at all"),
    ],
)
def test_secrets_are_blanked_in_log_text(line, expected):
    assert redact_secrets(line) == expected


def test_the_filter_blanks_uvicorns_access_and_websocket_lines(monkeypatch):
    install_log_redaction()
    install_log_redaction()  # idempotent
    for name in ("uvicorn", "uvicorn.access", "uvicorn.error"):
        assert (
            sum(isinstance(item, RedactTokens) for item in logging.getLogger(name).filters) == 1
        ), name

    captured: list[str] = []

    class Capture(logging.Handler):
        def emit(self, record):
            captured.append(record.getMessage())

    handler = Capture()
    access, error = logging.getLogger("uvicorn.access"), logging.getLogger("uvicorn.error")
    old_levels = (access.level, error.level)
    for logger in (access, error):
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
    try:
        # The shapes uvicorn 0.53 logs: h11_impl (access) and websockets_impl (error logger).
        access.info(
            '%s - "%s %s HTTP/%s" %d',
            "127.0.0.1:50000",
            "GET",
            f"/api/v1/jobs/x/artifacts/a.png?{TOKEN_QUERY}={TOKEN}",
            "1.1",
            200,
        )
        error.info(
            '%s - "WebSocket %s" [accepted]',
            "127.0.0.1:50001",
            f"/ws/v1/events?{TOKEN_QUERY}={TOKEN}",
        )
        error.info(
            '%s - "WebSocket %s" 403',
            "127.0.0.1:50002",
            f"/ws/v1/terminals/t?token=TERM&{TOKEN_QUERY}={TOKEN}",
        )
        access.info("%(path)s", {"path": f"/x?{TOKEN_QUERY}={TOKEN}"})
        error.info(f"plain message /y?{TOKEN_QUERY}={TOKEN}")
    finally:
        for logger, level in ((access, old_levels[0]), (error, old_levels[1])):
            logger.removeHandler(handler)
            logger.setLevel(level)
    assert len(captured) == 5
    assert all(TOKEN not in line and "TERM" not in line for line in captured), captured
    assert all("[redacted]" in line for line in captured)


def test_query_pairs_split_and_decode_like_the_framework_does():
    assert query_pairs(b"") == []
    assert query_pairs(b"a=1&&b&c=%20x+y&sb%74oken=T") == [
        (b"a=1", "a", "1"),
        (b"b", "b", ""),
        (b"c=%20x+y", "c", " x y"),
        (b"sb%74oken=T", "sbtoken", "T"),
    ]


# =============================================================================================
# 4. A real service in a child process, started with a token
# =============================================================================================


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def stop_tree(process: subprocess.Popen) -> None:
    """The venv's python.exe is a launcher that runs the real interpreter as a child: stop both."""
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True, check=False
            )
        else:
            process.terminate()
        process.wait(timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        process.kill()


class RealService:
    def __init__(self, port: int, log: Path):
        self.port, self.log = port, log
        self.url = f"http://127.0.0.1:{port}"

    def log_text(self) -> str:
        return self.log.read_bytes().decode("utf-8", errors="replace")


@pytest.fixture(scope="module")
def real_service(tmp_path_factory):
    profile = tmp_path_factory.mktemp("token-service")
    port, log = free_port(), profile / "service.log"
    environment = {
        **os.environ,
        # What is in front of the path stays there (a guard that keeps tests away from WSL).
        "PYTHONPATH": os.pathsep.join(filter(None, [os.environ.get("PYTHONPATH"),
                                                    str(REPO / "daemon")])),
        "LOCALAPPDATA": str(profile),
        "NANOMUCK_SETTINGS_DIR": str(profile / "settings"),
        TOKEN_ENV: TOKEN,
        "PYTHONUNBUFFERED": "1",
        "PYTHONIOENCODING": "utf-8",
    }
    environment.pop("NANOMUCK_ALLOWED_HOSTS", None)  # real requests carry a real Host header
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with log.open("wb") as sink:
        process = subprocess.Popen(
            [sys.executable, "-m", "nanomuckd", "--port", str(port)],
            cwd=REPO,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=sink,
            stderr=subprocess.STDOUT,
            creationflags=flags,
        )
        try:
            deadline = time.monotonic() + 120
            while True:
                if process.poll() is not None:
                    pytest.fail(
                        f"the service stopped at start-up (exit {process.returncode}):\n"
                        + log.read_bytes().decode("utf-8", errors="replace")[-2000:]
                    )
                try:
                    if (
                        httpx.get(f"http://127.0.0.1:{port}/api/v1/health", timeout=2).status_code
                        == 200
                    ):
                        break
                except httpx.HTTPError:
                    pass
                if time.monotonic() > deadline:
                    pytest.fail(
                        "the service did not answer within 120 s:\n"
                        + log.read_bytes().decode("utf-8", errors="replace")[-2000:]
                    )
                time.sleep(0.25)
            yield RealService(port, log)
        finally:
            stop_tree(process)


def test_a_real_service_says_it_wants_a_token_and_proves_it_holds_it(real_service):
    answer = httpx.get(f"{real_service.url}/api/v1/health", params={"nonce": NONCE}, timeout=10)
    assert answer.status_code == 200
    body = answer.json()
    assert body == {
        "service": "nanomuckd",
        "version": __version__,
        "revision": build_revision(),
        "tokenRequired": True,
        "proof": PROOF_VECTOR,
    }
    assert httpx.get(f"{real_service.url}/api/v1/runtime/wsl", timeout=10).status_code == 401
    ok = httpx.get(
        f"{real_service.url}/api/v1/runtime/wsl", headers={TOKEN_HEADER: TOKEN}, timeout=10
    )
    # The service inherits this process's environment, so it names the same configured distribution.
    assert ok.status_code == 200 and ok.json()["distributionName"] == WslRuntime().distribution


def test_a_real_preflight_for_the_token_header_is_allowed_and_needs_no_token(real_service):
    # What the desktop webview (another origin) does before its first request with the header.
    asked = httpx.options(
        f"{real_service.url}/api/v1/projects/open",
        headers={
            "Origin": IDE,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": f"content-type, {TOKEN_HEADER.lower()}",
        },
        timeout=10,
    )
    assert asked.status_code == 200 and asked.headers["access-control-allow-origin"] == IDE
    allowed = {
        item.strip().lower() for item in asked.headers["access-control-allow-headers"].split(",")
    }
    assert {"content-type", TOKEN_HEADER.lower()} <= allowed
    # Then the request itself, from that origin, with and without the token.
    served = httpx.get(
        f"{real_service.url}/api/v1/runtime/wsl",
        headers={"Origin": IDE, TOKEN_HEADER: TOKEN},
        timeout=10,
    )
    assert served.status_code == 200 and served.headers["access-control-allow-origin"] == IDE
    refused = httpx.get(
        f"{real_service.url}/api/v1/runtime/wsl", headers={"Origin": IDE}, timeout=10
    )
    assert refused.status_code == 401 and refused.headers["access-control-allow-origin"] == IDE
    # A foreign page gets neither the preflight nor anything readable.
    foreign = httpx.options(
        f"{real_service.url}/api/v1/projects/open",
        headers={"Origin": EVIL, "Access-Control-Request-Method": "POST"},
        timeout=10,
    )
    assert foreign.status_code == 403 and "access-control-allow-origin" not in foreign.headers


def test_a_real_websocket_handshake_needs_the_token(real_service):
    from websockets.exceptions import InvalidStatus
    from websockets.sync.client import connect

    address = f"ws://127.0.0.1:{real_service.port}/ws/v1/events"
    headers = {"Origin": IDE}
    for url in (address, f"{address}?{TOKEN_QUERY}={OTHER}"):
        with pytest.raises(InvalidStatus) as refused:
            connect(url, additional_headers=headers, open_timeout=15)
        assert refused.value.response.status_code == 403, url
    for url, extra in ((f"{address}?{TOKEN_QUERY}={TOKEN}", {}), (address, {TOKEN_HEADER: TOKEN})):
        with connect(url, additional_headers={**headers, **extra}, open_timeout=15) as socket_:
            assert '"connection.ready"' in socket_.recv(timeout=15)


def test_a_real_terminal_needs_both_tokens_and_its_shell_never_sees_the_service_token(
    real_service, tmp_path_factory
):
    # The most powerful route there is: a shell in the project. It needs the service's token (the
    # gate) and the terminal's own per-session secret (the handler), and the shell it opens is a
    # process of the EDA runtime, which must not have been handed the service's token.
    from websockets.exceptions import InvalidStatus
    from websockets.sync.client import connect

    base, ide, auth = real_service.url, {"Origin": IDE}, {TOKEN_HEADER: TOKEN}
    terminals = f"{base}/api/v1/terminals"
    runtime = httpx.get(f"{base}/api/v1/health", headers=auth, timeout=10).json()["runtime"]
    if runtime["status"] != "available":
        pytest.skip("terminals run in the EDA runtime, which this machine does not have")
    project = httpx.post(
        f"{base}/api/v1/projects",
        headers={**auth, **ide},
        json={
            "parentPath": str(tmp_path_factory.mktemp("token-terminal")),
            "name": "Token Terminal",
            "template": "counter",
        },
        timeout=60,
    )
    assert project.status_code == 201, project.text
    wanted = {"descriptorPath": project.json()["descriptorPath"]}
    assert httpx.post(terminals, headers=ide, json=wanted, timeout=60).status_code == 401
    created = httpx.post(terminals, headers={**auth, **ide}, json=wanted, timeout=60)
    assert created.status_code == 201, created.text
    terminal = created.json()
    address = f"ws://127.0.0.1:{real_service.port}/ws/v1/terminals/{terminal['id']}"

    # Neither secret opens it alone, and a wrong one does not open it with the other.
    for query in (
        f"token={terminal['token']}",
        f"{TOKEN_QUERY}={TOKEN}",
        f"token=wrong&{TOKEN_QUERY}={TOKEN}",
        f"token={terminal['token']}&{TOKEN_QUERY}={OTHER}",
    ):
        with pytest.raises(InvalidStatus) as refused:
            connect(f"{address}?{query}", additional_headers=ide, open_timeout=15)
        assert refused.value.response.status_code == 403, query

    # Both open it, and what runs in it is a real shell of the runtime without the service's token.
    command = (
        "echo sb-terminal-$((40+2)); printenv NANOMUCK_TOKEN || echo sb-no-token-$((1+1))\r"
    )
    url = f"{address}?token={terminal['token']}&{TOKEN_QUERY}={TOKEN}"
    with connect(url, additional_headers=ide, open_timeout=15) as socket_:
        socket_.send(json.dumps({"type": "input", "data": command}))
        seen, deadline = "", time.monotonic() + 90
        while time.monotonic() < deadline and "sb-no-token-2" not in seen:
            try:
                message = json.loads(socket_.recv(timeout=5))
            except TimeoutError:
                continue
            if message.get("type") == "output":
                seen += message.get("data", "")
        assert "sb-terminal-42" in seen and "sb-no-token-2" in seen, seen[-800:]
        assert TOKEN not in seen and TOKEN[:16] not in seen

    close = f"{terminals}/{terminal['id']}/close"
    assert httpx.post(close, timeout=10).status_code == 401
    # With the token the route answers (the session is already gone: its socket was closed above).
    closed = httpx.post(close, headers=auth, timeout=30)
    assert closed.status_code == 200 and isinstance(closed.json()["closed"], bool)


def test_the_real_service_never_writes_the_token_to_its_log(real_service):
    # Everything above (and this) went through uvicorn's access log, with the token in a header,
    # in a query string and in a WebSocket URL.
    url = f"{real_service.url}/api/v1/runtime/wsl?{TOKEN_QUERY}={TOKEN}&other=1"
    assert httpx.get(url, timeout=10).status_code == 200
    assert (
        httpx.get(
            f"{real_service.url}/api/v1/runtime/wsl?{TOKEN_QUERY}={OTHER}", timeout=10
        ).status_code
        == 401
    )
    from websockets.sync.client import connect

    with connect(
        f"ws://127.0.0.1:{real_service.port}/ws/v1/events?{TOKEN_QUERY}={TOKEN}",
        additional_headers={"Origin": IDE},
        open_timeout=15,
    ) as socket_:
        socket_.recv(timeout=15)
    time.sleep(1.0)  # let the server finish writing its lines
    log = real_service.log_text()
    assert "GET /api/v1/runtime/wsl" in log, "control: the request lines are in the log at all"
    assert f"{TOKEN_QUERY}=[redacted]" in log, (
        "control: the lines that carried a token are there, blanked"
    )
    assert TOKEN not in log and OTHER not in log
    assert TOKEN[:16] not in log and OTHER[:16] not in log


# =============================================================================================
# 5. The three sides agree: the service, the window and the shell are written in three languages
# =============================================================================================


def _source(*parts: str) -> str:
    return REPO.joinpath(*parts).read_text(encoding="utf-8")


def test_the_shell_the_window_and_the_service_use_the_same_names():
    rust = _source("src-tauri", "src", "launch_trust.rs")
    script = _source("app", "src", "api", "token.ts")
    updates = _source("src-tauri", "src", "updates.rs")
    # The shell: what it sets for the service, what it asks, how the proof is made, what it gives
    # the window.
    for declaration in (
        f'TOKEN_ENV: &str = "{TOKEN_ENV}"',
        f'HEALTH_PATH: &str = "{HEALTH_PATH}"',
        f'PROOF_PREFIX: &str = "{HEALTH_PROOF_PREFIX}"',
        'REQUIRE_TOKEN_ENV: &str = "NANOMUCK_REQUIRE_TOKEN"',
        'WINDOW_GLOBAL: &str = "__SB_TOKEN__"',
        "SERVICE_PORT: u16 = 8765",
        f'SHELL_PID_ENV: &str = "{SHELL_PID}"',
    ):
        assert declaration in rust, declaration
    # The window: where the shell put the token, and what it sends to the service.
    for declaration in (
        'TOKEN_GLOBAL = "__SB_TOKEN__"',
        f'TOKEN_HEADER = "{TOKEN_HEADER}"',
        f'TOKEN_QUERY = "{TOKEN_QUERY}"',
    ):
        assert declaration in script, declaration
    # The shell's own update check asks the service with the same variable and header.
    assert f'"{TOKEN_ENV}"' in updates and f'"{TOKEN_HEADER}"' in updates


def test_the_shell_defines_the_token_only_for_the_origins_the_service_serves():
    rust = _source("src-tauri", "src", "launch_trust.rs")
    block = re.search(r"const WEBVIEW_ORIGINS: \[&str; (\d+)\] = \[(.*?)\];", rust, re.S)
    assert block, "the shell's list of the IDE's origins moved"
    origins = re.findall(r'"([^"]+)"', block.group(2))
    assert len(origins) == int(block.group(1))
    assert origins == IDE_ORIGINS, "the shell and the service must name the same IDE origins"
    # The service's own page is not one of them: the shell never injects the token into it.
    assert not any(origin.endswith(":8765") for origin in origins)
