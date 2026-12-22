"""The bounded project-script runner: fake-runtime unit tests and opt-in native tests.

Native tests (NANOMUCK_NATIVE_TESTS=1) run real Python in the managed WSL runtime: they check
the wall-clock kill, output caps, cancellation and that no python3 process outlives its job.
"""

import asyncio
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from uuid import uuid4

import pytest
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime, RuntimeUnavailable, detect_runtime
from nanomuckd.script_runner import (
    MAX_LINE_CHARS,
    MAX_LOG_LINES,
    MAX_MANIFEST_FILES,
    ScriptRequest,
    ScriptRunner,
    validate_args,
    validate_script,
)

NATIVE = pytest.mark.skipif(
    os.environ.get("NANOMUCK_NATIVE_TESTS") != "1",
    reason="Requires the managed WSL runtime (NANOMUCK_NATIVE_TESTS=1)",
)


class FakeRuntime(Runtime):
    """Records every command; a test plays the script through ``behaviour``."""

    def __init__(self) -> None:
        self.commands: list[tuple[list[str], Path]] = []
        self.python: str | None = "Python 3.12.3"
        self.behaviour = None

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="Test runtime")

    async def tool_version(self, executable: str) -> str | None:
        return self.python if executable == "python3" else None

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.commands.append((list(command), cwd))
        return await self.behaviour(cwd, command, on_output, cancel)


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def sha(data: bytes | str) -> str:
    return hashlib.sha256(data.encode() if isinstance(data, str) else data).hexdigest()


def put(path: Path, text: str) -> None:
    """Write LF bytes on every platform: the manifest hashes what is on disk."""
    path.write_bytes(text.encode("utf-8"))


@pytest.fixture
def lab(tmp_path):
    projects = ProjectService()
    info = projects.create(str(tmp_path), "Script Lab", "counter")
    root = Path(info.root)
    (root / "ref").mkdir()
    put(root / "ref/hello.py", "print('hello')\n")
    (root / "ref/dir.py").mkdir()
    put(root / "ref/notes.txt", "not python\n")
    return projects, info, root


def manager_for(projects, runtime, **options):
    return JobManager(ScriptRunner(runtime, projects, **options), EventHub(), projects,
                      job_prefix="script", job_kind="digital_verification")


async def run_job(projects, runtime, info, *, script="ref/hello.py", args=(), timeout=60,
                  wait=30, **options):
    manager = manager_for(projects, runtime, **options)
    request = ScriptRequest(descriptorPath=info.descriptorPath, script=script,
                            args=list(args), timeoutSeconds=timeout)
    created = await manager.create_simulation(
        info, adapter=ScriptRunner(runtime, projects, request, **options))
    job = await asyncio.wait_for(manager.wait(created.id), timeout=wait)
    return manager, job


def manifest_of(info, job):
    path = Path(info.root, ".wafersmith/runs", job.id, "script-manifest.json")
    return json.loads(path.read_text(encoding="utf-8"))


async def test_command_is_isolated_python_under_a_kill_timeout(lab):
    projects, info, root = lab
    runtime = FakeRuntime()
    clock = Clock()

    async def script(cwd, command, on_output, cancel):
        await on_output("hello from the script")
        clock.advance(0.5)
        return ProcessResult(0)

    runtime.behaviour = script
    _, job = await run_job(projects, runtime, info, args=["--seed=3", "out/x.json", "-n"],
                           timeout=45, clock=clock)
    command, cwd = runtime.commands[0]
    assert command == ["timeout", "-s", "KILL", "45", "python3", "-I", "-B", "ref/hello.py",
                       "--seed=3", "out/x.json", "-n"]
    assert os.path.samefile(cwd, root)  # the project root is the working directory
    assert job.status == "succeeded", job.error
    assert job.toolVersions == {"python3": "Python 3.12.3"}
    assert job.commands[0] == command
    assert any("hello from the script" in line for line in job.logs)
    assert "Script ref/hello.py" in job.runName
    assert job.runOptions == {"script": "ref/hello.py", "args": ["--seed=3", "out/x.json", "-n"],
                              "timeoutSeconds": 45}
    assert [item.name for item in job.artifacts] == ["script-manifest.json", "output.log"]
    assert all(Path(root, item.path).is_file() for item in job.artifacts)

    manifest = manifest_of(info, job)
    assert manifest["script"] == {"path": "ref/hello.py",
                                  "sha256": sha("print('hello')\n")}
    assert manifest["args"] == ["--seed=3", "out/x.json", "-n"]
    assert manifest["interpreter"] == {"name": "python3", "version": "Python 3.12.3",
                                       "flags": ["-I", "-B"]}
    assert manifest["exitCode"] == 0 and manifest["seconds"] == 0.5
    assert manifest["timedOut"] is False and manifest["cancelled"] is False
    assert manifest["files"]["excluded"] == [".wafersmith"]
    assert "user's permissions" in manifest["scope"]


