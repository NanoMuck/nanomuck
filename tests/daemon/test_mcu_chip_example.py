"""examples/mcu-chip without any chip tool: the parts shared with the tile, the pads, the programs.

The processor is the one of examples/ttihp-mcu, and test_mcu_example.py checks its assembler and its
reference model. Here it must be the same, byte for byte. What is new is the ring of pads: its
wires are read out of src/chip_core.sv and compared with the testbench, the README and the slot.
"""

from __future__ import annotations

import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from nanomuckd.targets import wafer_space

ROOT = Path(__file__).resolve().parents[2]
CHIP, TILE = ROOT / "examples" / "mcu-chip", ROOT / "examples" / "ttihp-mcu"
PARTS = sorted(path.name for path in (CHIP / "src").glob("mcu_*.sv"))
SHARED = [*(f"src/{name}" for name in PARTS), "tb/trace_check.sv", "sw/asm.py", "sw/selftest.s",
          "verify/rv32e_model.py"]
IMAGES = {"hello": ("hello.s", {}), "hello_sim": ("hello.s", {"FAST": 1}),
          "interrupts": ("interrupts.s", {}), "interrupts_sim": ("interrupts.s", {"FAST": 1}),
          "pads": ("pads.s", {}), "pads_sim": ("pads.s", {"FAST": 1}),
          "selftest": ("selftest.s", {})}
OUTPUTS = {0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12}
INPUTS = {13, 14, 15, 17, 18, 19, 20}


