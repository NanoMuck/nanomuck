"""The four analog samples, without any chip tool: do their files agree with each other?

The tools answer the other half: does the circuit do what the limits say? Here every limit, signal,
drawing and layout is compared with a second description of the same thing.
"""

from __future__ import annotations

import importlib.util
import math
import re
from decimal import Decimal
from pathlib import Path

import pytest
from nanomuckd.adapters.waveform_checks import number
from nanomuckd.mixed_bridge import bridged
from nanomuckd.projects import ProjectService

EXAMPLES = Path(__file__).parents[2] / "examples"
SAMPLES = ("rc-transient", "sky130-ota", "pwm-analog-lab", "sine-dac")
STEP = 1.8 / 16  # one step of a 4-bit converter at 1.8 V
SINE = [math.floor(7.5 + 7.5 * math.sin(2 * math.pi * k / 16) + 0.5) for k in range(16)]
CODES = [*range(16), *SINE]  # code k is on the pins from 20 + 100 k ns


def read(path: str) -> str:
    return (EXAMPLES / path).read_text(encoding="utf-8")


def subcircuit(path: str, name: str) -> str:
    return re.search(rf"^\.subckt {name} .*?^\.ends {name}$", read(path), re.S | re.M)[0]


def devices(text: str) -> dict[str, tuple[str, ...]]:
    """Device name -> its nets and its model, from the lines of a subcircuit."""
    found = {}
    for line in text.splitlines():
        words = line.split()
        if words and words[0].startswith("X"):
            found[words[0]] = tuple(word for word in words[1:] if "=" not in word)
    return found


# --- every sample --------------------------------------------------------------------------------


@pytest.mark.parametrize("sample", SAMPLES)
def test_project_file_is_valid_and_its_checks_fit_the_run(sample: str, tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "Copy", sample)
    descriptor = project.descriptor
    benches = [descriptor["analog"], descriptor.get("layout", {}).get("postLayout")]
    for bench in filter(None, benches):
        stop = number(bench["analysis"]["stop"])
        assert bench["checks"]
        for check in bench["checks"]:
            assert check["signal"] in bench["analysis"]["signals"]
            assert number(check.get("at", check.get("to", "0"))) <= stop
            assert check["minimum"] < check["maximum"]
    for measurement in descriptor.get("monteCarlo", {}).get("measurements", []):
        assert measurement["signal"] in descriptor["analog"]["analysis"]["signals"]


@pytest.mark.parametrize("sample", SAMPLES)
def test_circuit_files_hold_what_the_runs_need(sample: str) -> None:
    """Monte Carlo refuses a file that loads others, and the diode of the kit gives wrong currents
    in ngspice 44."""
    for path in (EXAMPLES / sample).rglob("*"):
        if path.suffix in {".cir", ".spice"}:
            text = path.read_text(encoding="utf-8")
            assert not re.search(r"(?im)^\s*\.(control|include|lib)\b", text), path
            assert "diode" not in text.lower(), path


@pytest.mark.parametrize("sample", ["pwm-analog-lab", "sine-dac"])
def test_rtl_has_no_timescale_and_the_bench_starts_with_a_clock_edge(sample: str) -> None:
    [source] = (EXAMPLES / sample / "src").iterdir()
    [bench] = (EXAMPLES / sample / "tb").glob("*.sv")
    assert "`timescale" not in source.read_text(encoding="utf-8")
    assert "negedge rst_n" not in source.read_text(encoding="utf-8")
    text = bench.read_text(encoding="utf-8")
    assert "`timescale 1ns/1ps" in text and "assign clk = ~clk_n;" in text


# --- the amplifier -------------------------------------------------------------------------------


def test_the_amplifier_is_the_same_circuit_everywhere() -> None:
    reference = subcircuit("sky130-ota/reference/sky130_ota.spice", "sky130_ota")
    for path in ("sky130-ota/tb/monte_carlo.cir", "pwm-analog-lab/analog/pwm_rc_ota.cir",
                 "pwm-analog-lab/reference/sky130_ota.spice",
                 "pwm-analog-chip/analog/pwm_rc_ota.cir"):
        assert subcircuit(path, "sky130_ota") == reference, path
    assert read("pwm-analog-lab/layout/sky130_ota.mag") == read("sky130-ota/layout/sky130_ota.mag")


