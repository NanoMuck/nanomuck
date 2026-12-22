"""Native RTL lint; deliberately not a formal, equivalence, or CDC proof."""

from __future__ import annotations

import json
from pathlib import Path

from nanomuckd.adapters.verilator import (
    CompilerOutput,
    SimulationFailed,
    VerilatorAdapter,
    failed,
)
from nanomuckd.blocks import check_sources, frame_notes, missing_files
from nanomuckd.failures import first_error, parse_diagnostics, with_syntax_hint
from nanomuckd.hdl import compiler_options
from nanomuckd.models import JobArtifact

# Verilator's warnings about every pin of an empty frame, whatever the design does with it.
FRAME_WARNINGS = {"UNUSED", "UNUSEDSIGNAL", "UNUSEDPARAM", "UNDRIVEN"}


class RtlLintAdapter(VerilatorAdapter):
    async def run(self, job, project, cancel, on_stage, on_log):
        root = Path(project.root)
        design = project.descriptor.get("design")
        if not design or not design.get("sources"):
            raise SimulationFailed("RTL lint requires design sources and a top module")
        # A block is a module of the design: without it its instances are unknown.
        sources = check_sources(project.root, project.descriptor, "verilator")
        paths = [self.projects._inside_root(project.root, p) for p in sources.files]
        missing = [name for name, path in zip(sources.files, paths, strict=True)
                   if not path.is_file()]
        if missing:
            raise failed(f"An RTL lint source is missing: {', '.join(missing)}",
                         missing_files(project.descriptor, missing))
        command = ["verilator", "--lint-only", "--timing", "-Wall", "-Wno-fatal",
                   "--top-module", design["top"],
                   *compiler_options(design),
                   *(p.relative_to(root).as_posix() for p in paths)]
        for note in frame_notes(sources):
            await on_log(f"[nanomuck] {note}")
        await on_stage("lint", command)
        compiler = CompilerOutput(on_log)
        result = await self.runtime.run(command, root, compiler, cancel)
        if result.cancelled:
            return []
        diagnostics, of_frames = [], []
        for item in parse_diagnostics(compiler.lines):
            expected = (item["severity"] == "warning" and item["code"] in FRAME_WARNINGS
                        and item["path"] in sources.frames)
            (of_frames if expected else diagnostics).append(item)
        report = {
            "scope": "Verilator RTL lint only; not CDC/reset, formal or equivalence signoff",
            "toolVersion": await self.runtime.tool_version("verilator"),
            "command": command, "exitCode": result.returncode,
            "passed": result.returncode == 0 and not diagnostics,
            "status": "error" if result.returncode else "warnings" if diagnostics else "clean",
            "diagnostics": diagnostics,
        }
        if of_frames:
            report["blockFrames"] = {"files": sorted({item["path"] for item in of_frames}),
                                     "blocks": sources.own_blocks, "count": len(of_frames)}
            await on_log(f"[nanomuck] {len(of_frames)} warning{'s' * (len(of_frames) != 1)} about "
                         "unused or undriven pins of the empty frame of "
                         f"{', '.join(sources.own_blocks)} not counted.")
        directory = root / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "rtl-lint.json"
        self.projects._atomic_write(path, json.dumps(report, indent=2) + "\n")
        artifacts = [JobArtifact(name=path.name, path=path.relative_to(root).as_posix(),
                                 mediaType="application/json")]
        if result.returncode:
            job.artifacts = artifacts
            raise failed(f"RTL lint failed: native exit code {result.returncode}",
                         with_syntax_hint(root, first_error(compiler.lines, sources.files)))
        await on_log(f"RTL lint completed: {len(diagnostics)} diagnostic(s); see rtl-lint.json")
        return artifacts
