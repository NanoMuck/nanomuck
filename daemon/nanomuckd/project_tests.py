"""The tests of a project, and the project as each of them sees it.

The part ``simulation`` of the project file is the first test; further ones stand in its list
``moreTests``. ``design.testbenches`` has the files of all tests, and ``files`` of a test says which
of them are its own. A test is looked at through its view: the same project with only the files and
settings of this test, as ``blocks.block_view`` makes one for a block. So all that knows one test
works for each of them, and a project with one test is its own view: its digests stay as they were.

``projects`` can use this file: it imports nothing that imports a project service. A test takes
``tests_of`` from the module, because pytest runs what is called test... in its own names.
"""

from __future__ import annotations

import re
import secrets
from dataclasses import dataclass
from typing import Any

from pydantic import Field

from nanomuckd import freshness
from nanomuckd.models import ProjectInfo
from nanomuckd.run_verdict import bench_files

FOLLOWED = ("engine", "trace", "traceDepth")  # a further test has them from the first
NOT_IN_A_VIEW = ("name", "files", "moreTests")
# So long is a name in the settings. A first test without one is called by its top module, which can
# be longer: a record keeps the beginning.
NAME_LIMIT = 60
# An option of a test, as in the schema. It begins with a name of its own: "+verilator+..." would
# change how the simulator works, also so that a test can never fail.
OPTION = re.compile(r"\+[A-Za-z_][A-Za-z0-9_]*(=[A-Za-z0-9_.,:/@-]*)?")
OPTION_LIMIT = 200
# Verilator takes no other numbers. Without one it gives the same values in every run, so nothing
# is given or recorded then.
HIGHEST_NUMBER = 2147483647


@dataclass(frozen=True)
class ProjectTest:
    """``number`` 0 is the first one. ``settings`` is the part ``simulation`` of its view.
    ``files`` is None when the project does not say which files are its own."""

    name: str
    number: int
    settings: dict[str, Any]
    files: tuple[str, ...] | None = None


class SeenByTest(ProjectInfo):
    """The view of one test. ``leftOut``: the test files that only other tests have, each with their
    names. The project does use these files, so nobody offers to add them as new ones. No record
    keeps this."""

    leftOut: dict[str, list[str]] = Field(default_factory=dict, exclude=True)


def tests_of(descriptor: dict[str, Any]) -> tuple[ProjectTest, ...]:
    """Every test, the first one first; none without the part ``simulation``."""
    if not (first := descriptor.get("simulation")):
        return ()
    followed = {key: first[key] for key in FOLLOWED if key in first}
    return tuple(ProjectTest(
        entry.get("name") or entry["top"], number,
        followed | {key: value for key, value in entry.items() if key not in NOT_IN_A_VIEW},
        _written(entry["files"]) if "files" in entry else None)
        for number, entry in enumerate([first, *(first.get("moreTests") or [])]))


def several(descriptor: dict[str, Any]) -> bool:
    return bool((descriptor.get("simulation") or {}).get("moreTests"))


def _written(files: list[str]) -> tuple[str, ...]:
    """Names of test files in the one form in which they can be compared."""
    return bench_files({"design": {"testbenches": files}})


def _of_others(descriptor: dict[str, Any], test: ProjectTest) -> dict[str, list[str]]:
    """The test files of the project that other tests name and this one does not, with the names of
    these tests."""
    found: dict[str, list[str]] = {}
    for name in _written((descriptor.get("design") or {}).get("testbenches") or []):
        users = [other.name for other in tests_of(descriptor) if name in (other.files or ())]
        if users and name not in (test.files or ()):
            found[name] = users
    return found


def descriptor_of(descriptor: dict[str, Any], test: ProjectTest) -> dict[str, Any]:
    """The view of this test: its settings, and the test files without those that another test names
    and this one does not. The descriptor itself when that is all there is in it."""
    design = descriptor.get("design") or {}
    listed = design.get("testbenches") or []
    others = _of_others(descriptor, test)
    kept = [name for name, written in zip(listed, _written(listed), strict=True)
            if written not in others]
    if kept == listed and test.settings == descriptor["simulation"]:
        return descriptor
    return {**descriptor, "simulation": dict(test.settings),
            **({} if kept == listed else {"design": {**design, "testbenches": kept}})}


def files_of_tests(descriptor: dict[str, Any]) -> dict[str, list[str]]:
    """The test files that each test gets, by its name; nothing when all of them get all."""
    tests = tests_of(descriptor)
    if all(test.files is None for test in tests):
        return {}
    return {test.name: (descriptor_of(descriptor, test).get("design") or {}).get(
        "testbenches") or [] for test in tests}


def view(project: ProjectInfo, test: ProjectTest) -> ProjectInfo:
    descriptor = descriptor_of(project.descriptor, test)
    return project if descriptor is project.descriptor else SeenByTest(
        root=project.root, descriptorPath=project.descriptorPath, descriptor=descriptor,
        inputRoot=project.inputRoot, leftOut=_of_others(project.descriptor, test))


def first_view(project: ProjectInfo, of: str) -> ProjectInfo:
    """What the design tree shows: for ``of`` "simulation" the project as its first test sees it.
    Another test can have a model with the same name as one of its own."""
    return view(project, tests_of(project.descriptor)[0]) if of == "simulation" and several(
        project.descriptor) else project


