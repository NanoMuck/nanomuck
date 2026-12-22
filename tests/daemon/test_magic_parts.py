from __future__ import annotations

from pathlib import Path

import pytest
from nanomuckd import magic_parts
from nanomuckd.adapters import LayoutVerificationAdapter, PostLayoutAdapter, RcTransientAdapter
from nanomuckd.models import ProjectInfo
from nanomuckd.runtime import ProcessResult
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
    assert parts.elsewhere == ["../../elsewhere/far.mag"]  # outside the project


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
                await on_output("Cell bias couldn't be read")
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