def test_both_benches_of_the_amplifier_apply_the_same_signals() -> None:
    written_out = read("sky130-ota/tb/monte_carlo.cir").split(".ends sky130_ota\n")[1]
    bench = [line for line in read("sky130-ota/tb/follower.cir").splitlines() if line[0] != "*"]
    assert bench == [line for line in written_out.splitlines() if line != ".end"]


PINS = {  # symbol -> its pins, relative to its origin
    "nfet_01v8": ("D G S B", [(20, -30), (-20, 0), (20, 30), (20, 0)]),
    "pfet_01v8": ("D G S B", [(20, 30), (-20, 0), (20, -30), (20, 0)]),
    "vsource": ("p m", [(0, -30), (0, 30)]),
    "isource": ("p m", [(0, -30), (0, 30)]),
    "capa": ("p m", [(0, -30), (0, 30)]),
}


def drawn(path: str) -> dict[str, tuple[str, ...]]:
    """Reads an Xschem drawing: which device pin sits on which named net."""
    text = read(path)
    wires = [tuple(map(int, wire)) for wire in
             re.findall(r"^N (-?\d+) (-?\d+) (-?\d+) (-?\d+) ", text, re.M)]
    parts = [(name.split("/")[-1], int(x), int(y), int(flip), options) for name, x, y, flip, options
             in re.findall(r"^C \{(\S+)\.sym\} (-?\d+) (-?\d+) 0 (\d) \{(.*)\}$", text, re.M)]

    def touching(x: int, y: int) -> set[int]:
        return {index for index, (x1, y1, x2, y2) in enumerate(wires)
                if min(x1, x2) <= x <= max(x1, x2) and min(y1, y2) <= y <= max(y1, y2)}

    group = list(range(len(wires)))
    for _ in wires:  # wires that touch at an end belong together
        for index, (x1, y1, x2, y2) in enumerate(wires):
            for other in touching(x1, y1) | touching(x2, y2):
                group[index] = group[other] = min(group[index], group[other])
    names: dict[object, set[str]] = {}
    places: dict[object, object] = {}

    def net(x: int, y: int) -> object:
        wire = touching(x, y)
        return group[min(wire)] if wire else (x, y)

    for kind, x, y, _flip, options in parts:
        if kind not in PINS:
            names.setdefault(net(x, y), set()).add(re.search(r"lab=(\S+)", options)[1])
    found = {}
    for kind, x, y, flip, options in parts:
        if kind in PINS:
            nets = []
            for dx, dy in PINS[kind][1]:
                place = net(x + (-dx if flip else dx), y + dy)
                places[place] = place
                [label] = names.get(place, {f"unnamed {place}"})
                nets.append(label)
            found[re.search(r"name=(\S+)", options)[1]] = tuple(nets)
    for index, wire in enumerate(wires):  # the name written on a wire is the name of its net
        label = re.findall(r"^N .* \{lab=(\S+)\}$", text, re.M)[index]
        assert names[net(*wire[:2])] == {label}
    return found


@pytest.mark.parametrize(("drawing", "ground"), [
    ("schematic/follower.sch", "0"), ("cace/design/sky130_ota.sch", "VSS")])
def test_the_drawings_show_the_amplifier_of_the_reference(drawing: str, ground: str) -> None:
    reference = devices(subcircuit("sky130-ota/reference/sky130_ota.spice", "sky130_ota"))
    follower = {"VSS": ground, "VINM": "VOUT"} if ground == "0" else {}
    found = drawn(f"sky130-ota/{drawing}")
    for name, (*nets, model) in reference.items():
        assert found[name[1:]] == tuple(follower.get(net, net) for net in nets)
        kind = model.removeprefix("sky130_fd_pr__")
        width = {"nfet_01v8": 2, "pfet_01v8": 4}[kind]
        assert re.search(rf"name={name[1:]} L=0\.5 W={width} .* model={kind} ",
                         read(f"sky130-ota/{drawing}"))
    if ground == "0":
        bench = {line.split()[0]: line.split(maxsplit=3) for line in
                 read("sky130-ota/tb/follower.cir").splitlines() if line[0] not in "*X"}
        for name, (_, first, second, value) in bench.items():
            assert found[name] == (first, second)
            assert value in read(f"sky130-ota/{drawing}")


