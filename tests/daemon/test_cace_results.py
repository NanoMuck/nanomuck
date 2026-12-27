"""A CACE run that missed a limit, or stopped: what it says and which files it keeps.

The table and the folders are those of CACE 2.5.6, from a real comparator with 45 cases.
"""
from __future__ import annotations

import asyncio
import os
import subprocess
from pathlib import Path

import pytest
import yaml
from nanomuckd.adapters import cace
from nanomuckd.adapters.cace import (
    CaceAdapter,
    first_error,
    layout_folder_missing,
    missed_limits,
)
from nanomuckd.adapters.cace_table import case_table
from nanomuckd.adapters.drawn_values import PLAIN_LINE, PLAIN_SCRIPT, plain_values
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult
from nanomuckd.runtime.base import background_process_kwargs
from nanomuckd.sysinfo import MemoryInfo
from test_node_models import Tools, datasheet, ignore, run
from test_setup_scripts import BASH, needs_bash

SHEET = """name: comparator
PDK: sky130A
parameters:
  decision:
    spec:
      delay: {display: Delay, unit: ns, maximum: {value: 10}}
      current: {display: Supply current, unit: uA, maximum: {value: 1}}
    TOOL:
      ngspice: {template: decision.sch, format: ascii, suffix: .data, variables: [delay, current]}
"""
HEAD = """# CACE Summary for comparator

**netlist source**: rcx

| Parameter | Tool | Result | Min Limit | Min Value | Typ Target | Typ Value | Max Limit | Max Value | Status |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
"""  # noqa: E501
PASSED = "| Delay | ngspice | delay | \u200b | \u200b | \u200b | \u200b | 10 ns | 0.563 ns | Pass \u2705 |\n"  # noqa: E501
MISSED = "| Supply current | ngspice | current | \u200b | \u200b | \u200b | \u200b | 1 uA | 1.043 uA | Fail \u274c |\n"  # noqa: E501
CASES = [("tt", 27, "2e-10 4e-7"), ("fs", 125, "4e-10 1.043e-6"), ("ss", -40, "5e-10 3e-7")]


def results(run_dir: Path, table: str, said: str = "") -> None:
    """What CACE leaves in the folder of a run."""
    out = run_dir / "RUN_2026-12-24_18-25-45"
    for number, (corner, temperature, values) in enumerate(CASES):
        case = out / "parameters" / "decision" / f"run_{number:02}"
        case.mkdir(parents=True)
        (case / "conditions.yaml").write_text(
            f"N: {number}\nPDK: sky130A\ncorner: {corner}\ntemperature: '{temperature}'\n", "utf-8")
        (case / "decision_0.data").write_text(values, "utf-8")
        (case / "ngspice_stderr.out").write_text(said, "utf-8")
    (out / "summary.md").write_text(HEAD + table, encoding="utf-8")


class Cace(Tools):
    """CACE ends with ``code`` and leaves ``table``."""

    def __init__(self, code: int, table: str, said: str = "") -> None:
        super().__init__()
        self.code, self.table, self.said = code, table, said

    async def run(self, command, cwd, on_log, cancel, **others):
        if "cace" not in command:
            return await super().run(command, cwd, on_log, cancel, **others)
        results(Path(cwd) / command[command.index("--run-path") + 1], self.table, self.said)
        return ProcessResult(returncode=self.code)


def measure(folder: Path, tools: Cace) -> tuple[Job, str]:
    (folder / "sheet.yaml").write_text(SHEET.replace("TOOL", "tool"), encoding="utf-8")
    descriptor = {"name": "x", "characterization": {"datasheet": "sheet.yaml"}}
    project = ProjectInfo(name="x", root=str(folder), descriptorPath=str(folder / "x.nanomuck"),
                          descriptor=descriptor, sources=[])
    job = Job(id="run", kind="characterization", status="running", projectRoot=str(folder),
              projectName="x")

    async def nothing(*_: object) -> None:
        return None

    with pytest.raises(SimulationFailed) as failed:
        asyncio.run(CaceAdapter(tools, ProjectService()).run(
            job, project, asyncio.Event(), nothing, nothing))
    return job, str(failed.value)


def missed(run_dir: Path, sheet: Path) -> str:
    return missed_limits(run_dir, case_table(run_dir, sheet))


