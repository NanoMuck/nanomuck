"""The proof of the rules of a design (adapters/formal.py), with recorded runs of Yosys 0.62.

``fixtures/proof/lamps.json`` holds what the real tool said and wrote for ``lamps.sv`` with four
steps, and ``lamps_bad.json`` for the same design with a wrong line and fourteen steps. Only the
lines of the solver are kept, and of ``cells.txt`` only what the program reads. ``R`` stands for the
folder of the run.
"""

import asyncio
import copy
import json
import shutil
from pathlib import Path

import pytest
from nanomuckd import proof_cells, proof_design, proof_source, proof_warnings
from nanomuckd.adapters import formal
from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult

HERE = Path(__file__).parent / "fixtures/proof"
TIMEOUT = {"exit": 1, "lines": ["Interrupted SAT solver: TIMEOUT!",
                                "ERROR: Called with -verify and proof did time out!"]}
NO_ANSWER = {"exit": 0, "lines": ["Interrupted SAT solver: TIMEOUT!"]}
NO_MODEL = {"exit": 0, "lines": ["SAT proof finished - no model found: SUCCESS!"]}
SOLVED = {"exit": 0, "lines": ["SAT solving finished - model found:"]}
READ = ("read.il", "cells.txt", "blocks.il", "source.txt", "files.txt")


class Yosys:
    """Answers each script with what is recorded for it, and keeps the scripts. ``other``: the
    answer to a question about steps that is not recorded. ``hangs``: this script says its lines and
    then nothing until it is stopped."""

    def __init__(self, recorded, lower="    -lower", hangs=None, other=TIMEOUT):
        self.recorded, self.lower, self.hangs, self.other = recorded, lower, hangs, other
        self.scripts = {}

    async def tool_version(self, name):
        return "Yosys 0.62"

    async def run(self, command, root, output, cancel):
        if command[-1] == "help chformal":
            await output(self.lower)
            return ProcessResult(0, False)
        path = root / command[-1]
        self.scripts[path.name] = path.read_text(encoding="utf-8")
        name = path.stem
        answer = self.recorded.get(path.name) or (
            self.other if name.startswith("steps-") else SOLVED)
        if name == "check":  # what the next script reads
            path.with_name("design.il").write_text("module\n")
        wanted = {"read": READ, "blocks": READ[:2], "wide": ("wide.il",),
                  "check": ("rules.txt", "memories.txt", "starts.txt")}.get(
            name, ("counterexample.vcd",) if name.startswith("steps-") else (f"{name}.vcd",))
        for file in wanted:
            if file in self.recorded["files"]:
                path.with_name(file).write_text(self.recorded["files"][file].replace(
                    "R/", f"{path.parent.relative_to(root).as_posix()}/"), encoding="utf-8")
        for line in answer["lines"]:
            await output(line)
            await asyncio.sleep(0)
            if cancel.is_set():
                return ProcessResult(-1, True)
        if name == self.hangs:
            await cancel.wait()
            return ProcessResult(-1, True)
        return ProcessResult(answer["exit"], False)


def recorded(name="lamps", **changes):
    """The recorded run ``name``; ``reach_1=...`` puts another answer in the place of reach-1.ys."""
    run = json.loads((HERE / f"{name}.json").read_text(encoding="utf-8"))
    for script, answer in changes.items():
        run[f"{script.replace('_', '-')}.ys"] = answer
    return run


def prove(folder, yosys, source="lamps.sv", cancel=None, text=None, files=None, **config):
    """Root, job, error (None: proven), log and report of one run. ``text``: another source;
    ``files``: more files beside it."""
    projects = ProjectService()
    folder.mkdir(exist_ok=True)
    project = projects.create(str(folder), "Lamps", "counter")
    root = Path(project.root)
    for name in ("lamps.mem",) if text else (source, "lamps.mem"):
        shutil.copy(HERE / name, root)
    for name, words in {**({source: text} if text else {}), **(files or {})}.items():
        (root / name).write_text(words)
    project.descriptor["digitalVerification"] = {"formal": {
        "sources": [source], "top": "lamps", "depth": 4, **config}}
    job = Job(id="formal-1", kind="digital_verification", projectRoot=project.root,
              projectName="Lamps")
    log, error = [], None

    async def on_log(line):
        log.append(line)

    async def quiet(*_words):
        return None

    async def go():
        stop = asyncio.Event()
        if cancel:
            stop.set()
        return await DigitalAdapter(yosys, projects, "formal").run(job, project, stop, quiet,
                                                                   on_log)

    try:
        job.artifacts = asyncio.run(go())
    except SimulationFailed as failure:
        error = failure
    report = root / ".wafersmith/runs/formal-1/formal-report.json"
    return root, job, error, log, json.loads(report.read_text()) if report.is_file() else None


def lines_of(rows, *keys):
    return [tuple(row[key] for key in ("line", *keys)) for row in rows]


def test_a_design_with_a_memory_and_cover_lines_is_proven(tmp_path):
    yosys = Yosys(recorded())
    root, job, error, log, report = prove(tmp_path, yosys)
    assert error is None
    assert (report["passed"], report["mode"], report["holdsForSteps"]) == (True, "bounded", 4)
    assert report["assumptionsSatisfiable"] is True and "ending" not in report
    # The last rule holds, but the count never came to nine within four steps.
    assert lines_of(report["rules"], "name", "result", "tried") == [
        (17, "in_range", "proven", True), (19, None, "proven", True), (20, None, "proven", False)]
    assert report["rules"][1]["text"] == "assert (led == picture[$past(count[1:0])])"
    assert lines_of(report["assumed"], "file", "text") == [(16, "lamps.sv", "assume (rst)")]
    assert lines_of(report["covers"], "result", "withinSteps") == [
        (22, "reached", 4), (23, "not_reached", 4)]
    assert report["memories"] == [
        {"name": "picture", "file": "lamps.sv", "line": 4, "words": 4, "bits": 16}]
    assert report["startValues"] == [{"name": "past", "file": "lamps.sv", "line": 13}]
    assert report["severalClocks"] is False
    assert [line for line in log if line.startswith("[nanomuck] The rules hold ")] == [
        f"[nanomuck] The rules hold for {steps}." for steps in ("1 step", "3 steps", "4 steps")]
    assert any("each word of picture becomes a register" in line for line in log)
    names = {artifact.name for artifact in job.artifacts}
    assert {"check.ys", "proof.ys", "formal-report.json", "native.log"} <= names
    assert not [name for name in names if name.startswith(("steps-", "reach-"))]
    assert not [name for name in names if name.endswith(".vcd")]  # nothing to look at