def test_the_amplifier_sheet_for_cace_names_every_pin_in_the_order_of_the_reference() -> None:
    ports = "VINP VINM VOUT VDD VSS IREF".split()
    reference = subcircuit("sky130-ota/reference/sky130_ota.spice", "sky130_ota")
    assert reference.splitlines()[0].split()[2:] == ports
    assert re.findall(r"^B 5 .*\{name=(\w+)", read("sky130-ota/cace/design/sky130_ota.sym"),
                      re.M) == ports
    assert re.findall(r"^C \{devices/(?:i|o|io)pin\.sym\} .*lab=(\w+)\}",
                      read("sky130-ota/cace/design/sky130_ota.sch"), re.M) == ports
    sheet = read("sky130-ota/cace/sky130_ota.yaml")
    assert re.findall(r"^  ([A-Z]+):$", sheet.split("pins:")[1], re.M) == ports
    template = read("sky130-ota/cace/templates/open_loop.sch")
    for name in re.findall(r"CACE\\\{(\w+)\\\}", template):
        assert name in {"PDK_ROOT", "PDK", "DUT_path", "DUT_name", "filename", "N"} or (
            f"\n  {name}:\n    typical:" in sheet), name
    results = re.search(r"variables: \[(.*)\]", sheet)[1].split(", ")
    assert len(re.search(r"^echo (.*) > ", template, re.M)[1].split()) == len(results)


# --- digital signals in the analog decks ---------------------------------------------------------


def source_points(deck: str, source: str) -> list[tuple[Decimal, Decimal]]:
    block = re.search(rf"^{source} \S+ 0 PWL\(\n(.*?)^\+ \)$", deck, re.S | re.M)[1]
    points = [tuple(map(Decimal, line.split()[1:])) for line in block.splitlines()]
    assert all(left[0] < right[0] for left, right in zip(points, points[1:], strict=False))
    return points


def level(points: list[tuple[Decimal, Decimal]], time: Decimal) -> int:
    """0 or 1. The value must not be in the middle of a change."""
    before = [value for at, value in points if at <= time][-1]
    after = next((value for at, value in points if at > time), before)
    assert before == after and before in (0, Decimal("1.8"))
    return int(before > 0)


def waveform(signals: dict[str, list[tuple[int, int]]]) -> str:
    """A VCD file: for each signal its changes as (ns, 0 or 1)."""
    marks = {name: chr(33 + index) for index, name in enumerate(signals)}
    lines = ["$timescale 1ps $end", "$scope module tb $end",
             *(f"$var wire 1 {mark} {name} $end" for name, mark in marks.items()),
             "$upscope $end", "$enddefinitions $end"]
    for time in sorted({time for changes in signals.values() for time, _ in changes}):
        lines.append(f"#{time * 1000}")
        lines += [f"{bit}{marks[name]}" for name, changes in signals.items()
                  for at, bit in changes if at == time]
    return "\n".join(lines) + "\n"


@pytest.mark.parametrize("sample", ["pwm-analog-lab", "sine-dac"])
def test_the_button_rtl_to_spice_changes_nothing_in_a_new_project(sample: str) -> None:
    """The shipped decks already hold what the bridge writes for an unchanged RTL. The edges come
    from a model of the RTL here; a real waveform must give the same file."""
    if sample == "sine-dac":
        codes = [(0, 0), *((20 + 100 * k, CODES[k % 32]) for k in range(33))]
        recorded = waveform({f"b{bit}_n": [(time, 1 - (code >> bit & 1)) for time, code in codes]
                             for bit in (3, 2, 1, 0)})
        decks = ("analog/sine_dac.cir", "tb/postlayout_dac.cir")
    else:
        recorded = waveform({"pwm_out": [(10 * n, int(max(0, n - 1) % 16 < 8))
                                         for n in range(1025)]})
        decks = ("analog/pwm_rc_ota.cir", "tb/postlayout_pwm.cir")
    for deck in decks:
        assert bridged(read(f"{sample}/{deck}"), recorded)[0] == read(f"{sample}/{deck}"), deck


