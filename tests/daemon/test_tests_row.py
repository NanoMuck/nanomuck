"""One row out of all tests of a project (nanomuckd/tests_row.py), and the runs behind it."""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import project_tests, tests_row
from nanomuckd.design_hierarchy import hierarchy, index_project, wrong_top
from nanomuckd.freshness import settings_digest
from nanomuckd.jobs.manager import UNOWNED_STAGE
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.overview import overview
from nanomuckd.projects import ProjectService
from nanomuckd.signoff import assess_signoff
from nanomuckd.start_checks import open_points, start_question
from nanomuckd.tests_row import one_row, part

START = datetime(2026, 12, 1, tzinfo=UTC)
BENCH = "module {0};\n  initial begin $display(\"PASS\"); $finish; end\nendmodule\n"
PASS, FAIL, SILENT = ["PASS: 3 checks"], ["FAIL: y is 0"], ["y is 0"]
NAMES = ("Counts up", "Reset", "Random steps")


class ThreeTests:
    """A counter with three tests. The descriptor is handed over as it is; ``save`` writes it into
    the project file, for what opens that file itself."""

    def __init__(self, folder: Path) -> None:
        self.projects = ProjectService()
        self.made = self.projects.create(str(folder), "Several", "counter")
        self.root, self.runs = Path(self.made.root), 0
        self.descriptor = deepcopy(self.made.descriptor)
        for name in ("reset_tb", "random_tb"):
            self.file(f"tb/{name}.sv", BENCH.format(name))
        self.descriptor["design"]["testbenches"] += ["tb/reset_tb.sv", "tb/random_tb.sv"]
        self.descriptor["simulation"] |= {
            "name": NAMES[0], "files": ["tb/counter_tb.sv"], "moreTests": [
                {"name": NAMES[1], "top": "reset_tb", "files": ["tb/reset_tb.sv"]},
                {"name": NAMES[2], "top": "random_tb", "files": ["tb/random_tb.sv"]}]}

    def file(self, name: str, text: str) -> None:
        (self.root / name).write_text(text, encoding="utf-8")

    def save(self) -> None:
        self.projects.replace_descriptor(self.projects.open(self.made.descriptorPath),
                                         self.descriptor)

    def change(self, name: str) -> None:
        self.file(name, (self.root / name).read_text(encoding="utf-8") + "// new\n")

    @property
    def project(self) -> ProjectInfo:
        return self.made.model_copy(update={"descriptor": self.descriptor})

    def run(self, name: str | None, printed: list[str], status: str = "succeeded",
            tool: str = "verilator", **more) -> str:
        """A saved run of this test on the files and settings of now, one minute after the last."""
        tests = project_tests.tests_of(self.descriptor)
        test = next((one for one in tests if one.name == name), tests[0])
        seen = project_tests.view(self.project, test)
        self.runs += 1
        begun, job_id = START + timedelta(minutes=self.runs), f"sim-{self.runs}"
        folder = self.root / ".wafersmith" / "runs" / job_id
        folder.mkdir(parents=True)
        over = status in {"succeeded", "failed", "cancelled"}
        job = Job(**{
            "id": job_id, "kind": "simulation", "projectRoot": self.made.root, "status": status,
            "projectName": "Several", "createdAt": begun, "startedAt": begun,
            "stage": "complete" if over else "run", "benchId": test.settings["top"],
            "completedAt": begun + timedelta(seconds=3.4) if over else None,
            "inputFingerprint": self.projects.input_fingerprint(seen),
            "settingsDigest": settings_digest(seen.descriptor, "simulation"),
            "test": name and {"name": name}, "toolVersions": {tool: tool}, "commands": [[tool], [
                "sim"]], "logs": [f"$ {tool}", "$ sim", *printed]} | more)
        (folder / "job.json").write_text(job.model_dump_json(), encoding="utf-8")
        return job_id

    def seen(self, **more) -> dict:
        return overview(self.project, self.projects, **more)

    def row(self, **more) -> dict:
        return next(one for one in self.seen(**more)["results"] if one["kind"] == "simulation")

    def states(self) -> dict[str, str]:
        return {one["label"]: one["state"] for one in self.row()["parts"]}


@pytest.fixture
def several(tmp_path: Path) -> ThreeTests:
    return ThreeTests(tmp_path)


