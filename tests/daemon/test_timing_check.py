"""The way of a person's own CPU from a file to a chip, and what its clock says on the way.

The numbers are those of a real build of a small processor on SKY130 at 10 ns: before the layout the
slow corner was 6.9 ns late, in the finished chip 2.9 ns, and the build was accepted.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd import timing_check
from nanomuckd.constraints import sdc_template
from nanomuckd.digital import timing_inventory
from nanomuckd.freshness import settings_digest
from nanomuckd.guide import chip_guide
from nanomuckd.overview import overview
from nanomuckd.projects import ProjectService
from nanomuckd.targets import wafer_space

BEFORE = {"nom_tt_025C_1v80": 1.5121619939783721, "nom_ss_100C_1v60": -6.948390504084566,
          "nom_ff_n40C_1v95": 4.836871040597638}
AFTER = {"nom_tt_025C_1v80": 3.4466950269445586, "nom_ss_100C_1v60": -2.5969396257371464,
         "nom_ff_n40C_1v95": 5.890105458977868, "max_tt_025C_1v80": 3.3057788553356042,
         "max_ss_100C_1v60": -2.8966723173319475, "max_ff_n40C_1v95": 5.782268605367773}
ACCEPTED = {"accepted": True, "policy": "", "checks": [
    {"id": "drc", "label": "DRC", "status": "passed", "required": True},
    {"id": "setup", "label": "Setup timing", "status": "review", "required": True, "step": "55",
     "detail": "Met at the checked corners, *tt* (worst 3.306 ns); 3 unchecked corner(s) violate, "
     "worst -2.897 ns at max_ss_100C_1v60."}]}
RTL = "module cpu(input clk, input d, output reg q);\n  always @(posedge clk) q <= d;\nendmodule\n"
SDC = "# Clock\ncreate_clock -name clk -period 10.000 [get_ports {clk}]\n"
CHECKED = ("check_setup -verbose -unconstrained_endpoints -multiple_clock -no_clock "
           "-no_input_delay -loops -generated_clocks\n" + "=" * 75 + "\n")
# What the real tools said of a FIFO with two clocks and a timing file for one of them.
GAPS = ("Warning: There are 26 unclocked register/latch pins.\n"
        + "".join(f"  _{number}_/CLK\n" for number in range(352, 378))
        + "Warning: There are 38 unconstrained endpoints.\n  empty\n"
        + "".join(f"  rdata[{number}]\n" for number in range(8))
        + "".join(f"  _{number}_/D\n" for number in range(352, 381)))
ASIC = {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
        "clock": {"port": "clk", "periodNs": 10}, "sdc": "constraints/cpu.sdc",
        "tuning": {"SYNTH_STRATEGY": "DELAY 0"}}


class Lab:
    """A project of a person's own, not made from an example, and the runs it gets one by one."""

    def __init__(self, folder: Path) -> None:
        self.root, self.service, self.count = folder / "cpu", ProjectService(), 0
        self.root.mkdir()
        self.descriptor: dict = {"schemaVersion": 1, "name": "cpu"}
        self.file("rtl/cpu.v", RTL)
        self.file("tb/cpu_tb.v", "module cpu_tb; reg clk, d; wire q; cpu u(clk, d, q); endmodule\n")
        self.file("constraints/cpu.sdc", SDC)
        self.set(design={"top": "cpu", "sources": ["rtl/cpu.v"], "testbenches": []})

    def file(self, name: str, text: str) -> None:
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def set(self, **parts) -> None:
        self.descriptor.update(parts)
        self.file("cpu.nanomuck", json.dumps(self.descriptor))

    @property
    def project(self):
        return self.service.open(str(self.root / "cpu.nanomuck"))

    def run(self, kind: str, status: str = "succeeded", name: str | None = None, **more) -> str:
        self.count += 1
        project, name = self.project, name or f"{kind.replace('_', '-')}-{self.count:02d}"
        self.file(f".wafersmith/runs/{name}/job.json", json.dumps({
            "id": name, "kind": kind, "status": status, "projectRoot": project.root,
            "stage": "gds", "createdAt": f"2026-12-23T08:{self.count:02d}:00Z",
            "completedAt": None if status == "running" else f"2026-12-23T08:{self.count:02d}:30Z",
            "inputFingerprint": self.service.input_fingerprint(project),
            "settingsDigest": settings_digest(project.descriptor, kind), **more}))
        return name

    def steps(self, name: str) -> str:
        """The folder of a build's steps, with the inputs that NanoMuck copied for it."""
        design = f".wafersmith/runs/{name}/design"
        self.file(f"{design}/config.json", json.dumps({
            "CLOCK_PORT": "clk", "CLOCK_PERIOD": 10, "PNR_SDC_FILE": "dir::constraints/cpu.sdc"}))
        self.file(f"{design}/constraints/cpu.sdc", SDC)
        return f"{design}/runs/{name}"

    def timed(self, folder: str, slacks: dict[str, float], gaps: str = "") -> None:
        """A finished timing step as LibreLane leaves it. ``gaps``: what OpenSTA found missing."""
        self.file(f"{folder}/state_out.json", json.dumps({"metrics": metrics(slacks)}))
        for corner, slack in slacks.items():
            self.file(f"{folder}/{corner}/max.rpt", f"Startpoint: pc[2]\nEndpoint: acc[7]\n"
                      f"Path Group: clk\n   {slack:.6f}   slack (VIOLATED)\n")
            self.file(f"{folder}/{corner}/checks.rpt", CHECKED + gaps)

    def check(self, slacks: dict[str, float] = BEFORE, **more) -> str:
        name = self.run("asic_flow", **{"runOptions": {"toStep": timing_check.STEP},
                                        "stage": "partial", **more})
        if more.get("status", "succeeded") == "succeeded":
            self.timed(f"{self.steps(name)}/12-openroad-staprepnr", slacks)
        return name

    def build(self, slacks: dict[str, float] = AFTER, **more) -> str:
        name = self.run("asic_flow", **{"buildEvidence": ACCEPTED, **more})
        steps = self.steps(name)
        self.timed(f"{steps}/12-openroad-staprepnr", BEFORE)
        self.timed(f"{steps}/55-openroad-stapostpnr", slacks)
        self.file(f"{steps}/resolved.json", json.dumps({"SYNTH_STRATEGY": "DELAY 0"}))
        self.file(f"{steps}/final/metrics.json", json.dumps(metrics(slacks)))
        return name

    def next(self) -> tuple[int | None, str | None, str | None]:
        """The stage that the chip guide marks: its number, its action, its part of the settings."""
        guide = chip_guide(self.project, self.service)
        stage = next((one for one in guide["stages"] if one["number"] == guide["next"]), {})
        return guide["next"], stage.get("action"), stage.get("section")

    def overview(self) -> dict:
        return overview(self.project, self.service)

    def row(self, kind: str) -> dict:
        return next(row for row in self.overview()["results"] if row["kind"] == kind)

    def timing(self) -> dict:
        return timing_inventory(self.project, self.service)


def metrics(slacks: dict[str, float]) -> dict[str, float]:
    return {f"timing__setup__ws__corner:{corner}": slack for corner, slack in slacks.items()} | {
        "timing__setup__ws": min(slacks.values())}


@pytest.fixture
def lab(tmp_path: Path) -> Lab:
    return Lab(tmp_path)


@pytest.fixture
def ready(lab: Lab) -> Lab:
    """Simulated, with the part for the chip."""
    lab.set(simulation={"engine": "verilator", "top": "cpu_tb", "trace": True}, asic=ASIC,
            design={"top": "cpu", "sources": ["rtl/cpu.v"], "testbenches": ["tb/cpu_tb.v"]})
    lab.run("simulation")
    return lab


