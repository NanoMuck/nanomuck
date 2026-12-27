"""One answer per report: what a run that ended well really says."""

import hashlib
import json
import os
from pathlib import Path

import pytest
from nanomuckd import run_verdict
from nanomuckd.run_verdict import current_run, verdict


def saved(root: Path, name: str, kind: str, job_id: str, report) -> dict:
    folder = root / ".wafersmith" / "runs" / job_id
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text(report if isinstance(report, str) else json.dumps(report),
                               encoding="utf-8")
    return {"id": job_id, "kind": kind, "status": "succeeded"}


def warning(line: int) -> dict:
    return {"severity": "warning", "code": "UNUSED", "path": "src/a.sv", "line": line,
            "column": 1, "message": f"Signal is not used: 's{line}'"}


def limits(good: int, bad: int = 0, skipped: tuple = ()) -> dict:
    return {"analysis": "dc", "skipped": list(skipped),
            "checks": [{"name": "x", "passed": True}] * good
            + [{"name": "y", "passed": False}] * bad}


CDC = {"crossings": [], "resets": [], "configurationFindings": [], "unsupportedCells": [],
       "resetSynchronizerCandidates": [], "items": []}
FRAMES = {"diagnostics": [], "blockFrames": {"files": ["layout/vref.v"], "blocks": ["vref"],
                                             "count": 9}}
ONE = [{"cell": "r1", "kind": "ARST", "bits": [7]}, {"cell": "r2", "kind": "ARST", "bits": [7]},
       {"cell": "r3", "kind": "SRST", "bits": [9]}]
SYNC = [{"firstStage": "s1", "secondStage": "s2", "releaseBits": [7]}]


