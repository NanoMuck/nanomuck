"""Every case of a build in one table (nanomuckd/corner_table.py).

The numbers are those of a customer's CPU on SKY130 at 10 ns. The build was accepted: it only fails
for setup in the typical cases, for hold in all nine, and for slew and capacitance in none.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from nanomuckd import build_evidence, corner_table
from nanomuckd.adapters.librelane import LibreLaneAdapter
from nanomuckd.digital import timing_inventory
from nanomuckd.freshness import settings_digest
from nanomuckd.guide import chip_guide
from nanomuckd.overview import overview
from nanomuckd.pipeline import _build_outcome
from nanomuckd.projects import ProjectService

SETUP = {"nom_tt_025C_1v80": 3.4466950269445586, "nom_ss_100C_1v60": -2.5969396257371464,
         "nom_ff_n40C_1v95": 5.890105458977868, "min_tt_025C_1v80": 3.6146420213431503,
         "min_ss_100C_1v60": -2.2325386615750356, "min_ff_n40C_1v95": 5.934318981960985,
         "max_tt_025C_1v80": 3.3057788553356042, "max_ss_100C_1v60": -2.8966723173319475,
         "max_ff_n40C_1v95": 5.782268605367773}
HOLD = {"nom_tt_025C_1v80": 0.18204394063015594, "nom_ss_100C_1v60": 0.38315773860442076,
        "nom_ff_n40C_1v95": 0.12166992757681938, "min_tt_025C_1v80": 0.1885467391139021,
        "min_ss_100C_1v60": 0.3932334569270647, "min_ff_n40C_1v95": 0.12721718483182173,
        "max_tt_025C_1v80": 0.17494062249540618, "max_ss_100C_1v60": 0.3738783832798631,
        "max_ff_n40C_1v95": 0.1149978755881823}
SLEW = {"nom_ss_100C_1v60": 84, "min_ss_100C_1v60": 29, "max_ss_100C_1v60": 94}
CAP = {"nom_ss_100C_1v60": 6, "min_ss_100C_1v60": 2, "max_ss_100C_1v60": 7}
# (pin, limit, measured, slack) of the first two lines in the reports of the slow cases.
WORST_SLEW = {
    "max_ss_100C_1v60": (("_5156_/B1", 1.5, 1.812012, -0.312013),
                         ("_5754_/B1", 1.5, 1.811724, -0.311724)),
    "nom_ss_100C_1v60": (("_5156_/B1", 1.5, 1.754824, -0.254824),),
    "min_ss_100C_1v60": (("_5156_/B1", 1.5, 1.657526, -0.157526),)}
WORST_CAP = {
    "max_ss_100C_1v60": (("_3508_/X", 0.195017, 0.236573, -0.041556),
                         ("_3534_/Y", 0.086070, 0.098140, -0.012070)),
    "nom_ss_100C_1v60": (("_3508_/X", 0.195017, 0.228354, -0.033337),),
    "min_ss_100C_1v60": (("_3508_/X", 0.195017, 0.215731, -0.020714),)}
RESOLVED = {"TIMING_VIOLATION_CORNERS": ["*tt*"], "SETUP_VIOLATION_CORNERS": None,
            "HOLD_VIOLATION_CORNERS": ["*"], "MAX_SLEW_VIOLATION_CORNERS": [""],
            "MAX_CAP_VIOLATION_CORNERS": [""], "MAX_FANOUT_CONSTRAINT": 10,
            "MAX_TRANSITION_CONSTRAINT": 0.75}
SDC = "create_clock -name clk -period 10.000 [get_ports clk]\n"
OPEN = "Warning: There are 2 unconstrained endpoints.\n  dout[0]\n  dout[1]\n"
CLEAN = {"accepted": True, "policy": "", "checks": [
    {"id": "lvs", "label": "LVS", "status": "passed", "required": True, "value": 0,
     "detail": "0 findings."}]}
LINE = "=" * 75
NAME = "asic-01"


def report(slew=(), cap=(), setup_check: str = "") -> str:
    def lines(rows) -> str:
        return "".join(f"{pin:<36}{limit:>12.6f}{value:>12.6f}{slack:>12.6f} (VIOLATED)\n"
                       for pin, limit, value, slack in rows)
    text = f"\n{LINE}\n report_check_types -max_slew -max_cap -max_fanout -violators\n{LINE}\n"
    if slew:
        text += f"\nmax slew\n\nPin    Limit    Slew    Slack\n{'-' * 72}\n{lines(slew)}"
    if cap:
        text += f"\nmax capacitance\n\nPin    Limit    Cap    Slack\n{'-' * 72}\n{lines(cap)}"
    return (f"{text}\n{LINE}\nmax slew violation count {len(slew)}\n{LINE}\n\n{LINE}\n"
            f"check_setup -verbose -unconstrained_endpoints\n{LINE}\n{setup_check}")


def numbers(setup=SETUP, hold=HOLD, slew=SLEW, cap=CAP) -> dict:
    """The metrics as the timing step leaves them. The number without a case is the worst one."""
    found: dict = {"timing__setup__ws": min(setup.values()), "timing__hold__ws": min(hold.values()),
                   "design__max_slew_violation__count": max(slew.values(), default=0),
                   "design__max_cap_violation__count": max(cap.values(), default=0)}
    for corner in setup:
        found |= {f"timing__setup__ws__corner:{corner}": setup[corner],
                  f"timing__hold__ws__corner:{corner}": hold[corner],
                  f"design__max_slew_violation__count__corner:{corner}": slew.get(corner, 0),
                  f"design__max_cap_violation__count__corner:{corner}": cap.get(corner, 0),
                  f"design__max_fanout_violation__count__corner:{corner}": 0}
    return found


class Build:
    """A project with one run, written piece by piece as LibreLane leaves it."""

    def __init__(self, folder: Path) -> None:
        self.root = folder / "cpu"
        self.service = ProjectService()
        self.run = self.root / f".wafersmith/runs/{NAME}/design/runs/{NAME}"
        self.write(self.root / "cpu.v", "module cpu(input clk, input d, output reg q);\n"
                   "  always @(posedge clk) q <= d;\nendmodule\n")
        self.write(self.root / "cpu.nanomuck", {
            "schemaVersion": 1, "name": "cpu", "design": {
                "top": "cpu", "sources": ["cpu.v"], "testbenches": []},
            "asic": {"flow": "librelane", "pdk": "sky130A", "scl": "sky130_fd_sc_hd",
                     "clock": {"port": "clk", "periodNs": 10}}})
        self.write(self.run.parents[1] / "constraints/cpu.sdc", SDC)
        self.write(self.run.parents[1] / "config.json", {
            "CLOCK_PERIOD": 10, "SIGNOFF_SDC_FILE": "dir::constraints/cpu.sdc"})

    @staticmethod
    def write(path: Path, content) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content if isinstance(content, str) else json.dumps(content),
                        encoding="utf-8", newline="\n")

    @property
    def project(self):
        return self.service.open(str(self.root / "cpu.nanomuck"))

    def job(self, **more) -> dict:
        project = self.project
        job = {"id": NAME, "kind": "asic_flow", "status": "succeeded", "stage": "gds",
               "projectRoot": project.root, "createdAt": "2026-12-23T08:00:00Z",
               "completedAt": "2026-12-23T08:30:00Z", "buildEvidence": CLEAN,
               "inputFingerprint": self.service.input_fingerprint(project),
               "settingsDigest": settings_digest(project.descriptor, "asic_flow"), **more}
        self.write(self.root / f".wafersmith/runs/{NAME}/job.json", job)
        return job

    def step(self, name: str = "55-openroad-stapostpnr", metrics: dict | None = None,
             endpoints: str = "", corners=tuple(SETUP)) -> Path:
        step = self.run / name
        self.write(step / "state_out.json", {"metrics": numbers() if metrics is None else metrics})
        self.write(step / "COMMANDS", "sta\n")
        for corner in corners:
            for kind, slacks in (("max", SETUP), ("min", HOLD)):
                self.write(step / corner / f"{kind}.rpt", "Startpoint: pc[2]\nEndpoint: acc[7]\n"
                           f"   {slacks[corner]:.6f}   slack (MET)\n")
            self.write(step / corner / "checks.rpt", report(
                WORST_SLEW.get(corner, ()), WORST_CAP.get(corner, ()), endpoints))
        return step

    def finish(self, resolved: dict = RESOLVED, metrics: dict | None = None) -> None:
        self.write(self.run / "resolved.json", resolved)
        self.write(self.run / "final/metrics.json", numbers() if metrics is None else metrics)
        for number, name in ((72, "setupviolations"), (73, "holdviolations"),
                             (74, "maxslewviolations"), (75, "maxcapviolations")):
            self.write(self.run / f"{number}-checker-{name}" / "state_out.json", {})

    def corners(self, part: str = "build") -> dict:
        answer = timing_inventory(self.project, self.service)
        return (answer if part == "build" else answer["check"])["corners"]


@pytest.fixture
def cpu(tmp_path: Path) -> Build:
    build = Build(tmp_path)
    build.job()
    build.step()
    build.finish()
    return build


def where(table: dict, check: str) -> list[str]:
    return sorted(row["corner"] for row in table["rows"] if row[check]["enforced"])


def test_the_table_says_in_which_cases_a_build_can_fail(cpu: Build) -> None:
    table = cpu.corners()
    assert len(table["rows"]) == 9
    assert where(table, "setup") == ["max_tt_025C_1v80", "min_tt_025C_1v80", "nom_tt_025C_1v80"]
    assert len(where(table, "hold")) == 9
    # [""] in the settings means nowhere. It does not fall back to the cases of the timing.
    assert where(table, "slew") == where(table, "cap") == where(table, "fanout") == []
    assert {row["slew"]["enforced"] for row in table["rows"]} == {False}


def test_a_row_has_the_measured_value_beside_its_limit(cpu: Build) -> None:
    worst = cpu.corners()["rows"][0]                   # the case that misses the clock most
    assert worst["corner"] == "max_ss_100C_1v60"
    assert worst["setup"] == {"slackNs": pytest.approx(-2.8966723), "noPath": False,
                              "enforced": False}
    # The limit is that of the pin, as it stands in the report. The settings have 0.75.
    assert worst["slew"] == {"count": 94, "value": 1.812012, "limit": 1.5, "slack": -0.312013,
                             "pin": "_5156_/B1", "enforced": False}
    assert worst["cap"] == {"count": 7, "value": 0.236573, "limit": 0.195017, "slack": -0.041556,
                            "pin": "_3508_/X", "enforced": False}
    assert worst["hold"]["slackNs"] == pytest.approx(0.3738784) and worst["hold"]["enforced"]


def test_a_value_that_no_tool_wrote_is_not_made_up(cpu: Build) -> None:
    good = next(row for row in cpu.corners()["rows"] if row["corner"] == "max_ff_n40C_1v95")
    # The report lists a pin only when it breaks its limit.
    assert good["slew"] == {"count": 0, "value": None, "limit": None, "slack": None, "pin": None,
                            "enforced": False}
    step = cpu.step(metrics={key: value for key, value in numbers().items()
                             if "max_ff" not in key})
    (step / "max_ff_n40C_1v95" / "checks.rpt").unlink()
    table = cpu.corners()
    gone = next(row for row in table["rows"] if row["corner"] == "max_ff_n40C_1v95")
    assert gone["slew"]["count"] is None and gone["cap"]["count"] is None
    assert gone["setup"]["slackNs"] is None and gone["setup"]["noPath"] is False
    assert table["rows"][-1] is gone                    # what is not known is never the best
    assert gone["unconstrained"] is None and table["unconstrained"] is None


def test_a_report_without_the_check_of_the_paths_claims_nothing(cpu: Build) -> None:
    assert cpu.corners()["unconstrained"] == 0
    path = cpu.run / "55-openroad-stapostpnr" / "nom_tt_025C_1v80" / "checks.rpt"
    cpu.write(path, path.read_text(encoding="utf-8").split("check_setup")[0])
    assert cpu.corners()["unconstrained"] is None


def test_a_case_without_a_path_is_not_a_good_one(cpu: Build) -> None:
    cpu.step(metrics=numbers(setup=SETUP | {"nom_ff_n40C_1v95": 1e39}))
    row = next(row for row in cpu.corners()["rows"] if row["corner"] == "nom_ff_n40C_1v95")
    assert row["setup"]["slackNs"] is None and row["setup"]["noPath"] is True


def test_a_fanout_of_zero_without_a_limit_says_nothing(cpu: Build) -> None:
    """The project's own timing file replaces that of the tools, and its limits with it."""
    assert cpu.corners()["fanoutLimit"] is False
    sdc = cpu.run.parents[1] / "constraints/cpu.sdc"
    cpu.write(sdc, SDC + "set_max_fanout 10 [current_design]\n")
    assert cpu.corners()["fanoutLimit"] is True
    cpu.write(sdc, SDC + "# set_max_fanout 10\n")
    assert cpu.corners()["fanoutLimit"] is False
    cpu.write(cpu.run.parents[1] / "config.json", {"CLOCK_PERIOD": 10})  # the file of the tools
    assert cpu.corners()["fanoutLimit"] is True
    (cpu.run.parents[1] / "config.json").unlink()
    assert cpu.corners()["fanoutLimit"] is None


