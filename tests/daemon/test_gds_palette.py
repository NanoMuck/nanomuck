"""Where the layer names of a layout come from, and what is said when there are none."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import klayout.db as db
import pytest
from nanomuckd import gds_palette, gds_view, pdks
from nanomuckd.runtime.base import NoAnswer
from nanomuckd.tools import EXTENSIONS
from pipeline_fixtures import new_project

# The style of the GF180MCU kit writes the name into the source and leaves the entry's own empty.
GF180 = ("<layer-properties><properties><fill-color>#0000ff</fill-color><name/>"
         "<source>Metal1 34/0@1</source></properties></layer-properties>")
SKY130 = ("<layer-properties><properties><fill-color>#00ff00</fill-color><name>met1.drawing</name>"
          "<source>68/20@1</source></properties></layer-properties>")


class Kit:
    """A runtime with the layer files of two kits."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.files = {"gf180mcuD/libs.tech/klayout/tech/gf180mcu.lyp": GF180,
                      "sky130A/libs.tech/klayout/tech/sky130A.lyp": SKY130}

    def default_pdk_root(self) -> str:
        return "/pdk"

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        self.asked.append(path)
        return self.files.get(path.removeprefix("/pdk/"))

    async def path_is_file(self, path: str) -> bool:
        return path.removeprefix("/pdk/") in self.files


@pytest.fixture(autouse=True)
def nothing_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gds_palette, "_kept", {})


def layout_file(path: Path) -> Path:
    layout = db.Layout()
    layout.create_cell("TOP").shapes(layout.layer(34, 0)).insert(db.Box(0, 0, 1000, 1000))
    path.parent.mkdir(parents=True, exist_ok=True)
    layout.write(str(path))
    return path


def project_with(tmp_path: Path, **sections):
    _, project = new_project(tmp_path)
    for name in ("asic", "layout", "analog"):
        project.descriptor.pop(name, None)
    project.descriptor.update(sections)
    return project, Path(project.root)


@pytest.mark.parametrize("section", ["asic", "layout", "analog"])
async def test_the_process_of_any_section_names_the_layers(tmp_path: Path, section: str) -> None:
    project, root = project_with(tmp_path, **{section: {"pdk": "gf180mcuD"}})
    kit, path = Kit(), layout_file(root / "layout" / "vref.gds")
    layers, note = await gds_palette.palette(project, path, kit)
    assert layers["34/0"] == {"name": "Metal1", "color": "#0000ff", "visible": True}
    assert note == ("Layer names and colours: GlobalFoundries GF180MCU (variant D), from its "
                    "process kit")
    await gds_palette.palette(project, path, kit)
    assert len(kit.asked) == 1  # kept
    shown = gds_view.info(path, palette=layers, note=note)
    assert shown["layers"][0]["name"] == "Metal1" and shown["paletteNote"] == note


async def test_the_process_that_made_the_file_counts_before_the_settings(tmp_path: Path) -> None:
    project, root = project_with(tmp_path, asic={"pdk": "gf180mcuD"}, layout={"pdk": "sky130A"})
    runs = root / ".wafersmith" / "runs"
    built = layout_file(runs / "asic-1" / "final" / "gds" / "top.gds")
    (runs / "asic-1" / "resolved.json").write_text(json.dumps({"PDK": "sky130A"}))
    checked = layout_file(runs / "layout-1" / "layout.gds")
    for path in (built, checked):
        layers, note = await gds_palette.palette(project, path, Kit())
        assert list(layers) == ["68/20"] and "SkyWater SKY130" in note
    layers, _ = await gds_palette.palette(project, layout_file(root / "own.gds"), Kit())
    assert list(layers) == ["34/0"]


async def test_a_mask_file_gets_the_names_of_its_set(tmp_path: Path) -> None:
    project, root = project_with(tmp_path, asic={"pdk": "gf180mcuD"})
    kit, run = Kit(), root / ".wafersmith" / "runs" / "microfab-masks-1"
    path = layout_file(run / "maskset.gds")
    # The process of a chip never names the layers of the lab.
    assert await gds_palette.palette(project, path, kit) == (
        None, "Generated colours: this layout belongs to no chip process")
    (run / "maskset.json").write_text(json.dumps({"maskset": {"layers": [
        {"id": "anchor", "name": "Anchor", "gdsLayer": 34, "datatype": 0},
        {"id": "structure", "gdsLayer": 2}]}}), encoding="utf-8")
    layers, note = await gds_palette.palette(project, path, kit)
    assert {key: layer["name"] for key, layer in layers.items()} == {
        "34/0": "Anchor", "2/0": "structure"}
    assert note == "Layer names: your mask set (maskset.json)" and kit.asked == []


async def test_the_reason_is_said_when_there_are_no_names(tmp_path: Path) -> None:
    project, root = project_with(tmp_path)
    path, kit = layout_file(root / "own.gds"), Kit()
    assert await gds_palette.palette(project, path, kit) == (
        None, "Generated colours: no process is chosen in the project settings")
    project.descriptor["layout"] = {"pdk": "ihp-sg13g2"}
    layers, note = await gds_palette.palette(project, path, kit)
    assert layers is None
    assert note == ("Generated colours: the layer names of IHP SG13G2 were not found. "
                    f"{pdks.install_hint(pdks.node('ihp-sg13g2'))}")
    kit.files["ihp-sg13g2/libs.tech/klayout/tech/sg13g2.lyp"] = SKY130  # installed since
    assert (await gds_palette.palette(project, path, kit))[0]
    for name in ("asap7", "something-else"):
        project.descriptor["layout"] = {"pdk": name}
        layers, note = await gds_palette.palette(project, path, kit)
        assert layers is None and note.startswith("Generated colours: NanoMuck has no layer names")


class Asleep(Kit):
    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        await asyncio.Event().wait()


class Busy(Kit):
    """The text does not come. ``said``: what Linux answers when it is asked for the file."""

    def __init__(self, said: bool | None) -> None:
        super().__init__()
        self.said = said

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        return None

    async def path_is_file(self, path: str) -> bool:
        if self.said is None:
            raise NoAnswer
        return self.said or await asyncio.Event().wait()


@pytest.mark.parametrize("silent", [Asleep(), Busy(None), Busy(True), Busy(False)],
                         ids=["the text hangs", "no answer", "the file is there", "then it hangs"])
async def test_a_linux_that_does_not_answer_keeps_no_layout_waiting(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, silent: Kit) -> None:
    monkeypatch.setattr(gds_palette, "ANSWER_S", 0.05, raising=False)
    project, root = project_with(tmp_path, layout={"pdk": "gf180mcuD"})
    path = layout_file(root / "layout" / "vref.gds")
    assert await asyncio.wait_for(gds_palette.palette(project, path, silent), 5) == (
        None, "Generated colours: Linux gave no answer, so the layers have no names. Close the "
              "file and open it again to try once more.")
    # Not kept: the next time Linux may be awake.
    assert (await gds_palette.palette(project, path, Kit()))[0]


def test_klayout_opens_every_layout_that_the_viewer_opens() -> None:
    assert {".gds", ".gds2", ".oas"} <= EXTENSIONS["klayout"]