def test_a_missed_limit_names_the_value_the_limit_and_the_case(tmp_path: Path) -> None:
    job, said = measure(tmp_path, Cace(2, PASSED + MISSED))
    assert said == (
        "Every case ran. 1 value is outside its limits. Supply current: highest value 1.043 uA, "
        "limit at most 1 uA (corner fs, temperature 125). summary.md in the outputs has all "
        "values.")
    assert [artifact.name for artifact in job.artifacts[:2]] == ["summary.md", "cases.json"]
    assert sum(artifact.name == "decision_0.data" for artifact in job.artifacts) == 3


@pytest.mark.parametrize("odd", ["1e999 ns", "0.5.63 ns", "0.500ns"])
def test_a_number_that_nobody_can_read_costs_neither_the_run_nor_the_sentence(
        tmp_path: Path, odd: str) -> None:
    job, said = measure(tmp_path, Cace(2, PASSED.replace("0.563 ns", odd) + MISSED))
    assert said.startswith("Every case ran. 1 value is outside its limits. Supply current: highest "
                           "value 1.043 uA, limit at most 1 uA (corner fs, temperature 125).")
    assert [artifact.name for artifact in job.artifacts[:2]] == ["summary.md", "cases.json"]


def test_without_the_table_the_sentence_names_the_limit_but_no_case(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*_: object) -> None:
        raise ValueError
    monkeypatch.setattr(cace, "case_table", broken)
    job, said = measure(tmp_path, Cace(2, PASSED + MISSED))
    assert said == (
        "Every case ran. 1 value is outside its limits. Supply current: highest value 1.043 uA, "
        "limit at most 1 uA. summary.md in the outputs has all values.")
    assert job.artifacts[0].name == "summary.md"
    assert "cases.json" not in [artifact.name for artifact in job.artifacts]


def test_a_run_that_stopped_says_what_ngspice_said_first(tmp_path: Path) -> None:
    job, said = measure(tmp_path, Cace(1, PASSED, "Warning: m=xx\nUndefined parameter [expr]\n"))
    assert said.startswith("ngspice stopped in decision, run_00: Undefined parameter [expr]. "
                           "ngspice does not know the word expr in a formula.")
    assert said.endswith("ngspice_stderr.out in the outputs has all its messages.")
    assert job.artifacts[0].name == "ngspice_stderr.out"


def test_another_message_brings_no_advice_on_formulas(tmp_path: Path) -> None:
    results(tmp_path, PASSED, "Undefined parameter [wide]\n")
    found = first_error(tmp_path)
    assert found is not None and "SKY130" not in found[0] and "[wide]" in found[0]


def test_a_run_without_a_reason_keeps_the_old_sentence(tmp_path: Path) -> None:
    _, said = measure(tmp_path, Cace(3, PASSED))
    assert said == "CACE exited with code 3; inspect the run log."


@pytest.mark.parametrize("word", ["tool", "simulate"])
def test_older_sheets_name_the_case_too(tmp_path: Path, word: str) -> None:
    results(tmp_path, MISSED)
    sheet = tmp_path / "sheet.yaml"
    sheet.write_text(SHEET.replace("TOOL", word), encoding="utf-8")
    assert "(corner fs, temperature 125)" in missed(tmp_path, sheet)


@pytest.mark.parametrize("sheet", [
    "", "parameters: [", "parameters: {decision: {tool: magic_drc}}"])
def test_an_unreadable_sheet_costs_only_the_case(tmp_path: Path, sheet: str) -> None:
    results(tmp_path, MISSED)
    path = tmp_path / "sheet.yaml"
    path.write_text(sheet, encoding="utf-8")
    assert missed(tmp_path, path).endswith(
        "limit at most 1 uA. summary.md in the outputs has all values.")


def test_only_the_side_that_was_missed_is_named(tmp_path: Path) -> None:
    row = "| Gain | ngspice | gain | 40 dB | 38.5 dB | any | 41 dB | 60 dB | 44 dB | Fail |\n"
    results(tmp_path, row * 5)
    said = missed(tmp_path, tmp_path / "none.yaml")
    assert said.startswith("Every case ran. 5 values are outside their limits. Gain: lowest value "
                           "38.5 dB, limit at least 40 dB. ")
    assert said.count("Gain:") == 3 and "And 2 more." in said and "highest" not in said