def test_the_guide_names_the_next_step_of_a_project_with_own_files(lab: Lab) -> None:
    """It always pointed at "Choose a fabrication target", from the first file to the last build."""
    assert lab.next() == (2, "tools.settings", "asic")          # what is missing for a chip
    lab.set(asic=ASIC)
    assert lab.next() == (3, "tools.settings", "simulation")    # no test is named yet
    stage = chip_guide(lab.project, lab.service)["stages"][2]
    assert stage["detail"].startswith("No testbench is set up yet.")
    lab.set(simulation={"engine": "verilator", "top": "cpu_tb", "trace": True})
    assert lab.next() == (3, "run.simulate", None)
    lab.run("simulation", "failed", error="syntax error")
    assert lab.next() == (3, "run.simulate", None)
    lab.run("simulation")
    assert lab.next() == (5, "run.build", None)
    lab.check()
    assert lab.next() == (5, "run.build", None)                 # an estimate is no chip
    lab.build()
    assert lab.next()[0] == 1                                   # a factory is the last question
    stages = chip_guide(lab.project, lab.service)["stages"]
    assert "without one" in stages[0]["detail"]
    assert "2.9 ns" in stages[4]["detail"] and stages[4]["status"] == "done"


def test_a_step_without_its_settings_says_what_is_missing(lab: Lab) -> None:
    stages = chip_guide(lab.project, lab.service)["stages"]
    assert (stages[4]["action"], stages[4]["section"]) == ("tools.settings", "asic")
    assert "is not set up yet" in stages[4]["detail"]
    said = lab.overview()
    assert said["timingCheck"] is None                          # nothing could run it
    lab.set(asic=ASIC | {"flow": "orfs"})
    assert lab.overview()["timingCheck"] is None                # that flow has no single steps
    lab.set(asic=ASIC)
    assert lab.overview()["timingCheck"]["state"] == "not_run"


@pytest.mark.parametrize("status", ["running", "queued", "failed", "cancelled"])
def test_a_check_that_did_not_end_well_is_no_build_either(ready: Lab, status: str) -> None:
    """The mark "partial" comes only at the good end of a run up to a step, so one that failed or
    was stopped stood in the Journey as the chip build."""
    built = ready.build()
    ready.check(status=status, stage="synthesis", error="Synthesis failed.")
    said = overview(ready.project, ready.service, scratch_root=lambda: None)
    row = next(row for row in said["results"] if row["kind"] == "asic_flow")
    assert (row["job"], row["state"]) == (built, "review")
    assert said["timingCheck"]["state"] == ("running" if status in {"running", "queued"}
                                            else "failed")
    run = said["runs"][0]
    assert run["partial"] and run["toStep"] == timing_check.STEP
    assert " · Timing before layout · " in run["runName"]       # and not "ASIC build"
    assert chip_guide(ready.project, ready.service)["stages"][4]["evidence"] == built


def test_the_estimate_has_a_line_of_its_own(ready: Lab) -> None:
    name = ready.check()
    row = ready.overview()["timingCheck"]
    assert (row["job"], row["state"], row["checked"]) == (name, "review", False)
    assert row["detail"] == (
        "Estimate at 10 ns (100 MHz): 6.9 ns too slow in the worst case (hot and slow, 100 °C, "
        "1.6 V), 1.5 ns to spare in the typical case. A build decides.")
    assert (row["worstNs"], row["judgedNs"], row["periodNs"]) == (-6.948, 1.512, 10.0)
    assert ready.row("asic_flow")["state"] == "not_run"
    ready.file("rtl/cpu.v", RTL + "// changed\n")
    row = ready.overview()["timingCheck"]
    assert (row["state"], row["underlying"]) == ("stale", "review")


def test_an_estimate_that_fits_is_finished_and_never_passed(ready: Lab) -> None:
    """It said "fast enough in every case" after 3 of 9 cases and without wires. Five of seven real
    chips with that answer were then too slow."""
    ready.check({"nom_tt_025C_1v80": 5.0, "nom_ss_100C_1v60": 0.4})
    row = ready.overview()["timingCheck"]
    assert row["state"] == "passed" and row["checked"] is False
    assert row["detail"] == (
        "Estimate at 10 ns (100 MHz): 0.4 ns to spare in the 2 cases that are timed before the "
        "layout. The wires can take more than that. A build decides.")
    ready.check({"nom_tt_025C_1v80": 5.0})
    assert "5.0 ns to spare in the only case that is timed before the layout." in (
        ready.overview()["timingCheck"]["detail"])


def test_the_times_after_routing_count_more_than_the_estimate_of_the_same_run(ready: Lab) -> None:
    """A run up to the timing after routing said "fast enough", and its own table 2.2 ns too late.
    Another one said 3.8 ns too slow, and its own table had time to spare in all nine cases."""
    fits = {"nom_tt_025C_1v80": 10.3, "nom_ss_100C_1v60": 1.6}
    name = ready.check(fits, runOptions={"toStep": "OpenROAD.STAPostPNR"})
    assert ready.overview()["timingCheck"].get("routed") is None
    ready.timed(f"{ready.steps(name)}/55-openroad-stapostpnr", AFTER)
    row = ready.overview()["timingCheck"]
    assert (row["state"], row["routed"], row["worstNs"], row["judgedNs"]) == (
        "review", True, -2.897, 3.306)
    assert row["detail"] == (
        "After routing, at 10 ns (100 MHz): 2.9 ns too slow in the worst case (hot and slow, "
        "100 °C, 1.6 V), 3.3 ns to spare in the typical case. A whole build decides.")
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr", BEFORE)
    ready.timed(f"{ready.steps(name)}/55-openroad-stapostpnr", fits | {"max_ss_100C_1v60": 1.1})
    row = ready.overview()["timingCheck"]
    assert row["state"] == "passed" and row["checked"] is False
    assert row["detail"] == ("After routing, at 10 ns (100 MHz): 1.1 ns to spare in all 3 cases. "
                             "A whole build decides.")


def test_an_estimate_names_the_registers_that_nothing_timed(ready: Lab) -> None:
    """"Fast enough in every case", while 26 registers had no clock: no path to them was timed."""
    name = ready.check({"nom_tt_025C_1v80": 5.0, "nom_ss_100C_1v60": 0.4})
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr",
                {"nom_tt_025C_1v80": 5.0, "nom_ss_100C_1v60": 0.4}, GAPS)
    row = ready.overview()["timingCheck"]
    assert row["state"] == "review" and "every case" not in row["detail"]
    assert row["detail"] == (
        "26 registers have no clock (_352_/CLK, _353_/CLK, _354_/CLK) and 38 path ends have no "
        "time limit (empty, rdata[0], rdata[1]). Nothing checked them, and a build is not accepted "
        "like this. Give every clock of the design its own create_clock line in "
        "constraints/cpu.sdc. Estimate at 10 ns (100 MHz) for the other paths: 0.4 ns to spare, "
        "without the wires.")
    assert row["untimed"] == "26 registers have no clock. A build will not pass."
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr", BEFORE, GAPS)
    said = ready.overview()["timingCheck"]["detail"]            # too slow as well
    assert said.startswith("26 registers have no clock") and "6.9 ns too slow" in said


def test_a_timing_file_of_another_design_gets_no_more_lines(ready: Lab) -> None:
    """The advice was to add a line to the file of the starting project. This made nothing right."""
    slacks = {"nom_tt_025C_1v80": 5.0, "nom_ss_100C_1v60": 0.4}
    ready.file("constraints/cpu.sdc", f"{SDC}set_input_delay 2 -clock clk [get_ports enable]\n")
    name = ready.check(slacks)
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr", slacks, GAPS)
    said = ready.overview()["timingCheck"]["detail"]
    assert "constraints/cpu.sdc does not fit this design: it names enable, and cpu has no" in said
    assert "Search for Create timing constraints (SDC) from ports: it writes a new one." in said
    assert "create_clock line" not in said


