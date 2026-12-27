"""The capacitance of the wires in a netlist with their resistance, set to the right sums.

Magic cuts a wire into pieces to give it a resistance, and gives each piece the capacitance to the
silicon of its full area, also where another layer lies between them. The capacitance of the whole
wire stays in the netlist, too, when the wire has a name: that is most of what is too much. On a
comparator in SKY130 an output came out with 5.3 fF; without
the resistance the same Magic says 0.9 fF. That one looks at what lies between, so each wire gets
its sum from there, shared among the pieces as Magic did it.

A wire without a label that was cut loses its name on the way (``a_12_34#`` becomes ``a_12_34.n0``,
``a_12_34.t0`` and so on), and Magic then writes none of the capacitance between it and the other
wires. That is put back from the netlist without the resistance."""
from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field

UNITS = {"": 1e15, "m": 1e12, "u": 1e9, "n": 1e6, "p": 1e3, "f": 1.0, "a": 1e-3}  # to fF
CAPACITOR = re.compile(r"(?mi)^(C\S+[ \t]+(\S+)[ \t]+(\S+)[ \t]+)([-+.\de]+)([munpfa]?)(?=\s|$)")
# Only a wire: a resistor that is drawn as a part has the name of its model where this has a number.
RESISTOR = re.compile(r"(?mi)^R\S+[ \t]+(\S+)[ \t]+(\S+)[ \t]+[-+.\de]+[a-z]*[ \t]*$")
PIECE = re.compile(r"\.[nt]\d+$")
MADE_UP = re.compile(r"(?:.*/)?[a-z]+_n?\d+_n?\d+(?:#|\.[nt]\d+)?$")  # a name of Magic: a_12_n34#
UNKNOWN = ("The capacitance of the wires could not be compared with the netlist without the "
           "resistance. It is as Magic wrote it and may be wrong.")
SMALLEST = 0.01  # fF, of a capacitance that is put back: the limit of the netlist itself


@dataclass
class Totals:
    netlist: str
    magic: float = 0.0  # fF to the silicon as Magic wrote it
    used: float = 0.0  # and as it is now
    changed: float = 0.0  # of all wires, up and down
    put_back: float = 0.0  # fF between wires that Magic had left out
    kept: list[str] = field(default_factory=list)  # wires that have Magic's value still


def ground_of(extracted: str) -> str | None:
    """The name of the silicon in Magic's .ext file."""
    found = re.search(r'(?m)^substrate "([^"]+)"', extracted)
    return found[1].rstrip("!") if found else None


def _capacitors(netlist: str) -> list[tuple[str, str, float]]:
    return [(a, b, float(value) * UNITS[unit.lower()])
            for _, a, b, value, unit in CAPACITOR.findall(netlist)]


