"""How the report and the record of a proof are said in the lists (proof_words.py), and the four
endings of a proof in the overview: broken, proven, not decided, not checked."""

import json
from pathlib import Path

import pytest
from nanomuckd import proof_reason, proof_words
from nanomuckd.failures import details
from nanomuckd.freshness import settings_digest
from nanomuckd.projects import ProjectService
from nanomuckd.run_verdict import verdict
from test_overview import _overview, _project, _record

FILE = "src/counter.sv"


def rule(line, tried=True, result="proven"):
    return {"name": None, "file": FILE, "line": line, "text": "assert (a)", "tried": tried,
            "result": result}


def report(*rules, covers=(), assumed=0, **more):
    return {"passed": True, "mode": "bounded", "depth": 12, "holdsForSteps": 12,
            "rules": list(rules), "covers": [{**rule(line), "withinSteps": 12, "result": result}
                                             for line, result in covers],
            "assumed": [{"name": None, "file": FILE, "line": 2, "text": "assume (rst)"}] * assumed,
            **more}


@pytest.mark.parametrize(("given", "state", "short", "detail"), [
    (report(rule(3), rule(4)), "passed", "Proven for 12 steps",
     "All 2 rules are proven for 12 steps."),
    (report(rule(3), mode="induction", assumed=1), "passed", "Proven for all time",
     "The rule is proven for all time. 1 assumption was made."),
    (report(rule(3), rule(4, False), covers=[(8, "reached"), (9, "not_reached")], assumed=2),
     "review", "Proven for 12 steps", "All 2 rules are proven for 12 steps. 1 of them was not "
     "tested. 1 of 2 cover lines reached. 2 assumptions were made."),
    (report(rule(3), covers=[(8, "not_decided")]), "review", "Proven for 12 steps",
     "The rule is proven for 12 steps. 0 of 1 cover line reached."),
])
def test_a_proof_says_for_how_long_and_what_was_not_tested(given, state, short, detail):
    said = proof_words.judged(given)
    assert (said["state"], said["short"], said["detail"]) == (state, short, detail)
    # Only what a person has to look at stands in Problems, each with a next step.
    assert bool(said["findings"]) is (state == "review")
    assert all(item["hint"] and item["line"] and item["file"] == FILE for item in said["findings"])


@pytest.mark.parametrize(("slow", "said"), [
    (["clk"], "The assume lines stop clk or make it slower: in this proof it ticks less than 12 "
              "times."),
    (["clk", "ck2"], "The assume lines stop clk, ck2 or make them slower: in this proof they tick "
                     "less than 12 times.")])
def test_a_clock_that_the_assume_lines_stop_is_something_to_look_at(slow, said):
    judged = proof_words.judged(report(rule(3), assumed=1, slowClocks=slow))
    point, = judged["findings"]
    assert (judged["state"], point["message"], point["line"]) == ("review", said, 2)


def test_rules_and_cover_lines_that_never_came_up_are_named_with_their_lines():
    said = proof_words.judged(report(
        rule(3), *[rule(line, False) for line in range(20, 31)],
        covers=[(40, "not_reached"), (41, "not_reached")]))
    assert [item["message"] for item in said["findings"]] == [
        "11 rules hold, but their case never came up within 12 steps, so they were not tested: "
        "lines 20, 21, 22, 23, 24, 25, 26 and 4 more.",
        "2 cover lines were not reached within 12 steps: lines 40 and 41."]
    assert said["counts"] == {"rules": 12, "untested": 11, "covers": 2, "notReached": 2,
                              "assumptions": 0}


def old(said, mode="formal"):
    """A run of an earlier version: one category and one set of words for every ending."""
    return {"id": f"{mode}-1", "kind": "digital_verification", "status": "failed",
            "error": f"{said} (Native {mode} failed or was unproven; see tool log)",
            "errorDetails": {"category": "runtime"}}


@pytest.mark.parametrize(("said", "ending", "again"), [
    ("The tool stopped: Failed to import cell GPR (type $mem_v2) to SAT database.",
     "not_checked", True),
    ("src/cpu.v, line 788: The tool stopped: Failed to import cell $cover$src/cpu.v:788$412 (type "
     "$cover) to SAT database.", "not_checked", True),
    ("src/a.sv, line 2: The tool stopped: syntax error.", "not_checked", False),
    ("src/a.sv, line 15: The rule rule_leds is broken. Open the counterexample.", "rule_broken",
     False),
    ("Not decided within 60 seconds. Use a smaller depth.", "not_decided", False),
    ("Not proven: induction over 8 steps is not enough, and no broken case was found.",
     "not_decided", False),
    ("The assumptions exclude every case, so nothing was checked.", "not_checked", False),
])
def test_a_run_of_an_earlier_version_gets_its_ending_too(said, ending, again):
    job = old(said)
    assert (proof_words.ending(job), proof_words.error_of(job)) == (ending, said)
    assert bool(proof_words.again(job)) is again