def test_registers_without_a_clock_are_a_problem_to_look_at(ready: Lab) -> None:
    """Problems said "No known problems" beside "26 registers have no clock"."""
    slacks = {"nom_tt_025C_1v80": 5.0, "nom_ss_100C_1v60": 0.4}
    name = ready.check(slacks)

    def rows() -> list[dict]:
        return [item for item in ready.overview()["problems"] if item.get("job") == name]

    assert rows() == []                                         # every register has its clock
    step = f"{ready.steps(name)}/12-openroad-staprepnr"
    ready.timed(step, slacks, GAPS)
    (row,) = rows()
    assert (row["source"], row["check"]) == ("build", "constraints")
    assert (row["severity"], row["scope"]) == ("warning", "current") and not row.get("waivable")
    assert row["message"].startswith("Timing before layout: 26 registers have no clock (_352_/CLK")
    assert row["message"].endswith("Nothing checked them, and a build is not accepted like this.")
    assert row["hint"].startswith("Give every clock of the design its own create_clock line")
    assert "gaps" not in ready.overview()["timingCheck"]
    # What nobody knows is no fault of the design.
    ready.file(f"{step}/nom_tt_025C_1v80/checks.rpt", "nothing\n")
    ready.file(f"{step}/nom_ss_100C_1v60/checks.rpt", "nothing\n")
    assert rows() == []
    ready.timed(step, slacks, GAPS)
    built = ready.build()                                       # a build has this check of its own
    assert rows() == [] and ready.overview()["runs"][0]["id"] == built


@pytest.mark.parametrize("gaps, said", [
    ("Warning: There is 1 unclocked register/latch pin.\n  _9_/CLK\n",
     "1 register has no clock (_9_/CLK). Nothing checked it,"),
    ("Warning: There are 2 input ports missing set_input_delay.\n  a\n  b\n",
     "2 inputs have no arrival time (a, b). Nothing checked them,"),
    ("Warning: There are 12 unconstrained endpoints.\n  q\n",
     "12 path ends have no time limit (q). Nothing checked them,"),
    ("Warning: There are 12 register/latch pins with multiple clocks.\n",
     "12 registers have more than one clock. Nothing checked them,"),
    ("Warning: There are 12 generated clocks that are not connected to a clock source.\n",
     "12 derived clocks have no source. Nothing checked them,"),
    ("Warning: There is 1 combinational loop in the design.\n",
     "1 combinational loop in the design. Nothing checked it,"),
])
def test_every_kind_of_gap_is_said(ready: Lab, gaps: str, said: str) -> None:
    name = ready.check({"nom_tt_025C_1v80": 5.0})
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr", {"nom_tt_025C_1v80": 5.0}, gaps)
    row = ready.overview()["timingCheck"]
    assert row["state"] == "review" and row["detail"].startswith(said)
    assert ("create_clock" in row["detail"]) == ("no clock" in said)
    assert len(row["untimed"].split()) <= 12                    # the top bar has room for these


@pytest.mark.parametrize("text", [None, "report_checks\nnothing of the kind\n"])
def test_an_estimate_without_the_report_does_not_say_every_case(ready: Lab, text) -> None:
    name = ready.check({"nom_tt_025C_1v80": 5.0})
    report = f"{ready.steps(name)}/12-openroad-staprepnr/nom_tt_025C_1v80/checks.rpt"
    if text is None:
        (ready.root / report).unlink()
    else:
        ready.file(report, text)
    row = ready.overview()["timingCheck"]
    assert row["state"] == "review" and "every case" not in row["detail"]
    assert "whether every register has a clock is not known" in row["detail"]
    assert row["untimed"] == "Whether every register has a clock is not known."


def test_the_pads_of_a_shuttle_frame_are_no_gap_before_the_layout(ready: Lab) -> None:
    """The frame's own timing file leaves these ports out. Whether a two-way pad may stay without a
    time is read in the finished netlist, so the build says it."""
    project = ready.project
    project.descriptor["target"] = {"profile": next(iter(wafer_space.RUNS))}
    name, pads = ready.check({"nom_tt_025C_1v80": 5.0}), "  bidir_PAD[0]\n  rst_n_PAD\n"
    step = f"{ready.steps(name)}/12-openroad-staprepnr"
    ready.timed(step, {"nom_tt_025C_1v80": 5.0},
                "Warning: There are 2 unconstrained endpoints.\n" + pads)
    job = {"id": name}
    state, said, more = timing_check._estimate(project, job)
    assert state == "passed" and "untimed" not in more
    assert said.endswith("The build looks at the two-way pads. A build decides.")
    ready.timed(step, {"nom_tt_025C_1v80": 5.0},
                "Warning: There are 3 unconstrained endpoints.\n" + pads + "  _7_/D\n")
    state, said, _ = timing_check._estimate(project, job)
    assert state == "review" and said.startswith("1 path end has no time limit (_7_/D).")


def test_an_estimate_without_a_path_says_so(ready: Lab) -> None:
    name = ready.check({"nom_tt_025C_1v80": 1e30})
    row = ready.overview()["timingCheck"]
    assert row["state"] == "review" and row["detail"].startswith("No path was timed.")
    assert "untimed" not in row
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr", {"nom_tt_025C_1v80": 1e30}, GAPS)
    row = ready.overview()["timingCheck"]                       # a clock with a wrong name
    assert row["detail"].startswith("No path was timed.")
    assert "26 registers have no clock (_352_/CLK" in row["detail"] and row["untimed"]


def test_a_failed_check_is_a_problem_until_one_ended_well(ready: Lab) -> None:
    failed = ready.check(status="failed", stage="synthesis", error="Synthesis failed: line 3.")
    found = next(item for item in ready.overview()["problems"] if item.get("job") == failed)
    assert (found["severity"], found["scope"]) == ("error", "current")
    ready.check()
    found = next(item for item in ready.overview()["problems"] if item.get("job") == failed)
    assert (found["severity"], found["scope"]) == ("info", "historical")


def test_a_failed_check_hides_no_finding_of_the_build(ready: Lab) -> None:
    built = ready.build()
    ready.check(status="failed", stage="synthesis", error="Synthesis failed: line 3.")
    setup = next(item for item in ready.overview()["problems"] if item.get("check") == "setup")
    assert (setup["job"], setup["scope"], setup["severity"]) == (built, "current", "warning")


def test_an_accepted_build_with_a_slow_corner_names_the_choices(ready: Lab) -> None:
    """The window said "Met at the checked corners, *tt*" and a general hint without a number."""
    built = ready.build()
    row = ready.row("asic_flow")
    assert row["state"] == "review" and row["slow"] | {"clock": None} == {
        "corner": "max_ss_100C_1v60", "words": "hot and slow, 100 °C, 1.6 V", "slackNs": -2.897,
        "periodNs": 10.0, "needsNs": 12.9, "needsMHz": 77, "strategy": "DELAY 0", "clock": None,
        "late": 2, "cases": 6}
    assert row["slow"]["clock"] == {"periodNs": 10.0, "source": "sdc", "line": 2,
                                    "file": "constraints/cpu.sdc"}
    worst = "hot and slow, 100 °C, 1.6 V"
    assert f"too slow at 10 ns in 2 of 6 cases. The worst: {worst}." in row["detail"]
    guide = next(one["detail"] for one in ready.overview()["guide"] if one["number"] == 5)
    assert f"2 of 6 cases are too slow for the clock, the worst ({worst}) by 2.9 ns" in guide
    assert "takes 2.9 ns too long" in row["detail"]
    problem = next(item for item in ready.overview()["problems"] if item.get("check") == "setup")
    assert problem["job"] == built and problem["action"] == "tools.timing"
    for said in ("Choose one of three", "at least about 12.9 ns (77.5 MHz), in "
                 "constraints/cpu.sdc, line 2. The new build can need more",
                 "this build had SYNTH_STRATEGY DELAY 0", "Timing paths"):
        assert said in problem["hint"]
    ready.set(waivers=[{"job": built, "check": "setup", "reason": "Only used at room temperature.",
                        "author": "A", "date": "2026-12-23"}])
    assert "too slow" not in ready.row("asic_flow")["detail"]   # somebody has decided


