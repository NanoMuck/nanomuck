"""The metal filler keeps the distance that the foundry asks beside wide metal.

The pass is a part of the KLayout script that a chip build runs. Here KLayout's Python module
runs it on small layouts in the measures of SKY130."""

from __future__ import annotations

import klayout.db as db
import pytest
from nanomuckd.chip.finishing import FILL_LAYERS, FILL_SCRIPT, WIDE_METAL_PASS

MET2 = 69
# The corner of a supply pad of sky130_ef_io, metal 2, in nm. Shrunk and grown again by half of
# 3 um, its slanted edge makes a tip that stands 0.55 um out of the metal, to x = 607.06.
PAD_CORNER = [(600000, 198000), (600000, 206000), (606505, 206000), (606505, 203945),
              (605995, 203435), (605995, 198000)]
UNDER_THE_TIP = (606800, 204350, 607100, 204650)
ITS_NEIGHBOUR = (607300, 204350, 607600, 204650)


class Chip:
    """A chip with drawn metal and a filler cell of two tiles beside each other."""

    def __init__(self, layer: int = MET2) -> None:
        self.layer, self.layout = layer, db.Layout()
        self.layout.dbu = 0.001
        self.top = self.layout.create_cell("chip_top")
        self.pattern = self.layout.create_cell("chip_top_fill_pattern")
        self.top.insert(db.CellInstArray(self.pattern.cell_index(), db.Trans()))
        self.tiles = [self.layout.create_cell(f"chip_top_fill_pattern_{x}_0") for x in (0, 1)]
        # As the generator does: each tile has its own origin.
        self.origins = [db.Trans(0, 0), db.Trans(500000, 0)]
        for tile, origin in zip(self.tiles, self.origins, strict=True):
            self.pattern.insert(db.CellInstArray(tile.cell_index(), origin))
        self.drawing = self.layout.layer(layer, 20)
        self.fill = self.layout.layer(layer, 99)

    def draw(self, *points: tuple[int, int]) -> None:
        self.top.shapes(self.drawing).insert(db.Polygon([db.Point(*point) for point in points]))

    def add_filler(self, *box: int, tile: int = 1) -> None:
        self.tiles[tile].shapes(self.fill).insert(
            db.Box(*box).transformed(self.origins[tile].inverted()))

    def filler(self) -> list[tuple[int, int, int, int]]:
        region = db.Region(self.top.begin_shapes_rec(self.fill)).merged()
        return sorted((box.left, box.bottom, box.right, box.top)
                      for box in (polygon.bbox() for polygon in region.each()))

    def run(self) -> None:
        exec(WIDE_METAL_PASS, {  # noqa: S102 - the script part itself is under test
            "pya": db, "layout": self.layout, "top": self.top, "pattern": self.pattern,
            "dbu": self.layout.dbu, "FILL_DATATYPE": 99})

    def too_close(self, space: int) -> int:
        """Places that break the rule: metal nearer than ``space`` to other, wide metal.

        Metal under the grown shape counts as wide, as in the foundry's deck."""
        drawn = db.Region(self.top.begin_shapes_rec(self.drawing)).merged()
        filler = db.Region(self.top.begin_shapes_rec(self.fill)).merged()
        metal = (drawn + filler).merged()
        wide = metal.sized(-1499).sized(1499) & metal
        others = filler.not_interacting(wide)
        return (wide.separation_check(others, space, False, db.Region.Euclidian).count()
                + wide.space_check(space, False, db.Region.Euclidian).count())


def square(x: int, y: int, size: int = 580) -> tuple[int, int, int, int]:
    return (x, y, x + size, y + size)


def test_two_squares_too_close_at_the_tip_of_a_pad_corner(
        capsys: pytest.CaptureFixture[str]) -> None:
    """Both keep their distance to the drawn metal, and they stand 0.2 um apart as everywhere."""
    chip = Chip()
    chip.draw(*PAD_CORNER)
    far = square(615000, 204200), square(615700, 204200)
    for box in (UNDER_THE_TIP, ITS_NEIGHBOUR, *far):
        chip.add_filler(*box)
    assert chip.too_close(280)
    chip.run()
    assert chip.too_close(280) == 0
    assert chip.filler() == sorted(far)       # 0.12 um apart, but far from wide metal
    assert "layer 69: removed 2 filler pieces beside wide metal" in capsys.readouterr().out


def test_a_square_too_close_beside_wide_metal_goes_and_one_at_the_distance_stays() -> None:
    chip = Chip()
    chip.draw((0, 0), (0, 4000), (4000, 4000), (4000, 0))
    near, clear = square(4200, 500), square(-900, 500)       # 0.20 um and 0.32 um away
    chip.add_filler(*near, tile=0)
    chip.add_filler(*clear, tile=0)
    assert chip.too_close(280)
    chip.run()
    assert chip.filler() == [clear] and chip.too_close(280) == 0


def test_a_piece_over_two_tiles_goes_as_a_whole() -> None:
    """Half a square could be narrower than the layer allows."""
    chip = Chip()
    chip.draw((495000, 0), (495000, 4000), (499800, 4000), (499800, 0))
    chip.add_filler(499950, 500, 500000, 1080, tile=0)       # 0.05 um of it is in the first tile
    chip.add_filler(500000, 500, 500530, 1080)
    chip.add_filler(*square(501000, 500))
    chip.run()
    assert chip.filler() == [square(501000, 500)]


def test_filler_that_is_wide_itself_goes_and_its_neighbours_keep_their_distance() -> None:
    """Two tiles can put their squares together to one piece of more than 3 um."""
    chip = Chip()
    chip.add_filler(498000, 0, 500000, 4000, tile=0)
    chip.add_filler(500000, 0, 502000, 4000)
    chip.add_filler(*square(502200, 0))
    assert chip.too_close(280)
    chip.run()
    assert chip.too_close(280) == 0


def test_a_tile_that_is_placed_twice_loses_only_the_piece_beside_the_metal() -> None:
    chip = Chip()
    chip.pattern.insert(db.CellInstArray(chip.tiles[0].cell_index(), db.Trans(0, 50000)))
    chip.draw((0, 0), (0, 4000), (4000, 4000), (4000, 0))
    chip.add_filler(*square(4200, 500), tile=0)
    chip.run()
    assert chip.filler() == [square(4200, 50500)]


@pytest.mark.parametrize("layer, gap, stays", [
    (68, 200, False), (68, 320, True), (70, 320, False), (70, 440, True), (71, 320, False),
    (72, 200, True)])       # metal 5 has no rule of its own for wide metal
def test_each_metal_has_the_distance_of_the_foundry(layer: int, gap: int, stays: bool) -> None:
    chip = Chip(layer)
    chip.draw((0, 0), (0, 4000), (4000, 4000), (4000, 0))
    chip.add_filler(*square(4000 + gap, 500), tile=0)
    chip.run()
    assert bool(chip.filler()) is stays


def test_the_pass_stands_after_the_thinning_and_before_the_file_is_written() -> None:
    thinned, passed, written = (FILL_SCRIPT.index(part) for part in (
        "still above target", WIDE_METAL_PASS, "layout.write(target)"))
    assert thinned < passed < written
    assert MET2 in FILL_LAYERS
    compile(FILL_SCRIPT, "sb_fill.py", "exec")