def parts(*states: str) -> list[dict]:
    """The entry of each test, named A, B, ...: "failed", "stale:failed", "passed?" for one that
    did not say it."""
    made = []
    for number, word in enumerate(states):
        state, _, before = word.rstrip("?").partition(":")
        run = {} if state == "not_run" else {
            "job": f"sim-{number}", "status": "succeeded", "waveform": f"{number}.vcd",
            "createdAt": f"2026-12-01T00:0{9 - number}:00Z", "checked": not word.endswith("?")}
        made.append(part(project_tests.ProjectTest("ABCDEFGH"[number], number, {}), {
            "state": state, "detail": word, **run,
            **({"underlying": before, "staleReason": f"{number}.v changed since"}
               if before else {})}))
    return made


@pytest.mark.parametrize(("states", "state", "detail", "job", "checked"), [
    (["passed", "running", "failed"], "running", "Test 2 of 3 is running: B.", "sim-1", True),
    (["passed", "failed", "stale:passed", "failed", "not_run", "review"], "failed",
     "2 of 6 tests failed: B and D.", "sim-1", True),
    (["failed"] * 7, "failed", "7 of 7 tests failed: A, B, C and 4 more.", "sim-0", True),
    (["passed", "review?", "stale:failed"], "review", "1 of 3 tests needs a look: B.", "sim-1",
     False),
    (["review", "review", "passed"], "review", "2 of 3 tests need a look: A and B.", "sim-0", True),
    (["stale:failed", "stale:passed", "stale:failed", "passed", "passed", "not_run"], "stale",
     "3 of 6 tests are out of date. 2 of them had failed: A and C.", "sim-0", True),
    (["passed", "stale:failed"], "stale", "1 of 2 tests is out of date. It had failed: B.",
     "sim-1", True),
    (["stale:passed", "stale:review"], "stale", "Both tests are out of date.", "sim-0", True),
    (["passed", "not_run", "passed"], "not_run", "1 of 3 tests has not run yet: B.", None, True),
    (["not_run", "passed", "not_run"], "not_run", "2 of 3 tests have not run yet: A and C.", None,
     True),
    (["not_run"] * 3, "not_run", "None of the 3 tests has run yet.", None, True),
    (["passed", "passed?", "passed"], "passed",
     "2 of 3 tests passed. B did not say whether it passed.", "sim-0", False),
    (["passed?", "passed", "passed?"], "passed",
     "1 of 3 tests passed. A and C did not say whether they passed.", "sim-0", False),
    (["passed?", "passed?"], "passed",
     "Both tests ended, but none of them said whether it passed.", "sim-0", False),
    (["passed"] * 6, "passed", "All 6 tests passed.", "sim-0", True),
    (["passed", "passed"], "passed", "Both tests passed.", "sim-0", True),
])
def test_the_first_state_that_fits_speaks_for_all(states: list[str], state: str, detail: str,
                                                  job: str | None, checked: bool) -> None:
    row = one_row(parts(*states))
    assert (row["state"], row["detail"], row.get("job"), row["checked"]) == (
        state, detail, job, checked)
    assert (row["kind"], row["label"], len(row["parts"])) == ("simulation", "RTL simulation",
                                                              len(states))
    assert ("waveform" in row, "createdAt" in row) == (job is not None,) * 2


def test_an_old_row_says_why_and_what_was_there_before() -> None:
    row = one_row(parts("passed", "stale:passed", "stale:failed"))
    assert (row["staleReason"], row["underlying"]) == ("1.v changed since", "failed")
    assert one_row(parts("stale:passed", "stale:review"))["underlying"] == "review"
    assert "underlying" not in one_row(parts("passed", "failed"))


@pytest.mark.parametrize(("states", "detail"), [
    (["ended", "running", "waiting"], "Test 2 of 3 is running: Reset."),
    (["ended", "ended", "waiting"], "Test 3 of 3 is running: Random steps."),   # between two
    (["ended", "ended", "not_started"], "Test 3 of 3 is running: Random steps."),
])
def test_a_list_at_work_is_running_also_between_two_tests(states: list[str], detail: str) -> None:
    listed = {"status": "running", "tests": [
        {"name": name, "state": state} for name, state in zip(NAMES, states, strict=True)]}
    row = one_row(parts("failed", "passed", "not_run"), listed)
    assert (row["state"], row["detail"], row.get("job")) == ("running", detail, None)
    done = one_row(parts("failed", "passed", "not_run"), {**listed, "status": "done"})
    assert done["state"] == "failed"


