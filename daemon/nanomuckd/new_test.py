"""A test for a circuit, made from the pins and the parameters in its source.

``POST /api/v1/projects/new-test`` gives the text and writes nothing. The test compiles, resets,
runs the clock and keeps the waves. It fails until a person writes the first value that they
expect, because nobody but them knows what the circuit should do. The line for it is a comment, and
the name in it is declared nowhere: a half edit cannot make the test pass.

Verilator and Icarus Verilog both have to take the text. Where that is not sure, for example for a
pin with a type of its own, the answer is the empty frame and one sentence that says why.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict

from nanomuckd.blocks import block_sources
from nanomuckd.design_hierarchy import KEYWORDS, PIN_NAME, Module, index_project
from nanomuckd.models import ProjectInfo
from nanomuckd.module_header import Header, Parameter, Pin, header
from nanomuckd.port_timing import (
    EVENTS,
    MAX_DEPTH,
    SAME_NET,
    _bodies,
    _clocks,
    _read,
    is_clock,
    is_reset,
)
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.reset_level import EDGES, level, names

# All words of the language, as in app/src/ide/fileNames.ts. The index of the modules knows fewer.
WORDS = KEYWORDS | set("""
accept_on alias before bind bins binsof break cell chandle checker class clocking config
constraint context covergroup coverpoint cross design dist endchecker endclass endclocking
endconfig endgroup endprogram endproperty endsequence eventually expect extends first_match
forkjoin global highz0 highz1 ifnone ignore_bins illegal_bins implements implies incdir include
inside instance interconnect intersect large let liblist library local matches medium modport
nettype new nexttime noshowcancelled null program property protected pull0 pull1
pulsestyle_ondetect pulsestyle_onevent pure rand randc randcase randsequence ref reject_on
restrict s_always s_eventually s_nexttime s_until s_until_with scalared sequence shortreal
showcancelled small soft solve strong strong0 strong1 super sync_accept_on sync_reject_on tagged
this throughout timeprecision timeunit unique0 until until_with untyped use uwire vectored virtual
wait_order weak weak0 weak1 wildcard with within
""".split())
FROM_PACKAGE = re.compile(r"[A-Za-z_]\w*::[A-Za-z_]\w*")
# What newFileText in app/src/ide/addFiles.ts writes, with the circuit in the example.
FRAME = """`timescale 1ns/1ps
module {test};

  // Put the circuit here, for example: {module} dut (.*);

  initial begin
    // Set the inputs, wait, then compare the outputs.
    #10 $finish;
  end

endmodule
"""


def _bad_name(kind: str, name: str, module: str, test: str) -> str | None:
    if name in WORDS or not PIN_NAME.fullmatch(name):
        return f"The {kind} {name} has a name that a test in SystemVerilog cannot use."
    if name == test:
        return f"{module} has a {kind} with the name {test}. Give the test another name."
    return None


def _bad_pin(read: Header, test: str) -> str | None:
    """Why no test can be made for these pins."""
    not_yet = "NanoMuck cannot write a test for one yet."
    if read.bare:
        return (f"{read.module} has no pins, so there is nothing that a test can set or look at. "
                "Write its pins first.")
    if not read.pins:
        return f"NanoMuck could not read the pins of {read.module}."
    for pin in read.pins:
        if not pin.direction:
            return f"The pin {pin.name} is an interface ({pin.type}). {not_yet}"
        if pin.array:
            return f"The pin {pin.name} is an array ({pin.name}{pin.array}). {not_yet}"
        if pin.type and not FROM_PACKAGE.fullmatch(pin.type):
            return (f"The pin {pin.name} has the type {pin.type}. NanoMuck can write a test for "
                    "wire, reg, logic, bit and a type of a package, as in pkg::name.")
        if why := _bad_name("pin", pin.name, read.module, test):
            return why
    return None


def _needed(read: Header, test: str) -> tuple[list[Parameter], str | None]:
    """The parameters that the test has to have, or why it cannot have them: those that can be
    changed, and the local ones that a width or one of the others names."""
    known = {one.name: one for one in read.parameters}
    waiting = [(f"The width of {pin.name}", pin.range) for pin in read.pins]
    waiting += [("", name) for name, one in known.items() if not one.local]
    taken: list[str] = []
    for said, written in waiting:   # grows while it is read
        for name in names(written, WORDS) if said else [written]:
            if name not in known:
                return [], (f"{said} uses {name}, and NanoMuck does not find {name} in "
                            f"{read.module}.")
            if name in taken:
                continue
            one = known[name]
            if one.type == "type" or one.array:
                return [], (f"The parameter {name} is {'an array' if one.array else 'a type'}. "
                            "NanoMuck cannot write a test with one yet.")
            if not one.value:
                return [], (f"The parameter {name} has no value in {read.module}, so the test "
                            "does not know one.")
            if why := _bad_name("parameter", name, read.module, test):
                return [], why
            taken.append(name)
            waiting.append((f"The parameter {name}", f"{one.type} {one.value}"))
    return [one for one in known.values() if one.name in taken], None


def _one_bit_inputs(read: Header) -> list[str]:
    return [pin.name for pin in read.pins
            if pin.direction == "input" and not pin.type and not pin.range]


def _clock_pins(project: ProjectInfo, projects: ProjectService, read: Header,
                modules: dict[str, Module], bodies: dict[str, str]) -> tuple[list[str], bool]:
    """The clocks, in the order of the pins, and whether only their names say so. For the top the
    one of the settings comes first."""
    if read.module == (project.descriptor.get("design") or {}).get("top"):
        found = _read(project, projects)["clocks"]
    else:
        works = _clocks(read.module, modules, bodies, {})
        found = [pin.name for pin in read.pins if pin.name in works and not is_reset(pin.name)]
    inputs = _one_bit_inputs(read)
    if clocks := [name for name in found if name in inputs]:
        return clocks, False
    # It can go only into a block without a source, for example a memory.
    return [name for name in inputs if is_clock(name)], True


def _ways(net: str, module: str, modules: dict[str, Module], bodies: dict[str, str],
          seen: set[tuple[str, str]], depth: int = 0) -> set[str]:
    """The edges of a net at which registers work, in this module and in the blocks below it."""
    if (module, net) in seen or module not in modules or depth > MAX_DEPTH:
        return set()
    seen.add((module, net))
    body = bodies.get(module, "")
    same, more, links = set[str](), {net}, SAME_NET.findall(body)
    while more:
        same |= more
        more = {left for left, right in links if right in more} - same
    found = {way for events in EVENTS.finditer(body)
             for way, name in EDGES.findall(events[1]) if name in same}
    for instance in modules[module].instances:
        ports = [port.name for port in modules[instance.module].ports] \
            if instance.module in modules else []
        pins = {**dict(zip(ports, instance.positional, strict=False)), **instance.connections}
        for port in ports:
            if pins.get(port, port if "*" in pins else "") in same:
                found |= _ways(port, instance.module, modules, bodies, seen, depth + 1)
    return found


def _free(name: str, taken: Collection[str]) -> str:
    while name in taken:
        name += "_"
    return name


def _signals(read: Header, resets: dict[str, tuple[int, str]],
             guessed: Collection[str]) -> list[str]:
    """One line for each pin. ``guessed``: the clocks that only their names show."""
    def row(pin: Pin) -> tuple[str, str]:
        both = pin.direction == "inout"
        words = [pin.type or ("wire" if both else "logic"), "signed" * pin.signed, pin.range]
        if both and pin.type:
            words.insert(0, "wire")
        value, note = "", "goes both ways: drive it with an assign" if both else ""
        if pin.name in resets:
            active, doubt = resets[pin.name]
            value = f" = {active}"
            note = f"reset, active at {active}" + (f" ({doubt})" if doubt else "")
        elif pin.direction == "input" and pin.type:   # an enum takes no 0 without a cast
            note = "has no value yet: give it one below"
        elif pin.direction == "input":
            value = " = '0" if pin.range else " = 0"
            note = "clock (guessed from the name)" if pin.name in guessed else ""
        return " ".join(filter(None, words)), f"{pin.name}{value};{f'  // {note}' if note else ''}"

    rows = [row(pin) for pin in read.pins]
    width = max(len(kind) for kind, _ in rows)
    return [f"  {kind:<{width}} {rest}" for kind, rest in rows]


def _clock_lines(clocks: list[str], period: float | None, half: str) -> list[str]:
    if not clocks:
        return []
    said = f"{period or 10:.6f}".rstrip("0").rstrip(".")
    more = len(clocks) > 1
    if period is None:
        notes = [f"The clocks: {said} ns each. Change them here." if more
                 else f"The clock: {said} ns. Change it here."]
    else:
        notes = [f"The clock: {said} ns, as in the project settings.",
                 *([f"The settings have one clock only. The others run with {said} ns too: change "
                    "it here."] if more else [])]
    return [*(f"  // {note}" for note in notes),
            *(f"  always #{half} {name} = ~{name};" for name in clocks), ""]


def _steps(read: Header, clocks: list[str], resets: dict[str, tuple[int, str]],
           ways: set[str]) -> list[str]:
    """The reset, and the place for the inputs. ``ways``: the edges at which the circuit works."""
    edge, when = "negedge", "Inputs change at the falling edge of the clock."
    if ways == {"neg"}:
        edge, when = "posedge", ("Inputs change at the rising edge, the circuit works at the "
                                 "falling one.")
    elif ways == {"pos"}:
        when = "Inputs change at the falling edge, the circuit works at the rising one."

    def wait(count: int) -> str:
        return f"    repeat ({count}) @({edge} {clocks[0]});" if clocks else "    #10;"

    lines = []
    if resets:
        on = "The resets are" if len(resets) > 1 else "The reset is"
        lines += [f"    // {on} on for {f'three clocks. {when}' if clocks else '10 ns.'}",
            wait(4 if edge == "posedge" else 3),   # the clock begins at 0, and then it rises first
            *(f"    {name} = {1 - active};" for name, (active, _) in resets.items()), ""]
    others = [pin for pin in read.pins if pin.direction == "input"
              and pin.name not in {*clocks, *resets}]
    if others:
        plain = next((f", for example: {pin.name} = 1;" for pin in others
                      if not pin.type and not is_clock(pin.name)), ".")
        lines.append(f"    // Set the inputs here{plain}")
    return [*lines, wait(2), ""]


def _check(read: Header, checks: str, taken: Collection[str]) -> list[str]:
    """The line to fill in, and the one that ends the test as long as nobody did."""
    counted = f"{checks} = {checks} + 1;"
    outputs = [pin for pin in read.pins if pin.direction == "output"]
    if not outputs:
        wrong = _free("SOMETHING_WRONG", taken)
        return ["    // CHECK: take the // away from the next line, and write what must not happen "
                f"in place of {wrong}.",
                f'    // if ({wrong}) $fatal(1, "say here what is wrong"); {counted}', "",
                f'    if ({checks} == 0) $fatal(1, "No check is written yet. {read.module} has no '
                'output: say here what must be true.");']
    name = next((pin for pin in outputs if not pin.type), outputs[0]).name
    value = _free("EXPECTED", taken)
    return ["    // CHECK: take the // away from the next line, and write the value that "
            f"{name} must have here in place of {value}.",
            f'    // if ({name} !== {value}) $fatal(1, "{name} is %0d, and that is not the '
            f'expected value", {name}); {counted}', "",
            f'    if ({checks} == 0) $fatal(1, "No expected value is written yet. {name} is %0d '
            f'here.", {name});']


def _text(read: Header, needed: list[Parameter], clocks: list[str], guessed: bool, ways: set[str],
          resets: dict[str, tuple[int, str]], test: str, period: float | None) -> str:
    taken = {test, *(pin.name for pin in read.pins), *(one.name for one in read.parameters)}
    dut, checks = _free("dut", taken), _free("checks", taken)
    half = max(1, round((period or 10) * 500))   # in ps, the smallest step of the time scale
    handed = [one.name for one in needed if not one.local]
    lines = ["`timescale 1ns/1ps", "",
             f"// A test for {read.module}, made from its pins. It fails until you write what you "
             "expect: see CHECK.", f"module {test};"]
    if needed:
        lines += [f"  // The parameters of {read.module}, with the values of its source.",
                  *(f"  {'localparam' if one.local else 'parameter'} "
                    f"{f'{one.type} ' if one.type else ''}{one.name} = {one.value};"
                    for one in needed), ""]
    lines += [*_signals(read, resets, clocks if guessed else ()), ""]
    if handed:
        lines += [f"  {read.module} #(", ",\n".join(f"    .{name}({name})" for name in handed),
                  f"  ) {dut} ("]
    else:
        lines.append(f"  {read.module} {dut} (")
    lines += [",\n".join(f"    .{pin.name}({pin.name})" for pin in read.pins), "  );", "",
              f"  int {checks} = 0;  // how many values were compared", "",
              *_clock_lines(clocks, period, f"{half / 1000:.3f}".rstrip("0").rstrip(".")),
              "  initial begin", f'    $dumpfile("{test}.vcd");', f"    $dumpvars(0, {test});", "",
              *_steps(read, clocks, resets, ways), *_check(read, checks, taken),
              f'    $display("PASS: {test}");', "    $finish;", "  end", "",
              "  // A test that hangs ends here.", "  initial begin",
              f"    #{2 * half if clocks else 10000};",   # 1000 periods, in ns
              '    $fatal(1, "The time limit of the test is reached.");', "  end", "endmodule", ""]
    return "\n".join(lines)


