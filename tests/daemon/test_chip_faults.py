"""Where a build of a chip with pads shows what stopped it before its first step: a mistake in the
code at the check of the code, a fault of the pad plan at the pad ring, and a tool or a file of the
process kit that is missing at neither of them."""

from __future__ import annotations

import ast
import asyncio
from pathlib import Path

import pytest
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.chip import planner
from nanomuckd.chip import service as chip_service
from nanomuckd.chip.planner import ChipPlanError
from nanomuckd.chip.service import ChipService
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.pipeline import build_pipeline
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from nanomuckd.runtime.base import NoAnswer, RuntimeUnavailable
from test_chip_flow import CHIP, ChipRuntime, _run, pdk  # noqa: F401 - pdk is a fixture

pytestmark = pytest.mark.usefixtures("pdk")


class Yosys(ChipRuntime):
    """Yosys ends with these lines and this code; ``version`` is what it says about itself."""

    def __init__(self, *lines: str, code: int = 1, version: str | None = "Yosys 0.test") -> None:
        super().__init__()
        self.lines, self.code, self.version = lines, code, version
        self.asked: list[str] = []

    async def tool_version(self, executable: str) -> str | None:
        self.asked.append(executable)
        return self.version if executable == "yosys" else await super().tool_version(executable)

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if command[0] != "yosys":
            return await super().run(command, cwd, on_output, cancel)
        for line in self.lines:
            await on_output(line)
        return ProcessResult(returncode=self.code)


class NoPads(ChipRuntime):
    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return None


class SilentPads(NoPads):
    """Linux does not say whether the file of the pads is there, or it is there and not read."""

    def __init__(self, there: bool | None) -> None:
        super().__init__()
        self.there = there

    async def path_is_file(self, path: str) -> bool:
        if path.endswith("sky130_ef_io.lef") and self.there is None:
            raise NoAnswer
        return True


class OldPads(ChipRuntime):
    """The kit has the file, but not every pad."""

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        text = await super().read_text(path, limit)
        return text and text.replace(planner.GPIO, "another_pad")


class NoSealRing(ChipRuntime):
    def __init__(self, *before: str) -> None:
        super().__init__()
        self.before = before

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        if command[0] == "python3":
            for line in (*self.before, "magic: command not found"):
                await on_output(line)
            return ProcessResult(returncode=127)
        return await super().run(command, cwd, on_output, cancel)


class NoLinux(ChipRuntime):
    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        raise RuntimeUnavailable("Linux does not answer.")


async def build(tmp_path: Path, runtime: ChipRuntime):
    """The failed build, and the state of each stage on the page that opens after Build chip."""
    project, job, manager = await _run(tmp_path, runtime, keep=True)
    await asyncio.gather(*manager._tasks.values())  # noqa: SLF001 - its record is saved then
    assert job.status == "failed" and not any(c[0] == "librelane" for c in runtime.commands)
    page = build_pipeline(project, ProjectService(), live_job_ids=set())
    return job, page, {stage["id"]: stage for stage in page["stages"]}


def failed(job, stages) -> tuple[list[str], list[str]]:
    return ([stage.id for stage in job.stages if stage.status != "idle"],
            [name for name, stage in stages.items() if stage["state"] == "failed"])


async def test_a_mistake_in_the_code_is_shown_at_the_check_of_the_code(tmp_path: Path) -> None:
    job, _, stages = await build(tmp_path, Yosys(
        "src/counter.sv:12: ERROR: syntax error, unexpected TOK_ID, expecting ';'"))
    assert failed(job, stages) == (["lint"], ["rtl_checks"])
    assert stages["rtl_checks"]["label"] == "Lint & clock-domain checks"
    assert job.error.startswith("src/counter.sv, line 12: ") and "syntax error" in job.error
    assert "Chip plan" not in job.error and job.error in stages["rtl_checks"]["detail"]
    # No way to Chip & pads: the file and its line are the place, and the hint says what to do.
    why = job.errorDetails
    assert (why.file, why.line, why.action) == ("src/counter.sv", 12, None)
    assert "missing at the end of the line before" in why.hint


async def test_a_mistake_in_a_header_names_the_header(tmp_path: Path) -> None:
    class Header(Yosys):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if command[0] == "yosys":
                (cwd / "src" / "sizes.svh").write_text("wire a\nwire b;\n", encoding="utf-8")
                core = cwd / "src" / "counter.sv"
                core.write_text('`include "sizes.svh"\n' + core.read_text(encoding="utf-8"),
                                encoding="utf-8")
            return await super().run(command, cwd, on_output, cancel)

    # Many warnings stand before the error that stopped it.
    job, *_ = await build(tmp_path, Header(*["Warning: a wire"] * 500, "src/sizes.svh:2: ERROR: "
                                           "syntax error, unexpected TOK_WIRE, expecting ';'"))
    assert (job.errorDetails.file, job.errorDetails.line) == ("src/sizes.svh", 2)


