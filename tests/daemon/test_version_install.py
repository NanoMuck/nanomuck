import asyncio

import pytest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult
from nanomuckd.version_install import (
    InstallRequest,
    VersionInstallAdapter,
    plan,
    repository_versions,
)
from test_jobs import FakeRuntime


class AptRuntime(FakeRuntime):
    def __init__(self):
        self.commands = []

    async def run(self, command, cwd, on_output, cancel):
        self.commands.append(command)
        if command[:2] == ["apt-cache", "madison"]:
            await on_output("opensta | 2.6.0-1 | https://archive.ubuntu.com repository Packages")
        elif "--simulate" in command:
            await on_output("Inst opensta (2.6.0-1 repository)")
        return ProcessResult(0, False)


async def test_version_discovery_is_read_only_and_rejects_wrong_packages(tmp_path):
    project = ProjectService().create(str(tmp_path), "Discovery", "counter")
    runtime = AptRuntime()
    found = await repository_versions(runtime, project, "sta", asyncio.Event())
    assert found["versions"] == ["2.6.0-1"]
    assert runtime.commands == [["apt-cache", "madison", "opensta"]]
    found = await repository_versions(runtime, project, "klayout", asyncio.Event())
    assert found["versions"] == []  # Wrong package output must not become an install target.
    with pytest.raises(ProjectError):
        await repository_versions(runtime, project, "netgen", asyncio.Event())
    assert all(command[0] == "apt-cache" for command in runtime.commands)


async def test_discovery_filters_source_only_versions(tmp_path):
    project = ProjectService().create(str(tmp_path), "Binary discovery", "counter")

    class SourceRuntime(AptRuntime):
        async def run(self, command, cwd, on_output, cancel):
            await on_output("opensta | 2.6.0-1 | https://archive.ubuntu.com repository Sources")
            await on_output("opensta | 2.6.0-1+b1 | https://archive.ubuntu.com repository Packages")
            return ProcessResult(0, False)

    result = await repository_versions(SourceRuntime(), project, "sta", asyncio.Event())
    assert result["versions"] == ["2.6.0-1+b1"]


def test_discovery_endpoint_checks_origin(tmp_path, monkeypatch):
    import nanomuckd.app as application
    from fastapi.testclient import TestClient

    project = application.projects.create(str(tmp_path), "API discovery", "counter")
    runtime = AptRuntime()
    monkeypatch.setattr(application, "runtime", runtime)
    client = TestClient(application.app, base_url="http://127.0.0.1:8765")
    data = {"descriptorPath": project.descriptorPath, "tool": "sta"}
    assert client.post("/api/v1/suite/available-versions", json=data).status_code == 403
    result = client.post(
        "/api/v1/suite/available-versions", json=data, headers={"Origin": "http://127.0.0.1:8765"}
    )
    assert result.status_code == 200, result.text
    assert result.json()["versions"] == ["2.6.0-1"]
    assert not any(command[0] == "sudo" for command in runtime.commands)


async def test_preview_does_not_install_and_approval_is_bound_to_plan(tmp_path, monkeypatch):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "private-settings"))
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Installer", "counter")
    request = InstallRequest(descriptorPath=project.descriptorPath, tool="sta", version="2.6.0-1")
    runtime = AptRuntime()
    preview = await plan(runtime, project, request, asyncio.Event())
    assert all(command[0] != "sudo" for command in runtime.commands)
    assert preview["command"][-1] == "opensta=2.6.0-1"
    adapter = VersionInstallAdapter(runtime, projects, request)

    async def ignore(*args):
        pass

    with pytest.raises(ProjectError, match="approval"):
        await adapter.run(
            type("Job", (), {"id": "install-test"})(), project, asyncio.Event(), ignore, ignore
        )
    adapter.request = request.model_copy(update={"approved": True, "expectedPlanSha256": "0" * 64})
    with pytest.raises(ProjectError, match="changed"):
        await adapter.run(
            type("Job", (), {"id": "install-test"})(), project, asyncio.Event(), ignore, ignore
        )
    assert all(command[0] != "sudo" for command in runtime.commands)
    adapter.request = request.model_copy(
        update={"approved": True, "expectedPlanSha256": preview["sha256"]}
    )
    before = projects.input_fingerprint(project)
    result = await adapter.run(
        type("Job", (), {"id": "install-test"})(), project, asyncio.Event(), ignore, ignore
    )
    assert runtime.commands[-1] == preview["command"] and result
    assert projects.input_fingerprint(project) != before


async def test_unavailable_and_unknown_versions_never_install(tmp_path):
    project = ProjectService().create(str(tmp_path), "Unavailable", "counter")
    for tool, version in [("sta", "99.0"), ("shell", "1.0")]:
        runtime = AptRuntime()
        with pytest.raises(ProjectError):
            await plan(
                runtime,
                project,
                InstallRequest(descriptorPath=project.descriptorPath, tool=tool, version=version),
                asyncio.Event(),
            )
        assert not any(command[0] == "sudo" for command in runtime.commands)
    with pytest.raises(ValueError):
        InstallRequest(descriptorPath="x", tool="sta", version="1;exec bad")


async def test_oversized_plan_refuses_without_sudo(tmp_path):
    project = ProjectService().create(str(tmp_path), "LargePlan", "counter")

    class LargeRuntime(AptRuntime):
        async def run(self, command, cwd, on_output, cancel):
            if "--simulate" in command:
                await on_output("x" * 70000)
                return ProcessResult(0, False)
            return await super().run(command, cwd, on_output, cancel)

    runtime = LargeRuntime()
    with pytest.raises(ProjectError, match="too large"):
        await plan(
            runtime,
            project,
            InstallRequest(descriptorPath=project.descriptorPath, tool="sta", version="2.6.0-1"),
            asyncio.Event(),
        )
    assert not any(command[0] == "sudo" for command in runtime.commands)


def test_install_guard_blocks_mutations_and_unsafe_cancellation(monkeypatch):
    import nanomuckd.app as application
    from fastapi.testclient import TestClient
    from nanomuckd.models import Job

    manager = application.digital_jobs["install"]
    monkeypatch.setattr(manager, "active", lambda: True)
    monkeypatch.setattr(
        manager,
        "get",
        lambda identity: Job(
            id=identity, projectRoot="/lab", projectName="lab", status="running", stage="run"
        ),
    )
    with TestClient(application.app) as client:
        assert client.post("/api/v1/simulations", json={"descriptorPath": "x"}).status_code == 409
        assert client.post("/api/v1/jobs/install-test/cancel").status_code == 409
        assert client.get("/api/v1/health").status_code == 200