@pytest.mark.parametrize(("name", "kind", "job_id", "report", "state", "checked", "detail"), [
    ("rtl-lint.json", "rtl_lint", "lint-1", {"diagnostics": []}, "passed", True,
     "RTL lint passed: no warnings."),
    ("rtl-lint.json", "rtl_lint", "lint-1", {"diagnostics": [warning(3)]}, "review", True,
     "RTL lint found 1 warning. It stands in Problems."),
    ("rtl-lint.json", "rtl_lint", "lint-1", FRAMES, "passed", True,
     "RTL lint passed: no warnings. 9 remarks about the empty frame of vref are not counted."),
    ("checks.json", "analog_simulation", "spice-1", limits(5), "passed", True,
     "5 of 5 limits passed."),
    ("checks.json", "rc_transient", "rc-1", limits(4, skipped=("a",)), "passed", True,
     "4 of 4 limits passed. 1 limit belongs to another kind of analysis and was not checked."),
    ("checks.json", "post_layout_simulation", "pex-1", limits(0, skipped=("a", "b")), "passed",
     False, "The simulation finished. Its 2 limits belong to another kind of analysis, so nothing "
            "was checked."),
    ("monte-carlo.json", "monte_carlo", "mc-1", {"samples": 50, "passed": 50}, "passed", True,
     "50 of 50 samples inside the limits."),
    ("monte-carlo.json", "monte_carlo", "mc-1", {"samples": 50, "passed": 43}, "review", True,
     "43 of 50 samples inside the limits."),
    ("monte-carlo.json", "monte_carlo", "mc-1",
     {"samples": 5, "passed": 5, "noSpread": "All 5 samples gave exactly the same values."},
     "passed", False, "All 5 samples gave exactly the same values."),
    ("monte-carlo.json", "monte_carlo", "mc-1",
     {"samples": 60, "passed": 60, "summary": {"offset": {"limits": {
         "minimum": None, "maximum": None}}}}, "passed", False,
     "60 samples measured. No limits are set, so nothing was checked."),
    ("monte-carlo.json", "monte_carlo", "mc-1",
     {"samples": 60, "passed": 60, "summary": {
         "offset": {"limits": {"minimum": None, "maximum": None}},
         "delay": {"limits": {"minimum": None, "maximum": 0}}}}, "passed", True,
     "60 of 60 samples inside the limits."),
    ("monte-carlo.json", "monte_carlo", "mc-1",
     {"samples": 60, "passed": 60, "summary": {"offset": {"mean": 1}}}, "passed", True,
     "60 of 60 samples inside the limits."),
    ("simulation-report.json", "simulation", "sim-1",
     {"lastLine": "42 checks, 0 wrong", "frames": ["vref is an empty frame in this simulation."]},
     "passed", True, "RTL simulation passed. Last line of the test: 42 checks, 0 wrong. vref is an "
                     "empty frame in this simulation."),
    ("formal-report.json", "digital_verification", "formal-1", {"passed": True}, "passed", True,
     "The formal check passed."),
    ("equivalence-report.json", "digital_verification", "equivalence-1",
     {"passed": True, "ownBlocks": ["vref"]}, "passed", True,
     "Both circuits do the same. vref: not looked inside."),
    ("cdc-report.json", "digital_verification", "cdc-1", CDC, "passed", True,
     "Clock and reset review: nothing found. It reads the structure and is no proof."),
    ("cdc-report.json", "digital_verification", "cdc-1",
     {**CDC, "crossings": [{}, {}], "resets": ONE}, "review", True,
     "Clock and reset review: 2 crossings and 1 reset to look at."),
    ("cdc-report.json", "digital_verification", "cdc-1",
     {**CDC, "resets": [*ONE, {"cell": "s1", "kind": "ARST", "bits": [2]}],
      "resetSynchronizerCandidates": SYNC, "unsupportedCells": ["u_vref"], "ownBlocks": ["vref"],
      "ownBlockInstances": ["u_vref"]}, "passed", True,
     "Clock and reset review: nothing found. It reads the structure and is no proof. vref: not "
     "looked inside."),
    ("cdc-report.json", "digital_verification", "cdc-1",
     {**CDC, "unsupportedCells": ["u_mem"], "configurationFindings": ["Unknown clock"]}, "review",
     True, "Clock and reset review: 1 setting and 1 cell the review cannot read to look at."),
    ("cdc-report.json", "digital_verification", "cdc-1",
     {**CDC, "startValues": [{"register": "light"}, {"register": "see"}]}, "review", True,
     "Clock and reset review: 2 start values without a reset to look at."),
    ("constraints-report.json", "digital_verification", "constraints-1", {}, "passed", False,
     "A draft of the timing constraints is written. Read it before you use it."),
])
def test_what_a_report_says(tmp_path, name, kind, job_id, report, state, checked, detail):
    said = verdict(saved(tmp_path, name, kind, job_id, report), tmp_path)
    assert (said.state, said.checked, said.detail) == (state, checked, detail)


def test_a_lint_warning_keeps_its_place_and_many_are_cut_with_a_word(tmp_path):
    said = verdict(saved(tmp_path, "rtl-lint.json", "rtl_lint", "lint-1",
                         {"diagnostics": [warning(line) for line in range(1, 63)]}), tmp_path)
    assert said.counts == {"warnings": 62} and said.short == "62 warnings"
    first, last = said.findings[0], said.findings[-1]
    assert (first.severity, first.message, first.file, first.line, first.code) == (
        "warning", "Signal is not used: 's1'", "src/a.sv", 1, "UNUSED")
    assert len(said.findings) == 51 and (last.severity, last.message) == (
        "info", "RTL lint: and 12 more. Open its report.")


@pytest.mark.parametrize(("report", "detail"), [
    ("{", "The report of this run cannot be read, so its result is not known."),
    ('["a list"]', "The report of this run cannot be read, so its result is not known."),
    ('{"diagnostics": 3}', "The report of this run cannot be read, so its result is not known."),
    (" " * (run_verdict.MAX_REPORT_BYTES + 1),
     "The report of this run is too long to read, so its result is not known."),
], ids=["cut off", "a list", "a number", "too long"])
def test_a_damaged_report_is_no_result_and_stops_nothing(tmp_path, report, detail):
    said = verdict(saved(tmp_path, "rtl-lint.json", "rtl_lint", "lint-1", report), tmp_path)
    assert (said.state, said.checked, said.detail) == ("passed", False, detail)