def test_the_passes_stand_in_the_order_that_keeps_every_rule(tmp_path):
    yosys = Yosys(recorded())
    prove(tmp_path, yosys)
    order = {name: [line.split()[0] for line in script.splitlines()]
             for name, script in yosys.scripts.items()}
    # Before anything is made smaller it is written down for the look at its blocks and clocks; then
    # the source once more, as the tool reads it, with its syntax tree.
    assert order["read.ys"] == ["read_verilog", "hierarchy", "write_rtlil", "proc", "flatten",
                                "write_rtlil", "write_json", "design", "tee"]
    assert "proc -noopt\n" in yosys.scripts["read.ys"]
    assert " -ppdump -dump_ast1 -no_dump_ptr " in yosys.scripts["read.ys"]
    # Everything unknown is free before the first pass that makes the design smaller.
    assert order["check.ys"] == [
        "read_rtlil", "opt_clean", "setattr", "setundef", "techmap", "prep", "tee", "async2sync",
        "chformal", "delete", "tee", "tee", "select", "select", "write_rtlil"]
    assert "select -assert-min 1 t:$assert\n" in yosys.scripts["check.ys"]
    proof = yosys.scripts["proof.ys"].splitlines()
    # Without -keepdc a word that no file fills proves every rule about it.
    assert proof[1:5] == [
        "memory_map -formal", "opt -keepdc -fast",
        "setattr -set xprop_decoder 1 t:$eqx t:$nex t:$mem*", "setundef -undriven -anyseq"]
    assert [line.split()[0] for line in proof[5:]] == [
        "dffunmap", "opt_clean", "check", "tee", "write_rtlil"]
    # Each question begins at the first step. A rule in a clocked block is judged one step after its
    # clock edge: one step more than the depth.
    asked = {name: script.splitlines()[-1] for name, script in yosys.scripts.items()
             if name.startswith("steps-")}
    assert list(asked) == ["steps-2.ys", "steps-4.ys", "steps-5.ys"]
    assert asked["steps-5.ys"].startswith("sat -seq 5 -set-assumes -prove-asserts -verify ")
    script = yosys.scripts["steps-5.ys"]
    assert "chformal -cover -remove\n" in script
    # The solver may end each way: one signal for all rules and assumptions.
    assert script.count("until.v") == 2 and script.count("\nconnect -set ") == 3
    # Each question leaves out what the ones before have shown.
    asked = [yosys.scripts[f"reach-{number}.ys"].count("-prove ") for number in (1, 2, 3, 4)]
    assert asked == sorted(asked, reverse=True) and asked[0] == 5 and asked[-1] == 2
    # A point is 1 one step after its state.
    assert "sat -seq 6 " in yosys.scripts["reach-1.ys"]


def test_without_a_memory_the_solver_knows_unknown_values(tmp_path):
    run = recorded()
    run["files"]["memories.txt"] = ""
    yosys = Yosys(run)
    _, _, error, log, report = prove(tmp_path, yosys)
    assert error is None and report["memories"] == []
    assert "memory_map" not in yosys.scripts["proof.ys"]
    # Whatever still gives x must not switch off a rule. No register begins with it.
    assert ("sat -seq 5 -set-init-def -set-def-formal -set-def-inputs -set-assumes "
            in yosys.scripts["steps-5.ys"])
    assert "unknown.v" in yosys.scripts["steps-5.ys"]
    assert not any("becomes a register" in line for line in log)


def test_a_design_that_asks_for_an_unknown_value_gets_one_with_a_memory_too(tmp_path):
    run = recorded(forever={"exit": 0, "lines": ["Induction step proven: SUCCESS!"]})
    # Also when x is not written there: nothing else is neither 0 nor 1.
    run["files"]["cells.txt"] = run["files"]["cells.txt"].replace('"$eq"', '"$eqx"')
    yosys = Yosys(run)
    prove(tmp_path / "steps", yosys)
    assert "sat -seq 5 -set-def-inputs -set-assumes " in yosys.scripts["steps-5.ys"]
    assert "unknown.v" in yosys.scripts["steps-5.ys"]  # and a rule that gives x is broken
    check = yosys.scripts["check.ys"]
    assert "setundef" not in check and "-D ASKS" in check
    assert check.index("choice.v") < check.index("free.v")
    prove(tmp_path / "forever", yosys, mode="induction")  # and it begins with one too
    assert "sat -tempinduct -maxsteps 5 -set-def-inputs " in yosys.scripts["forever.ys"]


def test_the_start_values_of_a_memory_are_read_before_the_unknown_values(tmp_path):
    """Else Yosys cannot read what an initial block writes into a memory."""
    yosys = Yosys(recorded())
    prove(tmp_path, yosys)
    script = yosys.scripts["check.ys"]
    assert script.index("opt_clean\n") < script.index("setundef") < script.index("techmap")


def test_a_rule_about_gates_in_a_circle_counts_when_its_condition_is_unknown(tmp_path):
    circle = {"exit": 0, "lines": ["Warning: found logic loop in module lamps:"]}
    yosys = Yosys(recorded(proof=circle))
    prove(tmp_path, yosys)
    assert "unknown.v" in yosys.scripts["steps-5.ys"]
    assert ("sat -seq 5 -set-init-def -set-def-formal -set-def-inputs "
            in yosys.scripts["steps-5.ys"])


def test_a_signal_that_is_set_twice_is_not_checked(tmp_path):
    twice = {"exit": 0, "lines": [
        "Warning: multiple conflicting drivers for lamps.\\count [1]:",
        "Warning: multiple conflicting drivers for lamps.\\count [0]:"]}
    yosys = Yosys(recorded(check=twice))
    _, _, error, _, report = prove(tmp_path, yosys)
    assert str(error) == (
        "lamps.sv, line 3: Not checked, because two parts of the design set count. A proof would "
        "look only at the cases in which both agree.")
    assert error.reason.hint == (
        "Let only one always block, one assign or one output set count.")
    assert error.reason.category == report["ending"] == "not_checked"
    assert list(yosys.scripts) == ["read.ys", "check.ys"]


def test_a_signal_without_a_word_of_the_tool_is_set_twice_too(tmp_path):
    """Of a constant and a register on one wire Yosys says nothing: its lines are counted here."""
    run = recorded()
    run["files"]["read.il"] = run["files"]["read.il"].replace(
        "\nend\n", "\n  connect \\led [2] 1'0\n  connect \\led [3] 1'z\nend\n")
    _, _, error, _, report = prove(tmp_path, Yosys(run))
    assert "two parts of the design set led." in str(error) and report["passed"] is False
    assert {rule["result"] for rule in report["rules"]} == {"not_checked"}


