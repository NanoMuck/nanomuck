"""The layout check of a GF180MCU drawing with bipolar transistors: Magic's two mistakes there."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from nanomuckd.adapters import (
    LayoutVerificationAdapter,
    PostLayoutAdapter,
    RcTransientAdapter,
    pnp_size,
)
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.chip.magic_review import WELL_RULE, read_report
from nanomuckd.runtime import ProcessResult
from test_layout import GF180, SKY130, FakeLayoutRuntime, node_project, run, verify

FIRST = "pnp_10p00x00p42"  # the name that Magic writes for every size


def extraction(width: float, length: float, *, devices: int = 1, scale: str = "0.5") -> str:
    """What Magic 8.3.623 wrote for the kit's 5 x 5 um transistor, with another emitter."""
    unit = float(scale) / 100
    area = round(width * length / unit**2) * devices
    edge = round(2 * (width + length) / unit) * devices
    pair, none = f"{area} {edge}", "0 0 "
    device = f'device msubckt {FIRST} -680 -680 -679 -679 "E" "B" 0 0 "C" 0 0\n'
    return (
        "timestamp 1766790402\nversion 8.3\ntech gf180mcuD\nstyle ngspice()\n"
        f"scale 1000 1 {scale}\nresistclasses 1000000 3250000 6300 7000 6300 7000 90 90 90\n"
        "parameters :pnp m=1\n"
        f'node "E" 7 0 -500 -500 pdif {none * 3}{pair} {none * 2}{pair} {none}\n'
        f'node "B" 356 3886.57 -680 -680 pnp {none * 2}407232 9696 {none * 3}407232 9696 {none}\n'
        f'substrate "C" 0 0 -796 -796 ppd {none * 3}506688 12064 {none * 2}506688 12064 {none}\n'
        f'cap "E" "B" 3000.89\n{device * devices}')


def cells(folder: Path, **sizes: tuple[float, float]) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    for cell, size in sizes.items():
        (folder / f"{cell}.ext").write_text(extraction(*size), encoding="utf-8")
    return folder


# ---------------------------------------------------------------------- the size gives the name


@pytest.mark.parametrize(("name", "size"), pnp_size.SIZES.items())
@pytest.mark.parametrize("scale", ["0.5", "5"])
def test_the_emitter_size_gives_the_name(
        tmp_path: Path, name: str, size: tuple[float, float], scale: str) -> None:
    (tmp_path / "part.ext").write_text(extraction(*size, scale=scale), encoding="utf-8")
    (tmp_path / "wires.ext").write_text('scale 1000 1 0.5\nnode "a" 0 0 0 0 m1 5 5\n')
    assert pnp_size.names(tmp_path) == {"part": name}
    # Four transistors in one cell with one wire on their emitters: Magic writes the sum.
    (tmp_path / "part.ext").write_text(extraction(*size, scale=scale, devices=4))
    assert pnp_size.names(tmp_path) == {"part": name}


def test_an_unknown_size_is_refused(tmp_path: Path) -> None:
    with pytest.raises(SimulationFailed) as refused:
        pnp_size.names(cells(tmp_path, pnp1=(6, 6)))
    assert str(refused.value) == (
        "The PNP in the cell pnp1 has an emitter of 6 x 6 um. The kit has 10 x 10, 5 x 5, "
        "10 x 0.42 and 5 x 0.42 um. Place one of these from the kit.")
    (tmp_path / "pnp1.ext").write_text(extraction(5, 5).replace('node "E"', 'node "F"'))
    with pytest.raises(SimulationFailed, match="could not measure the PNP in the cell pnp1"):
        pnp_size.names(tmp_path)


def test_two_sizes_in_one_cell_are_refused(tmp_path: Path) -> None:
    other = extraction(10, 10).replace('"E"', '"E2"').splitlines()[7:]
    (tmp_path / "pair.ext").write_text(extraction(5, 5) + "\n".join(other), encoding="utf-8")
    with pytest.raises(SimulationFailed, match="The cell pair has PNP transistors of two sizes"):
        pnp_size.names(tmp_path)


NETLIST = f""".subckt small E C B m=1
X0 C B E {FIRST}
.ends

.subckt large E C B m=1
X0 C B E
+ {FIRST}
C0 E B 3f
.ends

.subckt top a vss {FIRST}
XQ[0|0] a vss vss small m=1
XQ[1|0] a vss vss large m=1
.ends
"""


def test_only_the_cell_with_the_transistor_is_corrected() -> None:
    named = {"small": "pnp_05p00x05p00", "large": "pnp_10p00x10p00"}
    corrected = pnp_size.renamed(NETLIST, named)
    assert corrected == NETLIST.replace(
        f"X0 C B E {FIRST}", "X0 C B E pnp_05p00x05p00").replace(
        f"+ {FIRST}", "+ pnp_10p00x10p00")
    assert pnp_size.renamed(corrected, named) == corrected
    with pytest.raises(SimulationFailed, match="PNP in the cell gone is not in the netlist"):
        pnp_size.renamed(NETLIST, {"gone": "pnp_05p00x05p00"})


