"""Whether Netgen's comparison of a drawing with its circuit (LVS) is a match.

A match needs positive evidence from two places: Netgen's JSON report and the last line of its
log. Anything missing, unreadable or different is a problem, never a pass.

The report is a list with one record per compared cell, the top cell last. It was read in three
places: the reports of recorded runs, ``netgen::convert_to_json`` in Netgen's tcltk/netgen.tcl.in,
and LibreLane's own reading of the same file. As there, wires, devices and pins count for the top
cell only: a cell below it that does not match is opened up and compared again as part of the top
cell. Parameters such as the width of a transistor count in every cell.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from typing import Any

# Netgen's final sentences (tcltk/tclnetgen.c, "verify only").
MATCH = re.compile(r"^Circuits match (?:uniquely|with \d+ symmetr(?:y|ies))\.$")
NO_MATCH = re.compile(r"do not match|port errors|property errors|failed (?:pin )?matching", re.I)
SHOWN = 3  # names in one sentence; the report has all of them
WIRES = 6  # names of wires that touch: one more helps to find the place
NO_NET = "(no matching net)"


def problems(report: str, layout_cell: str, reference_cell: str,
             log: Iterable[str]) -> list[str]:
    """What speaks against a match, in sentences. An empty list is a match.

    Raises ValueError when the report is not one of Netgen's.
    """
    top, records = _records(report)
    found = [
        *_cells(top, layout_cell, reference_cell),
        *_devices(top),
        *_wires(top),
        *_pins(top),
        *(_property(entry) for record in records for entry in record.get("properties") or []),
    ]
    verdict = _final_line(log)
    if verdict is None:
        found.append("Netgen did not say at its end that the circuits match")
    elif not found and not MATCH.match(verdict):
        found.append(f"Netgen ends with: {verdict}")
    return found


def summary(report: str) -> str:
    """What was compared: "2 devices, 6 nets and 6 pins"."""
    top, _ = _records(report)
    devices = sum(count for _, count in top["devices"][0])
    return f"{devices} devices, {top['nets'][0]} nets and {len(top['pins'][0])} pins"


def _records(report: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    try:
        records = json.loads(report)
        top = records[-1]
        if not all(isinstance(record, dict) for record in records):
            raise TypeError
        for key in ("name", "devices", "nets", "badnets", "badelements", "pins"):
            if not isinstance(top[key], list):
                raise TypeError
            if not key.startswith("bad"):
                _layout, _reference = top[key]
        for side in top["devices"]:
            for _name, count in side:
                int(count)
        [int(count) for count in top["nets"]]
        [str(pin).lower() for side in top["pins"] for pin in side]
    except (ValueError, TypeError, KeyError, IndexError) as error:
        raise ValueError("Netgen's report lvs.json is unreadable or incomplete") from error
    return top, records


def _cells(top: dict[str, Any], layout: str, reference: str) -> list[str]:
    names = [str(name).lower() for name in top["name"]]
    if names == [layout.lower(), reference.lower()]:
        return []
    return [f"Netgen compared {top['name'][0]} with {top['name'][1]}, "
            f"not {layout} with {reference}"]


def _devices(top: dict[str, Any]) -> list[str]:
    drawn, wanted = top["devices"]
    if not any(count for _, count in drawn) or not any(count for _, count in wanted):
        return ["a circuit without any device was compared, which proves nothing"]
    found = []
    for index in range(max(len(drawn), len(wanted))):
        one = drawn[index] if index < len(drawn) else ("(none)", 0)
        other = wanted[index] if index < len(wanted) else ("(none)", 0)
        if one[1] != other[1]:
            found.append(f"the layout has {one[1]} x {one[0]}, "
                         f"the reference has {other[1]} x {other[0]}")
    if top["badelements"]:
        found.append(f"{len(top['badelements'])} group(s) of devices do not match"
                     + _names(top["badelements"]))
    return found


def _wires(top: dict[str, Any]) -> list[str]:
    found = _touching_or_broken(top)
    drawn, wanted = top["nets"]
    if drawn != wanted:
        found.append(f"the layout has {drawn} nets, the reference has {wanted}")
    if top["badnets"]:
        found.append(f"{len(top['badnets'])} group(s) of nets do not match"
                     + _names(top["badnets"]))
    return found


def _touching_or_broken(top: dict[str, Any]) -> list[str]:
    """Wires that touch, or a wire in pieces, in the words of the drawing.

    Netgen sets the nets of a group side by side and fills the shorter side with NO_NET. Wires
    that touch are one net with the connections of all of them, so both sides have the same number
    of connections. Where they do not, something else is wrong and nothing is said here.
    """
    other_fault = bool(_devices(top))
    found = []
    for group in top["badnets"]:
        try:
            drawn, wanted = ({str(name): sorted(ends) for name, ends in side if name != NO_NET}
                             for side in group)
            for name in [name for name, ends in drawn.items() if wanted.get(name) == ends]:
                del drawn[name], wanted[name]  # this wire is the same in both
            ends_drawn, ends_wanted = (sum(count for ends in side.values() for *_, count in ends)
                                       for side in (drawn, wanted))
        except (TypeError, ValueError):
            continue
        if not drawn or not wanted or not 0 < ends_drawn == ends_wanted:
            continue
        few = min(len(drawn), len(wanted))
        unsure = "probably " if other_fault or few > 1 else ""
        names = ", ".join(list(wanted)[:WIRES]) + (" ..." if len(wanted) > WIRES else "")
        if len(drawn) < len(wanted):
            found.append(f"{unsure}{'some of ' if few > 1 else ''}these wires touch in the drawing "
                         f"but are separate in the circuit: {names}")
        elif len(drawn) > len(wanted):
            found.append(f"{unsure}some of these wires are broken in the drawing: {names}"
                         if few > 1 else
                         f"{unsure}this wire is broken in the drawing: {names} "
                         f"({len(drawn)} pieces)")
    return found[:SHOWN]


def _pins(top: dict[str, Any]) -> list[str]:
    def plain(name: Any) -> str:  # "gnd!" is the global net gnd
        return str(name).lower().removesuffix("!")

    drawn, wanted = top["pins"]
    wrong = [f"{one} / {other}" for one, other in zip(drawn, wanted, strict=False)
             if plain(one) != plain(other)]
    if len(drawn) != len(wanted):
        wrong.append(f"{len(drawn)} pins / {len(wanted)} pins")
    if not wrong:
        return []
    more = " ..." if len(wrong) > SHOWN else ""
    return [f"pins do not match (layout / reference): {', '.join(wrong[:SHOWN])}{more}"]


def _names(groups: list[Any]) -> str:
    """The first names of a list of groups; each group holds one list per circuit."""
    names: list[str] = []
    for group in groups:
        for side in group if isinstance(group, list) else []:
            for item in side if isinstance(side, list) else []:
                if isinstance(item, list) and item and isinstance(item[0], str):
                    names.append(item[0])
    names = list(dict.fromkeys(names))
    if not names:
        return ""
    return f" ({', '.join(names[:SHOWN])}{' ...' if len(names) > SHOWN else ''})"


def _property(entry: Any) -> str:
    """One device with its differing parameters. Netgen writes [[device, [[name, value], ...]], the
    same for the reference]. Anything else is shown as it stands in the report."""
    said = "a device has other parameters than in the reference"
    try:
        (one, drawn), (other, wanted) = entry
        drawn, wanted = ({str(name).lower(): str(value) for name, value in side}
                         for side in (drawn, wanted))
        differ = [f"{name} is {drawn.get(name, 'not there')} in the layout and "
                  f"{wanted.get(name, 'not there')} in the reference"
                  for name in {**drawn, **wanted} if drawn.get(name) != wanted.get(name)]
    except (TypeError, ValueError):
        differ = []
    if not differ or not (isinstance(one, str) and isinstance(other, str)):
        return f"{said}: {json.dumps(entry)[:200]}"
    more = " ..." if len(differ) > SHOWN else ""
    return f"{said}: {', '.join(differ[:SHOWN])}{more} ({one} / {other})"


def _final_line(log: Iterable[str]) -> str | None:
    """Netgen's verdict: what stands behind the last "Final result:"."""
    lines = [line.strip() for line in log]
    starts = [index for index, line in enumerate(lines) if line.startswith("Final result:")]
    if not starts:
        return None
    said = [line for line in (lines[starts[-1]].removeprefix("Final result:").strip(),
                              *lines[starts[-1] + 1:]) if line]
    against = next((line for line in said if NO_MATCH.search(line)), None)
    return against or next((line for line in said if MATCH.match(line)), None)
