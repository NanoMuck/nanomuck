from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
from nanomuckd import magic_parts
from nanomuckd.adapters import LayoutVerificationAdapter, PostLayoutAdapter, RcTransientAdapter
from nanomuckd.adapters.layout import copy_parts, out_of_reach
from nanomuckd.block_files import BlockFilesError, make
from nanomuckd.declared_files import share_list
from nanomuckd.design_suite import DesignSuite
from nanomuckd.freshness import FILES_CHANGED, settings_digest, staleness
from nanomuckd.jobs import JobManager
from nanomuckd.models import Job, ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, RuntimeUnavailable
from test_block_files import PLAIN
from test_layout import SKY130, FakeLayoutRuntime, node_project, run


def draw(path: Path, *uses: str, shape: int = 1) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("magic\ntech sky130A\n<< metal1 >>\n" f"rect 0 0 {shape} 1\n" + "".join(
        f"use {use}\ntransform 1 0 0 0 1 0\nbox 0 0 1 1\n" for use in uses) + "<< end >>\n",
        encoding="utf-8", newline="\n")
    return path


def names(root: Path, found: magic_parts.Parts) -> dict[str, str]:
    return {target: part.relative_to(root.resolve()).as_posix()
            for target, part in found.found.items()}


def test_the_use_lines_of_magic_are_read(tmp_path: Path) -> None:
    text = draw(tmp_path / "top.mag", "nfet_06v0_N4GNZZ  nfet_06v0_N4GNZZ_0",
                "pwm_bias_res  pwm_bias_res_0 passives",
                "pnp_05p00x05p00  Q1 $PDKPATH/libs.ref/gf180mcu_fd_pr/mag").read_text()
    assert magic_parts.used(text) == [
        ("nfet_06v0_N4GNZZ", ""), ("pwm_bias_res", "passives"),
        ("pnp_05p00x05p00", "$PDKPATH/libs.ref/gf180mcu_fd_pr/mag")]


def test_parts_are_followed_in_every_place_where_magic_looks(tmp_path: Path) -> None:
    top = draw(tmp_path / "layout" / "top.mag", "bias b0", "bias b1", "tail t0",
               "filter f0 passives", "pad p0 ../pads", "pll x0 blocks")
    draw(tmp_path / "layout" / "bias.mag", "mirror m0", "top loop")  # a loop ends by itself
    draw(tmp_path / "layout" / "mirror.mag")
    draw(tmp_path / "tail.mag")
    draw(tmp_path / "layout" / "passives" / "filter.mag", "plate p0", "tail t9")
    draw(tmp_path / "layout" / "passives" / "plate.mag")
    draw(tmp_path / "pad.mag")
    # Magic ran in the project folder when it wrote this one.
    draw(tmp_path / "blocks" / "pll.mag")
    parts = magic_parts.parts(tmp_path, top)
    assert names(tmp_path, parts) == {
        "bias.mag": "layout/bias.mag", "tail.mag": "tail.mag", "from-project/pad.mag": "pad.mag",
        "passives/filter.mag": "layout/passives/filter.mag", "mirror.mag": "layout/mirror.mag",
        "passives/plate.mag": "layout/passives/plate.mag",
        "blocks/pll.mag": "blocks/pll.mag"}
    assert not (parts.missing or parts.elsewhere or parts.seen_twice)
    # Two copies of tail would be two different parts for Magic.
    assert parts.rewritten.keys() == {"", "passives/filter.mag"}
    assert b"use tail t9 ..\n" in parts.rewritten["passives/filter.mag"]


def test_the_cells_of_the_kit_are_left_alone(tmp_path: Path) -> None:
    top = draw(tmp_path / "top.mag", "pnp Q1 $PDKPATH/libs.ref/gf180mcu_fd_pr/mag",
               "io p0 /opt/kit/mag", "pad p1 ~/mag")
    assert magic_parts.parts(tmp_path, top) == magic_parts.Parts()
    # From Windows nobody can see whether the files in the Linux part are there.
    draw(tmp_path / "io.mag")
    assert bool(magic_parts.parts(tmp_path, top).nowhere) == (sys.platform != "win32")


def test_a_missing_part_and_one_in_two_places_are_named(tmp_path: Path) -> None:
    top = draw(tmp_path / "layout" / "top.mag", "gone g0", "gone g1", "bias b0", "same s0",
               "far f0 ../../elsewhere")
    draw(tmp_path / "layout" / "bias.mag")
    draw(tmp_path / "bias.mag", shape=2)
    draw(tmp_path / "layout" / "same.mag")
    draw(tmp_path / "same.mag")
    draw(tmp_path.parent / "elsewhere" / "far.mag")
    parts = magic_parts.parts(tmp_path, top)
    assert names(tmp_path, parts) == {"bias.mag": "layout/bias.mag", "same.mag": "layout/same.mag"}
    assert parts.missing == ["gone"] and parts.seen_twice == ["bias"]
    assert parts.elsewhere == ["../../elsewhere/far.mag"]
    assert parts.outside == [magic_parts.Outside(
        "layout/top.mag", "../elsewhere/far.mag", "far", "../../elsewhere/far.mag", "")]


@pytest.mark.parametrize("shape", [1, 2], ids=["the same", "another cell"])
def test_the_file_that_a_line_leads_to_is_never_exchanged(tmp_path: Path, shape: int) -> None:
    """The one of the main folder was taken without a word, and the check could pass for it. Only
    the same cell may stand there: the run has a copy of it then, and names this copy."""
    root = tmp_path / "lab"
    top = draw(root / "layout" / "top.mag", "quarter Q1 ../../cells")
    draw(root.parent / "cells" / "quarter.mag")
    draw(root / "quarter.mag", shape=shape)
    parts = magic_parts.parts(root, top)
    if shape == 1:
        assert names(root, parts) == {"from-project/quarter.mag": "quarter.mag"}
        assert b"use quarter Q1 from-project\n" in parts.rewritten[""]
        assert not (parts.outside or parts.elsewhere or parts.missing or parts.nowhere)
        return
    assert not (parts.found or parts.missing or parts.rewritten)
    assert parts.outside == [magic_parts.Outside(
        "layout/top.mag", "../cells/quarter.mag", "quarter", "../../cells/quarter.mag", "")]
    assert parts.elsewhere == ["../../cells/quarter.mag"]


