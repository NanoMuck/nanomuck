"""The messages of the simulators that a beginner meets most, in plain words.

``plain`` turns one message of Verilator or Icarus Verilog into what it means and what to do. A
message that is not known here stays as the tool wrote it. The tool's own words are never lost: they
stand in the log, and ``Reason.said`` keeps them for "Details".

One mistake is often reported many times: a signal that is one bit too short in every line that uses
it, and a line in each copy of its module. ``Words.about`` says what a message is about, so that
``together`` can make one entry of them.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Hashable, Iterable
from dataclasses import dataclass
from typing import Any

SUGGESTED = re.compile(r"\.\.\. Suggested alternative: '([^']+)'")
INSTANCE = re.compile(r"\.\.\. note: In instance '([^']+)'")
# "   src/a.v:18:19: ... Location of blocking assignment", and of Icarus
# "src/a.v:18:      : It was declared here as a module."
THERE = re.compile(r"^(?:\s+(?P<path>\S.*?):(?P<line>\d{1,9}):(?:\d{1,9}:)? \.\.\. Location of "
                   r"(?P<what>.+?)\s*|(?P<path2>[^\s:]+\.\w+):(?P<line2>\d{1,9}):\s+: It was "
                   r"declared here as an? (?P<what2>[\w ]+)\.\s*)$")
EXCERPT = re.compile(r"^\s*(\d{1,9}) \| (.*)$")
# What an assignment sets, in front of its sign: a name, also with bits of it.
TARGET = re.compile(r"([A-Za-z_][\w$]*(?:\s*\[[^\[\]]*\])*)\s*$")
# "32 or 9 bits": a number without a width is in it, and it needs 9.
WIDTH = re.compile(
    r"^(?:Operator VAR '(?P<var>[^']+)'|Operator (?P<op>\w+)|Logical operator (?P<yes>\w+)|"
    r"\w+ port connection '(?P<pin>[^']+)') expects (?P<bare>\d+ or )?(?P<want>\d+) bits? on "
    r"the .+?, but .+?'s (?P<kind>\w+)(?: '(?P<name>.+)')? generates (?P<free>\d+ or )?"
    r"(?P<got>\d+) bits?\.?$")
INDEX = re.compile(r"^Bit extraction of (?:array|var)\[(\d+):(\d+)\] requires (\d+) bit index, "
                   r"not (?:\d+ or )?(\d+) bits?\.?$")
COMPARES = {"EQ", "NEQ", "LT", "LTE", "GT", "GTE", "LTS", "LTES", "GTS", "GTES", "EQCASE",
            "NEQCASE", "EQWILD", "NEQWILD", "CASE"}
# Both sides have a sign: a number like 8'd1 has none and would make another comparison of it. Of
# the others only UNSIGNED say that one side has none.
SIGNED, UNSIGNED = {"LTS", "LTES", "GTS", "GTES"}, {"LT", "LTE", "GT", "GTE"}
NUMBERS = re.compile(r"(?<![A-Za-z_$\d])\d+(?:'s?[hbdo][\w?]+)?")
MAX_SAID, MAX_LINES, MAX_MORE = 20, 8, 12


@dataclass(frozen=True)
class Words:
    """``about``: what this message can be about, the likeliest first; messages about the same
    thing in one file are one entry. ``place``: the line to open, when the tool names another."""

    message: str
    hint: str | None = None
    about: tuple[tuple[Any, ...], ...] = ()
    place: tuple[str, int] | None = None


def _there(item: dict[str, Any]) -> list[tuple[str, str, int]]:
    """The other places that the tool names below its message: what is there, the file, the line."""
    found = filter(None, map(THERE.match, item.get("more") or []))
    return [(one["what"] or one["what2"], one["path"] or one["path2"],
             int(one["line"] or one["line2"])) for one in found]


def bits(count: int) -> str:
    return f"{count} bit{'s' * (count != 1)}"


def _name(printed: str) -> str:
    """``box_x`` of ``tb.dut.box_x``: the top module of a run stands in front of every name."""
    return printed.rpartition(".")[2]


def _listed(items: Iterable[Any], most: int = MAX_LINES) -> str:
    said = [str(item) for item in items]
    if len(said) > most:
        said = [*said[:most - 1], f"{len(said) - most + 1} more"]
    return f"{', '.join(said[:-1])} and {said[-1]}" if len(said) > 1 else "".join(said)


def _target(item: dict[str, Any], start: bool = False) -> str | None:
    """What the assignment in this place sets, from the line that the tool prints below. ``start``:
    it can be the first value in a declaration, where the tool names the place of the value."""
    column = item.get("column")
    line = next((found[2] for row in item.get("more") or [] if (found := EXCERPT.match(row))
                 and int(found[1]) == item["line"]), None)
    if line is None or not column:
        return None
    before = line[:column - 1]
    if not re.match(r"<?=(?!=)", line[column - 1:]):
        sign = re.search(r"(?<![=!<>])=(?!=)[^;=]*$", before) if start else None
        if not sign:
            return None
        before = before[:sign.start()]
    found = TARGET.search(before)
    return re.sub(r"\s", "", found[1]) if found else None


# ---- widths. A hint names what is right in each case and never asks for a change that gives the
# circuit another value: the message does not say which side is the wrong one, nor what is signed.

FILLED = "To write that on purpose: {{{missing}'d0, {name}}}, when {name} is not signed."
ORDER = "Without names the order counts, so write the pins with their names, .pin(signal)."
A_NUMBER = "and the number"
PINS = (f"Is it the right signal? {ORDER} If it is the right one, look at both declarations: one "
        "of the two can have the wrong width.")
# In front of it for several pins, of which some have a number: that has no declaration.
IT_FITS = ("If a number is connected and it fits into its pin, write it with the width of the pin, "
           "for example 8'd1 for 8 bits. ")
TOO_LARGE = ("For a number that does not fit into its pin, take a smaller one, or correct the "
             "width of the pin in its module. ")
NEVER = "can never reach a value that needs more bits than it has."


def _range(count: int) -> str:
    return f"[{count - 1}:0]"


def _holds(name: str, count: int, signed: bool | None) -> str:
    """The range for a number that needs ``count`` bits. With a sign it needs one more; None: the
    message does not say whether ``name`` has one."""
    return f"{_range(count + 1)}, which has one bit for the sign" if signed else _range(count) + (
        f", or {_range(count + 1)} when {name} is signed" if signed is None else "")


def _lower(name: str, count: int) -> str:
    return f"{name}[0]" if count == 1 else name + _range(count)


def _written(number: str | None, count: int) -> str | None:
    """The same number with more bits: 10'h5 for 8'h5. One with a sign or with x is another one."""
    found = re.fullmatch(r"\d+'h([0-9a-f]+)", number or "")
    return (f"Write the number with {bits(count)}, for example {count}'h{found[1]} for {number}."
            if found else None)


def _width(found: re.Match[str], item: dict[str, Any]) -> Words:
    want, got, kind, name = int(found["want"]), int(found["got"]), found["kind"], found["name"]
    own = _name(name) if name and kind in {"VARREF", "VARXREF"} else None
    number = kind == "CONST"
    # A number is printed with its width. Each copy of a module can have another one of 32 bits.
    plain32 = number and got == 32
    value = own or ("the number" + f" {name}" * (not plain32 and not found["free"]) if number
                    else "the value")
    said = own or "T" + value[1:]
    has = "needs" if found["free"] and (own or number) else "has"
    cut = f"the upper {'bit is' if got - want == 1 else f'{got - want} bits are'} cut off"
    # What to do with a number that is too long.
    shorter = (f"A number without a width has 32 bits, and what is worked out with it, too. If it "
               f"fits into {bits(want)}, write it with its width, for example {want}'d1."
               if plain32 else f"The number does not fit into {bits(want)}." if found["free"] else
               f"If the number fits into {bits(want)}, write it with {want}.")
    if pin := found["pin"]:
        there = (f"{own}, which is connected to it," if own else f"{value} that is connected to it"
                 if number else "what is connected to it")
        hint = PINS if not number else _written(name, want) if want > got else shorter
        if number and found["free"] and got > want:
            hint += (f" Is it the right pin? {ORDER} If it is, take a smaller number, or correct "
                     "the width of the pin in its module: "
                     f"{_holds('the pin', got, None)}.")
        return Words(f"The pin {_name(pin)} has {bits(want)}, and {there} {has} {got}"
                     f"{f': {cut}' if number and got > want else ''}.", hint,
                     (("pins", item["line"]),))
    if found["yes"]:
        what = own or "value"
        return Words(f"{own or 'This value'} has {bits(got)}, and this line asks it like a yes or "
                     "no.", "It counts as yes when any of its bits is 1. If that is meant, write "
                     f"it out: {what} != 0, and {what} == 0 in place of !{what}. If one bit is "
                     f"meant, name it, for example {what}[0].", (("yes", own),) if own else ())
    target = found["var"] and _name(found["var"])
    assigns = bool(target) or (found["op"] or "").startswith("ASSIGN")
    compares = found["op"] in COMPARES
    # Only a comparison tells whether there is a sign, and not each one.
    signed = found["op"] in SIGNED or (False if found["op"] in UNSIGNED else None)

    def about(role: str) -> tuple[tuple[Any, ...], ...]:
        return (("width", own, got, want, role, signed),) if own and got > 1 else ()

    longer = f"declare it with {_range(want)}"
    if not assigns:
        hint = _written(name, want) if number else None
        if compares:
            if not number:
                hint = f"It {NEVER}"
            if own and found["bare"]:
                hint += f" If it has to, declare it with {_holds('it', want, signed)}."
            elif own:
                hint += f" If it has to, {longer}." + (
                    "" if signed else " If the other side is a number or a parameter that "
                    f"fits into {bits(got)}, write it with its width, for example {got}'d1, when "
                    f"{own} is not signed.")
        elif own and want > got:
            more = want - got
            hint = (f"The missing upper bits are filled up first. If {own} has to hold "
                    f"{bits(want)}, {longer}. {FILLED.format(missing=more, name=own)}")
            if found["op"] == "NOT":
                hint = ("The missing upper bits are filled up before the ~, so they can become 1. "
                        f"If they have to be 0, write {{{more}'d0, ~{own}}}. If {own} has to hold "
                        f"{bits(want)}, {longer}.")
        return Words(f"{said} has {bits(got)} and is compared with {bits(want)}." if compares else
                     f"{said} has {bits(got)}, and this line works with {bits(want)}.",
                     hint, about(("never" if found["bare"] else "compared") if compares else
                                 "turned" if found["op"] == "NOT" else "worked with"))
    if not target:
        target = _target(item, start=found["op"] == "ASSIGN")
    whole = bool(target) and "[" not in target   # some bits of a signal have no declaration
    left = (("width", target, want, got, "given" if has == "needs" else "set", None),
            ) if whole and want > 1 and found["op"] else ()
    if want > got:
        lost = "the missing upper bits are filled up"
        if own:
            hint = (f"If {own} has to hold {bits(want)}, {longer}. If not, nothing is lost. "
                    f"{FILLED.format(missing=want - got, name=own)}")
        else:
            hint = _written(name, want) if number else (
                f"If you expected a value with all {want} bits, the right side is too short. If "
                "not, this line can stay.")
    else:
        lost = cut
        if plain32:   # as written without one, for example 1
            hint = shorter
        else:
            wider = ("the left side is too short" if not whole else f"declare {target} with "
                     f"{_holds(target, got, None) if found['free'] else _range(got)}")
            other = (f"If not, choose the lower ones yourself, for example {_lower(own, want)}."
                     if own else shorter if number else
                     "If not, a number or a signal in this line has more bits than it needs.")
            hint = f"If the upper bits are needed, {wider}. {other}"
    gets = f"{own}, which it gets," if own else f"{value} that it gets"
    return Words(f"{target or 'The left side'} has {bits(want)}, and {gets} {has} {got}: {lost}.",
                 hint, (*left, *about("read")))


LOOK = ("Look at each place. Where more bits go into fewer, the upper ones are cut off: are they "
        "needed there? Where fewer go into more, the missing ones are filled up.")
# With the declaration to open (problem_rows.at_declaration).
ONCE = "correct the width once, where it is declared"


def _widths(name: str, own: int, others: set[int], roles: set[str],
            signs: set[bool | None]) -> str:
    """The hint for a signal with ``own`` bits that several places use with ``others``. ``roles``:
    what they do with it. "set", "read", "worked with", "turned" (by a ~) and "compared"; and with a
    number that has no width and needs more bits, "given" (it is set to it) and "never" (compared).
    ``signs``: what the comparisons say about a sign."""
    need, lacks = max(others), roles & {"given", "never"}
    if need < own and roles == {"read"}:
        return "The upper bits are cut off in each place. If they are needed, the left sides are " \
               "too short. If not, choose the lower ones yourself" + (
                   f", for example {_lower(name, need)}." if len(others) == 1 else ".")
    if need < own and roles == {"set"}:
        return (f"The missing upper bits are filled up. If you expected values with all {own} "
                "bits, the right sides are too short. If not, these lines can stay.")
    no_room = f" A number in these lines does not fit into {bits(own)}." if lacks else ""
    if min(others) < own:
        return LOOK + no_room
    # The largest one of several is not right for each place, so no range is named then.
    one = len(others) == 1
    signed = True if True in signs else False if signs == {False} else None
    once = ONCE + (f": {_holds(name, need, signed) if lacks else _range(need)}." if one else ".")
    right = f" If its {bits(own)} are right, "
    if roles <= {"compared", "never"}:
        first = (f"{name} can never reach a value that needs {bits(need)}."
                 if one and roles == {"never"} else f"{name} {NEVER}") + f" If it has to, {once}"
        return first if lacks else f"{first} If not, these lines can stay." + (
            "" if signed else f" A number or a parameter that fits into {bits(own)} can have its "
            f"width, for example {own}'d1, when {name} is not signed.")
    if roles == {"given"}:
        return f"{name} is too short for these numbers. If it has to hold them, {once}"
    first = f"If {name} has to hold {bits(need) if one else f'more than {bits(own)}'}, {once}"
    if lacks:
        return first + no_room
    if roles == {"set"}:
        return f"{first} If {bits(own)} are enough, give it only the lower {own} in each place."
    if "turned" in roles:
        return (f"{first}{right}look at each ~: the missing upper bits are filled up before it, so "
                "they can become 1.")
    if roles <= {"read", "worked with"}:
        return (f"{first}{right}the missing upper bits are filled up"
                f"{' first' if 'worked with' in roles else ', and nothing is lost'}.")
    gets = "upper bits that it gets are cut off, and missing ones" if "set" in roles else (
        "missing upper bits")
    return f"{first}{right}these lines can stay: {gets} are filled up where it is used." + (
        f" But {name} {NEVER}" * ("compared" in roles))


def _index(found: re.Match[str], _item: dict[str, Any]) -> Words:
    ends, need, got = (int(found[1]), int(found[2])), int(found[3]), int(found[4])
    hint = None if max(ends) >= 2 ** need else (   # the first entry is not number 0
        "With so few bits the upper entries are never chosen." if got < need else
        f"If the number never goes above {max(ends)}, choose the lower bits yourself, for example "
        f"{_lower('address', need)}.")
    return Words(f"This place chooses one of {abs(ends[0] - ends[1]) + 1}, which needs "
                 f"{bits(need)}, and the number in the brackets has {got}.", hint)


def _both_signs(found: re.Match[str], item: dict[str, Any]) -> Words:
    """= and <= for one signal. The declaration that the tool names is not the mistake."""
    places = {what: (path, line) for what, path, line in _there(item)}
    name = _name(found["name"])
    one, other = places.get("blocking assignment"), places.get("nonblocking assignment")
    where = " here, and with <= in line " + str(other[1]) if one and other else (
        " in one place and with <= in another one")
    return Words(f"{name} gets its value with ={where}.",
                 "Use one of them only: <= in a block with @(posedge clk), = in a block without a "
                 "clock.", place=one)


def _in_blocks(found: re.Match[str], item: dict[str, Any]) -> Words:
    """A signal with two blocks. The tool opens its declaration, where nothing is wrong."""
    name = _name(found["name"])
    places = [(path, line) for what, path, line in _there(item) if "driv" in what]
    if len(places) != 2 or places[0] == places[1]:
        return Words(f"{name} is set in more than one block.", ONE_BLOCK)
    # The later one of a file; of two files the one that the tool names first.
    here, other = places if places[0][0] != places[1][0] else sorted(places, reverse=True)
    return Words(f"{name} is set in more than one block: here and in "
                 f"{'' if other[0] == here[0] else other[0] + ', '}line {other[1]}.", ONE_BLOCK,
                 place=here)


def _unknown(what: str, correct: str = "") -> Callable[[re.Match[str], dict[str, Any]], Words]:
    """A name that is not there, with the one that the tool found instead."""
    def words(found: re.Match[str], item: dict[str, Any]) -> Words:
        near = next((there[1] for row in item.get("more") or []
                     if (there := SUGGESTED.search(row))), None)
        name = _name(found["name"])
        named = what.format(name=name, part=_name(found.groupdict().get("part") or ""))
        other = correct or {"The": "Compare it with the module: capital letters count, too."}.get(
            named.partition(" ")[0], "Declare it, for example wire " + name + "; or correct it. "
            "Capital letters count, too.")
        return Words(named, f"Did you mean {near}?" if near else other)
    return words


def _open_pin(found: re.Match[str], item: dict[str, Any]) -> Words:
    pin = _name(found["name"])
    return Words(f"The pin {pin} is not connected here.", "An input without a signal has no known "
                 f"value. If an output is not needed, write .{pin}() to say so.",
                 (("open", item["line"]),))


UNITS = {"module", "package", "interface", "program"}   # of which a file can hold several


def _double(found: re.Match[str], item: dict[str, Any]) -> Words:
    """The same name twice. Verilator goes on with the first module, and Icarus stops: it says so
    where the second one begins, and again at its end."""
    given, name = found.groupdict(), _name(found["name"])
    what, path, line = next(iter(_there(item)), (
        (given.get("what") or "").lower(), given.get("path"),
        given.get("line") and int(given["line"])))
    what = "module" if what == "original declaration" else what
    remove = "Remove one of the two, or give it another name."
    if what not in UNITS:
        other = f"{'' if path == item['path'] else f'{path}, '}line {line}"
        return Words(f"{name} is declared twice{f': here and in {other}' if line else ''}.", remove)
    ends = "Verilator takes the first one." if item.get("code") else "Icarus Verilog stops at this."
    if path == item["path"]:
        return Words(f"The {what} {name} stands twice in this file: here and in line {line}. "
                     f"{ends}", remove)
    return Words(f"The {what} {name} stands here and in "
                 f"{f'{path}, line {line}' if path else 'another file'}. {ends}",
                 "Take one of the two files out of the list in Project settings, RTL inputs, "
                 "Circuit files. The file itself stays in the project.")


def _other_name(found: re.Match[str], item: dict[str, Any]) -> Words:
    """Each file is named after what stands in it, so that the lint can find it."""
    what = {"IFACE": "interface"}.get(found["what"], found["what"].lower())
    name, ending = _name(found["name"]), re.search(r"\.\w+$", item["path"] or "")
    return Words(f"The {what} {name} stands in a file with another name. Nothing is wrong.",
                 f"One {what} for each file, with its name, is easier to find: {name}"
                 f"{ending[0] if ending else '.v'}.")


def _said(message: str, hint: str, often: bool = False
          ) -> Callable[[re.Match[str], dict[str, Any]], Words]:
    """``often``: a person who writes it once writes it in many lines."""
    def words(found: re.Match[str], _item: dict[str, Any]) -> Words:
        given = {key: _name(value) for key, value in found.groupdict().items() if value}
        return Words(message.format(**given), hint.format(**given),
                     (("often", message),) if often else ())
    return words


NAME = r"[`'\"]*(?P<name>[A-Za-z_\\][^\s'`\"]*)['`\"]*"
A_MISTAKE = "The Verilog text has a mistake here or just before: {said}."
# Icarus goes on after a syntax error and trips over what follows, also in the next file.
FOLLOWS_SYNTAX = re.compile(r"(?:Malformed |Invalid module |Syntax in |Errors? in )")
MISSING = "No file on the list has the module {name}."
MISSING_HINT = ("Compare the name with the one behind the word module. When a file of yours has "
                "it, add it in Project settings, RTL inputs, Circuit files.")
ONE_BLOCK = "Set it in one place only. Every signal has one block or one assign that sets it."
KNOWN: tuple[tuple[re.Pattern[str], Callable[[re.Match[str], dict[str, Any]], Words]], ...] = tuple(
    (re.compile(pattern), words) for pattern, words in (
        (WIDTH.pattern, _width),
        (INDEX.pattern, _index),
        (r"^Port \d+ \((?P<name>\w+)\) of (?P<part>\w+) expects (?P<want>\d+) bits?, got "
         r"(?P<got>\d+)\.", lambda found, item: Words(
             f"The pin {found['name']} of {found['part']} has {bits(int(found['want']))}, and "
             f"{found['got']} are connected.", (
                 f"If it is a number that fits into {bits(int(found['want']))}, write it with its "
                 f"width, for example {found['want']}'d1. " if found["got"] == "32" else "") + PINS,
             (("pins", item["line"]),))),
        # As a chip build says it (failures.KNOWN_BUILD_ERRORS). What to do needs the file itself.
        (rf"^(?P<said>(?:syntax error|{FOLLOWS_SYNTAX.pattern}).*?)\.?$", lambda found, _: Words(
            A_MISTAKE.format(said=found["said"]))),
        (rf"^(?:Cannot find file containing module|Unknown module type): {NAME}",
         _said(MISSING, MISSING_HINT)),
        (rf"^(?:Unsupported: )?Blocked and non-blocking assignments to same variable: {NAME}",
         _both_signs),
        (rf"^Can't find definition of (?:variable|signal): {NAME}",
         _unknown("{name} is not known here.")),
        (rf"^Unable to bind (?:wire/reg/memory|parameter|variable)\s+{NAME}",
         _unknown("{name} is not known here.")),
        (rf"^(?:Signal definition not found, creating implicitly:|implicit definition of wire) "
         rf"{NAME}",
         _unknown("{name} is not declared, so it is taken as a wire of 1 bit.")),
        (rf"^Can't find definition of (?:task/function|function|task): {NAME}",
         _unknown("The function or task {name} is not known here.",
                  "Write the function or task, or correct its name. Capital letters count, too.")),
        (rf"^Parameter not found: {NAME}", _unknown("The parameter {name} is not in this module.")),
        (rf"^Pin not found: {NAME}", _unknown("The pin {name} is not in this module.")),
        (rf"^port {NAME} is not a port of (?P<part>\S+?)\.?$",
         _unknown("The pin {name} is not in the module of {part}.")),
        (rf"^parameter {NAME} not found in [`'](?P<part>[^'`]+)['`]",
         _unknown("The parameter {name} is not in the module of {part}.")),
        (rf"^Cell has missing pin: {NAME}", _open_pin),
        (r"^Instantiating module \S+ with dangling input port \d+ \((?P<name>[^)]+)\) floating",
         _open_pin),
        (rf"^Duplicate declaration of (?P<what>module): {NAME}", _double),
        (rf"^{NAME} has already been declared in this scope", _double),
        (rf"^(?P<what>Module) {NAME} was already declared here: (?P<path>.+):(?P<line>\d+)$",
         _double),
        (rf"^Filename '[^']*' does not match (?P<what>MODULE|PACKAGE|IFACE|PROGRAM) name: {NAME}",
         _other_name),
        (rf"^Latch inferred for signal {NAME}", _said(
            "{name} keeps its old value in some cases, because this block does not set it in every "
            "case. That makes a latch.",
            "Set {name} at the start of the block, before the if or case, or write the missing "
            "else or default.")),
        (r"^Blocking assignment '=' in sequential logic process", _said(
            "This line stands in a block with a clock and uses =.",
            "Write <= here. With = the result can depend on which block the simulator takes "
            "first.", often=True)),
        (r"^Non-blocking assignment '<=' in combinational logic process", _said(
            "This line stands in a block without a clock and uses <=.", "Write = here.",
            often=True)),
        (r"^Non-blocking assignment '<=' in initial/final block", _said(
            "This line stands in an initial block and uses <=. The simulator takes it as =.",
            "Write = for a value at the start of the test.", often=True)),
        (rf"^Signal has multiple driving blocks(?: with different clocking)?: {NAME}",
         _in_blocks),
        (rf"^(?:Bits \S+ of signal|Signal) {NAME} ha(?:s|ve) multiple (?:combinational )?drivers",
         _said("{name} is set in more than one place.", ONE_BLOCK)),
        (rf"^(?:Procedural assignment to wire, .*: {NAME}$)",
         _said("{name} is a wire, and a block (always or initial) sets it.",
               "Declare it as reg, or logic in SystemVerilog, for example output reg {name}.")),
        (rf"^{NAME} is not a valid l-value in ",
         _said("{name} cannot be set here: it is a wire, and a block (always or initial) sets it.",
               "Declare it as reg, or logic in SystemVerilog, for example output reg {name}.")),
        (rf"^Signal is not used: {NAME}", _said(
            "{name} is not used: nothing reads it.",
            "Remove it, or connect it. When it is meant, a name with the word unused in it says "
            "so.")),
        (r"^Bits of signal are not used: '(?P<name>[^']+)'\[(?P<range>[\d:, ]+)\]", _said(
            "The bits {range} of {name} are not used.", "Are the right bits connected? If these "
            "are not needed, this can stay.")),
        (rf"^Signal is not driven, nor used: {NAME}", _said(
            "{name} is declared, and nothing uses it.", "Remove it, or connect it.")),
        (rf"^Signal is (?:not driven|used but never assigned)[^:]*: {NAME}", _said(
            "{name} never gets a value.",
            "Set it with an assign or in an always block, or connect it to an output of another "
            "module.")),
        (rf"^Parameter is not used: {NAME}", _said(
            "The parameter {name} is not used.", "Remove it, or use it.")),
        (r"^Case values incompletely covered(?: \(example pattern (?P<name>[^)]+)\))?", lambda f, _:
         Words("This case leaves out a value" + (f", for example {f['name']}." if f["name"]
                                                 else "."),
               "Add a line default: before endcase, with what counts for all other values.")),
        (r"^Loop unrolling took too long", _said(
            "This loop probably does not end: Verilator stopped after very many rounds.",
            "The last part of the line has to change the number, for example i = i + 1.")),
        (r"^Settle region did not converge", _said(
            "The signals never come to rest, so the time in the simulation stands still.",
            "Does the clock of the test have a delay? Write always #5 clk = ~clk. If it has, a "
            "signal is made from itself, and no register is between.")),
    ))


def plain(item: dict[str, Any]) -> Words | None:
    """What a message means, or None: it stays as it is. ``item`` as failures._reported gives it,
    with the rows that the tool printed below in ``more``."""
    for pattern, words in KNOWN:
        if found := pattern.search(item["message"]):
            return words(found, item)
    return None


def follows(first: str, said: str) -> bool:
    """Whether a tool says this only because of the message ``first`` before it."""
    if first.startswith("syntax error"):
        return bool(FOLLOWS_SYNTAX.match(said))
    double = re.match(rf"{NAME} has already been declared", first)
    return bool(double) and said.startswith(f"Module {double['name']} was already declared here")


def copy_of(item: dict[str, Any]) -> tuple[Hashable, ...]:
    """The same for each copy of a module: only the numbers and the way to the copy differ."""
    said = re.sub(r"'(?:[^'\s.]+\.)+([^'\s.]+)'", r"'\1'", str(item.get("message") or ""))
    return (item.get("code"), item.get("path"), item.get("line"), item.get("column"),
            NUMBERS.sub("#", said))


def once(items: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """These messages without those of further copies of a module."""
    return list({copy_of(item): item for item in reversed(list(items))}.values())[::-1]


# ---- one entry for one cause: the messages of a run in one file


def _cause(about: tuple[Any, ...]) -> tuple[Any, ...]:
    return about[:3] if about[0] == "width" else about   # the other width can differ


def causes(messages: list[tuple[str | None, tuple[Any, ...], frozenset[str]]]
           ) -> list[tuple[Any, ...] | None]:
    """For each message, given with its file and the copies of modules that it was said about, the
    thing that most of the others are about, too. None: it is alone. Both signals of a line can
    have the wrong width; the one that more lines are about counts. Two modules of one file can
    have a signal of the same name: messages about no copy in common are not put together."""
    modules: dict[Any, list[frozenset[str]]] = {}
    for file, about, copies in messages:
        for one in about if copies else ():
            known = modules.setdefault((file, _cause(one)), [])
            same = [other for other in known if other & copies]
            known[:] = [*(other for other in known if other not in same), copies.union(*same)]

    def key(file: str | None, one: tuple[Any, ...], copies: frozenset[str]) -> tuple[Any, ...]:
        module = next((other for other in modules.get((file, _cause(one)), ()) if other & copies),
                      None) if one[0] == "width" else None
        return file, _cause(one), module

    keys = [[key(file, one, copies) for one in about] for file, about, copies in messages]
    known = Counter(one for own in keys for one in set(own))
    chosen = [max(own, key=lambda one: known[one], default=None) for own in keys]
    several = Counter(chosen)
    return [one if several[one] > 1 else None for one in chosen]


def together(cause: tuple[Any, ...], abouts: list[tuple[Any, ...]], messages: list[str],
             lines: list[int], places: int) -> tuple[str, str | None]:
    """The message and the hint for several messages with this cause. None: the first one's."""
    where = list(dict.fromkeys(sorted(lines)))
    at = f"line{'s' * (len(where) > 1)} {_listed(where)}"
    if cause[0] == "width":
        name, own = cause[1], cause[2]
        same = [one for about in abouts for one in about if _cause(one) == cause]
        others = {one[3] for one in same}
        need = max(others) if len(others) == 1 else None
        hint = _widths(name, own, others, {one[4] for one in same}, {
            one[5] for one in same if one[4] in {"compared", "never"}})
        return (f"{name} has {bits(own)}, and {places} places use it with "
                f"{bits(need) if need else 'other widths'}: {at}.", hint)
    if cause[0] in {"yes", "often"}:
        return f"{messages[0].removesuffix('.')} ({places} places: {at}).", None
    pins = [found[1] for one in messages if (found := re.match(r"The pin (\S+)", one))]
    if cause[0] == "open":
        return f"{len(pins)} pins are not connected here: {_listed(pins, 6)}.", (
            "An input without a signal has no known value. For an output that is not needed write "
            f".{pins[0]}() to say so.")
    numbers = [one for one in messages if A_NUMBER in one]
    large = [one for one in numbers if " needs " in one]
    # Icarus says only that 32 are connected, which is a number without a width or a signal.
    fits = len(large) < len(numbers) or any("and 32 are connected" in one for one in messages)
    return (f"The width of {len(pins)} pins in this line does not fit: {_listed(pins, 6)}. "
            f"{messages[0]}", None if len(numbers) == len(messages) else
            IT_FITS * fits + TOO_LARGE * bool(large) + PINS)


# Of a message that stands for several: how many they are, which depends on the run.
COPIES, TIMES = "{} copies of the module", "{} times, for example in a loop"
SEVERAL = re.compile(r" \((?:\d+ copies of the module|\d+ times, for example in a loop"
                     r"|\d+ places: [^()]*)\)(?=\.?$)")
# What ``together`` says about a signal with the wrong width.
WRONG_WIDTH = re.compile(r"^(?P<name>\S+) has (?P<bits>\d+) bits?, and \d+ places use it with ")
DECLARED = re.compile(r"\b(?:input|output|inout|reg|wire|logic|integer|bit|byte|int|tri|parameter|"
                      r"localparam)\b")


def declaration(text: str, name: str, before: int = 0) -> int | None:
    """The line that declares this name: the last one up to the line ``before``, else the first."""
    lines = [line.split("//")[0] for line in text.splitlines()]
    found = [number for number, line in enumerate(lines, 1)
             if (word := re.search(rf"(?<![\w$.]){re.escape(name)}(?![\w$])", line))
             and DECLARED.search(line[:word.start()]) and "=" not in line[:word.start()]]
    return max((one for one in found if one <= before), default=min(found, default=None))
