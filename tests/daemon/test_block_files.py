"""One press after a layout check makes the three files that a chip needs to place the layout."""

from __future__ import annotations

import os
import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import block_files
from nanomuckd.adapters import LayoutVerificationAdapter
from nanomuckd.block_files import BlockFilesError, make
from nanomuckd.design_hierarchy import parse
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.targets import wafer_space
from test_layout import GF180, SKY130, FakeLayoutRuntime, node_project, run


def pin(name: str, *lines: str, layer: str = "Metal3") -> str:
    said = "".join(f"    {line} ;\n" for line in lines)
    return (f"  PIN {name}\n{said}    PORT\n      LAYER {layer} ;\n"
            f"        RECT 1.000 0.000 2.000 1.000 ;\n    END\n  END {name}\n")


def outline(*pins: str) -> str:
    return ('VERSION 5.7 ;\n  BUSBITCHARS "[]" ;\nMACRO {cell}\n  CLASS BLOCK ;\n'
            "  ORIGIN 0.000 0.000 ;\n  SIZE 366.000 BY 107.900 ;\n" + "".join(pins)
            + "  OBS\n      LAYER Metal5 ;\n        RECT 1.0 1.0 2.0 2.0 ;\n  END\nEND {cell}\n"
            "END LIBRARY\n")


GATE, DIFFUSION = "ANTENNAGATEAREA 10.000000", "ANTENNADIFFAREA 8.320000"
# As Magic 8.3.660 wrote them: a drawing with plain labels, and one whose ports say what they are.
PLAIN = outline(pin("en", GATE), pin("vbg", DIFFUSION), *(pin(f"d{n}", GATE) for n in (1, 0)),
                pin("vdd", DIFFUSION, layer="Metal4"),
                pin("vss", GATE, DIFFUSION, layer="Metal4"))
SAID = outline(pin("ana", "DIRECTION INOUT", "USE SIGNAL"),
               pin("en", "DIRECTION INPUT", "USE SIGNAL", GATE),
               pin("ok", "DIRECTION OUTPUT TRISTATE", "USE SIGNAL"),
               pin("rail", "DIRECTION INOUT", "USE POWER", layer="Metal4"),
               pin("VSS", "DIRECTION INOUT", "USE GROUND", layer="Metal4"))


def magic(lef: str, **answers: object) -> FakeLayoutRuntime:
    runtime = FakeLayoutRuntime()
    for name, value in {"outline": lef, **answers}.items():
        setattr(runtime, name, value)
    return runtime


async def checked(tmp_path: Path, lef: str = PLAIN, pdk: str = GF180,
                  **answers: object) -> tuple[ProjectService, ProjectInfo, Job]:
    projects, project = node_project(tmp_path, pdk)
    _, job = await run(LayoutVerificationAdapter, magic(lef, **answers), projects, project)
    return projects, projects.open(project.descriptorPath), job


def ports(text: str) -> dict[str, tuple[str, str]]:
    module, = parse(text, "x.v", {"USE_POWER_PINS"})
    return {port.name: (port.direction, port.range) for port in module.ports}