@pytest.mark.parametrize("slew, timing, enforced", [
    ([""], ["*tt*"], 0), (None, ["*tt*"], 3), ([], ["*tt*"], 3), (["*"], ["*tt*"], 9),
    (["", "*ss*"], ["*tt*"], 3), (["*", "!*ss*"], ["*tt*"], 6), (None, None, None)],
    ids=["nowhere", "not set", "an empty list", "everywhere", "one of two", "all but", "unknown"])
def test_the_cases_are_read_as_the_checker_of_librelane_reads_them(
        cpu: Build, slew, timing, enforced) -> None:
    """TimingViolations.get_corner_wildcards and common.Filter of LibreLane 3.0.14."""
    cpu.finish(RESOLVED | {"MAX_SLEW_VIOLATION_CORNERS": slew, "TIMING_VIOLATION_CORNERS": timing})
    found = [row["slew"]["enforced"] for row in cpu.corners()["rows"]]
    assert (None if set(found) == {None} else sum(found)) == enforced


@pytest.mark.parametrize("changed, said", [
    ({}, []), ({"SETUP_VIOLATION_CORNERS": ["*ss*", "!*max*"]},
               [("setup", "SETUP_VIOLATION_CORNERS", ["!*max*"], False)]),
    ({"SETUP_VIOLATION_CORNERS": ["*zz*"]}, [("setup", "SETUP_VIOLATION_CORNERS", ["*zz*"], True)]),
    ({"SETUP_VIOLATION_CORNERS": []}, [("setup", "SETUP_VIOLATION_CORNERS", [], True)]),
    ({"HOLD_VIOLATION_CORNERS": [""]}, [("hold", "HOLD_VIOLATION_CORNERS", [], True)]),
    ({"SETUP_VIOLATION_CORNERS": ["*tt*", "*zz*"]},
     [("setup", "SETUP_VIOLATION_CORNERS", ["*zz*"], False)]),
    ({"MAX_SLEW_VIOLATION_CORNERS": ["*zz*"]},
     [("slew", "MAX_SLEW_VIOLATION_CORNERS", ["*zz*"], False)]),
    ({"MAX_SLEW_VIOLATION_CORNERS": []}, []),                     # then the cases of the timing
    ({"TIMING_VIOLATION_CORNERS": ["*zz*"], "MAX_CAP_VIOLATION_CORNERS": None},
     [("setup", "TIMING_VIOLATION_CORNERS", ["*zz*"], True),
      ("cap", "TIMING_VIOLATION_CORNERS", ["*zz*"], False)]),
    ({"MAX_SLEW_VIOLATION_CORNERS": ["", "!*ss*"]},
     [("slew", "MAX_SLEW_VIOLATION_CORNERS", ["!*ss*"], False)])],
    ids=["as it is", "all but some", "setup nowhere", "setup empty", "hold on purpose",
         "one of two", "slew nowhere", "slew empty", "the general setting", "only takes out"])