def test_a_missing_report_is_said_where_one_is_always_written(tmp_path):
    assert verdict({"id": "lint-1", "kind": "rtl_lint"}, tmp_path).detail == (
        "The report of this run is missing, so its result is not known.")
    spice = verdict({"id": "spice-1", "kind": "analog_simulation"}, tmp_path)
    assert (spice.checked, spice.detail) == (False, "The simulation finished. The project has no "
                                                    "limits, so nothing was checked.")
    # A simulation from before its report, a build, and an install that shares the kind.
    for job in ({"id": "sim-1", "kind": "simulation"}, {"id": "asic-1", "kind": "asic_flow"},
                {"id": "install-1", "kind": "digital_verification"}):
        assert verdict(job, tmp_path) is None


def rules(passed=0, review=0, failed=0, not_run=0, findings=0) -> dict:
    return {"passed": passed, "review": review, "failed": failed, "notRun": not_run,
            "findings": findings}


@pytest.mark.parametrize(("results", "checked", "short", "said"), [
    (rules(passed=4), True, "Rules passed", "All 4 rules passed."),
    (rules(passed=1), True, "Rules passed", "The rule passed."),
    (rules(passed=3, failed=1, findings=8), True, "1 rule failed",
     "1 rule failed with 8 findings. 3 rules passed."),
    (rules(review=2), True, "No rule failed",
     "2 rules have no finding, but the lab has not confirmed their values."),
    (rules(not_run=2), False, "Nothing checked", "2 rules were not checked."),
    (rules(), False, "Nothing checked", "No rules were checked: this mask set has none."),
])
def test_a_mask_file_says_how_its_rules_ended(tmp_path, results, checked, short, said):
    job = {"id": "microfab-masks-1", "kind": "microfabrication", "ruleResults": results}
    found = verdict(job, tmp_path)
    assert (found.state, found.checked, found.short) == ("review", checked, short)
    assert found.detail == (f"The mask file is written and read back. {said} "
                            "Not approved for fabrication.")


def test_an_export_without_rules_in_its_record_has_no_verdict(tmp_path):
    job = {"id": "microfab-1", "kind": "microfabrication"}
    assert verdict(job, tmp_path) is None
    for damaged in ("4", {"passed": "four"}, {**rules(passed=1), "failed": -1}):
        assert verdict({**job, "ruleResults": damaged}, tmp_path) is None


def test_a_report_is_read_once_until_it_changes(tmp_path, monkeypatch):
    job = saved(tmp_path, "rtl-lint.json", "rtl_lint", "lint-1", {"diagnostics": []})
    reads = []
    judge = run_verdict.JUDGES["rtl_lint"]
    monkeypatch.setitem(run_verdict.JUDGES, "rtl_lint",
                        lambda report: reads.append(1) or judge(report))
    assert verdict(job, tmp_path).state == verdict(job, tmp_path).state == "passed"
    assert len(reads) == 1
    saved(tmp_path, "rtl-lint.json", "rtl_lint", "lint-1", {"diagnostics": [warning(3)]})
    path = tmp_path / ".wafersmith" / "runs" / "lint-1" / "rtl-lint.json"
    os.utime(path, ns=(1, path.stat().st_mtime_ns + 1000))
    assert verdict(job, tmp_path).state == "review" and len(reads) == 2


def run(job_id: str, status: str, started: str, ended: str | None = None, **extra) -> dict:
    day = "2026-10-11T"
    return {"id": job_id, "kind": "asic_flow", "status": status, "createdAt": f"{day}{started}:00Z",
            "completedAt": ended and f"{day}{ended}:00+00:00", **extra}


