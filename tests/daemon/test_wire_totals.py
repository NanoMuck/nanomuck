"""The capacitance of the wires after Magic's resistance step.

The lines are those of Magic 8.3 for one output of a comparator in SKY130, shortened."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from nanomuckd.adapters.layout import LayoutVerificationAdapter
from nanomuckd.adapters.rc_transient import RcTransientAdapter
from nanomuckd.adapters.wire_totals import Totals, ground_of, said, with_right_sums
from nanomuckd.events import EventHub
from nanomuckd.jobs.manager import JobManager
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectService
from test_layout import FakeLayoutRuntime

PIECES = """.subckt strongarm outp outn vdd vss
X0 M_TAIL.S1 clk.t0 outn.t0 vss.t2 sky130_fd_pr__nfet_01v8 ad=0.29 pd=2.58 w=1 l=0.15
R41 outn.n2 outn.t6 557.364
R42 outn.t6 outn 547.24
R43 vss vss.n0 1.5
C1 outn vdd 1.80069f
C39 outn vss 2.09669f
C104 outn.t6 vss 0.08124f
C111 outn.n2 vss.n0 0.59828f
C120 lone vss 0.5f
.ends
"""
PLAIN = """.subckt strongarm outp outn vdd vss
C1 outn vdd 1.80069f
C39 outn vss 0.91349f
.ends
"""


def fF(text: str, name: str) -> float:  # noqa: N802
    (line,) = [line for line in text.splitlines() if line.startswith(name + " ")]
    return float(line.split()[3].removesuffix("f"))


def test_the_pieces_of_a_wire_add_up_to_what_the_whole_wire_has() -> None:
    sums = with_right_sums(PIECES, PLAIN, "vss")
    text = sums.netlist
    parts = [fF(text, name) for name in ("C39", "C104", "C111")]
    assert sum(parts) == pytest.approx(0.91349, abs=1e-4)
    assert parts[1] / parts[0] == pytest.approx(0.08124 / 2.09669, rel=1e-3)
    assert (sums.magic, sums.used) == pytest.approx((3.27621, 1.41349), abs=1e-4)
    assert (sums.put_back, sums.kept) == (0, ["lone"])


def test_what_is_not_to_the_silicon_or_not_known_stays() -> None:
    text = with_right_sums(PIECES, PLAIN, "vss").netlist
    before, after = PIECES.splitlines(), text.splitlines()
    changed = [old.split()[0] for old, new in zip(before, after, strict=True) if old != new]
    assert changed == ["C39", "C104", "C111"]


def test_two_wires_that_the_resistance_joins_stay() -> None:
    joined = PIECES.replace("R42 outn.t6 outn 547.24", "R42 outn.t6 outn 547.24\nR9 outn outp 1")
    plain = PLAIN.replace(".ends", "C40 outp vss 1.03299f\n.ends")
    sums = with_right_sums(joined, plain, "vss")
    assert sums.netlist == joined and sums.kept == ["lone", "outn"]


@pytest.mark.parametrize(("value", "written"), [("2.09669f", 2.09669), ("0.00209669p", 2.09669),
                                                ("2096.69a", 2.09669), ("2.09669e-15", 2.09669)])
def test_every_unit_of_magic_is_read(value: str, written: float) -> None:
    sums = with_right_sums(PIECES.replace("2.09669f", value), PLAIN, "vss")
    text = sums.netlist
    assert sums.magic == pytest.approx(written + 0.08124 + 0.59828 + 0.5, abs=1e-4)
    assert fF(text, "C39") == pytest.approx(0.91349 * 2.09669 / 2.77621, abs=1e-4)


# A wire without a label, of a comparator in GF180MCU that was drawn by hand (Magic 8.3.660).
UNNAMED = """.subckt comparator higher clk vdd vss
X2 a_2166_10318.t1 higher.t4 a_1938_7998.t1 vdd.t20 pfet_06v0 w=5u l=0.7u
X7 vdd.t1 clk a_2166_10318.t0 vdd.t0 pfet_06v0 w=5u l=0.7u
R1 higher higher.t4 11
R2 vdd vdd.t0 2
R3 vdd vdd.t1 2
R4 vdd vdd.t20 2
R230 a_1938_7998.t1 a_1938_7998.n0 11.1915
R267 a_2166_10318.t0 a_2166_10318.t1 11.1915
C15 a_2166_10318.t1 vss 1.13589f
C16 a_2166_10318.t0 vss 1.13589f
C17 a_1938_7998.n0 vss 3f
C18 a_1938_7998.t1 vss 1f
.ends
"""
UNNAMED_PLAIN = """.subckt comparator higher clk vdd vss
X0 a_2166_10318# higher a_1938_7998# vdd pfet_06v0 w=5u l=0.7u
C0 vdd a_2166_10318# 1.75122f
C1 a_1938_7998# a_2166_10318# 0.308898f
C2 clk a_2166_10318# 0.0127f
C3 a_9_9# a_2166_10318# 0.5f
C4 higher a_2166_10318# 0.0004f
C5 a_2166_10318# vss 0.0984911f
C6 a_1938_7998# vss 2f
.ends
"""


def values(netlist: str) -> list[tuple[str, str, float]]:
    return [(words[1], words[2], round(float(words[3].removesuffix("f")), 6))
            for words in map(str.split, netlist.splitlines()) if words[0].startswith("CNM")]


def test_a_wire_without_a_label_has_its_sum_too() -> None:
    sums = with_right_sums(UNNAMED, UNNAMED_PLAIN, "vss")
    assert [fF(sums.netlist, name) for name in ("C15", "C16", "C17", "C18")] == pytest.approx(
        [0.0492456, 0.0492456, 1.5, 0.5], rel=1e-4)
    assert sums.kept == [] and sums.used == pytest.approx(2.0984911, rel=1e-4)


def test_what_magic_left_out_between_the_wires_is_put_back() -> None:
    """Shared among the pieces; nothing at a wire that is not there, nor below the limit."""
    sums = with_right_sums(UNNAMED, UNNAMED_PLAIN, "vss")
    assert values(sums.netlist) == [
        ("a_2166_10318.t0", "vdd", 0.87561), ("a_2166_10318.t1", "vdd", 0.87561),
        ("a_1938_7998.n0", "a_2166_10318.t0", 0.23167),
        ("a_1938_7998.t1", "a_2166_10318.t0", 0.077225),
        ("a_2166_10318.t0", "clk", 0.00635), ("a_2166_10318.t1", "clk", 0.00635)]
    assert sums.put_back == pytest.approx(1.75122 + 0.308898 + 0.0127)
    lines = sums.netlist.splitlines()
    assert lines[-1] == ".ends" and len({line.split()[0] for line in lines}) == len(lines)


def test_a_wire_that_sees_no_silicon_loses_what_magic_gave_it() -> None:
    plain = UNNAMED_PLAIN.replace("C5 a_2166_10318# vss 0.0984911f\n", "")
    sums = with_right_sums(UNNAMED, plain, "vss")
    assert fF(sums.netlist, "C15") == 0 and sums.kept == []


def test_the_other_end_goes_to_the_largest_piece() -> None:
    """a_1938_7998 has 3 fF in one piece and 1 fF in the other."""
    plain = UNNAMED_PLAIN.replace("C2 clk a_2166_10318# 0.0127f\n", "")
    netlist = UNNAMED.replace("C16 a_2166_10318.t0 vss 1.13589f\n", "").replace(
        "C15 a_2166_10318.t1 vss 1.13589f\n", "C15 a_2166_10318.t1 vss 1.13589f\n"
        "C16 a_2166_10318.t0 vss 0.5f\nC19 a_2166_10318.t2 vss 0.2f\n"
        "R268 a_2166_10318.t0 a_2166_10318.t2 3\n")
    between = [line for line in values(with_right_sums(netlist, plain, "vss").netlist)
               if "a_1938" in line[0] + line[1]]
    assert len(between) == 3 and {line[1] for line in between} == {"a_1938_7998.n0"}


def test_a_cut_wire_without_capacitance_to_the_silicon_gets_it_at_one_piece() -> None:
    netlist = "".join(line for line in UNNAMED.splitlines(True)
                      if not line.startswith(("C15", "C16")))
    added = values(with_right_sums(netlist, UNNAMED_PLAIN, "vss").netlist)
    assert ("a_2166_10318.t0", "vdd", 1.7512) in [
        (a, b, value) if a.startswith("a_") else (b, a, value) for a, b, value in added]


def test_a_resistor_that_is_a_part_joins_no_wires() -> None:
    part = "R900 outn vss sky130_fd_pr__res_generic_m1 w=1 l=2\n.ends"
    sums = with_right_sums(PIECES.replace(".ends", part), PLAIN.replace(".ends", part), "vss")
    assert sums.netlist == with_right_sums(PIECES, PLAIN, "vss").netlist.replace(".ends", part)


def test_the_silicon_may_have_no_label() -> None:
    renamed = [text.replace("vss", "a_n9_n9#") for text in (PIECES, PLAIN)]
    sums = with_right_sums(*renamed, "a_n9_n9#")
    assert (sums.magic, sums.used) == pytest.approx((3.27621, 1.41349), abs=1e-4)
    assert with_right_sums(PIECES, PLAIN, "vss#").used == pytest.approx(1.41349, abs=1e-4)


def test_the_log_says_what_was_corrected_and_what_was_not() -> None:
    assert said(Totals("", magic=10, used=10)) == []
    first, second, where, last = said(Totals(
        "", magic=12345.6, used=75.16, changed=12270, put_back=15.09, kept=["a", "b", "c", "d"]))
    assert "12.35 pF" in first and "75.16 fF" in first
    assert "counts a wire with a name twice" in first and "each wire that it could check" in first
    assert "15.09 fF between two wires when one of them has no name" in second
    assert "rc-magic.spice" in where
    assert "4 wire(s)" in last and "a, b, c and others" in last and "may be wrong" in last
    assert "label" not in last  # these have one
    assert "A label on such a wire" in said(Totals("", kept=["x1/a_12_n34.n0"]))[-1]
    # One wire up and another down: the sum of all says nothing about it.
    assert "each wire the value" in said(Totals("", magic=10, used=10, changed=4))[0]


def test_the_name_of_the_silicon_comes_from_magic() -> None:
    assert ground_of('node "a" 1 2\nsubstrate "vss" 0 0 386 -254 m2 0 0\n') == "vss"
    assert ground_of('substrate "VSUBS!" 0 0 1 2 space 0\n') == "VSUBS"
    assert ground_of('node "a" 1 2\n') is None


async def _runs(tmp_path: Path, compare: bool = True) -> tuple[JobManager, ProjectInfo]:
    class Magic(FakeLayoutRuntime):
        async def run(self, command, cwd, on_output, cancel):
            result = await super().run(command, cwd, on_output, cancel)
            if command[-1].endswith("rc_extract.tcl"):
                folder = (cwd / command[-1]).parent
                script = (cwd / command[-1]).read_text()
                assert script.index("wires.spice") < script.index("extresist on")
                (folder / "extfiles").mkdir(exist_ok=True)
                (folder / "extfiles" / "sky130_inv.ext").write_text('substrate "VGND" 0 0 0 0\n')
                if compare:
                    (folder / "wires.spice").write_text(
                        ".subckt sky130_inv A Y\nC0 Y VGND 0.1f\n.ends\n")
                (folder / "rc.spice").write_text(
                    ".subckt sky130_inv A Y\nR0 Y Y.t0 125\nC0 Y VGND 0.3f\n"
                    "C1 Y.t0 VGND 0.1f\n.ends\n")
            return result

    projects, runtime = ProjectService(), Magic()
    project = projects.create(str(tmp_path), "RC Lab", "sky130-inverter")
    events = EventHub()
    layouts = JobManager(LayoutVerificationAdapter(runtime, projects), events, projects,
                         job_prefix="layout", job_kind="layout_verification")
    assert (await _ended(layouts, project)).status == "succeeded"
    return JobManager(RcTransientAdapter(runtime, projects, layouts), events, projects,
                      job_prefix="rc", job_kind="rc_transient"), project


async def _ended(manager: JobManager, project: ProjectInfo) -> Job:
    job = await manager.create_simulation(project)
    for _ in range(200):
        if manager.get(job.id).status not in {"queued", "running"}:
            break
        await asyncio.sleep(0.01)
    return manager.get(job.id)


async def test_the_circuit_of_the_run_has_the_right_sums(tmp_path: Path) -> None:
    runs, project = await _runs(tmp_path)
    job = await _ended(runs, project)
    assert job.status == "succeeded"
    folder = Path(project.root) / ".wafersmith" / "runs" / job.id
    text = (folder / "rc.spice").read_text(encoding="utf-8")
    assert (fF(text, "C0"), fF(text, "C1")) == pytest.approx((0.075, 0.025))
    assert "0.3f" in (folder / "rc-magic.spice").read_text(encoding="utf-8")
    summary = json.loads((folder / "rc-summary.json").read_text(encoding="utf-8"))
    assert summary["capacitanceToSilicon"] == {
        "magicFf": 0.4, "usedFf": 0.1, "putBackFf": 0.0, "notChecked": []}
    assert "rc-magic.spice" in [artifact.name for artifact in job.artifacts]
    assert any("counts a wire with a name twice" in line for line in job.logs)


async def test_a_run_that_could_not_compare_the_wires_says_so(tmp_path: Path) -> None:
    runs, project = await _runs(tmp_path, compare=False)
    job = await _ended(runs, project)
    assert job.status == "succeeded"
    assert any("could not be compared" in line for line in job.logs)
    assert "rc-magic.spice" not in [artifact.name for artifact in job.artifacts]