def test_a_setting_that_names_no_case_is_told(cpu: Build, changed: dict, said: list) -> None:
    """The checker of LibreLane 3.0.14 ends a build when one pattern fits no case ("did not match
    any corners"). It says the same of every name with "!" in front: its filter gives them back
    without the "!", so none is ever found again (also in 3.1.0rc1). Without a case for setup or
    hold the evidence is missing, which blocks."""
    cpu.finish(RESOLVED | changed)
    table = cpu.corners()
    assert [(one["check"], one["setting"], one["names"], one["unchecked"])
            for one in table["noCase"]] == said
    for kind in ("setup", "hold"):                # the same as the evidence says in its own words
        judged_there = build_evidence.judge_corners(numbers(), RESOLVED | changed, kind).checked
        assert (not judged_there) == ((kind, True) in [(one[0], one[3]) for one in said])


def test_before_the_layout_a_case_that_comes_later_is_not_called_missing(tmp_path: Path) -> None:
    cpu = Build(tmp_path)
    cpu.job(stage="partial", runOptions={"toStep": "OpenROAD.STAPrePNR"}, buildEvidence=None)
    settings = RESOLVED | {"SETUP_VIOLATION_CORNERS": ["max_ss*"]}
    cpu.write(cpu.run / "resolved.json", settings | {"STA_CORNERS": list(SETUP)})
    nom = [name for name in SETUP if name.startswith("nom")]
    step = cpu.step("12-openroad-staprepnr", corners=nom, metrics=numbers(
        *({name: slacks[name] for name in nom} for slacks in (SETUP, HOLD))))
    assert cpu.corners("check")["noCase"] == []
    cpu.write(cpu.run / "resolved.json", settings)                # an older record without the list
    assert cpu.corners("check")["noCase"] == []
    cpu.write(cpu.run / "resolved.json", RESOLVED | {
        "SETUP_VIOLATION_CORNERS": ["*zz*"], "STA_CORNERS": list(SETUP)})
    assert [one["check"] for one in cpu.corners("check")["noCase"]] == ["setup"]
    assert step.is_dir()