def load(path: Path):
    spec = importlib.util.spec_from_file_location(f"mcu_chip_{path.stem}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


asm, model = load(CHIP / "sw" / "asm.py"), load(CHIP / "verify" / "rv32e_model.py")


def read(name: str) -> str:
    return (CHIP / name).read_text(encoding="utf-8")


def image(name: str) -> bytes:
    return (CHIP / "sw" / "images" / f"{name}.bin").read_bytes()


def project() -> dict:
    return json.loads(read("mcu-chip.sbproj"))


# ---- the same processor ------------------------------------------------------------------------

def test_the_processor_is_the_one_of_the_tile():
    assert len(PARTS) == 12
    assert PARTS == sorted(path.name for path in (TILE / "src").glob("mcu_*.sv"))
    for name in SHARED:
        assert (CHIP / name).read_bytes() == (TILE / name).read_bytes(), name


# ---- pads --------------------------------------------------------------------------------------

def bits(expression: str, values: dict[str, int]) -> list[int]:
    """One Verilog concatenation as bits, bit 0 first. Only what chip_core.sv uses."""
    expression = expression.strip()
    if found := re.fullmatch(r"(\d+)'([bh])([0-9A-Fa-f]+)", expression):
        number = int(found[3], 2 if found[2] == "b" else 16)
        assert number < 1 << int(found[1])
        return [number >> at & 1 for at in range(int(found[1]))]
    if found := re.fullmatch(r"\{(\w+|\(.+?\))\{(.*)\}\}", expression):
        times = found[1].strip("()").replace("NUM_INPUT_PADS-2", str(values["NUM_INPUT_PADS"] - 2))
        return bits(found[2], values) * (int(times) if times.isdigit() else values[times])
    if expression.startswith("{"):
        assert expression.endswith("}")
        parts, depth, start, inner = [], 0, 0, expression[1:-1]
        for at, letter in enumerate(inner):
            depth += {"{": 1, "}": -1}.get(letter, 0)
            if letter == "," and not depth:
                parts.append(inner[start:at])
                start = at + 1
        return [bit for part in reversed([*parts, inner[start:]]) for bit in bits(part, values)]
    return [values[expression]]


def pad_wires(kind: str, run: int, inputs: int = 4, bidirectional: int = 38) -> dict[str, set[int]]:
    """Which pads have a 1 on each wire that does not carry data."""
    source = read("src/chip_core.sv")
    used = int(re.search(r"localparam int USED = (\d+);", source)[1])
    values = {"run": run, "REST": bidirectional - used, "NUM_INPUT_PADS": inputs}
    names = ("oe", "ie", "cs", "pu", "pd", "sl") if kind == "bidir" else ("pu", "pd")
    out = {}
    for name in names:
        [expression] = re.findall(rf"^    assign {kind}_{name}\s+= (.+);$", source, re.M)
        wires = bits(expression, values)
        assert len(wires) == (bidirectional if kind == "bidir" else inputs), (kind, name)
        out[name] = {at for at, bit in enumerate(wires) if bit}
    return out


@pytest.mark.parametrize("slot", sorted(wafer_space.PADS))
def test_the_pads_keep_their_rules_in_every_slot(slot: str):
    inputs, bidirectional, _analog = wafer_space.PADS[slot]
    everything = set(range(bidirectional))
    for run in (0, 1):
        pads = pad_wires("bidir", run, inputs, bidirectional)
        assert pads["oe"] == (OUTPUTS if run else set())          # nothing drives in reset
        assert pads["ie"] == pads["cs"] == INPUTS
        assert pads["pu"] == {8, 9, 10}                           # UART line, both selects
        assert pads["pd"] == everything - pads["pu"]              # no pad floats or has both
        assert pads["sl"] == {0, 1, 2, 3, 5, 6, 7, 8}
        wires = pad_wires("input", run, inputs, bidirectional)
        assert wires == {"pu": {0, 1}, "pd": set(range(2, inputs))}
    assert "wire run = rst_n & rst_q_n;" in read("src/chip_core.sv")


def test_the_testbench_expects_the_same_pads():
    bench = read("tb/mcu_chip_tb.sv")
    for name, pads in (("DRIVERS", OUTPUTS), ("INPUTS", INPUTS)):
        [number] = re.findall(rf"localparam logic \[37:0\] {name}\s*= 38'h([0-9A-F_]+);", bench)
        assert {at for at in range(38) if int(number.replace("_", ""), 16) >> at & 1} == pads


def test_the_pad_table_of_the_readme_is_the_slot_and_the_chip():
    table = re.findall(r"^\| (south|east|north|west) \| (\d+) \| `([^`]+)` \| ([^|]+) \| (\w+) \|$",
                       read("README.md"), re.M)
    ring = [(side, str(number), pad["port"]) for side, pads in
            wafer_space.pad_ring(project()).items() for number, pad in enumerate(pads, 1)]
    assert len(ring) == 56 and [row[:3] for row in table] == ring
    job = {port: text for _, _, port, text, _ in table}
    pull = {port: text for _, _, port, _, text in table}
    for kind, count in (("bidir", 38), ("input", 4)):
        wires = pad_wires(kind, 1)
        for at in range(count):
            port = f"{kind}_PAD[{at}]"
            assert pull[port] == ("up" if at in wires["pu"] else "down"), port
            if kind == "bidir":
                assert (job[port] == "Not used") == (at not in OUTPUTS | INPUTS), port
    for at in (0, 1, 2, 3, 5, 6, 7):
        assert job[f"bidir_PAD[{at}]"] == f"Output {at}"
    for at in INPUTS:
        assert job[f"bidir_PAD[{at}]"] == f"Input {at - 13}"
    assert {pull[port] for port in job if "PAD[" not in port or "analog" in port} == {"none"}


def test_only_inputs_with_a_synchroniser_are_taken_out_of_the_timing_check():
    """Each of them goes into mcu_reset or mcu_sync and nowhere else. The memory data does not."""
    declared = project()["target"]["asyncInputs"]
    assert declared == ["rst_n_PAD", "input_PAD[0]", *(f"bidir_PAD[{at}]" for at in sorted(INPUTS))]
    source = re.sub(r"//.*", "", read("src/chip_core.sv"))
    assert ".rst_n_pin(rst_n)" in source
    assert ".d({bidir_in[20:17], input_in[0], bidir_in[15:13]})" in source
    assert source.count("input_in[0]") == 1 and ".miso(input_in[1])" in source
    assert wafer_space.status(project())["errors"] == []


# ---- one clock ---------------------------------------------------------------------------------

def test_the_clock_is_the_same_everywhere():
    clock = {name: int(value) for name, value in
             re.findall(r"^\s*\.equ (CLOCK\w+),\s+(\d+)\s", read("sw/mcu.inc"), re.M)}
    period = project()["asic"]["clock"]["periodNs"]
    assert clock["CLOCK_HZ"] * period == 1_000_000_000
    assert clock["CLOCKS_500MS"] * 2 == clock["CLOCK_HZ"]
    assert clock["CLOCKS_BIT"] == round(clock["CLOCK_HZ"] / 115200)
    assert re.search(r"localparam int CLOCK_NS = (\d+);", read("tb/mcu_chip_tb.sv"))[1] == \
        str(period)
    megahertz = f"{1000 / period:g} MHz"
    assert f"The clock is **{megahertz}**: one clock is {period} ns." in read("README.md")
    assert f"| Clock | {period} ns ({megahertz}) |" in read("GUIDE.md")


def test_no_file_of_this_sample_speaks_of_the_clock_of_the_tile():
    clock = re.compile(r"(?<![\d.])25 ?MHz|25000000|\b40 ns\b")
    names = re.compile(r"gl_smoke|tt_um_")
    for path in sorted(CHIP.rglob("*")):
        name = path.relative_to(CHIP).as_posix()
        if path.suffix in {".sv", ".s", ".inc", ".md", ".sbproj", ".lst", ".py"}:
            text = path.read_text(encoding="utf-8")
            assert not clock.search(text), name
            assert name == "sw/asm.py" or not names.search(text), name    # its help text


# ---- programs ----------------------------------------------------------------------------------

def test_every_stored_image_is_what_its_program_gives():
    stored = {path.name: path.read_bytes() for path in (CHIP / "sw" / "images").iterdir()}
    fresh = {}
    for name, (source, defines) in IMAGES.items():
        program = asm.assemble(asm.read_source(CHIP / "sw" / source, f"sw/{source}"), defines)
        fresh |= {f"{name}.{ending}": data for ending, data in asm.image_files(program).items()}
        if name == "selftest":
            fresh["selftest.trace"] = model.golden_trace(program.code).encode("ascii")
    assert set(stored) == set(fresh)
    for name, data in fresh.items():
        assert stored[name].replace(b"\r\n", b"\n") == data.replace(b"\r\n", b"\n"), name


def test_hello_says_hello_at_115200_baud():
    machine = model.Machine(image("hello"))
    model.run(machine, 3000)
    assert machine.devices.sent == b"Hello from my chip!\r\n" and machine.devices.divider == 109
    assert machine.devices.ram_commands == [] and machine.ram == {}


@pytest.mark.parametrize(("name", "divider"), [("pads", 109), ("pads_sim", 16)])
def test_pads_shows_every_part_at_the_pads(name: str, divider: int):
    machine = model.Machine(image(name))
    for _ in range(300):
        machine.step()
        if machine.devices.sent.endswith(b"\n"):
            break
    assert machine.devices.sent == b"SBM1 OK\r\n" and machine.devices.divider == divider
    assert machine.devices.ram_commands == [0xFF]                 # one data wire, as at the start
    for pins in (0x08, 0xFD, 0x5A):
        machine.devices.set_pins(pins)
        model.run(machine, 10)
        assert machine.devices.out == ~pins & 0xEF
    assert machine.devices.exit_code is None


def test_interrupts_echoes_a_byte_and_counts_an_edge():
    machine = model.Machine(image("interrupts_sim"))
    devices = machine.devices
    for step in range(3000):
        if step == 1000:
            devices.receive(ord("A"))
        if step in (1200, 1300):
            devices.set_pins(0x09 if step == 1200 else 0x08)
        machine.step()
    assert devices.sent == b"Ready\r\nA" and devices.out >> 1 == 1
    assert devices.ram_commands == [0xFF] and devices.exit_code is None


# ---- texts -------------------------------------------------------------------------------------

def test_the_register_table_of_the_readme_is_the_one_of_the_programs():
    table = dict(re.findall(r"^\| `(0x[0-9A-F]{2})` \| `(\w+)` \|", read("README.md"), re.M))
    names = dict(re.findall(r"^\s*\.equ (\w+),\s+(0x[0-9A-F]{2})\s", read("sw/mcu.inc"), re.M))
    assert len(table) == 14
    assert {name: offset for offset, name in table.items()} == names


def test_the_testbench_prints_what_the_guide_promises():
    bench, guide = read("tb/mcu_chip_tb.sv"), read("GUIDE.md")
    assert 'string hello_text = "Hello from my chip!";' in bench and "`hello_text =`" in guide
    steps = read("sw/images/selftest.trace").count("\n")
    assert f"{steps} steps were right" in guide and f"compares {steps} steps" in guide
    for text in ("steps were right", "came at 115200 baud", "MCU CHIP PASS",
                 "the text was right, and every input reached its output",
                 "3 bytes came back, 3 edges were counted", "FAIL: pads: one pad floats: oe ",
                 "FAIL: pads: the chip drives while the reset pin is 0: oe ",
                 "FAIL: pads: chip and board drive the same pad"):
        assert text in bench and text in guide, text
    for text in ("4'b0011", "wire run = rst_n & rst_q_n;", "assign bidir_pu", "assign bidir_oe"):
        assert text in read("src/chip_core.sv") and text in guide, text
    [lesson] = re.findall(r"^FAIL: pads: one pad floats: oe 0+, pu 0+300, pd (\w+)$", guide, re.M)
    down = {at for at in range(38) if int(lesson, 16) >> at & 1}
    assert down == set(range(38)) - {8, 9, 10}                    # the RAM select has no pull now
    assert f"38'h{sum(1 << at for at in OUTPUTS | {21}):X}" == "38'h201FEF"
    assert "`38'h20_1FEF`" in guide


def test_every_assembler_command_in_the_texts_works(tmp_path: Path):
    commands = set(re.findall(r"python3 sw/asm\.py ([^`\n]+)", read("GUIDE.md") + read("README.md")
                              + "".join(read(f"sw/{name}") for name in
                                        ("hello.s", "interrupts.s", "pads.s"))))
    assert len(commands) >= 6
    for command in commands:
        source, *rest = re.split(r"\s{2,}", command)[0].split()
        done = subprocess.run([sys.executable, "-I", "-B", str(CHIP / "sw" / "asm.py"),
                               str(CHIP / source), *rest, *([] if "-o" in rest else ["-o", "out"])],
                              cwd=tmp_path, capture_output=True, text=True, timeout=60, check=False)
        assert done.returncode == 0, (command, done.stderr)


def test_the_trace_command_of_the_guide_writes_the_stored_trace(tmp_path: Path):
    assert ("`python3 verify/rv32e_model.py sw/images/selftest.bin --trace "
            "sw/images/selftest.trace`") in read("GUIDE.md")
    done = subprocess.run([sys.executable, "-I", "-B", str(CHIP / "verify" / "rv32e_model.py"),
                           str(CHIP / "sw" / "images" / "selftest.bin"), "--trace", "new.trace"],
                          cwd=tmp_path, capture_output=True, text=True, timeout=60, check=False)
    assert done.returncode == 0, done.stderr
    assert (tmp_path / "new.trace").read_text(encoding="ascii") == read("sw/images/selftest.trace")


def test_the_buttons_that_the_guides_name_exist_in_the_window():
    window = "\n".join(path.read_text(encoding="utf-8")
                       for path in (ROOT / "app/src").rglob("*.tsx") if ".test." not in path.name)
    common = ("Create project", "Build chip", "View layout", "Cell outlines")
    for folder, names in ((CHIP, (*common, "Run lint", "Run review", "Digital checks")),
                          (ROOT / "examples/ws-chip", (*common, "Save target settings"))):
        guide = (folder / "GUIDE.md").read_text(encoding="utf-8")
        for name in names:
            assert f"**{name}**" in guide, (folder.name, name)
            assert re.search(rf'[>"]\s*{name}\s*[<"]', window), name


def test_the_texts_promise_nothing_and_name_what_is_not_checked():
    for name in ("README.md", "GUIDE.md"):
        assert not re.search(r"\b(TODO|FIXME|TBD|XXX|approved|guaranteed?)\b", read(name), re.I)
        assert "nobody has accepted" in read(name)
    assert "**No program runs on the finished gates.**" in read("README.md")
    assert "not a certified RISC-V core" in read("README.md") + read("GUIDE.md")


@pytest.mark.parametrize("name", ["examples/mcu-chip/README.md", "examples/mcu-chip/GUIDE.md",
                                  "examples/ws-chip/README.md", "examples/ws-chip/GUIDE.md",
                                  "docs/user-guide/EXAMPLES.md"])
def test_no_gap_is_left_for_a_release(name: str):
    """Numbers of the real build are entered by hand, after the build. Until then this fails."""
    text = (ROOT / name).read_text(encoding="utf-8")
    assert re.findall(r"\{\{(?:MEASURED|APP)[^}]*\}\}", text) == []
