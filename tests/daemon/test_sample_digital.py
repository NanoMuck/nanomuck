"""The digital samples: what a clean chip build needs, and whether each guide says the truth.

No tool runs here. These tests hold the things that made a build ask for a review (a missing or
soft timing file, a reset that acts at once) and the things that make a lesson useless: a command
that does not exist, a text to change that is not in the file, a message the testbench never prints.
"""

from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest
import test_ihp_toolchain
from nanomuckd.adapters.verilator import default_timescale
from nanomuckd.experiments.parameters import ASIC_PARAMETERS, caution
from nanomuckd.projects import ProjectService
from nanomuckd.targets.tt_export import export_repository
from test_tt_carry import _accepted_build, _ready

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = {
    "counter": "counter",
    "digital-fifo": "digital-learning/digital-fifo",
    "tiny8-processor": "tiny8-processor",
    "inference-mac": "inference-mac",
    "build-experiment": "build-experiment",
    "ttihp-counter": "ttihp-counter",
    "ttihp-uart": "ttihp-uart",
}
every_sample = pytest.mark.parametrize("name", SAMPLES)

# What a GUIDE tells the reader to change, in which file, and how the testbench answers.
LESSONS = {
    "counter": ("src/counter.sv", "count + 1'b1", "count - 1'b1",
                "count mismatch at cycle 1: got 255"),
    "digital-fifo": ("src/fifo_next.sv",
                     "assign take_write = wr && (level != 3'd4 || take_read);",
                     "assign take_write = wr && level != 3'd4;",
                     "the queue holds 3 words, expected 4"),
    "tiny8-processor": ("src/program_rom.sv", "12'h103", "12'h104",
                        "first output was 8, expected 9"),
    "build-experiment": ("src/dot2_mac.sv", "+ (2*WIDTH+1)'(a1_q * b1_q)",
                         "- (2*WIDTH+1)'(a1_q * b1_q)",
                         "acc is -16568, expected 16226"),
    "ttihp-counter": ("src/tt_um_wafersmith_counter.v", "count + 8'd1", "count + 8'd2",
                      "FAIL: expected 5, got 10"),
    "ttihp-uart": ("src/tt_um_wafersmith_uart.v", "received + 8'd1", "received + 8'd2",
                   "sent 00, got 02 back, expected 01"),
}
PASS_LINES = {
    "counter": ["PASS: counter reset, enable, hold and 8-bit wraparound"],
    "digital-fifo": ["PASS: 4-word synchronous FIFO"],
    "tiny8-processor": ["Tiny8 OUT[0] = 9", "Tiny8 OUT[1] = 6", "Tiny8 PASS"],
    "inference-mac": ["PASS: portable signed MAC golden vectors, gaps, reset and latency",
                      "PASS: quantised MAC matches the reference on 26 streams (267 terms)",
                      "PASS: accelerator matches the reference on 44 vectors (24 images)"],
    "build-experiment": ["PASS dot2_mac accumulated 16226"],
    "ttihp-counter": ["PASS: tt_um_wafersmith_counter"],
    "ttihp-uart": ["PASS: 16 bytes echoed plus one"],
}
# Names a GUIDE may print in bold that are not commands: button, tab or label -> where it stands.
PANELS = "app/src/components/"
LABELS = {
    "Technical command and log": "RunOutputPanel.tsx",
    "Browser overview": "MappedNetlistViewer.tsx",
    "Digital checks": "CharacterizationPanel.tsx", "RTL lint": "CharacterizationPanel.tsx",
    "Run lint": "CharacterizationPanel.tsx", "Formal checks": "CharacterizationPanel.tsx",
    "Run formal checks": "CharacterizationPanel.tsx",
    "Reference equivalence": "CharacterizationPanel.tsx",
    "Run equivalence": "CharacterizationPanel.tsx", "Build accepted": "FlowPanel.tsx",
    "Tools & workflow": "DesignSuitePanel.tsx", "Author": "TinyTapeoutPanel.tsx",
    "Save details": "TinyTapeoutPanel.tsx", "Build tile": "TinyTapeoutPanel.tsx",
    "Export repository": "TinyTapeoutPanel.tsx", "Run repository checks": "TinyTapeoutPanel.tsx",
    "Apply to project": "InferenceLab.tsx", "Generate": "InferenceLab.tsx",
    "Simulate": "InferenceLab.tsx", "Run the script": "InferenceLab.tsx",
    "Review promotion…": "ExperimentsPanel.tsx", "Runs & comparison": "ExperimentsPanel.tsx",
}
COMPOSED = {  # the window puts these together from two parts
    "Simulate with Icarus": ("DesignSuitePanel.tsx", "Simulate with "),
    "Simulate with Verilator": ("DesignSuitePanel.tsx", "Simulate with "),
    "Start 3 runs": ("ExperimentsPanel.tsx", "`Start ${plan.runCount} run"),
}


