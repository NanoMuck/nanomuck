"""Icarus compile/vvp simulation, using the same run records and VCD viewer."""

import asyncio
from pathlib import Path

from nanomuckd.adapters.verilator import (
    CompilerOutput,
    MissingData,
    RunWaveforms,
    SbResultCapture,
    failed,
    not_ready,
)
from nanomuckd.blocks import check_sources, frame_notes, missing_files, no_test
from nanomuckd.failures import first_error
from nanomuckd.hdl import compiler_options, stage_data_files
from nanomuckd.models import ToolStatus


class IcarusAdapter:
    def __init__(self, runtime, projects):
        self.runtime, self.projects = runtime, projects

    async def probe(self):
        compiler = await self.runtime.tool_answer("iverilog")
        runner = await self.runtime.tool_answer("vvp")
        answer = compiler if compiler.state != "ready" else runner
        if answer.state == "ready":
            detail = "Icarus and vvp are ready."
        elif compiler.state == "missing":
            detail = "Icarus is not installed. Install its programs iverilog and vvp."
        elif compiler.state != "ready":
            detail = not_ready("Icarus", answer)
        else:
            reason = not_ready("vvp", answer)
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
        alone = no_test(project.root, descriptor, "icarus")
        if alone:
            raise failed("Nothing was started", alone)
        directory = root / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        output = directory.relative_to(root).as_posix() + "/simulation.vvp"
        compile_command = [
            "iverilog",
            "-g2012",
            "-s",
            descriptor["simulation"]["top"],
            "-o",
            output,
            *compiler_options(descriptor["design"]),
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
                         first_error(compiler.lines, sources.files))
        command = ["vvp", "simulation.vvp"]
        await on_stage("run", command)
        for note in await asyncio.to_thread(stage_data_files, project, self.projects, directory):
            await on_log(f"[nanomuck] {note}")
        data = MissingData(on_log)
        capture = SbResultCapture(data)
        waveforms = RunWaveforms(directory, root)
        result = await self.runtime.run(command, directory, capture, cancel)
        if result.cancelled:
            return []
        await compiler.repeat_warnings(sources.files, capture.count)
        sb_result = capture.record(self.projects, directory, root)
        artifacts = waveforms.artifacts()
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