def test_a_link_beside_the_drawing_that_leads_out_of_the_project_counts_as_outside(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path.resolve() / "lab"
    top = draw(root / "layout" / "top.mag", "quarter Q1")
    library, beside = draw(root.parent / "cells" / "quarter.mag"), root / "layout" / "quarter.mag"
    draw(root / "quarter.mag", shape=2)
    linked(beside, library, monkeypatch)
    parts = magic_parts.parts(root, top)
    assert not (parts.found or parts.missing)
    assert parts.outside == [magic_parts.Outside(
        "layout/top.mag", library.as_posix(), "quarter", "quarter.mag", "")]


def test_a_part_that_is_missing_in_one_place_is_still_found_in_another(tmp_path: Path) -> None:
    """The kit can have the first one. Magic took that one for the other two then."""
    top = draw(tmp_path / "layout" / "top.mag", "quarter Q0", "quarter Q1 ../cells", "mid M1 sub")
    draw(tmp_path / "layout" / "sub" / "mid.mag", "quarter Q2")
    draw(tmp_path / "layout" / "sub" / "quarter.mag", shape=2)
    draw(tmp_path / "cells" / "quarter.mag", shape=3)
    parts = magic_parts.parts(tmp_path, top)
    assert parts.missing == ["quarter"]
    assert names(tmp_path, parts) == {
        "from-project/cells/quarter.mag": "cells/quarter.mag", "sub/mid.mag": "layout/sub/mid.mag",
        "sub/quarter.mag": "layout/sub/quarter.mag"}


def linux(path: Path) -> str:
    """The address as the runtime sees it."""
    full = path.resolve().as_posix()
    return f"/mnt/{full[0].lower()}{full[2:]}" if full[1:2] == ":" else full


def test_a_line_that_leads_out_of_the_run_gets_a_place_in_it(tmp_path: Path) -> None:
    """Magic does not look beside the copy when a line gives a folder, and with a full address it
    would read the file of the project itself."""
    top = draw(tmp_path / "layout" / "top.mag", "amp a0 ../cells", "amp a1 ../cells", "bias b0",
               f"mirror m0 {linux(tmp_path / 'cells')}", f"bias b1 {linux(tmp_path / 'layout')}",
               f"gone g0 {linux(tmp_path / 'cells')}", "io p0 /opt/kit/mag", "lost l0 ../cells",
               f"far f0 {linux(tmp_path.parent / 'elsewhere')}", "filter f1 passives")
    draw(tmp_path / "cells" / "amp.mag", "mirror m0", "tail t0 ../layout/passives",
         "bias b2 ../layout")
    draw(tmp_path / "cells" / "mirror.mag")
    draw(tmp_path / "layout" / "bias.mag")
    draw(tmp_path / "layout" / "passives" / "filter.mag", "mirror m1 ../../cells", "tail t1")
    draw(tmp_path / "layout" / "passives" / "tail.mag")
    draw(tmp_path.parent / "elsewhere" / "far.mag")
    parts = magic_parts.parts(tmp_path, top)
    assert names(tmp_path, parts) == {
        "from-project/cells/amp.mag": "cells/amp.mag",
        "from-project/cells/mirror.mag": "cells/mirror.mag",
        "bias.mag": "layout/bias.mag", "passives/filter.mag": "layout/passives/filter.mag",
        "from-project/layout/passives/tail.mag": "layout/passives/tail.mag"}
    assert parts.elsewhere == ["../cells/gone.mag", "../cells/lost.mag"] and not parts.missing
    assert not parts.outside  # Magic itself reads the one with the full address
    assert parts.rewritten.keys() == {"", "passives/filter.mag", "from-project/cells/amp.mag"}
    assert magic_parts.used(parts.rewritten[""].decode()) == [
        ("amp", "from-project/cells"), ("bias", ""), ("mirror", "from-project/cells"),
        ("gone", linux(tmp_path / "cells")), ("io", "/opt/kit/mag"), ("lost", "../cells"),
        ("far", linux(tmp_path.parent / "elsewhere")), ("filter", "passives")]
    assert magic_parts.used(parts.rewritten["passives/filter.mag"].decode()) == [
        ("mirror", "../from-project/cells"), ("tail", "../from-project/layout/passives")]
    assert magic_parts.used(parts.rewritten["from-project/cells/amp.mag"].decode()) == [
        ("mirror", ""), ("tail", "../layout/passives"), ("bias", "../..")]


def test_only_the_folder_of_a_line_is_rewritten(tmp_path: Path) -> None:
    top = draw(tmp_path / "layout" / "top.mag", "amp a0 ../cells")
    amp = draw(tmp_path / "cells" / "amp.mag")
    raw = b"magic\r\n# \xff\r\nuse amp  a0 ../cells\r\nbox 0 0 1 1\r\n<< end >>\r\n"
    top.write_bytes(raw)
    assert magic_parts.parts(tmp_path, top).rewritten == {
        "": raw.replace(b"../cells", b"from-project/cells")}
    amp.rename(tmp_path / "layout" / "amp.mag")
    top.write_bytes(raw.replace(b"../cells", linux(top.parent).encode()))
    draw(tmp_path / "layout" / "amp.mag")
    parts = magic_parts.parts(tmp_path, top)
    assert list(parts.found) == ["from-project/layout/amp.mag"]


def test_the_number_of_parts_has_a_limit(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(magic_parts, "MOST_PARTS", 3)
    top = draw(tmp_path / "top.mag", *(f"part{n} p{n}" for n in range(5)))
    for number in range(5):
        draw(tmp_path / f"part{number}.mag")
    parts = magic_parts.parts(tmp_path, top)
    assert parts.too_many and len(parts.found) == 3


def test_the_same_drawing_has_the_same_parts(tmp_path: Path) -> None:
    source = draw(tmp_path / "layout" / "top.mag", "bias b0", "kitcell k0")
    bias = draw(tmp_path / "layout" / "bias.mag")
    run = tmp_path / "run"
    draw(run / "inv.mag", "bias b0", "kitcell k0")

    def same() -> bool:
        return magic_parts.same_drawing(tmp_path, source, run, "inv")

    assert not same()  # the check did not have the part
    draw(run / "bias.mag")
    assert same()  # nobody can say more about "kitcell", which was not there either
    draw(bias, shape=2)
    assert not same()
    draw(bias)
    assert same()
    draw(run / "kitcell.mag")
    assert not same()  # it was there and is gone
    draw(tmp_path / "kitcell.mag")
    assert same()
    draw(source, "bias b0", "kitcell k0", shape=3)
    assert not same()
    # A part in the folder of another part that was there and is gone.
    draw(source, "bias b0 sub")
    draw(run / "inv.mag", "bias b0 sub")
    draw(tmp_path / "layout" / "sub" / "bias.mag", "tail t0")
    draw(run / "sub" / "bias.mag", "tail t0")
    for path in (run / "bias.mag", run / "kitcell.mag"):
        path.unlink()
    assert same()
    draw(run / "sub" / "tail.mag")
    assert not same()


# ------------------------------------------------------- the runs that read a drawing

def with_parts(project: ProjectInfo, *uses: str, folder: str = "layout") -> Path:
    """The sample's drawing with parts; those that can be there are written into ``folder``."""
    source = Path(project.root) / project.descriptor["layout"]["source"]
    text = source.read_text(encoding="utf-8")
    source.write_text(text.replace("<< end >>", "".join(
        f"use {use}\ntransform 1 0 0 0 1 0\nbox 0 0 1 1\n" for use in uses) + "<< end >>"),
        encoding="utf-8")
    for name, *own in (use.split()[0:3:2] for use in uses):
        if not own:
            (Path(project.root) / folder / f"{name}.mag").write_text(
                f"magic\ntech sky130A\n<< metal1 >>\nrect 0 0 1 {len(name)}\n<< end >>\n",
                encoding="utf-8")
    return source


def link(place: Path, target: Path) -> None:
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(place))
    else:
        place.symlink_to(target, target_is_directory=True)


class PartsRuntime(FakeLayoutRuntime):
    """Notes which drawings lie in the run when Magic starts; ``kit``: cells of the kit."""

    kit: tuple[str, ...] = ()

    def __init__(self) -> None:
        self.drawings: list[set[str]] = []
        self.asked: list[list[str]] = []

    async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
        self.asked.append(command)
        if command[0] == "find":
            for name in self.kit:
                await on_output(f"/pdk/sky130A/libs.ref/sky130_fd_sc_hd/mag/{name}.mag")
        elif any(word.rpartition("/")[2] == "magic" for word in command):
            run_dir = (cwd / command[-1]).parent
            self.drawings.append({drawing.relative_to(run_dir).as_posix()
                                  for drawing in run_dir.rglob("*.mag")})
        return await super().run(command, cwd, on_output, cancel)


async def test_the_parts_are_copied_from_beside_the_drawing_and_from_the_project_folder(
        tmp_path: Path) -> None:
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path, SKY130)
    with_parts(project, "bias bias_0", "bias bias_1", "io p0 $PDKPATH/libs.ref/sky130_fd_io/mag")
    with_parts(project, "tail tail_0", folder=".")
    # The same name in both places: the one beside the drawing counts.
    (Path(project.root) / "bias.mag").write_text("magic\ntech sky130A\n<< end >>\n")
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "succeeded", job.error
    copied = {"sky130_inv.mag", "bias.mag", "tail.mag"}
    assert runtime.drawings == [copied]
    run_dir = Path(project.root) / ".wafersmith" / "runs" / job.id
    assert "rect 0 0 1 4" in (run_dir / "bias.mag").read_text(encoding="utf-8")
    assert [line for line in job.logs if "bias" in line] == [
        "[nanomuck] bias.mag is in layout/ and in the project folder; the one in layout/ is used."]
    _, rc = await run(RcTransientAdapter, runtime, projects, project, layouts)
    assert rc.status == "succeeded", rc.error
    assert runtime.drawings == [copied, copied]