@pytest.mark.parametrize(("runs", "wanted"), [
    ([], None),
    ([run("a", "succeeded", "08:00", "09:00"), run("b", "cancelled", "10:00", "10:05")], "a"),
    ([run("a", "failed", "08:00", "09:00"), run("b", "cancelled", "10:00", "10:05")], "a"),
    ([run("a", "cancelled", "08:00", "09:00"), run("b", "cancelled", "10:00", "10:05")], "b"),
    # The one that ended last counts, not the one that began last.
    ([run("long", "succeeded", "08:00", "12:00"), run("b", "failed", "09:00", "09:05")], "long"),
    ([run("old", "succeeded", "08:00"), run("b", "failed", "09:00", "09:05")], "b"),
    # A running one, also when a newer one was stopped ...
    ([run("a", "succeeded", "08:00", "09:00"), run("b", "running", "10:00"),
      run("c", "cancelled", "11:00", "11:01")], "b"),
    ([run("b", "queued", "10:00"), run("c", "running", "10:30")], "c"),
    # ... but not one that a service left behind before a later one ended.
    ([run("left", "running", "08:00"), run("b", "succeeded", "10:00", "11:00")], "b"),
])
def test_which_run_counts(runs, wanted):
    for order in (runs, runs[::-1]):
        chosen = current_run(order)
        assert (chosen and chosen["id"]) == wanted


def test_digital_checks_are_chosen_by_their_kind_of_check():
    runs = [run("formal-1", "failed", "08:00", "08:01"),
            run("cdc-1", "succeeded", "09:00", "09:01")]
    for job in runs:
        job["kind"] = "digital_verification"
    assert current_run(runs)["id"] == "cdc-1"
    assert current_run(runs, prefix="formal-")["id"] == "formal-1"
    assert current_run(runs, prefix="equivalence-") is None


def test_the_points_of_the_review_are_as_many_as_it_counts(tmp_path):
    report = {**CDC, "crossings": [{}, {"cell": "r9", "source": "src/a.sv:7.1-8.2"}],
              "resets": ONE, "unsupportedCells": ["u_mem"], "configurationFindings": ["Odd"],
              "startValues": [{"register": "light", "file": "src/a.sv", "line": 4}],
              "unclassifiedInputs": ["button"]}
    said = verdict(saved(tmp_path, "cdc-report.json", "digital_verification", "cdc-1", report),
                   tmp_path)
    assert len(said.findings) == sum(said.counts.values()) == 6
    assert {item.severity for item in said.findings} == {"warning"}
    assert [(item.file, item.line) for item in said.findings if item.file] == [
        ("src/a.sv", 7), ("src/a.sv", 4)]


def test_a_review_of_an_earlier_version_is_one_point_that_asks_for_a_new_run(tmp_path):
    """Its report has no list of points, and names only cells of the netlist."""
    report = {**CDC, "crossings": [{"cell": "$procdff$12", "source": "src/a.v:3.1-4.5"}],
              "resets": [{"cell": "$procdff$12", "kind": "ARST", "bits": [9]}],
              "unclassifiedInputs": ["a"]}
    del report["items"]
    said = verdict(saved(tmp_path, "cdc-report.json", "digital_verification", "cdc-1", report),
                   tmp_path)
    assert (said.state, said.detail) == (
        "review", "Clock and reset review: 1 crossing and 1 reset to look at.")
    (point,) = said.findings
    assert (point.severity, point.message, point.hint, point.file) == (
        "warning", "Clock and reset review: 1 crossing and 1 reset to look at. This run is from an "
        "earlier version.", "Run it again to see where.", None)


# ------------------------------------------------------------------- what a test says of itself

HOW = 'Let it call $fatal(1, "what is wrong") when a value is wrong, and print PASS at the end.'


def simulated(root: Path, printed: list[str], bench: str = "$display(1);", *, name: str = "sim-1",
              command: str = "vvp -N simulation.vvp", **more) -> dict:
    """The record of a test that ended with 0, with the report that the simulator run writes."""
    (root / "tb").mkdir(parents=True, exist_ok=True)
    text = f"module tb;\ninitial begin\n{bench}\n$finish;\nend\nendmodule\n".encode()
    (root / "tb" / "tb.sv").write_bytes(text)
    job = saved(root, "simulation-report.json", "simulation", name,
                {"lastLine": printed[-1] if printed else "", "frames": []})
    job |= {"benchId": "tb", "commands": [["iverilog", "tb/tb.sv"], command.split()],
            "inputFingerprint": {"tb/tb.sv": hashlib.sha256(text).hexdigest()},
            "logs": ["$ iverilog tb/tb.sv", f"$ {command}", *printed], **more}
    (root / ".wafersmith" / "runs" / name / "job.json").write_text(json.dumps(job),
                                                                   encoding="utf-8")
    return job


