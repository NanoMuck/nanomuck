"""A finding inside a cell counts at every place of the cell, not only at the named one."""
from __future__ import annotations

import shutil
from pathlib import Path

import klayout.db as db
import klayout.rdb as rdb
import pytest
from nanomuckd.chip.drc_scope import Footprint, bucket_of_box, klayout_markers, place_note
from test_chip_flow import ChipRuntime, _run, pdk  # noqa: F401

PADS = [Footprint("pad1", "sky130_ef_io__x", 300, 0, 380, 200),
        Footprint("pad2", "sky130_ef_io__x", 400, 0, 480, 200)]


def checked(tmp_path: Path, *order: str, snapped: bool = False, final: bool = True,
            pads: tuple[int, ...] = (300, 400)) -> Path:
    """The marker file of a chip build whose faulty cell ``part`` stands inside a pad cell; the
    order in which the cells came into the chip decides which place KLayout names."""
    layout = db.Layout()
    top, pad, part = (layout.create_cell(name) for name in ("chip_top", "pad_cell", "part"))
    metal = layout.layer(69, 20)
    part.shapes(metal).insert(db.DBox(1, 2, 1.05, 4))
    pad.insert(db.DCellInstArray(part.cell_index(), db.DTrans(0, False, 20, 20)))
    places = {
        "pads": [db.DCellInstArray(pad.cell_index(), db.DTrans(0, False, x, 0))
                 for x in pads],
        "core": [db.DCellInstArray(part.cell_index(), db.DTrans(0, False, 600, 600))],
        "seam": [db.DCellInstArray(part.cell_index(), db.DTrans(0, False, 298.5, 50))],
        # Every place of the array but the last is inside the pad.
        "array": [db.DCellInstArray(part.cell_index(), db.DTrans(0, False, 310, 100),
                                    db.DVector(25, 0), db.DVector(0, 0), 4, 1)]}
    for name in order:
        for place in places[name]:
            top.insert(place)
    run = tmp_path / "run"
    (run / "68-klayout-drc" / "reports").mkdir(parents=True, exist_ok=True)
    (run / "final" / "gds").mkdir(parents=True, exist_ok=True)
    report, deep = rdb.ReportDatabase("drc"), db.DeepShapeStore()
    region = db.Region(top.begin_shapes_rec(metal), deep)
    report.top_cell_name = "chip_top"
    report.create_category("m2.1").scan_collection(
        report.create_cell("chip_top"), db.CplxTrans(layout.dbu),
        (region.snapped(7, 7) if snapped else region).width_check(140))
    markers = run / "68-klayout-drc" / "reports" / "drc.klayout.lyrdb"
    report.save(str(markers))
    if final:
        layout.write(str(run / "final" / "gds" / "chip_top.gds"))
    return markers


def buckets(markers: Path) -> set[str]:
    return {bucket_of_box(box, PADS) for _, _, box in klayout_markers(markers)}


@pytest.mark.parametrize("order", [("pads", "core"), ("core", "pads")])
def test_a_fault_of_the_core_is_not_a_fault_of_a_pad_cell(
        tmp_path: Path, order: tuple[str, ...]) -> None:
    markers = checked(tmp_path, *order)
    assert len(klayout_markers(markers)) == 1  # one finding stays one, whatever its places
    assert buckets(markers) == {"elsewhere"}


def test_a_cell_that_stands_only_in_pads_stays_a_fault_of_the_pad_cell(tmp_path: Path) -> None:
    markers = checked(tmp_path, "pads")
    (_, _, box), = klayout_markers(markers)
    assert bucket_of_box(box, PADS) == "pad_interior" and place_note(box, PADS) is None
    layout = tmp_path / "run" / "final" / "gds" / "chip_top.gds"
    layout.with_name("other.gds").write_bytes(b"no layout")  # the one with the name of the chip
    assert buckets(markers) == {"pad_interior"}


@pytest.mark.parametrize(("other", "bucket"), [("seam", "ring_seam"), ("array", "elsewhere")])
def test_every_place_of_the_cell_is_looked_at(tmp_path: Path, other: str, bucket: str) -> None:
    assert buckets(checked(tmp_path, "pads", other)) == {bucket}


def test_a_cell_that_the_check_made_variants_of_is_found_too(tmp_path: Path) -> None:
    markers = checked(tmp_path, "pads", "core", snapped=True)
    assert "<variant>" in markers.read_text(encoding="utf-8")
    assert "pad_interior" not in buckets(markers)


def test_without_the_places_a_finding_is_never_put_down_to_the_pad_cell(tmp_path: Path) -> None:
    markers = checked(tmp_path, "pads", final=False)
    layout = tmp_path / "run" / "final" / "gds" / "chip_top.gds"
    (_, _, box), = klayout_markers(markers)
    assert box == pytest.approx((321, 22, 321.05, 24))  # the place that KLayout names is kept
    assert bucket_of_box(box, PADS) == "elsewhere"
    assert "may stand in other places too" in (place_note(box, PADS) or "")
    layout.write_bytes(b"no layout")
    assert buckets(markers) == {"elsewhere"}
    other = db.Layout()  # a layout that does not have the cell
    other.create_cell("chip_top")
    other.write(str(layout))
    assert buckets(markers) == {"elsewhere"}
    other.create_cell("part")  # and one that has it, but not in the chip
    other.write(str(layout))
    assert buckets(markers) == {"elsewhere"}


def test_the_note_says_where_the_cell_stands(tmp_path: Path) -> None:
    (_, _, box), = klayout_markers(checked(tmp_path, "pads", "core"))
    assert place_note(box, PADS) == (
        "the cell part stands outside the pad cells too, such as at 600.000, 600.000 µm")


class SharedCellRuntime(ChipRuntime):
    """A build whose faulty cell stands inside the pad pad_clk and at ``order``."""

    def __init__(self, *order: str) -> None:
        super().__init__()
        self.order = order

    async def run(self, command, cwd, on_output, cancel):  # noqa: ANN001, ANN201
        result = await super().run(command, cwd, on_output, cancel)
        if command[0] == "librelane":
            run = cwd / "runs" / command[command.index("--run-tag") + 1]
            markers = checked(cwd / "made", *self.order, pads=(253,))
            layout = cwd / "made" / "run" / "final" / "gds" / "chip_top.gds"
            for made, place in ((markers, "68-klayout-drc/reports"), (layout, "final/gds")):
                (run / place).mkdir(parents=True, exist_ok=True)
                shutil.copyfile(made, run / place / made.name)
        return result


@pytest.mark.usefixtures("pdk")
async def test_a_build_with_a_fault_in_the_core_fails_also_when_a_pad_has_the_cell(
        tmp_path: Path) -> None:
    for name in ("pad", "both"):
        (tmp_path / name).mkdir()
    _, review = await _run(tmp_path / "pad", SharedCellRuntime("pads"))
    assert review.status == "succeeded", review.error
    assert any("KLayout DRC: 1 inside foundry pad cells" in line for line in review.logs)
    _, failed = await _run(tmp_path / "both", SharedCellRuntime("pads", "core"))
    assert failed.status == "failed" and "outside pad cells (m2.1 x1)" in failed.error


def test_a_marker_file_beside_the_run_needs_no_layout(tmp_path: Path) -> None:
    markers = checked(tmp_path, "pads", "core")
    fill = tmp_path / "wafersmith-fill-drc.lyrdb"
    fill.write_bytes(markers.read_bytes())
    (rule, _, box), = klayout_markers(fill)
    assert rule == "m2.1" and box == pytest.approx((321, 22, 321.05, 24))
