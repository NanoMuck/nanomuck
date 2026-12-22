import asyncio
import json
from pathlib import Path

import pytest
from nanomuckd.design_suite import MANIFEST, binding_path
from nanomuckd.models import ProjectInfo
from nanomuckd.runtime import suite as suite_module
from nanomuckd.runtime.base import ProcessResult, ToolAnswer
from nanomuckd.runtime.linux import LinuxRuntime
from nanomuckd.runtime.suite import SuiteRuntime, suite_scope
from nanomuckd.runtime.wsl import WslRuntime
from nanomuckd.toolchain import ToolchainService


class Fake:
    def __init__(self):
        self.commands = []

    def status(self):
        from nanomuckd.models import RuntimeStatus
        return RuntimeStatus(type="linux", status="available", detail="test runtime")

    async def tool_version(self, tool):
        return "default-version"

    async def spawn(self, command, cwd):
        self.commands.append(command)

        class Process:
            returncode = 0

            @property
            def stdout(self):
                return self

            async def read(self, limit):
                return b"Verilator 5.020"

            async def wait(self):
                return 0

        return Process()

    async def run(self, command, cwd, output, cancel):
        self.commands.append(command)
        await output("Verilator 5.020")
        return ProcessResult(0)


def project(tmp_path, name, executable):
    root = tmp_path / name
    root.mkdir()
    Path(root, MANIFEST).write_text(json.dumps({"tools": {"verilator": {"version": "5.020"}}}))
    local = binding_path(root)
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_text(json.dumps({"verilator": executable}))
    return ProjectInfo(
        root=str(root),
        descriptorPath=str(root / "test.sbproj"),
        descriptor={"schemaVersion": 1, "name": name},
    )


@pytest.mark.asyncio
async def test_concurrent_projects_and_default_isolation(tmp_path, monkeypatch):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    runtime = SuiteRuntime(Fake())
    a = project(tmp_path, "a", "/tools/a/verilator")
    b = project(tmp_path, "b", "/tools/b/verilator")

    async def run(item):
        with suite_scope(item):
            await asyncio.sleep(0)
            assert await runtime.tool_version("verilator") == "Verilator 5.020"
            return runtime.command(["verilator", "--lint-only"])[0]

    assert await asyncio.gather(run(a), run(b)) == ["/tools/a/verilator", "/tools/b/verilator"]
    assert runtime.command(["verilator"])[0] == "verilator"
    assert await runtime.tool_version("verilator") == "default-version"


@pytest.mark.asyncio
async def test_version_mismatch_and_disabled_tool(tmp_path, monkeypatch):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    runtime = SuiteRuntime(Fake())
    item = project(tmp_path, "mismatch", "/tools/verilator")
    Path(item.root, MANIFEST).write_text(json.dumps({"tools": {"verilator": {"version": "5.02"}}}))
    with suite_scope(item):
        assert await runtime.tool_version("verilator") is None
        assert runtime.command(["bash", "script.sh"]) == ["bash", "script.sh"]
    Path(item.root, MANIFEST).write_text(json.dumps({"tools": {"verilator": {"enabled": False}}}))
    with suite_scope(item):
        assert await runtime.tool_version("verilator") is None
        with pytest.raises(ValueError, match="disabled"):
            runtime.command(["verilator"])


