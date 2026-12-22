"""What a failed proof found: which rule is broken, and the waveform with the names of the design.

Yosys proves all rules together and does not say which one is broken. Its model shows it: a rule is
broken at a step where its enable is 1 and its condition is not.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass

WIRE = re.compile(r"^\$var wire (\d+) (\S+) (.+) \$end$")
CELL = re.compile(r"^  cell \$assert (\S+)$")
SOURCE = re.compile(r'^  attribute \\src "([^"|]+):(\d+)\.')
CONNECTION = re.compile(r"^    connect \\(A|EN) (.+)$")
PORT = re.compile(r"^  wire (?:.* )?(input|output|inout) (\d+) (?:.* )?(\S+)$", re.MULTILINE)
NET = re.compile(r"^(\S+)(?: \[(\d+)\])?$")
INNER_SCOPE = "tool_internal"


@dataclass(frozen=True)
class Rule:
    name: str | None  # None: the rule has no name of its own
    file: str | None
    line: int | None
    condition: str  # as Yosys writes a signal: \led, \led [3], $auto$..., 1'0
    enable: str


def rules(dump: str) -> list[Rule]:
    """The rules in what ``dump t:$assert`` wrote, in the order of the source."""
    found = []
    file, line, name, nets = None, None, None, None
    for row in dump.splitlines():
        if match := SOURCE.match(row):
            file, line = match[1], int(match[2])
        elif match := CELL.match(row):
            name, nets = match[1][1:] if match[1].startswith("\\") else None, {}
        elif nets is not None and (match := CONNECTION.match(row)):
            nets[match[1]] = match[2]
        elif nets is not None and row == "  end":
            found.append(Rule(name, file, line, nets.get("A", ""), nets.get("EN", "")))
            nets = None
        elif not row:
            file = line = None
    return sorted(found, key=lambda rule: (rule.file or "", rule.line or 0))


def _wave_name(name: str) -> str:
    return name.replace("$", "_").replace(":", "_")  # as Yosys writes it into the file


def _bit(net: str, wires: dict[str, str], values: dict[str, str]) -> str | None:
    if net in ("1'0", "1'1", "1'x"):
        return net[-1]
    match = NET.match(net)
    if not match or (name := wires.get(_wave_name(match[1]))) not in values:
        return None
    bits, index = values[name], int(match[2] or 0)
    return bits[-1 - index] if index < len(bits) else None


def broken(found: Iterable[Rule], wave: str) -> list[Rule]:
    """The rules that the counterexample breaks, the first broken one first. Empty when the file
    does not show it."""
    wires: dict[str, str] = {}
    values: dict[str, str] = {}
    left, hits = list(found), []

    def judge() -> None:
        for rule in list(left):
            if (_bit(rule.enable, wires, values) == "1"
                    and _bit(rule.condition, wires, values) in ("0", "x")):
                hits.append(rule)
                left.remove(rule)

    for row in wave.splitlines():
        if match := WIRE.match(row):
            wires[match[3]] = match[2]
        elif row.startswith("#"):  # each step says all values again
            judge()
            values.clear()
        elif row[:1] == "b" and " " in row:
            bits, name = row[1:].split(" ", 1)
            values[name] = bits
        elif row[:1] in ("0", "1", "x", "z"):
            values[row[1:]] = row[0]
    judge()
    return hits


def ports(dump: str) -> list[str]:
    """The inputs, then the outputs of the module, as ``dump x:*`` names them."""
    found = re.findall(PORT, dump)
    return [name for wanted in ("input", "output", "inout")
            for kind, _, name in sorted(found, key=lambda port: int(port[1])) if kind == wanted]


def readable(wave: str, dump: str) -> str:
    """The same waveform with the names of the design first: clock, inputs, outputs, then the
    others by the alphabet. What Yosys made for itself goes into a scope of its own. Values and
    ids stay."""
    order = {name: place for place, name in enumerate(ports(dump))}
    made = {f"\\{rule.name}_EN" for rule in rules(dump) if rule.name}
    head, own, inner, tail = [], [], [], []
    for row in wave.splitlines():
        if match := WIRE.match(row):
            name = match[3]
            if name.startswith("\\") and name not in made:
                clock = name in order and re.search("clk|clock", name, re.IGNORECASE) is not None
                own.append((not clock, order.get(name, len(order)), name.casefold(), name,
                            f"$var wire {match[1]} {match[2]} {name[1:]} $end"))
            else:
                inner.append(f"$var wire {match[1]} {match[2]} {name.removeprefix(chr(92))} $end")
        elif own or inner:
            tail.append(row)
        else:
            head.append(re.sub(r"^(\$scope module )\\", r"\1", row))
    if inner:
        inner = [f"$scope module {INNER_SCOPE} $end", *inner, "$upscope $end"]
    return "\n".join([*head, *(row for *_, row in sorted(own)), *inner, *tail]) + "\n"


def places(found: Iterable[Rule], beside: str | None) -> list[str]:
    """Each place once, because a loop in the source makes several rules of one line. The file is
    named when it is not ``beside``, the one that the sentence names already."""
    lines = {rule: f"line {rule.line}" if rule.file == beside else f"{rule.file}, line {rule.line}"
             for rule in found}
    return list(dict.fromkeys(f"{rule.name} ({line})" if rule.name else line
                              for rule, line in lines.items()))
