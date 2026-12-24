"""The timing file of a new project (app/src/ide/projectStarter.ts) is as strict as the others.

A project's timing file takes the place of LibreLane's own. The wizard's one had no limit for slow
edges and for the load, so a new project was judged without them. tests/starter-timing-cases.json
has its text for each process: projectStarter.test.ts holds the wizard to it, and here it is
compared with the file that the service writes for the same ports.
"""

import json
import os
import re
import shutil
from pathlib import Path

import pytest
from nanomuckd import timing_file
from nanomuckd.constraints import KITS, port_names, sdc_template
from nanomuckd.projects import ProjectService

CASES = json.loads((Path(__file__).resolve().parents[1] / "starter-timing-cases.json")
                   .read_text(encoding="utf-8"))
PORTS = {"clk": {"direction": "input"}, "rst_n": {"direction": "input"},
         "enable": {"direction": "input"}, "count": {"direction": "output", "width": 4}}
COUNTER = """module counter(input clk, rst_n, enable, output reg [3:0] count);
always @(posedge clk)
  if (!rst_n) count <= 4'd0; else if (enable) count <= count + 4'd1;
endmodule
"""
each = pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['pdk']}-{case['clockNs']}")


def limits(text: str) -> set[str]:
    """The commands that no port or time of the project decides, with their numbers and gates."""
    return {re.split(r" \[", line)[0] for line in text.splitlines()
            if re.match(r"set_(?!input_delay|output_delay)", line)}


@each
def test_the_wizard_sets_the_limits_of_the_service(case: dict) -> None:
    text = "\n".join(case["sdc"])
    ours = sdc_template("counter", PORTS, "clk", case["clockNs"], pdk=case["pdk"],
                        scl=case["scl"])
    assert limits(text) == limits(ours)
    assert "set_max_fanout 10" in limits(text)
    assert ("set_max_transition 0.75" in limits(text)) is (case["pdk"] == "sky130A")


def test_every_process_with_known_limits_has_its_case() -> None:
    assert set(KITS) < {(case["pdk"], case["scl"]) for case in CASES}


def project(folder: Path, case: dict, name: str = "wizard"):  # noqa: ANN201
    """A project as the wizard leaves it: the counter, its timing file and the build settings."""
    projects = ProjectService()
    made = projects.create(str(folder), name, "empty")
    root = Path(made.root)
    for path, text in (("src/counter.v", COUNTER), ("constraints/counter.sdc",
                                                    "\n".join(case["sdc"]))):
        (root / path).parent.mkdir(exist_ok=True)
        (root / path).write_text(text, encoding="utf-8")
    return projects, projects.save_settings(made.descriptorPath, made.descriptor, {
        **made.descriptor, "design": {"top": "counter", "sources": ["src/counter.v"],
                                      "testbenches": []},
        "asic": {"flow": "librelane", "pdk": case["pdk"], "scl": case["scl"],
                 "clock": {"port": "clk", "periodNs": case["clockNs"]}, "dieArea": [0, 0, 150, 150],
                 "sdc": "constraints/counter.sdc"}})


@each
def test_the_window_misses_no_limit_and_can_change_the_clock(tmp_path: Path, case: dict) -> None:
    projects, made = project(tmp_path, case)
    found = timing_file.inspect(made, projects, period=8)
    assert found["used"] and found["two"] is None and found["why"] is None
    assert found["clock"]["periodNs"] == case["clockNs"]
    assert found["limits"] and all(item["has"] for item in found["limits"])
    # The comment above the clock names the period too, and both change.
    assert [row["new"].partition(" ns. ")[0] for row in found["change"]["rows"]] == [
        "create_clock -name clk -period 8 [get_ports clk]", "# The clock: one edge every 8"]
    assert port_names("\n".join(case["sdc"])) == {"clk", "rst_n", "enable"}


@pytest.mark.skipif(os.environ.get("NANOMUCK_SKY130_TESTS") != "1",
                    reason="Set NANOMUCK_SKY130_TESTS=1 (real tools)")
@each
async def test_the_real_timing_step_takes_every_line(tmp_path: Path, case: dict) -> None:
    """OpenSTA reads the file for the gates of each process: nothing is without a time."""
    from nanomuckd import timing_check
    from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
    from nanomuckd.events import EventHub
    from nanomuckd.jobs import FlowJobManager
    from test_native_integration import _finish, _linux, _node_installed

    runtime = await _linux()
    if case["pdk"] != "sky130A" and not await _node_installed(case["pdk"]):
        pytest.skip(f"{case['pdk']} not installed (runtime/linux/install-pdk-nodes.sh)")
    projects, made = project(tmp_path, case)
    manager = FlowJobManager(LibreLaneAdapter(runtime, projects), EventHub(), projects,
                             STAGES)
    job = await _finish(manager, (await manager.create(
        made, options={"toStep": timing_check.STEP})).id, 900)
    assert job.status == "succeeded", (job.error, job.logs[-20:])
    said = timing_check.result(made, job.model_dump(mode="json"), None)
    assert said["state"] == "passed" and "untimed" not in said, said
    assert f"Estimate at {case['clockNs']} ns" in said["detail"]
    shutil.rmtree(Path(made.root) / ".wafersmith" / "runs", ignore_errors=True)