async def test_a_mistake_without_a_place_and_a_stop_without_a_word_say_what_is_known(
        tmp_path: Path) -> None:
    for name in ("one", "two"):
        (tmp_path / name).mkdir()
    job, _, stages = await build(tmp_path / "one", Yosys("ERROR: Module `counter' not found!"))
    assert failed(job, stages) == (["lint"], ["rtl_checks"])
    assert "Module `counter' not found!" in job.error and job.errorDetails.action is None
    job, _, stages = await build(tmp_path / "two", Yosys(code=2))  # it is there, and it ended so
    assert failed(job, stages) == (["lint"], ["rtl_checks"])
    assert "could not elaborate counter: exit code 2" in job.error


STOPPED = ("The system stopped Yosys before it was done, often because the memory was full. Close "
           "other programs, then try again. If that does not help, look at Setup and health.")


@pytest.mark.parametrize("runtime", [
    Yosys(code=137), Yosys(code=9), Yosys(code=-9), Yosys(code=143),  # shell, wsl.exe, asyncio
    Yosys("yosys: line 9:  4711 Killed     yosys -q -s core-ports.ys", version=None),
    Yosys("terminate called after throwing an instance of 'std::bad_alloc'", code=134),
], ids=["shell", "wsl", "asyncio", "asked to end", "a word and no version", "no memory"])
async def test_a_yosys_that_the_system_stopped_is_no_mistake_in_the_code(
        tmp_path: Path, runtime: Yosys) -> None:
    job, page, stages = await build(tmp_path, runtime)
    assert failed(job, stages) == ([], [])
    assert job.error == STOPPED  # not "is not installed", and no step twice
    assert (job.errorDetails.category, job.errorDetails.action) == ("runtime", "tools.readiness")
    assert job.errorDetails.file is None
    assert runtime.asked.count("yosys") == 1  # for the record of the build, not after the stop
    assert job.error in next(one for one in page["outcomes"] if one["id"] == "build")["detail"]


@pytest.mark.parametrize("code", [139, 134, -11])
async def test_a_yosys_that_crashed_says_so_and_names_no_mistake(tmp_path: Path, code: int) -> None:
    job, _, stages = await build(tmp_path, Yosys("Stack trace", code=code))
    assert failed(job, stages) == ([], [])
    assert job.error == (
        f"Yosys crashed while it read counter (exit code {code}). It found no mistake in the "
        "Verilog before that. Try again. If it crashes again, look at Setup and health, or take "
        "back the last change of the Verilog.")
    assert (job.errorDetails.category, job.errorDetails.action) == ("runtime", "tools.readiness")


async def test_a_mistake_that_yosys_named_counts_also_when_it_was_stopped_then(
        tmp_path: Path) -> None:
    job, _, stages = await build(tmp_path, Yosys(
        "src/counter.sv:12: ERROR: syntax error, unexpected TOK_ID", "Killed", code=137))
    assert failed(job, stages) == (["lint"], ["rtl_checks"])
    assert (job.errorDetails.file, job.errorDetails.line) == ("src/counter.sv", 12)


@pytest.mark.parametrize("offline", [False, True])
async def test_a_view_says_the_same_and_starts_no_second_tool(tmp_path: Path, monkeypatch,
                                                              offline: bool) -> None:
    monkeypatch.setattr(chip_service, "nix_offline_reads", lambda: offline)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    runtime = Yosys("Killed", code=137, version=None)
    with pytest.raises(planner.ChipSetupError) as refused:
        await ChipService(runtime, projects).core_ports(project)
    assert (str(refused.value), runtime.asked) == (STOPPED, [])


async def test_the_seal_ring_says_its_last_words(tmp_path: Path) -> None:
    """Many notes stand before the error that stopped it."""
    job, *_ = await build(tmp_path, NoSealRing(*[f"note {number}" for number in range(500)]))
    assert "note 499 magic: command not found" in job.error and "note 399" not in job.error


async def test_a_setting_that_no_tool_may_get_says_where_it_stands(tmp_path: Path,
                                                                   monkeypatch) -> None:
    monkeypatch.setitem(CHIP, "coreParameters", {"WIDTH": "8; exec"})
    job, _, stages = await build(tmp_path, ChipRuntime())
    assert failed(job, stages) == (["lint"], ["rtl_checks"])
    assert "chip.coreParameters.WIDTH cannot contain" in job.error
    # No form shows these parameters, so nothing leads to one that does not have them.
    why = job.errorDetails
    assert (why.action, why.category) == (None, "configuration")
    assert why.hint == "It stands in the project file under chip, coreParameters."


