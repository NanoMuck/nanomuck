"""The browser-facing trust boundary (nanomuckd/trust.py) covers every route.

A web page the user has open can make the browser send requests to the loopback daemon, and DNS
rebinding makes the daemon look same-origin to such a page. These tests pin the rules and, above
all, enumerate the application's routes so that a route added later cannot opt out.
"""

import re

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import IDE_ORIGINS, app
from nanomuckd.trust import (
    HOST_MESSAGE,
    ORIGIN_MESSAGE,
    WEBSOCKET_REFUSED,
    host_allowed,
    host_name,
)
from starlette.testclient import WebSocketDisconnect

EVIL = "https://evil.example"
LOOPBACK = "http://127.0.0.1:8765"


@pytest.fixture
def client(monkeypatch):
    """A client that talks to the daemon the way the desktop app does: by its loopback address."""
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    return TestClient(app, base_url=LOOPBACK)


def http_routes() -> list[tuple[str, str]]:
    """Every (method, concrete path) the application serves, from its OpenAPI document."""
    result = []
    for path, operations in app.openapi()["paths"].items():
        concrete = re.sub(r"\{[^}]+\}", "x", path)
        for method in operations:
            if method.upper() in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
                result.append((method.upper(), concrete))
    return sorted(result)


def websocket_routes() -> list[str]:
    paths = []
    for route in app.routes:
        if type(route).__name__ in {"APIWebSocketRoute", "WebSocketRoute"}:
            paths.append(re.sub(r"\{[^}]+\}", "x", route.path))
    return sorted(paths)


def test_the_route_inventory_is_not_empty_and_includes_late_routers(client):
    routes = http_routes()
    mutating = [item for item in routes if item[0] != "GET"]
    assert len(routes) > 100 and len(mutating) > 60
    # Routers included after the app was built are part of the inventory too.
    assert ("POST", "/api/v1/scripts/run") in routes
    assert ("POST", "/api/v1/pipelines") in routes
    assert "/ws/v1/events" in websocket_routes()
    assert any(path.startswith("/ws/v1/terminals/") for path in websocket_routes())


def test_every_http_route_refuses_a_foreign_origin(client):
    served = []
    for method, path in http_routes():
        response = client.request(method, path, headers={"Origin": EVIL})
        if response.status_code != 403 or response.json().get("detail") != ORIGIN_MESSAGE:
            served.append(f"{method} {path} -> {response.status_code}")
    assert not served, "routes that answered a request from a foreign web page:\n" + "\n".join(
        served)


def test_every_http_route_refuses_a_non_loopback_host(client):
    # DNS rebinding: the page's own name resolves to 127.0.0.1, so its Origin matches its Host.
    served = []
    for method, path in http_routes():
        response = client.request(method, path, headers={
            "Host": "evil.example:8765", "Origin": "http://evil.example:8765"})
        if response.status_code != 403 or response.json().get("detail") != HOST_MESSAGE:
            served.append(f"{method} {path} -> {response.status_code}")
    assert not served, "routes that answered a rebound host name:\n" + "\n".join(served)


@pytest.mark.parametrize("path", websocket_routes())
def test_every_websocket_refuses_a_foreign_origin_and_a_foreign_host(client, path):
    # The test client addresses WebSockets to "testserver" whatever its base URL says, so every
    # case states the loopback Host explicitly: the refusal must come from the header under test.
    for headers in ({"Host": "127.0.0.1:8765", "Origin": EVIL},
                    {"Host": "evil.example:8765"},
                    {"Host": "evil.example:8765", "Origin": "http://evil.example:8765"}):
        with pytest.raises(WebSocketDisconnect) as refused:
            with client.websocket_connect(path, headers=headers):
                pass
        assert refused.value.code == WEBSOCKET_REFUSED, headers


def test_a_refused_request_never_reaches_its_handler(client, tmp_path):
    response = client.post("/api/v1/projects", headers={"Origin": EVIL}, json={
        "parentPath": str(tmp_path), "name": "must-not-exist", "template": "counter"})
    assert response.status_code == 403
    assert not (tmp_path / "must-not-exist").exists()


def test_the_ide_origins_are_served(client):
    for origin in [*IDE_ORIGINS, LOOPBACK]:
        response = client.get("/api/v1/health", headers={"Origin": origin})
        assert response.status_code == 200, origin
    event_socket = client.websocket_connect(
        "/ws/v1/events", headers={"Host": "127.0.0.1:8765", "Origin": IDE_ORIGINS[2]})
    with event_socket as socket:
        assert socket.receive_json()["type"] == "connection.ready"