@pytest.mark.parametrize(("printed", "line"), [
    (["check 1", "FAIL: 153 errors"], "FAIL: 153 errors."),
    (["FAIL: address 00 ack_error 0", "PASS: end"], "FAIL: address 00 ack_error 0."),
    (["Test failed"], "Test failed."),
    (["ERROR: got 3!"], "ERROR: got 3!"),
])
def test_a_test_that_says_it_failed_has_not_passed(tmp_path, printed, line):
    """It ended with 0, and was green with "Last line of the test: FAIL: 153 errors"."""
    said = verdict(simulated(tmp_path, printed, "$fatal(1);"), tmp_path)
    assert (said.state, said.checked) == ("failed", True)
    assert said.detail == f"The test says that it failed: {line}"
    assert said.short == "The test says that it failed"
    (point,) = said.findings
    assert (point.severity, point.message) == ("error", said.detail) and "Run output" in point.hint


@pytest.mark.parametrize("printed", [[], ["x = 1", "error=0"]])
def test_a_test_that_compares_nothing_is_finished_and_not_passed(tmp_path, printed):
    said = verdict(simulated(tmp_path, printed), tmp_path)
    assert (said.state, said.checked, said.findings) == ("passed", False, ())
    assert said.detail == f"Finished. The test did not say whether it passed. {HOW}"
    assert said.short == "The test did not say"


def test_a_silent_test_that_could_have_stopped_the_simulator_has_passed(tmp_path):
    """The simulator ended with 0, so no $fatal was reached: this is no guess from words."""
    said = verdict(simulated(tmp_path, ["x = 1"], "if (x) $fatal(1);"), tmp_path)
    assert (said.state, said.checked) == ("passed", True)
    assert said.detail == "RTL simulation passed. Last line of the test: x = 1."
    # Its test is another one now, so what it could do then is not known.
    job = simulated(tmp_path, ["x = 1"], "if (x) $fatal(1);")
    (tmp_path / "tb" / "tb.sv").write_text("module tb; endmodule", encoding="utf-8")
    said = verdict(job, tmp_path)
    assert (said.checked, said.detail) == (
        False, "Finished. The test did not say whether it passed.")


def test_what_cannot_be_judged_is_neither_red_nor_green(tmp_path):
    said = verdict(simulated(tmp_path, ["11 of 12 tests passed"], "$fatal(1);"), tmp_path)
    assert (said.state, said.checked, said.short) == ("passed", False, "Result not clear")
    assert said.detail == ('Finished. The test printed "11 of 12 tests passed". NanoMuck cannot '
                           f"tell from this whether it passed. {HOW}")
    said = verdict(simulated(tmp_path, ["ERROR: got 3", "PASS"]), tmp_path)
    assert said.checked is False and said.state == "passed"
    assert said.detail == ('Finished. The test printed "ERROR: got 3" and then "PASS". NanoMuck '
                           f"cannot tell from this whether it passed. {HOW}")


def test_a_test_that_says_it_passed_keeps_its_words(tmp_path):
    said = verdict(simulated(tmp_path, ["PASS: 20 checks", "bye"]), tmp_path)
    assert (said.state, said.checked, said.findings) == ("passed", True, ())
    assert said.detail == "RTL simulation passed. Last line of the test: bye."


def test_a_record_without_its_log_is_read_from_the_folder(tmp_path):
    """The pipeline keeps the records without their logs."""
    job = simulated(tmp_path, ["FAIL: 2 errors"])
    del job["logs"]
    assert verdict(job, tmp_path).state == "failed"
    # A run from before the report has its log, too.
    (tmp_path / ".wafersmith" / "runs" / "sim-1" / "simulation-report.json").unlink()
    assert verdict(job, tmp_path).state == "failed"


def test_a_long_log_says_how_much_of_it_was_read(tmp_path):
    job = simulated(tmp_path, ["x = 1"] * 4999 + ["PASS"])
    job["logs"] = job["logs"][-5000:]
    said = verdict(job, tmp_path)
    assert said.state == "passed" and said.detail.endswith(
        "The log is long: only its last 5000 lines were read.")


