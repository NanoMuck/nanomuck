import asyncio
import json

import pytest
from nanomuckd.adapters.lint import RtlLintAdapter, parse_diagnostics
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult


def test_diagnostics():
    items = parse_diagnostics([
        "%Warning-WIDTH: src/a.sv:12:3: Width mismatch",
        "%Error: Exiting due to errors", "ordinary log",
    ])
    assert len(items) == 2
    assert items[0]["line"] == 12
    assert items[0]["column"] == 3
    assert items[1]["path"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("code,cancelled", [(0, False), (1, False), (0, True)])
async def test_native_lint(tmp_path, code, cancelled):
    source = tmp_path / "counter.sv"
    source.write_text("module counter; endmodule")
    project = ProjectInfo(root=str(tmp_path), descriptorPath=str(tmp_path / "p.sbproj"),
                          descriptor={"design": {"top": "counter", "sources": [source.name]}})
    job = Job(id="lint-test", kind="rtl_lint", projectRoot=str(tmp_path), projectName="test")

    class Runtime:
        async def tool_version(self, tool):
            return "Verilator test"

        async def run(self, command, root, output, cancel):
            assert "--lint-only" in command
            assert "--binary" not in command
            await output("%Warning-WIDTH: counter.sv:1:2: Width mismatch")
            if code:
                await output("%Error: counter.sv:1:9: syntax error\n"
                             "%Error: Exiting due to 1 error(s)")
            return ProcessResult(code, cancelled)

    async def stage(*args):
        pass

    adapter = RtlLintAdapter(Runtime(), ProjectService())
    if code:
        with pytest.raises(SimulationFailed) as failed:
            await adapter.run(job, project, asyncio.Event(), stage, stage)
        assert str(failed.value) == (
            "counter.sv, line 1: The Verilog text has a mistake here or just before: syntax "
            f"error. (RTL lint failed: native exit code {code})")
        assert (failed.value.reason.file, failed.value.reason.line) == ("counter.sv", 1)
        assert job.artifacts[0].name == "rtl-lint.json"
    else:
        artifacts = await adapter.run(job, project, asyncio.Event(), stage, stage)
        if cancelled:
            assert artifacts == []
        else:
            report = json.loads((tmp_path / artifacts[0].path).read_text())
            assert report["status"] == "warnings"
            assert report["passed"] is False


async def test_a_missing_source_is_named(tmp_path):
    (tmp_path / "top.sv").write_text("module top; endmodule")
    design = {"top": "top", "sources": ["top.sv", "src/gone.sv"]}
    project = ProjectInfo(root=str(tmp_path), descriptorPath=str(tmp_path / "p.sbproj"),
                          descriptor={"design": design})
    job = Job(id="lint-test", kind="rtl_lint", projectRoot=str(tmp_path), projectName="test")
    with pytest.raises(SimulationFailed) as failed:
        await RtlLintAdapter(None, ProjectService()).run(job, project, asyncio.Event(), None, None)
    assert str(failed.value) == (
        "The file src/gone.sv is on the project's list of files, but it is not in the folder. "
        "(An RTL lint source is missing: src/gone.sv)")
    assert failed.value.reason.action == "settings.design"