def test_every_test_has_to_pass(several: ThreeTests) -> None:
    assert several.row()["detail"] == "None of the 3 tests has run yet."
    first = several.run(NAMES[0], PASS)
    several.run(NAMES[1], PASS)
    row = several.row()
    assert (row["state"], row["detail"]) == ("not_run", "1 of 3 tests has not run yet: Random "
                                                        "steps.")
    last = several.run(NAMES[2], PASS)
    row = several.row()
    assert (row["state"], row["detail"], row["checked"], row["job"]) == (
        "passed", "All 3 tests passed.", True, last)
    entry = row["parts"][0]
    assert {key: entry[key] for key in ("mode", "label", "state", "failed", "job", "seconds",
                                        "checked")} == {
        "mode": NAMES[0], "label": NAMES[0], "state": "passed", "failed": False, "job": first,
        "seconds": 3.4, "checked": True}
    assert entry["detail"].startswith("RTL simulation passed.")


def test_a_failed_test_has_failed_until_it_runs_again(several: ThreeTests) -> None:
    for name, printed in zip(NAMES, (PASS, FAIL, PASS), strict=True):
        several.run(name, printed)
    row = several.row()
    assert (row["state"], row["detail"], row["job"]) == ("failed", "1 of 3 tests failed: Reset.",
                                                         "sim-2")
    several.change("tb/reset_tb.sv")
    row = several.row()
    assert (row["state"], row["detail"]) == (
        "stale", "1 of 3 tests is out of date. It had failed: Reset.")
    assert [one["failed"] for one in row["parts"]] == [False, True, False]
    several.run(NAMES[1], PASS)
    assert several.row()["detail"] == "All 3 tests passed."
    assert not any(one["failed"] for one in several.row()["parts"])


def test_a_stopped_or_interrupted_run_is_no_result(several: ThreeTests) -> None:
    several.run(NAMES[0], PASS)
    several.run(NAMES[1], [], "cancelled")
    several.run(NAMES[2], [], "running")
    row = several.row(owned=set)   # the service that began the last one is gone
    assert [(one["state"], one["detail"], one["failed"]) for one in row["parts"][1:]] == [
        ("not_run", "It was stopped. Run it again.", False),
        ("not_run", "It was interrupted. Run it again.", False)]
    assert (row["state"], row["detail"]) == (
        "not_run", "2 of 3 tests have no result: Reset and Random steps.")
    assert row["checked"] and "job" not in row
    # Also when the files have changed since.
    several.change("tb/reset_tb.sv")
    assert several.states()[NAMES[1]] == "not_run"
    assert part(project_tests.tests_of(several.descriptor)[0], {
        "state": "failed", "detail": "x", "stage": UNOWNED_STAGE})["state"] == "not_run"


@pytest.mark.parametrize(("read", "state"), [(False, "passed"), (True, "stale")])
def test_the_result_of_the_first_test_when_a_second_one_comes(several: ThreeTests, read: bool,
                                                              state: str) -> None:
    """A new file changes nothing for the first test. One that it has read until now does."""
    design, simulation = (several.descriptor[key] for key in ("design", "simulation"))
    for key in ("name", "files", "moreTests"):
        del simulation[key]
    design["testbenches"] = ["tb/counter_tb.sv", *(["tb/reset_tb.sv"] if read else [])]
    several.run(None, PASS)
    assert several.row()["state"] == "passed"
    design["testbenches"] = ["tb/counter_tb.sv", "tb/reset_tb.sv"]
    simulation |= {"files": ["tb/counter_tb.sv"], "moreTests": [
        {"name": NAMES[1], "top": "reset_tb", "files": ["tb/reset_tb.sv"]}]}
    assert several.states() == {"counter_tb": state, NAMES[1]: "not_run"}


def test_one_test_that_was_not_run_is_no_pass(several: ThreeTests) -> None:
    for name in NAMES[:2]:
        several.run(name, PASS)
    assert several.row()["state"] == "not_run"


def test_one_unchecked_test_makes_the_row_unchecked(several: ThreeTests) -> None:
    for name, printed in zip(NAMES, (PASS, SILENT, PASS), strict=True):
        several.run(name, printed)
    row = several.row()
    assert (row["state"], row["checked"], row["detail"]) == (
        "passed", False, "2 of 3 tests passed. Reset did not say whether it passed.")
    several.run(NAMES[2], FAIL)
    assert (several.row()["state"], several.row()["checked"]) == ("failed", False)