@pytest.mark.parametrize("deck", ["analog/pwm_rc_ota.cir", "tb/postlayout_pwm.cir"])
def test_pwm_decks_hold_the_signal_of_the_rtl(deck: str) -> None:
    text = read(f"pwm-analog-lab/{deck}")
    assert len(re.findall(r"^\* (?:BEGIN|END) AUTO PWM", text, re.M)) == 2
    points = source_points(text, "VPWM")
    # Reset until the clock edge at 20 ns with phase 0, then one step every 10 ns.
    for clock in range(1024):
        phase = max(0, clock - 1) % 16
        assert level(points, Decimal(10 * clock + 5) / 10**9) == (phase < 8)


def test_pwm_limits_are_the_sums_in_the_readme() -> None:
    project = ProjectService().open(str(EXAMPLES / "pwm-analog-lab/pwm-analog-lab.sbproj"))
    mean, ripple, _output = project.descriptor["analog"]["checks"]
    assert (mean["minimum"], mean["maximum"]) == pytest.approx((0.9 * 0.98, 0.9 * 1.02))
    expected = 1.8 * 0.5 * 0.5 * 160e-9 / (100e3 * 10e-12)
    assert ripple["minimum"] < expected < ripple["maximum"]
    periods = (number(mean["to"]) - number(mean["from"])) / 160e-9
    assert periods == pytest.approx(round(periods))  # part of a period would be wrong
    assert project.descriptor["layout"]["postLayout"]["checks"] == [mean, ripple, _output]


@pytest.mark.parametrize("deck", ["analog/sine_dac.cir", "tb/postlayout_dac.cir"])
def test_sine_decks_hold_the_codes_of_the_rtl(deck: str) -> None:
    text = read(f"sine-dac/{deck}")
    assert "AUTO SIGNALS b3_n=B3N b2_n=B2N b1_n=B1N b0_n=B0N low=0 high=1.8 edge=1n\n" in text
    bits = [source_points(text, f"VSB_B{bit}N") for bit in (3, 2, 1, 0)]
    for k, code in enumerate(CODES):
        time = Decimal(110 + 100 * k) / 10**9
        assert int("".join(str(1 - level(points, time)) for points in bits), 2) == code


def test_the_code_tables_of_rtl_and_bench_are_a_ramp_and_a_sine() -> None:
    rows = re.findall(r"((?:4'd\d+(?:, )?)+):\s*code = 4'd(\d+);",
                      read("sine-dac/src/sine_dac4.sv"))
    table = {int(step): int(code) for steps, code in rows
             for step in re.findall(r"4'd(\d+)", steps)}
    assert [table.get(step, 0) for step in range(16)] == SINE
    typed = re.findall(r"expected\[(\d+)\]\s*=\s*4'd(\d+);", read("sine-dac/tb/sine_dac4_tb.sv"))
    assert [int(step) for step, _ in typed] == list(range(32))
    assert [int(code) for _, code in typed] == CODES


def test_every_sine_dac_limit_is_its_code_plus_and_minus_half_a_step() -> None:
    project = ProjectService().open(str(EXAMPLES / "sine-dac/sine-dac.sbproj"))
    checks = project.descriptor["analog"]["checks"]
    assert len(checks) == 21 and checks == project.descriptor["layout"]["postLayout"]["checks"]
    for check in checks:
        k = round((number(check["at"]) * 1e9 - 110) / 100)
        assert check["name"].endswith(f"code {CODES[k]}")
        assert (check["minimum"], check["maximum"]) == pytest.approx(
            ((CODES[k] - 0.5) * STEP, (CODES[k] + 0.5) * STEP))
    final, highest = project.descriptor["monteCarlo"]["measurements"]
    for measurement, code in ((final, CODES[-1]), (highest, 15)):
        assert (measurement["minimum"], measurement["maximum"]) == pytest.approx(
            ((code - 0.5) * STEP, (code + 0.5) * STEP))