@pytest.mark.parametrize("adapter", [PostLayoutAdapter, RcTransientAdapter])
@pytest.mark.parametrize("full", [False, True])
async def test_a_part_in_another_folder_of_the_project_is_checked_and_watched(
        tmp_path: Path, adapter, full: bool) -> None:
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path, SKY130)
    amp = draw(Path(project.root) / "cells" / "amp.mag")
    with_parts(project, f"amp a0 {linux(amp.parent) if full else '../cells'}")
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "succeeded", job.error
    copied = {"sky130_inv.mag", "from-project/cells/amp.mag"}
    assert runtime.drawings == [copied]
    run_dir = Path(project.root) / ".wafersmith" / "runs" / job.id
    assert "use amp a0 from-project/cells\n" in (run_dir / "sky130_inv.mag").read_text()
    _, job = await run(adapter, runtime, projects, project, layouts)
    assert job.status == "succeeded", job.error
    draw(amp, shape=2)
    _, job = await run(adapter, runtime, projects, project, layouts)
    assert job.error == "Verify the current saved layout with DRC + LVS first."


@pytest.mark.parametrize("adapter", [LayoutVerificationAdapter, RcTransientAdapter])
async def test_a_part_that_magic_cannot_read_ends_the_run(tmp_path: Path, adapter) -> None:
    class Unread(PartsRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if self.unread and command[-1].endswith(".tcl"):
                await on_output("File .wafersmith/runs/one/../../cells/bias.mag couldn't be read")
                await on_output("Cell bias is unavailable.  It could not be expanded.")
            return await super().run(command, cwd, on_output, cancel)

    runtime = Unread()
    projects, project = node_project(tmp_path, SKY130)
    runtime.unread = adapter is LayoutVerificationAdapter
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    if adapter is RcTransientAdapter:
        assert job.status == "succeeded", job.error
        runtime.unread = True
        _, job = await run(adapter, runtime, projects, project, layouts)
    assert job.status == "failed"
    assert "Magic could not read the part bias of layout/sky130_inv.mag" in (job.error or "")


async def test_the_log_names_the_folder_of_the_part_that_is_used(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, SKY130)
    draw(Path(project.root) / "cells" / "Amp.mag")
    draw(Path(project.root) / "cells" / "amp.mag")
    draw(Path(project.root) / "amp.mag", shape=2)
    with_parts(project, "amp a0 ../cells")
    _, job = await run(LayoutVerificationAdapter, PartsRuntime(), projects, project)
    assert [line for line in job.logs if "amp" in line] == [
        "[nanomuck] amp.mag is in cells/ and in the project folder; the one in cells/ is used."]


async def test_the_log_names_the_project_folder_only_for_a_file_that_is_there(
        tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, SKY130)
    draw(Path(project.root) / "layout" / "cells" / "amp.mag")
    draw(Path(project.root) / "cells" / "amp.mag", shape=2)
    with_parts(project, "amp a0 cells")
    _, job = await run(LayoutVerificationAdapter, PartsRuntime(), projects, project)
    assert job.status == "succeeded", job.error
    assert [line for line in job.logs if "amp" in line] == []


async def test_a_part_that_is_missing_stops_before_magic(tmp_path: Path) -> None:
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path, SKY130)
    with_parts(project, "bias bias_0", "tail tail_0", "sky130_fd_sc_hd__inv_1 x1")
    for name in ("bias", "tail", "sky130_fd_sc_hd__inv_1"):
        (Path(project.root) / "layout" / f"{name}.mag").unlink()
    runtime.kit = ("sky130_fd_sc_hd__inv_1",)  # Magic finds this one by its name alone
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "failed" and job.error == (
        "These parts of the drawing were not found: bias, tail. Looked in layout/ and in the "
        "project folder. Put their .mag files beside the drawing.")
    assert runtime.drawings == [] and job.commands == []
    assert [command[0] for command in runtime.asked] == ["find"]
    runtime.kit = ("sky130_fd_sc_hd__inv_1", "bias", "tail")
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "succeeded", job.error