def test_two_tests_in_two_simulators_do_not_contradict_each_other(several: ThreeTests) -> None:
    """Only two runs of the same test are compared."""
    several.run(NAMES[0], PASS)
    several.run(NAMES[1], FAIL, tool="iverilog")
    several.run(NAMES[2], PASS, tool="iverilog")
    assert "do not agree" not in json.dumps(several.seen())
    several.run(NAMES[2], FAIL)
    seen = several.seen()
    [row] = [one for one in seen["problems"] if "do not agree" in one["message"]]
    assert row["message"].startswith("Random steps: The two simulators do not agree on the same")
    assert (row["job"], several.states()) == ("sim-3", {
        NAMES[0]: "passed", NAMES[1]: "failed", NAMES[2]: "failed"})


def test_each_test_says_its_own_problems(several: ThreeTests) -> None:
    """A line of the circuit that every test warns about is one problem, and it names them."""
    line = "%Warning-WIDTHTRUNC: src/counter.sv:9:5: Operator ADD expects 8 bits"
    several.run(NAMES[0], PASS, logs=["$ verilator", line, "$ sim", *PASS])
    several.run(NAMES[1], FAIL, logs=["$ verilator", line, "$ sim", *FAIL])
    several.run(NAMES[2], [], "failed", error="Verilator did not start.")
    said = [one for one in several.seen()["problems"] if one["source"] == "simulation"]
    [shared] = [one for one in said if one.get("file") == "src/counter.sv"]
    assert [one["label"] for one in shared["seen"]] == [NAMES[1], NAMES[0]]
    assert {one["message"].partition(": ")[0] for one in said if not one.get("file")} == {
        NAMES[1], NAMES[2]}


def test_a_test_with_the_name_of_a_check_is_no_check(several: ThreeTests) -> None:
    """What the clock and reset review found stays in Problems beside a test called "cdc"."""
    several.descriptor["simulation"]["moreTests"][0]["name"] = "cdc"
    review = several.root / ".wafersmith" / "runs" / "cdc-1"
    review.mkdir(parents=True)
    crossing = {"cell": "r1", "signal": "seen", "clock": "clk", "source": "src/counter.sv:7.3",
                "from": ["from the clock slow"]}
    (review / "cdc-report.json").write_text(json.dumps({
        "crossings": [crossing], "startValues": [], "unclassifiedInputs": [], "items": []}),
        encoding="utf-8")
    (review / "job.json").write_text(json.dumps({
        "id": "cdc-1", "kind": "digital_verification", "projectRoot": several.made.root,
        "status": "succeeded", "stage": "complete", "createdAt": START.isoformat(),
        "completedAt": START.isoformat(), "commands": [["yosys"]], "logs": [], "artifacts": [],
        "inputFingerprint": several.projects.input_fingerprint(several.project),
        "settingsDigest": settings_digest(several.descriptor, "digital_verification")}),
        encoding="utf-8")

    def found() -> list[tuple]:
        return [(one["message"], one["line"]) for one in several.seen()["problems"]
                if one.get("job") == "cdc-1"]

    said = found()
    assert len(said) == 1 and said[0][1] == 7
    several.run("cdc", FAIL)
    assert found() == said


def test_the_row_names_the_tests_that_measured_their_lines(several: ThreeTests) -> None:
    names = [one["label"] for one in several.row()["parts"]]
    several.run(names[0], ["PASS: 1 check"], runOptions={"measure": True})
    several.run(names[1], ["PASS: 1 check"])
    assert [one.get("measured") for one in several.row()["parts"]] == [True, None, None]
    several.run(names[0], ["PASS: 1 check"])   # the newest run counts
    assert not any("measured" in one for one in several.row()["parts"])


def test_the_row_of_one_test_says_whether_it_measured(tmp_path: Path) -> None:
    one = ThreeTests(tmp_path)
    del one.descriptor["simulation"]["moreTests"]
    one.save()
    one.run(None, ["PASS: 1 check"])
    assert "measured" not in one.row()
    one.run(None, ["PASS: 1 check"], runOptions={"measure": True})
    assert one.row()["measured"] is True


