"""The tests of a project, and the project as each of them sees it (nanomuckd/project_tests.py)."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest
from nanomuckd import freshness, project_tests
from nanomuckd.freshness import settings_digest
from nanomuckd.models import ProjectInfo
from nanomuckd.project_tests import descriptor_of, named, owner_of, place, problem, several, view

ROOT = Path(__file__).resolve().parents[2]
all_of = project_tests.tests_of  # under its own name pytest would take it for a test
# Written before a project could have several tests. Records of runs hold these digests: one that
# changes here makes every simulation of a person out of date. A new example gets its own line.
DIGESTS = json.loads((Path(__file__).parent / "fixtures" / "simulation-digests.json")
                     .read_text(encoding="utf-8"))
EXAMPLES = {path.relative_to(ROOT).as_posix(): descriptor
            for path in sorted((ROOT / "examples").rglob("*.sbproj"))
            if (descriptor := json.loads(path.read_text(encoding="utf-8"))).get("simulation")}

ONE = {"schemaVersion": 1, "name": "Counter",
       "design": {"top": "counter", "sources": ["src/counter.sv"],
                  "testbenches": ["tb/counter_tb.sv"]},
       "simulation": {"engine": "verilator", "top": "counter_tb", "trace": True, "traceDepth": 2}}
SEVERAL = ONE | {
    "design": ONE["design"] | {"testbenches": [
        "tb/counter_tb.sv", "tb/models.sv", "tb/random_tb.sv", "tb/overflow_tb.sv"]},
    "simulation": ONE["simulation"] | {
        "name": "Counts up", "files": ["tb/counter_tb.sv"], "moreTests": [
            {"name": "Random steps", "top": "random_tb", "files": ["tb/random_tb.sv"]},
            {"name": "Overflow", "top": "overflow_tb", "files": [".\\tb\\overflow_tb.sv"],
             "engine": "icarus"}]}}


def views(descriptor: dict) -> list[dict]:
    return [descriptor_of(descriptor, test) for test in all_of(descriptor)]


def digest(descriptor: dict) -> str | None:
    return settings_digest(descriptor, "simulation")


def run(descriptor: dict | None = None, **more) -> dict:
    """The record of a simulation with these settings."""
    return {"id": "sim-1", "kind": "simulation", "status": "succeeded", "benchId": "counter_tb",
            "settingsDigest": digest(descriptor) if descriptor else "of other settings", **more}


def test_the_settings_of_every_example_have_the_digest_of_before() -> None:
    assert {name: digest(descriptor) for name, descriptor in EXAMPLES.items()} == DIGESTS
    assert {name: digest(views(descriptor)[0]) for name, descriptor in EXAMPLES.items()} == DIGESTS


def test_a_project_with_one_test_is_its_own_view() -> None:
    for descriptor in [*EXAMPLES.values(), ONE]:
        [test] = all_of(descriptor)
        assert descriptor_of(descriptor, test) is descriptor
        project = ProjectInfo(root="C:/p", descriptorPath="C:/p/p.nanomuck", descriptor=descriptor)
        assert view(project, test) is project and not several(descriptor)
        assert (test.number, test.name, test.files) == (0, descriptor["simulation"]["top"], None)
        assert test.settings == descriptor["simulation"] and problem(descriptor) is None


def test_a_project_without_a_simulation_has_no_test() -> None:
    bare = {key: value for key, value in ONE.items() if key != "simulation"}
    assert all_of(bare) == () and not several(bare) and named(bare, "x") is None
    assert problem(bare) is None and owner_of(run(ONE), bare) is None


def test_a_second_test_with_its_own_file_leaves_the_first_view_alone() -> None:
    two = deepcopy(ONE)
    two["design"]["testbenches"].insert(0, "tb/second_tb.sv")
    two["simulation"]["moreTests"] = [
        {"name": "Second", "top": "second_tb", "files": ["tb/second_tb.sv"]}]
    before = deepcopy(two)
    first, second = views(two)
    assert first == ONE and digest(first) == digest(ONE) and digest(second) != digest(first)
    assert two == before and several(two)                # nothing is changed in the project itself
    # A view is a project with one test, and so its own view.
    for test, seen in zip(all_of(two), views(two), strict=True):
        [again] = all_of(seen)
        assert descriptor_of(seen, again) is seen and again.settings == test.settings


def test_files_that_no_test_names_belong_to_all() -> None:
    assert [seen["design"]["testbenches"] for seen in views(SEVERAL)] == [
        ["tb/counter_tb.sv", "tb/models.sv"], ["tb/models.sv", "tb/random_tb.sv"],
        ["tb/models.sv", "tb/overflow_tb.sv"]]
    # Without files of its own a test takes only those, and a file can belong to two tests.
    shared = deepcopy(SEVERAL)
    del shared["simulation"]["files"]
    shared["simulation"]["moreTests"][1]["files"] += ["tb/random_tb.sv", "tb/not_listed.sv"]
    assert [seen["design"]["testbenches"] for seen in views(shared)] == [
        ["tb/counter_tb.sv", "tb/models.sv"],
        ["tb/counter_tb.sv", "tb/models.sv", "tb/random_tb.sv"],
        ["tb/counter_tb.sv", "tb/models.sv", "tb/random_tb.sv", "tb/overflow_tb.sv"]]
    assert all(seen["design"]["sources"] == ["src/counter.sv"] for seen in views(shared))


def test_further_tests_take_what_they_do_not_say_from_the_first() -> None:
    assert [test.settings for test in all_of(SEVERAL)] == [
        {"engine": "verilator", "top": "counter_tb", "trace": True, "traceDepth": 2},
        {"engine": "verilator", "top": "random_tb", "trace": True, "traceDepth": 2},
        {"engine": "icarus", "top": "overflow_tb", "trace": True, "traceDepth": 2}]
    assert [seen["simulation"] for seen in views(SEVERAL)] == [
        test.settings for test in all_of(SEVERAL)]
    assert [(test.name, test.number, place(test)) for test in all_of(SEVERAL)] == [
        ("Counts up", 0, "simulation.top"), ("Random steps", 1, "simulation.moreTests.0.top"),
        ("Overflow", 2, "simulation.moreTests.1.top")]


def test_a_new_name_changes_no_digest() -> None:
    renamed = deepcopy(SEVERAL)
    renamed["simulation"]["name"] = "Counts"
    renamed["simulation"]["moreTests"][0]["name"] = "By chance"
    assert views(renamed) == views(SEVERAL)
    alone = ONE | {"simulation": ONE["simulation"] | {"name": "Counts up",
                                                      "files": ["tb/counter_tb.sv"]}}
    assert views(alone) == [ONE]


def test_a_view_keeps_the_place_and_the_snapshot_of_its_project() -> None:
    project = ProjectInfo(root="C:/p", descriptorPath="C:/p/p.nanomuck", descriptor=SEVERAL,
                          inputRoot="C:/p/snapshot")
    seen = view(project, all_of(SEVERAL)[1])
    assert (seen.root, seen.descriptorPath, seen.inputRoot) == (
        project.root, project.descriptorPath, project.inputRoot)
    assert seen.descriptor["simulation"]["top"] == "random_tb"


@pytest.mark.parametrize(("first", "further", "said"), [
    ("Counts up", ["Random steps", "Overflow"], None),
    ("Counts up", ["Reset", "reset"], "Reset"),
    ("Counts up", ["Other", "COUNTS UP"], "Counts up"),
    (None, ["counter_tb"], "counter_tb"),                       # the first one has no name yet
])
def test_two_tests_need_two_names(first: str | None, further: list[str], said: str | None) -> None:
    more = {"moreTests": [{"name": name, "top": "a"} for name in further]}
    descriptor = ONE | {"simulation": ONE["simulation"] | more | (
        {"name": first} if first else {})}
    assert problem(descriptor) == (said and f'Two tests have the name "{said}". Give each test a '
                                            "name of its own.")


def test_a_test_is_found_by_its_name_in_any_letters() -> None:
    assert named(SEVERAL, "random STEPS").number == 1 and named(SEVERAL, "random_tb") is None
    assert named(ONE, "counter_tb").number == 0


def owner(job: dict, descriptor: dict = SEVERAL) -> str | None:
    found = owner_of(job, descriptor)
    return found and found.name


def test_which_test_a_run_belongs_to() -> None:
    first, second, third = views(SEVERAL)
    # 1. Its name, also when its settings are others now.
    assert owner(run(test={"name": "Overflow"}, benchId="random_tb")) == "Overflow"
    # 2. Its settings: a run from before the second test, and one of a test with another name now.
    assert owner(run(first, benchId=None)) == "Counts up"
    assert owner(run(second, test={"name": "By chance"})) == "Random steps"
    assert owner(run(third, benchId="counter_tb")) == "Overflow"
    # 3. A record without a name: its top module, else the first test.
    assert owner(run(benchId="random_tb")) == "Random steps"
    assert owner(run(benchId="gone_tb")) == "Counts up"
    assert owner(run(settingsDigest=None, test="damaged")) == "Counts up"
    # 4. A test that is gone: it speaks for none, also when only one is left.
    assert owner(run(test={"name": "Gone"}, benchId="counter_tb")) is None
    assert owner(run(test={"name": "Gone"}), ONE) is None
    assert owner(run(), ONE) == owner(run(ONE), ONE) == "counter_tb"


def test_a_run_of_an_earlier_version_belongs_to_the_test_with_its_settings() -> None:
    """Before 0.6.0 the digest did not say which own blocks were left empty. The top module alone
    would give both runs to the first test here."""
    two = deepcopy(ONE) | {"target": {"blocks": [{"verilog": "layout/vref.v", "cell": "vref"}]}}
    top = two["simulation"]["top"]
    two["design"]["testbenches"].append("tb/more.sv")
    two["simulation"]["moreTests"] = [{"name": "More", "top": top, "files": ["tb/more.sv"]}]
    old = [freshness._digest(freshness._sections(seen, "simulation"))  # noqa: SLF001
           for seen in views(two)]
    assert not set(old) & {digest(seen) for seen in views(two)}
    assert [owner_of(run(settingsDigest=one, benchId=top), two).number for one in old] == [0, 1]


def numbered(**more) -> dict:
    return ONE | {"simulation": ONE["simulation"] | more}


def test_the_options_of_both_simulators() -> None:
    [test] = all_of(numbered(plusargs=["+LEN=20", "+FAST"], seed=1234))
    record = project_tests.record_of(numbered(plusargs=["+LEN=20", "+FAST"], seed=1234), test, 1234)
    assert record == {"seed": 1234, "plusargs": ["+LEN=20", "+FAST"]}
    assert project_tests.options(record, "verilator") == [
        "+LEN=20", "+FAST", "+verilator+seed+1234", "+seed=1234"]
    assert project_tests.options(record, "icarus") == ["+LEN=20", "+FAST", "+seed=1234"]
    assert project_tests.options({"name": "Reset"}, "verilator") == []
    assert project_tests.options(None, "verilator") == []
    # What the schema refuses never reaches a command, whoever made the record.
    for wrong in ({"plusargs": ["+verilator+error+limit+0"]}, {"plusargs": ["+LEN=20\n"]},
                  {"plusargs": ["-x"]}, {"plusargs": ["+LEN=two words"]}, {"seed": 0},
                  {"seed": 2147483648}, {"seed": "7"}, {"seed": True}, {"seed": 1.5}):
        with pytest.raises(ValueError, match="cannot be given to a test"):
            project_tests.options(wrong, "icarus")


def test_a_run_keeps_what_it_was_given_and_its_test_only_where_there_is_a_name() -> None:
    first, random, _ = all_of(SEVERAL)
    assert project_tests.record_of(SEVERAL, first) == {"name": "Counts up"}
    assert project_tests.record_of(SEVERAL, random, 7) == {"name": "Random steps", "seed": 7}
    [test] = all_of(ONE)
    assert project_tests.record_of(ONE, test) is None
    assert project_tests.record_of(ONE, test, 7) == {"seed": 7}


def test_options_and_numbers_belong_to_their_test() -> None:
    asked = deepcopy(SEVERAL)
    asked["simulation"] |= {"plusargs": ["+LEN=20"], "seed": "new"}
    asked["simulation"]["moreTests"][0]["seed"] = 5
    assert [(test.settings.get("plusargs"), test.settings.get("seed"))
            for test in all_of(asked)] == [(["+LEN=20"], "new"), (None, 5), (None, None)]
    assert [digest(new) == digest(old) for new, old in zip(
        views(asked), views(SEVERAL), strict=True)] == [False, False, True]


def test_a_new_number_comes_from_the_whole_range(monkeypatch) -> None:
    given = []
    monkeypatch.setattr(project_tests.secrets, "randbelow",
                        lambda below: given.append(below) or below - 1)
    assert (project_tests.new_number(), given) == (2147483647, [2147483647])
    monkeypatch.setattr(project_tests.secrets, "randbelow", lambda _below: 0)
    assert project_tests.new_number() == 1


def test_a_number_and_the_option_seed_do_not_go_together() -> None:
    said = 'The test "%s" has a random number and the option +seed. Use one of them.'
    assert problem(numbered(plusargs=["+seed=5"], seed="new")) == said % "counter_tb"
    assert problem(numbered(plusargs=["+seed"], seed=5)) == said % "counter_tb"
    assert problem(numbered(plusargs=["+seeds=5"], seed=5)) is None
    assert problem(numbered(plusargs=["+seed=5"])) is None
    several = deepcopy(SEVERAL)
    several["simulation"]["moreTests"][1] |= {"plusargs": ["+seed=5"], "seed": 7}
    assert problem(several) == said % "Overflow"
