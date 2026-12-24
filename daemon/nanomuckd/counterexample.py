"""What a failed proof found: which rule is broken, and the waveform with the names of the design.

Yosys proves all rules together and does not say which one is broken. Its model shows it: a rule is
broken at a step where its enable is 1 and its condition is not.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass

WIRE = re.compile(r"^\$var wire (\d+) (\S+) (.+) \$end$")
CELL = re.compile(r"^  cell \$(assert|assume|cover) (\S+)$")
SOURCE = re.compile(r'^  attribute \\src "([^"|]+):(\d+)\.(?:(\d+)-(\d+)\.(\d+))?')
CONNECTION = re.compile(r"^    connect \\(A|EN) (.+)$")
PORT = re.compile(r"^  wire (?:.* )?(input|output|inout) (\d+) (?:.* )?(\S+)$", re.MULTILINE)
MEMORY = re.compile(r"^  cell \$mem\S* (\S+)$")
SIZE = re.compile(r"^    parameter (?:signed )?\\(SIZE|WIDTH|WR_PORTS) (\d+)$")
# A value of 32 known bits stands there as a plain number.
START = re.compile(r"^  (?:  parameter \\INIT|attribute \\init) (?:\d+'[xz-]*[01]|-?\d+$)")
OWN_WIRE = re.compile(r"^  wire (?:.* )?\\(\S+)$")
BYTES = re.compile(r"(?:\\[0-3][0-7]{2})+")
FLOATING = re.compile(r"(?<= )\d+'[01xz-]*z[01xz-]*(?= |$)")
NET = re.compile(r"^(\S+)(?: \[(\d+)\])?$")
INNER_SCOPE = "tool_internal"


@dataclass(frozen=True)
class Rule:
    name: str | None  # None: the rule has no name of its own
    file: str | None
    line: int | None
    condition: str  # as Yosys writes a signal: \led, \led [3], $auto$..., 1'0
    enable: str
    # From this column to this line and column, for the text of the rule.
    span: tuple[int, int, int] | None = None
    kind: str = "assert"  # or "assume", "cover"
    cell: str = ""  # what Yosys calls it


def _file(written: str) -> str:
    """Yosys writes each byte of an umlaut as an octal number."""
    return BYTES.sub(lambda found: bytes(
        int(number, 8) for number in found[0].split("\\")[1:]).decode("utf-8", "replace"), written)


def rules(dump: str, kind: str = "assert") -> list[Rule]:
    """The rules in what ``dump t:$assert`` wrote, in the order of the source; with another
    ``kind`` the lines of ``assume`` or ``cover``."""
    found = []
    file, line, span, cell, nets = None, None, None, None, None
    for row in dump.splitlines():
        if match := SOURCE.match(row):
            file, line = _file(match[1]), int(match[2])
            span = (int(match[3]), int(match[4]), int(match[5])) if match[3] else None
        elif match := CELL.match(row):
            cell, nets = match, {}
        elif nets is not None and (match := CONNECTION.match(row)):
            nets[match[1]] = match[2]
        elif nets is not None and row == "  end":
            if cell[1] == kind:
                name = cell[2][1:] if cell[2].startswith("\\") else None
                found.append(Rule(name, file, line, nets.get("A", ""), nets.get("EN", ""), span,
                                  kind, cell[2]))
            nets = None
        elif not row:
            file = line = span = None
    return sorted(found, key=lambda rule: (rule.file or "", rule.line or 0))


@dataclass(frozen=True)
class Memory:
    name: str
    file: str | None
    line: int | None
    words: int
    width: int
    starts: bool = False  # it is written, and its contents at the start stand in the source

    @property
    def bits(self) -> int:
        return self.words * self.width

    @property
    def is_table(self) -> bool:
        """A case with many entries, for example the segments of a digit: Yosys makes a memory of
        it and gives it a name that stands in no file."""
        return self.name.startswith("$")

    @property
    def title(self) -> str:
        if not self.is_table:
            return self.name
        return f"the table in {self.file}, line {self.line}" if self.file else "a table"


def memories(dump: Iterable[str]) -> list[Memory]:
    """The memories in the lines that ``dump t:$mem_v2`` wrote."""
    found = []
    file, line, name, size = None, None, None, {}
    for row in (text.rstrip("\n") for text in dump):
        if match := SOURCE.match(row):
            file, line = _file(match[1]), int(match[2])
        elif match := MEMORY.match(row):
            name, size = match[1].removeprefix("\\"), {}
        elif name and (match := SIZE.match(row)):
            size[match[1]] = int(match[2])
        elif name and START.match(row):
            size["INIT"] = 1
        elif name and row == "  end":
            found.append(Memory(name, file, line, size.get("SIZE", 0), size.get("WIDTH", 0),
                                bool(size.get("INIT") and size.get("WR_PORTS"))))
            name = None
        elif not row:
            file = line = None
    return found


def starts(dump: str) -> list[dict[str, str | int | None]]:
    """The registers of the design with a start value, in what ``dump a:init`` wrote."""
    found: list[dict[str, str | int | None]] = []
    file, line, known = None, None, False
    for row in dump.splitlines():
        if match := SOURCE.match(row):
            file, line = _file(match[1]), int(match[2])
        elif START.match(row):
            known = True
        elif not row.startswith("  attribute "):
            if known and (match := OWN_WIRE.match(row)):
                found.append({"name": match[1], "file": file, "line": line})
            file, line, known = None, None, False
    return found


def place(design: str, name: str) -> tuple[str | None, int | None]:
    """Where this signal stands in the source; ``design``: as ``write_rtlil`` wrote it."""
    file, line = None, None
    for row in design.splitlines():
        if match := SOURCE.match(row):
            file, line = _file(match[1]), int(match[2])
        elif (match := OWN_WIRE.match(row)) and match[1] == name:
            return file, line
        elif not row.startswith("  attribute "):
            file = line = None
    return None, None


def in_one_piece(name: str) -> str:
    """A name that Yosys has made from the name of a file, without a comma: a command of Yosys would
    read it as two names."""
    return name.replace(",", "_") if name.startswith("$") else name


def for_the_next_script(design: str) -> str:
    """What ``write_rtlil`` wrote, for ``read_rtlil``. That one gets an umlaut in the name of a file
    wrong, and a wire that nobody drives (z) would be a 0 for the solver: it is unknown."""
    rows = design.split("\n")
    for at, row in enumerate(rows):
        if row.lstrip().startswith("attribute \\src "):
            rows[at] = _file(row)
            continue
        if "," in row and '"' not in row:
            rows[at] = row = " ".join(map(in_one_piece, row.split(" ")))
        if "z" in row and row.lstrip().startswith(
                ("connect ", "attribute \\init ", "parameter \\INIT ")):
            rows[at] = FLOATING.sub(lambda found: found[0].replace("z", "x"), row)
    return "\n".join(rows)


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


def _steps(wave: str) -> Iterator[Callable[[str], str | None]]:
    """For each step of the model a function that says the value of one bit in it."""
    wires: dict[str, str] = {}
    values: dict[str, str] = {}

    def value(net: str) -> str | None:
        return _bit(net, wires, values)

    for row in wave.splitlines():
        if match := WIRE.match(row):
            wires[match[3]] = match[2]
        elif row.startswith("#"):  # each step says all values again
            yield value
            values.clear()
        elif row[:1] == "b" and " " in row:
            bits, name = row[1:].split(" ", 1)
            values[name] = bits
        elif row[:1] in ("0", "1", "x", "z"):
            values[row[1:]] = row[0]
    yield value


def broken(found: Iterable[Rule], wave: str) -> list[Rule]:
    """The rules that the counterexample breaks at its first step with a broken rule: what comes
    behind this step was not asked for, and there an assumption can be broken too. Empty when the
    file does not show it."""
    found = list(found)
    for value in _steps(wave):
        if hits := [rule for rule in found if value(rule.enable) == "1"
                    and value(rule.condition) in ("0", "x")]:
            return hits
    return []


def shown(nets: Iterable[str], wave: str) -> set[str]:
    """The signals of one bit that are 1 at a step of this model."""
    nets, found = set(nets), set()
    for value in _steps(wave):
        found |= {net for net in nets - found if value(net) == "1"}
    return found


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