# --- the resistor ladder -------------------------------------------------------------------------


def solve(matrix: list[list[float]], right: list[float]) -> list[float]:
    size = len(right)
    rows = [[*row, value] for row, value in zip(matrix, right, strict=True)]
    for column in range(size):
        pivot = max(range(column, size), key=lambda row: abs(rows[row][column]))
        rows[column], rows[pivot] = rows[pivot], rows[column]
        for row in range(size):
            if row != column:
                factor = rows[row][column] / rows[column][column]
                rows[row] = [a - factor * b for a, b in zip(rows[row], rows[column], strict=True)]
    return [rows[row][size] / rows[row][row] for row in range(size)]


def ladder_voltage(code: int, n_ohm: float, p_ohm: float, unit: float = 10_379) -> float:
    """The output of the reference netlist: the resistors, and for each bit the closed switch."""
    branches = []
    for nets in devices(subcircuit("sine-dac/reference/sine_dac_ladder.spice",
                                   "sine_dac_ladder")).values():
        if "res_high" in nets[-1]:
            branches.append((nets[0], nets[1], unit))
        else:
            drain, gate, source = nets[:3]
            on = not code >> int(gate[1]) & 1  # the gate gets the bit upside down
            if on == ("nfet" in nets[-1]):
                branches.append((drain, source, n_ohm if on else p_ohm))
    fixed = {"VDD": 1.8, "VSS": 0.0}
    nodes = sorted({net for branch in branches for net in branch[:2]} - set(fixed))
    matrix = [[0.0] * len(nodes) for _ in nodes]
    right = [0.0] * len(nodes)
    for first, second, ohm in branches:
        for here, there in ((first, second), (second, first)):
            if here in nodes:
                row = nodes.index(here)
                matrix[row][row] += 1 / ohm
                if there in nodes:
                    matrix[row][nodes.index(there)] -= 1 / ohm
                else:
                    right[row] += fixed[there] / ohm
    return solve(matrix, right)[nodes.index("OUT")]


def test_the_ladder_netlist_gives_sixteen_rising_steps() -> None:
    for code in range(16):
        assert ladder_voltage(code, 1e-3, 1e-3) == pytest.approx(code * STEP, abs=1e-6)
    # The switch resistances that ngspice measured, and its 16 voltages (typical process).
    simulated = [0, .111907, .223038, .336167, .444286, .55731, .66994, .784121, .886444, .999661,
                 1.11235, 1.22675, 1.33751, 1.45176, 1.56589, 1.68128]
    real = [ladder_voltage(code, 322, 745) for code in range(16)]
    assert all(left < right for left, right in zip(real, real[1:], strict=False))
    assert real == pytest.approx(simulated, abs=0.006)
    assert all(abs(value - code * STEP) < STEP / 4 for code, value in enumerate(simulated))


def test_every_sine_dac_file_holds_the_same_ladder() -> None:
    reference = subcircuit("sine-dac/reference/sine_dac_ladder.spice", "sine_dac_ladder")
    assert subcircuit("sine-dac/analog/sine_dac.cir", "sine_dac_ladder") == reference
    for deck in ("analog/sine_dac.cir", "tb/postlayout_dac.cir"):
        assert "\nXDAC B3N B2N B1N B0N OUT VDD 0 sine_dac_ladder\nCLOAD OUT 0 1p\n" in read(
            f"sine-dac/{deck}")


# --- the layout that the script writes -----------------------------------------------------------

Rect = tuple[int, int, int, int]
UNIT = 0.005  # um
# layer -> smallest width and smallest distance in um (SKY130 rule table and the kit's Magic rules)
WIRE_RULES = {"locali": (0.17, 0.17), "metal1": (0.14, 0.14), "metal2": (0.14, 0.14),
              "poly": (0.15, 0.21)}