def test_a_warning_that_is_not_known_to_be_harmless_proves_nothing(tmp_path):
    said = "lamps.sv:9: Warning: Something new is left out."
    harmless = "Warning: Wire lamps.\\x is used but has no driver."
    run = recorded(read={"exit": 0, "lines": [harmless, said]})
    _, _, error, log, report = prove(tmp_path / "new", Yosys(run))
    assert str(error) == ("lamps.sv, line 9: Not checked, because the tool gave a warning: "
                          "\"Something new is left out\".")
    assert error.reason.category == report["ending"] == "not_checked"
    assert (report["passed"], report["holdsForSteps"]) == (False, 0)
    assert {rule["result"] for rule in report["rules"]} == {"not_checked"}
    assert any("Something new" in line for line in log if line.startswith("[nanomuck] "))
    _, _, error, _, _ = prove(tmp_path / "known", Yosys(recorded(
        read={"exit": 0, "lines": [harmless]})))
    assert error is None
    # A broken rule stays broken, and the warning stands beside it.
    run = recorded("lamps_bad", read={"exit": 0, "lines": [said.replace("lamps", "lamps_bad")]})
    _, _, error, _, report = prove(tmp_path / "bad", Yosys(run), "lamps_bad.sv", depth=14)
    assert error.reason.category == "rule_broken"
    assert report["notes"] == ["Look at this too (lamps_bad.sv, line 9): the tool gave a warning: "
                               "\"Something new is left out\"."]


def test_a_design_with_two_clocks_is_proven_with_two_clocks_without_the_tick(tmp_path):
    run = recorded()
    cells = json.loads(run["files"]["cells.txt"])
    module = cells["modules"]["lamps"]
    last = [cell for cell in module["cells"].values() if "CLK" in cell["connections"]][-1]
    last["parameters"]["CLK_POLARITY"] = "0"
    run["files"]["cells.txt"] = json.dumps(cells)
    yosys = Yosys(run)
    _, _, error, log, report = prove(tmp_path, yosys, depth=1)
    assert "clk2fflogic\n" in yosys.scripts["check.ys"]
    # Two steps of the solver for each clock edge, and one for the start.
    assert (report["severalClocks"], report["clocks"]) == (True, ["clk"])
    assert "steps-3.ys" in yosys.scripts and "steps-5.ys" not in yosys.scripts
    said = ("This design uses both edges of its clock clk. Every clock ticks at its own time in "
            "this proof.")
    assert report["notes"] == [said] and f"[nanomuck] {said}" in log


def test_with_several_clocks_the_steps_are_clock_edges(tmp_path):
    yosys = Yosys(recorded(steps_9=NO_MODEL, steps_8=NO_MODEL))
    _, _, error, log, report = prove(tmp_path / "all", yosys, multiclock=True)
    assert error is None and (report["depth"], report["holdsForSteps"]) == (4, 4)
    assert report["solverSteps"] == 9 and "sat -seq 9 " in yosys.scripts["steps-9.ys"]
    assert [line for line in log if line.startswith("[nanomuck] The rules hold ")] == [
        f"[nanomuck] The rules hold for {steps}." for steps in ("1 step", "3 steps", "4 steps")]
    # The assumptions must let the clock tick at each of the steps.
    ticks = yosys.scripts["reach-clock-1.ys"]
    assert "-set-at 1 clk 0 -set-at 2 clk 1 -set-at 3 clk 0 " in ticks
    assert "-set-at 9 clk 0" in ticks
    _, _, error, _, report = prove(tmp_path / "some", Yosys(recorded()), multiclock=True)
    assert str(error) == ("Not decided for 4 steps: the time was over. No mistake found in the "
                          "first 2 steps. Not proven for more.")


def test_a_clock_that_the_assumptions_stop_proves_nothing(tmp_path):
    several = {"steps_9": NO_MODEL, "steps_8": NO_MODEL, "reach_clock_1": NO_MODEL}
    _, _, error, _, report = prove(tmp_path, Yosys(recorded(**several)), multiclock=True)
    assert str(error) == (
        "lamps.sv, line 16: Not checked, because the assume lines do not let the clock clk tick 4 "
        "times. They stop it, or they make it slower than the proof can follow. Make them weaker.")
    assert report["passed"] is False


def test_with_several_clocks_the_clock_becomes_logic_before_the_rules_and_memories(tmp_path):
    yosys = Yosys(recorded(), lower="")
    prove(tmp_path / "old", yosys, multiclock=True)
    assert "clk2fflogic\ndelete" in yosys.scripts["check.ys"]  # an old Yosys lowers by itself
    yosys = Yosys(recorded())
    prove(tmp_path / "new", yosys, multiclock=True)
    assert "clk2fflogic\nchformal -lower\n" in yosys.scripts["check.ys"]
    assert "memory_map -formal\n" in yosys.scripts["proof.ys"]


def test_a_proof_by_induction_is_for_all_time(tmp_path):
    done = {"exit": 0, "lines": ["Base case for induction length 1 proven.",
                                 "Induction step proven: SUCCESS!"]}
    yosys = Yosys(recorded(forever=done))
    _, _, error, _, report = prove(tmp_path / "good", yosys, mode="induction")
    assert error is None and report["mode"] == "induction"
    # With -seq the steps before the induction would stay unchecked.
    assert "sat -tempinduct -maxsteps 5 " in yosys.scripts["forever.ys"]
    assert "-seq" not in yosys.scripts["forever.ys"]
    # Without this the first step can look like a later one, and the ways that begin so are lost.
    assert "t:$initstate\n" in yosys.scripts["proof.ys"]
    # Without x in the first step an induction gets through where it did not.
    run = recorded(forever=done)
    run["files"]["memories.txt"] = ""
    yosys = Yosys(run)
    prove(tmp_path / "plain", yosys, mode="induction")
    assert "sat -tempinduct-def -maxsteps 5 -set-init-def " in yosys.scripts["forever.ys"]
    # The end of the base case alone is no proof for all time.
    half = {"exit": 1, "lines": [
        "Base case for induction length 4 proven.",
        "Reached maximum number of time steps -> proof failed.",
        "ERROR: Called with -verify and proof did fail!"]}
    _, _, error, _, report = prove(tmp_path / "half", Yosys(recorded(forever=half)),
                                   mode="induction")
    assert error.reason.category == "not_decided" and report["passed"] is False
    assert report["holdsForSteps"] == 3


