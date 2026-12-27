from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import shutil
import tempfile
from collections.abc import Awaitable, Callable, Collection
from pathlib import Path

from nanomuckd import reached
from nanomuckd.adapters.run_output import run_watched, size
from nanomuckd.blocks import check_sources, frame_notes, missing_files, no_test
from nanomuckd.design_suite import short_version
from nanomuckd.failures import (
    LOOP_STEP,
    Reason,
    diagnostics,
    first_error,
    ignored,
    sentence,
    with_syntax_hint,
)
from nanomuckd.hdl import beside_folders, compiler_options, data_files, stage_data_files
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.module_parameters import flags, tested
from nanomuckd.project_tests import options
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime
from nanomuckd.runtime.base import ToolAnswer
from nanomuckd.sim_events import LOG_LINES_KEPT
from nanomuckd.start_checks import TEST, before_start
from nanomuckd.toolchain import TOOL_SENTENCES


class SimulationFailed(RuntimeError):
    """A run that ended without its result. ``reason`` says where and what to do, when it is known;
    without a ``message`` it is the message."""

    def __init__(self, message: str = "", reason: Reason | None = None) -> None:
        super().__init__(message or sentence(reason))
        self.reason = reason


def failed(ended: str, reason: Reason | None) -> SimulationFailed:
    """The reason first; ``ended``, how the tool ended, stands in brackets behind it."""
    return SimulationFailed(sentence(reason, ended), reason)


class CompilerOutput:
    """Forward what a compiler says to the job log, and keep its lines."""

    def __init__(self, on_log: Callable[[str], Awaitable[None]]) -> None:
        self._on_log = on_log
        self.lines: list[str] = []

    async def __call__(self, line: str) -> None:
        self.lines.extend(line.splitlines())
        await self._on_log(line)

    async def repeat_warnings(self, names: Collection[str], run_lines: int) -> None:
        """A job keeps the last lines of its log only: when the test printed so much that the
        warnings of the compiler fell out, they are said again."""
        if len(self.lines) + run_lines + LINES_OF_NANOMUCK < LOG_LINES_KEPT:
            return
        warnings = [line for line in self.lines if diagnostics([line], names)
                    or LOOP_STEP.match(line)][:REPEATED_WARNINGS]
        if warnings:
            await self._on_log("[nanomuck] The test printed a long log. The compiler said before:")
        for line in warnings:
            await self._on_log(line)


LINES_OF_NANOMUCK = 50  # notes of the job itself in the same log
REPEATED_WARNINGS = 200
FAILURE_LINES = 40  # of a failing test: its first error and what follows, with the path of the file
SB_RESULT_PREFIX = "SB_RESULT "
# How the simulators end by themselves: the line before says what the test found.
CLOSING = re.compile(r"\s*(?:- \S+:\d+: Verilog \$finish|- S i m u l a t i o n|- Verilator:"
                     r"|\[nanomuck\]|(?:\S+:\d+: )?\$finish called)")


def _reject_constant(name: str):
    raise ValueError(f"{name} is not valid JSON")


class SbResultCapture:
    """Forward simulation output to the job log and keep the bench's result line and its first
    failure.

    A testbench prints its measured numbers once as ``SB_RESULT {json object}``; the LAST such
    line wins. The capture never fails a job: a malformed line stays in the log and is
    recorded as ``{"error": ...}`` in sb-result.json next to the other run outputs."""

    def __init__(self, on_log: Callable[[str], Awaitable[None]]) -> None:
        self._on_log = on_log
        self.line: str | None = None
        self.last = ""  # what the test said at the end, without the closing lines of the simulator
        self.count = 0
        self.failure: list[str] = []

    async def __call__(self, line: str) -> None:
        self.count += 1
        if line.startswith(SB_RESULT_PREFIX):
            self.line = line
        elif len(self.failure) < FAILURE_LINES and (
                self.failure or first_error([line], (), running=True)):
            self.failure.append(line)
        if line.strip() and not CLOSING.match(line) and not line.startswith(SB_RESULT_PREFIX):
            self.last = line.strip()
        await self._on_log(line)

    def parsed(self) -> dict | None:
        if self.line is None:
            return None
        try:
            value = json.loads(self.line[len(SB_RESULT_PREFIX):], parse_constant=_reject_constant)
        except (ValueError, RecursionError) as error:
            return {"error": f"SB_RESULT line is not valid JSON: {error}", "line": self.line[:300]}
        if not isinstance(value, dict):
            return {"error": "SB_RESULT must be a JSON object", "line": self.line[:300]}
        return value

    def report(self, projects: ProjectService, directory: Path, notes: list[str],
               left_out: list[dict] | None = None) -> None:
        """For ``run_verdict``: the last line of a test that passed, what it did not see, and the
        rules of the test that the simulator ignored."""
        said = {"schemaVersion": 1, "lastLine": self.last[:200], "frames": notes}
        projects._atomic_write(directory / "simulation-report.json", json.dumps(  # noqa: SLF001
            said | ({"ignored": left_out} if left_out else {}), indent=2) + "\n")

    def record(self, projects: ProjectService, directory: Path, root: Path) -> JobArtifact | None:
        value = self.parsed()
        if value is None:
            return None
        path = directory / "sb-result.json"
        projects._atomic_write(path, json.dumps(value, indent=2) + "\n")  # noqa: SLF001
        return JobArtifact(name=path.name, path=path.relative_to(root).as_posix(),
                           mediaType="application/json")