FROM_LAYOUT = {  # what counts as a wire of this layer
    "diffusion": ("ndiff", "pdiff", "ndiffc", "pdiffc"),
    "tap": ("psubdiff", "nsubdiff", "psubdiffcont", "nsubdiffcont"),
    "poly": ("poly", "polycont", "nmos", "pmos"),
    "locali": ("locali", "ndiffc", "pdiffc", "psubdiffcont", "nsubdiffcont", "polycont",
               "xpolycontact", "viali"),
    "metal1": ("metal1", "viali", "via1"),
    "metal2": ("metal2", "via1"),
}


def layout_shapes(text: str) -> tuple[dict[str, list[Rect]], list[tuple[str, int, int, str]]]:
    shapes: dict[str, list[Rect]] = {}
    labels, layer = [], ""
    for line in text.splitlines():
        words = line.split()
        if words[0] == "<<":
            layer = words[1]
        elif words[0] == "rect":
            shapes.setdefault(layer, []).append(tuple(map(int, words[1:])))
        elif words[0] == "rlabel":
            labels.append((words[1], int(words[2]) + 10, int(words[3]) + 10, words[7]))
    return shapes, labels


def gap(first: Rect, second: Rect) -> float:
    """Distance in um; 0 when they touch or overlap."""
    dx = max(first[0] - second[2], second[0] - first[2], 0)
    dy = max(first[1] - second[3], second[1] - first[3], 0)
    return math.hypot(dx, dy) * UNIT


@pytest.fixture(scope="module")
def ladder() -> tuple[dict[str, list[Rect]], dict[tuple[str, Rect], str]]:
    """The shapes of the layout, and for each one the name of its net."""
    shapes, labels = layout_shapes(read("sine-dac/layout/sine_dac_ladder.mag"))
    wires = [(plane, rect) for plane, layers in FROM_LAYOUT.items() for layer in layers
             for rect in shapes.get(layer, []) if not (plane == "poly" and layer == "ppolyres")]
    parent = {wire: wire for wire in wires}

    def root(wire):
        while parent[wire] != wire:
            wire = parent[wire]
        return wire

    for index, (plane, rect) in enumerate(wires):
        for other_plane, other in wires[index + 1:]:
            # The same plane joins where shapes touch; two planes join where they share a contact.
            if (plane == other_plane and gap(rect, other) == 0) or (
                    plane != other_plane and rect == other):
                parent[root((plane, rect))] = root((other_plane, other))
    names: dict[tuple[str, Rect], str] = {}
    for plane, x, y, name in labels:
        [wire] = {root((plane, rect)) for layer in FROM_LAYOUT[plane] for rect in shapes[layer]
                  if rect[0] <= x <= rect[2] and rect[1] <= y <= rect[3]}
        assert names.setdefault(wire, name) == name, f"{name} is joined to {names[wire]}"
    assert len(set(names.values())) == len(names) == len(labels)
    return shapes, {wire: names.get(root(wire), "?") for wire in wires}


def test_the_script_writes_the_shipped_layout() -> None:
    spec = importlib.util.spec_from_file_location(
        "ladder_script", EXAMPLES / "sine-dac/layout/generate.py")
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    assert script.text() == read("sine-dac/layout/sine_dac_ladder.mag")


