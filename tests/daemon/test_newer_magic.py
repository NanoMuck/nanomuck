"""GF180MCU is drawn with the Magic that later builds the chip (pdks.NewerMagic).

The runtime's Magic 8.3.623 leaves the mark of 1k poly resistors (layers 62/0 and 55/0) out of the
GDS file and forgets typed mask hints. Magic 8.3.660 comes with the first chip build for
wafer.space. The program uses it when it is there, downloads nothing for a drawing, and says so
when it is not there.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from nanomuckd import pdks
from nanomuckd.adapters import LayoutVerificationAdapter, RcTransientAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.design_suite import MANIFEST, DesignSuite, binding_path
from nanomuckd.models import RuntimeStatus, ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult, Runtime, detect_runtime
from nanomuckd.runtime.suite import SuiteRuntime, suite_scope
from nanomuckd.targets import wafer_space
from nanomuckd.tools import EmbeddedToolManager, InteractiveToolManager
from test_embedded_tools import SESSION, EmbeddedRuntime, git_bash, opened, write_project
from test_layout import GF180, SG13CMOS5L, SG13G2, SKY130, FakeLayoutRuntime, node_project, run

NEWER = pdks.NODES[GF180].newer_magic
RUN3 = wafer_space.RUNS["wafer-space-gf180-run3"]
KIT_FILE = f"{NEWER.kit}/gf180mcuD/libs.tech/magic/gf180mcuD.magicrc"

native = pytest.mark.skipif(os.environ.get("NANOMUCK_SKY130_TESTS") != "1",
                            reason="Set NANOMUCK_SKY130_TESTS=1 (real tools)")


class WindowRuntime(EmbeddedRuntime):
    """With the newer Magic, unless a test says otherwise."""

    newer_magic = True
    own = "8.3.623"

    async def tool_version(self, executable: str) -> str | None:
        return self.own


class CheckRuntime(FakeLayoutRuntime):
    newer_magic = True


def test_it_is_the_magic_and_the_kit_of_the_chip_build() -> None:
    """A new template brings another flake.lock, and with it another path. Look it up with the
    native test below (its message names the path), then change pdks.py and this sum together."""
    lock = wafer_space.assets(RUN3) / "template" / "flake.lock"
    text = lock.read_bytes().replace(b"\r\n", b"\n")
    assert hashlib.sha256(text).hexdigest() == (
        "769e0c70ec50d177661476fe3e68dcf78a5d79865e395ad6486b02db2a539f5d")
    assert NEWER.kit == f"/opt/siliconbench/pdks-ws/{RUN3.build_pdk[:12]}"
    assert NEWER.program.endswith(f"-magic-vlsi-{NEWER.version}/bin/magic")
    assert NEWER.version in NEWER.warning and NEWER.faulty in NEWER.warning
    assert [name for name, node in pdks.NODES.items() if node.newer_magic] == [GF180]


async def test_the_window_opens_with_it(tmp_path: Path) -> None:
    (tmp_path / "cell.mag").write_text("magic\ntech gf180mcuD\n<< end >>\n", encoding="utf-8")
    runtime = WindowRuntime()
    launch, arguments = await opened(tmp_path, runtime, tool="magic", path="cell.mag", pdk=GF180)
    assert arguments[0:2] == ["magic", "cell.mag"]
    assert arguments[10:] == [GF180, NEWER.kit, KIT_FILE, "", NEWER.program]
    assert launch.error is None and launch.pdk == GF180
    assert launch.logs[0] == "[nanomuck] Magic 8.3.660 for GlobalFoundries GF180MCU (variant D)"
    # No package manager and no script that could download something.
    assert "nix develop" not in " ".join(launch.command) and "-run.sh" not in launch.command[1]


async def test_the_window_outside_the_program_opens_with_it(tmp_path: Path) -> None:
    write_project(tmp_path)
    runtime = WindowRuntime()
    runtime.started.set()
    manager = InteractiveToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path), pdk=GF180))
    await manager.cancel(launch.id)
    assert launch.command == ["env", f"PDK_ROOT={NEWER.kit}", f"PDK={GF180}", NEWER.program,
                              "-rcfile", KIT_FILE]
    assert launch.error is None


@pytest.mark.parametrize("missing", ["program", "kit"])
async def test_without_it_the_old_one_opens_and_says_what_it_spoils(
        tmp_path: Path, missing: str) -> None:
    runtime = WindowRuntime(missing={KIT_FILE} if missing == "kit" else None)
    runtime.newer_magic = missing != "program"
    manager = EmbeddedToolManager(runtime, ProjectService())
    launch = await manager.launch(
        ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path), pdk=GF180))
    await asyncio.wait_for(runtime.started.wait(), timeout=1)
    command = runtime.commands[0]
    assert command[16] == "" and command[14].startswith(runtime.default_pdk_root())
    assert manager.get(launch.id).error == NEWER.warning
    # Wrong layers are worse, so that message takes the place of this one, and gives it back.
    report = tmp_path / ".wafersmith" / "embedded" / f"{launch.id}.technology"
    report.write_text("minimum\n", encoding="utf-8")
    assert "loaded the technology minimum" in manager.get(launch.id).error
    await manager.stop(launch.id)


async def test_a_runtime_magic_without_the_faults_gets_no_warning(tmp_path: Path) -> None:
    runtime = WindowRuntime()
    runtime.newer_magic, runtime.own = False, "8.3.700"
    launch, arguments = await opened(tmp_path, runtime, tool="magic", pdk=GF180)
    assert launch.error is None and launch.logs == [] and len(arguments) == 14


@pytest.mark.parametrize("node", [SKY130, SG13G2, SG13CMOS5L])
async def test_other_processes_keep_their_magic(tmp_path: Path, node: str) -> None:
    runtime = WindowRuntime()
    launch, arguments = await opened(tmp_path, runtime, tool="magic", pdk=node)
    assert len(arguments) == 14 and NEWER.program not in " ".join(launch.command)
    assert launch.error is None and launch.logs == []


@pytest.mark.parametrize("tool", ["klayout", "xschem"])
async def test_other_tools_keep_the_kit_of_the_runtime(tmp_path: Path, tool: str) -> None:
    launch, arguments = await opened(tmp_path, WindowRuntime(), tool=tool, pdk=GF180)
    assert arguments[11] == WindowRuntime().default_pdk_root() and len(arguments) == 14


@pytest.mark.parametrize("given", [NEWER.program, None])
def test_the_session_script_starts_the_program_it_was_given(given: str | None) -> None:
    """Runs the lines of the script that choose and start Magic, with a stand-in for them."""
    text = SESSION.read_text(encoding="utf-8")
    chosen = next(line for line in text.splitlines() if line.startswith("tool_program="))
    starts = text.partition("\n  magic)\n")[2].partition("    ;;")[0].replace(" &\n", "\n").replace(
        "} & fi", "}; fi")
    assert '"$tool_program" -rcfile' in starts and " magic -rcfile" not in starts
    script = (f'tool="$1"; input="$2"; kit_file=kit; probe_script=p.tcl\n{chosen}\n'
              'function magic { echo "magic $*"; }\n'
              f'function {NEWER.program} {{ echo "{NEWER.program} $*"; }}\n{starts}')
    arguments = ["magic", "a b.mag", *[""] * 12, *([given] if given else [])]
    done = subprocess.run([git_bash(), "-c", script, "session", *arguments], capture_output=True,
                          text=True, timeout=60, check=False)
    assert done.stdout.strip() == f"{given or 'magic'} -rcfile kit a b.mag p.tcl", done.stderr


def test_the_session_script_runs_magic_beside_the_drawing(tmp_path: Path) -> None:
    """Magic saves every new part where it runs, so these lines of the script go there first."""
    starts = SESSION.read_text(encoding="utf-8").partition("\n  magic)\n")[2].partition(
        "    ;;")[0].replace(" &\n", "\n").replace("} & fi", "}; fi")
    (tmp_path / "layout").mkdir()
    (tmp_path / "s.magicrc").write_text("", encoding="utf-8")
    script = ('tool_program=magic; input="$1"; kit_file=kit; probe_script=/p.tcl\n'
              'start_folder=layout; start_file=s.magicrc\n'
              f'function magic {{ echo "$(basename "$PWD") $(basename "$2") $3 $4"; }}\n{starts}')
    for drawing, name in (("layout/a b.mag", "a b.mag"), ("layout/-b.mag", "./-b.mag")):
        done = subprocess.run([git_bash(), "-c", script, "session", drawing], cwd=tmp_path,
                              capture_output=True, text=True, timeout=60, check=False)
        assert done.stdout.strip() == f"layout s.magicrc {name} /p.tcl", done.stderr


@pytest.mark.parametrize("tool", ["gtkwave", "klayout", "magic", "xschem", "openroad", "yosys"])
@pytest.mark.parametrize("own", ["/opt/mine/v-1.2", None])
def test_the_session_script_starts_every_tool_of_the_project(tool: str, own: str | None) -> None:
    """Runs the part of the script that starts the tools, with a stand-in for each program."""
    text = SESSION.read_text(encoding="utf-8")
    chosen = "\n".join(line for line in text.splitlines()
                       if line.startswith(("tool_program=", "window_class=")))
    starts = 'case "$tool" in\n' + text.partition('case "$tool" in\n')[2].partition("\nesac")[0]
    known = "".join(f'function {name} {{ echo "started {name}"; }}\n'
                    for name in ("gtkwave", "klayout", "magic", "xschem", "openroad", "yosys",
                                 "xdot", "/opt/mine/v-1.2"))
    script = ('tool="$1"; input=file; kit_file=kit; kit_layers=; probe_script=; scl=cells\n'
              f"top=top; focus=; session_id=s\n{chosen}\n{known}{starts}\nesac\nwait\n"
              'echo "$window_class"\n')
    arguments = [tool, *[""] * 13, *([own] if own else [])]
    done = subprocess.run([git_bash(), "-c", script, "session", *arguments], capture_output=True,
                          text=True, timeout=60, check=False)
    assert done.stdout.splitlines() == [
        f"started {own or tool}", *(["started xdot"] if tool == "yosys" else []),
        f"{tool}|{'v.1.2' if own else tool}"], done.stderr


async def test_the_layout_check_and_the_wire_extraction_use_and_record_it(tmp_path: Path) -> None:
    runtime = CheckRuntime()
    projects, project = node_project(tmp_path, GF180)
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded", checked.error
    assert checked.commands[0][:5] == ["env", f"PDK_ROOT={NEWER.kit}", "prlimit",
                                       "--nofile=1024:1024", NEWER.program]
    assert checked.commands[0][-2] == KIT_FILE
    assert checked.toolVersions["layout-verification"] == "8.3.660, 1.5, 0.30"
    assert not any("8.3.623" in line for line in checked.logs)
    _, wires = await run(RcTransientAdapter, runtime, projects, project, layouts)
    assert wires.commands[0][4] == NEWER.program
    assert wires.toolVersions["rc-transient"] == "8.3.660, 42"
    script = next(Path(project.root).rglob("rc_extract.tcl")).read_text(encoding="utf-8")
    # A newer Magic leaves out quick wires without a word, unless it is told not to.
    assert "extresist mindelay 0\n" in script


async def test_the_layout_check_without_it_names_the_faults(tmp_path: Path) -> None:
    runtime = CheckRuntime()
    runtime.newer_magic = False
    projects, project = node_project(tmp_path, GF180)
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded" and f"[nanomuck] {NEWER.warning}" in checked.logs
    assert checked.toolVersions["layout-verification"].startswith("8.3.623, ")
    _, wires = await run(RcTransientAdapter, runtime, projects, project, layouts)
    assert f"[nanomuck] {NEWER.warning}" in wires.logs
    script = next(Path(project.root).rglob("rc_extract.tcl")).read_text(encoding="utf-8")
    assert "mindelay" not in script  # 8.3.623 does not know the word
    runtime.magic_says = ('DRC style is now "drc(full)"', "SB_DRC_COUNT=1")
    _, failed = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert failed.status == "failed" and failed.error.endswith(NEWER.warning)


class ProbedRuntime(CheckRuntime):
    """A project with choices in Design Suite asks each tool for its version by itself."""

    async def spawn(self, command: list[str], cwd: Path) -> asyncio.subprocess.Process:
        return await asyncio.create_subprocess_exec(
            sys.executable, "-c", "print('8.3.623')", stdout=asyncio.subprocess.PIPE)


async def test_what_a_project_asks_for_in_design_suite_counts(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path / "lab", GF180)
    runtime = SuiteRuntime(ProbedRuntime())
    assert (await pdks.magic_for(GF180, runtime)).newer
    manifest = Path(project.root, MANIFEST)
    for tools, newer, warning in (
            ({"magic": {"version": "8.3.623"}}, False, NEWER.warning),
            ({"magic": {"version": "8.3.660"}}, True, None),
            ({"magic": {"version": "auto"}}, True, None),
            ({"magic": {"enabled": False}}, False, NEWER.warning),
            ({"netgen": {"version": "1.5"}}, True, None)):
        manifest.write_text(json.dumps({"tools": tools}), encoding="utf-8")
        with suite_scope(project):
            magic = await pdks.magic_for(GF180, runtime)
        assert (magic.newer, magic.warning) == (newer, warning), tools
    # Asked for by its number: seen in the check itself. Switched off: said before a run exists.
    manifest.write_text(json.dumps({"tools": {"magic": {"version": "8.3.660"}}}), encoding="utf-8")
    with suite_scope(project):
        layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
        assert job.status == "succeeded", job.error
        _, wires = await run(RcTransientAdapter, runtime, projects, project, layouts)
        assert wires.toolVersions["rc-transient"].startswith("8.3.660, "), wires.error
    manifest.write_text(json.dumps({"tools": {"magic": {"enabled": False}}}), encoding="utf-8")
    runs = Path(project.root, ".wafersmith", "runs")
    before = sorted(runs.iterdir())
    with suite_scope(project), pytest.raises(SimulationFailed, match="Magic is switched off"):
        await run(LayoutVerificationAdapter, runtime, projects, project)
    assert sorted(runs.iterdir()) == before
    manifest.unlink()
    path = binding_path(project.root)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"magic": "/opt/mine/magic"}), encoding="utf-8")
    try:
        with suite_scope(project):
            magic = await pdks.magic_for(GF180, runtime)
            assert (magic.program, magic.version) == ("/opt/mine/magic", "8.3.623")
            assert magic.warning == NEWER.warning  # it is as old as the one of the runtime
            layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
            assert job.commands[0][4] == "/opt/mine/magic", job.error
            assert job.toolVersions["layout-verification"].startswith("8.3.623, ")
            _, wires = await run(RcTransientAdapter, runtime, projects, project, layouts)
            assert wires.commands[0][4] == "/opt/mine/magic", wires.error
    finally:
        path.unlink()


class OwnTools(SuiteRuntime):
    """The runtime as the service uses it, for a project with choices in Design suite.
    ``said``: what a tool answers to the version question; the others say 1.0."""

    def __init__(self, **said: str) -> None:
        super().__init__(WindowRuntime())
        self.asked: list[str] = []
        self.started, self.commands = self.delegate.started, self.delegate.commands

        async def spawn(command: list[str], cwd: Path) -> asyncio.subprocess.Process:
            self.asked.append(command[0])
            answer = said.get(command[0].rpartition("/")[2], "1.0")
            return await asyncio.create_subprocess_exec(
                sys.executable, "-c", "import sys; print(sys.argv[1]); sys.exit(not sys.argv[1])",
                answer, stdout=asyncio.subprocess.PIPE)

        self.delegate.spawn = spawn

        async def tool_is_there(_executable: str) -> bool:
            return True

        self.delegate.tool_is_there = tool_is_there


def choose(root: Path, tools: dict | None = None, own: dict | None = None) -> None:
    (root / MANIFEST).write_text(json.dumps({"tools": tools or {}}), encoding="utf-8")
    path = binding_path(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(own or {}), encoding="utf-8")


async def outside(root: Path, runtime: OwnTools, **request: str) -> list[str]:
    """The command of the window outside the program."""
    manager = InteractiveToolManager(runtime, ProjectService())
    launch = await manager.launch(ToolLaunchRequest(projectRoot=str(root), **request))
    await manager.cancel(launch.id)
    return launch.command


@pytest.mark.parametrize(("tool", "name"), [
    ("magic", "cell.mag"), ("xschem", "cell.sch"), ("klayout", "cell.gds"),
    ("openroad", "chip.odb"), ("gtkwave", "run.vcd")])
async def test_a_window_starts_the_projects_own_program(
        tmp_path: Path, tool: str, name: str) -> None:
    (tmp_path / name).write_text("magic\ntech gf180mcuD\n", encoding="utf-8")
    choose(tmp_path, {tool: {"version": "auto"}}, {tool: f"/opt/mine/{tool}"})
    runtime = OwnTools(magic="8.3.700")
    launch, arguments = await opened(
        tmp_path, runtime, tool=tool, path=name, pdk=GF180)
    assert arguments[0:2] == [tool, name] and arguments[14] == f"/opt/mine/{tool}"
    assert launch.error is None
    assert f"/opt/mine/{tool}" in await outside(
        tmp_path, runtime, tool=tool, path=name, pdk=GF180)
    # The kit is the one of the runtime, not the one that comes with the newer Magic.
    assert runtime.asked == [f"/opt/mine/{tool}"] * len(runtime.asked)
    assert arguments[11] == runtime.default_pdk_root()


@pytest.mark.parametrize(("tools", "said", "words"), [
    ({"magic": {"enabled": False}}, {}, "Magic is switched off in this project's tools"),
    ({"magic": {"version": "9.999"}}, {"magic": "8.3.623"},
     "Magic 8.3.623 is installed. This project asks for 9.999"),
    ({"magic": {"version": "8.3.623"}}, {"magic": ""}, "Magic gave no answer")])
async def test_a_window_that_cannot_open_says_why(
        tmp_path: Path, tools: dict, said: dict, words: str) -> None:
    choose(tmp_path, tools)
    for manager in (EmbeddedToolManager, InteractiveToolManager):
        with pytest.raises(ProjectError, match=words):
            await manager(OwnTools(**said), ProjectService()).launch(
                ToolLaunchRequest(tool="magic", projectRoot=str(tmp_path), pdk=GF180))


async def test_the_version_of_the_newer_magic_opens_the_window_too(tmp_path: Path) -> None:
    choose(tmp_path, {"magic": {"version": NEWER.version}})
    runtime = OwnTools(magic="8.3.623")
    launch, arguments = await opened(tmp_path, runtime, tool="magic", pdk=GF180)
    assert arguments[14] == NEWER.program and launch.error is None
    assert NEWER.program in await outside(tmp_path, runtime, tool="magic", pdk=GF180)


async def test_a_damaged_list_of_tools_is_said_in_words(tmp_path: Path) -> None:
    (tmp_path / MANIFEST).write_text('{"tools": ', encoding="utf-8")
    for manager in (EmbeddedToolManager, InteractiveToolManager):
        with pytest.raises(ProjectError, match=f"{MANIFEST}.* Design suite"):
            await manager(OwnTools(), ProjectService()).launch(
                ToolLaunchRequest(tool="klayout", projectRoot=str(tmp_path)))


async def test_the_check_of_the_tools_means_the_magic_that_runs(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path / "lab", GF180)
    for wish, version, matches in (("auto", "8.3.660", True), ("8.3.660", "8.3.660", True),
                                   ("8.3.623", "8.3.623", True), ("9.999", "8.3.623", False)):
        choose(Path(project.root), {"magic": {"version": wish}})
        rows = (await DesignSuite(projects, OwnTools(magic="8.3.623").delegate).inspect(project))
        assert [(row["version"], row["matches"]) for row in rows["checks"]] == [
            (version, matches)], wish


@pytest.mark.parametrize("state", ["unknown", "not_configured"])
async def test_a_linux_that_is_not_there_is_not_asked(state: str) -> None:
    class Away(CheckRuntime):
        def status(self) -> RuntimeStatus:
            return RuntimeStatus(type="wsl", status=state, detail="")

        async def look(self, *_: object) -> tuple[set[str], dict[str, str]]:
            raise AssertionError("nothing may be asked")

        async def tool_version(self, executable: str) -> str | None:
            raise AssertionError("nothing may be asked")

    # Linux can answer a moment later, and the old Magic then runs: never without a word.
    magic = await pdks.magic_for(GF180, Away())
    assert not magic.newer and magic.warning == NEWER.warning


async def test_looking_for_it_asks_the_runtime_once() -> None:
    """Each question starts a program in the Linux distribution, which can take a second."""
    asked: list[list[str]] = []

    class Counting(Runtime):
        def status(self) -> RuntimeStatus:
            return RuntimeStatus(type="wsl", status="available", detail="")

        async def tool_version(self, executable: str) -> str | None:
            raise AssertionError("not needed when the newer Magic is there")

        async def run(self, *_: object) -> ProcessResult:
            raise AssertionError("nothing may be started")

        async def look(self, files: list[str], folders: list[str],
                       texts: list[str]) -> tuple[set[str], dict[str, str]]:
            asked.append(files)
            return set(files), {}

    assert (await pdks.magic_for(GF180, Counting())).program == NEWER.program
    assert asked == [[NEWER.program, KIT_FILE]]


# ------------------------------------------------------------------------------ the real tools


async def _runtime() -> Runtime:
    """The real one, when Windows has said which Linux distributions there are."""
    runtime = detect_runtime()
    for _ in range(60):
        if runtime.status().status != "unknown":
            break
        await asyncio.sleep(0.5)
    return runtime


async def _output(command: list[str], folder: Path) -> str:
    lines: list[str] = []

    async def collect(line: str) -> None:
        lines.append(line)

    done = await (await _runtime()).run(command, folder, collect, asyncio.Event())
    text = "\n".join(lines)
    assert done.returncode == 0, text[-2000:]
    return text


@native
async def test_real_path_is_the_one_of_the_chip_build(tmp_path: Path) -> None:
    # Not ``magic_for``: that would also skip when the path is wrong, which is the point here.
    if not await (await _runtime()).path_is_dir(f"{NEWER.kit}/{GF180}"):
        pytest.skip("No chip was built for wafer.space on this computer")
    template = wafer_space.assets(RUN3) / "template"
    for name in ("flake.nix", "flake.lock"):
        (tmp_path / name).write_bytes((template / name).read_bytes())
    found = await _output(["bash", "-c", (
        "source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh; "
        "nix develop --offline --accept-flake-config --quiet \"path:$PWD\" --override-input "
        f"librelane github:librelane/librelane/{RUN3.librelane} "
        "--command bash -c 'readlink -f \"$(command -v magic)\"'")], tmp_path)
    assert found.splitlines()[-1] == NEWER.program


DEVICES = """
box values 0 0 0 0
magic::gencell gf180mcu::ppolyf_u_1k_6p0 r1 w 1 l 10 guard 0
box values 40um 0 40um 0
magic::gencell gf180mcu::cap_mim_2p0fF c1 w 5 l 5
select top cell
property MASKHINTS_CAP_LENGTH "-10 -9 8 7"
save devices
writeall force {*}[cellname list modified]
gds write devices.gds
extract all
ext2spice lvs
ext2spice
quit -noprompt
"""


@native
async def test_real_resistor_marks_and_mask_hints_are_kept(tmp_path: Path) -> None:
    """What the runtime's own Magic loses."""
    import klayout.db as db

    magic = await pdks.magic_for(GF180, await _runtime())
    if not magic.newer:
        pytest.skip("Magic of the wafer.space template is not on this computer")
    (tmp_path / "devices.tcl").write_text(DEVICES, encoding="utf-8", newline="\n")
    await _output(["env", f"PDK_ROOT={magic.root}", f"PDK={GF180}", magic.program, "-dnull",
                   "-noconsole", "-rcfile", magic.configuration, "devices.tcl"], tmp_path)
    drawing = (tmp_path / "devices.mag").read_text(encoding="utf-8")
    assert "\nstring MASKHINTS_CAP_LENGTH -50 -45 40 35\n" in drawing  # "magscale 1 5": times 5
    circuit = (tmp_path / "devices.spice").read_text(encoding="utf-8")
    assert "ppolyf_u_1k" in circuit and "cap_mim_2f0" in circuit
    layout = db.Layout()
    layout.read(str(tmp_path / "devices.gds"))
    layers = {(info.layer, info.datatype) for info in layout.layer_infos()}
    assert {(62, 0), (55, 0)} <= layers  # without 62/0 the foundry sees another resistor


@native
async def test_real_layout_check_passes_with_it(tmp_path: Path) -> None:
    runtime = await _runtime()
    if not (await pdks.magic_for(GF180, runtime)).newer:
        pytest.skip("Magic of the wafer.space template is not on this computer")
    projects, project = node_project(tmp_path, GF180)
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "succeeded", (job.error, job.logs[-20:])
    assert job.toolVersions["layout-verification"].startswith("8.3.660, ")