class MissingData:
    """Forward simulation output, and keep the names of the data files that were not found.

    A simulator only warns about them: the memory stays empty, and a test that compares nothing
    with nothing passes."""

    LINE = re.compile(
        r"%Warning: (?P<path>.+):0: \$readmem file not found"
        # Icarus, with the place of the call before it or not.
        r"|(?:\w+: )?(?:[^:]+:\d+: )?\$readmem[hb]?: Unable to open (?P<name>.+?)"
        r"(?: for reading)?\.?\s*$")

    def __init__(self, on_log: Callable[[str], Awaitable[None]]) -> None:
        self._on_log = on_log
        self.names: dict[str, None] = {}

    async def __call__(self, line: str) -> None:
        for row in line.splitlines() if "$readmem" in line else ():
            if (match := self.LINE.match(row)) and len(self.names) < 100:
                self.names[match["path"] or match["name"]] = None
        await self._on_log(line)

    def reason(self, project: ProjectInfo, sources: Collection[str]) -> Reason | None:
        """Which file, which line asks for it, and where a file of this name lies."""
        if not self.names:
            return None
        first, *others = self.names
        said = (f"The data file {first} was" if not others else
                f"The data files {', '.join([first, *others][:5])} were")
        root, bare = Path(project.root), first.replace("\\", "/").rpartition("/")[2]
        asker, line = next(((source, number) for source in sources for number, text in enumerate(
            (root / source).read_text(encoding="utf-8", errors="replace").splitlines(), 1)
            if f"{bare}\"" in text), (None, None))
        listed = [name for name in data_files(project)
                  if name.rpartition("/")[2] == bare and (root / name).is_file()]
        beside = next((place for place in ((Path(asker).parent / bare).as_posix() if asker
                                           else bare, bare) if (root / place).is_file()), None)
        add = "add it in Project settings, RTL inputs, dependencies."
        if len(listed) > 1:
            hint = (f"Several files have this name: {', '.join(listed[:5])}. Write the path of the "
                    "right one in the test.")
        elif listed:
            hint = f"It is at {listed[0]}. Write this path in the test."
        elif beside:
            hint = f"It is at {beside}. {add[0].upper()}{add[1:]}"
        elif asker:   # the list of files does not show a name that is written wrong
            hint = ("Is the name in this line right? If it is, put the file into the project and "
                    f"{add}")
        else:
            hint = f"Put it into the project and {add}"
        return Reason(f"{said} not found, so the memory stayed empty and the test proves nothing.",
                      asker, line, hint=hint, action="settings.design" if not asker or (
                          beside and not listed) else None)


def _waveform_files(directory: Path) -> dict[Path, tuple[int, int]]:
    """The waveforms in a run folder as (modification time, size); never a viewer copy."""
    found: dict[Path, tuple[int, int]] = {}
    for path in directory.rglob("*.vcd"):
        if path.name.endswith(".view.vcd"):  # viewer copies
            continue
        try:
            if path.is_file():
                info = path.stat()
                found[path] = (info.st_mtime_ns, info.st_size)
        except OSError:
            continue  # vanished or unreadable: not an output
    return found


class RunWaveforms:
    """The waveform files one simulation run wrote.

    Take it just before the simulation starts and ask for ``artifacts()`` after it ends, with
    success or failure alike. A file that was already there and did not change is the work of an
    earlier step, never of this run, and is not listed."""

    def __init__(self, directory: Path, root: Path) -> None:
        self.directory, self.root = directory, root
        self.before = _waveform_files(directory)

    def artifacts(self) -> list[JobArtifact]:
        return [JobArtifact(name=path.name, path=path.relative_to(self.root).as_posix(),
                            mediaType="application/vnd.vcd", bytes=state[1])
                for path, state in sorted(_waveform_files(self.directory).items())
                if self.before.get(path) != state]