def test_a_broken_rule_names_its_line_and_leaves_a_waveform(tmp_path):
    root, job, error, log, report = prove(tmp_path, Yosys(recorded("lamps_bad")), "lamps_bad.sv",
                                          depth=14)
    assert str(error) == "lamps_bad.sv, line 17: The rule in_range is broken. Open the " \
                         "counterexample."
    assert error.reason.category == report["ending"] == "rule_broken"
    # The others hold as far as the proof came; nothing was asked about the cover lines.
    assert lines_of(report["rules"], "result") == [
        (17, "broken"), (19, "not_decided"), (20, "not_decided")]
    assert (report["holdsForSteps"], report["passed"], report["status"]) == (11, False, "failed")
    assert {cover["result"] for cover in report["covers"]} == {"not_checked"}
    # The first look has the names of the design; the file of the tool stays beside it, unlisted.
    waves = [artifact for artifact in job.artifacts if artifact.name.endswith(".vcd")]
    assert [wave.name for wave in waves] == ["counterexample.vcd"]
    assert "$var wire 4 v12 count $end" in (root / waves[0].path).read_text()
    raw = root / ".wafersmith/runs/formal-1/counterexample.raw.vcd"
    assert "\\count $end" in raw.read_text() and any(raw.name in line for line in log)


def test_a_depth_that_is_not_decided_says_how_far_the_rules_hold(tmp_path):
    yosys = Yosys(recorded())
    _, _, error, _, report = prove(tmp_path, yosys, depth=100)
    # From two steps on twice as many each time; then the ones in between.
    assert [name for name in yosys.scripts if name.startswith("steps-")] == [
        f"steps-{steps}.ys" for steps in (2, 4, 8, 6, 5)]
    assert str(error) == ("Not decided for 100 steps: the time was over. No mistake found in the "
                          "first 4 steps. Not proven for more.")
    assert error.reason.hint.startswith("With 4 as the number of clock steps the proof comes to ")
    assert error.reason.action == "settings.digitalVerification"
    assert report["ending"] == "not_decided" and report["passed"] is False
    assert (report["depth"], report["holdsForSteps"]) == (100, 4)
    assert {rule["result"] for rule in report["rules"]} == {"not_decided"}
    # The cover lines are looked for as far as the rules hold, and the answer says so.
    assert lines_of(report["covers"], "result", "withinSteps") == [
        (22, "reached", 4), (23, "not_reached", 4)]
    assert "sat -seq 6 " in yosys.scripts["reach-1.ys"]


def now(log):
    return [line.removeprefix("[nanomuck] Now: ") for line in log
            if line.startswith("[nanomuck] Now: ")]


def test_a_running_proof_says_where_it_is(tmp_path):
    _, _, error, log, _ = prove(tmp_path / "steps", Yosys(recorded()))
    assert error is None and now(log) == [
        "reading the design", "checking step 1 of 4", "checking steps 1 to 3 of 4",
        "checking steps 1 to 4 of 4", "checking which rules and cover lines come up"]
    # Said before the solver is asked: its answer can take a minute.
    assert log.index("[nanomuck] Now: checking steps 1 to 3 of 4") < log.index(
        "[nanomuck] The rules hold for 3 steps.")
    half = {"exit": 1, "lines": [
        "Base case for induction length 1 proven.", "Base case for induction length 2 proven.",
        "Base case for induction length 4 proven.",
        "ERROR: Called with -verify and proof did fail!"]}
    _, _, _, log, _ = prove(tmp_path / "forever", Yosys(recorded(forever=half)), mode="induction")
    assert now(log)[1:4] == [f"looking for a proof for all time with {said} steps" for said in (
        "at most 4", "1 of at most 4", "3 of at most 4")]


CIRCUIT = "module ticks(input clk);\nendmodule\n"
NOT_PART = ("ERROR: Module `\\ticks' referenced in module `\\lamps' in cell `\\dut' is not part of "
            "the design.")


def without_a_file(folder, **files):
    run = {**recorded(), "files": {}, "read.ys": {"exit": 1, "lines": [NOT_PART]}}
    return prove(folder, Yosys(run), files={name.replace("_v", ".v"): text
                                            for name, text in files.items()})


def test_a_module_that_the_proof_does_not_find_is_named_with_its_file(tmp_path):
    _, _, error, _, report = without_a_file(tmp_path, ticks_v=CIRCUIT, note_v="// module ticks\n")
    assert str(error) == ("Not checked, because the module ticks is in ticks.v, which is not on "
                          "the list of the proof.")
    assert error.reason.hint.startswith("Add it to the files of the proof and run again.")
    assert error.reason.action == "settings.digitalVerification"
    assert error.reason.category == report["ending"] == "not_checked"


def test_a_module_in_two_files_is_a_choice_and_one_in_none_keeps_the_words_of_the_tool(tmp_path):
    _, _, error, _, _ = without_a_file(tmp_path / "two", ticks_v=CIRCUIT, old_v=CIRCUIT)
    assert str(error) == ("Not checked, because the module ticks is in old.v and ticks.v, which "
                          "are not on the list of the proof.")
    assert error.reason.hint.startswith("Add one of them to the files of the proof and run again.")
    _, _, error, _, _ = without_a_file(tmp_path / "none")
    assert "Module `\\ticks' referenced in module" in str(error)


def test_a_rule_that_multiplies_is_named_as_the_hard_one(tmp_path):
    source = (HERE / "lamps.sv").read_text()
    hard = source.replace("assert (!$past(rst));", "assert (led * 2 == 6); // never * mind")
    assert hard != source
    _, _, error, _, _ = prove(tmp_path, Yosys(recorded()), text=hard, depth=9)
    assert "leave out this rule for once: lamps.sv, line 20. It multiplies or divides" in (
        error.reason.hint)


@pytest.mark.parametrize(("limit", "value", "why"), [
    ("PROOF_SECONDS", 0.2, "the time was over"),
    ("CLAUSES", 4000, "the question became too large for the solver")])
def test_a_proof_is_stopped_before_it_takes_the_whole_computer(
        tmp_path, monkeypatch, limit, value, why):
    monkeypatch.setattr(formal, limit, value)
    yosys = Yosys(recorded(), hangs="steps-8", other=NO_MODEL)
    _, _, error, _, report = prove(tmp_path, yosys, depth=50)
    held = 3 if limit == "PROOF_SECONDS" else 2  # the question about 4 steps has 4,865 clauses
    assert str(error) == (f"Not decided for 50 steps: {why}. No mistake found in the first {held} "
                          "steps. Not proven for more.")
    assert report["holdsForSteps"] == held and error.reason.category == "not_decided"