def named(descriptor: dict[str, Any], name: str) -> ProjectTest | None:
    """The test with this name. Capital and small letters make no difference."""
    return next((test for test in tests_of(descriptor)
                 if test.name.casefold() == name.casefold()), None)


def unknown(name: str | None) -> str:
    return f'This project has no test with the name "{name}".'


def record_of(descriptor: dict[str, Any], test: ProjectTest,
              number: int | None = None) -> dict[str, Any] | None:
    """What a run keeps of its test: the name in a project that names its tests, the random number
    and the options that it is given. Nothing in a project that says no more than which module is
    the test: its records stay as they were."""
    named_ = not (descriptor.get("simulation") or {}).keys().isdisjoint(NOT_IN_A_VIEW)
    kept = {"name": test.name if named_ else None, "seed": number,
            "plusargs": list(test.settings.get("plusargs") or [])}
    return {key: value for key, value in kept.items() if value} or None


def options(record: dict[str, Any] | None, tool: str) -> list[str]:
    """What the simulator gets behind its command for the test of this record. In Icarus a number
    changes something only when the test reads +seed. Whoever made the record: nothing that the
    schema refuses reaches a command."""
    given, number = (record or {}).get("plusargs") or [], (record or {}).get("seed")
    for option in given:
        if not isinstance(option, str) or len(option) > OPTION_LIMIT or not OPTION.fullmatch(
                option):
            raise ValueError(f"The option {option!r} cannot be given to a test.")
    if number is None:
        return [*given]
    if type(number) is not int or not 1 <= number <= HIGHEST_NUMBER:
        raise ValueError(f"The random number {number!r} cannot be given to a test.")
    return [*given, *([f"+verilator+seed+{number}"] if tool == "verilator" else []),
            f"+seed={number}"]


def number_of(job: dict[str, Any]) -> int | None:
    """The random number that this run was given."""
    kept = job.get("test")
    number = kept.get("seed") if isinstance(kept, dict) else None
    return number if type(number) is int and 1 <= number <= HIGHEST_NUMBER else None


def new_number() -> int:
    """Any of all numbers. Verilator begins with poor values for small ones."""
    return secrets.randbelow(HIGHEST_NUMBER) + 1


def problem(descriptor: dict[str, Any]) -> str | None:
    """What is wrong with the tests, which the schema cannot say."""
    tests = tests_of(descriptor)
    names = [test.name.casefold() for test in tests]
    twice = next((test.name for test in tests if names.count(test.name.casefold()) > 1), None)
    if twice:
        return f'Two tests have the name "{twice}". Give each test a name of its own.'
    both = next((test.name for test in tests if "seed" in test.settings and any(
        option.partition("=")[0] == "+seed" for option in test.settings.get("plusargs") or [])),
        None)
    return both and (f'The test "{both}" has a random number and the option +seed. Use one of '
                     "them.")


def has_settings_of(job: dict[str, Any], descriptor: dict[str, Any], test: ProjectTest) -> bool:
    """Whether this run had the settings that the test has now."""
    return bool(job.get("settingsDigest")) and freshness._same_settings(
        job, descriptor_of(descriptor, test))  # noqa: SLF001 - also the older form


def owner_of(job: dict[str, Any], descriptor: dict[str, Any]) -> ProjectTest | None:
    """Which test this run speaks for: by the name in its record, else by its settings, else, when
    its record has no name, by its top module. None: its test is not in the project any more."""
    tests, recorded = tests_of(descriptor), job.get("test")
    name = recorded.get("name") if isinstance(recorded, dict) else None
    if len(tests) == 1 and not isinstance(name, str):
        return tests[0]
    if isinstance(name, str) and (found := named(descriptor, name)):
        return found
    same = next((test for test in tests if has_settings_of(job, descriptor, test)), None)
    if same or isinstance(name, str):
        return same
    return next((test for test in tests if test.settings["top"] == job.get("benchId")),
                tests[0] if tests else None)


def as_run(job: dict[str, Any], descriptor: dict[str, Any], files_now: dict[str, str]
           ) -> tuple[dict[str, Any], dict[str, str]]:
    """The settings and the files of the project as the test of this simulation sees them. Both as
    they came for a project that is its own view, and for a run whose test is gone."""
    if (descriptor.get("simulation") or {}).keys().isdisjoint(NOT_IN_A_VIEW) or not (
            test := owner_of(job, descriptor)):
        return descriptor, files_now
    if not isinstance(files_now, freshness.Fingerprint):
        return descriptor_of(descriptor, test), files_now
    if (held := files_now.views.get(test.number)) is None or held[0] is not descriptor:
        held = files_now.views[test.number] = (
            descriptor, descriptor_of(descriptor, test), files_now.of_test(test.name, descriptor))
    files_now.views_of_jobs[str(job.get("id"))] = held[2]
    return held[1], held[2]


def place(test: ProjectTest) -> str:
    """Where its top module stands in the project file."""
    return f"simulation.moreTests.{test.number - 1}.top" if test.number else "simulation.top"