@pytest.mark.asyncio
async def test_primary_probe_and_command_use_binding_in_real_job_context(tmp_path, monkeypatch):
    from nanomuckd.events import EventHub
    from nanomuckd.jobs import JobManager
    from nanomuckd.models import ToolStatus
    from nanomuckd.projects import ProjectService

    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "settings"))
    projects = ProjectService()
    item = projects.create(str(tmp_path), "bound-job", "counter")
    Path(item.root, MANIFEST).write_text(json.dumps({"tools": {"verilator": {"version": "5.020"}}}))
    private = binding_path(item.root)
    private.parent.mkdir(parents=True)
    private.write_text(json.dumps({"verilator": "/opt/trusted/verilator"}))
    runtime = SuiteRuntime(Fake())

    class Adapter:
        async def probe(self):
            version = await runtime.tool_version("verilator")
            return ToolStatus(
                name="verilator", available=bool(version), version=version, detail="test"
            )

        async def run(self, job, project, cancel, on_stage, on_log):
            await asyncio.sleep(0)
            await on_stage("compile", ["verilator", "--lint-only"])
            await runtime.run(["verilator", "--lint-only"], Path(project.root), on_log, cancel)
            return []

    adapter = Adapter()
    adapter.runtime = runtime
    manager = JobManager(adapter, EventHub(), projects)
    created = await manager.create_simulation(item)
    result = await manager.wait(created.id)
    assert result.status == "succeeded"
    assert result.commands[0][0] == "/opt/trusted/verilator"
    assert runtime.delegate.commands[-1][0] == "/opt/trusted/verilator"
    assert "toolBindings" in result.inputFingerprint


# --- one answer about a tool ------------------------------------------------------------------


class Linux(WslRuntime):
    """The managed Linux with set answers: (exit code, text) to the version question and to the
    question whether the program is there. wsl.exe is never started."""

    def __init__(self, version, there=(0, "there"), status="available", delay=0):
        super().__init__("not-installed")
        self.answers, self.state, self.delay = {"version": version, "there": there}, status, delay
        self.questions = []

    def status(self):
        from nanomuckd.models import RuntimeStatus
        return RuntimeStatus(type="wsl", status=self.state, detail="test")

    async def _capture(self, command, limit=None):
        kind = "there" if command[0] == "sh" else "version"
        self.questions.append((kind, command[-1] if kind == "there" else command[0]))
        answer = self.answers[kind]
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def spawn(self, command, cwd):
        (code, text), delay = self.answers["version"], self.delay
        self.questions.append(("version", command[0]))

        class Process:
            returncode = code

            @property
            def stdout(self):
                return self

            async def read(self, limit):
                await asyncio.sleep(delay)
                return text.encode()

            async def wait(self):
                return code

        return Process()


BROKEN = (1, "error: unable to start any build")


def asked_for(tmp_path, monkeypatch, tools, bindings=None):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    item = project(tmp_path, "asked", "/tools/verilator")
    Path(item.root, MANIFEST).write_text(json.dumps({"tools": tools}))
    binding_path(item.root).write_text(json.dumps(bindings or {}))
    return item


async def test_a_tool_that_is_there_and_fails_is_no_answer():
    linux = Linux(BROKEN)
    assert await linux.tool_answer("verilator") == ToolAnswer("no_answer")
    # The program asks through SuiteRuntime, also when no project is open.
    assert await SuiteRuntime(linux).tool_answer("verilator") == ToolAnswer("no_answer")
    assert linux.questions == [("version", "verilator"), ("there", "verilator")] * 2


async def test_a_tool_that_is_gone_is_missing():
    linux = Linux((127, "verilator: not found"), there=(0, "a notice of the shell\ngone"))
    assert await linux.tool_answer("verilator") == ToolAnswer("missing")
    assert await SuiteRuntime(linux).tool_answer("verilator") == ToolAnswer("missing")


@pytest.mark.parametrize("there", [(-1, ""), (1, "Wsl/Service/CreateInstance/E_OUTOFMEMORY"),
                                   (0, ""), (1, "gone"), OSError("no memory for a program")])
async def test_a_linux_that_does_not_answer_at_all_is_no_answer(there):
    assert await Linux((1, ""), there).tool_answer("verilator") == ToolAnswer("no_answer")


@pytest.mark.parametrize("fault", [TimeoutError(), OSError("no memory for a program")])
async def test_a_version_question_that_breaks_off_is_no_answer(fault):
    assert await Linux(fault).tool_answer("verilator") == ToolAnswer("no_answer")


