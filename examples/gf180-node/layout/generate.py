"""Writes inverter.mag: an n transistor below, a p transistor above, one gate for both.

Run it with Python 3, no other package is needed:  python layout/generate.py

All lengths are in micrometres. The rule behind a distance stands next to it, with its name in the
foundry's rule files (the KLayout deck that NanoMuck brings, wafer-space/gf180mcu, commit
ac7d869). Distances are larger than the rule wherever there is room: this layout teaches order, not
density.
"""

from pathlib import Path

TECHNOLOGY = "gf180mcuD"
MAGSCALE = "1 10"  # Magic's unit is 0.05 um here, so a tenth of it is 0.005 um
UNITS_PER_UM = 200

GATE = 0.28  # length of both gates (PL.2: at least 0.28 for 3.3 V transistors)
N_WIDTH, P_WIDTH = 0.5, 1.0  # the same sizes as in analog/inverter.cir
CONTACT = 0.23  # Magic draws a contact 0.23 um wide; the hole in the mask is 0.22 (CO.1)

# Heights, from bottom to top.
P_TAP = (-0.95, -0.50)  # contact to the substrate, 0.50 below the n transistor (DF.3a: 0.28)
N = (0.0, N_WIDTH)
WELL = 1.0  # lower edge of the n-well: 0.50 from each transistor (DF.4c and DF.8: 0.43)
P = (1.5, 1.5 + P_WIDTH)
N_TAP = (3.0, 3.45)  # contact to the n-well, 0.50 above the p transistor
WELL_TOP = 3.75  # 0.30 around the contact (DF.4d: 0.12)

SIDE = GATE / 2 + 0.50  # the silicon ends 0.50 beside the gate (DF.6: 0.24)
NEAR = GATE / 2 + 0.17  # a contact starts 0.17 beside the gate (CO.7: 0.15)
POLY_END = 0.25  # the gate ends 0.25 beyond the transistor (PL.4: 0.22)

shapes: dict[str, list[tuple[int, int, int, int]]] = {}
labels: list[tuple[int, int, str]] = []


def rect(layer: str, left: float, bottom: float, right: float, top: float) -> None:
    corners = [round(value * UNITS_PER_UM) for value in (left, bottom, right, top)]
    shapes.setdefault(layer, []).append((corners[0], corners[1], corners[2], corners[3]))


def label(x: float, y: float, name: str) -> None:
    labels.append((round(x * UNITS_PER_UM), round(y * UNITS_PER_UM), name))


def transistor(kind: str, bottom: float, top: float) -> None:
    """Source on the left, drain on the right."""
    rect(f"{kind}mos", -GATE / 2, bottom, GATE / 2, top)
    for side in (-1, 1):
        left, right = sorted((side * GATE / 2, side * SIDE))
        rect(f"{kind}diff", left, bottom, right, top)
        # The contact ends 0.10 before the silicon does (CO.4: 0.07).
        left, right = sorted((side * NEAR, side * (NEAR + CONTACT)))
        rect(f"{kind}diffc", left, bottom + 0.10, right, top - 0.10)


def rail(tap: str, bottom: float, top: float, name: str) -> None:
    """A supply wire with a contact to the silicon below it."""
    rect(tap, -SIDE, bottom, SIDE, top)
    rect(f"{tap}cont", -SIDE + 0.11, bottom + 0.11, SIDE - 0.11, top - 0.11)  # CO.4: 0.07
    rect("metal1", -SIDE - 0.15, bottom - 0.05, SIDE + 0.15, top + 0.05)
    label(0, (bottom + top) / 2, name)


transistor("n", *N)
transistor("p", *P)
rail("psubdiff", *P_TAP, "VSS")
rail("nsubdiff", *N_TAP, "VDD")
rect("nwell", -SIDE - 0.50, WELL, SIDE + 0.50, WELL_TOP)

# The gate: one strip through both transistors, with a contact for the input on its left.
rect("polysilicon", -GATE / 2, N[0] - POLY_END, GATE / 2, N[0])
rect("polysilicon", -GATE / 2, N[1], GATE / 2, P[0])
rect("polysilicon", -GATE / 2, P[1], GATE / 2, P[1] + POLY_END)
rect("polysilicon", -0.48, WELL - 0.18, -GATE / 2, WELL + 0.18)
rect("polycontact", -0.41, WELL - CONTACT / 2, -0.18, WELL + CONTACT / 2)  # CO.3: 0.07 around it
rect("metal1", -0.64, WELL - 0.20, -0.10, WELL + 0.20)  # 0.22 square um (M1.3: 0.1444)
label(-0.50, WELL, "A")

# Metal 1: the sources go to the supplies, one wire joins the drains. Every wire is 0.35 um wide
# (M1.1: 0.23) and 0.30 um or more away from the next one (M1.2a: 0.23).
rect("metal1", -NEAR - 0.29, P_TAP[1], -NEAR + 0.06, N[1])
rect("metal1", -NEAR - 0.29, P[0], -NEAR + 0.06, N_TAP[0])
rect("metal1", NEAR - 0.06, N[0], NEAR + 0.29, P[1])
label(NEAR + 0.10, WELL, "Y")

LAYERS = ("nwell nmos pmos ndiff pdiff ndiffc pdiffc psubdiff nsubdiff psubdiffcont nsubdiffcont "
          "polysilicon polycontact metal1").split()
PORTS = "A Y VDD VSS".split()


def text() -> str:
    lines = ["magic", f"tech {TECHNOLOGY}", f"magscale {MAGSCALE}", "timestamp 1766102400"]
    for layer in LAYERS:
        lines.append(f"<< {layer} >>")
        lines += [f"rect {x1} {y1} {x2} {y2}" for x1, y1, x2, y2 in sorted(shapes[layer])]
    lines.append("<< labels >>")
    for x, y, name in sorted(labels, key=lambda item: PORTS.index(item[2])):
        lines.append(f"rlabel metal1 {x - 10} {y - 10} {x + 10} {y + 10} 0 {name}")
        lines.append(f"port {PORTS.index(name) + 1} nsew")
    return "\n".join([*lines, "<< end >>"]) + "\n"


if __name__ == "__main__":
    target = Path(__file__).with_name("inverter.mag")
    target.write_text(text(), encoding="utf-8", newline="\n")
    print(f"{target.name}: {sum(map(len, shapes.values()))} rectangles")