# ----------------------------------------------------------------------- the layout check with it


class PnpRuntime(FakeLayoutRuntime):
    """Magic with 5 places for one PNP, and a KLayout that measures the wells."""

    listed = 5
    places = 5  # in the report of the places
    total = 5
    rule = WELL_RULE
    covered = [True] * 5
    kinds = {"q1": (5.0, 5.0)}
    measured = 0

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        words = dict(word.split("=", 1) for word in command if "=" in word)
        if "boxes" in words:
            self.measured += 1
            asked = json.loads((cwd / words["boxes"]).read_text(encoding="utf-8"))["boxes"]
            assert asked == [[n, 0.0, n + 0.5, 1.0] for n in range(len(asked))]
            assert (cwd / words["input"]).read_bytes() == b"gds" and words["top"] == "inverter"
            (cwd / words["output"]).write_text(json.dumps({"covered": self.covered}))
            return ProcessResult(returncode=0, cancelled=False)
        done = await super().run(command, cwd, on_output, cancel)
        run_dir = (cwd / command[-1]).parent
        body = "".join(f".subckt {cell} E C B\nX0 C B E {FIRST}\n.ends\n" for cell in self.kinds)
        if command[-1].endswith("verify.tcl"):
            cells(run_dir / "extfiles", **self.kinds)
            for name in ("extracted.spice", "parasitic.spice"):
                (run_dir / name).write_text((run_dir / name).read_text() + body)
            if self.listed:
                (run_dir / "magic-drc.rpt").write_text(f"{self.rule}\n" + "".join(
                    f" {n:.3f}um 0.000um {n + .5:.3f}um 1.000um\n" for n in range(self.places)))
                await on_output(f"SB_DRC_COUNT={self.total}")
                await on_output(f"SB_DRC_RULE={self.listed} {self.rule}")
        elif command[-1].endswith("rc_extract.tcl"):
            netlist = run_dir / "rc.spice"
            netlist.write_text(re.sub(
                r"(?m)^(\.subckt inverter.*)$", rf"\1\nX9 C B E {FIRST}", netlist.read_text()))
        return done


async def test_a_proven_false_alarm_does_not_count(tmp_path: Path) -> None:
    runtime = PnpRuntime()
    job = await verify(tmp_path, runtime, GF180)
    assert job.status == "succeeded", job.error
    run_dir = Path(job.projectRoot) / ".wafersmith" / "runs" / job.id
    found = json.loads((run_dir / "drc.json").read_text(encoding="utf-8"))
    assert found["violations"] == 0
    assert found["magic"] == {"violations": 0, "findings": [], "notFaults": 5}
    assert any("known mistake in Magic's rule file" in line for line in job.logs)
    assert "magic-drc.rpt" in {artifact.name for artifact in job.artifacts}
    for name in ("extracted.spice", "parasitic.spice"):
        assert "X0 C B E pnp_05p00x05p00\n" in (run_dir / name).read_text(encoding="utf-8")
    assert [line for line in job.logs if "pnp_05p00x05p00" in line] == [
        "[nanomuck] The PNP in the cell q1 is pnp_05p00x05p00: its emitter measures 5 x 5 um. "
        "Magic wrote pnp_10p00x00p42, one name for all sizes."]


@pytest.mark.parametrize(("change", "words", "measured"), [
    # One place without a well under it is a real finding.
    ({"covered": [True, True, False, True, True]}, "Magic found 1 DRC violation(s)", 1),
    ({"covered": [True] * 4}, "Magic found 5 DRC violation(s)", 1),
    ({"covered": None}, "Magic found 5 DRC violation(s)", 1),
    ({"rule": "Metal1 spacing < 0.23um (M1.2a)"}, "Magic found 5 DRC violation(s)", 0),
    # Magic counts more places than it lists: nobody has judged the others.
    ({"total": 6}, "Magic found 6 DRC violation(s)", 0),
    ({"total": 6, "rule": "Metal1 spacing < 0.23um (M1.2a)"}, "Magic found 6 DRC violation(s)", 0),
    ({"places": 4}, "Magic found 5 DRC violation(s)", 0),
    ({"places": 0}, "Magic found 5 DRC violation(s)", 0),
    ({"foundry_items": "<item><category>m1.1</category><cell>inverter</cell>"
                       "<values><value>polygon: (0,0;0,1;1,1)</value></values></item>"},
     "Magic found 5 DRC violation(s)", 0),
])
async def test_without_a_proof_every_finding_counts(
        tmp_path: Path, change: dict, words: str, measured: int) -> None:
    runtime = PnpRuntime()
    for name, value in change.items():
        setattr(runtime, name, value)
    job = await verify(tmp_path, runtime, GF180)
    assert job.status == "failed" and words in (job.error or "")
    assert runtime.measured == measured
    unlisted = "rule" not in change and ("total" in change or "places" in change)
    unjudged = "foundry_items" in change or change.get("covered", 0) in (None, [True] * 4)
    assert ("missing N-well" in job.error) == (unjudged or unlisted)
    assert ("Magic did not list the place of every finding" in job.error) == unlisted
    assert "Run the check again" in job.error or not unlisted