def folder(name: str) -> Path:
    return ROOT / "examples" / SAMPLES[name]


def text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def descriptor(name: str) -> dict:
    return ProjectService().open(str(folder(name) / f"{name}.sbproj")).descriptor


def sdc(name: str) -> list[str]:
    return [line for line in text(folder(name) / descriptor(name)["asic"]["sdc"]).splitlines()
            if line.strip() and not line.startswith("#")]


def inputs(source: str, top: str) -> set[str]:
    """The input ports of the top module as a timing file names them (``din[*]``)."""
    header = re.search(rf"module {top}\b.*?\);", source, re.S)[0]
    found = re.findall(r"\binput\s+(?:wire|logic)\s+(?:signed\s+)?(\[[^\]]+\])?\s*(\w+)", header)
    return {name + ("[*]" if bus else "") for bus, name in found}


@every_sample
def test_the_timing_file_is_complete_and_not_softer_than_the_default(name: str) -> None:
    project = descriptor(name)
    clock, lines = project["asic"]["clock"], sdc(name)
    period = "$::env(CLOCK_PERIOD)" if name == "build-experiment" else f"{clock['periodNs']:g}"
    assert f"create_clock -name clk -period {period} [get_ports clk]" in lines
    for wanted in ("set_clock_uncertainty 0.25 [get_clocks clk]",
                   "set_clock_transition 0.15 [get_clocks clk]",
                   "set_timing_derate -early 0.95", "set_timing_derate -late 1.05",
                   "set_max_fanout 10 [current_design]"):
        assert wanted in lines, wanted
    # 20 % of the period for the world outside, on every input and output.
    delay = ("[expr 0.2 * $::env(CLOCK_PERIOD)]" if name == "build-experiment"
             else f"{clock['periodNs'] / 5:g}")
    assert f"set_output_delay {delay} -clock clk [all_outputs]" in lines
    given = next(line for line in lines if line.startswith(f"set_input_delay {delay} -clock clk "))
    if name == "inference-mac":  # the lab changes the top, so no port is named
        assert given.endswith("[all_inputs -no_clocks]")
    else:
        top = project["design"]["top"]
        source = next(text(folder(name) / path) for path in project["design"]["sources"]
                      if Path(path).stem == top)
        ports = re.search(r"get_ports \{?([^}]*?)\}?\]$", given)[1]
        assert set(ports.split()) | {"clk"} == inputs(source, top)
    cell = {"sky130A": ("sky130_fd_sc_hd__inv_2 -pin Y", "0.033442"),
            "ihp-sg13cmos5l": ("sg13cmos5l_buf_4 -pin X", "0.006")}[project["asic"]["pdk"]]
    assert f"set_driving_cell -lib_cell {cell[0]} [all_inputs]" in lines
    assert f"set_load {cell[1]} [all_outputs]" in lines
    assert not any("false_path" in line or "multicycle" in line for line in lines)


@every_sample
def test_the_sources_have_a_reset_at_the_clock_edge_and_no_timescale(name: str) -> None:
    design = descriptor(name)["design"]
    sources = [folder(name) / path for path in design["sources"]]
    for path in sources:
        code = re.sub(r"/\*.*?\*/|//[^\n]*", "", text(path), flags=re.S)
        assert "`timescale" not in code, path.name
        assert not re.search(r"@\s*\([^)]*\b(?:neg|pos)edge\s+\w*rst", code), path.name
        assert "lint_off" not in text(path), path.name
    # The bench has one, so Verilator gets it for the sources too.
    benches = [folder(name) / path for path in design["testbenches"]]
    assert default_timescale(sources + benches) == "1ns/1ps"


@pytest.mark.parametrize("name", LESSONS)
def test_the_deliberate_mistake_fits_the_source_and_ends_with_a_green_run(name: str) -> None:
    path, old, new, answer = LESSONS[name]
    source, guide = text(folder(name) / path), text(folder(name) / "GUIDE.md")
    assert source.count(old) == 1 and new not in source
    flat = re.sub(r"\s+", " ", guide)
    assert path in flat and new in flat and answer in flat
    if name != "digital-fifo":  # there the guide gives the whole new line
        assert old in flat
    lesson = flat[flat.index(new):]
    again = re.search(r"undo the change, save, and (?:simulate|run the same three) again\. "
                      r"(?:It|All three) must pass", lesson, re.I)
    assert again and again.start() < 900