def test_a_very_large_memory_is_refused_before_the_solver_starts(tmp_path):
    run = recorded()
    run["files"]["memories.txt"] = run["files"]["memories.txt"].replace(
        "parameter \\SIZE 4\n", "parameter \\SIZE 1048576\n")
    yosys = Yosys(run)
    _, _, error, _, report = prove(tmp_path, yosys)
    assert str(error) == (
        "lamps.sv, line 4: Not checked, because there is too much memory for a proof: picture has "
        "1,048,576 words of 4 bits, that is 4,194,304 bits. A proof takes at most 16,384.")
    assert error.reason.category == "not_checked" and list(yosys.scripts) == ["read.ys", "check.ys"]
    assert {rule["result"] for rule in report["rules"]} == {"not_checked"}


def test_assumptions_that_exclude_every_case_prove_nothing(tmp_path):
    nothing = {"exit": 0, "lines": ["SAT solving finished - no model found."]}
    _, _, error, _, report = prove(tmp_path, Yosys(recorded(assumptions=nothing)))
    assert str(error) == ("lamps.sv, line 16: Not checked, because the assumptions exclude every "
                          "case. Make the assume lines weaker.")
    assert (report["passed"], report["assumptionsSatisfiable"]) == (False, False)
    assert report["holdsForSteps"] == 0
    assert {rule["result"] for rule in report["rules"]} == {"not_checked"}


def test_a_proof_does_not_pass_while_its_assumptions_are_not_decided(tmp_path):
    _, _, error, _, report = prove(tmp_path, Yosys(recorded(assumptions=NO_ANSWER)))
    assert error.reason.category == "not_decided" and report["passed"] is False
    assert "not known if the assumptions allow any case" in str(error)


def test_a_cover_line_without_an_answer_is_said_and_stops_nothing(tmp_path):
    _, _, error, _, report = prove(tmp_path, Yosys(recorded(reach_1=NO_ANSWER)))
    assert error is None and report["passed"] is True
    assert {cover["result"] for cover in report["covers"]} == {"not_decided"}
    assert {rule["tried"] for rule in report["rules"]} == {None}


def test_what_the_tool_cannot_read_says_nothing_about_the_design(tmp_path):
    run = copy.deepcopy(recorded())
    run["files"] = {}
    run["read.ys"] = {"exit": 1, "lines": ["lamps.sv:2: ERROR: syntax error, unexpected TOK_ID"]}
    _, job, error, _, report = prove(tmp_path, Yosys(run))
    assert str(error) == ("lamps.sv, line 2: Not checked, because the tool stopped: syntax error, "
                          "unexpected TOK_ID.")
    assert error.reason.category == report["ending"] == "not_checked" and report["rules"] == []
    run["read.ys"]["lines"] = [
        "ERROR: Failed to import cell $x (type $lut) to SAT database."]
    _, _, error, _, _ = prove(tmp_path / "limit", Yosys(run))
    assert "This is a limit of the tool and no fault of your design." in error.reason.hint
    assert "failed or was unproven" not in str(error)


def test_a_cancelled_proof_leaves_no_result(tmp_path):
    _, job, error, _, report = prove(tmp_path, Yosys(recorded()), cancel=True)
    assert error is None and report is None and job.artifacts == []


def test_the_name_of_a_file_with_an_umlaut_is_right(tmp_path):
    run = recorded()
    run["files"]["rules.txt"] = run["files"]["rules.txt"].replace(
        "lamps.sv:", r"z\303\244hler.sv:")
    _, _, _, _, report = prove(tmp_path, Yosys(run))
    assert {rule["file"] for rule in report["rules"]} == {"z\u00e4hler.sv"}


# --- what the design is made of (proof_design.py) ------------------------------------------------

def module(*cells, inputs=("clk", "ck2", "rst", "x"), names=()):
    """A design as ``write_json`` writes it. A cell: type, its settings, its signals, its place."""
    bits = {name: number for number, name in enumerate((*inputs, *names), 2)}
    made = {}
    for number, (kind, given, nets, *place) in enumerate(cells):
        connections = {port: [bits.setdefault(name, len(bits) + 2) if name not in ("0", "1")
                              else name for name in ([names] if isinstance(names, str) else names)]
                       for port, names in nets.items()}
        made[f"${number}"] = {
            "type": kind, "parameters": given, "connections": connections,
            "attributes": {"src": place[0]} if place else {},
            "port_directions": {port: "output" if port in ("Q", "Y") else "input"
                                for port in nets}}
    return {"ports": {name: {"direction": "input", "bits": [bits[name]]} for name in inputs},
            "netnames": {name: {"hide_name": 0, "bits": [bit]} for name, bit in bits.items()},
            "cells": made}


def register(clock, d, q, edge="1", **more):
    kind = "$adff" if "ARST" in more else "$dff"
    return kind, {"CLK_POLARITY": edge, "ARST_VALUE": "0"}, {
        "CLK": clock, "D": d, "Q": q, **more}, "a.v:7.3-7.9"


def rule(a, *clocks, enable="1", edges="1"):
    return "$check", {"TRG_ENABLE": "1" if clocks else "0", "TRG_POLARITY": edges}, {
        "TRG": list(clocks), "EN": enable, "A": a}, "a.v:9.3-9.9"


@pytest.mark.parametrize(("cells", "clocks", "said"), [
    ([register("clk", "x", "q"), rule("q", "clk")], ["clk"], None),
    ([register("clk", "x", "q"), rule("q")], ["clk"], None),
    ([rule("x")], [], None),
    ([register("clk", "x", "q"), register("ck2", "q", "r"), rule("r")], ["clk", "ck2"],
     "This design has more than one clock: clk and ck2."),
    ([register("clk", "x", "q"), rule("q", "ck2")], ["clk", "ck2"],
     "This design has more than one clock: clk and ck2."),
    ([register("clk", "x", "q"), register("clk", "x", "r", "0"), rule("r")], ["clk"],
     "This design uses both edges of its clock clk."),
    ([register("clk", "x", "half"), register("half", "x", "r"), rule("r")], ["clk", "half"],
     "This design has more than one clock: clk and half."),
    ([("$and", {}, {"A": "clk", "B": "x", "Y": "gated"}), register("gated", "x", "q"), rule("q")],
     ["gated"], "This design makes its clock itself: gated."),
    ([register("clk", "x", "q"), ("$and", {}, {"A": "clk", "B": "q", "Y": "y"}), rule("y")],
     ["clk"], "This design uses its clock clk also as a value.")])
