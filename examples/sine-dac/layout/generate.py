"""Writes sine_dac_ladder.mag: 13 equal resistors in a row and 8 transistors below them.

Run it with Python 3, no other package is needed:  python layout/generate.py

One unit is 0.005 um, so 200 units are 1 um. The rule behind a distance stands next to it, with its
name in the public SKY130 rule table (https://skywater-pdk.readthedocs.io). Distances are larger
than the rule wherever there is room: this layout teaches order, not density.
"""

from pathlib import Path

PITCH = 700  # 3.5 um from resistor to resistor: 2.09 um of free space (poly.9 asks for 0.48)

# One resistor: 1.41 um wide, 44 um long, upright, its centre at y = 0.
RES_HALF = 141  # half of 1.41 um, one of the widths this resistor may have
RES_BODY = 4384  # half length without the contacts: (44 - 0.16) / 2 um
RES_END = 4816  # each end has 2.16 um of contact (licon.1c asks for 2.0)

# Heights of the wires, from top to bottom. All of them are metal 1 and 0.3 um wide or wider.
LINK = 4600  # joins two resistors at their top ends
NODE = -5030  # the nodes of the ladder: N0, N1, N2, OUT
GND = -5317  # the VSS rail, with the contact to the substrate below it
N_TOP, N_LOW = -5450, -5850  # n transistor, 2 um wide
GATE = -5950  # input contact, between the two transistors
P_TOP, P_LOW = -6150, -6950  # p transistor, 4 um wide
SUPPLY = -7117  # the VDD rail, with the contact to the n-well below it
PIN = -7500  # lower end of the input wires

shapes: dict[str, list[tuple[int, int, int, int]]] = {}
labels: list[tuple[str, int, int, str]] = []


def rect(layer: str, x1: int, y1: int, x2: int, y2: int) -> None:
    shapes.setdefault(layer, []).append((x1, y1, x2, y2))


def via(x: int, y: int) -> None:
    """Metal 1 to metal 2. Magic puts a hole of 0.15 um into the middle of this square of 0.3 um.
    The wires are 0.05 um wider on each side, 0.12 um beyond the hole (via.5a, m2.5: 0.085)."""
    rect("via1", x - 30, y - 30, x + 30, y + 30)


def resistor(column: int) -> None:
    x = column * PITCH
    rect("ppolyres", x - RES_HALF, -RES_BODY, x + RES_HALF, RES_BODY)
    for side in (1, -1):
        low, high = sorted((side * RES_BODY, side * RES_END))
        rect("xpolycontact", x - RES_HALF, low, x + RES_HALF, high)
        low, high = sorted((side * (RES_BODY + 17), side * (RES_END - 18)))
        rect("viali", x - RES_HALF + 16, low, x + RES_HALF - 16, high)
        rect("metal1", x - RES_HALF + 10, low - 12, x + RES_HALF - 10, high + 12)  # m1.5: 0.06 um


def transistor(x: int, low: int, high: int, kind: str) -> None:
    """Gate 0.15 um long (poly.1a), source on the left, drain on the right."""
    gate = {"n": "nmos", "p": "pmos"}[kind]
    rect(gate, x - 15, low, x + 15, high)
    for side in (-1, 1):
        inner, outer = sorted((x + side * 15, x + side * 73))
        rect(f"{kind}diff", inner, low, outer, high)  # 0.06 um around the contact (licon.5c)
        inner, outer = sorted((x + side * 27, x + side * 61))
        rect(f"{kind}diffc", inner, low + 12, outer, high - 12)  # 0.06 um from the gate (licon.11)
        rect("locali", inner, low - 4, outer, high + 4)  # 0.08 um beyond the contact (li.5)
        rect("viali", inner, low + 12, outer, high - 12)
        rect("metal1", inner - 6, low, outer + 6, high)  # 0.03 and 0.06 um around it (m1.4, m1.5)
    rect("poly", x - 15, high, x + 15, high + 26)  # 0.13 um beyond the transistor (poly.8)
    rect("poly", x - 15, low - 26, x + 15, low)


def rail(y: int, left: int, right: int, tap: str, name: str) -> None:
    """A supply wire with a contact to the silicon along its whole length (licon.16)."""
    rect(tap, left, y - 29, right, y + 29)
    rect(f"{tap}cont", left + 62, y - 17, right - 62, y + 17)  # 0.12 um around it (licon.7)
    rect("locali", left, y - 17, right, y + 17)
    rect("viali", left + 80, y - 17, right - 80, y + 17)
    rect("metal1", left, y - 33, right, y + 33)
    labels.append(("metal1", left + 33, y, name))