OUTSIDE = (" The check reads only files of the project. Put that folder into the project, and give "
           "its place in Magic.")


def is_it(file: str) -> str:
    """The project has a file that Magic would take for the part."""
    return (f" The check reads only files of the project. The project has {file}. Is it the right "
            "one? Then give its place in Magic. If not, put the right file into the project, and "
            "give its place.")


@pytest.mark.parametrize(("uses", "files", "said"), [
    (("quarter Q1 ../../cells",), {},
     "layout/sky130_inv.mag uses ../cells/quarter.mag, which lies outside the project." + OUTSIDE),
    (("half H1",), {"layout/half": ("quarter Q1 ../../cells",)},
     "layout/half.mag uses ../cells/quarter.mag, which lies outside the project." + OUTSIDE),
    # As the start of a layout writes it: both name the folder of the library.
    (("half H1", "quarter Q1 ../../cells"), {"layout/half": ("quarter Q1 ../../cells",)},
     "layout/sky130_inv.mag and layout/half.mag use ../cells/quarter.mag, which lies outside the "
     "project." + OUTSIDE),
    (("mid M1 ../blocks", "quarter Q1 ../../cells"), {"blocks/mid": ("tap T1 ../../more",)},
     "layout/sky130_inv.mag and blocks/mid.mag use ../cells/quarter.mag and ../more/tap.mag, "
     "which lie outside the project. The check reads only files of the project. Put these folders "
     "into the project, and give their places in Magic."),
    (tuple(f"part{n} P{n} ../../cells" for n in range(7)), {},
     "layout/sky130_inv.mag uses " + ", ".join(f"../cells/part{n}.mag" for n in range(5))
     + " and 2 more, which lie outside the project." + OUTSIDE),
    # "That folder" would be the one that holds the project.
    (("quarter Q1 ../..",), {},
     "layout/sky130_inv.mag uses ../quarter.mag, which lies outside the project. The check reads "
     "only files of the project. Put a copy of quarter.mag, and of the parts that it uses, into "
     "the project, and give its place in Magic."),
    (("quarter Q1 ../..", "tap T1 ../../more"), {},
     "layout/sky130_inv.mag uses ../quarter.mag and ../more/tap.mag, which lie outside the "
     "project. The check reads only files of the project. Put copies of quarter.mag and tap.mag, "
     "and of the parts that they use, into the project, and give their places in Magic.")],
    ids=["itself", "a part of it", "both", "two folders", "many", "beside the project",
         "beside the project and in a folder"])
async def test_a_part_outside_the_project_stops_before_magic(
        tmp_path: Path, uses: tuple, files: dict, said: str) -> None:
    """Magic ended with "could not read the part quarter", and nothing said what to do."""
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path, SKY130)
    root = Path(project.root)
    with_parts(project, *uses)
    for name, inside in files.items():
        draw(root / f"{name}.mag", *inside)
    for name in ("quarter", "cells/quarter", "more/tap", *(f"cells/part{n}" for n in range(7))):
        draw(root.parent / f"{name}.mag")
    await stopped(runtime, projects, project, said)


async def stopped(runtime: PartsRuntime, projects, project, said: str, later: str = "") -> None:
    """``later``: what the simulations of the layout say, when it is something else."""
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert (job.status, job.error) == ("failed", said)
    assert runtime.drawings == [] and job.commands == []
    # The simulations of the layout sent the person to the check, which says this only then.
    for adapter in (PostLayoutAdapter, RcTransientAdapter):
        _, job = await run(adapter, runtime, projects, project, layouts)
        assert (job.status, job.error, runtime.drawings) == ("failed", later or said, [])


@pytest.mark.parametrize("found", [
    "from the project folder", "in the main folder", "start-up file", "same name beside",
    "same name in a part"])
async def test_a_part_outside_that_magic_does_not_find_either_stops_before_magic(
        tmp_path: Path, found: str) -> None:
    """Magic 8.3.623 and 8.3.660 looked only from the folder of the copy. They read no start-up
    file of the project, and took no other cell of this name."""
    projects, project = node_project(tmp_path, SKY130)
    root = Path(project.root)
    draw(root.parent / "cells" / "quarter.mag")
    uses, user = ["quarter Q1 ../../cells"], "layout/sky130_inv.mag"
    if found == "from the project folder":   # as Magic wrote the line when it ran there
        uses = ["quarter Q1 ../cells"]
    elif found == "in the main folder":
        uses, user = ["quarter Q1 ../cells"], "sky130_inv.mag"
        (root / project.descriptor["layout"]["source"]).rename(root / user)
        project.descriptor["layout"]["source"] = user
    elif found == "start-up file":
        (root / ".magicrc").write_text("addpath ../cells\n", encoding="utf-8")
    else:
        draw(root / "layout" / "quarter.mag")
        uses = ["half H1", *uses]
    if found == "same name in a part":
        uses, user = ["half H1", "quarter Q1"], "layout/half.mag"
    with_parts(project, *uses)
    if "half H1" in uses:
        draw(root / "layout" / "half.mag",
             "quarter Q1" + " ../../cells" * (user == "layout/half.mag"))
    await stopped(PartsRuntime(), projects, project,
                  f"{user} uses ../cells/quarter.mag, which lies outside the project." + OUTSIDE)


QUARTER = "layout/sky130_inv.mag uses ../cells/quarter.mag, which lies outside the project."
UNCLEAR = "layout:unclear part"  # in a fingerprint


@pytest.mark.parametrize("kit", [(), ("quarter",)], ids=["", "and one in the kit"])
@pytest.mark.parametrize(("files", "said"), [
    ({"quarter": ()}, QUARTER + is_it("quarter.mag")),
    ({"../cells/quarter": ("tap T1",), "../cells/tap": (), "quarter": ("tap T1",), "tap": "other"},
     QUARTER + is_it("quarter.mag")),
    ({"../cells/quarter": ("tap T1",), "../cells/tap": (), "quarter": ("tap T1",)},
     QUARTER + is_it("quarter.mag")),
    ({"../../cells/quarter": (), "cells/quarter": "other"},
     QUARTER.replace("../cells", "../../cells") + is_it("cells/quarter.mag")),
    ({"../sub/quarter": (), "layout/sub/quarter": "other", "cells/mid": ("quarter Q1 ../../sub",)},
     "cells/mid.mag uses ../sub/quarter.mag, which lies outside the project."
     + is_it("layout/sub/quarter.mag"))],
    ids=["in the main folder", "with another part", "without its part", "from the copy",
         "of another line"])
