"""Writes inverter.mag: an n transistor below, a p transistor above, one gate for both.

Run it with Python 3, no other package is needed:  python layout/generate.py

All lengths are in micrometres. The rule behind a distance stands next to it, with its name in
IHP's public layout rules. Names and values: IHP-GmbH/IHP-Open-PDK, commit c4b8b4e, folder
ihp-sg13g2/libs.tech, files magic/ihp-sg13g2-drc.tech and
klayout/python/sg13g2_pycell_lib/sg13g2_tech_mod.json. Distances are larger than the rule wherever
there is room: this layout teaches order, not density.
"""

from pathlib import Path

TECHNOLOGY = "ihp-sg13g2"  # for SG13CMOS5L: "ihp-sg13cmos5l"
MAGSCALE = "1 2"  # Magic's unit is 0.01 um here, so half of it is 0.005 um
UNITS_PER_UM = 200

GATE = 0.13  # length of both gates (Gat.a: at least 0.13)
N_WIDTH, P_WIDTH = 0.5, 1.0  # the same sizes as in analog/inverter.cir
CONTACT = 0.16  # every contact is a square of this size (Cnt.a)

# Heights, from bottom to top.
P_TAP = (-0.90, -0.50)  # contact to the substrate, 0.50 below the n transistor (pSD.j: 0.30)
N = (0.0, N_WIDTH)
WELL = 0.9  # lower edge of the n-well: 0.40 from each transistor (NW.c and NW.d: 0.31)
P = (1.3, 1.3 + P_WIDTH)
N_TAP = (2.8, 3.2)  # contact to the n-well, 0.50 above the p transistor (pSD.i: 0.30)
WELL_TOP = 3.5  # 0.30 around the contact (NW.e: 0.24)

SIDE = GATE / 2 + 0.43  # the silicon ends 0.43 beside the gate (Act.c: 0.23)
NEAR = GATE / 2 + 0.15  # a contact starts 0.15 beside the gate (Cnt.f: 0.11)
POLY_END = 0.22  # the gate ends 0.22 beyond the transistor (Gat.c: 0.18)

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
        # The contact ends 0.12 before the silicon does (Cnt.c: 0.07).
        left, right = sorted((side * NEAR, side * (NEAR + CONTACT)))
        rect(f"{kind}diffc", left, bottom + 0.15, right, top - 0.15)


def rail(tap: str, bottom: float, top: float, name: str) -> None:
    """A supply wire with a contact to the silicon below it."""
    rect(tap, -SIDE, bottom, SIDE, top)
    rect(f"{tap}cont", -SIDE + 0.12, bottom + 0.12, SIDE - 0.12, top - 0.12)  # Cnt.c: 0.07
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
rect("polysilicon", -0.44, WELL - 0.17, -GATE / 2, WELL + 0.17)
rect("polycont", -0.36, WELL - CONTACT / 2, -0.20, WELL + CONTACT / 2)  # Cnt.d: 0.07 around it
rect("metal1", -0.50, WELL - 0.16, -0.10, WELL + 0.16)
label(-0.40, WELL, "A")

# Metal 1: the sources go to the supplies, one wire joins the drains. Every wire is 0.28 um wide
# (M1.a: 0.16) and 0.24 um or more away from the next one (M1.b: 0.18).
rect("metal1", -NEAR - 0.22, P_TAP[1], -NEAR + 0.06, N[1])
rect("metal1", -NEAR - 0.22, P[0], -NEAR + 0.06, N_TAP[0])
rect("metal1", NEAR - 0.06, N[0], NEAR + 0.22, P[1])
label(NEAR + 0.08, WELL, "Y")

LAYERS = ("nwell nmos pmos ndiff pdiff ndiffc pdiffc psubdiff nsubdiff psubdiffcont nsubdiffcont "
          "polysilicon polycont metal1").split()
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