def test_a_small_number_in_a_plain_unit_is_named_with_its_digits(tmp_path: Path) -> None:
    """CACE writes 0.000 A for it."""
    results(tmp_path, MISSED.replace("1 uA", "1e-06 A").replace("1.043 uA", "0.000 A"))
    sheet = tmp_path / "sheet.yaml"
    sheet.write_text(SHEET.replace("TOOL", "tool").replace("unit: uA", "unit: A"), "utf-8")
    assert "Supply current: highest value 1.04e-06 A, limit at most 1e-06 A (corner fs," in missed(
        tmp_path, sheet)


@pytest.mark.parametrize(("limit", "end", "measured", "said"), [
    ("1.0004", "maximum", "1.00045", "highest value 1.00045, limit at most 1.0004"),
    ("0.9995", "minimum", "0.99945", "lowest value 0.99945, limit at least 0.9995")])
def test_a_number_without_a_unit_keeps_its_digits(
        tmp_path: Path, limit: str, end: str, measured: str, said: str) -> None:
    """CACE rounds only a value with a unit."""
    cells = f"| {limit} | {measured} | | | | |" if end == "minimum" else (
        f"| | | | | {limit} | {measured} |")
    results(tmp_path, f"| Ratio | ngspice | delay {cells} Fail |\n")
    for case, number in zip(sorted(tmp_path.rglob("*.data")), ("1", measured, "1.0"), strict=True):
        case.write_text(f"{number} 1", "utf-8")
    sheet = tmp_path / "sheet.yaml"
    sheet.write_text(SHEET.replace("TOOL", "tool").replace(
        "unit: ns, maximum: {value: 10}", f"{end}: {{value: {limit}}}"), "utf-8")
    assert missed(tmp_path, sheet) == (
        f"Every case ran. 1 value is outside its limits. Ratio: {said} (corner fs, temperature "
        "125). summary.md in the outputs has all values.")


def test_the_sentence_counts_only_what_was_missed(tmp_path: Path) -> None:
    """How many values there are, and which of them are not checked or unclear, says the table."""
    sheet = tmp_path / "sheet.yaml"
    for value, delay, verdict in (("10", "5e-10", "inside"), ("10", "nan", "unclear"),
                                  ("10, fail: false", "12e-9", "unchecked")):
        run_dir = tmp_path / verdict
        results(run_dir, PASSED + MISSED)
        next(run_dir.rglob("*.data")).write_text(f"{delay} 4e-7", "utf-8")
        sheet.write_text(SHEET.replace("TOOL", "tool").replace(
            "{value: 10}", f"{{value: {value}}}"), "utf-8")
        found = case_table(run_dir, sheet)
        assert found["values"][0]["verdict"] == verdict
        assert missed_limits(run_dir, found).startswith(
            "Every case ran. 1 value is outside its limits. Supply current: highest value 1.043 uA")


def test_a_mean_is_not_called_the_highest_value(tmp_path: Path) -> None:
    """The highest one is 1.043e-06 A."""
    results(tmp_path, MISSED.replace("1 uA", "1e-07 A").replace("1.043 uA", "0.000 A"))
    sheet = tmp_path / "sheet.yaml"
    sheet.write_text(SHEET.replace("TOOL", "tool").replace(
        "unit: uA, maximum: {value: 1}",
        "unit: A, maximum: {value: 1e-7, calculation: average}"), "utf-8")
    assert missed(tmp_path, sheet) == (
        "Every case ran. 1 value is outside its limits. Supply current: value 5.81e-07 A, limit at "
        "most 1e-07 A. summary.md in the outputs has all values.")


def test_no_table_and_no_messages_say_nothing(tmp_path: Path) -> None:
    assert missed(tmp_path, tmp_path / "none.yaml") == ""
    assert first_error(tmp_path) is None


@pytest.mark.parametrize(("pdk", "lines_added"), [("sky130A", 1), ("ihp-sg13g2", 0)])
def test_only_sky130_drawings_get_their_formulas_made_plain(tmp_path: Path, pdk: str,
                                                            lines_added: int) -> None:
    run(CaceAdapter(Tools(), ProjectService()), datasheet(tmp_path, pdk))
    folder = tmp_path / ".wafersmith/runs/run/init"
    lines = (folder / ".spiceinit").read_text(encoding="utf-8").splitlines()
    assert lines.count(PLAIN_LINE) == lines_added < len(lines)  # the kit's own stay
    assert (folder / "plain_values.sh").is_file() == bool(lines_added)