async def test_another_cell_never_stands_for_a_part_outside(
        tmp_path: Path, files: dict, said: str, kit: tuple) -> None:
    """Magic took the quarter.mag of the main folder, and the check said nothing about it."""
    runtime = PartsRuntime()
    runtime.kit = kit
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    draw(root.parent / "cells" / "quarter.mag", shape=7)
    for name, inside in files.items():
        draw(root / f"{name}.mag", *(() if inside == "other" else inside),
             shape=9 if inside == "other" else 1)
    if "cells/mid" in files:
        with_parts(project, "quarter Q0 sub", "mid M1 ../cells")
    else:
        with_parts(project, f"quarter Q1 {'../../..' if 'cells/quarter' in files else '../..'}"
                            "/cells")
    await stopped(runtime, projects, project, said)


@pytest.mark.parametrize(("files", "said"), [
    (("quarter", "tap"),
     "layout/sky130_inv.mag uses ../cells/quarter.mag and ../cells/tap.mag, which lie outside the "
     "project. The check reads only files of the project. The project has quarter.mag and tap.mag. "
     "Are they the right ones? Then give their places in Magic. If not, put the right files into "
     "the project, and give their places."),
    (("tap",),
     QUARTER + OUTSIDE + " layout/sky130_inv.mag uses ../cells/tap.mag, which lies outside the "
     "project. The project has tap.mag. Is it the right one? Then give its place in Magic. If not, "
     "put the right file into the project, and give its place.")], ids=["both", "one of them"])
async def test_of_several_parts_outside_each_one_that_the_project_has_is_named(
        tmp_path: Path, files: tuple, said: str) -> None:
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for name in ("quarter", "tap"):
        draw(root.parent / "cells" / f"{name}.mag")
    for name in files:
        draw(root / f"{name}.mag", shape=9)
    with_parts(project, "quarter Q1 ../../cells", "tap T1 ../../cells")
    await stopped(PartsRuntime(), projects, project, said)