async def run_test(runtime: Runtime, command: list[str], directory: Path, root: Path, job: Job,
                   on_output: Callable[[str], Awaitable[None]], cancel: asyncio.Event,
                   on_log: Callable[[str], Awaitable[None]],
                   ) -> tuple[ProcessResult, list[JobArtifact]]:
    """Run the compiled test; also gives the waveforms that it wrote. A stopped run has them, too:
    they can be many gigabytes, and nobody would look for them in the run folder."""
    waveforms = RunWaveforms(directory, root)
    result, full = await run_watched(runtime, command, directory, on_output, cancel, job, on_log)
    artifacts = waveforms.artifacts()
    if result.cancelled:
        job.artifacts = artifacts
        if full:
            raise failed("", full)
        for wave in artifacts:
            await on_log(f"[nanomuck] Stopped. The waveform {wave.name} is kept: "
                         f"{size(wave.bytes)}, in {directory.relative_to(root).as_posix()}.")
    return result, artifacts


TIMESCALE = re.compile(r"^\s*`timescale\s+(\d+\s*[munpf]?s)\s*/\s*(\d+\s*[munpf]?s)", re.M)


def declared_timescales(paths: list[Path]) -> list[str | None]:
    """The first `timescale of each file, None for one that has none."""
    found = (TIMESCALE.search(path.read_text(encoding="utf-8", errors="replace"))
             for path in paths)
    return [f"{one.group(1)}/{one.group(2)}".replace(" ", "") if one else None for one in found]


def default_timescale(paths: list[Path]) -> str | None:
    """The timescale to give files that declare none, when others do.

    Icarus and commercial simulators carry a `timescale into later files; Verilator stops
    with TIMESCALEMOD instead (a testbench with `timescale and RTL without one, as in the
    Tiny Tapeout template). Use the first declared one, as those simulators would."""
    declared = declared_timescales(paths)
    found = [value for value in declared if value]
    return found[0] if found and len(found) < len(declared) else None


def not_ready(name: str, answer: ToolAnswer) -> str:
    """Why a tool that this PC may well have cannot be used by this project now."""
    if answer.state == "other_version":
        return (f"{name} {short_version(answer.version)} is installed. "
                f"This project asks for {answer.asked}.")
    return TOOL_SENTENCES[answer.state].format(name=name)


def no_simulator(name: str, answer: ToolAnswer) -> str:
    """``not_ready`` for a simulation, with the next step after no answer."""
    return not_ready(name, answer) + (" Try again." if answer.state == "no_answer" else "")


NOT_MEASURED = ("Verilator could not measure the lines of this design. Switch off Measure which "
                "lines the test reaches, and simulate again.")