def test_the_way_to_make_the_gates_is_the_one_of_the_build(ready: Lab) -> None:
    """The settings can have another one since then, and a build without one takes the usual."""
    built = ready.build()
    ready.set(asic=ASIC | {"tuning": {"SYNTH_STRATEGY": "AREA 2"}})
    assert timing_check.slow_corner(ready.project, {"id": built})["strategy"] == "DELAY 0"
    ready.file(f"{ready.steps(built)}/resolved.json", "{}")
    assert timing_check.slow_corner(ready.project, {"id": built})["strategy"] is None


def test_a_shuttle_frame_is_offered_no_other_way_to_make_the_gates(ready: Lab) -> None:
    """The build for wafer.space takes no SYNTH_STRATEGY: the advice changed nothing there."""
    built, project = ready.build(), ready.project
    assert "fasterGates" not in timing_check.slow_corner(project, {"id": built})
    project.descriptor["target"] = {"profile": next(iter(wafer_space.RUNS))}
    slow = timing_check.slow_corner(project, {"id": built})
    said = timing_check.slow_choices(slow)
    assert slow["fasterGates"] is False and "SYNTH_STRATEGY" not in said
    assert said.startswith("Choose one of two") and " 2: shorten the slowest path" in said


def test_one_late_case_is_called_one(ready: Lab) -> None:
    ready.build({"nom_tt_025C_1v80": 3.4, "max_ss_100C_1v60": -0.004})
    row = ready.row("asic_flow")
    assert "too slow at 10 ns in one of 2 cases: hot and slow, 100 °C, 1.6 V." in row["detail"]
    assert "takes 0.004 ns too long" in row["detail"]


@pytest.mark.parametrize("text, choice", [
    ("create_clock -name a -period 5 [get_ports clk]\n"
     "create_clock -name b -period 40 [get_ports r]\n",
     "a longer period for the clock of the slowest path (constraints/cpu.sdc has 2 clocks)"),
    ("if {1} {\n  create_clock -name clk -period 5 [get_ports clk]\n}\n",
     "a longer clock period, in constraints/cpu.sdc, line 2"),
    ("set_units -time ps\ncreate_clock -name clk -period 10000 [get_ports clk]\n",
     "a longer clock period, in constraints/cpu.sdc, line 2"),
    ("create_clock -name clk -period 10 [get_ports clk]\ncreate_generated_clock -name half "
     "-source [get_ports clk] -divide_by 2 [get_ports q]\n",
     "a longer clock period, in constraints/cpu.sdc, line 1")],
    ids=["two clocks", "a condition", "another unit", "a clock made from it"])
def test_no_period_is_proposed_when_the_file_is_not_sure(ready: Lab, text, choice) -> None:
    """With clocks of 5 and 40 ns the box said that 7 ns "would be enough for this chip"."""
    ready.file("constraints/cpu.sdc", text)
    built = ready.build()
    ready.file(f".wafersmith/runs/{built}/design/constraints/cpu.sdc", text)
    slow = ready.row("asic_flow")["slow"]
    assert (slow["periodNs"], slow["needsNs"], slow["needsMHz"]) == (None, None, None)
    assert slow["clock"].get("clocks") == (2 if "2 clocks" in choice else None)
    problem = next(item for item in ready.overview()["problems"] if item.get("check") == "setup")
    assert choice in problem["hint"] and "The chip is too slow in 2 of 6 cases." in problem["hint"]


def test_a_build_that_is_fast_enough_names_no_choice(ready: Lab) -> None:
    ready.build({"nom_tt_025C_1v80": 3.4, "max_ss_100C_1v60": 0.2})
    assert "slow" not in ready.row("asic_flow")
    assert ready.timing()["slow"] is None


def test_the_paths_before_the_layout_are_shown_after_a_check(ready: Lab) -> None:
    """"No timing paths found. Run Build ASIC first", although they were there."""
    name = ready.check()
    said = ready.timing()
    assert said["build"] is None and said["reports"] == []
    check = said["check"]
    assert check["build"]["id"] == name and check["build"]["current"]
    assert check["build"]["phase"] == "pre" and check["build"]["accepted"] is None
    assert check["worst"]["setup"]["slackNs"] == pytest.approx(-6.94839)
    assert check["worst"]["setup"]["corner"] == "nom_ss_100C_1v60"
    assert said["clock"]["periodNs"] == 10.0


def test_a_check_never_hides_the_paths_of_a_build(ready: Lab) -> None:
    old = ready.check()
    built = ready.build()
    said = ready.timing()
    assert said["build"]["id"] == built and said["build"]["newest"]
    assert said["worst"]["setup"]["slackNs"] == pytest.approx(-2.896672)
    assert said["check"] is None                                # the build came after it
    assert said["slow"]["needsNs"] == 12.9
    new = ready.check()
    said = ready.timing()
    assert said["build"]["id"] == built and said["check"]["build"]["id"] == new != old


@pytest.mark.parametrize("text, answer", [
    (SDC, (10.0, "sdc", 2)),
    ("create_clock -period 4 [get_ports ref]\ncreate_clock \\\n -period 8 [get_ports clk]\n",
     (8.0, "sdc", 2)),
    ("create_clock -name clk -period $::env(CLOCK_PERIOD) [get_ports clk]\n",
     (12, "settings", None)),
    ("set mine 7\ncreate_clock -period $mine [get_ports clk]\n", (None, "sdc", 2)),
    ("# nothing here\n", (None, "sdc", None))],
    ids=["a number", "two clocks", "the number of the settings", "worked out", "no clock"])
def test_where_the_clock_of_the_next_build_is_written(lab: Lab, text, answer) -> None:
    """A longer period in the settings does nothing while the timing file has its own number."""
    lab.set(asic=ASIC | {"clock": {"port": "clk", "periodNs": 12}})
    lab.file("constraints/cpu.sdc", text)
    clock = timing_check.clock_of(lab.project)
    assert (clock["periodNs"], clock["source"], clock["line"]) == answer
    assert lab.overview()["technology"]["clock"] == clock


@pytest.mark.parametrize("period, said", [
    (10, "100 MHz"), (12.9, "77.52 MHz"), (0.8, "1.25 GHz"), (1, "1 GHz"), (2000, "0.5 MHz"),
    (30_000_000, "0.03333 kHz"), (1_000_000, "1 kHz"), (100_000.1, "0.01 MHz"),
    (1000 / 999.96, "1 GHz"), (1000 / 999.94, "999.9 MHz"),
    (0.1, "10 GHz"), (0.02, "far too fast for any chip here")])
def test_a_clock_is_said_as_a_person_writes_it(period: float, said: str) -> None:
    """It said "0.025 ns (4e+04 MHz)", and "1000 MHz" just below 1 GHz."""
    assert timing_check.speed(period) == said


@pytest.mark.parametrize("period, said", [
    (12.9, "77.5 MHz"), (0.54, "1.85 GHz"), (1000 / 999.96, "999 MHz"), (0.9999, "1 GHz"),
    (1250, "0.8 MHz"), (100_001, "9.99 kHz")])
def test_a_clock_that_a_chip_has_to_keep_is_never_said_too_fast(period: float, said: str) -> None:
    assert timing_check.speed(period, down=True) == said