async def test_a_file_that_no_tool_may_read_leads_to_the_list_of_files(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    for change in ({"sources": ["../outside.v"]}, {"top": "counter\n!ls"},
                   {"defines": {"A": "1;"}}):
        project.descriptor["design"] = {"top": "counter", "sources": ["src/counter.sv"], **change}
        with pytest.raises(planner.ChipCodeError) as refused:
            await ChipService(ChipRuntime(), projects).core_ports(project)
        assert refused.value.reason.action == "settings.design"


@pytest.mark.parametrize("runtime, said, category", [
    (NoPads(), "sky130_ef_io.lef", "pdk"),
    (OldPads(), planner.GPIO, "pdk"),
    (NoSealRing(), "magic: command not found", "runtime"),
    (Yosys("yosys: command not found", code=127, version=None), "yosys: command not found",
     "missing_dependency"),
    (NoLinux(), "Linux does not answer.", "runtime"),
], ids=["no pads", "old kit", "no Magic", "no Yosys", "no Linux"])
async def test_a_fault_of_the_setup_is_no_failure_of_the_code_or_of_the_plan(
        tmp_path: Path, runtime: ChipRuntime, said: str, category: str) -> None:
    job, page, stages = await build(tmp_path, runtime)
    assert failed(job, stages) == ([], [])
    assert said in job.error and "Setup and health" in job.error
    assert "Chip plan" not in job.error and "Internal error" not in job.error
    assert (job.errorDetails.category, job.errorDetails.action) == (category, "tools.readiness")
    assert job.error in next(one for one in page["outcomes"] if one["id"] == "build")["detail"]


@pytest.mark.parametrize("there", [None, True])
async def test_a_silent_linux_is_no_fault_that_a_person_can_find(tmp_path: Path, there) -> None:
    """One next step, and it is the right one: nothing is broken that Setup and health shows."""
    job, page, stages = await build(tmp_path, SilentPads(there))
    assert failed(job, stages) == ([], [])
    assert job.error == "Linux gave no answer. It may be busy. Try again."
    assert (job.errorDetails.category, job.errorDetails.action) == ("runtime", None)
    assert job.error in next(one for one in page["outcomes"] if one["id"] == "build")["detail"]


async def test_a_time_limit_is_a_fault_of_the_setup(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(chip_service, "nix_offline_reads", lambda: True)
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    project.descriptor["chip"] = CHIP
    with pytest.raises(planner.ChipSetupError, match="did not finish.* Setup and health"):
        await ChipService(Yosys(code=124), projects).core_ports(project)


async def test_the_pads_of_another_process_are_a_fault_of_the_plan(tmp_path: Path) -> None:
    with pytest.raises(planner.PadPlanError, match="Remove chip plan"):
        await ChipService(ChipRuntime(), ProjectService()).pad_lef("gf180mcuD")


async def test_a_kind_that_is_not_known_gets_no_place(tmp_path: Path, monkeypatch) -> None:
    async def generate(self, project):
        raise ChipPlanError("Something else.")

    monkeypatch.setattr(ChipService, "generate", generate)
    job, _, stages = await build(tmp_path, ChipRuntime())
    assert failed(job, stages) == ([], [])
    assert (job.error, job.errorDetails.action) == ("Something else.", None)


async def test_a_tile_says_a_mistake_in_its_code_at_the_code_too(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Tile", "tt-counter")
    file = project.descriptor["design"]["sources"][0]
    runtime = Yosys(f"{file}:3: ERROR: syntax error, unexpected TOK_ID")
    adapter = LibreLaneAdapter(runtime, projects, chip=ChipService(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    job = await manager.create(project)
    await asyncio.gather(*manager._tasks.values())  # noqa: SLF001
    job = manager.get(job.id)
    assert {s.id: s.status for s in job.stages if s.status != "idle"} == {"lint": "failed"}
    assert not job.error.startswith("Tiny Tapeout") and "syntax error" in job.error, job.error
    why = job.errorDetails
    assert (why.file, why.line, why.action) == (file, 3, None)


def test_every_fault_of_a_chip_says_on_purpose_where_it_is() -> None:
    """The words of ChipPlanError alone say nothing about the place, so nothing makes one."""
    assert {kind.__name__ for kind in ChipPlanError.__subclasses__()} == {
        "PadPlanError", "ChipCodeError", "ChipSetupError"}
    folder = Path(planner.__file__).parents[1]
    bare = [f"{path.name}:{node.lineno}" for path in folder.rglob("*.py")
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
            if isinstance(node, ast.Call) and getattr(node.func, "id", None) == "ChipPlanError"]
    assert bare == []