def test_a_listed_file_that_another_test_includes_makes_it_old(several: ThreeTests) -> None:
    """Also when the project includes no file that is on no list."""
    several.file("tb/tasks.vh", "`define STEPS 3\n")
    several.file("tb/reset_tb.sv", '`include "tasks.vh"\n' + BENCH.format("reset_tb"))
    several.descriptor["design"]["testbenches"].append("tb/tasks.vh")
    several.descriptor["simulation"]["files"].append("tb/tasks.vh")
    for name in NAMES:
        several.run(name, PASS)
    assert set(several.states().values()) == {"passed"}
    several.change("tb/tasks.vh")
    assert several.states() == {NAMES[0]: "stale", NAMES[1]: "stale", NAMES[2]: "passed"}


def test_runs_of_a_removed_test_and_of_an_experiment_count_for_none(several: ThreeTests) -> None:
    several.run("Gone", FAIL, benchId="counter_tb", settingsDigest="other")
    several.run(NAMES[0], FAIL, experiment={"experimentId": "e", "candidateId": "c"})
    assert [runs for _test, runs in tests_row.runs_of([json.loads(path.read_text(encoding="utf-8"))
            for path in several.root.glob(".wafersmith/runs/*/job.json")],
            several.descriptor)] == [[], [], []]
    assert set(several.states().values()) == {"not_run"}


def test_a_run_counts_only_with_the_number_that_its_test_asks_for(several: ThreeTests) -> None:
    further = several.descriptor["simulation"]["moreTests"][0]

    def of_reset() -> list:
        entry = several.row()["parts"][1]
        return [entry.get(key) for key in ("state", "job", "seed", "engine")]

    further["seed"] = 5
    several.run("Reset", FAIL, test={"name": "Reset", "seed": 5})
    # Somebody tried another number by hand: that says nothing about the test with number 5.
    several.run("Reset", PASS, test={"name": "Reset", "seed": 6})
    assert of_reset() == ["failed", "sim-1", 5, "verilator"]
    # Other settings leave the result there, out of date, and any number is right for "new".
    further["seed"] = "new"
    assert of_reset()[0] == "stale"
    several.run("Reset", PASS, test={"name": "Reset", "seed": 7}, tool="iverilog")
    several.run("Reset", FAIL, test={"name": "Reset", "seed": 48213}, tool="iverilog")
    assert of_reset() == ["failed", "sim-4", 48213, "iverilog"]
    del further["seed"]
    several.run("Reset", PASS)
    several.run("Reset", FAIL, test={"name": "Reset", "seed": 7})
    assert of_reset() == ["passed", "sim-5", None, None]


def test_the_only_test_of_a_project_counts_by_its_number_too(tmp_path: Path) -> None:
    alone = ThreeTests(tmp_path)
    alone.descriptor["simulation"] = {"engine": "verilator", "top": "counter_tb", "trace": True}
    old = alone.run(None, PASS)
    row = alone.row()
    assert (row["state"], row["job"], "parts" in row, "seed" in row) == ("passed", old, False,
                                                                         False)
    alone.descriptor["simulation"]["seed"] = 5
    assert (alone.row()["state"], alone.row()["job"]) == ("stale", old)
    counted = alone.run(None, PASS, test={"seed": 5})
    alone.run(None, FAIL, test={"seed": 6})
    assert (alone.row()["state"], alone.row()["job"]) == ("passed", counted)
    # Another module at the top makes the result old, as in every project with one test.
    alone.descriptor["simulation"]["top"] = "reset_tb"
    assert (alone.row()["state"], alone.row()["job"]) == ("stale", "sim-3")