def test_command_line_clients_without_an_origin_are_served(client):
    # curl, the installer smoke test and the verification scripts send no Origin: a web page
    # cannot send a request without one, so this is not an opening for pages.
    assert client.get("/api/v1/health").status_code == 200
    assert client.post("/api/v1/projects/open", json={"descriptorPath": "x"}).status_code != 403


@pytest.mark.parametrize("origin", [
    "null", "http://localhost", "http://127.0.0.1", "http://127.0.0.1:9", "https://127.0.0.1:8765",
    "http://127.0.0.1.evil.example", "http://tauri.localhost.evil.example", EVIL, ""])
def test_other_origins_are_refused_even_when_they_look_local(client, origin):
    for method in ("GET", "POST", "PUT", "DELETE"):
        assert client.request(method, "/api/v1/health", headers={"Origin": origin}).status_code \
            == 403, (method, origin)


@pytest.mark.parametrize("host,expected", [
    ("127.0.0.1", True), ("127.0.0.1:8765", True), ("localhost", True), ("LOCALHOST:1420", True),
    ("[::1]", True), ("[::1]:8765", True), ("evil.example", False), ("evil.example:8765", False),
    ("127.0.0.1.evil.example", False), ("localhost.evil.example:8765", False), ("", False),
    (None, False), ("[::1", False), ("0.0.0.0:8765", False), ("192.168.1.5:8765", False)])
def test_host_names(host, expected):
    assert host_allowed(host) is expected


def test_host_name_parsing():
    assert host_name("127.0.0.1:8765") == "127.0.0.1"
    assert host_name("[::1]:8765") == "[::1]"
    assert host_name("Localhost") == "localhost"
    assert host_name(None) is None


def test_extra_hosts_are_opt_in_and_exact(monkeypatch):
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    assert not host_allowed("testserver")
    monkeypatch.setenv("NANOMUCK_ALLOWED_HOSTS", "testserver, other-name")
    assert host_allowed("testserver") and host_allowed("other-name:80")
    assert not host_allowed("testserver.evil.example")


# --- The optional per-launch token (SEC-2, tests/daemon/test_token.py) sits inside these rules ---
# A service started with NANOMUCK_TOKEN checks the token after the Host and Origin rules, never
# instead of them: a caller that holds the token is still refused when its page is foreign or its
# Host header is not the local machine.

TOKEN = "0123456789abcdef" * 4


@pytest.fixture
def token_client(monkeypatch):
    monkeypatch.setenv("NANOMUCK_TOKEN", TOKEN)
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    return TestClient(app, base_url=LOOPBACK)


def test_the_token_layer_is_inside_the_trust_boundary():
    names = [item.cls.__name__ for item in app.user_middleware]
    assert names[0] == "TrustBoundary" and names.index("TokenGate") > 0


def test_a_token_does_not_open_a_foreign_origin_on_any_route(token_client):
    served = []
    for method, path in http_routes():
        for headers in ({"Origin": EVIL}, {"Origin": EVIL, "X-NanoMuck-Token": TOKEN}):
            response = token_client.request(method, path, headers=headers)
            if response.status_code != 403 or response.json().get("detail") != ORIGIN_MESSAGE:
                served.append(f"{method} {path} -> {response.status_code}")
    assert not served, "routes that answered a foreign page while a token was configured:\n" + (
        "\n".join(served))


def test_a_token_does_not_open_a_rebound_host_on_any_route(token_client):
    served = []
    for method, path in http_routes():
        headers = {"Host": "evil.example:8765", "Origin": "http://evil.example:8765",
                   "X-NanoMuck-Token": TOKEN}
        response = token_client.request(method, path, headers=headers)
        if response.status_code != 403 or response.json().get("detail") != HOST_MESSAGE:
            served.append(f"{method} {path} -> {response.status_code}")
    assert not served, "routes that answered a rebound host while a token was configured:\n" + (
        "\n".join(served))


@pytest.mark.parametrize("path", websocket_routes())
def test_a_token_does_not_open_a_foreign_websocket(token_client, path):
    for headers in ({"Host": "127.0.0.1:8765", "Origin": EVIL},
                    {"Host": "evil.example:8765", "Origin": "http://evil.example:8765"}):
        with pytest.raises(WebSocketDisconnect) as refused:
            with token_client.websocket_connect(f"{path}?sbtoken={TOKEN}", headers=headers):
                pass
        assert refused.value.code == WEBSOCKET_REFUSED, headers