async def test_manifest_lists_changed_files_with_hashes_and_ignores_run_records(lab):
    projects, info, root = lab
    runtime = FakeRuntime()
    (root / "data").mkdir()
    (root / "data/changed.txt").write_text("before", encoding="utf-8")
    (root / "data/same.txt").write_text("same", encoding="utf-8")
    (root / "data/gone.txt").write_text("gone", encoding="utf-8")
    (root / "data/untouched.txt").write_text("untouched", encoding="utf-8")

    async def script(cwd, command, on_output, cancel):
        (cwd / "generated").mkdir()
        (cwd / "generated/new.svh").write_bytes(b"`define X 1\n")
        (cwd / "data/changed.txt").write_text("after, and longer", encoding="utf-8")
        same = cwd / "data/same.txt"
        same.write_text("same", encoding="utf-8")
        os.utime(same, ns=(1_000_000_000, 1_000_000_000))  # touched, bytes unchanged
        (cwd / "data/gone.txt").unlink()
        (cwd / ".wafersmith/scratch").mkdir(parents=True, exist_ok=True)
        (cwd / ".wafersmith/scratch/ignored.txt").write_text("run record", encoding="utf-8")
        return ProcessResult(0)

    runtime.behaviour = script
    _, job = await run_job(projects, runtime, info)
    assert job.status == "succeeded", job.error
    files = manifest_of(info, job)["files"]
    changed = {item["path"]: item for item in files["changed"]}
    assert set(changed) == {"generated/new.svh", "data/changed.txt", "data/gone.txt"}
    assert changed["generated/new.svh"] == {
        "path": "generated/new.svh", "change": "created", "bytes": 12,
        "sha256": sha(b"`define X 1\n"), "beforeSha256": None}
    assert changed["data/changed.txt"]["change"] == "modified"
    assert changed["data/changed.txt"]["beforeSha256"] == sha("before")
    assert changed["data/changed.txt"]["sha256"] == sha("after, and longer")
    assert changed["data/gone.txt"]["change"] == "deleted"
    assert changed["data/gone.txt"]["sha256"] is None
    assert changed["data/gone.txt"]["beforeSha256"] == sha("gone")
    assert files["unchangedRewrites"] == 1  # same bytes written again: counted, not listed
    assert files["total"] == 3 and files["truncated"] is False