def test_the_clocks_are_found_in_the_design_and_not_in_its_text(cells, clocks, said):
    found = proof_design.look(module(*cells), ticked=False)
    assert (found.clocks, found.several, found.doubts) == (clocks, said is not None, [])
    assert found.notes == ([f"{said} Every clock ticks at its own time in this proof."] if said
                           else [])


def test_an_output_that_carries_the_clock_out_needs_no_second_mode():
    out = ("$and", {}, {"A": "clk", "B": "x", "Y": "out"})
    assert not proof_design.look(module(out, register("clk", "x", "q"), rule("q")), False).several


def low(*cell):
    """The same register, and its reset is on while it is 0."""
    return cell[0], {**cell[1], "ARST_POLARITY": "0"}, *cell[2:]


ASSUME = ("$check", {"TRG_ENABLE": "0", "TRG_POLARITY": "0", "FLAVOR": "assume"},
          {"TRG": [], "EN": "1", "A": "x"})
BOTH = ("$and", {}, {"A": "rst", "B": "ck2", "Y": "two"})
EITHER = ("$or", {}, {"A": "rst", "B": "ck2", "Y": "any"})
LATCH = ("$dlatch", {}, {"EN": "x", "D": "ck2", "Q": "l"}, "a.v:5.3-5.9")


@pytest.mark.parametrize(("cells", "between", "said"), [
    ([register("clk", "x", "q", ARST="rst")], 2, "the asynchronous reset rst"),
    # Two inputs can be on at one moment, unless an assumption could forbid it.
    ([register("clk", "x", "q", "0", ARST="rst"),
      register("clk", "x", "r", "0", ARST="ck2")], 2,
     "the asynchronous reset ck2 and the asynchronous reset rst"),
    ([register("clk", "x", "q", ARST="rst"), register("clk", "x", "r", ARST="ck2"), ASSUME], 3,
     "the asynchronous reset ck2 and the asynchronous reset rst"),
    # A reset synchronizer goes along with the reset of its own register, other logic does not.
    ([low(*register("clk", "1", "s", ARST="rst")), low(*register("clk", "x", "q", ARST="s"))], 2,
     "the asynchronous reset rst"),
    ([low(*register("clk", "1", "s", ARST="rst")), register("clk", "x", "q", ARST="s")], 3,
     "the asynchronous reset rst"),
    ([register("clk", "x", "q", ARST="rst"), BOTH, register("clk", "x", "r", ARST="two")], 3,
     "the asynchronous reset ck2 and the asynchronous reset rst"),
    ([register("clk", "x", "q", ARST="rst"), EITHER, register("clk", "x", "r", ARST="any")], 2,
     "the asynchronous reset ck2 and the asynchronous reset rst"),
    ([register("clk", "x", "q", ARST="rst"), low(*register("clk", "x", "r", ARST="rst"))], 3,
     "the asynchronous reset rst"),
    ([register("clk", "l", "q"), LATCH], 2, "the latch l"),
    ([register("clk", "l", "q", ARST="rst"), LATCH], 3,
     "the asynchronous reset rst and the latch l")])
def test_a_reset_and_a_latch_can_change_between_two_edges_of_the_clock(cells, between, said):
    """With only one step for each edge the solver never sees a reset that comes and goes there."""
    edge = int(cells[0][1]["CLK_POLARITY"])
    found = proof_design.look(module(*cells, rule("q")), False)
    assert (found.alone, found.several, found.between) == (("clk", edge), False, between)
    note, = found.notes
    assert said in note and note.endswith(
        " can change at any time, also between two edges of the clock clk.")
    # A full round before the first edge, and one behind the last edge.
    assert found.frames(0) == between and found.frames(4) == 5 * between
    assert [found.steps(found.frames(steps)) for steps in (0, 1, 7)] == [0, 1, 7]
    assert found.steps(found.frames(4) - 1) == 3
    ticked = proof_design.look(module(*cells, rule("q")), True)
    assert ticked.several and ticked.alone is None and ticked.between == between
    assert ticked.notes == ["Every clock ticks at its own time in this proof."]
    assert ticked.frames(4) == 5 * between and ticked.steps(ticked.frames(4)) == 4


def test_a_rule_beside_an_asynchronous_reset_lets_the_clock_tick_by_itself_too():
    found = proof_design.look(module(register("clk", "x", "q"), rule(
        "q", "clk", "rst", enable="0", edges="11")), False)
    assert found.alone == ("clk", 1) and found.splits and not found.several


def test_latches_in_a_row_are_a_doubt():
    """Values can run through them without an end while the clock stands still."""
    other = ("$dlatch", {}, {"EN": "rst", "D": "l", "Q": "k"}, "a.v:6.3-6.9")
    own = ("$dlatch", {}, {"EN": "x", "D": "l", "Q": "l"}, "a.v:5.3-5.9")
    clocked = [("$dlatch", {}, {"EN": "clk", "D": "x", "Q": "l"}),
               ("$not", {}, {"A": "clk", "Y": "low"}),
               ("$dlatch", {}, {"EN": "low", "D": "l", "Q": "k"})]
    found = [proof_design.look(module(register("clk", "x", "q"), *cells, rule("q")), False).doubts
             for cells in ([LATCH], [LATCH, other], [own], clocked)]
    assert [len(doubts) for doubts in found] == [0, 1, 1, 0]
    assert found[1][0].line == 6 and found[1][0].message.startswith(
        "Not checked, because the latch k takes its value from the latch l.")


@pytest.mark.parametrize(("size", "first", "address", "goes_past"), [
    (4, 0, ("x", "ck2"), False), (4, 0, ("x", "ck2", "rst"), True),
    (4, 0, ("x", "ck2", "0"), False), (4, 4, ("x", "ck2", "1"), False),
    (4, 4, ("x", "ck2", "rst"), True),
    # The words 5 to 7 are any value for the solver too, so nothing has to be done.
    (5, 0, ("x", "ck2", "rst"), False)])
def test_an_address_that_goes_past_a_memory_is_named(size, first, address, goes_past):
    made = module(("$memrd", {"MEMID": "\\ram"}, {"ADDR": address, "DATA": "q"}),
                  register("clk", "q", "r"), rule("r"))
    memories = {"ram": {"width": 1, "start_offset": first, "size": size}}
    found = proof_cells.ends(proof_design.Netlist(made), memories)
    assert (len(found) == 1) == goes_past
    if found:
        assert proof_cells.ends_note(found) == (
            "An address can go past the last word of ram (4 words). In this proof such a read "
            "gives any value, and such a write changes any word or none. A simulation reads x and "
            "writes nothing.")