def test_an_impossible_clock_is_no_number_in_the_estimate(ready: Lab) -> None:
    name = ready.check()
    config = ready.root / f".wafersmith/runs/{name}/design/config.json"
    config.write_text(json.dumps({"CLOCK_PORT": "clk", "CLOCK_PERIOD": 0.025}))
    ready.file(f".wafersmith/runs/{name}/design/constraints/cpu.sdc",
               SDC.replace("10.000", "0.025"))
    detail = ready.overview()["timingCheck"]["detail"]
    assert detail.startswith("Estimate at 0.025 ns (far too fast for any chip here): 6.9 ns too")
    # A clock below 1 MHz was "at least about 1250 ns (0 MHz)".
    ready.build({"nom_ss_100C_1v60": -1240.0})
    slow = timing_check.slow_corner(ready.project, {"id": "asic-flow-03"})
    assert slow["needsMHz"] == 0.8 and "about 1250 ns (0.8 MHz)" in timing_check.slow_choices(slow)
    # And one above 1 GHz was "about 0.54 ns (1851 MHz)".
    said = timing_check.slow_choices(slow | {"needsNs": 0.54})
    assert "at least about 0.54 ns (1.85 GHz), in " in said


def test_the_time_of_a_check_is_the_one_of_the_last_check(ready: Lab) -> None:
    """The page promised seconds; the check of a large design took 7 minutes."""
    row = ready.overview()["timingCheck"]
    assert row["detail"] == "Not run yet. It needs much less time than a chip build."
    ready.check(startedAt=None)
    assert "took" not in ready.overview()["timingCheck"]
    ready.check(startedAt="2026-12-23T08:10:00Z", completedAt="2026-12-23T08:17:10Z")
    assert ready.overview()["timingCheck"]["took"] == "7 min"
    ready.check(startedAt="2026-12-23T08:20:00Z", completedAt="2026-12-23T08:50:00Z",
                runOptions={"toStep": "OpenROAD.STAPostPNR"})
    assert "took" not in ready.overview()["timingCheck"]        # this one was more than a check


def test_the_estimate_says_both_cases_when_both_are_late(ready: Lab) -> None:
    """The card said 5.6 ns and the next step 2.6 ns for one check, without a word on why."""
    ready.check({"nom_tt_025C_1v80": -2.6, "nom_ss_100C_1v60": -5.6})
    row = ready.overview()["timingCheck"]
    assert ("5.6 ns too slow in the worst case (hot and slow, 100 °C, 1.6 V), 2.6 ns too slow in "
            "the typical case.") in row["detail"]
    assert row["judgedCase"] == "typical case"


def slowest(ready: Lab, name: str, slack: float, corner: str = "nom_ss_100C_1v60",
            fan: int = 135) -> None:
    from test_slow_path import FIRST, NETLIST, report

    steps = ready.steps(name)
    ready.file(f"{steps}/06-yosys-synthesis/cpu.nl.v", NETLIST.decode())
    ready.file(f"{steps}/12-openroad-staprepnr/{corner}/max.rpt",
               report(slack, first=FIRST.replace("   135", f"{fan:6d}")))


def test_a_design_that_is_too_slow_gets_its_path_and_one_next_step(ready: Lab) -> None:
    """The card named _361_ and _386_, and nothing that a person could do."""
    slacks = {"nom_tt_025C_1v80": -2.6, "nom_ss_100C_1v60": -5.6}
    name = ready.check(slacks)
    slowest(ready, name, -5.6)
    path = ready.overview()["timingCheck"]["path"]
    assert path["text"].startswith("The slowest path goes from the register one.weight[12] to the "
                                   "register sum[7], through 2 gates in a row. The signal ")
    assert path["next"] == (
        "It would fit a clock of about 15.6 ns (64.1 MHz). Next step: write a slower clock in "
        "constraints/cpu.sdc, line 2, then check again. To keep your clock, put a register into "
        "the middle of this path.")
    assert path["build"] is False
    # The slow signal alone takes more than what is missing: the build repairs it.
    late = {"nom_tt_025C_1v80": -0.2, "nom_ss_100C_1v60": -2.6}
    slowest(ready, name := ready.check(late), -2.6)
    path = ready.overview()["timingCheck"]["path"]
    assert path["build"] and path["next"] == (
        "It would fit a clock of about 12.6 ns (79.3 MHz). Next step: build the chip. With "
        "amplifiers behind the signals that drive many inputs it can be fast enough.")
    slowest(ready, name, -2.6, fan=3)
    assert not ready.overview()["timingCheck"]["path"]["build"]
    # The case that a build is judged by keeps the clock.
    slowest(ready, ready.check(), -6.9)
    path = ready.overview()["timingCheck"]["path"]
    assert path["build"] and path["next"].endswith(
        "Next step: build the chip. The build is judged by the cases that have time to spare here.")
    # The settings name a case that is not timed before the layout.
    name = ready.check()
    ready.file(f"{ready.steps(name)}/resolved.json",
               json.dumps({"TIMING_VIOLATION_CORNERS": ["*nothing*"]}))
    row = ready.overview()["timingCheck"]
    assert row["judgedNs"] is None and row["path"]["build"]
    assert row["path"]["next"].endswith("are timed only after the layout.")
    # Nothing is said of a path of an older design, and no next step to one that is fast enough.
    ready.file("rtl/cpu.v", RTL + "// changed\n")
    assert "path" not in ready.overview()["timingCheck"]
    slowest(ready, ready.check({"nom_ss_100C_1v60": 0.4}), 0.4)
    path = ready.overview()["timingCheck"]["path"]
    assert path["next"] == "" and path["text"].endswith("through 2 gates in a row.")


def test_one_slow_signal_does_not_repair_the_other_late_paths(ready: Lab) -> None:
    """The slowest path is late by a signal with many inputs, and the next one by its logic. The
    card said that the build can make the chip fast enough."""
    from test_slow_path import ENDS, FIRST, report

    late = {"nom_tt_025C_1v80": -1.0, "nom_ss_100C_1v60": -2.6}
    name = ready.check(late)
    slowest(ready, name, -2.6)
    reports = f"{ready.steps(name)}/12-openroad-staprepnr/nom_ss_100C_1v60/max.rpt"
    first, narrow = report(-2.6), FIRST.replace("   135", "     3").replace("_19_", "_48_")
    other = ENDS.replace("_19_", "_48_")
    ready.file(reports, first + report(-2.5, other, narrow) + report(0.3, other, narrow))
    path = ready.overview()["timingCheck"]["path"]
    assert path["build"] is False and path["next"] == (
        "It would fit a clock of about 12.6 ns (79.3 MHz). Next step: write a slower clock in "
        "constraints/cpu.sdc, line 2, then check again. With amplifiers this path can be fast "
        "enough, but not every other late path. Timing paths shows them.")
    # Every late path has such a signal, and one without it has time to spare.
    ready.file(reports, first + report(-1.0) + report(0.3, other, narrow))
    assert ready.overview()["timingCheck"]["path"]["build"]


TWO = ("module cpu(input wclk, input rclk, input rst_n, input d, output reg q);\n  reg r;\n"
       "  always @(posedge wclk or negedge rst_n) if (!rst_n) r <= 0; else r <= d;\n"
       "  always @(posedge rclk) q <= r;\nendmodule\n")


def two_clocks(ready: Lab, sdc: str | None) -> dict:
    ready.file("rtl/cpu.v", TWO)
    asic = ASIC | {"clock": {"port": "wclk", "periodNs": 8}}
    if sdc is None:
        del asic["sdc"]
    else:
        ready.file("constraints/cpu.sdc", sdc)
    ready.set(asic=asic)
    slacks = {"nom_tt_025C_1v80": 5.0}
    ready.timed(f"{ready.steps(ready.check(slacks))}/12-openroad-staprepnr", slacks, GAPS)
    return ready.overview()