@needs_bash
def test_each_case_reads_the_drawing_with_plain_formulas(tmp_path: Path) -> None:
    """What the line in the start-up file does, in the folder of one case."""
    assert BASH is not None
    drawn = ("** sch_path: /x/dut.sch\n.subckt dut a\nXM1 a a 0 0 sky130_fd_pr__nfet_01v8 W=2 nf=1 "
             "ad=expr('int((@nf + 1)/2) * @W / @nf * 0.29') as=expr( '2 * 0.29' )\n.ends\n")
    own = "* my own file\n.param x=expr('1')\n"
    netlist, case = tmp_path / "net list" / "schematic", tmp_path / "run" / "case 1"
    netlist.mkdir(parents=True)
    case.mkdir(parents=True)
    (netlist / "dut.spice").write_text(drawn, encoding="utf-8", newline="\n")
    (netlist / "own.spice").write_text(own, encoding="utf-8", newline="\n")
    bench = ('** sch_path: /x/tb.sch\n.include "../../net list/schematic/dut.spice"\n'
             ".INC ../../net\\ list/none.spice\n"
             '.include "../../net list/schematic/own.spice"\nR1 a 0 r=expr(\'2 * 1\')\n')
    (case / "tb.spice").write_text(bench, encoding="utf-8", newline="\n")
    environment = {**os.environ, "PATH": str(Path(BASH[0]).parent), "SCRIPT": PLAIN_SCRIPT}
    for _ in range(2):  # the next case finds it done
        subprocess.run([BASH[0], "-c", 'printf "%s" "$SCRIPT" | sh'], cwd=case, check=True,
                       env=environment, capture_output=True, **background_process_kwargs())
    assert (netlist / "dut.spice").read_text(encoding="utf-8") == plain_values(drawn)[0]
    assert (case / "tb.spice").read_text(encoding="utf-8") == plain_values(bench)[0]
    assert (netlist / "own.spice").read_text(encoding="utf-8") == own


# ----------------------------------------------------------------- several cases at the same time


FULL = "more do not fit into the free memory of this PC"


@pytest.mark.parametrize(("megabytes", "processors", "limit", "cases", "why"), [
    (300, 16, None, 1, FULL), (1000, 16, None, 2, FULL),
    (6000, 16, None, 8, "that is the most that NanoMuck starts"),
    (6000, 4, None, 2, "each takes two processors, and this PC has 4"),
    (6000, 1, None, 1, "each takes two processors, and this PC has 1"),
    (None, 16, None, 1, "the free memory could not be read"),
    (6000, 16, 2048, 4, "Linux may take only 2 GB of memory (memory= in .wslconfig)"),
    (6000, 16, 800, 1, "Linux may take only 0.78 GB of memory (memory= in .wslconfig)"),
    (1000, 16, 2000, 2, FULL)])
def test_as_many_cases_at_once_as_the_free_memory_holds(
        monkeypatch: pytest.MonkeyPatch, megabytes: int | None, processors: int,
        limit: int | None, cases: int, why: str) -> None:
    free = megabytes and megabytes * 1024**2
    monkeypatch.setattr(cace.SystemHost, "wslconfig_memory",
                        lambda _self: limit and limit * 1024**2)
    monkeypatch.setattr(cace, "read_memory", lambda: MemoryInfo(availableBytes=free))
    monkeypatch.setattr(cace.os, "cpu_count", lambda: processors)
    assert cace.cases_at_once() == (cases, why)


@pytest.mark.skipif(os.name != "nt", reason="only Windows shares its memory with WSL")
def test_without_a_limit_wsl_takes_half_of_the_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cace.SystemHost, "wslconfig_memory", lambda _self: None)
    monkeypatch.setattr(cace, "read_memory", lambda: MemoryInfo(
        totalBytes=4 * 1024**3, availableBytes=3 * 1024**3))
    monkeypatch.setattr(cace.os, "cpu_count", lambda: 16)
    assert cace.cases_at_once() == (4, "Linux may take only 2 GB of memory")


@pytest.mark.parametrize(("cases", "options", "told"), [
    (1, ["--sequential"], "The cases run one after the other: a test."),
    (3, ["--jobs", "3"], "Up to 3 cases run at the same time: a test.")])
