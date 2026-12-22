"""Which PNP transistor of GF180MCU is drawn? Magic does not know, so the emitter is measured.

The kit has four sizes, each with a model of its own. Magic's rule file finds none of them ("Device
parameters do not match any extraction model") and writes the first name of its list for all. In
the .ext file of the cell it does write how large the emitter is: area and edge of the P-diffusion
at the emitter's node. Only a size that the kit has gives a name; any other ends the run.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

from nanomuckd.adapters.verilator import SimulationFailed

SIZES = {  # emitter in um, as the names of the kit say
    "pnp_10p00x10p00": (10.0, 10.0),
    "pnp_05p00x05p00": (5.0, 5.0),
    "pnp_10p00x00p42": (10.0, 0.42),
    "pnp_05p00x00p42": (5.0, 0.42),
}
MAGIC_WRITES = "pnp_10p00x00p42"  # for every size
NODE = re.compile(r'^(?:node|substrate) "([^"]*)" \S+ \S+ \S+ \S+ \S+ (.*)$', re.M)
# The first node of the device is the emitter.
DEVICE = re.compile(r'^device \S+ pnp_\S+ [^"\n]*"([^"]*)"', re.M)
MODEL = re.compile(rf"(?<=\s)(?:{'|'.join(SIZES)})(?=\s|$)")


def _um(value: float) -> str:
    return f"{value:.3g}"


def size_text(name: str) -> str:
    return " x ".join(map(_um, SIZES[name]))


def _emitters(text: str) -> Iterator[tuple[float, float] | None]:
    """Area and edge (um2, um) for each wire with PNP emitters, for one transistor of it."""
    scale = re.search(r"(?m)^scale \S+ \S+ (\S+)", text)
    unit = float(scale[1]) / 100 if scale else 0.0  # the file counts in 1/100 um
    nodes = dict(NODE.findall(text))
    for node, devices in Counter(DEVICE.findall(text)).items():
        numbers = [float(word) for word in nodes.get(node, "").split()]
        # Pairs of area and edge, one for each kind of layer; the diffusions stand before the wires.
        pair = next(((area, edge) for area, edge in zip(numbers[::2], numbers[1::2], strict=False)
                     if area), None)
        yield (pair[0] * unit**2 / devices, pair[1] * unit / devices) if pair and unit else None


def _name(cell: str, area: float, edge: float) -> str:
    for name, (width, length) in SIZES.items():
        if (math.isclose(area, width * length, rel_tol=0.01)
                and math.isclose(edge, 2 * (width + length), rel_tol=0.01)):
            return name
    root = (edge / 2)**2 - 4 * area
    if root >= -1e-6 * area:  # one rectangle has this area and this edge
        half = math.sqrt(max(root, 0.0))
        seen = f"{_um((edge / 2 + half) / 2)} x {_um((edge / 2 - half) / 2)} um"
    else:
        seen = f"{_um(area)} um2 with an edge of {_um(edge)} um"
    *most, last = map(size_text, SIZES)
    raise SimulationFailed(f"The PNP in the cell {cell} has an emitter of {seen}. The kit has "
                           f"{', '.join(most)} and {last} um. Place one of these from the kit.")


def names(folder: Path) -> dict[str, str]:
    """The model of the kit for each cell with a PNP, from Magic's .ext files in ``folder``."""
    result: dict[str, str] = {}
    for path in sorted(folder.glob("*.ext")):
        found = set()
        for emitter in _emitters(path.read_text(encoding="utf-8", errors="replace")):
            if emitter is None:
                raise SimulationFailed(f"NanoMuck could not measure the PNP in the cell {path.stem}"
                                       ", so it does not know which model it has.")
            found.add(_name(path.stem, *emitter))
        if len(found) > 1:
            raise SimulationFailed(f"The cell {path.stem} has PNP transistors of two sizes. Put "
                                   "each size into a cell of its own.")
        if found:
            result[path.stem] = found.pop()
    return result


def renamed(netlist: str, named: dict[str, str]) -> str:
    """The netlist with these models in the cells of ``names``; nothing else changes."""
    cell = ""
    corrected = set()
    lines = netlist.splitlines(keepends=True)
    for number, line in enumerate(lines):
        if match := re.match(r"\.subckt\s+(\S+)", line, re.I):
            cell = match[1]
        elif re.match(r"\.ends\b", line, re.I):
            cell = ""
        elif cell in named and line[:1] in "Xx+":
            lines[number], count = MODEL.subn(named[cell], line)
            if count:
                corrected.add(cell)
    if missing := sorted(named.keys() - corrected):
        raise SimulationFailed(f"The PNP in the cell {', '.join(missing)} is not in the netlist "
                               "that Magic wrote, so its model could not be set.")
    return "".join(lines)


def flat(netlist: str, checked: Path, cell: str) -> str:
    """``renamed`` for a flattened drawing. It has no cells to measure, so the model is the one
    that the layout check ``checked`` measured."""
    if not MODEL.search(netlist):
        return netlist
    kinds = set(names(checked / "extfiles").values())
    if not kinds:
        raise SimulationFailed("The layout check has no measured PNP. Run DRC + LVS again.")
    if len(kinds) > 1:
        raise SimulationFailed("This drawing has PNP transistors of two sizes, and RC transient "
                               "cannot tell them apart. Use C transient for it.")
    return renamed(netlist, {cell: kinds.pop()})