def test_the_clock_that_is_missing_is_named_with_its_line(ready: Lab) -> None:
    """It named _352_/CLK and said only that every clock needs a line."""
    said = two_clocks(ready, "create_clock -name wclk -period 8 [get_ports {wclk}]\n")
    row = said["timingCheck"]
    assert row["untimed"] == "rclk has no clock line: 26 registers are not checked."
    assert row["detail"].startswith("rclk has no clock line. 26 registers have no clock (_352_")
    line = "create_clock -name rclk -period 8 [get_ports {rclk}]"
    assert (f"Add this line to constraints/cpu.sdc, with the right period: {line}"
            in row["detail"])
    [point] = [one for one in said["problems"] if one.get("check") == "constraints"]
    assert "rclk has no clock line" in point["message"] and line in point["hint"]
    # Without a file only the clock of the settings has a line.
    row = two_clocks(ready, None)["timingCheck"]
    assert row["untimed"].startswith("rclk has no clock line")
    assert ("The file that it writes has a line for rclk: write the period there and take the # "
            "away." in row["detail"])
    # The file that this command wrote, before a person did this.
    ports = {name: {"direction": "output" if name == "q" else "input", "width": 1}
             for name in ("wclk", "rclk", "rst_n", "d", "q")}
    row = two_clocks(ready, sdc_template("cpu", ports, "wclk", 8,
                                         more_clocks=["rclk"]))["timingCheck"]
    assert row["untimed"].startswith("rclk has no clock line")
    assert ("constraints/cpu.sdc has the line for it already, behind a #. Write the period there "
            "and take the # away." in row["detail"])


def test_a_line_to_copy_is_the_end_of_the_text(ready: Lab) -> None:
    """"... [get_ports {rclk}] Estimate at 10 ns": nobody saw where the command stopped."""
    line = "create_clock -name rclk -period 8 [get_ports {rclk}]"
    said = two_clocks(ready, "create_clock -name wclk -period 8 [get_ports {wclk}]\n")
    detail = said["timingCheck"]["detail"]
    assert detail.endswith("for the other paths: 5.0 ns to spare, without the wires. Add this line "
                           f"to constraints/cpu.sdc, with the right period: {line}")
    assert detail.count("create_clock") == 1
    [point] = [one for one in said["problems"] if one.get("check") == "constraints"]
    assert point["hint"].endswith(line)
    ready.set(asic=ready.descriptor["asic"] | {"tuning": {"SYNTH_STRATEGY": "AREA 0"}})
    row = ready.overview()["timingCheck"]                       # out of date by now
    assert row["state"] == "stale" and row["detail"].endswith(line)
    assert "without the wires. Out of date: settings changed since. Add this line" in row["detail"]
    # Two of them are one line: the file takes it as it is.
    said = two_clocks(ready, "# The clocks are still missing.\n")["timingCheck"]
    both = ("create_clock -name wclk -period 8 [get_ports {wclk}]; "
            "create_clock -name rclk -period 8 [get_ports {rclk}]")
    assert said["detail"].endswith(f"Add this line to constraints/cpu.sdc, with the right periods: "
                                   f"{both}")
    from nanomuckd import timing_file

    assert [one.period for one in timing_file.clock_lines(both)] == [8, 8]
    # Too slow as well: the line is still the end.
    slacks = {"nom_tt_025C_1v80": 1.0, "nom_ss_100C_1v60": -2.0}
    ready.timed(f"{ready.steps(ready.check(slacks))}/12-openroad-staprepnr", slacks, GAPS)
    detail = ready.overview()["timingCheck"]["detail"]
    assert detail.endswith(both) and "A build decides. Add this line" in detail


def test_a_reset_is_never_called_a_clock_without_a_line(ready: Lab) -> None:
    """The button "Use rst_n" had written it into the settings. The card then asked for a clock line
    for it."""
    slacks = {"nom_tt_025C_1v80": 5.0}
    ready.file("rtl/cpu.v", TWO.replace("wclk", "clk"))
    for sdc, missing in (("create_clock -name clk -period 8 [get_ports {clk}]\n", "rclk has"),
                         (None, "clk and rclk have")):
        asic = ASIC | {"clock": {"port": "rst_n", "periodNs": 8}}
        if sdc is None:
            del asic["sdc"]
        else:
            ready.file("constraints/cpu.sdc", sdc)
        ready.set(asic=asic)
        ready.timed(f"{ready.steps(ready.check(slacks))}/12-openroad-staprepnr", slacks, GAPS)
        row = ready.overview()["timingCheck"]
        assert row["detail"].startswith(f"{missing} no clock line. "), row["detail"]
        assert "rst_n" not in row["detail"]


WCLK = "create_clock -name wclk -period 8 [get_ports {wclk}]\n"
RCLK = "create_clock -name rclk -period 3 [get_ports {rclk}]\n"
KEEP = " To keep your clock, put a register into the middle of this path."


@pytest.mark.parametrize("sdc, ends, said", [
    (WCLK + RCLK, ("rclk", "rclk"), "It would fit a clock of about 8.6 ns (116 MHz). Next step: "
     "make the clock rclk slower in constraints/cpu.sdc, line 2, then check again." + KEEP),
    (WCLK + RCLK, ("wclk", "wclk"), "It would fit a clock of about 13.6 ns (73.5 MHz). Next step: "
     "make the clock wclk slower in constraints/cpu.sdc, line 1, then check again." + KEEP),
    # OpenSTA calls a clock without a name like its port.
    (WCLK + "create_clock -period 3 [get_ports rclk]\n", ("rclk", "rclk"),
     "It would fit a clock of about 8.6 ns (116 MHz). Next step: make the clock rclk slower in "
     "constraints/cpu.sdc, line 2, then check again." + KEEP),
    (WCLK.replace("8 ", "$::env(CLOCK_PERIOD) ") + RCLK, ("wclk", "wclk"),
     "It would fit a clock of about 15.6 ns (64.1 MHz). Next step: make the clock wclk slower in "
     "Project settings, Digital ASIC build, then check again." + KEEP),
    (WCLK.replace("8 ", "$::env(CLOCK_PERIOD) ") + RCLK, ("rclk", "rclk"),
     "It would fit a clock of about 8.6 ns (116 MHz). Next step: make the clock rclk slower in "
     "constraints/cpu.sdc, line 2, then check again." + KEEP),
    # Which line makes this clock is not known, and what the numbers mean neither.
    (WCLK + "foreach one {rclk} { create_clock -name $one -period 3 [get_ports $one] }\n",
     ("rclk", "rclk"), "Next step: make the clock rclk slower in constraints/cpu.sdc, then check "
     "again." + KEEP),
    (WCLK + RCLK, ("", ""), "Next step: make the clock of this path slower in constraints/cpu.sdc, "
     "then check again. The file has 2 clocks." + KEEP),
    (WCLK + RCLK, ("wclk", "rclk"), "This path goes from the clock wclk to the clock rclk, so a "
     "slower clock may not help. Next step: look at this crossing. A signal between two clocks "
     "that do not belong together needs a synchronizer, and the timing file has to say that they "
     "are apart (set_clock_groups -asynchronous)."),
])
def test_the_next_step_is_about_the_clock_of_the_slowest_path(ready: Lab, sdc, ends, said) -> None:
    """It named the line of the clock in the settings, also for a path of the other clock: a person
    made that one slower, and nothing got better."""
    from test_slow_path import ENDS

    lines = "".join((line.replace("by clk", f"by {clock}") if clock else line.partition(" (")[0])
                    + "\n" for line, clock in zip(ENDS.splitlines(), ends, strict=True))
    path = late_path(ready, sdc, lines)
    assert path["next"] == said and path["build"] is False