async def test_three_files_come_from_one_check(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    answer = make(projects, project, job)
    cell, root = project.descriptor["layout"]["cell"], Path(project.root)
    names = [f"layout/{cell}{ending}" for ending in (".gds", ".lef", ".v")]
    assert (answer["state"], answer["files"]) == ("made", names)
    made = root / ".wafersmith" / "runs" / job.id
    assert (root / names[0]).read_bytes() == (made / "layout.gds").read_bytes()
    lef = (root / names[1]).read_text(encoding="utf-8")
    # The outline of Magic, and nothing but the words that it left out at the pins.
    assert [line for line in lef.splitlines() if not re.match(r"    (DIRECTION|USE) ", line)
            ] == (made / "block.lef").read_text(encoding="utf-8").splitlines()
    assert "\r" not in lef
    text = (root / names[2]).read_text(encoding="utf-8")
    assert "(* blackbox *)" in text and "\r" not in text
    assert not list((root / "layout").glob(".adding.*"))
    # The files are not read by the check: it stays the newest word about the drawing.
    assert make(projects, projects.open(project.descriptorPath), job)["state"] == "made"


async def test_a_drawing_with_plain_labels_gets_the_directions_it_can_have(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    answer = make(projects, project, job)
    text = (Path(project.root) / answer["files"][2]).read_text(encoding="utf-8")
    assert ports(text) == {
        "vdd": ("inout", ""), "vss": ("inout", ""), "en": ("input", ""), "vbg": ("inout", ""),
        "d1": ("input", ""), "d0": ("input", "")}
    # Without the define the supplies are gone, as the synthesis of a chip sees a block.
    assert [port.name for port in parse(text, "x.v", set())[0].ports] == ["en", "vbg", "d1", "d0"]
    assert ("it does not show a resistor: en, d1 and d0; inout: vbg)"
            in answer["message"])
    assert "Taken for supply pins because of their names: vdd and vss." in answer["message"]


async def test_what_the_drawing_says_counts_and_needs_no_remark(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path, SAID)
    answer = make(projects, project, job)
    text = (Path(project.root) / answer["files"][2]).read_text(encoding="utf-8")
    assert ports(text) == {"rail": ("inout", ""), "VSS": ("inout", ""), "ana": ("inout", ""),
                           "en": ("input", ""), "ok": ("output", "")}
    assert "direction" not in answer["message"] and "supply" not in answer["message"]


def test_wires_with_numbers_become_one_port() -> None:
    lef = outline(*(pin(f"d[{n}]", GATE) for n in (2, 0, 1)), pin("q[4]", "DIRECTION OUTPUT"),
                  pin("VDD"))
    text = block_files.frame("a", block_files.pins(lef))
    assert ports(text) == {"VDD": ("inout", ""), "d": ("input", "[2:0]"),
                           "q": ("output", "[4:4]")}


def test_a_block_with_nothing_but_supplies_is_still_verilog() -> None:
    text = block_files.frame("cap", block_files.pins(outline(pin("VDD"), pin("VSS"))))
    assert "inout wire VSS\n`endif\n);" in text


@pytest.mark.parametrize("names", [["vdd!"], ["wire"], ["d[0]", "d[2]"], ["d", "d[0]"]])
def test_names_that_verilog_cannot_have_are_named(names: list[str]) -> None:
    with pytest.raises(BlockFilesError, match="Verilog cannot have these pins"):
        block_files.frame("a", block_files.pins(outline(*map(pin, names))))


def told(lef: str) -> dict[str, tuple[str, str]]:
    """Direction and use of each pin in a LEF."""
    return {name: (re.search(r"DIRECTION ([A-Z ]+) ;", body)[1], re.search(r"USE (\w+) ;", body)[1])
            for name, body in re.findall(r"  PIN (\S+)\n(.*?)  END \1\n", lef, re.S)}


CIRCUIT = """** sch_path: schematic/amp.sch
.subckt other en vbg
*.PININFO en:O vbg:I
.ends
.subckt {cell} vdd VBG en d1 d0 vss
*.PININFO en:I VBG:O
*.PININFO d1:B vdd:B vss:B
.ends
"""


async def test_the_drawing_says_what_the_pins_are(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    layout = project.descriptor["layout"]
    run_dir = Path(project.root) / ".wafersmith" / "runs" / job.id
    (run_dir / "reference.spice").write_text(
        CIRCUIT.replace("{cell}", layout["reference"]["cell"]), encoding="utf-8")
    answer = make(projects, project, job)
    lef, verilog = ((Path(project.root) / name).read_text(encoding="utf-8")
                    for name in answer["files"][1:])
    assert ports(verilog) == {"vdd": ("inout", ""), "vss": ("inout", ""), "en": ("input", ""),
                              "vbg": ("output", ""), "d1": ("inout", ""), "d0": ("input", "")}
    # Without a direction a chip build takes every pin for an input, and vbg would have no driver.
    assert told(lef) == {
        "vdd": ("INOUT", "POWER"), "vss": ("INOUT", "GROUND"), "en": ("INPUT", "SIGNAL"),
        "vbg": ("OUTPUT", "SIGNAL"), "d1": ("INOUT", "SIGNAL"), "d0": ("INPUT", "SIGNAL")}
    assert "it does not show a resistor: d0)" in answer["message"]  # only d0 is a conclusion
    assert make(projects, project, job)["state"] == "made"


async def test_the_outline_says_the_same_as_the_frame(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    _, lef, verilog = (Path(project.root) / name for name in make(projects, project, job)["files"])
    assert told(lef.read_text(encoding="utf-8"))["vbg"] == ("INOUT", "SIGNAL")
    # A direction that a person corrected in the frame goes into the outline too.
    verilog.write_text(verilog.read_text(encoding="utf-8").replace(
        "inout wire vbg", "output wire vbg"), encoding="utf-8")
    assert make(projects, project, job)["files"] == [f"layout/{lef.name}"]
    assert make(projects, project, job, overwrite=True)["state"] == "made"
    assert told(lef.read_text(encoding="utf-8"))["vbg"] == ("OUTPUT", "SIGNAL")


async def test_what_the_layout_says_is_not_said_twice(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path, SAID)
    lef = Path(project.root) / make(projects, project, job)["files"][1]
    made = Path(project.root) / ".wafersmith" / "runs" / job.id / "block.lef"
    assert lef.read_text(encoding="utf-8") == made.read_text(encoding="utf-8")


def test_an_output_with_the_name_of_a_supply_is_an_output() -> None:
    lef = outline(pin("vcc", DIFFUSION), pin("vdd", DIFFUSION))
    macro = wafer_space.lef_macro(lef.replace("{cell}", "ldo"), "ldo")
    drawn = block_files.drawn_pins(".subckt LDO vdd vcc\n*.PININFO vdd:I vcc:O\n.ends\n", "ldo")
    found = {one.name: (one.direction, one.supply) for one in block_files.pins(macro, drawn)}
    assert found == {"vcc": ("output", False), "vdd": ("inout", True)}


async def test_a_file_that_is_there_is_replaced_only_after_a_yes(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    folder, cell = Path(project.root) / "layout", project.descriptor["layout"]["cell"]
    (folder / f"{cell}.gds").write_bytes(b"mine")
    (folder / f"{cell}.v").write_text(f"module {cell} (input a); endmodule\n", encoding="utf-8")
    answer = make(projects, project, job)
    assert answer["state"] == "exists"
    assert answer["files"] == [f"layout/{cell}.gds", f"layout/{cell}.v"]
    assert answer["message"].endswith("Replace them?")
    assert (folder / f"{cell}.gds").read_bytes() == b"mine"
    assert not (folder / f"{cell}.lef").exists()
    assert make(projects, project, job, overwrite=True)["state"] == "made"
    assert (folder / f"{cell}.gds").read_bytes() == b"gds"
    assert "blackbox" in (folder / f"{cell}.v").read_text(encoding="utf-8")


async def test_directions_that_a_person_corrected_stay(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    file = Path(project.root) / make(projects, project, job)["files"][2]
    corrected = file.read_text(encoding="utf-8").replace("inout wire vbg", "output wire vbg")
    file.write_text(corrected, encoding="utf-8")
    answer = make(projects, project, job, overwrite=True)
    assert answer["state"] == "made" and "stays as it was" in answer["message"]
    assert file.read_text(encoding="utf-8") == corrected


async def test_what_the_drawing_says_later_goes_into_the_file(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    [*_, frame] = make(projects, project, job)["files"]
    outline_file = Path(project.root) / ".wafersmith" / "runs" / job.id / "block.lef"
    outline_file.write_text(outline_file.read_text(encoding="utf-8").replace(
        "PIN vbg", "PIN vbg\n    DIRECTION OUTPUT ;"), encoding="utf-8")
    answer = make(projects, project, job)
    assert (answer["state"], answer["files"][-1]) == ("exists", frame)
    assert make(projects, project, job, overwrite=True)["state"] == "made"
    text = (Path(project.root) / frame).read_text(encoding="utf-8")
    assert ports(text)["vbg"] == ("output", "")


def test_a_pin_with_the_name_of_the_cell_does_not_end_it() -> None:
    lef = ("MACRO vref\n PIN vref\n END vref\n PIN vdd\n END vdd\nEND vref\n"
           "MACRO b\n PIN z\n END z\nEND b\n")
    macro = block_files.wafer_space.lef_macro(lef, "vref")
    assert [one.name for one in block_files.pins(macro or "")] == ["vref", "vdd"]


def test_a_cell_that_verilog_cannot_have_is_refused() -> None:
    with pytest.raises(BlockFilesError, match="cannot have a module called nand"):
        block_files.frame("nand", block_files.pins(outline(pin("a"))))


async def test_a_file_in_use_changes_nothing(tmp_path: Path, monkeypatch) -> None:
    projects, project, job = await checked(tmp_path)
    cell, folder = project.descriptor["layout"]["cell"], Path(project.root) / "layout"
    for ending in (".gds", ".lef"):
        (folder / f"{cell}{ending}").write_text("old", encoding="utf-8")
    real = projects._into_place  # noqa: SLF001

    def held(part: Path, target: Path) -> None:
        if part.name == f"{cell}.lef":  # another program has it open
            raise PermissionError(13, "in use")
        real(part, target)

    monkeypatch.setattr(projects, "_into_place", held)
    with pytest.raises(BlockFilesError, match=rf"layout/{cell}.lef is .* in use .* Nothing was"):
        make(projects, project, job, overwrite=True)
    assert [(folder / f"{cell}{ending}").read_text(encoding="utf-8")
            for ending in (".gds", ".lef")] == ["old", "old"]
    assert not list(folder.glob(".adding.*")) and not (folder / f"{cell}.v").exists()


async def test_a_check_that_found_something_makes_no_files(tmp_path: Path) -> None:
    projects, project, job = await checked(
        tmp_path, magic_says=('DRC style is now "drc(full)"', "SB_DRC_COUNT=2"))
    with pytest.raises(BlockFilesError, match="a layout check that passed"):
        make(projects, project, job)
    assert not list((Path(project.root) / "layout").glob("*.gds"))


async def test_a_drawing_that_changed_needs_a_new_check(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path)
    source = Path(project.root) / project.descriptor["layout"]["source"]
    source.write_text(source.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    with pytest.raises(BlockFilesError, match="out of date: .*Run DRC"):
        make(projects, project, job)


async def test_other_reasons_are_said_in_words(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path / "a", outline())
    with pytest.raises(BlockFilesError, match="This layout has no ports. Mark its pins as ports"):
        make(projects, project, job)
    projects, project, job = await checked(tmp_path / "b", "")
    with pytest.raises(BlockFilesError, match="has no layout with an outline"):
        make(projects, project, job)
    with pytest.raises(BlockFilesError, match="a layout check of this project"):
        make(projects, project, job.model_copy(update={"kind": "asic_flow"}))
    with pytest.raises(BlockFilesError, match="a layout check of this project"):
        make(projects, project, job.model_copy(update={"projectRoot": str(tmp_path / "a")}))


async def test_the_answer_names_the_way_into_a_chip(tmp_path: Path) -> None:
    projects, project, job = await checked(tmp_path / "a")
    assert "add the three files to the project of your chip" in make(
        projects, project, job)["message"]
    cell = project.descriptor["layout"]["cell"]
    project.descriptor["target"] = {"profile": next(iter(wafer_space.RUNS))}
    assert "press Add own block" in block_files._way_into_a_chip(project.descriptor, cell)
    files = {"gds": f"layout/{cell}.gds", "lef": f"layout/{cell}.lef",
             "verilog": f"layout/{cell}.v"}
    project.descriptor["target"]["blocks"] = [{"cell": cell, **files}]
    assert "The next build of the chip uses them" in block_files._way_into_a_chip(
        project.descriptor, cell)
    project.descriptor["target"]["blocks"][0]["lef"] = "macros/a.lef"
    assert "still uses macros/a.lef. Choose the new" in block_files._way_into_a_chip(
        project.descriptor, cell)
    projects, project, job = await checked(tmp_path / "b", pdk=SKY130)
    assert "only in a wafer.space chip" in make(projects, project, job)["message"]


async def test_the_route_knows_the_checks_of_the_service(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, GF180)
    manager, job = await run(LayoutVerificationAdapter, magic(PLAIN), projects, project)
    service = FastAPI()
    service.include_router(block_files.build_router(projects, manager))
    client, asked = TestClient(service), {"descriptorPath": project.descriptorPath}
    answer = client.post("/api/v1/layout/block-files", json={**asked, "jobId": job.id})
    assert (answer.status_code, answer.json()["state"]) == (200, "made")
    unknown = client.post("/api/v1/layout/block-files",
                          json={**asked, "jobId": "layout-000000000000"})
    assert unknown.status_code == 400 and "not there any more" in unknown.json()["detail"]
    for path in ("../layout-000000000000", "asic-000000000000", ""):
        assert client.post("/api/v1/layout/block-files",
                           json={**asked, "jobId": path}).status_code == 422


@pytest.mark.skipif(os.environ.get("NANOMUCK_SKY130_TESTS") != "1",
                    reason="Set NANOMUCK_SKY130_TESTS=1 (real tools)")
async def test_real_magic_writes_an_outline_with_the_pins(tmp_path: Path) -> None:
    from test_newer_magic import _runtime

    projects, project = node_project(tmp_path, GF180)
    _, job = await run(LayoutVerificationAdapter, await _runtime(), projects, project)
    assert job.status == "succeeded", (job.error, job.logs[-20:])
    answer = make(projects, projects.open(project.descriptorPath), job)
    layout, root = project.descriptor["layout"], Path(project.root)
    lef = wafer_space.lef_macro((root / answer["files"][1]).read_text(encoding="utf-8"),
                                layout["cell"])
    assert lef and "OBS" in lef and "SIZE" in lef
    circuit = (root / ".wafersmith" / "runs" / job.id / "extracted.spice").read_text()
    drawn = next(line.split()[2:] for line in circuit.splitlines()
                 if line.lower().startswith(f".subckt {layout['cell']} ".lower()))
    assert {found.name for found in block_files.pins(lef)} == set(drawn)