async def test_a_measurement_that_does_not_run_is_no_proof(tmp_path: Path) -> None:
    class NoKlayout(PnpRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if any(word.startswith("boxes=") for word in command):
                raise OSError("wsl.exe did not start")
            return await super().run(command, cwd, on_output, cancel)

    job = await verify(tmp_path, NoKlayout(), GF180)
    assert job.status == "failed"
    assert "Magic found 5 DRC violation(s)" in job.error and "Run the check again" in job.error


def magic_script(job) -> str:
    return (Path(job.projectRoot) / ".wafersmith" / "runs" / job.id / "verify.tcl").read_text(
        encoding="utf-8")


async def test_only_gf180_gets_the_extra_lines(tmp_path: Path) -> None:
    script = magic_script(await verify(tmp_path / "sky", FakeLayoutRuntime(), SKY130))
    assert "magic-drc.rpt" not in script and "cif scale" not in script
    assert "magic-drc.rpt" in magic_script(
        await verify(tmp_path / "gf", FakeLayoutRuntime(), GF180))


async def test_the_places_are_written_in_micrometres(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The script itself, with a Magic that answers in its own units (1 unit = 0.005 um here)."""
    tkinter = pytest.importorskip("tkinter")
    job = await verify(tmp_path, FakeLayoutRuntime(), GF180)
    script = magic_script(job)
    monkeypatch.chdir(job.projectRoot)
    tcl = tkinter.Tcl()
    tcl.eval("""
        proc unknown args {}
        foreach name {load extract gds quit puts_log} {proc $name args {}}
        rename puts tcl_puts
        proc puts args {
            if {[lindex $args 0] eq "stdout"} {lappend ::said [lindex $args 1]
            } else {tcl_puts {*}$args}}
        proc cif args {if {$args eq "scale out"} {return 0.005}}
        proc drc args {
            if {$args eq "list count total"} {return 3}
            if {$args eq "listall why"} {
                return {{P-diffusion and N-ohmic must be over N-well or deep N-well}
                        {{-500 -500 500 500} {100 200 301 400}}
                        {Metal1 [x] $y spacing < 0.23um (M1.2a)} {{0 0 46 46}}}}}""")
    tcl.eval(script)
    assert tcl.splitlist(tcl.getvar("said")) == (
        "SB_DRC_COUNT=3", f"SB_DRC_RULE=2 {WELL_RULE}",
        "SB_DRC_RULE=1 Metal1 [x] $y spacing < 0.23um (M1.2a)")
    found = read_report(Path(job.projectRoot) / ".wafersmith" / "runs" / job.id / "magic-drc.rpt")
    assert [(finding.rule, finding.box) for finding in found] == [
        (WELL_RULE, (-2.5, -2.5, 2.5, 2.5)), (WELL_RULE, (0.5, 1.0, 1.505, 2.0)),
        ("Metal1 [x] $y spacing < 0.23um (M1.2a)", (0.0, 0.0, 0.23, 0.23))]


# ------------------------------------------------------------------------ the runs after the layout


async def test_the_runs_after_the_layout_get_the_measured_name(tmp_path: Path) -> None:
    runtime = PnpRuntime()
    runtime.waveform = "0 0 3.3\n2e-8 3.3 0\n"
    projects, project = node_project(tmp_path, GF180)
    project.descriptor["layout"]["postLayout"].pop("checks", None)
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded", checked.error
    _, job = await run(PostLayoutAdapter, runtime, projects, project, layouts)
    assert job.status == "succeeded", job.error
    _, job = await run(RcTransientAdapter, runtime, projects, project, layouts)
    assert job.status == "succeeded", job.error
    netlist = Path(project.root) / ".wafersmith" / "runs" / job.id / "rc.spice"
    assert "X9 C B E pnp_05p00x05p00\n" in netlist.read_text(encoding="utf-8")


async def test_rc_transient_refuses_transistors_that_it_cannot_tell_apart(tmp_path: Path) -> None:
    runtime = PnpRuntime()
    runtime.kinds = {"q1": (5.0, 5.0), "q2": (10.0, 10.0)}
    projects, project = node_project(tmp_path, GF180)
    layouts, checked = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert checked.status == "succeeded", checked.error
    _, job = await run(RcTransientAdapter, runtime, projects, project, layouts)
    assert job.status == "failed"
    assert "PNP transistors of two sizes" in job.error and "C transient" in job.error
