import pytest
from nanomuckd import ai_assistant
from nanomuckd.ai_assistant import AiReviewRequest, context_files, endpoint_url
from nanomuckd.projects import ProjectError, ProjectService


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://example.com/v1/chat/completions",
        "https://user:key@example.com/chat/completions",
        "https://example.com/chat/completions?key=test",
        "https://example.com/not-an-api",
    ],
)
def test_bad_endpoint(endpoint):
    with pytest.raises(ProjectError):
        endpoint_url(endpoint)


def test_https_and_local_compatible_endpoints():
    assert endpoint_url("https://provider.example/v1/chat/completions")
    assert endpoint_url("http://127.0.0.1:1234/v1/chat/completions")


@pytest.mark.asyncio
async def test_explicit_context_and_memory_only_key(tmp_path, monkeypatch):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "ai-lab", "counter")
    calls = []
    monkeypatch.setattr(
        ai_assistant, "send_review", lambda *args: calls.append(args) or "Review text"
    )
    data = dict(
        descriptorPath=project.descriptorPath,
        endpoint="https://provider.example/chat/completions",
        model="test-model",
        apiKey="canary-key",
        prompt="Review RTL",
        files=["src/counter.sv"],
    )
    with pytest.raises(ProjectError, match="approve"):
        await ai_assistant.review(AiReviewRequest(**data), projects)
    assert calls == []
    result = await ai_assistant.review(AiReviewRequest(**data, consent=True), projects)
    assert result["filesSent"] == ["src/counter.sv"]
    assert not result["filesChanged"] and not result["toolsExecuted"]
    assert calls[0][2] == "canary-key"
    assert "counter.sv" in calls[0][3][1]["content"]
    assert "testbench" not in calls[0][3][1]["content"]
    for path in tmp_path.rglob("*"):
        if path.is_file():
            assert b"canary-key" not in path.read_bytes()


def test_context_path_secrets_size_and_binary(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "context", "counter")
    for name in ("../outside", ".env", "credentials.json"):
        with pytest.raises(ProjectError):
            context_files(project, projects, [name])
    from pathlib import Path

    Path(project.root, "bad.v").write_bytes(b"\xff\x00")
    with pytest.raises(ProjectError, match="UTF-8"):
        context_files(project, projects, ["bad.v"])


def test_provider_error_never_echoes_body_or_key(monkeypatch):
    from urllib.error import HTTPError

    class Broken:
        def open(self, *args, **kwargs):
            raise HTTPError("https://provider.example/secret", 401, "canary-key", {}, None)

    monkeypatch.setattr(ai_assistant, "build_opener", lambda *args: Broken())
    with pytest.raises(ProjectError) as caught:
        ai_assistant.send_review(
            "https://provider.example/chat/completions", "model", "canary-key", []
        )
    assert "canary-key" not in str(caught.value)
    assert "HTTP 401" in str(caught.value)


def test_invalid_ai_http_request_never_echoes_key():
    from fastapi.testclient import TestClient
    from nanomuckd.app import app

    with TestClient(app) as client:
        response = client.post("/api/v1/ai/review", json={"apiKey": "private-canary"})
    assert response.status_code == 422
    assert "private-canary" not in response.text


def test_ai_requires_trusted_ide_origin(tmp_path):
    from fastapi.testclient import TestClient
    from nanomuckd.app import app
    from nanomuckd.projects import ProjectService

    project = ProjectService().create(str(tmp_path), "origin", "counter")
    data = dict(
        descriptorPath=project.descriptorPath,
        endpoint="http://127.0.0.1:1234/v1/chat/completions",
        model="local",
        apiKey="",
        prompt="review",
        consent=True,
    )
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/ai/review", json=data, headers={"Origin": "https://untrusted.example"}
        )
    assert response.status_code == 403


@pytest.mark.parametrize(
    "endpoint", ["https://[broken/chat/completions", "https://example.com:bad/chat/completions"]
)
def test_malformed_url_is_clean_error(endpoint):
    with pytest.raises(ProjectError):
        endpoint_url(endpoint)