def test_a_value_that_changes_together_with_a_clock_made_from_a_register_is_a_doubt():
    cells = [register("clk", "x", "half"), register("clk", "x", "c"), register("half", "c", "n"),
             rule("n")]
    doubt, = proof_design.look(module(*cells), False).doubts
    assert doubt.message.startswith(
        "Not checked, because a register makes the clock half, and n takes over c, which changes "
        "at the same moment.")
    assert (doubt.file, doubt.line, doubt.category) == ("a.v", 7, "not_checked")
    # A counter of its own clock is right.
    assert not proof_design.look(module(
        cells[0], register("half", "n", "n"), rule("n")), False).doubts


def test_a_rule_in_the_reset_part_is_a_doubt_and_one_behind_else_is_not():
    def look(enable, about="q"):
        return proof_design.look(module(
            register("clk", "x", "q", ARST="rst"),
            ("$logic_not", {}, {"A": "rst", "Y": "off"}),
            ("$and", {}, {"A": "off", "B": "x", "Y": "both"}),
            rule(about, "clk", "rst", enable=enable, edges="11")), False).doubts
    # While the reset is on, both of these are 0: the rule stands behind else.
    assert look("off") == look("both") == []
    assert "stands in the reset part of a block" in look("rst")[0].message
    # Before the if it counts at both edges, with the values before the edge: right, unless it is
    # about the reset.
    assert look("1") == [] and look("1", "off")


RULE_IN_A_BLOCK = """module \\m
  wire \\n
  cell $check $assert$1
    parameter \\TRG_WIDTH 2
    connect \\EN $assert$1_EN
    connect \\A \\ok
  end
  attribute \\src "a.v:3.3-6.9"
  process $proc$1
    assign { } { }
    assign $0\\n \\n
    assign $assert$1_EN 1'0
    attribute \\src "a.v:4.5-5.9"
    switch \\rst
      case 1'1
        assign $0\\n 1'0
      case 
        assign $0\\n \\x
        assign $assert$1_EN 1'1
    end
    sync posedge \\clk
      update \\n $0\\n
    sync posedge \\rst
      update \\n $0\\n
  end
end
"""


def test_the_condition_of_a_rule_in_a_block_with_a_reset_gets_a_block_without_a_clock():
    """``proc`` leaves out the reset in such a block, and with it the ``if`` around a rule."""
    made = proof_design.split_rules(RULE_IN_A_BLOCK)
    first, second = made.split("  process ")[1:]
    assert "$assert$1_EN" not in first and "sync posedge \\clk" in first
    assert "switch \\rst" in second and second.count("assign $assert$1_EN") == 2
    assert "$0\\n" not in second and second.rstrip().endswith("sync always\n  end\nend")
    one_clock = RULE_IN_A_BLOCK.replace("TRG_WIDTH 2", "TRG_WIDTH 1")
    assert proof_design.split_rules(one_clock) == one_clock


@pytest.mark.parametrize(("lines", "names"), [
    (["connect \\w \\a", "connect \\w \\b"], ["w"]),
    (["connect \\w 1'0", "connect \\w 1'1"], ["w"]),
    (["connect \\v [1:0] 2'10", "connect \\v [3:2] 2'01"], []),
    (["connect \\v [1:0] 2'10", "connect \\v [2:1] 2'01"], ["v"]),
    (["connect { \\w \\v [0] } { \\a \\b }", "connect \\v 4'0000"], ["v"]),
    (["connect \\a \\b"], ["a"]),  # an input that the design sets too
    (["connect \\w \\a", "connect \\w 1'z"], []),
    (["connect \\w 1'z"], [])])
def test_each_bit_of_a_signal_is_set_once(lines, names):
    design = "\n".join(["module \\m", "  wire input 1 \\a", "  wire input 2 \\b",
                        "  wire width 4 \\v", "  wire \\w", *(f"  {line}" for line in lines),
                        "end"])
    found, left = proof_design.set_twice(design, {})
    assert found == names
    # A line that only lets go of a wire goes away when another one sets it, else it stays.
    assert ("1'z" in left) == (lines == ["connect \\w 1'z"])


def test_the_output_of_a_cell_and_a_line_set_one_signal():
    design = ("module \\m\n  wire \\w\n  cell $dff $1\n    connect \\D \\w\n    connect \\Q \\w\n"
              "  end\n  connect \\w 1'0\nend")
    assert proof_design.set_twice(design, {"$dff": {"Q"}})[0] == ["w"]
    assert proof_design.set_twice(design, {"$dff": set()})[0] == []


# --- what a simulation reads in another way (proof_source.py) ------------------------------------

def dump(text, name="a.v"):
    return f"-- Verilog code after preprocessor --\n`file_push \"{name}\"\n{text}\n`file_pop\n"


@pytest.mark.parametrize(("text", "line", "written"), [
    ("module m;\ninitial begin r = 1;\n #20 r = 0; end\nendmodule", 3, "#20"),
    ("module m;\nwire #3 w = x;\nendmodule", 2, "#3"),
    ("module m;\nassign #(1.5) w = x;\nendmodule", 2, "#(1.5)"),
    ("module m;\nalways @(posedge clk)\n q = #1 d;\nendmodule", 3, "#1"),
    ("module m;\nalways @(posedge clk) begin\n #1 q <= d; end\nendmodule", 3, "#1"),
    ("module m;\nalways #5 q = !q;\nendmodule", 2, "#5"),
    ("module m;\ntask t; begin\n #4; end endtask\nendmodule", 3, "#4"),
    ("module m;\nand #2 g (w, a, b);\nendmodule", 2, "#2")])
def test_a_delay_is_not_left_out_without_a_word(text, line, written):
    (doubt,), notes = proof_source.delays(dump(text))
    assert (doubt.file, doubt.line, notes) == ("a.v", line, [])
    assert f"a proof knows no time and leaves out {written}." in doubt.message
    assert doubt.category == "not_checked"


@pytest.mark.parametrize("text", [
    "kid #(3) a (q); kid #(.W(4), .D(2)) b (x);",
    "// wait #20\n/* #3 */ initial $display(\"#30\");",
    "module kid #(parameter W = 1) (input a); endmodule"])
def test_a_number_sign_that_is_no_delay_is_left_alone(text):
    assert proof_source.delays(dump(text)) == ([], [])


def test_a_delay_behind_the_arrow_of_a_register_is_only_said():
    text = "always @(posedge clk) begin\n if (x) q <= #1 d; else q <= #1 0;\nend"
    assert proof_source.delays(dump(text)) == ([], [
        "The proof leaves out #1 in a.v, line 2 and 1 more such delays. It looks at whole clock "
        "cycles and knows no time."])