def test_without_any_slack_nothing_is_said_about_what_counts(cpu: Build) -> None:
    cpu.step(metrics={key: value for key, value in numbers().items() if "setup" not in key})
    table = cpu.corners()
    assert {row["setup"]["enforced"] for row in table["rows"]} == {None} and table["noCase"] == []


def test_a_checker_that_did_not_run_enforces_nothing(cpu: Build) -> None:
    cpu.finish(RESOLVED | {"MAX_SLEW_VIOLATION_CORNERS": ["*"], "MAX_CAP_VIOLATION_CORNERS": ["*"]})
    (cpu.run / "74-checker-maxslewviolations" / "state_out.json").unlink()
    (cpu.run / "74-checker-maxslewviolations").rmdir()
    table = cpu.corners()
    assert where(table, "slew") == [] and len(where(table, "cap")) == 9


def test_without_the_settings_of_the_run_nothing_is_claimed(cpu: Build) -> None:
    (cpu.run / "resolved.json").unlink()
    row = cpu.corners()["rows"][0]
    checks = ("setup", "hold", "slew", "cap", "fanout")
    assert {row[check]["enforced"] for check in checks} == {None}


def test_a_build_that_failed_after_the_timing_has_its_table(cpu: Build) -> None:
    (cpu.run / "final/metrics.json").unlink()
    cpu.job(status="failed", error="LibreLane exited with code 2", buildEvidence=None)
    table = cpu.corners()
    assert len(table["rows"]) == 9 and len(where(table, "setup")) == 3


