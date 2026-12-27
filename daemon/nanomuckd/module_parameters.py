"""The values that a project gives to the parameters of its top module: ``{"WIDTH": 16}``.

They stand in ``design.parameters``, and the source stays as it is. Every tool that builds, checks
or simulates the design gets them from here. When the build cannot take one of them, no other run of
the design takes them either (``refusal``): a green test would be about another circuit. ``not_yet``
speaks for the tools that cannot use values at all.

A simulator sets only the parameters of the module at its top, and that is the test. So ``tested``
reads what the test hands on to the design, and the run says which values it tried.

``POST /api/v1/projects/module-parameters`` tells the form in Project settings all of this. It reads
the files only.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, NamedTuple

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict

from nanomuckd import project_tests
from nanomuckd.blocks import blocks_of
from nanomuckd.design_hierarchy import Instance, Module, below, index_project
from nanomuckd.design_hierarchy import _and as _some
from nanomuckd.failures import Reason
from nanomuckd.models import ProjectInfo
from nanomuckd.module_header import Header, Parameter, given_to, header, headers
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.targets import tinytapeout, wafer_space

PLACE = "Project settings, RTL inputs"
HERE = "settings.design.parameters"  # the values themselves, not the list of files above them
WORD = re.compile(r"[A-Za-z_][\w$]*")
WHOLE = re.compile(r"\d[\d_]*")
REAL = re.compile(r"[\d_]+(?:\.[\d_]+(?:[eE][+-]?\d+)?|[eE][+-]?\d+)")
RANGE = re.compile(r"\[\s*(\d+)\s*:\s*(\d+)\s*\]")
RANGES = re.compile(rf"[^\[]*(?:{RANGE.pattern}\s*)+")   # and no other one: [N:0], [8-1:0]
# The types of whole numbers with their bits, and those that keep one of them for the sign.
BITS = {"bit": 1, "logic": 1, "reg": 1, "byte": 8, "shortint": 16, "int": 32, "integer": 32,
        "longint": 64, "time": 64}
SIGNED = {"byte", "shortint", "int", "integer", "longint"}
# The runs that use the values. The two digital checks are asked for by their own names.
USES = {"simulation", "rtl_lint", "asic_flow", "cdc", "constraints"}
# What the frame of wafer.space (chip_top.sv) hands on to the design: the pads of the slot.
FRAME_SETS = ("NUM_INPUT_PADS", "NUM_BIDIR_PADS", "NUM_ANALOG_PADS")


@dataclass(frozen=True)
class Tested:
    """What a test does with the values. ``taken``: it hands a parameter of its own with this name
    on, so the simulator sets that one. ``wrong``: the design gets another number. ``unseen``: the
    source does not say plainly what it gets."""

    taken: dict[str, int]
    wrong: list[tuple[str, int]]
    unseen: list[str]


def values(descriptor: dict[str, Any]) -> dict[str, int]:
    given = (descriptor.get("design") or {}).get("parameters") or {}
    return {name: int(value) for name, value in given.items()}   # JSON can say 16.0


def for_chip(descriptor: dict[str, Any]) -> dict[str, Any]:
    """The same for the design as it stands in a chip with pads: the settings of the chip have
    values for it, too, which can be texts and real numbers."""
    return {**((descriptor.get("chip") or {}).get("coreParameters") or {}), **values(descriptor)}


def for_build(descriptor: dict[str, Any]) -> list[str]:
    """SYNTH_PARAMETERS as a LibreLane build of these settings has it. That variable is about the
    module at the top, and in a chip with pads this is the frame, which hands the values on."""
    if (given := values(descriptor)) and "chip" not in descriptor:
        return [f"{name}={value}" for name, value in given.items()]
    own = ((descriptor.get("asic") or {}).get("overrides") or {}).get("SYNTH_PARAMETERS")
    return [str(one) for one in own] if isinstance(own, list) else []   # else no build starts


def flags(given: dict[str, int], tool: str, top: str) -> list[str]:
    """How a simulator or the code check gets values for its module ``top``."""
    first = f"-P{top}." if tool == "icarus" else "-G"
    return [f"{first}{name}={value}" for name, value in given.items()]


def _and(names: Iterable[str]) -> str:
    """All of them: a person has to write them or to take them out."""
    return _some(names := [*names], len(names))


def _said(given: Iterable[tuple[str, int]], between: str = " ") -> str:
    return _and(f"{name}{between}{value}" for name, value in given)


def _reason(message: str, hint: str, action: str = HERE) -> Reason:
    return Reason(message, hint=hint, action=action, category="configuration")


# ----------------------------------------------------------------- what a test tried


def _handed(one: Instance, name: str, order: list[Parameter]) -> str | None:
    """What this instance hands on for a parameter, as written. Empty: nothing, so the value of the
    source counts. None: that is not certain."""
    if name in one.params:
        return one.params[name]
    if not any(key.startswith("#") for key in one.params):
        return ""
    at = [parameter.name for parameter in order].index(name)
    if any(parameter.local for parameter in order[:at]):
        return None   # not every tool counts a localparam in the list
    return one.params.get(f"#{at}", "")


def _by_instance(one: Instance, wanted: dict[str, int], read: Header, test: Header) -> Tested:
    found, own = Tested({}, [], []), {parameter.name: parameter for parameter in test.parameters}
    source = {parameter.name: parameter.value for parameter in read.parameters}
    for name, value in wanted.items():
        text = _handed(one, name, [*read.parameters]) if name in source else None
        if text == name and name in own and not own[name].local:
            if _unfit(own[name], value, test.module):   # what does it get then?
                found.unseen.append(name)
            else:
                found.taken[name] = value
            continue
        if text in own and own[text].local:
            text = own[text].value
        elif text == "":
            text = source[name]
        if text is None or not WHOLE.fullmatch(text):
            found.unseen.append(name)
        elif (number := int(text.replace("_", ""))) != value:
            found.wrong.append((name, number))
    return found


class _Bench(NamedTuple):
    """What a test shows of the design in it. ``plain``: the instances whose values can be read.
    ``why``: what keeps NanoMuck from reading another one, with the next step."""

    design: Header | None
    test: Header | None
    line: int   # of the module of the test
    plain: list[Instance]
    why: str


def _bench(project: ProjectInfo, projects: ProjectService, top: str, bench: str) -> _Bench:
    modules = index_project(project, projects, "simulation")[0]
    heads = headers(project, projects, {
        name: modules[name] for name in (top, bench) if name in modules}, "simulation")
    read, test = heads.get(top), heads.get(bench)
    placed = [one for one in modules[bench].instances if one.module == top
              ] if read and test else []
    # In a branch or a loop nobody knows which instance is built, nor what its names stand for.
    plain = [one for one in placed if not (one.generated or one.branch or one.under)]
    # Nor is it known what a module between them hands on.
    between = next((name for name in sorted(below(modules, bench) - {bench, top})
                    if any(one.module == top for one in modules[name].instances)), None)
    fixed = bool(test and re.search(r"\bdefparam\b", test.body))
    cannot = "NanoMuck cannot follow the value there."
    why = (f"{bench} sets parameters with defparam, and NanoMuck cannot follow that. Take the "
           "defparam out: then the lines for the test stand here." if fixed else
           f"{top} stands in a generate block of {bench} (generate, if, case or for). {cannot} "
           f"Put {top} straight into the test, outside of such a block."
           if len(plain) < len(placed) else
           f"{top} stands in {between}, a module between it and {bench}. {cannot} Put {top} "
           f"straight into {bench}." if between else
           "" if plain else f"NanoMuck sees no {top} in {bench}. Put {top} straight into the test.")
    return _Bench(read, test, modules[bench].line if test else 0, [] if fixed else plain, why)


def _open(found: Tested) -> tuple[bool, int, int, int]:
    """What is left to do. Without an instance that has all values, one that can have them counts
    before one that has not."""
    return (bool(found.wrong or found.unseen), len(found.wrong), len(found.unseen),
            len(found.taken))


def tested(project: ProjectInfo, projects: ProjectService) -> Tested:
    """What the test of this project does with the values. One instance of the design with all of
    them is enough: a test may well try two widths. ``project`` is the view of one test."""
    wanted, descriptor = values(project.descriptor), project.descriptor
    top = str((descriptor.get("design") or {}).get("top"))
    bench = str((descriptor.get("simulation") or {}).get("top"))
    if not wanted or bench == top:   # a design that drives itself is set at the top
        return Tested(wanted, [], [])
    unknown = Tested({}, [], [*wanted])
    seen = _bench(project, projects, top, bench)
    found = [_by_instance(one, wanted, seen.design, seen.test) for one in seen.plain]
    return min([*found, *[unknown] * bool(seen.why)], key=_open, default=unknown)


def _told(found: Tested, given: dict[str, int], project: ProjectInfo, tests: str) -> list[str]:
    """What a test does not try, in words. ``tests``: "tested" or "tests"."""
    top = project.descriptor["design"]["top"]
    test = (project.descriptor.get("simulation") or {}).get("top")
    said = []
    if found.wrong:
        said.append(f"{test} {tests} {top} with {_said(found.wrong)}, not with "
                    f"{_and(str(given[name]) for name, _ in found.wrong)}.")
    if found.unseen:
        said.append(f"NanoMuck cannot see which {_and(found.unseen)} {test} {tests}.")
    return said


def remarks(project: ProjectInfo, projects: ProjectService, kind: str) -> list[dict[str, str]]:
    """What the result of a run says about the values. ``kind``: as in USES. With the id
    "parameters" the run did not try them, so its result is not plainly passed."""
    given = values(project.descriptor)
    if not given or kind not in USES or refusal(project, projects):
        return []   # a run that is refused used nothing
    found = tested(project, projects) if kind == "simulation" else Tested(given, [], [])
    return [{"id": "parameters", "text": one} for one in _told(found, given, project, "tested")
            ] or [{"id": "with", "text": f"With {_said(given.items())}."}]


def told(run: dict[str, Any], descriptor: dict[str, Any]) -> dict[str, str] | None:
    """The row in Problems about a simulation that did not try the values, with what to do."""
    said = " ".join(one.get("text", "") for one in run.get("remarks") or ()
                    if one.get("id") == "parameters")
    given, words = values(descriptor), {*WORD.findall(said)}
    return {"message": said, "action": HERE,
            "hint": f"Let the test hand {_and([one for one in given if one in words] or given)} "
                    f"on, or make a new test from the pins. {PLACE}, shows what the test needs."
            } if said else None


# ----------------------------------------------------------------- why a run cannot start


def _unfit(one: Parameter, value: int, top: str) -> tuple[str, str] | None:
    """Why this parameter cannot take this number, and the way out."""
    words = WORD.findall(re.sub(r"\[[^\]]*\]", "", one.type))
    base = next((word for word in words if word not in {"signed", "unsigned"}), "")
    is_ = ("is a type" if one.type == "type" else "is an array" if one.array else
           "is a text" if base == "string" or one.value.startswith('"') else
           "is a real number" if base in {"real", "realtime", "shortreal"}
           or not base and REAL.fullmatch(one.value) else
           f"has a type of its own, {one.type}" if base and base not in BITS else "")
    if is_:
        return (f"{one.name} of {top} {is_}. NanoMuck can set whole numbers only.",
                f"Take it out of {PLACE}, and write the value into the source.")
    bits = (math.prod(abs(int(left) - int(right)) + 1 for left, right in RANGE.findall(one.type))
            if RANGES.fullmatch(one.type) else 0 if "[" in one.type else BITS.get(base, 0))
    sign = "signed" in words or base in SIGNED and "unsigned" not in words
    if bits and value >> (bits - sign) > 0:
        return (f"{value} does not fit into {one.name} of {top}: it has {bits} "
                f"bit{'s' * (bits > 1)} in the source.",
                f"Give it more bits there, or choose a number up to {2 ** (bits - sign) - 1}.")
    return None


def _named(given: dict[str, Any], head: Header | None) -> dict[str, Any]:
    """The same with the names of the parameters in place of "#0" and "#1", as far as the head is
    known."""
    order = [one.name for one in head.parameters] if head else []
    return {order[int(name[1:])] if name.startswith("#") and int(name[1:]) < len(order) else name:
            what for name, what in given.items()}


def _head_apart(project: ProjectInfo, projects: ProjectService, block: str) -> Header | None:
    """The head of a finished block: its files do not stand among those of the design."""
    sources = (blocks_of(project.descriptor).get(block) or {}).get("sources") or []
    design = {**project.descriptor["design"], "sources": sources}
    return header(project.model_copy(update={"descriptor": {"design": design}}), projects, block)


def _built_before(descriptor: dict[str, Any], modules: dict[str, Module], heads: dict[str, Header],
                  given: Iterable[str]) -> tuple[str, dict[str, set[str]]] | None:
    """A finished block or macro that gets one of the values, straight from the top or through the
    modules between them, and each of its parameters that gets one with the names of the values."""
    own = ((descriptor.get("asic") or {}).get("overrides") or {}).get("MACROS")
    finished = {*blocks_of(descriptor), *(own if isinstance(own, dict) else ())}
    top = str(descriptor["design"].get("top"))
    waiting, seen = [(top, {name: {name} for name in given}, {*given})] if finished else [], set()

    def used(text: str, names: dict[str, set[str]]) -> set[str]:
        return set().union(*(names[one] for one in WORD.findall(text) if one in names))

    while waiting:
        module, names, handed = waiting.pop()
        key = module, frozenset(names), frozenset(handed)
        if module not in modules or key in seen:
            continue
        seen.add(key)
        # What nobody hands on is worked out here, and that can be from one of these.
        for one in heads[module].parameters if module in heads else ():
            if (one.local or one.name not in handed) and (found := used(one.value, names)):
                names[one.name] = found
        for one in modules[module].instances:
            sets = {name: text for name, text in _named(
                one.params, heads.get(one.module)).items() if text}
            gets = {name: found for name, text in sets.items() if (found := used(text, names))}
            if gets and one.module in finished:
                return one.module, gets
            if gets:
                waiting.append((one.module, gets, {*sets}))
    return None


def _wrong(name: str, value: int, read: Header | None, top: str) -> Reason | None:
    """Why the module at the top cannot get this value, as far as its own source says it."""
    one = {one.name: one for one in read.parameters}.get(name) if read else None
    if one is None:
        if read and read.includes:
            return _reason(f"NanoMuck could not read the parameters of {top}.", "A part of "
                           f"this module comes in with `include. Write the parameter {name} "
                           f"into {read.file} itself, or take it out of {PLACE}.")
        if read is None or not (read.pins or read.bare):
            return _reason(f"NanoMuck could not read the parameters of {top}.", "Look at the "
                           f"beginning of this module, or take the values out of {PLACE}.")
        return _reason(f"{top} has no parameter {name}.", f"Take it out of {PLACE}.")
    if one.local:
        return _reason(f"{name} of {top} has a fixed value in the source, so nothing outside "
                       "can set it.", f"Take it out of {PLACE}.")
    unfit = _unfit(one, value, top)
    return _reason(*unfit) if unfit else None


def refusal(project: ProjectInfo, projects: ProjectService) -> Reason | None:
    """Why no run of the design can start with these values, or None."""
    descriptor = project.descriptor
    if not (given := values(descriptor)):
        return None
    top, asic = str(descriptor["design"].get("top")), descriptor.get("asic") or {}
    modules = index_project(project, projects, "synthesis")[0]
    heads = headers(project, projects, modules)
    read = heads.get(top)
    for name, value in given.items():
        if wrong := _wrong(name, value, read, top):
            return wrong

    def moved(names: Iterable[str]) -> str:
        some = [(name, value) for name, value in given.items() if name in names]
        return (f"Write {_said(some, ' = ')} into {read.file}, and take "
                f"{'them' if len(some) > 1 else 'it'} out of {PLACE}.")

    if tinytapeout.target_of(descriptor):
        return _reason("Tiny Tapeout builds from your source and does not know "
                       f"{_said(given.items())}.", moved(given))
    if wafer_space.target_of(descriptor):
        if pads := [name for name in given if name in FRAME_SETS]:
            return _reason(f"The frame of wafer.space sets {_and(pads)} itself, from the size of "
                           "the slot.",
                           f"Take {'them' if len(pads) > 1 else 'it'} out of {PLACE}.")
        return _reason(f"The build for wafer.space does not know {_said(given.items())}.",
                       moved(given))
    if asic.get("flow") == "orfs":
        return _reason("The build with ORFS cannot set parameters yet.", moved(given))
    if built := _built_before(descriptor, modules, heads, given):
        block, gets = built
        if any(name.startswith("#") for name in gets):
            gets = _named(gets, _head_apart(project, projects, block))
        own = _and(f"parameter {int(name[1:]) + 1}" if name.startswith("#") else name
                   for name in gets)
        reach, many = set().union(*gets.values()), len(gets) > 1
        return _reason(f"The finished block {block} gets "
                       f"{_and(name for name in given if name in reach)}, and it was built with "
                       f"the value{'s' * many} of its source.", f"{moved(reach)} Then give {own} "
                       f"of {block} the {'values that they get' if many else 'value that it gets'} "
                       "now, in its own source, and build the block again.")
    if (asic.get("overrides") or {}).get("SYNTH_PARAMETERS"):
        return _reason("Two places set parameters for the build: RTL inputs and SYNTH_PARAMETERS.",
                       "Take SYNTH_PARAMETERS out of the LibreLane variables in Project settings, "
                       "Digital ASIC build.", "settings.asic")
    core = (descriptor.get("chip") or {}).get("coreParameters") or {}
    if other := next((name for name, value in given.items()
                      if name in core and str(core[name]) != str(value)), None):
        return _reason(f"{other} is {given[other]} in RTL inputs and {core[other]} in the settings "
                       "of the chip.", "Keep one of them. The second one stands in the project "
                       "file under chip, coreParameters.")
    return None


def not_yet(project: ProjectInfo, what: str) -> Reason | None:
    """The same for a tool that cannot use values: ``what`` is "proof", "comparison" or
    "estimate"."""
    if not (given := values(project.descriptor)):
        return None
    if what == "estimate":
        return _reason(f"The estimate of the gates cannot use {_said(given.items())} yet.",
                       "Use the timing check before the layout: it can.")
    many = len(given) > 1
    return _reason(f"The {what} cannot use {_said(given.items())} yet, so it would be about "
                   "another circuit.", f"Write the value{'s' * many} into the source, or take "
                   f"{'them' if many else 'it'} out of {PLACE}.")


# ----------------------------------------------------------------- the form in Project settings


def _line(one: Parameter, value: int) -> str:
    """The parameter that a test needs, to hand this one on."""
    plain = one.type and ("[" not in one.type or RANGES.fullmatch(one.type))
    return (f"parameter {f'{one.type} ' * bool(plain)}{one.name} = "
            f"{one.value if WHOLE.fullmatch(one.value) else value}")


def _list(given: Iterable[str], one: Instance, order: list[Parameter], old: str,
          parts: list[tuple[str, str]]) -> tuple[str, str]:
    """The whole new list behind the name of the design, with what stands in the old one for the
    other parameters. Or why nobody can write it: each part needs its name, because the language
    refuses names and places in one list."""
    known = {other.name for other in order}
    if all(name in known and _handed(one, name, order) == name for name in given):
        return "", ""   # it is right as it stands
    new: dict[str, str] = {}
    for at, (name, text) in enumerate(parts):
        if not name and (at >= len(order) or any(other.local for other in order[:at + 1])):
            first = next(iter(given))
            return "", (f"NanoMuck cannot tell which parameters the values in {old} stand for. "
                        f"Write each of them with its name, for example .{first}({first}).")
        new[name or order[at].name] = text if name else f".{order[at].name}({text})"
    new |= {name: f".{name}({name})" for name in given}
    return f"#({', '.join(new.values())})", ""


def _needs(project: ProjectInfo, projects: ProjectService, known: dict[str, Parameter]
           ) -> dict[str, Any] | None:
    """What one test has to have, so that it tries the values. None: it does already. ``lines`` go
    into the list in its head when it is ``listed``, else below its first line. ``moved``: these
    stand in its body and have to go into the list, too. ``hand`` takes the place of ``old``."""
    given, found = values(project.descriptor), tested(project, projects)
    if not (said := _told(found, given, project, "tests")):
        return None
    top, test = (project.descriptor[part]["top"] for part in ("design", "simulation"))
    need = {"test": test, "missing": [*(name for name, _ in found.wrong), *found.unseen],
            "fixed": [], "moved": [], "listed": False, "lines": [], "old": "", "hand": ""}
    seen, why = _bench(project, projects, top, test), ""
    if seen.plain:
        one = min(seen.plain, key=lambda one: _open(
            _by_instance(one, given, seen.design, seen.test)))
        old, parts = given_to(seen.test, top, one.name, one.line - seen.line + 1)
        hand, why = _list(given, one, [*seen.design.parameters], old, parts)
    if why or not seen.plain:
        return need | {"said": " ".join([*said, why or seen.why])}
    own = {one.name: one for one in seen.test.parameters}
    for name in given:
        if name in own and not own[name].local and (   # it is there, and cannot hold the value
                unfit := _unfit(own[name], given[name], test)):
            said.append(f"{unfit[0]} Write {_line(known[name], given[name])} in its place.")
    end = "" if seen.test.listed else ";"
    return need | {
        "said": " ".join(said), "listed": seen.test.listed, "old": old if hand else "",
        "hand": hand, "moved": [name for name in given if name in own and own[name].beside],
        "fixed": [name for name in given
                  if name in own and own[name].local and not own[name].beside],
        "lines": [_line(known[name], value) + end for name, value in given.items()
                  if name not in own or own[name].local and not own[name].beside]}


def describe(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    """What the form shows. ``unread``: why the parameters are not known. ``blocked``: why no run
    starts with these values. ``gone``: the names that nothing of the source stands for."""
    descriptor, given = project.descriptor, values(project.descriptor)
    top = str((descriptor.get("design") or {}).get("top") or "")
    answer: dict[str, Any] = {"module": top, "unread": None, "blocked": None, "parameters": [],
                              "gone": [], "tests": []}
    if not top:
        return answer | {"unread": "The project has no digital design, so there are no "
                                   "parameters."}
    read = header(project, projects, top)
    known = {one.name: one for one in read.parameters if not one.local} if read else {}
    if read is None and top not in index_project(project, projects, "synthesis")[0]:
        answer["unread"] = (f"The module {top} was not found in the circuit files, so its "
                            "parameters are not known here.")
    elif read is None or not known and (read.includes or not (read.pins or read.bare)):
        answer["unread"] = f"NanoMuck could not read the parameters of {top}."
    answer["parameters"] = [
        {"name": one.name, "type": one.type, "source": one.value, "line": one.line,
         "number": int(one.value.replace("_", "")) if WHOLE.fullmatch(one.value) else None,
         "why": (_unfit(one, 0, top) or (None,))[0]} for one in known.values()]
    answer["gone"] = [{"name": name, "said": None if answer["unread"] else _wrong(
        name, value, read, top).message} for name, value in given.items() if name not in known]
    if answer["gone"] or not given:
        return answer
    if wrong := refusal(project, projects):
        return answer | {"blocked": f"{wrong.message} {wrong.hint}"}
    if descriptor.get("simulation"):
        answer["tests"] = [said for test in project_tests.tests_of(descriptor) if (
            said := _needs(project_tests.view(project, test), projects, known))]
    return answer


class ParametersRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    descriptor: dict[str, Any] | None = None


def _as_typed(project: ProjectInfo, projects: ProjectService, typed: dict[str, Any] | None
              ) -> ProjectInfo:
    """The settings as they stand in the window. A mistake in another part of them says nothing
    about the parameters, and with one in this part the saved ones have to do."""
    for one in (typed, project.descriptor | {"design": (typed or {}).get("design")}):
        try:
            projects._validate(one or {})  # noqa: SLF001 - a check without saving
        except ProjectError:
            continue
        return project.model_copy(update={"descriptor": one})
    return project


def build_router(projects: ProjectService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/v1/projects/module-parameters")
    def module_parameters(request: ParametersRequest) -> dict[str, Any]:
        """The parameters of the top module for the form in Project settings. Reads files only."""
        try:
            return describe(_as_typed(projects.open(request.descriptorPath), projects,
                                      request.descriptor), projects)
        except (ProjectError, ValueError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    return router