@pytest.mark.parametrize(("name", "path", "old"), [
    ("digital-fifo", "formal/fifo_assert.sv", "level <= 3'd4"),
    ("build-experiment", "constraints/dot2_mac.sdc", "$::env(CLOCK_PERIOD)"),
    ("inference-mac", "generated/vectors.svh", "SB_EXP_OUT"),
    ("ttihp-uart", "tb/tt_uart_tb.sv", "CHIP_BIT / 50"),
    ("ttihp-uart", "src/uart_config.vh", "2'd0"),
    ("ttihp-uart", "src/uart_config.vh", "8'd16"),
])
def test_the_other_experiments_name_text_that_is_there(name: str, path: str, old: str) -> None:
    assert old in text(folder(name) / path) and old in text(folder(name) / "GUIDE.md")


@every_sample
def test_the_guide_quotes_what_the_testbench_prints(name: str) -> None:
    design = descriptor(name)["design"]
    benches = "".join(text(folder(name) / path) for path in design["testbenches"])
    guide = re.sub(r"\s+", " ", text(folder(name) / "GUIDE.md"))
    # A bench prints numbers through %0d: compare the words around them.
    printed = [re.sub(r"%0?\d*[dhs]", "\0", found)
               for found in re.findall(r'"([^"\n]+)"', benches)]
    patterns = [re.compile(re.escape(line).replace("\0", "-?[0-9a-fA-F]+")) for line in printed]
    expected = PASS_LINES[name] + ([LESSONS[name][3]] if name in LESSONS else [])
    for line in expected:
        assert line in guide, line
        assert any(pattern.search(line) for pattern in patterns), line


def command_titles() -> list[str]:
    source = text(ROOT / "app/src/ide/commands.ts")
    titles = re.findall(r'\bcmd\("[^"]+", (?:"[^"]+"|GROUP_LABEL\.\w+), "([^"]+)"', source)
    return [*titles, "Simulate RTL"]


@every_sample
def test_every_bold_name_in_the_guide_exists_in_the_window(name: str) -> None:
    titles, guide = command_titles(), text(folder(name) / "GUIDE.md")
    steps = guide[guide.index("## Before you start"):guide.index("## Completion checklist")]
    workflows = {"Digital ASIC · LibreLane Classic", *(spec.label for spec in ASIC_PARAMETERS)}
    unknown = []
    for bold in re.findall(r"\*\*([^*]+)\*\*", steps):
        bold = re.sub(r"\s+", " ", bold)
        if bold in workflows or bold in {"bold", "Induction"} or bold[-1] in ".:?`":
            continue  # a word of the text, the headline of a step, or a message
        if any(title.startswith(bold) for title in titles):
            continue
        if f'name: "{bold}"' in text(ROOT / "app/src/templates.ts"):
            continue  # a sample, as the list of New project names it
        where, part = ((LABELS[bold], bold) if bold in LABELS
                       else COMPOSED.get(bold, (None, "")))
        if where is None or part not in text(ROOT / PANELS / where):
            unknown.append(bold)
    for allowed in ("Do not use Icarus for this sample", "The first build downloads about 1.7 GB",
                    "Warnings about the process files"):
        unknown = [item for item in unknown if item != allowed]
    assert unknown == []


@every_sample
def test_the_texts_promise_nothing_and_stay_readable(name: str) -> None:
    for file in ("README.md", "GUIDE.md"):
        page = text(folder(name) / file)
        assert not re.search(r"\b(?:guaranteed|approved|LTS|tapeout-proven)\b", page), file
        assert "TODO" not in page and "is being built" not in page, file
        if name != "inference-mac":
            assert max(len(line) for line in page.splitlines()
                       if not line.startswith("|")) <= 120, file
    assert "**What this teaches about NanoMuck:**" in text(folder(name) / "GUIDE.md")


def test_an_experiment_with_the_clock_really_changes_the_clock() -> None:
    """A fixed period in the timing file would win over every variant."""
    projects = ProjectService()
    clock = next(spec for spec in ASIC_PARAMETERS if spec.id == "asic.clock.periodNs")
    for name, warned in (("build-experiment", False), ("counter", True)):
        project = projects.open(str(folder(name) / f"{name}.sbproj"))
        assert bool(caution(clock, project.descriptor, projects, project.root)) is warned