def test_the_check_before_the_layout_has_its_three_cases(tmp_path: Path) -> None:
    cpu = Build(tmp_path)
    cpu.job(stage="partial", runOptions={"toStep": "OpenROAD.STAPrePNR"}, buildEvidence=None)
    cpu.write(cpu.run / "resolved.json", RESOLVED)
    cpu.step("12-openroad-staprepnr", corners=[name for name in SETUP if name.startswith("nom")],
             endpoints=OPEN)
    table = cpu.corners("check")
    # The numbers of the other six stand in the metrics here, but this step has not looked at them.
    assert [row["corner"] for row in table["rows"]] == [
        "nom_ss_100C_1v60", "nom_tt_025C_1v80", "nom_ff_n40C_1v95"]
    assert where(table, "setup") == ["nom_tt_025C_1v80"]
    assert table["unconstrained"] == 2


def test_a_fanout_one_above_its_limit_has_its_value(cpu: Build) -> None:
    """OpenSTA leaves the column with the slack empty then; a row of a real build."""
    path = cpu.run / "55-openroad-stapostpnr" / "max_ss_100C_1v60" / "checks.rpt"
    row = "fanout335/X                              10     11        (VIOLATED)\n"
    cpu.write(path, path.read_text(encoding="utf-8").replace(
        "\nmax capacitance\n", f"\nmax fanout\n\nPin   Limit Fanout  Slack\n{'-' * 72}\n{row}"
        "\nmax capacitance\n"))
    fanout = cpu.corners()["rows"][0]["fanout"]
    assert (fanout["pin"], fanout["value"], fanout["limit"], fanout["slack"]) == (
        "fanout335/X", 11, 10, -1)
    assert cpu.corners()["rows"][0]["cap"]["pin"] == "_3508_/X"   # the next part is still read