# ------------------------------------------------- rules of a test that the simulator left out

MESSAGES = Path(__file__).parent / "fixtures" / "verilator-messages"
TWO_RULES = (MESSAGES / "constraint.txt").read_text(encoding="utf-8").splitlines()  # on one line
LIMITS = ("Write the limits yourself, for example value = 10 + $urandom_range(20) for 10 to 30.")
RULES = [{"code": "CONSTRAINTIGN", "file": "tb/tb.sv", "line": line, "column": 14}
         for line in (12, 20)]


def in_verilator(root: Path, printed: list[str], compiler: list[str], **more) -> dict:
    """The record of a run in Verilator. ``compiler``: what it said while it compiled."""
    job = simulated(root, printed, "$fatal(1);", command="obj_dir/sim-tb")
    job["commands"][0] = ["verilator", "--binary", "tb/tb.sv"]
    job["logs"] = ["$ verilator --binary tb/tb.sv", *compiler, "$ obj_dir/sim-tb", *printed]
    folder = root / ".wafersmith" / "runs" / "sim-1"
    (folder / "job.json").write_text(json.dumps(job), encoding="utf-8")
    if more:
        report = {"schemaVersion": 1, "lastLine": printed[-1] if printed else "", "frames": []}
        (folder / "simulation-report.json").write_text(json.dumps(report | more), encoding="utf-8")
    return job


@pytest.mark.parametrize(("ignored", "detail"), [
    (RULES[:1], "The simulator ignored 1 rule for random numbers: tb/tb.sv, line 12. The random "
     f"values can break it, so this run does not count as passed. {LIMITS}"),
    (RULES, "The simulator ignored 2 rules for random numbers, the first in tb/tb.sv, line 12. The "
     f"random values can break them, so this run does not count as passed. {LIMITS}"),
])
@pytest.mark.parametrize("printed", [["x 2037806020", "PASS"], ["x 2037806020"], []])
def test_a_run_with_ignored_rules_has_not_passed(tmp_path, printed, ignored, detail):
    """x < 10 was the rule, x was 2037806020, and the test printed PASS."""
    said = verdict(in_verilator(tmp_path, printed, [], ignored=ignored), tmp_path)
    assert (said.state, said.checked, said.short) == ("review", False, "Rules ignored")
    assert said.detail == detail


def calls(*names: str) -> list[dict]:
    return [{"code": "CONSTRAINTIGN", "file": "tb/tb.sv", "line": line, "column": 5, "call": name}
            for line, name in enumerate(names, 6)]


NOT_PASSED = ". This run does not count as passed. "
LEFT = "this version of Verilator leaves out the rule"
CHOOSE = "Use an if in the test to choose which limits count."
KEEP = "To keep a value, write it again after randomize()."


@pytest.mark.parametrize(("ignored", "short", "detail"), [
    (calls("constraint_mode"), "Calls ignored",
     "1 call of constraint_mode: tb/tb.sv, line 6. The call does nothing: "
     f"{LEFT} itself, too{NOT_PASSED}{CHOOSE}"),
    (calls("constraint_mode", "constraint_mode"), "Calls ignored",
     "2 calls of constraint_mode, the first in tb/tb.sv, line 6. The calls do nothing: "
     f"{LEFT}s themselves, too{NOT_PASSED}{CHOOSE}"),
    (calls("rand_mode"), "Calls ignored",
     "1 call of rand_mode: tb/tb.sv, line 6. The call does nothing, so the variable stays random "
     f"or fixed as it was{NOT_PASSED}{KEEP}"),
    (calls("rand_mode", "rand_mode"), "Calls ignored",
     "2 calls of rand_mode, the first in tb/tb.sv, line 6. The calls do nothing, so the variables "
     f"stay random or fixed as they were{NOT_PASSED}{KEEP}"),
    (calls("constraint_mode", "rand_mode"), "Calls ignored",
     "1 call of constraint_mode and 1 call of rand_mode, the first in tb/tb.sv, line 6. The "
     f"calls do nothing: {LEFT} itself, too, and the variable stays random or fixed as it "
     f"was{NOT_PASSED}{CHOOSE} {KEEP}"),
    ([*calls("constraint_mode"), RULES[0]], "Rules ignored",
     "1 rule for random numbers and 1 call of constraint_mode, the first in tb/tb.sv, line 12. The "
     "random values can break the rule. The call does nothing: "
     f"{LEFT} itself, too{NOT_PASSED}{LIMITS}"),
    ([*calls("constraint_mode", "rand_mode"), *RULES], "Rules ignored",
     "2 rules for random numbers, 1 call of constraint_mode and 1 call of rand_mode, the first in "
     "tb/tb.sv, line 12. The random values can break the rules. The calls do nothing: "
     f"{LEFT} itself, too, and the variable stays random or fixed as it was{NOT_PASSED}{LIMITS}")],
    ids=["a rule", "rules", "a variable", "variables", "both", "a rule and a call",
         "rules and calls"])