def test_the_queue_has_no_array_and_its_proof_is_complete() -> None:
    project, root = descriptor("digital-fifo"), folder("digital-fifo")
    code = "".join(text(root / path) for path in project["design"]["sources"])
    assert not re.search(r"\]\s*\w+\s*\[", code)  # no list of words: the tools report each one
    formal = project["digitalVerification"]["formal"]
    assert formal["mode"] == "induction" and formal["top"] == "fifo_assert"
    rules = text(root / "formal/fifo_assert.sv")
    assert len(re.findall(r"^\s+assert \(", rules, re.M)) == 4
    assert "assume" not in re.sub(r"//[^\n]*", "", rules)  # nothing hides a failing case
    equivalence = project["digitalVerification"]["equivalence"]
    ports = [re.search(r"\((.*?)\);", text(root / path), re.S)[1] for path in
             (*equivalence["candidateSources"], *equivalence["referenceSources"])]
    assert ports[0] == ports[1]


def test_the_uart_uses_its_outside_input_only_behind_two_registers() -> None:
    root = folder("ttihp-uart")
    top = re.sub(r"/\*.*?\*/|//[^\n]*", "", text(root / "src/tt_um_wafersmith_uart.v"),
                 flags=re.S)
    assert top.count("ui_in[3]") == 1 and ".rx(ui_in[3])" in top
    receiver = re.sub(r"/\*.*?\*/|//[^\n]*", "", text(root / "src/uart_rx.v"), flags=re.S)
    assert len(re.findall(r"\brx\b", receiver)) == 2  # the port and the first register
    assert "sync        <= {sync[0], rx};" in receiver
    assert re.findall(r"\bsync\[\d\]", receiver) == ["sync[1]", "sync[0]"]


@pytest.mark.parametrize(("parity", "bits"), [
    (0, [0, 1, 1, 1, 0, 0, 0, 0, 0, 1]),
    (1, [0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1]),
    (2, [0, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1])])
def test_the_python_test_of_the_uart_reads_the_settings_of_the_chip(
        tmp_path: Path, monkeypatch, parity: int, bits: list[int]) -> None:
    """cocotb is not installed here; the part that knows the line needs none of it."""
    config = text(folder("ttihp-uart") / "src/uart_config.vh")
    assert config.count("UART_PARITY 2'd0") == 1
    for relative, content in (
            ("src/uart_config.vh", config.replace("UART_PARITY 2'd0", f"UART_PARITY 2'd{parity}")),
            ("test/test.py", text(folder("ttihp-uart") / "test/test.py"))):
        (tmp_path / relative).parent.mkdir()
        (tmp_path / relative).write_text(content, encoding="utf-8")
    cocotb = ModuleType("cocotb")
    cocotb.test = lambda **_: lambda function: function
    nothing = SimpleNamespace()
    monkeypatch.setitem(sys.modules, "cocotb", cocotb)
    for module, names in (("clock", ["Clock"]),
                          ("triggers", ["ClockCycles", "FallingEdge", "Timer"])):
        fake = ModuleType(f"cocotb.{module}")
        for item in names:
            setattr(fake, item, nothing)
        monkeypatch.setitem(sys.modules, f"cocotb.{module}", fake)
    spec = importlib.util.spec_from_file_location("uart_test", tmp_path / "test/test.py")
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    assert loaded.BIT_US == 160 and loaded.frame(0x07) == bits


async def test_the_exported_uart_has_its_settings_where_both_readers_look(
        tmp_path: Path, monkeypatch) -> None:
    """The tools are imitated; the folder is the real one. test.py reads ../src/uart_config.vh."""
    monkeypatch.setattr(test_ihp_toolchain, "TOP", "tt_um_wafersmith_uart")
    projects, project = _ready(tmp_path, "ttihp-uart")
    await _accepted_build(projects, project)
    out = Path(project.root) / export_repository(project, projects)["path"]
    assert {"tt_um_wafersmith_uart.v", "uart_rx.v", "uart_tx.v", "uart_config.vh",
            "tt_um_wafersmith_uart.sdc"} <= {path.name for path in (out / "src").iterdir()}
    assert '"VERILOG_INCLUDE_DIRS": ["dir::."]' in text(out / "src/config.json")
    assert '"src" / "uart_config.vh"' in text(out / "test/test.py")
    assert "PROJECT_SOURCES = tt_um_wafersmith_uart.v uart_rx.v uart_tx.v" in text(
        out / "test/Makefile")


def test_the_inference_sample_says_why_it_needs_verilator() -> None:
    for file in ("README.md", "GUIDE.md"):
        page = re.sub(r"\s+", " ", text(folder("inference-mac") / file))
        assert "Icarus" in page and "cannot read the lists of numbers" in page, file
    assert "Simulate with Icarus" not in text(folder("inference-mac") / "GUIDE.md")