def test_the_service_starts_the_chosen_test(several: ThreeTests, monkeypatch) -> None:
    """Without a name it is the first, and without a simulator the one that the test names."""
    started, numbers = [], []

    async def start(project, *, test, adapter, seed) -> Job:
        started.append((project is several_now, test, type(adapter).__name__))
        numbers.append(seed)
        return Job(id="sim-1", projectRoot=several.made.root, projectName="Several")

    several.descriptor["simulation"]["moreTests"][0]["engine"] = "icarus"
    several_now = several.project
    monkeypatch.setattr(service.project_trust, "require_trust", lambda _project: None)
    monkeypatch.setattr(service.projects, "open", lambda _path: several_now)
    monkeypatch.setattr(service.jobs, "create_simulation", start)
    client = TestClient(service.app)

    def ask(**more):
        return client.post("/api/v1/simulations", json={"descriptorPath": "x", "anyway": True,
                                                        **more})

    for more in ({}, {"engine": "iverilog"}, {"test": "Reset"},
                 {"test": "Reset", "engine": "verilator"}):
        assert ask(**more).status_code == 202, ask(**more).text
    assert started == [(True, NAMES[0], "VerilatorAdapter"), (True, NAMES[0], "IcarusAdapter"),
                       (True, NAMES[1], "IcarusAdapter"), (True, NAMES[1], "VerilatorAdapter")]
    gone = ask(test="Gone")
    assert (gone.status_code, gone.json()["detail"]) == (
        404, 'This project has no test with the name "Gone".')
    assert ask(test="x" * 61).status_code == 422 and len(started) == 4
    assert ask(test="Reset", seed=48213).status_code == 202 and numbers == [None] * 4 + [48213]
    for wrong in (0, 2147483648, "new", 1.5):
        assert ask(seed=wrong).status_code == 422, wrong
    assert len(started) == 5


def test_a_model_in_two_tests_is_no_double_module(several: ThreeTests) -> None:
    """The design tree shows the first test. The others can have a model with the same name."""
    for name, wire in (("a", 0), ("b", 1)):
        several.file(f"tb/model_{name}.sv",
                     f"module model(output y);\n  assign y = 1'b{wire};\nendmodule\n")
    several.descriptor["design"]["testbenches"] += ["tb/model_a.sv", "tb/model_b.sv"]
    first, reset = (several.descriptor["simulation"],
                    several.descriptor["simulation"]["moreTests"][0])
    first["files"].append("tb/model_a.sv")
    reset["files"].append("tb/model_b.sv")
    modules, _, warnings = index_project(several.project, several.projects, "simulation")
    assert modules["model"].file == "tb/model_a.sv" and not warnings
    assert "reset_tb" not in modules and "counter" in modules
    tree = hierarchy(several.project, several.projects, "simulation")
    assert (tree["tree"]["module"], tree["warnings"]) == ("counter_tb", [])
    # A run of the other test sees its own model.
    seen = project_tests.view(several.project, project_tests.tests_of(several.descriptor)[1])
    assert index_project(seen, several.projects, "simulation")[0]["model"].file == (
        "tb/model_b.sv")


@pytest.mark.parametrize(("name", "kind"), [
    ("INVx1_ASAP7_75t_R", "cell"), ("RM_IHPSG13_1P_256x8_c3_bm_bist", "cell"),
    ("bondpad_70x70", "cell"), ("fakeram45_64x32", "cell"), ("fakeram_64x32", "cell"),
    ("sky130_fd_sc_hd__inv_2", "cell"), ("my_ASAP7_block", "missing"), ("bondpads", "missing"),
    ("fakeramp", "missing")])
