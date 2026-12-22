from pathlib import Path

import pytest
from nanomuckd.adapters.opensta import OpenStaAdapter, StaRequest, tcl_path
from nanomuckd.events import EventHub
from nanomuckd.jobs import JobManager
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import ProcessResult
from test_jobs import FakeRuntime


class StaRuntime(FakeRuntime):
    fail = False

    async def tool_version(self, executable):
        return "OpenSTA test" if executable == "sta" else None

    async def run(self, command, cwd, on_output, cancel):
        assert command[:2] == ["sta", "-exit"]
        script = Path(cwd, command[2]).read_text()
        assert "read_liberty {cells.lib}" in script
        assert "read_sdc {constraints/counter.sdc}" in script
        if self.fail:
            await on_output("Error: bad netlist")
        await on_output("slack -0.5 (VIOLATED)")
        await on_output("SB_STA_COMPLETE")
        return ProcessResult(0, cancel.is_set())


@pytest.mark.parametrize("failed", [False, True])
async def test_timing_history_preserves_report_without_calling_it_closure(tmp_path, failed):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Timing", "counter")
    Path(project.root, "cells.lib").write_text("fake model")
    Path(project.root, "constraints").mkdir(exist_ok=True)
    Path(project.root, "constraints/counter.sdc").write_text(
        "create_clock -period 10 [get_ports clk]"
    )
    request = StaRequest(
        descriptorPath=project.descriptorPath,
        netlist="src/counter.sv",
        liberty=["cells.lib"],
        sdc="constraints/counter.sdc",
        top="counter",
        trustedInputs=True,
    )
    runtime = StaRuntime()
    runtime.fail = failed
    manager = JobManager(
        OpenStaAdapter(runtime, projects),
        EventHub(),
        projects,
        job_prefix="sta",
        job_kind="digital_verification",
    )
    job = await manager.wait(
        (
            await manager.create_simulation(
                project, adapter=OpenStaAdapter(runtime, projects, request)
            )
        ).id
    )
    assert job.status == ("failed" if failed else "succeeded")
    report = Path(project.root, ".wafersmith/runs", job.id, "timing.rpt")
    assert "VIOLATED" in report.read_text()
    if not failed:
        assert [artifact.name for artifact in job.artifacts] == [
            "timing.rpt",
            "inputs.json",
            "timing.tcl",
        ]


def test_tcl_injection_paths_and_top_rejected():
    for value in ["foo{bar}.lib", "a\nexec bad", "foo\\bar"]:
        with pytest.raises(ProjectError):
            tcl_path(value)
    with pytest.raises(ValueError):
        StaRequest(descriptorPath="x", netlist="x", liberty=["x"], sdc="x", top="x;exec bad")
