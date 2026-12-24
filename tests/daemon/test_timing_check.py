"""The way of a person's own CPU from a file to a chip, and what its clock says on the way.

The numbers are those of a real build of a small processor on SKY130 at 10 ns: before the layout the
slow corner was 6.9 ns late, in the finished chip 2.9 ns, and the build was accepted.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd import timing_check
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
    for said in ("Choose one of three", "at least about 12.9 ns (77 MHz), in constraints/cpu.sdc, "
                 "line 2. The new build can need more", "this build had SYNTH_STRATEGY DELAY 0",
                 "Timing paths"):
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


def test_a_very_fast_clock_gets_a_period_with_two_digits(ready: Lab) -> None:
    assert timing_check._step_up(0.5, -0.031) == 0.54
    assert timing_check._step_up(10.0, -2.9) == 12.9
    assert timing_check.corner_words("nom_ff_n40C_1v95") == "cold and fast, -40 °C, 1.95 V"
    assert timing_check.corner_words("sta") == "sta"