def test_a_cell_of_a_kit_is_not_called_missing(tmp_path: Path, name: str, kind: str) -> None:
    """The check before a run lets it pass, and the design tree called it not defined."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Cells", "counter")
    design = project.descriptor["design"]
    Path(project.root, design["sources"][0]).write_text(
        f"module {design['top']}(input a, output y);\n  {name} u (.A(a), .Y(y));\nendmodule\n",
        encoding="utf-8")
    seen = hierarchy(project, projects)
    assert [child["kind"] for child in seen["tree"]["children"]] == [kind]
    assert any(name in issue for issue in seen["issues"]) == (kind == "missing")


def test_the_question_names_the_failed_tests(several: ThreeTests) -> None:
    """One point before a build, with all that failed in it, and it opens the first of them."""
    several.descriptor["asic"].pop("sdc", None)

    def said() -> list[tuple]:
        return [(one["message"], one["job"]) for one in start_question(
            several.project, several.projects, "asic_flow") if one["id"] == "test"]

    for name in NAMES:
        several.run(name, PASS)
    assert said() == []
    several.run(NAMES[1], FAIL)
    several.run(NAMES[2], FAIL)
    assert said() == [("2 of 3 tests failed: Reset and Random steps.", "sim-4")]
    # A list of tests that runs now has the word, as in the overview.
    listed = {"status": "running", "tests": [{"name": name, "state": "running"} for name in NAMES]}
    assert not [one for one in start_question(several.project, several.projects, "asic_flow",
                                              at_work=lambda: listed) if one["id"] == "test"]


def test_two_tests_ask_one_question(several: ThreeTests) -> None:
    """A module of the circuit that stands in two files is one question for all tests, and a model
    in the files of two tests is none."""
    for name, wire in (("a", 0), ("b", 1)):
        several.file(f"tb/model_{name}.sv",
                     f"module model(output y);\n  assign y = 1'b{wire};\nendmodule\n")
        several.file(f"src/part_{name}.sv",
                     f"module part(output y);\n  assign y = 1'b{wire};\nendmodule\n")
    simulation = several.descriptor["simulation"]
    several.descriptor["design"]["testbenches"] += ["tb/model_a.sv", "tb/model_b.sv"]
    for test, name in zip((simulation, *simulation["moreTests"]), "ab ", strict=True):
        test["files"] += [f"tb/model_{name}.sv"] if name.strip() else []
        top = test["top"]
        several.file(f"tb/{top}.sv", f"module {top};\n  wire p, m;\n  part u_part(p);\n"
                     + "  model u_model(m);\n" * bool(name.strip())
                     + "  initial $finish;\nendmodule\n")

    def asked(**more) -> list[str]:
        return [one["message"] for one in start_question(several.project, several.projects,
                                                         "simulation", **more)]

    assert asked() == []
    several.descriptor["design"]["sources"] += ["src/part_a.sv", "src/part_b.sv"]
    [said] = asked()
    assert "part" in said and "This run takes the first one, src/part_a.sv." in said
    simulation["moreTests"][1]["engine"] = "icarus"   # and there the run stops at it
    [said] = asked()
    assert said.endswith("Icarus Verilog stops at this.")


def test_each_test_is_looked_at_with_its_own_files(several: ThreeTests) -> None:
    """The top of a further test is its own setting, and a module that one test has is missing in
    another."""
    assert not [one for one in open_points(several.project, several.projects)
                if one["severity"] == "error"]
    more = several.descriptor["simulation"]["moreTests"]
    more[0]["top"] = "rest_tb"
    [wrong] = [one for one in open_points(several.project, several.projects) if "useTop" in one]
    assert wrong["useTop"] == {"at": "simulation.moreTests.0.top", "names": ["reset_tb"]}
    assert wrong["message"].startswith("No file of the simulation has the module rest_tb.")
    more[0]["top"] = "reset_tb"
    several.descriptor["simulation"]["top"] = "count_tb"
    [wrong] = [one for one in open_points(several.project, several.projects) if "useTop" in one]
    assert wrong["useTop"] == {"at": "simulation.top", "names": ["counter_tb"]}


def with_model(several: ThreeTests, owner: int, user: str) -> None:
    """``user`` places the module model, which stands in a file that only test ``owner`` names."""
    several.file("tb/model.sv", "module model(output y);\n  assign y = 1'b0;\nendmodule\n")
    several.file(f"tb/{user}.sv", f"module {user};\n  wire m;\n  model u(m);\n"
                                  "  initial $finish;\nendmodule\n")
    several.descriptor["design"]["testbenches"].append("tb/model.sv")
    simulation = several.descriptor["simulation"]
    [simulation, *simulation["moreTests"]][owner]["files"].append("tb/model.sv")


def test_the_tree_names_the_test_that_has_the_file(several: ThreeTests) -> None:
    """The file is on the list of the project. "Add it" would change nothing."""
    with_model(several, 1, "counter_tb")

    def problem() -> dict:
        tree = hierarchy(several.project, several.projects, "simulation")
        [found] = [one for one in tree["problems"] if "model" in one["message"]]
        return found

    found = problem()
    assert found["message"] == "Module model is in tb/model.sv, which only the test Reset uses"
    assert found["hint"] == "Add it to the files of this test too." and "useFile" not in found
    several.descriptor["simulation"]["moreTests"][1]["files"].append("tb/model.sv")
    assert problem()["message"] == ("Module model is in tb/model.sv, which only the tests Reset "
                                    "and Random steps use")
    # A file that no list names is offered as before.
    several.descriptor["design"]["testbenches"].remove("tb/model.sv")
    for test in several.descriptor["simulation"]["moreTests"]:
        test["files"] = test["files"][:1]
    assert problem()["useFile"] == "tb/model.sv"


def test_the_tree_names_the_test_that_has_the_top(several: ThreeTests) -> None:
    several.file("tb/reset_tb.sv", BENCH.format("reset_tb") + BENCH.format("second_tb"))
    several.descriptor["simulation"]["top"] = "second_tb"
    tree = hierarchy(several.project, several.projects, "simulation")
    assert tree["warnings"] == [
        "The top of the test second_tb is in tb/reset_tb.sv, which only the test Reset uses"]


def test_a_file_of_another_test_is_not_offered_to_a_run(several: ThreeTests) -> None:
    """It is on the list already, so the button of the message would change nothing."""
    with_model(several, 0, "reset_tb")
    several.descriptor["simulation"]["moreTests"][1]["top"] = "second_tb"
    several.file("tb/counter_tb.sv", (several.root / "tb/counter_tb.sv").read_text(
        encoding="utf-8") + BENCH.format("second_tb"))
    top, model = sorted((one for one in open_points(several.project, several.projects)
                         if "model" in one["message"] or "second_tb" in one["message"]),
                        key=lambda one: "model" in one["message"])
    assert (top["message"], top["hint"]) == (
        "The module second_tb is in tb/counter_tb.sv, which only the test Counts up uses.",
        "Add it to the files of this test too.")
    assert (model["message"], model["hint"]) == (
        "No file on the list has the module model.",
        "It is in tb/model.sv, which only the test Counts up uses. "
        "Add it to the files of this test too.")
    assert "useFile" not in top and "useFile" not in model


def test_what_a_view_leaves_out_stays_out_of_every_record(several: ThreeTests) -> None:
    seen = project_tests.view(several.project, project_tests.tests_of(several.descriptor)[1])
    assert seen.leftOut == {"tb/counter_tb.sv": [NAMES[0]], "tb/random_tb.sv": [NAMES[2]]}
    assert "leftOut" not in seen.model_dump() and "leftOut" not in seen.model_dump_json()


def test_one_test_that_reaches_the_top_is_enough(several: ThreeTests) -> None:
    """The first test is only for a part of the design."""
    several.file("src/part.sv", "module part(input wire a, output wire y);\n  assign y = a;\n"
                                "endmodule\n")
    several.descriptor["design"]["sources"].append("src/part.sv")
    counter = (several.root / "tb/counter_tb.sv").read_text(encoding="utf-8")
    several.file("tb/counter_tb.sv", "module counter_tb;\n  wire y;\n  part u(1'b0, y);\n"
                                     "endmodule\n")
    said = wrong_top(several.project, several.projects)
    assert said and said.real == ["part"] and said.message.startswith(
        "The test counter_tb tests part, but the top of the design is counter.")
    several.file("tb/reset_tb.sv", counter.replace("counter_tb", "reset_tb"))
    assert wrong_top(several.project, several.projects) is None


def test_the_run_of_a_removed_test_does_not_speak_in_the_guide(several: ThreeTests) -> None:
    several.run(NAMES[0], PASS)
    several.run(NAMES[1], FAIL)
    for name in ("files", "moreTests"):
        del several.descriptor["simulation"][name]
    several.descriptor["design"]["testbenches"] = ["tb/counter_tb.sv"]
    seen = several.seen()
    assert several.row()["job"] == "sim-1" and "parts" not in several.row()
    assert (seen["guide"][2]["status"], seen["guide"][2]["evidence"]) == ("done", "sim-1")


def test_the_sign_off_has_the_evidence_of_every_test(several: ThreeTests) -> None:
    kept = {"artifacts": [{"name": "counter.v", "path": "src/counter.sv",
                           "mediaType": "text/plain"}]}

    def evidence() -> list[str]:
        return sorted(one["job"] for one in assess_signoff(
            several.project, several.projects)["evidence"])

    for name in NAMES:
        several.run(name, PASS, **kept)
    assert evidence() == ["sim-1", "sim-2", "sim-3"]
    several.change("tb/reset_tb.sv")
    assert evidence() == ["sim-1", "sim-3"]
    # As before with one test: every run that was given these files.
    for name in ("name", "files", "moreTests"):
        del several.descriptor["simulation"][name]
    several.descriptor["design"]["testbenches"] = ["tb/counter_tb.sv"]
    last = several.run(None, PASS, **kept)
    assert evidence() == ["sim-1", last]