async def test_a_library_file_that_cannot_be_read_counts_as_another_cell(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No run of the project could start, also none that has nothing to do with the layout."""
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    library = draw(root.parent / "cells" / "quarter.mag").resolve()
    draw(root / "quarter.mag")
    with_parts(project, "quarter Q1 ../../cells")
    real = Path.read_bytes

    def closed(path: Path) -> bytes:
        if path.resolve() == library:
            raise PermissionError(13, "Permission denied", str(path))
        return real(path)

    monkeypatch.setattr(Path, "read_bytes", closed)
    assert UNCLEAR in projects.input_fingerprint(project)
    assert [item.path for item in share_list(project, projects).files
            if "quarter" in item.path] == ["../cells/quarter.mag"]
    await stopped(PartsRuntime(), projects, project, QUARTER + is_it("quarter.mag"))


@pytest.mark.parametrize("changed", ["../cells/quarter", "quarter", "../cells/tap"])
async def test_the_same_cell_in_the_main_folder_may_stand_for_the_part(
        tmp_path: Path, changed: str) -> None:
    """Magic takes it by its name. As soon as the two differ, the check is no longer right."""
    projects, project = node_project(tmp_path, SKY130)
    root = Path(project.root)
    for name in ("../cells/quarter", "quarter"):
        file = draw(root / f"{name}.mag", "tap T1")
        file.write_text(file.read_text("utf-8").replace(   # opened and saved in Magic
            "<< metal1", f"timestamp {len(name)}\n<< metal1"), encoding="utf-8")
    for name in ("../cells/tap", "tap"):
        draw(root / f"{name}.mag")
    with_parts(project, "quarter Q1 ../../cells")
    runtime = PartsRuntime()
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "succeeded", job.error
    for change in (False, True):
        if change:
            draw(root / f"{changed}.mag", *(["tap T1"] if "quarter" in changed else []), shape=5)
        for adapter in (PostLayoutAdapter, RcTransientAdapter):
            _, job = await run(adapter, runtime, projects, project, layouts)
            assert job.error == (QUARTER + is_it("quarter.mag") if change else None)


AGAIN = "Verify the current saved layout with DRC + LVS first."
#: The part and the part of it, outside and in the main folder.
LIBRARY = {"../cells/quarter": ["tap T1"], "../cells/tap": [], "quarter": ["tap T1"], "tap": []}


class WithPins(PartsRuntime):
    outline = PLAIN   # so that a check gives the files for a chip


async def still_counts(runtime: PartsRuntime, projects: ProjectService, project: ProjectInfo,
                       layouts: JobManager, job: Job) -> list[str]:
    """What C transient, RC transient, the pages with the results and the files for a chip say of
    a check that has passed. "": it counts."""
    said = [(await run(adapter, runtime, projects, project, layouts))[1].error or ""
            for adapter in (PostLayoutAdapter, RcTransientAdapter)]
    said.append(staleness(job.model_dump(), project.descriptor,
                          projects.input_fingerprint(project)) or "")
    try:
        make(projects, project, job)
    except BlockFilesError as error:
        return [*said, str(error)]
    return [*said, ""]


def all_say(simulations: str) -> list[str]:
    """Nothing takes the old check any more."""
    return [simulations, simulations, FILES_CHANGED,
            f"This layout check is out of date: {FILES_CHANGED}. Run DRC + Extract + LVS again, "
            "then make the block files."]


async def passed(runtime: PartsRuntime, projects: ProjectService, project: ProjectInfo
                 ) -> tuple[JobManager, Job]:
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "succeeded", job.error
    assert await still_counts(runtime, projects, project, layouts, job) == ["", "", "", ""]
    return layouts, job


@pytest.mark.parametrize(("changed", "said"), [
    ({"../cells/quarter": 5, "quarter": 5}, AGAIN),
    ({"../cells/tap": 5, "tap": 5}, AGAIN),
    ({"quarter": 5}, QUARTER + is_it("quarter.mag")),
    ({"tap": 5}, QUARTER + is_it("quarter.mag")),
    ({"../cells/quarter": 5}, QUARTER + is_it("quarter.mag")),
    ({"../cells/tap": 5}, QUARTER + is_it("quarter.mag")),
    ({"quarter": None}, QUARTER + OUTSIDE),
    ({"tap": None}, QUARTER + is_it("quarter.mag")),
    ({"quarter": None, "../cells/quarter": 5}, QUARTER + OUTSIDE)],
    ids=["both", "the part of both", "main folder", "its part", "library", "part of the library",
         "gone from the main folder", "its part is gone", "gone, and the library changed"])
async def test_a_check_ends_when_the_file_that_stood_for_a_part_changes(
        tmp_path: Path, changed: dict, said: str) -> None:
    """The run had no copy of it, so nobody saw it when both files changed."""
    runtime = WithPins()
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for name, uses in LIBRARY.items():
        draw(root / f"{name}.mag", *uses)
    with_parts(project, "quarter Q1 ../../cells")
    layouts, job = await passed(runtime, projects, project)
    for name, shape in changed.items():
        if shape is None:
            (root / f"{name}.mag").unlink()
        else:
            draw(root / f"{name}.mag", *LIBRARY[name], shape=shape)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(said)


@pytest.mark.parametrize("change", [
    "lib/quarter", "../cells/quarter", "lib/tap", "../cells/tap", "layout/lib moved", "lib moved"])
async def test_a_check_ends_when_a_part_comes_to_lie_outside(tmp_path: Path, change: str) -> None:
    """The folder beside the drawing is a link to a library, and lib/ in the main folder has the
    same cells. Or it became such a link after the check: its files were moved to the library."""
    runtime = WithPins()
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    library, moved = root.parent.resolve() / "cells", root / change.partition(" moved")[0]
    for folder in (moved,) if "moved" in change else (library, root / "lib"):
        draw(folder / "quarter.mag", "tap T1")
        draw(folder / "tap.mag")
    if "moved" not in change:
        link(root / "layout" / "lib", library)
    with_parts(project, "quarter Q1 lib")
    layouts, job = await passed(runtime, projects, project)
    assert UNCLEAR not in job.inputFingerprint
    if "moved" in change:
        moved.rename(library)
        link(moved, library)
    else:
        draw(root / f"{change}.mag", *(["tap T1"] if "quarter" in change else []), shape=5)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(
        f"layout/sky130_inv.mag uses {library.as_posix()}/quarter.mag, which lies outside the "
        "project." + OUTSIDE)


async def test_a_check_still_counts_without_the_library(tmp_path: Path) -> None:
    """What Magic took lies in the project. A new check takes the same file then."""
    runtime = WithPins()
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for name, uses in LIBRARY.items():
        draw(root / f"{name}.mag", *uses)
    with_parts(project, "quarter Q1 ../../cells")
    layouts, job = await passed(runtime, projects, project)
    for name in ("quarter", "tap"):
        (root.parent / "cells" / f"{name}.mag").unlink()
    assert await still_counts(runtime, projects, project, layouts, job) == ["", "", "", ""]
    draw(root / "tap.mag", shape=5)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(AGAIN)


async def test_one_change_of_a_file_with_two_names_ends_the_check(tmp_path: Path) -> None:
    runtime = WithPins()
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    library = draw(root.parent / "cells" / "quarter.mag")
    (root / "quarter.mag").hardlink_to(library)
    with_parts(project, "quarter Q1 ../../cells")
    layouts, job = await passed(runtime, projects, project)
    draw(library, shape=5)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(AGAIN)


async def test_a_second_file_of_the_name_ends_a_check_with_a_part_of_the_kit(tmp_path: Path
                                                                             ) -> None:
    runtime = WithPins()
    runtime.kit = ("quarter",)
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    draw(root.parent / "cells" / "quarter.mag")
    with_parts(project, "quarter Q1 ../../cells")
    layouts, job = await passed(runtime, projects, project)
    draw(root / "quarter.mag", shape=5)
    assert await still_counts(runtime, projects, project, layouts, job
                              ) == all_say(QUARTER + is_it("quarter.mag"))
    # Only what reads the layout is old, and so it is when the layout is put right again.
    unclear = projects.input_fingerprint(project)
    layout, spice = job.model_dump(), job.model_dump() | {
        "kind": "analog_simulation",
        "settingsDigest": settings_digest(project.descriptor, "analog_simulation")}
    assert staleness(spice, project.descriptor, unclear) is None
    (root / "quarter.mag").unlink()
    clear, seen = projects.input_fingerprint(project), {"inputFingerprint": dict(unclear)}
    assert staleness(layout, project.descriptor, clear) is None
    assert staleness(layout | seen, project.descriptor, clear) == FILES_CHANGED
    assert staleness(spice | seen, project.descriptor, clear) is None


async def test_a_part_of_the_kit_ends_a_check_only_when_magic_could_take_another_file(
        tmp_path: Path) -> None:
    runtime = WithPins()
    runtime.kit = ("quarter",)
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    library = draw(root.parent.resolve() / "cells" / "quarter.mag")
    source = with_parts(project, "quarter Q1 ../../cells")
    # Nothing new for the records of earlier versions, and the check does not read the library.
    layouts, job = await passed(runtime, projects, project)
    assert UNCLEAR not in job.inputFingerprint
    draw(library, shape=5)
    assert await still_counts(runtime, projects, project, layouts, job) == ["", "", "", ""]
    # Through a link in the project: a file of the project can have been there.
    link(root / "layout" / "lib", library.parent)
    source.write_text(source.read_text("utf-8").replace("Q1 ../../cells", "Q1 lib"), "utf-8")
    layouts, job = await passed(runtime, projects, project)
    draw(root / "quarter.mag", shape=7)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(
        f"layout/sky130_inv.mag uses {library.as_posix()}, which lies outside the project."
        + is_it("quarter.mag"))


async def test_a_shared_project_has_the_file_that_stood_for_a_part(tmp_path: Path) -> None:
    """The receiver has no library beside the project, and is asked nothing that the sender was
    not asked."""
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for name, uses in LIBRARY.items():
        draw(root / f"{name}.mag", *uses)
    with_parts(project, "quarter Q1 ../../cells")
    await passed(WithPins(), projects, project)
    needed = share_list(project, projects).files
    assert {item.path: item.state for item in needed if item.path.endswith(".mag")} == {
        "layout/sky130_inv.mag": "present", "quarter.mag": "present", "tap.mag": "present"}
    suite = DesignSuite(projects, None)
    made = suite.export(project, [item.path for item in needed if item.state == "present"], True)
    (tmp_path / "other").mkdir()
    received = suite.import_bundle(root / made["path"], tmp_path / "other" / "lab")
    runtime = WithPins()
    await passed(runtime, projects, received)
    assert runtime.drawings == [
        {"sky130_inv.mag", "from-project/quarter.mag", "from-project/tap.mag"}] * 2


@pytest.mark.parametrize(("use", "files", "said"), [
    # The library was brought into the project, and the line is still the old one.
    ("quarter Q1 ../../../cells", {"cells/quarter": 1},
     "layout/sky130_inv.mag uses ../../cells/quarter.mag, which is not there. The project has "
     "cells/quarter.mag. Is it the right one? Then give its place in Magic. If not, put the right "
     "file into the project, and give its place."),
    ("quarter Q1 ../../../../cells", {"../cells/quarter": 1},
     "layout/sky130_inv.mag uses ../../../cells/quarter.mag, which is not there. Put the file into "
     "the project, and give its place in Magic."),
    ("quarter Q1 FULL/cells", {"quarter": 1},
     "layout/sky130_inv.mag uses cells/quarter.mag, which is not there. The project has "
     "quarter.mag. Is it the right one? Then give its place in Magic. If not, put the right file "
     "into the project, and give its place."),
    ("quarter Q1 FULL/../cells", {"quarter": 1},
     "layout/sky130_inv.mag uses FULL/../cells/quarter.mag, which is not there. The project has "
     "quarter.mag. Is it the right one? Then give its place in Magic. If not, put the right file "
     "into the project, and give its place."),
    ("quarter Q1 cells", {"cells/quarter": 1, "quarter": 2},
     "layout/sky130_inv.mag uses layout/cells/quarter.mag, which is not there. Two other files "
     "have this name, and they differ: cells/quarter.mag and quarter.mag. Give the place of the "
     "right one in Magic."),
    ("quarter Q1 ../cells", {"../cells/quarter": 1, "quarter": 2},
     "layout/sky130_inv.mag uses cells/quarter.mag, which is not there. Two other files have this "
     "name, and they differ: ../cells/quarter.mag and quarter.mag. Give the place of the right one "
     "in Magic."),
    ("quarter Q1 cells", {"cells/quarter": 1, "quarter": 1}, ""),
    ("quarter Q1 ../cells", {"cells/quarter": 1, "quarter": 2}, "")],
    ids=["seen from the copy", "seen from the copy, outside", "full address",
         "full address outside", "two others", "two others, one outside", "two that are the same",
         "it is there"])
async def test_a_line_that_leads_nowhere_is_not_filled_with_another_cell(
        tmp_path: Path, use: str, files: dict, said: str) -> None:
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path / "lab", SKY130)
    full = linux(Path(project.root))
    with_parts(project, use.replace("FULL", full))
    for name, shape in files.items():
        draw(Path(project.root) / f"{name}.mag", shape=shape)
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert (job.error or "") == said.replace("FULL", full)
    assert len(runtime.drawings) == (not said)


@pytest.mark.parametrize(("sub", "files", "said"), [
    ("", {"cells/tap": 1, "tap": 2},
     "cells/quarter.mag uses cells/tap.mag, quarter.mag uses tap.mag"),
    ("", {"cells/tap": 1}, "cells/quarter.mag uses cells/tap.mag, quarter.mag finds none"),
    ("sub", {"sub/sub/tap": 1},
     "cells/quarter.mag finds none, quarter.mag uses sub/sub/tap.mag")],
    ids=["another one", "none", "none for the first"])
async def test_two_files_that_differ_in_a_part_alone_are_told_apart_by_it(
        tmp_path: Path, sub: str, files: dict, said: str) -> None:
    """The two were called different, and a person who compared them found no difference."""
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for folder in ("cells", "."):
        draw(root / folder / "quarter.mag", f"half H1 {sub}")
        draw(root / folder / sub / "half.mag", f"tap T1 {sub}")
    for name, shape in files.items():
        draw(root / f"{name}.mag", shape=shape)
    with_parts(project, "quarter Q1 cells")
    await stopped(
        PartsRuntime(), projects, project,
        "layout/sky130_inv.mag uses layout/cells/quarter.mag, which is not there. Two other files "
        "have this name: cells/quarter.mag and quarter.mag. They look the same, but their part tap "
        f"differs: {said}. Give the place of the right one in Magic.", AGAIN)


async def test_two_files_that_find_the_same_part_are_the_same_cell(tmp_path: Path) -> None:
    """The check looks for a part in the folder of its line in the main folder too."""
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for name, uses in {"cells/quarter": ["tap T1 sub"], "quarter": ["tap T1 sub"],
                       "sub/tap": []}.items():
        draw(root / f"{name}.mag", *uses)
    with_parts(project, "quarter Q1 cells")
    runtime = WithPins()
    layouts, job = await passed(runtime, projects, project)
    assert runtime.drawings[0] == {"sky130_inv.mag", "cells/quarter.mag", "cells/sub/tap.mag"}
    draw(root / "cells" / "sub" / "tap.mag", shape=5)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(AGAIN)


async def test_a_second_file_that_can_be_meant_needs_a_new_check(tmp_path: Path) -> None:
    runtime = WithPins()
    projects, project = node_project(tmp_path, SKY130)
    with_parts(project, "quarter Q1 cells")
    draw(Path(project.root) / "cells" / "quarter.mag")
    layouts, job = await passed(runtime, projects, project)
    draw(Path(project.root) / "quarter.mag", shape=2)
    assert await still_counts(runtime, projects, project, layouts, job) == all_say(AGAIN)


async def test_a_run_that_was_stopped_says_nothing_about_a_part(tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, SKY130)
    source, root = with_parts(project, "quarter Q1 cells"), Path(project.root)
    for name, shape in {"cells/quarter": 1, "quarter": 2}.items():
        draw(root / f"{name}.mag", shape=shape)
    stopped = asyncio.Event()
    stopped.set()

    async def ignore(line: str) -> None:
        pass

    assert await copy_parts(SKY130, "/pdk", PartsRuntime(), root, source, root / "run",
                            "sky130_inv", ignore, stopped) == []


@pytest.mark.parametrize("adapter", [PostLayoutAdapter, RcTransientAdapter])
async def test_without_an_answer_the_simulation_sends_the_person_to_the_check(tmp_path: Path,
                                                                              adapter) -> None:
    class Away(PartsRuntime):
        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            raise RuntimeUnavailable("The Linux part was stopped.")

    projects, project = node_project(tmp_path, SKY130)
    draw(Path(project.root).parent / "cells" / "quarter.mag")
    with_parts(project, "quarter Q1 ../../cells")
    layouts, _ = await run(LayoutVerificationAdapter, Away(), projects, project)
    _, job = await run(adapter, Away(), projects, project, layouts)
    assert job.error == "Verify the current saved layout with DRC + LVS first."


async def not_stopped(runtime: PartsRuntime, projects, project) -> None:
    runtime.outline = PLAIN
    await passed(runtime, projects, project)
    assert len(runtime.drawings) == 2   # the check and RC transient


@pytest.mark.parametrize("use", [
    "quarter Q1 FULL", "quarter Q1 ~/cells", "quarter Q1 $HOME/cells",
    "quarter Q1 $PDKPATH/libs.ref/mag", "quarter Q1 ../../nowhere"])
async def test_a_part_that_only_magic_can_look_for_is_left_to_magic(tmp_path: Path, use: str
                                                                    ) -> None:
    """With a full address Magic reads the file itself, also one outside the project."""
    projects, project = node_project(tmp_path, SKY130)
    cells = draw(Path(project.root).parent / "cells" / "quarter.mag").parent
    with_parts(project, use.replace("FULL", linux(cells)))
    await not_stopped(PartsRuntime(), projects, project)


async def test_a_part_outside_that_the_kit_has_is_left_to_magic(tmp_path: Path) -> None:
    runtime = PartsRuntime()
    runtime.kit = ("quarter",)
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    draw(root.parent / "cells" / "quarter.mag")
    with_parts(project, "quarter Q1 ../../cells")
    assert magic_parts.parts(root, root / project.descriptor["layout"]["source"]).outside
    await not_stopped(runtime, projects, project)


async def test_a_part_that_only_the_place_of_the_run_leads_to_is_not_left_to_magic(
        tmp_path: Path) -> None:
    """.wafersmith/runs/<run> is deeper in the project than layout/, so Magic read the file of the
    project itself. No copy, no fingerprint and no ZIP had it, also when it was the same cell."""
    projects, project = node_project(tmp_path / "lab", SKY130)
    root = Path(project.root)
    for place in (root.parents[1], root):
        draw(place / "cells" / "quarter.mag")
    with_parts(project, "quarter Q1 ../../../cells")
    runtime = PartsRuntime()
    runtime.kit = ("quarter",)
    await stopped(runtime, projects, project,
                  QUARTER.replace("../cells", "../../cells") + is_it("cells/quarter.mag"))


def linked(place: Path, target: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Windows lets nobody make a link to a file without asking: this stands for one then."""
    try:
        place.symlink_to(target)
    except OSError:
        place.write_bytes(target.read_bytes())
        real = Path.resolve
        monkeypatch.setattr(Path, "resolve", lambda path, strict=False: (
            target if real(path, strict) == place else real(path, strict)))


async def test_a_link_in_the_main_folder_that_leads_out_does_not_stand_for_a_part(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Magic runs there and read the library through it, and nothing noticed when that changed."""
    projects, project = node_project(tmp_path.resolve() / "lab", SKY130)
    root = Path(project.root)
    linked(root / "quarter.mag", draw(root.parent / "cells" / "quarter.mag"), monkeypatch)
    with_parts(project, "quarter Q1 ../../cells")
    await stopped(PartsRuntime(), projects, project, QUARTER + OUTSIDE)


@pytest.mark.parametrize("shape", [0, 1, 2], ids=["none", "the same", "another cell"])
async def test_out_of_reach_asks_the_kit_only_without_another_file(tmp_path: Path, shape: int
                                                                   ) -> None:
    root, runtime = tmp_path / "lab", PartsRuntime()
    top = draw(root / "layout" / "top.mag", "quarter Q1 ../../cells")
    draw(root.parent / "cells" / "quarter.mag")
    if shape:
        draw(root / "quarter.mag", shape=shape)
    parts = magic_parts.parts(root, top)
    assert await out_of_reach(
        SKY130, "/pdk", runtime, root, parts, root / ".wafersmith" / "runs" / "one",
        asyncio.Event()) == parts.outside
    assert (len(parts.outside), len(runtime.asked)) == (shape != 1, not shape)


@pytest.mark.parametrize("adapter", [LayoutVerificationAdapter, RcTransientAdapter])
@pytest.mark.parametrize(("unread", "more"), [
    (("quarter",), ""),
    (("quarter", "tap"), " Magic could not read this part either: tap."),
    (("well", "quarter", "tap"), " Magic could not read these parts either: tap, well.")])
async def test_a_part_outside_that_magic_did_not_find_is_named_with_all_others(
        tmp_path: Path, adapter, unread: tuple, more: str) -> None:
    """The person repaired the one, and heard of the next one only then."""
    class Unread(PartsRuntime):
        kit = ("quarter",)   # so the run does not stop before Magic
        says = adapter is LayoutVerificationAdapter

        async def run(self, command, cwd, on_output, cancel) -> ProcessResult:
            if self.says and command[-1].endswith(".tcl"):
                for name in unread:
                    await on_output(f"File ../../cells/{name}.mag couldn't be read")
            return await super().run(command, cwd, on_output, cancel)

    runtime = Unread()
    projects, project = node_project(tmp_path, SKY130)
    draw(Path(project.root).parent / "cells" / "quarter.mag")
    with_parts(project, "quarter Q1 ../../cells", "tap T1 ~/cells", "well W1 $HOME/cells")
    layouts, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    if adapter is RcTransientAdapter:
        assert job.status == "succeeded", job.error
        runtime.says = True
        _, job = await run(adapter, runtime, projects, project, layouts)
    assert job.error == ("layout/sky130_inv.mag uses ../cells/quarter.mag, which lies outside the "
                         "project." + OUTSIDE + more)


async def test_a_part_behind_a_link_out_of_the_project_is_named_by_its_real_place(
        tmp_path: Path) -> None:
    projects, project = node_project(tmp_path, SKY130)
    library = draw(tmp_path.resolve() / "library" / "quarter.mag")
    link(Path(project.root) / "cells", library.parent)
    with_parts(project, "quarter Q1 ../cells")
    runtime = PartsRuntime()
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert (job.error, runtime.drawings) == (
        f"layout/sky130_inv.mag uses {library.as_posix()}, which lies outside the project."
        + OUTSIDE, [])


async def test_a_part_never_takes_the_place_of_the_drawing(tmp_path: Path) -> None:
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path, SKY130)
    source = with_parts(project)
    source.rename(source.with_name("chip.mag"))
    project.descriptor["layout"]["source"] = "layout/chip.mag"
    with_parts(project, "sky130_inv x1")
    _, job = await run(LayoutVerificationAdapter, runtime, projects, project)
    assert job.status == "failed" and runtime.drawings == []
    assert "layout/chip.mag uses a part with the name sky130_inv" in (job.error or "")


@pytest.mark.parametrize("adapter", [PostLayoutAdapter, RcTransientAdapter])
async def test_a_changed_part_needs_a_new_check(tmp_path: Path, adapter) -> None:
    runtime = PartsRuntime()
    projects, project = node_project(tmp_path, SKY130)
    source = with_parts(project, "bias bias_0")
    layouts, _ = await run(LayoutVerificationAdapter, runtime, projects, project)
    _, job = await run(adapter, runtime, projects, project, layouts)
    assert job.status == "succeeded", job.error
    part = source.with_name("bias.mag")
    part.write_text(part.read_text(encoding="utf-8").replace("0 0 1", "0 0 9"), encoding="utf-8")
    _, job = await run(adapter, runtime, projects, project, layouts)
    assert job.error == "Verify the current saved layout with DRC + LVS first."
