"""Icarus compile/vvp simulation, using the same run records and VCD viewer."""

import asyncio
from pathlib import Path

from nanomuckd.adapters.verilator import (
    CompilerOutput,
    MissingData,
    SbResultCapture,
    failed,
    no_simulator,
    run_test,
)
from nanomuckd.blocks import check_sources, frame_notes, missing_files, no_test
from nanomuckd.failures import first_error, with_syntax_hint
from nanomuckd.hdl import beside_folders, compiler_options, stage_data_files
from nanomuckd.models import ToolStatus
from nanomuckd.module_parameters import flags, tested
from nanomuckd.project_tests import options
from nanomuckd.start_checks import TEST, before_start


class IcarusAdapter:
    engine = "icarus"

    def __init__(self, runtime, projects):
        self.runtime, self.projects = runtime, projects

    async def probe(self):
        compiler = answer = await self.runtime.tool_answer("iverilog")
        if compiler.state == "ready":
            answer = await self.runtime.tool_answer("vvp")
        if answer.state == "ready":
            detail = "Icarus and vvp are ready."
        elif compiler.state == "missing":
            detail = "Icarus is not installed. Install its programs iverilog and vvp."
        elif compiler.state != "ready":
            detail = no_simulator("Icarus", answer)
        else:
            reason = no_simulator("vvp", answer)
            detail = f"Icarus needs vvp too, and {reason}"
        return ToolStatus(
            name="iverilog",
            available=answer.state == "ready",
            version=compiler.version,
            state=answer.state,
            asked=answer.asked,
            detail=detail,
        )

    async def run(self, job, project, cancel, on_stage, on_log):
        root = Path(project.root)
        descriptor = project.descriptor
        sources = check_sources(project.root, descriptor, "icarus", testbenches=True)
        missing = [name for name in sources.files
                   if not self.projects._inside_root(project.root, name).is_file()]
        if missing:
            raise failed(f"Simulation input does not exist: {', '.join(missing)}",
                         missing_files(descriptor, missing))
        top = descriptor["simulation"]["top"]
        wrong = no_test(project.root, descriptor, "icarus") or await asyncio.to_thread(
            before_start, project, self.projects, sources.files, "icarus", TEST, top)
        if wrong:
            raise failed("Nothing was started", wrong)
        given = await asyncio.to_thread(tested, project, self.projects)
        directory = root / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        output = directory.relative_to(root).as_posix() + "/simulation.vvp"
        compile_command = [
            "iverilog",
            "-g2012",
            "-s",
            top,
            *flags(given.taken, "icarus", top),
            "-o",
            output,
            *compiler_options(descriptor["design"],
                              beside_folders(project, self.projects, sources.files)),
            *sources.files,
        ]
        notes = frame_notes(sources, simulation=True)
        for note in notes:
            await on_log(f"[nanomuck] {note}")
        await on_stage("compile", compile_command)
        compiler = CompilerOutput(on_log)
        result = await self.runtime.run(compile_command, root, compiler, cancel)
        if result.cancelled:
            return []
        if result.returncode:
            raise failed(f"Icarus compilation failed with exit code {result.returncode}",
                         with_syntax_hint(root, first_error(compiler.lines, sources.files)))
        # -N: $stop ends the run with 1. Without it vvp waits at a prompt and then ends with 0,
        # so a test that stops itself because it found a mistake would count as passed.
        command = ["vvp", "-N", "simulation.vvp", *options(job.test, "icarus")]
        await on_stage("run", command)
        for note in await asyncio.to_thread(stage_data_files, project, self.projects, directory):
            await on_log(f"[nanomuck] {note}")
        data = MissingData(on_log)
        capture = SbResultCapture(data)
        result, artifacts = await run_test(
            self.runtime, command, directory, root, job, capture, cancel, on_log)
        if result.cancelled:
            return []
        await compiler.repeat_warnings(sources.files, capture.count)
        sb_result = capture.record(self.projects, directory, root)
        if sb_result:
            artifacts.append(sb_result)
        missing_data = data.reason(project, sources.files)
        if result.returncode or missing_data:
            # A failing bench still reports its numbers and the trace it wrote up to there.
            job.artifacts = artifacts
            raise failed(f"Icarus simulation failed with exit code {result.returncode}"
                         if result.returncode else "",
                         missing_data
                         or first_error(capture.failure, sources.files, running=True))
        capture.report(self.projects, directory, notes)
        return artifacts
