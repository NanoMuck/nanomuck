"""The chip planner reads a project's core ports with Yosys as soon as it opens, so no value of the
project may add a command to that script."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd.adapters.digital import plain_option
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.chip.planner import ChipPlanError
from nanomuckd.chip.service import ChipService
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import ProcessResult, Runtime


class YosysRuntime(Runtime):
    """Records the script Yosys is asked to run, then answers with an empty module list."""

    def __init__(self) -> None:
        self.scripts: list[str] = []

    def status(self):
        raise NotImplementedError

    async def tool_version(self, executable):
        return "Yosys 0.test"

    async def run(self, command, cwd, on_output, cancel):
        script = (Path(cwd) / command[-1]).read_text(encoding="utf-8")
        self.scripts.append(script)
        output = Path(cwd) / script.split("write_json ")[1].strip()
        output.write_text(json.dumps({"modules": {"counter": {"ports": {}}}}), encoding="utf-8")
        return ProcessResult(0)


@pytest.mark.parametrize("parameters", [
    {"WIDTH": "8\n!touch pwned #"},       # a new script line: Yosys runs "!" lines in a shell
    {"WIDTH": "8; exec -- touch pwned;"},  # a second command on the same line
    {"WIDTH\n": "8"},
])
async def test_core_parameters_cannot_add_yosys_commands(tmp_path: Path, parameters) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    project.descriptor["chip"] = {"coreParameters": parameters}
    runtime = YosysRuntime()
    with pytest.raises(ChipPlanError, match="coreParameters"):
        await ChipService(runtime, projects).core_ports(project)
    assert runtime.scripts == []


async def test_a_verilog_number_reaches_yosys_as_it_is(tmp_path: Path) -> None:
    """Yosys is no shell: the quotes that a shell needs would become part of the define."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    project.descriptor["design"].update(defines={"STEP": "8'd3"}, includeDirs=["rtl"])
    runtime = YosysRuntime()
    await ChipService(runtime, projects).core_ports(project)
    assert runtime.scripts[0].startswith("read_verilog -sv -Irtl -DSTEP=8'd3 ")
    assert plain_option("-DSTEP=8'd3") == "-DSTEP=8'd3"
    for bad in ("-DA=1;exec", '-DA="1"', "-DA=1 2", "-DA=$x", "-DA=1#"):
        with pytest.raises(SimulationFailed):
            plain_option(bad)


async def test_ordinary_core_parameters_still_reach_yosys(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "counter")
    project.descriptor["chip"] = {
        "coreParameters": {"WIDTH": 8, "RESET": "4'b1010", "NAME": '"a b"'}}
    runtime = YosysRuntime()
    await ChipService(runtime, projects).core_ports(project)
    assert "-chparam WIDTH 8 -chparam RESET 4'b1010 " in runtime.scripts[0]
    assert "-chparam NAME" in runtime.scripts[0]