def test_the_worst_pin_of_a_case_is_one_of_the_core(cpu: Build) -> None:
    """A chip with pads, both kinds over the limit: names and values of a real one."""
    pads = (("dout7_pad", 0.75, 2.424309, -1.674309), ("pad_dout7/PAD", 0.75, 2.424309, -1.674309))
    slow, fast = ("max_ss_100C_1v60", "max_ff_n40C_1v95")
    step = cpu.run / "55-openroad-stapostpnr"
    cpu.write(step / slow / "checks.rpt", report((*pads, *WORST_SLEW[slow]), pads[1:]))
    cpu.write(step / fast / "checks.rpt", report(pads))
    cpu.write(step / "state_out.json", {"metrics": numbers(
        slew=SLEW | {slow: 4, fast: 2}, cap=CAP | {slow: 1})})
    row = cpu.corners()["rows"][0]
    assert row["slew"]["pin"] == "dout7_pad" and "pads" not in row["slew"]   # no ring is known
    cpu.finish(RESOLVED | {"PAD_SOUTH": ["pad_dout7", "bidir\\[1\\].pad"], "PAD_NORTH": None})
    rows = {row["corner"]: row for row in cpu.corners()["rows"]}
    assert rows[slow]["slew"] == {"count": 4, "value": 1.812012, "limit": 1.5, "slack": -0.312013,
                                  "pin": "_5156_/B1", "pads": 2, "enforced": False}
    # Where only pads are over it, the worst of them is shown, and the number says what it is.
    assert (rows[slow]["cap"]["pin"], rows[slow]["cap"]["pads"]) == ("pad_dout7/PAD", 1)
    assert (rows[fast]["slew"]["pin"], rows[fast]["slew"]["pads"]) == ("dout7_pad", 2)
    assert "pads" not in rows["nom_ss_100C_1v60"]["slew"]


def test_a_report_outside_the_run_is_not_read(cpu: Build, tmp_path: Path) -> None:
    cpu.write(tmp_path / "other" / "checks.rpt", report(WORST_SLEW["max_ss_100C_1v60"]))
    row = cpu.run / "55-openroad-stapostpnr" / "max_ss_100C_1v60" / "checks.rpt"
    row.unlink()
    try:
        row.symlink_to(tmp_path / "other" / "checks.rpt")
    except OSError:
        pytest.skip("links need a right that this account does not have")
    assert cpu.corners()["rows"][0]["slew"]["value"] is None


# ---- the word for a finished build ----------------------------------------------------------


def judged(cpu: Build, tmp_path: Path, **more) -> dict:
    """The evidence as the service itself writes it for this run."""
    for spec in build_evidence.SPECS:
        if spec.id not in {"max_slew", "max_cap"}:
            step = cpu.run / f"60-{spec.step}"
            cpu.write(step / "state_out.json", {"metrics": numbers() | {spec.metric: 0}})
            cpu.write(step / "state_in.json", {"metrics": numbers()})
            cpu.write(step / "COMMANDS", "tool\n")
    cpu.finish(metrics=numbers() | {spec.metric: 0 for spec in build_evidence.SPECS
                                    if spec.id not in {"max_slew", "max_cap"}})
    electrical = LibreLaneAdapter._electrical_checks(cpu.run, None, **more)
    return build_evidence.evaluate(cpu.run, extra=electrical).model_dump()