async def test_manifest_is_capped(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()

    async def script(cwd, command, on_output, cancel):
        (cwd / "many").mkdir()
        for index in range(MAX_MANIFEST_FILES + 30):
            (cwd / f"many/f{index:03}.txt").write_text(str(index), encoding="utf-8")
        return ProcessResult(0)

    runtime.behaviour = script
    _, job = await run_job(projects, runtime, info)
    files = manifest_of(info, job)["files"]
    assert len(files["changed"]) == MAX_MANIFEST_FILES == 200
    assert files["total"] == 230 and files["truncated"] is True
    assert files["changed"][0]["path"] == "many/f000.txt"


async def test_nonzero_exit_fails_with_the_output_tail_and_keeps_the_manifest(lab):
    projects, info, root = lab
    runtime = FakeRuntime()

    async def script(cwd, command, on_output, cancel):
        for index in range(40):
            await on_output(f"progress {index}")
        await on_output("Traceback (most recent call last):")
        await on_output("ValueError: the model is not trained")
        return ProcessResult(3)

    runtime.behaviour = script
    _, job = await run_job(projects, runtime, info)
    assert job.status == "failed"
    assert "exited with status 3" in job.error
    assert "ValueError: the model is not trained" in job.error
    assert "progress 5" not in job.error  # only the tail
    assert [item.name for item in job.artifacts] == ["script-manifest.json", "output.log"]
    manifest = manifest_of(info, job)
    assert manifest["exitCode"] == 3 and manifest["timedOut"] is False
    assert (root / ".wafersmith/runs" / job.id / "job.json").is_file()


async def test_timeout_kill_is_reported_and_told_apart_from_a_plain_exit(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()
    clock = Clock()

    async def killed(cwd, command, on_output, cancel):
        clock.advance(5)  # the wall clock passes the limit...
        return ProcessResult(9)  # ...and wsl.exe reports `timeout -s KILL`'s death as 9

    runtime.behaviour = killed
    _, job = await run_job(projects, runtime, info, timeout=5, clock=clock)
    assert job.status == "failed" and "timed out after 5 s and was killed" in job.error
    assert manifest_of(info, job)["timedOut"] is True

    async def exited(cwd, command, on_output, cancel):
        clock.advance(1)  # status 9 long before the limit: the script chose it (or was OOM-killed)
        return ProcessResult(9)

    runtime.behaviour = exited
    _, job = await run_job(projects, runtime, info, timeout=5, clock=clock)
    assert "timed out" not in job.error and "exited with status 9" in job.error
    assert manifest_of(info, job)["timedOut"] is False

    for status in (124, 137, -9):  # what other shells and asyncio report for the same kill
        async def other(cwd, command, on_output, cancel, status=status):
            clock.advance(6)
            return ProcessResult(status)

        runtime.behaviour = other
        _, job = await run_job(projects, runtime, info, timeout=5, clock=clock)
        assert "timed out after 5 s" in job.error


async def test_output_is_capped_in_the_log_and_the_record(lab):
    projects, info, root = lab
    runtime = FakeRuntime()

    async def noisy(cwd, command, on_output, cancel):
        for index in range(5000):
            await on_output(f"line {index} " + "x" * 90)
        await on_output("y" * 10000)
        return ProcessResult(0)

    runtime.behaviour = noisy
    _, job = await run_job(projects, runtime, info)
    assert job.status == "succeeded"
    shown = [line for line in job.logs if line.startswith("line ")]
    assert len(shown) == MAX_LOG_LINES
    assert len(job.logs) < MAX_LOG_LINES + 10
    assert any("output limit reached" in line for line in job.logs)
    assert all(len(line) <= MAX_LINE_CHARS + 12 for line in job.logs)
    output = manifest_of(info, job)["output"]
    assert output == {"lines": 5001, "characters": output["characters"],
                      "shownLines": MAX_LOG_LINES, "truncated": True}
    text = (root / ".wafersmith/runs" / job.id / "output.log").read_text(encoding="utf-8")
    assert text.endswith("only the beginning is shown\n")
    assert len(text) < 300_000

    async def long_line(cwd, command, on_output, cancel):
        await on_output("z" * 10000)
        return ProcessResult(0)

    runtime.behaviour = long_line
    _, job = await run_job(projects, runtime, info)
    cut = next(line for line in job.logs if line.startswith("zzz"))
    assert len(cut) == MAX_LINE_CHARS + len(" [line cut]")


async def test_runaway_output_stops_the_run_and_fails_the_job(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()
    sent = 0

    async def endless(cwd, command, on_output, cancel):
        nonlocal sent
        while not cancel.is_set():  # the runtime's loop ends when it is told to stop
            await on_output("x" * 100)
            sent += 1
            assert sent < 100_000, "the run was not stopped"
            await asyncio.sleep(0)
        return ProcessResult(1, cancelled=True)

    runtime.behaviour = endless
    _, job = await run_job(projects, runtime, info, max_output_chars=5000)
    assert job.status == "failed", job.error
    assert "output exceeded 5000 bytes and the run was stopped" in job.error
    manifest = manifest_of(info, job)
    assert manifest["outputLimitExceeded"] is True and manifest["cancelled"] is False
    assert sent < 200


async def test_cancel_stops_the_script_and_keeps_a_manifest(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()
    started = asyncio.Event()

    async def waits(cwd, command, on_output, cancel):
        started.set()
        await cancel.wait()
        return ProcessResult(1, cancelled=True)

    runtime.behaviour = waits
    manager = manager_for(projects, runtime)
    request = ScriptRequest(descriptorPath=info.descriptorPath, script="ref/hello.py")
    created = await manager.create_simulation(
        info, adapter=ScriptRunner(runtime, projects, request))
    await asyncio.wait_for(started.wait(), timeout=10)
    await manager.cancel(created.id)
    job = await asyncio.wait_for(manager.wait(created.id), timeout=10)
    assert job.status == "cancelled" and job.error == "Cancelled by user"
    assert manifest_of(info, job)["cancelled"] is True
    assert [item.name for item in job.artifacts] == ["script-manifest.json", "output.log"]


async def test_runtime_trouble_fails_the_job_instead_of_leaving_it_running(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()

    async def unavailable(cwd, command, on_output, cancel):
        raise RuntimeUnavailable("The managed runtime stopped")

    runtime.behaviour = unavailable
    _, job = await run_job(projects, runtime, info)
    assert job.status == "failed" and job.error == "The managed runtime stopped"


async def test_python_availability_is_probed_and_reported(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()
    runtime.python = None
    status = await ScriptRunner(runtime, projects).probe()
    assert status.name == "python3" and status.available is False
    assert "python3 is not available" in status.detail
    manager = manager_for(projects, runtime)
    request = ScriptRequest(descriptorPath=info.descriptorPath, script="ref/hello.py")
    with pytest.raises(SimulationFailed, match="python3 is not available"):
        await manager.create_simulation(info, adapter=ScriptRunner(runtime, projects, request))
    runtime.python = "Python 3.12.3"
    assert (await ScriptRunner(runtime, projects).probe()).version == "Python 3.12.3"


@pytest.mark.parametrize("script", [
    "../outside.py", "ref/../../outside.py", "/etc/passwd.py", "C:/Windows/x.py", "C:x.py",
    "ref\\hello.py", "ref/notes.txt", "ref/missing.py", "ref", "ref/dir.py", "",
    ".wafersmith/runs/x.py", "./ref/hello.py", "ref//hello.py", "ref/hello world.py",
    "ref/hello.py ", "ref/hello.py\n", "ref/he;llo.py", "-c.py", "ref/hel$(x).py",
    "ref/hello.PY", "~/hello.py", "ref/hello.py:stream",
])
def test_script_path_must_be_a_python_file_inside_the_project(lab, script):
    projects, info, _ = lab
    with pytest.raises(ProjectError):
        validate_script(projects, info, script)


def test_valid_script_path_resolves_inside_the_project(lab):
    projects, info, root = lab
    path, relative = validate_script(projects, info, "ref/hello.py")
    assert relative == "ref/hello.py" and path == (root / "ref/hello.py").resolve()


def link_directory(link: Path, target: Path) -> bool:
    """A directory link (symbolic link, or a junction on Windows accounts without the right)."""
    try:
        os.symlink(target, link, target_is_directory=True)
        return True
    except (OSError, NotImplementedError):
        if os.name != "nt":
            return False
    done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                          capture_output=True, check=False)
    return done.returncode == 0


def test_a_link_leading_outside_the_project_is_refused(lab, tmp_path_factory):
    projects, info, root = lab
    outside = tmp_path_factory.mktemp("outside")
    put(outside / "evil.py", "print('outside')\n")
    if not link_directory(root / "ref/jump", outside):
        pytest.skip("this account cannot create directory links")
    with pytest.raises(ProjectError, match="escapes the project"):
        validate_script(projects, info, "ref/jump/evil.py")
    try:
        os.symlink(outside / "evil.py", root / "ref/link.py")
    except (OSError, NotImplementedError):
        return  # a file link needs the symbolic link right; the directory link proved the rule
    with pytest.raises(ProjectError, match="escapes the project"):
        validate_script(projects, info, "ref/link.py")


def test_a_link_to_another_project_folder_runs_the_file_it_leads_to(lab):
    projects, info, root = lab
    (root / "lib").mkdir()
    put(root / "lib/real.py", "print('real')\n")
    if not link_directory(root / "ref/inner", root / "lib"):
        pytest.skip("this account cannot create directory links")
    _, relative = validate_script(projects, info, "ref/inner/real.py")
    assert relative == "lib/real.py"  # the file that runs, and the one the manifest names


def test_script_size_is_bounded(lab):
    projects, info, root = lab
    (root / "ref/big.py").write_text("#" * (1024 * 1024 + 1), encoding="utf-8")
    with pytest.raises(ProjectError, match="larger than 1 MiB"):
        validate_script(projects, info, "ref/big.py")


@pytest.mark.parametrize("arguments", [
    ["--seed=3", "out/x.json", "-n", "a:b", "1,2,3", "50%", "me@host", "x+y", "a_b.c"],
    [],
    ["x"] * 16,
])
def test_valid_arguments_are_kept_as_given(arguments):
    assert validate_args(arguments) == arguments


@pytest.mark.parametrize("arguments", [
    ["x"] * 17, [""], ["two words"], ["a;b"], ["$(whoami)"], ["`id`"], ['"quoted"'], ["a'b"],
    ["a|b"], ["a&b"], ["a>b"], ["a<b"], ["a*"], ["a?"], ["a\\b"], ["a\nb"], ["a\x00b"], ["{x}"],
    ["#c"], ["~"], ["x" * 257], [123], [None], ["é"],
])
def test_arguments_outside_the_allowed_characters_are_refused(arguments):
    with pytest.raises(ProjectError):
        validate_args(arguments)


def test_request_limits():
    request = ScriptRequest(descriptorPath="x.sbproj", script="a.py")
    assert request.timeoutSeconds == 60 and request.args == []
    longest = ScriptRequest(descriptorPath="x", script="a.py", timeoutSeconds=300)
    assert longest.timeoutSeconds == 300
    for bad in (0, 301, -1):
        with pytest.raises(ValueError):
            ScriptRequest(descriptorPath="x", script="a.py", timeoutSeconds=bad)
    with pytest.raises(ValueError):
        ScriptRequest(descriptorPath="x", script="a.py", shell=True)


async def test_a_script_that_fails_validation_never_reaches_the_runtime(lab):
    projects, info, _ = lab
    runtime = FakeRuntime()
    runtime.behaviour = None  # would raise if called
    _, job = await run_job(projects, runtime, info, script="ref/notes.txt")
    assert job.status == "failed" and ".py" in job.error
    assert runtime.commands == []


# ---------------------------------------------------------------------------- native


async def survivors(runtime, cwd, token):
    """Processes in the runtime whose command line mentions ``token``."""
    lines: list[str] = []

    async def collect(line: str) -> None:
        lines.append(line)

    await runtime.run(["ps", "-eo", "pid,args"], cwd, collect, asyncio.Event())
    return [line for line in lines if token in line]


async def gone(runtime, cwd, token, seconds=12):
    """Wait for the processes to disappear; the survivors still there when time is up."""
    deadline = time.monotonic() + seconds
    while True:
        left = await survivors(runtime, cwd, token)
        if not left or time.monotonic() > deadline:
            return left
        await asyncio.sleep(0.5)


@pytest.fixture
def native(tmp_path):
    projects = ProjectService()
    info = projects.create(str(tmp_path), "Native Script", "counter")
    (Path(info.root) / "ref").mkdir()
    return projects, info, Path(info.root), detect_runtime()


@NATIVE
async def test_native_script_runs_isolated_and_its_file_is_in_the_manifest(native):
    projects, info, root, runtime = native
    put(root / "ref/make.py", r"""import os, sys
os.makedirs('generated', exist_ok=True)
with open('generated/out.txt', 'w', newline='\n') as handle:
    handle.write('args=' + ','.join(sys.argv[1:]) + '\n')
print('flags', sys.flags.isolated, sys.flags.dont_write_bytecode, os.path.basename(os.getcwd()))
""")
    probe = await ScriptRunner(runtime, projects).probe()
    assert probe.available and probe.version.startswith("Python 3"), probe
    _, job = await run_job(projects, runtime, info, script="ref/make.py", args=["a", "b"], wait=90)
    assert job.status == "succeeded", (job.error, job.logs[-10:])
    assert any(line == "flags 1 1 Native Script" for line in job.logs), job.logs[-10:]
    assert job.toolVersions["python3"].startswith("Python 3.12")
    manifest = manifest_of(info, job)
    assert manifest["exitCode"] == 0 and manifest["timedOut"] is False
    changed = {item["path"]: item for item in manifest["files"]["changed"]}
    assert set(changed) == {"generated/out.txt"}
    assert changed["generated/out.txt"]["sha256"] == sha(b"args=a,b\n")
    assert (root / "generated/out.txt").read_bytes() == b"args=a,b\n"
    assert not list(root.rglob("__pycache__"))  # -B keeps the project clean


@NATIVE
async def test_native_endless_script_is_killed_within_its_limit_and_leaves_no_process(native):
    projects, info, root, runtime = native
    token = f"loop_{uuid4().hex[:10]}"
    child = f"import time; time.sleep(600)  # child_{token}"
    put(root / f"ref/{token}.py",
        "import subprocess, sys, time\n"
        f"subprocess.Popen([sys.executable, '-c', {child!r}])\n"
        "while True:\n    time.sleep(0.05)\n")
    started = time.monotonic()
    _, job = await run_job(projects, runtime, info, script=f"ref/{token}.py", timeout=3, wait=90)
    elapsed = time.monotonic() - started
    assert job.status == "failed" and "timed out after 3 s and was killed" in job.error, job.error
    assert elapsed < 30, elapsed
    assert manifest_of(info, job)["timedOut"] is True
    left = await gone(runtime, root, token)
    assert left == [], left  # neither the script nor the child it started survives


@NATIVE
async def test_native_huge_output_is_capped(native):
    projects, info, root, runtime = native
    put(root / "ref/noisy.py", "for index in range(6000):\n    print('line', index, 'x' * 190)\n")
    _, job = await run_job(projects, runtime, info, script="ref/noisy.py", wait=90)
    assert job.status == "succeeded", job.error
    assert len(job.logs) < MAX_LOG_LINES + 10
    output = manifest_of(info, job)["output"]
    assert output["lines"] == 6000 and output["truncated"] is True
    assert 0 < output["shownLines"] <= MAX_LOG_LINES  # the character cap bites first here
    assert output["characters"] > 1_000_000
    log = root / ".wafersmith/runs" / job.id / "output.log"
    assert log.stat().st_size < 300_000


@NATIVE
async def test_native_runaway_output_stops_the_run_and_no_process_survives(native):
    projects, info, root, runtime = native
    token = f"flood_{uuid4().hex[:10]}"
    put(root / f"ref/{token}.py", "while True:\n    print('x' * 1000)\n")
    started = time.monotonic()
    _, job = await run_job(projects, runtime, info, script=f"ref/{token}.py", timeout=60,
                           max_output_chars=2_000_000, wait=120)
    assert job.status == "failed" and "output exceeded" in job.error, job.error
    assert time.monotonic() - started < 50
    left = await gone(runtime, root, token)
    assert left == [], left


@NATIVE
async def test_native_exit_code_3_fails_the_job_with_the_stderr_tail(native):
    projects, info, root, runtime = native
    put(root / "ref/fail.py",
        "import sys\nprint('about to fail')\nprint('boom: model missing', file=sys.stderr)\n"
        "sys.exit(3)\n")
    _, job = await run_job(projects, runtime, info, script="ref/fail.py", wait=90)
    assert job.status == "failed", job.error
    assert "exited with status 3" in job.error and "boom: model missing" in job.error
    manifest = manifest_of(info, job)
    assert manifest["exitCode"] == 3 and manifest["timedOut"] is False


@NATIVE
async def test_native_cancel_stops_the_script_and_no_process_survives(native):
    projects, info, root, runtime = native
    token = f"cancel_{uuid4().hex[:10]}"
    put(root / f"ref/{token}.py",
        "import time\nprint('started', flush=True)\nwhile True:\n    time.sleep(0.05)\n")
    manager = manager_for(projects, runtime)
    request = ScriptRequest(descriptorPath=info.descriptorPath, script=f"ref/{token}.py")
    created = await manager.create_simulation(
        info, adapter=ScriptRunner(runtime, projects, request))
    for _ in range(100):
        await asyncio.sleep(0.2)
        current = manager.get(created.id)
        if any(line == "started" for line in current.logs):
            break
    else:
        pytest.fail(f"the script never started: {current.logs[-5:]}")
    await manager.cancel(created.id)
    job = await asyncio.wait_for(manager.wait(created.id), timeout=30)
    assert job.status == "cancelled"
    assert manifest_of(info, job)["cancelled"] is True
    left = await gone(runtime, root, token)
    assert left == [], left