def test_the_layout_holds_the_circuit_of_the_reference(ladder) -> None:
    shapes, nets = ladder

    def net(plane: str, rect: Rect) -> str:
        return nets[plane, rect]

    found = []
    for kind, model in (("nmos", "sky130_fd_pr__nfet_01v8"), ("pmos", "sky130_fd_pr__pfet_01v8")):
        for gate in shapes[kind]:
            sides = sorted((net("diffusion", rect), rect) for rect in shapes[f"{kind[0]}diff"]
                           if gap(gate, rect) == 0)
            assert [rect[3] - rect[1] for _, rect in sides] == [gate[3] - gate[1]] * 2
            width, length = (gate[3] - gate[1]) * UNIT, (gate[2] - gate[0]) * UNIT
            body = "VSS" if kind == "nmos" else "VDD"
            found.append((model, *sorted(name for name, _ in sides), net("poly", gate), body,
                          f"w={width:g}", f"l={length:g}"))
    for body in shapes["ppolyres"]:
        ends = [net("locali", rect) for rect in shapes["xpolycontact"] if gap(body, rect) == 0]
        assert body[2] - body[0] == 282  # 1.41 um: this width chooses the model
        length = (body[3] - body[1]) * UNIT + 0.16  # Magic counts 0.08 um of each contact
        found.append(("sky130_fd_pr__res_high_po_1p41", *sorted(ends), f"l={length:g}"))
    expected = []
    for line in subcircuit("sine-dac/reference/sine_dac_ladder.spice",
                           "sine_dac_ladder").splitlines()[1:-1]:
        _, *nodes = [word for word in line.split() if "=" not in word]
        sizes = [word for word in line.split() if "=" in word]
        if "res_high" in nodes[-1]:
            expected.append((nodes[-1], *sorted(nodes[:2]), *sizes))
        else:
            drain, gate, source, body, model = nodes
            expected.append((model, *sorted((drain, source)), gate, body, *sizes))
    assert sorted(found) == sorted(expected)
    [well] = shapes["nwell"]
    assert all(gap(well, rect) == 0 for rect in shapes["pmos"])
    assert all(net("locali", rect) == "VSS" for rect in shapes["psubdiffcont"])
    assert all(net("locali", rect) == "VDD" for rect in shapes["nsubdiffcont"])


def test_the_layout_keeps_the_main_distances(ladder) -> None:
    """Not a replacement for Magic. It finds a wire that a change of the script put too close."""
    shapes, nets = ladder
    for plane, (width, distance) in WIRE_RULES.items():
        wires = [(rect, name) for (layer, rect), name in nets.items() if layer == plane]
        for rect, name in wires:
            if name == "?":
                pytest.fail(f"{plane} {rect} belongs to no named net")
        for index, (rect, name) in enumerate(wires):
            if plane != "poly":  # the poly beyond a gate is a short piece of a longer strip
                narrow = min(rect[2] - rect[0], rect[3] - rect[1]) * UNIT
                assert narrow >= width - 1e-9, (plane, rect)
            for other, other_name in wires[index + 1:]:
                if name != other_name:
                    assert gap(rect, other) >= distance, (plane, rect, name, other, other_name)

    def apart(first: str, second: str, distance: float) -> None:
        for one in shapes[first]:
            for other in shapes[second]:
                assert gap(one, other) >= distance - 1e-9, (first, one, second, other)

    for mask in ("ppolyres", "xpolycontact"):
        for other in ("ndiff", "pdiff", "poly", "psubdiff", "nsubdiff"):
            apart(mask, other, 0.525)
    apart("ndiff", "nwell", 0.34)
    apart("psubdiff", "nwell", 0.13)
    apart("polycont", "ndiff", 0.19)
    apart("polycont", "pdiff", 0.235)
    apart("poly", "psubdiff", 0.055)
    apart("poly", "nsubdiff", 0.055)
    apart("ndiff", "psubdiff", 0.27)
    apart("pdiff", "nsubdiff", 0.27)
    for layer, metal, around in (("viali", "metal1", 0.03), ("via1", "metal1", 0.05),
                                 ("via1", "metal2", 0.05)):
        for x1, y1, x2, y2 in shapes[layer]:
            assert any(min(x1 - rect[0], y1 - rect[1], rect[2] - x2, rect[3] - y2) * UNIT
                       >= around - 1e-9 for rect in shapes[metal]), (layer, metal, x1, y1)
    bodies = sorted(shapes["ppolyres"])
    for left, right in zip(bodies, bodies[1:], strict=False):
        assert gap(left, right) >= 1.24  # so that the masks of two resistors stay apart (rpm.2)
    [well] = shapes["nwell"]
    for rect in shapes["pdiff"] + shapes["nsubdiff"]:
        assert min(rect[0] - well[0], rect[1] - well[1], well[2] - rect[2],
                   well[3] - rect[3]) * UNIT >= 0.18