def late_path(ready: Lab, sdc: str, ends: str) -> dict:
    """What the card says of the slowest path of the design with two clocks. ``ends``: its two lines
    in the report."""
    from test_slow_path import FIRST, NETLIST, report

    ready.file("rtl/cpu.v", TWO)
    ready.file("constraints/cpu.sdc", sdc)
    ready.set(asic=ASIC | {"clock": {"port": "wclk", "periodNs": 10}})
    name = ready.check({"nom_tt_025C_1v80": -2.6, "nom_ss_100C_1v60": -5.6})
    steps = ready.steps(name)
    ready.file(f".wafersmith/runs/{name}/design/constraints/cpu.sdc", sdc)
    ready.file(f"{steps}/06-yosys-synthesis/cpu.nl.v", NETLIST.decode())
    ready.file(f"{steps}/12-openroad-staprepnr/nom_ss_100C_1v60/max.rpt",
               report(-5.6, ends, FIRST.replace("   135", "     3")))
    return ready.overview()["timingCheck"]["path"]


FROM_REGISTER = "Startpoint: _19_ (rising edge-triggered flip-flop clocked by rclk)\n"
TO_REGISTER = "Endpoint: _47_ (rising edge-triggered flip-flop clocked by rclk)\n"
FROM_PIN = "Startpoint: d (input port clocked by wclk)\n"
TO_PIN = "Endpoint: q (output port clocked by wclk)\n"
Q_LATE = ("The output q is timed from the clock wclk, but what drives it works with the clock "
          "rclk, so a slower clock may not help. Next step: ")
Q_BOTH = (" If registers of another clock drive q, too, no clock is right for it. In the design, "
          "let one register drive q, and bring the signal of the other clock to it with a "
          "synchronizer.")
SUM_BOTH = Q_BOTH.replace(" q", " sum[3]")


@pytest.mark.parametrize("delays, ends, said", [
    ("set_output_delay -clock wclk -max 2 [get_ports {q}]\n"
     "set_output_delay -clock [get_clocks {wclk}] -min 0 [get_ports q]\n"
     "set_output_delay -clock rclk -add_delay -max 1 [get_ports q]\n", FROM_REGISTER + TO_PIN,
     Q_LATE + "if q belongs to rclk alone, write -clock rclk and the right time for this clock in "
     "constraints/cpu.sdc, lines 3 and 4 (set_output_delay), then check again." + Q_BOTH),
    # One line for several pins: another clock there would be wrong for the others.
    ("set_output_delay -clock wclk 2 \\\n  [get_ports {full q sum[*]}]\n", FROM_REGISTER + TO_PIN,
     Q_LATE + "if q belongs to rclk alone, write line 3 of constraints/cpu.sdc (set_output_delay) "
     "once more below it, for q and every other output of rclk, with -clock rclk and the right "
     "time for this clock, then check again." + Q_BOTH),
    ("set_output_delay 2 -clock wclk [all_outputs]; set_output_delay -min 0 -clock wclk "
     "[all_outputs]\n", FROM_REGISTER + TO_PIN.replace("q ", "sum[3] "), Q_LATE.replace(
         "output q", "output sum[3]") + "if sum[3] belongs to rclk alone, write line 3 of "
     "constraints/cpu.sdc (set_output_delay) once more below it, for sum[3] and every other output "
     "of rclk, with -clock rclk and the right time for this clock, then check again." + SUM_BOTH),
    # A clock without a pin stands for the world outside, and that can be right.
    ("create_clock -name outside -period 8\nset_output_delay -clock outside 2 [get_ports {q}]\n",
     FROM_REGISTER + TO_PIN.replace("wclk", "outside"), Q_LATE.replace("wclk", "outside")
     + "if q belongs to rclk alone, write -clock rclk and the right time for this clock in "
     "constraints/cpu.sdc, line 4 (set_output_delay), then check again." + Q_BOTH),
    # Which line it is stays open: a loop, or a line that names no pin.
    ("foreach one {q full} { set_output_delay 2 -clock wclk [get_ports $one] }\n",
     FROM_REGISTER + TO_PIN, Q_LATE + "if q belongs to rclk alone, give it a set_output_delay line "
     "of its own with -clock rclk and the right time for this clock in constraints/cpu.sdc, then "
     "check again." + Q_BOTH),
    ("set_input_delay 2 -clock wclk [get_ports {d}]\n", FROM_PIN + TO_REGISTER,
     "The input d is timed from the clock wclk, but what takes it works with the clock rclk, so a "
     "slower clock may not help. Next step: if d belongs to rclk alone, write -clock rclk and the "
     "right time for this clock in constraints/cpu.sdc, line 3 (set_input_delay), then check "
     "again. If not, d needs a synchronizer for rclk in the design. When that is there, add the "
     "line set_false_path -from [get_ports {d}] -to [get_clocks {rclk}] to constraints/cpu.sdc, "
     "and check again."),
    # No register between two pins: nobody knows which of them has the wrong clock.
    ("set_input_delay 2 -clock wclk [get_ports {d}]\nset_output_delay 2 -clock rclk [get_ports "
     "{q}]\n", FROM_PIN + TO_PIN.replace("wclk", "rclk"),
     "The input d is timed from the clock wclk and the output q from the clock rclk, with no "
     "register between them, so a slower clock may not help. Next step: if both belong to one "
     "clock, correct -clock and the time in constraints/cpu.sdc, line 3 (set_input_delay) or line "
     "4 (set_output_delay), then check again. If not, d needs a synchronizer for rclk in the "
     "design."),
    # Single bits with lines of their own: only what times this bit is named.
    ("set_output_delay -clock wclk 2 [get_ports {sum[3]}]\n"
     "set_output_delay -clock wclk 2 [get_ports {sum[4]}]\n"
     "set_output_delay -clock wclk 2 [get_ports {sum[13]}]\n",
     FROM_REGISTER + TO_PIN.replace("q ", "sum[3] "), Q_LATE.replace("output q", "output sum[3]")
     + "if sum[3] belongs to rclk alone, write -clock rclk and the right time for this clock in "
     "constraints/cpu.sdc, line 3 (set_output_delay), then check again." + SUM_BOTH),
    ("set_output_delay -clock wclk -max 2 [get_ports {sum[7:2]}]\n"
     "set_output_delay -clock wclk -max 2 [get_ports {sum[2:0] sum[4]}]\n"
     "set_output_delay -clock wclk -min 0 [get_ports sum]\n"
     "set_output_delay -clock wclk -min 0 [get_ports {sum[*]}]\n",
     FROM_REGISTER + TO_PIN.replace("q ", "sum[3] "), Q_LATE.replace("output q", "output sum[3]")
     + "if sum[3] belongs to rclk alone, write lines 3, 5 and 6 of constraints/cpu.sdc "
     "(set_output_delay) once more below them, for sum[3] and every other output of rclk, with "
     "-clock rclk and the right time for this clock, then check again." + SUM_BOTH)],
    ids=["own lines", "together", "all outputs", "no pin", "loop", "input", "two pins", "one bit",
         "range"])
def test_a_pin_that_is_timed_from_another_clock_gets_its_line(ready: Lab, delays, ends, said
                                                              ) -> None:
    """NanoMuck's own timing file times every pin from the first clock. A person was told to put in
    a synchronizer and to take the two clocks apart, which hides such a path."""
    path = late_path(ready, WCLK + RCLK + delays, ends)
    assert path["next"] == said and path["build"] is False


def test_the_timing_file_of_nanomuck_with_a_second_clock(ready: Lab) -> None:
    ports = {name: {"direction": "output" if name == "q" else "input", "width": 1}
             for name in ("wclk", "rclk", "rst_n", "d", "q")}
    sdc = sdc_template("cpu", ports, "wclk", 8, more_clocks=["rclk"]).replace(
        "#   create_clock -name rclk -period <ns>", "create_clock -name rclk -period 3")
    path = late_path(ready, sdc, FROM_REGISTER + TO_PIN)
    first, second = (number for number, line in enumerate(sdc.splitlines(), 1)
                     if line.startswith("set_output_delay"))
    assert "set_clock_groups" not in path["next"]
    # The way out is the same after the first step: also for an output that both clocks drive.
    for mine, other in (("wclk", "rclk"), ("rclk", "wclk")):
        given = "\n".join(line.replace("-clock wclk", f"-clock {mine}")
                          if number in (first, second) else line
                          for number, line in enumerate(sdc.splitlines(), 1)) + "\n"
        path = late_path(ready, given, FROM_REGISTER.replace("rclk", other)
                         + TO_PIN.replace("wclk", mine))
        assert path["next"] == (
            f"The output q is timed from the clock {mine}, but what drives it works with the clock "
            f"{other}, so a slower clock may not help. Next step: if q belongs to {other} alone, "
            f"write -clock {other} and the right time for this clock in constraints/cpu.sdc, lines "
            f"{first} and {second} (set_output_delay), then check again.{Q_BOTH}")


