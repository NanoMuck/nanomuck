"""Opt-in real managed-WSL ngspice smoke; all circuit data stays in pytest temp."""

import asyncio
import os
import re
from pathlib import Path

import pytest
from nanomuckd.mixed_bridge import SignalHandoffRequest, export_signal_handoff
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.wsl import WslRuntime


@pytest.mark.skipif(
    os.name != "nt" or os.environ.get("SB_TEST_HANDOFF_WSL") != "1",
    reason="Explicit opt-in required for a tiny real managed-WSL SPICE simulation",
)
def test_generated_signal_include_drives_real_rc_filter(tmp_path):
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Native handoff smoke", "counter")
    root = Path(project.root)
    trace = root / "trace.vcd"
    trace.write_text(
        "$timescale 1ns $end\n$scope module TOP $end\n$var wire 1 ! enable $end\n"
        "$upscope $end\n$enddefinitions $end\n#0 0!\n#1000 1!\n#2000 0!\n#3000\n",
        encoding="utf-8",
    )
    request = SignalHandoffRequest(
        descriptorPath=project.descriptorPath,
        sourceJob="native-test",
        artifactPath="trace.vcd",
        mappings=[{"signal": "TOP.enable", "node": "IN", "high": 1, "transitionSeconds": 1e-9}],
    )
    exported = export_signal_handoff(projects, project, request, trace)
    (root / "smoke.cir").write_text(
        f'Generated handoff RC smoke\n.include "{exported["includePath"]}"\n'
        "R1 IN OUT 1k\nC1 OUT 0 1n\n.tran 1n 3u\n"
        ".measure tran out_max MAX v(OUT)\n.end\n",
        encoding="utf-8",
    )
    lines = []

    async def output(line):
        lines.append(line)

    async def run():
        return await WslRuntime().run(["ngspice", "-b", "smoke.cir"], root, output, asyncio.Event())

    result = asyncio.run(run())
    assert result.returncode == 0, "\n".join(lines)
    match = re.search(r"out_max\s*=\s*([0-9.eE+-]+)", "\n".join(lines))
    assert match, "\n".join(lines)
    assert 0.60 < float(match.group(1)) < 0.66