def test_only_a_digital_check_that_failed_has_an_ending():
    known = {**old("x"), "error": "x", "errorDetails": {"category": "not_decided"}}
    assert proof_words.ending(known) == "not_decided"
    for other in ({"status": "succeeded"}, {"kind": "simulation"}, {"errorDetails": None},
                  {"errorDetails": {"category": "runtime"}}, {"errorDetails": "x"}):
        assert proof_words.ending({**known, **other}) is None
    differ = old("Not proven equal: 1 compared signal can differ or could not be decided.",
                 "equivalence")
    assert proof_words.ending(differ) is None  # two circuits that differ: a plain failure


def seen(tmp_path: Path, runs: dict[str, dict | None], formal: dict | None = None) -> dict:
    """The overview with these runs: the fields of errorDetails, or None for one that succeeded
    with ``formal`` as its report."""
    client, project = _project(tmp_path, "counter")
    root, path = Path(project["root"]), Path(project["descriptorPath"])
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    descriptor["digitalVerification"] = {"formal": {"top": "counter", "sources": [FILE],
                                                    "depth": 12}}
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    projects = ProjectService()
    opened = projects.open(str(path))
    for minute, (name, failure) in enumerate(runs.items()):
        _record(root, name, "digital_verification", "failed" if failure else "succeeded",
                f"2026-10-11T10:{minute:02}:00Z", error=failure and failure["message"],
                errorDetails=failure, inputFingerprint=projects.input_fingerprint(opened),
                settingsDigest=settings_digest(opened.descriptor, "digital_verification"))
        (root / ".wafersmith/runs" / name / "formal-report.json").write_text(
            json.dumps(formal or {}), encoding="utf-8")
    body = _overview(client, str(path))
    body["row"] = next(item for item in body["results"] if item["kind"] == "digital_verification")
    body["root"] = root
    return body


def failure(category, message, **more):
    return {**details("", stage="formal", tool="yosys"), "category": category, "message": message,
            **more}


@pytest.mark.parametrize(("category", "kind", "state", "severity"), [
    ("rule_broken", "broken", "failed", "error"), ("not_decided", "undecided", "review", "warning"),
    ("not_checked", "tool", "failed", "error")])
def test_the_overview_tells_the_endings_apart_and_none_of_them_is_green(
        tmp_path, category, kind, state, severity):
    body = seen(tmp_path, {"formal-1": failure(category, "Said so.", hint="Do this.")})
    row, (run,) = body["row"], body["runs"]
    assert (row["state"], row["ending"], run["ending"]) == (state, category, category)
    assert row["parts"][0]["ending"] == category and "state" not in run
    (problem,) = [item for item in body["problems"] if item.get("job") == "formal-1"]
    assert (problem["kind"], problem["hint"]) == (kind, "Do this.")
    assert problem["severity"] == severity, "only a fault counts as an error"
    assert problem["message"] == "Formal check: Said so."


def test_a_proof_without_an_answer_keeps_its_name_beside_other_checks(tmp_path):
    row = seen(tmp_path, {"formal-1": failure("not_decided", "Not decided for 8 steps."),
                          "cdc-1": failure("runtime", "It broke.")})["row"]
    assert (row["state"], row["job"]) == ("failed", "cdc-1")
    assert [part["detail"] for part in row["parts"]] == [
        "Formal check: Not decided for 8 steps.", "Clock and reset review: It broke."]


def test_the_missing_file_of_a_proof_is_one_press_away(tmp_path):
    said = ("Not checked, because the module counter is in src/counter.sv, which is not on the "
            "list of the proof.")
    body = seen(tmp_path, {"formal-1": failure("not_checked", said, hint="Add it.")})
    (problem,) = [item for item in body["problems"] if item.get("job") == "formal-1"]
    assert (problem["useFile"], problem["useFor"], problem["hint"]) == (FILE, "proof", "Add it.")
    two = said.replace("counter.sv, which is", "counter.sv and src/old.sv, which are")
    (tmp_path / "two").mkdir()
    body = seen(tmp_path / "two", {"formal-1": failure("not_checked", two, hint="Add one.")})
    (problem,) = [item for item in body["problems"] if item.get("job") == "formal-1"]
    assert "useFile" not in problem


def test_a_broken_rule_stands_before_a_check_that_found_out_nothing(tmp_path):
    row = seen(tmp_path, {"formal-1": failure("not_checked", "The tool stopped."),
                          "cdc-1": {**failure("runtime", "It broke.")}})["row"]
    assert row["job"] == "cdc-1"
    assert [part.get("ending") for part in row["parts"]] == ["not_checked", None]


def test_what_a_proof_did_not_test_stands_in_problems_with_its_line(tmp_path):
    body = seen(tmp_path, {"formal-1": None}, report(rule(3), rule(4, False)))
    assert (body["row"]["state"], body["runs"][0]["short"]) == ("review", "Proven for 12 steps")
    (problem,) = [item for item in body["problems"] if item.get("job") == "formal-1"]
    assert (problem["severity"], problem["file"], problem["line"], problem["action"]) == (
        "warning", FILE, 4, "open.file")
    assert verdict({"id": "formal-1", "kind": "digital_verification"}, body["root"]).counts[
        "untested"] == 1


def test_when_nothing_was_proven_fewer_steps_are_named_too() -> None:
    """The button beside the words opens the number of clock steps."""
    reason = proof_reason.undecided(20, 0, "the time was over")
    assert "take fewer clock steps, or make the design smaller" in reason.hint