async def test_a_linux_pc_looks_for_the_program_itself(monkeypatch):
    monkeypatch.setattr("nanomuckd.runtime.linux.shutil.which", lambda name: None)
    assert await LinuxRuntime().tool_answer("verilator") == ToolAnswer("missing")
    assert await LinuxRuntime().tool_is_there("verilator") is False
    monkeypatch.setattr("nanomuckd.runtime.linux.shutil.which", lambda name: f"/usr/bin/{name}")
    assert await LinuxRuntime().tool_is_there("verilator") is True


async def test_a_healthy_tool_is_asked_once():
    linux = Linux((0, "Verilator 5.020"))
    assert await SuiteRuntime(linux).tool_answer("verilator") == ToolAnswer(
        "ready", "Verilator 5.020")
    assert linux.questions == [("version", "verilator")]


async def test_nothing_is_started_in_a_linux_that_is_not_there():
    """Not installed is Windows' own answer, so the tool is missing. No list is none."""
    for status, state in (("not_configured", "missing"), ("unknown", "no_answer")):
        linux = Linux((0, "Verilator 5.020"), status=status)
        assert await SuiteRuntime(linux).tool_answer("verilator") == ToolAnswer(state)
        assert linux.questions == []


async def test_another_version_is_named(tmp_path, monkeypatch):
    linux = Linux((0, "Verilator 5.020"))
    runtime = SuiteRuntime(linux)
    with suite_scope(asked_for(tmp_path, monkeypatch, {"verilator": {"version": "5.038"}})):
        assert await runtime.tool_answer("verilator") == ToolAnswer(
            "other_version", "Verilator 5.020", "5.038")
        assert await runtime.tool_version("verilator") is None
    assert linux.questions == [("version", "verilator")] * 2


async def test_a_switched_off_tool_is_off(tmp_path, monkeypatch):
    linux = Linux((0, "Verilator 5.020"))
    with suite_scope(asked_for(tmp_path, monkeypatch, {"verilator": {"enabled": False}})):
        assert await SuiteRuntime(linux).tool_answer("verilator") == ToolAnswer("off")
    assert linux.questions == []


async def test_the_projects_own_program_is_the_one_that_is_looked_for(tmp_path, monkeypatch):
    item = asked_for(tmp_path, monkeypatch, {}, {"verilator": "/tools/own/verilator"})
    for there, state in (((0, "there"), "no_answer"), ((0, "gone"), "missing")):
        linux = Linux(BROKEN, there)
        with suite_scope(item):
            assert await SuiteRuntime(linux).tool_answer("verilator") == ToolAnswer(state)
        assert linux.questions == [("version", "/tools/own/verilator"),
                                   ("there", "/tools/own/verilator")]
        with suite_scope(item):  # the old question asks nothing more than before
            assert await SuiteRuntime(linux).tool_version("verilator") is None
        assert len(linux.questions) == 3


async def test_the_limit_of_the_version_question_is_no_answer(tmp_path, monkeypatch):
    monkeypatch.setattr(suite_module, "PROBE_TIMEOUT", 0.01)
    runtime = SuiteRuntime(Linux((0, "Verilator 5.020"), delay=10))
    with suite_scope(asked_for(tmp_path, monkeypatch, {"verilator": {"version": "5.020"}})):
        assert await runtime.tool_answer("verilator") == ToolAnswer("no_answer")
        with pytest.raises(TimeoutError):
            await runtime.tool_version("verilator")


@pytest.mark.parametrize("version, there, state, sentence", [
    ((0, "5.020"), (0, "there"), "ready", "Verilator is available in the Linux runtime."),
    (BROKEN, (0, "there"), "no_answer", "Verilator gave no answer. Linux may be busy."),
    (BROKEN, (0, "gone"), "missing", "Verilator was not found in the Linux runtime.")])
async def test_the_list_of_tools_says_why_one_is_not_available(version, there, state, sentence):
    status = await ToolchainService(SuiteRuntime(Linux(version, there))).status()
    tool = next(tool for tool in status.tools if tool.id == "verilator")
    assert tool.detail == sentence and tool.model_dump().get("state", state) == state
    assert tool.available is (state == "ready") and status.ready is (state == "ready")