def with_right_sums(netlist: str, plain: str, ground: str) -> Totals:
    """``netlist`` with the capacitance that ``plain``, the one without resistance, has for each
    wire. A wire that cannot be found there keeps Magic's values and is named."""
    parent: dict[str, str] = {}

    def wire(node: str) -> str:
        while parent.setdefault(node, node) != node:
            parent[node] = node = parent[parent[node]]
        return node

    for a, b in RESISTOR.findall(netlist):
        parent[wire(a)] = wire(b)
    here, there = set(netlist.split()), set(plain.split())
    pieces: dict[str, list[str]] = defaultdict(list)
    for node in sorted(here):
        if PIECE.search(node):
            pieces[PIECE.sub("", node)].append(node)
    for name in there - here:
        for piece in pieces.get(name[:-1], ()) if name.endswith("#") else ():
            parent[wire(piece)] = wire(name)
    if ground not in there:
        ground = ground.removesuffix("#")
    silicon = wire(ground)
    names: dict[str, set[str]] = defaultdict(set)  # of each wire, in the netlist without resistance
    for name in there:
        if name in here or name in parent:
            names[wire(name)].add(name)

    drawn: dict[frozenset[str], float] = defaultdict(float)
    share: dict[str, float] = defaultdict(float)  # what each piece has to the silicon
    for a, b, value in _capacitors(netlist):
        drawn[frozenset((wire(a), wire(b)))] += value
        if silicon in (wire(a), wire(b)):
            share[b if wire(a) == silicon else a] += value
    right: dict[frozenset[str], float] = defaultdict(float)
    ends: dict[frozenset[str], tuple[str, str]] = {}
    for a, b, value in _capacitors(plain):
        pair = frozenset((wire(a), wire(b)))
        right[pair] += value
        ends.setdefault(pair, (a, b))

    # Two wires of the plain netlist that are one here cannot be told apart, and one that is not in
    # it has no better value.
    factor = {pair: right.get(pair, 0.0) / total for pair, total in drawn.items()
              if silicon in pair and len(pair) == 2 and total > 0
              and len(names[next(iter(pair - {silicon}))]) == 1}
    kept = sorted(min(node for node in share if wire(node) == one)
                  for pair, total in drawn.items()
                  if silicon in pair and len(pair) == 2 and total > 0 and pair not in factor
                  for one in pair - {silicon})

    def corrected(match: re.Match[str]) -> str:
        head, a, b, value, unit = match.groups()
        times = factor.get(frozenset((wire(a), wire(b))))
        return match[0] if times is None else (
            f"{head}{float(value) * UNITS[unit.lower()] * times:.5g}f")

    def places(name: str) -> list[tuple[str, float]]:
        """Where a capacitance of this wire goes, and which part of it to each place."""
        if name in here:
            return [(name, 1.0)]
        of_it = pieces.get(name[:-1], []) if name.endswith("#") else []
        total = sum(share[node] for node in of_it)
        return ([(node, share[node] / total) for node in of_it if share[node] > 0] if total > 0
                else [(node, 1.0) for node in of_it[:1]])

    added, put_back = [], 0.0
    for pair, value in right.items():
        if pair in drawn or len(pair) != 2 or value < SMALLEST:
            continue
        (one, other) = (places(name) for name in ends[pair])
        if not one or not other:  # Magic has no such wire here: a capacitor would hang in the air
            continue
        if len(other) > len(one):
            one, other = other, one
        at = max(other, key=lambda place: place[1])[0]
        added += [f"CNM{len(added) + number} {node} {at} {value * part:.5g}f"
                  for number, (node, part) in enumerate(one)]
        put_back += value
    text = CAPACITOR.sub(corrected, netlist)
    if added:
        lines = "\n".join(added) + "\n"
        end = text.lower().rfind("\n.ends")
        text = text + lines if end < 0 else text[:end + 1] + lines + text[end + 1:]
    changed = sum(abs(1 - times) * drawn[pair] for pair, times in factor.items())
    return Totals(text, changed=changed, magic=sum(share.values()), used=sum(
        value for a, b, value in _capacitors(text) if (wire(a) == silicon) != (wire(b) == silicon)),
        put_back=put_back, kept=kept)


def _size(femtofarad: float) -> str:
    return f"{femtofarad:.4g} fF" if femtofarad < 1000 else f"{femtofarad / 1000:.4g} pF"


def said(sums: Totals) -> list[str]:
    """What the log says about it; nothing when Magic's netlist was right."""
    lines = []
    if sums.changed > 0.01 * sums.magic:
        which = "each wire that it could check" if sums.kept else "each wire"
        lines.append(
            f"With the resistance Magic counts {_size(sums.magic)} from the wires to the silicon. "
            "That is not right: it counts a wire with a name twice, as a whole and in pieces. "
            f"NanoMuck gives {which} the value that Magic has without the resistance: "
            f"{_size(sums.used)} for all.")
    if sums.put_back >= SMALLEST:
        lines.append(
            f"Magic had left out {_size(sums.put_back)} between two wires when one of them has no "
            "name in the layout. NanoMuck has put it back.")
    if lines:
        lines.append("Magic's own netlist is rc-magic.spice, in the outputs of this run.")
    if sums.kept:
        names = ", ".join(sums.kept[:3]) + (" and others" if len(sums.kept) > 3 else "")
        lines.append(
            f"The capacitance of {len(sums.kept)} wire(s) could not be checked. It is as Magic "
            f"wrote it and may be wrong: {names}."
            + (" A label on such a wire in the layout helps." if any(
                MADE_UP.match(name) for name in sums.kept) else ""))
    return lines