def test_an_ignored_call_is_not_counted_as_a_rule(tmp_path, ignored, short, detail):
    """It is no pass either: the test wanted other random values than it got."""
    said = verdict(in_verilator(tmp_path, ["x 196", "PASS"], [], ignored=ignored), tmp_path)
    assert (said.state, said.checked, said.short) == ("review", False, short)
    assert said.detail == f"The simulator ignored {detail}"


def test_a_failed_test_stays_failed_beside_ignored_rules(tmp_path):
    said = verdict(in_verilator(tmp_path, ["FAIL: x is 2037806020"], TWO_RULES, ignored=RULES),
                   tmp_path)
    assert (said.state, said.short) == ("failed", "The test says that it failed")


def test_an_older_run_with_ignored_rules_is_found_in_its_log(tmp_path):
    job = in_verilator(tmp_path, ["x 2037806020", "PASS"], TWO_RULES)
    said = verdict(job, tmp_path)
    assert (said.state, said.checked) == ("review", False)
    assert said.detail.startswith(  # both rules stand on line 1, and are two
        "The simulator ignored 2 rules for random numbers, the first in c.sv, line 1. ")
    without = {key: value for key, value in job.items() if key != "logs"}
    assert verdict(without, tmp_path) == said                         # as the pipeline has it
    (tmp_path / ".wafersmith" / "runs" / "sim-1" / "simulation-report.json").unlink()
    assert verdict(job, tmp_path) == said                     # a run from before the report


def test_an_older_run_with_ignored_calls_is_found_in_its_log(tmp_path):
    three = (MESSAGES / "constraint-mode.txt").read_text(encoding="utf-8").splitlines()
    said = verdict(in_verilator(tmp_path, ["x 196", "PASS"], three), tmp_path)
    assert said.short == "Rules ignored" and said.detail.startswith(
        "The simulator ignored 1 rule for random numbers, 1 call of constraint_mode and 1 call of "
        "rand_mode, the first in mode.sv, line 2. ")
    calls_only = verdict(in_verilator(tmp_path / "b", ["PASS"], three[:2]), tmp_path / "b")
    assert (calls_only.state, calls_only.short) == ("review", "Calls ignored")


def test_a_long_log_has_the_ignored_rules_at_its_end(tmp_path):
    """The lines of the compiler fell out of it, and were said again."""
    job = in_verilator(tmp_path, ["x = 1"] * 5000 + ["PASS"], [])
    job["logs"] = [*job["logs"], "[nanomuck] The test printed a long log. The compiler said "
                   "before:", *TWO_RULES][-5000:]
    said = verdict(job, tmp_path)
    assert (said.state, said.short) == ("review", "Rules ignored")
    assert said.detail.count("rules for random numbers") == 1 and "ignored 2 rules" in said.detail


def test_other_warnings_leave_a_pass_a_pass(tmp_path):
    width = (MESSAGES / "width.txt").read_text(encoding="utf-8").splitlines()
    assert verdict(in_verilator(tmp_path, ["PASS"], width), tmp_path).state == "passed"
    # A report that names no rule was made by a run that looked for them.
    known = verdict(in_verilator(tmp_path, ["CONSTRAINTIGN", "PASS"], [], ignored=[]), tmp_path)
    assert (known.state, known.checked) == ("passed", True)