def test_a_place_behind_an_included_file_keeps_its_line():
    inner = "`file_push \"b.vh\"\nwire q;\n`file_pop\n"
    (doubt,), _ = proof_source.delays(dump(f"module m;\n{inner}wire #3 w = x;\nendmodule"))
    assert doubt.file == "a.v"


def fill(order, first, words, enable="4'1111", place="4.5-4.30", width=4):
    data = "".join(f"{word:0{width}b}" for word in reversed(words))
    return (f'  attribute \\src "a.v:{place}"\n  cell $meminit_v2 $meminit${order}\n'
            f'    parameter \\WORDS {len(words)}\n    parameter \\MEMID "\\\\r"\n'
            f"    parameter \\ABITS 32\n    parameter \\WIDTH {width}\n"
            f"    parameter \\PRIORITY {order}\n    connect \\ADDR {first}\n"
            f"    connect \\DATA {len(data)}'{data}\n    connect \\EN {enable}\n  end\n")


def start_values(design):
    """The words of the memory when the last one wins."""
    words = {}
    for cell in sorted(proof_source._fills(design.split("\n")).get("\\r", []),
                       key=lambda cell: cell.order):
        words |= {cell.first + at: int(word, 2) for at, word in enumerate(cell.words)}
    return words


def memory(*fills):
    return "module \\m\n  memory width 4 size 4 \\r\n" + "".join(fills) + "end\n"


@pytest.mark.parametrize(("file", "tool", "words"), [
    ("@2 3 4\n@0 1 2\n", fill(5, 2, [3, 4]), {0: 1, 1: 2, 2: 3, 3: 4}),
    ("1 2 3 4 @3 5\n", fill(5, 0, [1, 2, 3, 4]), {0: 1, 1: 2, 2: 3, 3: 5}),
    ("1 2 // @0\n@3 7\n", fill(5, 0, [1, 2]) + fill(6, 3, [7]), {0: 1, 1: 2, 3: 7}),
    ("1 2 3 4\n", fill(5, 0, [1, 2, 3, 4]), {0: 1, 1: 2, 2: 3, 3: 4})])
def test_a_data_file_is_read_as_a_simulation_does(file, tool, words):
    """Yosys stops at the last word of a memory, and what comes behind it in the file is lost."""
    made, doubts = proof_source.in_file_order(memory(tool), {"d.mem": file, "a.v": "module m;"})
    assert (start_values(made), doubts) == (words, [])


def test_a_data_file_that_cannot_be_followed_is_a_doubt():
    _, (doubt,) = proof_source.in_file_order(memory(fill(5, 0, [1])), {"d.mem": "@1 2 @0 1"})
    assert "d.mem names its words in an order (@)" in doubt.message
    _, (doubt,) = proof_source.in_file_order(memory(fill(5, 0, [1, 2])), {"d.mem": "1 2 @9 1"})
    assert "in an order (@)" in doubt.message or "does not have" in doubt.message


def test_a_file_that_is_loaded_below_a_loop_wins():
    """Yosys loads the file first, also when a loop above that line clears the memory."""
    clear = "".join(fill(6 + at, at, [0], "$memwr$\\r$1_EN", "3.9-3.17") for at in range(4))
    load = fill(5, 0, [1, 2, 3, 4], place="{}.5-{}.30")
    below = proof_source.in_file_order(memory(load.replace("{}", "4"), clear), {})
    orders = [line for line in below[0].split("\n") if "PRIORITY" in line]
    assert orders[0].endswith(" 5") and [line[-1] for line in orders[1:]] == list("1234")
    above = memory(load.replace("{}", "2"), clear)
    assert proof_source.in_file_order(above, {}) == (above, [])
    # A file inside of the loop stands in no order at all.
    mixed = memory(load.replace("{}", "4"), clear,
                   *(fill(10 + at, at, [0], "$memwr$\\r$2_EN", "5.9-5.17") for at in range(2)),
                   fill(12, 3, [0], "$memwr$\\r$1_EN", "3.9-3.17"))
    _, (doubt,) = proof_source.in_file_order(mixed, {})
    assert "in an order that the tool cannot follow" in doubt.message


def test_a_file_that_is_loaded_only_if_a_signal_says_so_is_a_doubt():
    load = "$readmemh(\"d.mem\", r);"
    assert proof_source.loaded_under_condition(dump(
        f"parameter FILE = \"\", ON = 1; initial begin if (FILE != \"\" && ON) {load} end")) == []
    doubt, = proof_source.loaded_under_condition(dump(f"reg q;\ninitial if (q)\n {load}"))
    assert (doubt.line, "only if q says so" in doubt.message) == (3, True)


def test_the_files_that_the_tool_has_read_are_named():
    assert proof_source.opened('R/read.il: a.v data/my\\ words.mem "R/source.txt"\n') == [
        "a.v", "data/my words.mem", "R/source.txt"]


@pytest.mark.parametrize(("line", "said"), [
    ("Warning: found logic loop in module m:", None),
    ("a.v:3: Warning: Identifier `\\w' is implicitly declared.", None),
    ("a.v:3: Warning: Range select out of bounds on signal `\\v': Setting result bit to undef.",
     None),
    ("a.v:3: Warning: Range [7:4] select out of bounds on signal `\\v': Setting 2 MSB bits to "
     "undef.", None),
    ("Warning: Replacing memory \\r with list of registers. See a.v:3, a.v:4", None),
    ("Warning: Resizing cell port m.k.a from 2 bits to 4 bits.", None),
    ("a.v:3: Warning: Yosys has only limited support for tri-state logic at the moment.", None),
    ("a.v:3: Warning: Ignoring call to system task $dumpvars.", None),
    ("a.v:3: Warning: Ignoring call to system task $release.", "the tool leaves out $release"),
    ("a.v:3: Warning: Identifier `\\u.c' is implicitly declared.", "reads u.c inside another"),
    ("a.v:3: Warning: Identifier `\\$urandom' is implicitly declared.", "does not know $urandom"),
    ("a.v:3: Warning: Identifier `$time' is implicitly declared.", "does not know $time"),
    ("Ignoring something.", '"Ignoring something"'),
    ("Solving problem with 4 variables and 9 clauses..", None)])
def test_only_warnings_with_a_known_reason_are_harmless(line, said):
    found = proof_warnings.unknown([line, line])
    assert len(found) == (said is not None)
    if said:
        assert said in found[0].message and found[0].message.startswith("Not checked, because ")
        assert found[0].line == (3 if line.startswith("a.v") else None)


def test_each_harmless_warning_says_why():
    assert all(len(why) > 10 for why in proof_warnings.HARMLESS.values())