def test_what_an_accepted_build_missed_comes_from_its_own_checks(cpu: Build, tmp_path) -> None:
    """Written against the evidence that the service makes, so that another sentence there is
    noticed here."""
    evidence = judged(cpu, tmp_path)
    assert evidence["accepted"], [c for c in evidence["checks"] if c["status"] in
                                  {"failed", "missing"}]
    found = corner_table.missed({"kind": "asic_flow", "status": "succeeded",
                                 "buildEvidence": evidence})
    # This test holds two lines of the slew report; the build itself had 94 pins.
    assert found == {"setupNs": -2.897, "holdNs": None, "slewPins": 2, "capPins": 2}


def test_pads_that_the_limit_is_not_made_for_are_no_miss(cpu: Build, tmp_path) -> None:
    evidence = judged(cpu, tmp_path, is_pad=lambda pin: True)
    evidence["checks"] = [check for check in evidence["checks"] if check["id"] != "setup"]
    assert corner_table.missed({"status": "succeeded", "buildEvidence": evidence}) is None
    cpu.job(buildEvidence=evidence)
    assert cpu.corners()["pads"] == ["slew", "cap"]


def test_pins_of_pads_are_not_counted_beside_those_of_the_core(cpu: Build, tmp_path) -> None:
    pads = {"_5156_/B1", "_3508_/X"}
    evidence = judged(cpu, tmp_path, is_pad=pads.__contains__)
    values = {check["id"]: check["value"] for check in evidence["checks"]}
    assert (values["max_slew"], values["max_cap"]) == (2, 2)      # both kinds, one of each
    found = corner_table.missed({"status": "succeeded", "buildEvidence": evidence})
    assert (found["slewPins"], found["capPins"]) == (1, 1)
    assert corner_table.missed_said(found) == (
        "setup 2.9 ns too late, slew over the limit at 1 pin, capacitance over the limit at 1 pin")


@pytest.mark.parametrize("detail", [
    "1602 core pin(s) exceed the limit at 9 corner(s); worst _6659_/C1 2.25 ns; 68 pad-ring "
    "pin(s) (bond pads with the off-chip load, ring AMUXBUS) exceed core standard-cell limits, "
    "which do not apply there; worst pad_dout7/PAD 2.42 ns.",
    "1600 pins on 192 wires are over the limit. The worst: _3104_: the cell or4_2 drives 19 "
    "inputs; 2.25 ns, and 0.75 ns is allowed (hot and slow, 100 °C, 1.6 V). 2 more pins are over "
    "it, and the netlist does not name their wires; 68 pad-ring pin(s) (bond pads) exceed core "
    "standard-cell limits."], ids=["the words before", "by wires"])
def test_the_core_pins_of_a_saved_chip_are_known_from_its_words(detail: str) -> None:
    """The finished chip with pads (asic-5362d6b03bff): 1670 pins, 1602 of them in the core."""
    check = {"id": "max_slew", "status": "review", "value": 1670.0, "detail": detail}
    found = corner_table.missed({"status": "succeeded", "buildEvidence": {
        "accepted": True, "checks": [check]}})
    assert found is not None and found["slewPins"] == 1602


SETUP_CHECK = {"id": "setup", "label": "Setup timing", "status": "review", "required": True,
               "value": 3.306, "detail": "Met at the checked corners, *tt* (worst 3.306 ns); 3 "
               "unchecked corner(s) violate, worst -2.897 ns at max_ss_100C_1v60."}
MISSED = {"accepted": True, "policy": "", "checks": [
    *CLEAN["checks"],
    {"id": "max_slew", "label": "Max slew", "status": "review", "required": False, "value": 94.0,
     "detail": "94 core pin(s) exceed the limit at 3 corner(s)."},
    {"id": "max_cap", "label": "Max capacitance", "status": "review", "required": False,
     "value": 7.0, "detail": "7 core pin(s) exceed the limit at 3 corner(s)."}, SETUP_CHECK]}