def test_cace_is_told_how_many_cases_run_at_once(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cases: int, options: list[str],
        told: str) -> None:
    monkeypatch.setattr(cace, "cases_at_once", lambda: (cases, "a test"))
    tools = Tools()
    said: list[str] = []

    async def heard(line: str) -> None:
        said.append(line)

    info = datasheet(tmp_path, None)
    asyncio.run(CaceAdapter(tools, ProjectService()).run(
        Job(id="run", projectRoot=info.root, projectName="p"), info, asyncio.Event(), ignore,
        heard))
    command = tools.commands[-1]
    assert command[command.index("--no-progress-bar") + 1:] == options
    assert any(line.startswith(told) for line in said)


@needs_bash
@pytest.mark.parametrize("place", ["shared", "not there"])
def test_a_case_waits_for_the_others_before_it_cleans_the_netlist(
        tmp_path: Path, place: str) -> None:
    """The lock is one file for all cases. Without a place for it the netlist is cleaned as well."""
    (tmp_path / "shared").mkdir()
    tools = tmp_path / "tools"
    tools.mkdir()
    # Beside the bash of Git there is no flock. This one says that the lock file is open, and when.
    (tools / "flock").write_text(
        '#!/bin/sh\n: >&9 && while read -r line; do echo "$line"; done <dut.spice >>../asked\n',
        encoding="utf-8", newline="\n")
    case = tmp_path / "run_0"
    case.mkdir()
    drawn = "** sch_path: x.sch\nXM1 d g s b n ad=expr('1 + 1') nf=1\n"
    (case / "dut.spice").write_text(drawn, "utf-8", newline="\n")
    environment = {**os.environ, "SCRIPT": PLAIN_SCRIPT, "TMPDIR": f"../{place}",
                   "PATH": os.pathsep.join([str(tools), str(Path(BASH[0]).parent)])}
    subprocess.run([BASH[0], "-c", 'printf "%s" "$SCRIPT" | sh'], cwd=case, check=True,
                   env=environment, capture_output=True, **background_process_kwargs())
    assert (case / "dut.spice").read_text("utf-8") == drawn.replace("expr('1 + 1')", "'1 + 1'")
    locks = [one.name for one in (tmp_path / "shared").iterdir()]
    assert locks == (["nanomuck-plain-values.lock"] if place == "shared" else [])
    asked = tmp_path / "asked"  # it is asked for the lock before the first change
    assert (asked.read_text("utf-8") if asked.exists() else "") == (
        drawn if place == "shared" else "")


# ----------------------------------------------------------------- the layout in place of a drawing


SHEET_WITH_PATHS = """name: comparator
PDK: sky130A
paths:
  root: ..
  schematic: schematic
  netlist: netlist
"""


class OfLayout(Tools):
    """CACE that writes ``made`` into the project, and ends with ``code``."""

    def __init__(self, code: int = 0, made: str | None = None) -> None:
        super().__init__()
        self.code, self.made = code, made

    async def run(self, command, cwd, on_log, cancel, **others):
        if "cace" not in command:
            return await super().run(command, cwd, on_log, cancel, **others)
        if self.made:
            place = Path(cwd) / self.made
            place.parent.mkdir(exist_ok=True)
            place.write_bytes(b"gds")
        return ProcessResult(returncode=self.code)


def of_layout(folder: Path, tools: OfLayout, *, source: str = "rcx", more: str = "",
              ) -> tuple[list[str], SimulationFailed | None]:
    """The log of a run after the layout, and how it stopped."""
    (folder / "cace").mkdir(exist_ok=True)
    (folder / "cace/sheet.yaml").write_text(SHEET_WITH_PATHS + more, encoding="utf-8")
    project = ProjectInfo(
        name="x", root=str(folder), descriptorPath=str(folder / "x.nanomuck"), sources=[],
        descriptor={"name": "x", "layout": {"source": "layout/comparator.mag"},
                    "characterization": {"datasheet": "cace/sheet.yaml", "source": source}})
    said: list[str] = []

    async def heard(line: str) -> None:
        said.append(line)

    try:
        asyncio.run(CaceAdapter(tools, ProjectService()).run(
            Job(id="run", projectRoot=str(folder), projectName="x"), project, asyncio.Event(),
            ignore, heard))
    except SimulationFailed as error:
        return said, error
    return said, None