class VerilatorAdapter:
    """Transparent adapter for Verilator's SystemVerilog binary flow."""

    measures = True   # it can count which lines a test reaches

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects

    async def probe(self) -> ToolStatus:
        answer = await self.runtime.tool_answer("verilator")
        return ToolStatus(
            name="verilator",
            available=answer.state == "ready",
            version=answer.version,
            state=answer.state,
            asked=answer.asked,
            detail="Verilator is ready." if answer.state == "ready"
            else f"{self.runtime.status().detail} Verilator simulation cannot start."
            if answer.state == "missing" else no_simulator("Verilator", answer),
        )

    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[JobArtifact]:
        descriptor = project.descriptor
        root = Path(project.root)
        simulation = descriptor["simulation"]
        top = simulation["top"]
        sources = check_sources(project.root, descriptor, "verilator", testbenches=True)
        source_paths = [
            self.projects._inside_root(project.root, relative)  # noqa: SLF001
            for relative in sources.files
        ]
        missing = [name for name, path in zip(sources.files, source_paths, strict=True)
                   if not path.is_file()]
        if missing:
            raise failed(f"Simulation input does not exist: {', '.join(missing)}",
                         missing_files(descriptor, missing))
        wrong = no_test(project.root, descriptor, "verilator") or await asyncio.to_thread(
            before_start, project, self.projects, sources.files, "verilator", TEST, top)
        if wrong:
            raise failed("Nothing was started", wrong)
        given = await asyncio.to_thread(tested, project, self.projects)

        run_dir = root / ".wafersmith" / "runs" / job.id
        object_dir = run_dir / "obj_dir"
        run_dir.mkdir(parents=True, exist_ok=True)
        runtime_type = self.runtime.status().type
        uses_windows_executable = os.name == "nt" and runtime_type != "wsl"
        executable_name = f"sim-{top}" + (".exe" if uses_windows_executable else "")
        if runtime_type == "wsl":
            object_dir_argument = f"/tmp/nanomuck-{job.id}-obj"
            executable_argument = f"{object_dir_argument}/{executable_name}"
        elif " " in str(object_dir) and not uses_windows_executable:
            # GNU Make (verilated.mk) refuses build directories containing spaces.
            object_dir_argument = (
                Path(tempfile.gettempdir()) / f"nanomuck-{job.id}-obj"
            ).as_posix()
            executable_argument = f"{object_dir_argument}/{executable_name}"
        else:
            object_dir_argument = object_dir.relative_to(root).as_posix()
            executable_argument = (Path("obj_dir") / executable_name).as_posix()
        compile_command = [
            "verilator",
            "--binary",
            "--timing",
            "--assert",
            "-Wno-fatal",  # a warning is listed in Problems; without this it ends the simulation
            "--Mdir",
            object_dir_argument,
            "--top-module",
            top,
            "-o",
            executable_name,
            *flags(given.taken, "verilator", top),
        ]
        if simulation.get("trace", True):
            compile_command.append("--trace")
            # Verilator ignores $dumpvars levels and scopes; the depth is a compile option.
            if simulation.get("traceDepth"):
                compile_command.extend(["--trace-depth", str(int(simulation["traceDepth"]))])
        timescale = default_timescale(source_paths)
        if timescale:
            compile_command.extend(["--timescale", timescale])
        helper = None
        if reached.measured(job):
            compile_command.append("--coverage-line")
            helper = reached.begin(run_dir, top, next(filter(None, declared_timescales(
                source_paths)), None)).relative_to(root).as_posix()
        compile_command.extend(path.relative_to(root).as_posix() for path in source_paths)
        if helper:
            compile_command.append(helper)
        compile_command.extend(compiler_options(
            descriptor["design"], beside_folders(project, self.projects, sources.files)))

        notes = frame_notes(sources, simulation=True)
        for note in notes:
            await on_log(f"[nanomuck] {note}")
        try:
            await on_stage("compile", compile_command)
            compiler = CompilerOutput(on_log)
            result = await self.runtime.run(compile_command, root, compiler, cancel)
            if result.cancelled:
                return []
            if result.returncode != 0:
                ended = f"Verilator compilation failed with exit code {result.returncode}"
                if helper and getattr(first_error(
                        compiler.lines, [*sources.files, helper]), "file", None) == helper:
                    raise failed(ended, Reason(NOT_MEASURED))
                raise failed(ended,
                             with_syntax_hint(root, first_error(compiler.lines, sources.files)))

            run_command = [executable_argument, *options(job.test, "verilator")]
            await on_stage("run", run_command)
            for note in await asyncio.to_thread(
                    stage_data_files, project, self.projects, run_dir):
                await on_log(f"[nanomuck] {note}")
            if helper:   # a data file of the project can have this name
                (run_dir / reached.COUNTS).unlink(missing_ok=True)
            data = MissingData(on_log)
            capture = SbResultCapture(data)
            result, artifacts = await run_test(
                self.runtime, run_command, run_dir, root, job, capture, cancel, on_log)
            if result.cancelled:
                return []
            await compiler.repeat_warnings(sources.files, capture.count)
            if helper:   # also of a test that failed
                await asyncio.to_thread(reached.finish, project, self.projects, run_dir,
                                        (job.test or {}).get("name") or top)
            sb_result = capture.record(self.projects, run_dir, root)
            if sb_result:
                artifacts.append(sb_result)
            missing_data = data.reason(project, sources.files)
            if result.returncode != 0 or missing_data:
                # A failing bench still reports its numbers and the trace it wrote up to there.
                job.artifacts = artifacts
                raise failed(f"Simulation failed with exit code {result.returncode}"
                             if result.returncode else "",
                             missing_data
                             or first_error(capture.failure, sources.files, running=True))
            capture.report(self.projects, run_dir, notes, ignored(compiler.lines, sources.files))
            return artifacts
        finally:
            if object_dir_argument != object_dir.relative_to(root).as_posix():
                await self._discard(object_dir_argument, root, in_linux=runtime_type == "wsl")

    async def _discard(self, directory: str, root: Path, in_linux: bool) -> None:
        """Remove the build folder of a simulation that stands outside the project.

        It holds up to 150 MB and nothing reads it again. The simulation has its result by
        now, so a folder that cannot be removed does not change it."""
        async def silent(_line: str) -> None:
            return None

        if in_linux:
            with contextlib.suppress(Exception):  # an event of its own: a stopped run tidies up too
                await self.runtime.run(
                    ["rm", "-rf", "--", directory], root, silent, asyncio.Event())
        else:
            await asyncio.to_thread(shutil.rmtree, directory, ignore_errors=True)