@pytest.mark.parametrize("job", [
    {"status": "succeeded", "buildEvidence": CLEAN},
    {"status": "failed", "buildEvidence": MISSED},
    {"status": "succeeded", "buildEvidence": MISSED | {"accepted": False}},
    {"status": "succeeded", "buildEvidence": None}, {"status": "succeeded"},
    {"status": "succeeded", "buildEvidence": {"accepted": True, "checks": [
        {"id": "setup", "status": "review",
         "detail": "This design has no registers, so there is no path to time."}]}}],
    ids=["clean", "failed", "not accepted", "no evidence", "nothing", "no registers"])
def test_other_builds_keep_their_word(job: dict) -> None:
    assert corner_table.missed(job) is None


def test_the_journey_says_completed_and_the_three_numbers(cpu: Build) -> None:
    cpu.job(buildEvidence=MISSED)
    said = overview(cpu.project, cpu.service)
    row = next(row for row in said["results"] if row["kind"] == "asic_flow")
    assert row["state"] == "review"                     # what counts is not changed
    assert row["detail"].startswith(
        "Build completed. Enforced checks passed. 3 items to review: Max slew (94 pins), "
        "Max capacitance (7 pins), Setup timing (2.9 ns too late).")
    assert "Accepted" not in row["detail"]
    run = said["runs"][0]
    assert run["accepted"] is True and run["missed"] is True


def test_every_item_that_is_counted_is_named(cpu: Build) -> None:
    """"5 items to review" named four of them."""
    def said(count: int) -> str:
        more = [{"id": f"more{number}", "label": f"Check {number}", "status": "review",
                 "required": False, "detail": ""} for number in range(4, count + 1)]
        cpu.job(buildEvidence=MISSED | {"checks": [*MISSED["checks"], *more]})
        return next(row for row in overview(cpu.project, cpu.service)["results"]
                    if row["kind"] == "asic_flow")["detail"]

    assert "5 items to review: Max slew (94 pins), " in said(5)
    assert "Setup timing (2.9 ns too late), Check 4, Check 5." in said(5)
    assert "Setup timing (2.9 ns too late), Check 4 and 3 more." in said(7)


def test_a_clean_build_is_still_accepted(cpu: Build) -> None:
    cpu.step(metrics=numbers(setup={name: 1.0 for name in SETUP}, slew={}, cap={}))
    cpu.finish(metrics=numbers(setup={name: 1.0 for name in SETUP}, slew={}, cap={}))
    said = overview(cpu.project, cpu.service)
    row = next(row for row in said["results"] if row["kind"] == "asic_flow")
    assert row["detail"] == "Accepted. 1 check passed." and row["state"] == "passed"
    assert "missed" not in said["runs"][0]
    assert "Build accepted on the current design" in chip_guide(
        cpu.project, cpu.service)["stages"][4]["detail"]


def test_a_finding_that_somebody_accepted_is_still_not_called_accepted(cpu: Build) -> None:
    cpu.job(buildEvidence=MISSED)
    path = cpu.root / "cpu.nanomuck"
    cpu.write(path, json.loads(path.read_text(encoding="utf-8")) | {"waivers": [
        {"job": NAME, "check": check, "reason": "Only used at room temperature.", "author": "A",
         "date": "2026-12-23"} for check in ("max_slew", "max_cap", "setup")]})
    row = next(row for row in overview(cpu.project, cpu.service)["results"]
               if row["kind"] == "asic_flow")
    assert "Build completed. 1 check passed, 3 accepted by you." in row["detail"]


def test_the_guide_and_the_pipeline_say_the_same(cpu: Build) -> None:
    cpu.job(buildEvidence=MISSED)
    stage = chip_guide(cpu.project, cpu.service)["stages"][4]
    assert stage["status"] == "done"
    assert stage["detail"].startswith(
        "Build completed on the current design and settings. Enforced checks passed. 3 items to "
        "review: Max slew, Max capacitance, Setup timing.")
    outcome = _build_outcome(cpu.job(buildEvidence=MISSED), "succeeded", None)
    assert (outcome["state"], outcome["missed"]) == ("review", True)
    assert outcome["detail"] == (
        "Build completed: every enforced check recorded a passing result. Missed in cases that are "
        "only analysed: setup 2.9 ns too late, slew over the limit at 94 pins, capacitance over "
        "the limit at 7 pins. 3 items need your review.")