def _with_blocks(project: ProjectInfo) -> ProjectInfo:
    """The project as a simulation reads it: the files of its blocks stand behind its own."""
    descriptor = project.descriptor
    if not (more := block_sources(descriptor)):
        return project
    design = descriptor.get("design") or {}
    return project.model_copy(update={"descriptor": {**descriptor, "design": {
        **design, "sources": [*(design.get("sources") or []), *more]}}})


def write_test(project: ProjectInfo, projects: ProjectService, module: str,
               test: str) -> dict[str, Any]:
    """The text of a new test with the name ``test`` for this module. ``from``: "pins", or "frame"
    when there is only the empty one, and then ``unread`` says why."""
    for name in (module, test):
        if not PIN_NAME.fullmatch(name):
            raise ProjectError(f"'{name}' cannot be the name of a module. Use letters, digits and "
                               "_, and do not begin with a digit.")
        if name in WORDS:
            raise ProjectError(f"'{name}' is a word of the language. Choose another name.")
    if module == test:
        raise ProjectError(f"The test needs a name of its own: {module} is the circuit.")
    project = _with_blocks(project)
    read = header(project, projects, module, "simulation")
    needed: list[Parameter] = []
    if read is None:
        why: str | None = (f"The module {module} was not found in the circuit files, so its pins "
                           "are not known here.")
    elif not (why := _bad_pin(read, test)):
        needed, why = _needed(read, test)
    if read is None or why:
        return {"text": FRAME.format(test=test, module=module), "module": module, "from": "frame",
                "unread": why, "clocks": [], "resets": []}
    modules = index_project(project, projects, "simulation")[0]
    bodies = _bodies(project, modules)
    clocks, guess = _clock_pins(project, projects, read, modules, bodies)
    ways = _ways(clocks[0], module, modules, {**bodies, module: read.body}, set()) \
        if clocks else set()
    resets = {name: level(name, read) for name in _one_bit_inputs(read)
              if name not in clocks and is_reset(name)}
    period = ((project.descriptor.get("asic") or {}).get("clock") or {}).get("periodNs")
    return {"text": _text(read, needed, clocks, guess, ways, resets, test, period),
            "module": module, "from": "pins", "unread": None, "clocks": clocks,
            "resets": [{"name": name, "active": active, "guessed": bool(doubt)}
                       for name, (active, doubt) in resets.items()]}


class NewTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    module: str
    test: str


def build_router(projects: ProjectService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/v1/projects/new-test")
    def new_test(request: NewTestRequest) -> dict[str, Any]:
        """The text of a new test for a module. Reads only: the window writes the file."""
        try:
            return write_test(projects.open(request.descriptorPath), projects, request.module,
                              request.test)
        except (ProjectError, ValueError, OSError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    return router