@pytest.mark.parametrize(("source", "words"), [
    ("schematic", "the drawing (schematic)."),
    ("layout", "the layout without the effect of its wires (layout)."),
    ("pex", "the layout with the capacitance of its wires (pex)."),
    ("rcx", "the layout with the capacitance and the resistance of its wires (rcx).")])
def test_the_log_says_in_words_what_is_measured(tmp_path: Path, source: str, words: str) -> None:
    said, _ = of_layout(tmp_path, OfLayout(), source=source, more="  magic: layout\n")
    assert f"This run measures {words}" in said


def test_the_line_about_the_layout_that_the_sheet_lacks_is_offered(tmp_path: Path) -> None:
    said, stopped = of_layout(tmp_path, OfLayout(code=1))
    line = ('Add the line "  magic: layout" under paths: in cace/sheet.yaml, with the same spaces '
            "in front as the lines there.")
    assert any(line in entry for entry in said)
    assert str(stopped) == ("cace/sheet.yaml, line 3: The data sheet does not say in which folder "
                            "the Magic layout is. (CACE exited with code 1)")
    assert stopped.reason.hint == line


@pytest.mark.parametrize("sheet", [
    "name: amp\npaths:\n  root: ..\n  schematic: schematic\n",
    "name: amp\npaths:\n    root: ..\n    schematic: schematic\nparameters: {}\n",
    "name: amp\npaths:   # where the files are\n\n  # the project\n   root: ..\n",
    "paths:\n\n\n        root: ..\n",
])
def test_the_offered_line_can_be_read_in_the_sheet(tmp_path: Path, sheet: str) -> None:
    project = ProjectInfo(name="x", root=str(tmp_path), descriptorPath=str(tmp_path / "x.nanomuck"),
                          sources=[], descriptor={"name": "x", "layout": {"source": "lay/a.mag"}})
    place = tmp_path / "cace" / "amp.yaml"
    place.parent.mkdir()
    place.write_text(sheet, encoding="utf-8")
    line = layout_folder_missing(project, place).hint.split('"')[1]
    rows = sheet.splitlines()
    at = max(number for number, row in enumerate(rows, 1) if row.strip().startswith("root:"))
    text = "\n".join([*rows[:at], line, *rows[at:]])
    assert yaml.safe_load(text)["paths"]["magic"] == "lay"
    place.write_text(text, encoding="utf-8")
    assert layout_folder_missing(project, place) is None


def test_a_sheet_with_all_paths_in_one_line_gets_no_line_to_add(tmp_path: Path) -> None:
    project = ProjectInfo(name="x", root=str(tmp_path), descriptorPath=str(tmp_path / "x.nanomuck"),
                          sources=[], descriptor={"name": "x"})
    place = tmp_path / "amp.yaml"
    place.write_text("name: amp\npaths: {root: ., schematic: schematic}\n", encoding="utf-8")
    assert layout_folder_missing(project, place).hint == (
        'Add "magic: layout" to paths: in amp.yaml.')


@pytest.mark.parametrize(("source", "more"), [
    ("schematic", ""), ("rcx", "  magic: layout\n"), ("rcx", "  layout: gds\n"), ("rcx", "a: [")])
def test_a_sheet_that_needs_no_such_line_hears_nothing_of_it(
        tmp_path: Path, source: str, more: str) -> None:
    said, stopped = of_layout(tmp_path, OfLayout(code=1), source=source, more=more)
    assert str(stopped) == "CACE exited with code 1; inspect the run log."
    assert not any("magic:" in entry for entry in said)


def test_a_new_folder_of_cace_in_the_project_is_named(tmp_path: Path) -> None:
    made = "gds/comparator.gds.gz"
    said, _ = of_layout(tmp_path, OfLayout(made=made), more="  magic: layout\n")
    told = [entry for entry in said if "gds" in entry]
    assert told == ["CACE made the folder gds in your project. It holds comparator.gds.gz, which "
                    "it wrote from the Magic layout. Delete it if you like: a run after the layout "
                    "makes it again."]
    said, _ = of_layout(tmp_path, OfLayout(made=made), more="  magic: layout\n")
    assert not any("gds" in entry for entry in said)  # it was there before