def test_a_reset_for_both_clocks_does_not_go_round_in_a_circle(ready: Lab) -> None:
    """The card said to write -clock rclk, and after that to write -clock wclk in the same lines."""
    ports = {name: {"direction": "output" if name == "q" else "input", "width": 1}
             for name in ("wclk", "rclk", "rst_n", "d", "q")}
    sdc = sdc_template("cpu", ports, "wclk", 8, more_clocks=["rclk"]).replace(
        "#   create_clock -name rclk -period <ns>", "create_clock -name rclk -period 3")
    lines = [number for number, line in enumerate(sdc.splitlines(), 1)
             if line.startswith("set_input_delay") and "rst_n" in line]
    assert len(lines) == 2
    for mine, other in (("wclk", "rclk"), ("rclk", "wclk")):   # the file, and after the first step
        given = "\n".join(line.replace("-clock wclk", f"-clock {mine}") if number in lines else line
                          for number, line in enumerate(sdc.splitlines(), 1)) + "\n"
        path = late_path(ready, given, f"Startpoint: rst_n (input port clocked by {mine})\n"
                         f"Endpoint: _47_ (recovery check against rising-edge clock {other})\n")
        assert path["next"] == (
            f"The input rst_n is timed from the clock {mine}, but what takes it works with the "
            f"clock {other}, so a slower clock may not help. Next step: if rst_n belongs to "
            f"{other} alone, write -clock {other} and the right time for this clock in "
            f"constraints/cpu.sdc, lines {lines[0]} and {lines[1]} (set_input_delay), then check "
            f"again. If not, rst_n needs a synchronizer for {other} in the design. When that is "
            f"there, add the line set_false_path -from [get_ports {{rst_n}}] -to [get_clocks "
            f"{{{other}}}] to constraints/cpu.sdc, and check again.")


@pytest.mark.parametrize("sdc, said", [
    ("# The clocks are still missing.\n",
     "wclk and rclk have no clock line: 26 registers are not checked."),
    ("foreach one {wclk rclk} { create_clock -name $one -period 8 [get_ports $one] }\n",
     "26 registers have no clock. A build will not pass."),
    ("create_clock -name wclk -period 8 [get_ports wclk]\n"
     "create_clock -name rclk -period 9 [get_ports rclk]\n",
     "26 registers have no clock. A build will not pass.")])
def test_only_a_clock_that_is_surely_missing_is_named(ready: Lab, sdc: str, said: str) -> None:
    assert two_clocks(ready, sdc)["timingCheck"]["untimed"] == said
    assert len(said.split()) <= 12


def sized(ready: Lab, gates: float, size: float, pins: int = 40, **asic) -> str:
    """A check that made so many µm² of gates, with the size of the chip in the settings."""
    ready.set(asic=ASIC | {"dieArea": [0, 0, size, size]} | asic)
    name = ready.check({"nom_tt_025C_1v80": 5.0, "nom_ss_100C_1v60": 0.4})
    steps = ready.steps(name)
    config = json.loads((ready.root / f".wafersmith/runs/{name}/design/config.json").read_text())
    ready.file(f".wafersmith/runs/{name}/design/config.json",
               json.dumps(config | {"DIE_AREA": [0, 0, size, size]}))
    ready.file(f"{steps}/resolved.json", json.dumps({
        "DESIGN_NAME": "cpu", "PDK": "sky130A", "STD_CELL_LIBRARY": "sky130_fd_sc_hd",
        "DIE_AREA": [0, 0, size, size]}))
    ready.file(f"{steps}/05-yosys-jsonheader/cpu.h.json", json.dumps({"modules": {
        "low": {"ports": {"x": {"bits": [1] * 9000}}},
        "cpu": {"attributes": {"top": "0" * 31 + "1"}, "ports": {
            "clk": {"direction": "input", "bits": [2]},
            "d": {"direction": "input", "bits": list(range(pins - 1))}}}}}))
    ready.file(f"{steps}/06-yosys-synthesis/state_out.json",
               json.dumps({"metrics": {"design__instance__area": gates}}))
    return name


def test_the_size_of_an_example_is_not_kept_silently_for_a_large_design(ready: Lab) -> None:
    """110,000 µm² of gates and 100 x 100 µm: the build found it out after minutes."""
    sized(ready, 110_490, 100)
    said = ready.overview()
    row = said["timingCheck"]
    assert row["size"]["small"] and row["size"]["text"] == (
        "The gates need about 110,000 µm², and a chip of 100 x 100 µm has room for 6,960 µm² "
        "inside its edge. The wires need room, too, so this may not fit. Make it larger: Size of "
        "the chip, under Digital ASIC build in Project settings. 500 x 500 µm is enough for the "
        "gates of this design.")
    [point] = [one for one in said["problems"] if one.get("useSize")]
    assert (point["source"], point["severity"], point["useSize"]) == ("design", "warning",
                                                                      [500, 500])
    # The size alone changed. The gates and their times are the same: no new check is needed.
    ready.set(asic=ASIC | {"dieArea": [0, 0, 500, 500]})
    said = ready.overview()
    assert said["timingCheck"]["state"] == "passed" and "size" not in said["timingCheck"]
    assert not [one for one in said["problems"] if one.get("useSize")]
    ready.set(asic=ASIC | {"dieArea": [0, 0, 500, 500], "tuning": {"SYNTH_STRATEGY": "AREA 0"}})
    assert ready.overview()["timingCheck"]["state"] == "stale"


def test_the_next_step_of_a_chip_that_is_too_small_is_its_size(ready: Lab) -> None:
    name = sized(ready, 110_490, 100)
    ready.timed(f"{ready.steps(name)}/12-openroad-staprepnr", BEFORE)
    slowest(ready, name, -6.9)
    said = ready.overview()["timingCheck"]["path"]["next"]
    assert "Next step: correct the size of the chip, then build it. The build is judged" in said


def test_a_far_too_large_chip_is_said_with_a_smaller_size(ready: Lab) -> None:
    sized(ready, 4_278, 1000)
    row = ready.overview()["timingCheck"]
    assert row["size"] == {"small": False, "text": (
        "The gates need about 4,280 µm², and a chip of 1000 x 1000 µm has room for 967,000 µm² "
        "inside its edge. Most of it stays empty, and a large chip costs more and takes longer. "
        "Make it smaller: Size of the chip, under Digital ASIC build in Project settings. 120 x "
        "120 µm is enough for the gates of this design.")}
    # An empty chip is no fault: it works.
    assert not [one for one in ready.overview()["problems"] if one.get("useSize")]
    sized(ready, 4_278, 1000, pins=1500)   # they need the edges
    assert "size" not in ready.overview()["timingCheck"]
    for size, gates in ((100, 180), (150, 4_278)):   # both were built and accepted
        sized(ready, gates, size)
        assert "size" not in ready.overview()["timingCheck"]


def test_a_very_fast_clock_gets_a_period_with_two_digits(ready: Lab) -> None:
    assert timing_check._step_up(0.5, -0.031) == 0.54
    assert timing_check._step_up(10.0, -2.9) == 12.9
    assert timing_check.corner_words("nom_ff_n40C_1v95") == "cold and fast, -40 °C, 1.95 V"
    assert timing_check.corner_words("sta") == "sta"