def switch(bit: int, column: int) -> None:
    """Connects the bottom of a resistor to VSS or VDD. The gate input is the bit upside down."""
    x = column * PITCH
    transistor(x, N_LOW, N_TOP, "n")
    transistor(x, P_LOW, P_TOP, "p")
    rect("poly", x - 15, P_TOP + 26, x + 15, N_LOW - 26)  # both gates are one piece
    # Input: contact on the gate, short wire to the left, metal 2 down to the pin.
    rect("poly", x - 27, GATE - 33, x + 27, GATE + 33)  # 0.05 and 0.08 um around it (licon.8, 8a)
    rect("polycont", x - 17, GATE - 17, x + 17, GATE + 17)
    rect("locali", x - 233, GATE - 17, x + 33, GATE + 17)
    rect("viali", x - 217, GATE - 17, x - 183, GATE + 17)
    rect("metal1", x - 240, GATE - 130, x - 160, GATE + 40)
    via(x - 200, GATE - 90)  # beside the contact, not on top of it
    rect("metal2", x - 240, PIN, x - 160, GATE - 50)
    labels.append(("metal2", x - 200, PIN + 40, f"B{bit}N"))
    # Output: metal 1 joins both drains, metal 2 goes up to the resistor, above the other wires.
    rect("metal1", x + 21, P_TOP, x + 67, N_LOW)
    rect("metal1", x + 41, GATE - 40, x + 121, GATE + 40)
    via(x + 81, GATE)
    rect("metal2", x + 41, GATE - 40, x + 121, -4836)
    rect("metal1", x - 131, -4946, x + 131, -4810)
    via(x + 81, -4886)
    labels.append(("metal1", x + 44, GATE, f"D{bit}"))
    # Sources: the n transistor goes up to VSS, the p transistor down to VDD.
    rect("metal1", x - 67, N_TOP, x - 21, GND)
    rect("metal1", x - 67, SUPPLY, x - 21, P_LOW)


def link(column: int, name: str) -> None:
    """Joins the top ends of this resistor and the next one."""
    rect("metal1", column * PITCH, LINK - 60, (column + 1) * PITCH, LINK + 60)
    labels.append(("metal1", column * PITCH + PITCH // 2, LINK, name))


def node(left: int, right: int, columns: list[int], name: str) -> None:
    """One node of the ladder: a wire below the resistors, and up to the bottom of these columns."""
    rect("metal1", left - 30, NODE - 30, right + 30, NODE + 30)
    for column in columns:
        rect("metal1", column * PITCH - 30, NODE, column * PITCH + 30, -4800)
    labels.append(("metal1", right, NODE, name))


def series(column: int) -> int:
    """Brings the top end of a series resistor down to the next node, in the space on its right."""
    x = column * PITCH + PITCH // 2
    rect("metal1", column * PITCH, LINK - 60, x + 30, LINK + 60)
    rect("metal1", x - 30, NODE, x + 30, LINK)
    return x


# Columns: RT1 RT2 | RB0 RA0 | RS0 | RB1 RA1 | RS1 | RB2 RA2 | RS2 | RB3 RA3
for number in range(13):
    resistor(number)
link(0, "T0")
for number, left_column in enumerate((2, 5, 8, 11)):
    link(left_column, f"M{number}")
    switch(number, left_column + 1)
node(1 * PITCH, 4 * PITCH, [1, 2, 4], "N0")
node(series(4), 7 * PITCH, [5, 7], "N1")
node(series(7), 10 * PITCH, [8, 10], "N2")
node(series(10), 11 * PITCH, [11], "OUT")
rail(GND, -300, 8800, "psubdiff", "VSS")
rect("metal1", -30, GND, 30, -4800)  # the bottom end of RT1
rail(SUPPLY, 1700, 8800, "nsubdiff", "VDD")
# One n-well for all p transistors: 0.18 um around them and around the contact (diff/tap.8, 10),
# 0.34 um away from the n transistors (diff/tap.9).
rect("nwell", 1600, SUPPLY - 83, 8900, P_TOP + 60)

LAYERS = ("nwell nmos pmos ndiff pdiff ndiffc pdiffc psubdiff nsubdiff psubdiffcont nsubdiffcont "
          "poly polycont xpolycontact ppolyres locali viali metal1 via1 metal2").split()
PORTS = "B3N B2N B1N B0N OUT VDD VSS".split()


def text() -> str:
    lines = ["magic", "tech sky130A", "magscale 1 2", "timestamp 1766102400"]
    for layer in LAYERS:
        lines.append(f"<< {layer} >>")
        lines += [f"rect {x1} {y1} {x2} {y2}" for x1, y1, x2, y2 in sorted(shapes[layer])]
    lines.append("<< labels >>")
    for layer, x, y, name in sorted(labels, key=lambda label: label[3]):
        lines.append(f"rlabel {layer} {x - 10} {y - 10} {x + 10} {y + 10} 0 {name}")
        if name in PORTS:
            lines.append(f"port {PORTS.index(name) + 1} nsew")
    return "\n".join([*lines, "<< end >>"]) + "\n"


if __name__ == "__main__":
    target = Path(__file__).with_name("sine_dac_ladder.mag")
    target.write_text(text(), encoding="utf-8", newline="\n")
    print(f"{target.name}: {sum(map(len, shapes.values()))} rectangles")
