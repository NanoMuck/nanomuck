"""Multi-block assembly: block views, freshness of block builds, macro configuration."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from nanomuckd import blocks
from nanomuckd.freshness import settings_digest
from nanomuckd.guide import chip_guide
from nanomuckd.projects import ProjectService

VIEWS = ["gds/count4.gds", "lef/count4.lef", "nl/count4.nl.v", "pnl/count4.pnl.v",
         "vh/count4.vh", "spice/count4.spice", "spef/nom/count4.nom.spef",
         "spef/min/count4.min.spef", "spef/max/count4.max.spef",
         "lib/nom_tt_025C_1v80/count4__nom_tt_025C_1v80.lib",
         "lib/max_ss_100C_1v60/count4__max_ss_100C_1v60.lib"]


def _project(tmp_path: Path):
    projects = ProjectService()
    return projects, projects.create(str(tmp_path), "Blocks", "multi-block")


def _block_build(project, projects, job_id: str, accepted: bool = True,
                 when: str = "2026-10-08T00:00:01") -> None:
    """A recorded block build as the flow manager writes it, with its final views."""
    view = blocks.block_view(project, "count4")
    run = Path(project.root) / ".wafersmith" / "runs" / job_id
    final = run / "design" / "runs" / job_id / "final"
    for relative in VIEWS:
        (final / relative).parent.mkdir(parents=True, exist_ok=True)
        (final / relative).write_text(relative, encoding="utf-8")
    (run / "job.json").write_text(json.dumps({
        "id": job_id, "kind": "asic_flow", "projectRoot": project.root, "createdAt": when,
        "status": "succeeded" if accepted else "failed", "stage": "complete",
        "runOptions": {"block": "count4"},
        "inputFingerprint": projects.input_fingerprint(view),
        "settingsDigest": settings_digest(view.descriptor, "asic_flow"),
        "buildEvidence": {"accepted": accepted, "policy": "", "checks": []}}),
        encoding="utf-8")


def test_block_view_is_the_block_alone(tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    view = blocks.block_view(project, "count4")
    assert view.descriptor["design"] == {"top": "count4", "sources": ["blocks/count4.v"],
                                         "testbenches": []}
    assert view.descriptor["asic"]["dieArea"] == [0, 0, 60, 60]
    assert "macros" not in view.descriptor["asic"] and view.descriptor["block"] == "count4"
    fingerprint = projects.input_fingerprint(view)
    assert sorted(key for key in fingerprint if key != "runtimeGeneration") == [
        "blocks/count4.v", "descriptor"
    ]
    if "runtimeGeneration" in fingerprint:
        assert fingerprint["runtimeGeneration"] == projects.input_fingerprint(project)[
            "runtimeGeneration"
        ]
    # The top's own fingerprint covers the block RTL, so a block edit stales the top too.
    assert "blocks/count4.v" in projects.input_fingerprint(project)
    with pytest.raises(blocks.BlockError, match="No block named"):
        blocks.block_view(project, "nope")


def test_assembly_rules_are_checked_before_any_run(tmp_path: Path) -> None:
    _, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"]["macros"]["u_c"] = {"block": "missing", "location": [0, 0]}
    with pytest.raises(blocks.BlockError, match="not declared in blocks"):
        blocks.check_assembly(descriptor)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["design"]["sources"].append("blocks/count4.v")
    with pytest.raises(blocks.BlockError, match="synthesised flat"):
        blocks.check_assembly(descriptor)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"]["pdk"] = "sky130B"
    with pytest.raises(blocks.BlockError, match="supported on sky130A, gf180mcuD, ihp-sg13g2"):
        blocks.check_assembly(descriptor)


def test_the_files_of_the_blocks_are_listed_once_and_without_the_design_sources() -> None:
    frame = {"instance": "u_a", "cell": "a", "verilog": "layout/a.v"}
    descriptor = {
        "design": {"top": "t", "sources": ["src/t.v", "layout/b.v"], "testbenches": []},
        "blocks": {"count4": {"sources": ["blocks/count4.v"]}},
        "target": {"blocks": [frame, {**frame, "instance": "u_a2"}, {**frame, "cell": "a_too"},
                              {**frame, "cell": "b", "verilog": "layout/b.v"},
                              "damaged", {"cell": "c"}, {"cell": 5, "verilog": "layout/d.v"}]}}
    assert blocks.block_sources(descriptor) == ["blocks/count4.v", "layout/a.v"]
    assert blocks.frame_files(descriptor) == {"layout/a.v": ("a", "a_too"), "layout/b.v": ("b",)}
    assert blocks.block_sources({"analog": {}}) == [] == blocks.block_sources({"target": None})


def test_only_an_accepted_current_block_build_is_assembled(tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    assert "has not been built" in blocks.latest_block_build(project, projects, "count4")[1]
    _block_build(project, projects, "asic-000000000001", accepted=False)
    assert "not accepted" in blocks.latest_block_build(project, projects, "count4")[1]
    _block_build(project, projects, "asic-000000000002", when="2026-10-08T00:00:02")
    _block_build(project, projects, "asic-000000000003", when="2026-10-08T00:00:03")
    damaged = Path(project.root) / ".wafersmith" / "runs" / "asic-000000000003" / "job.json"
    damaged.write_text(json.dumps({**json.loads(damaged.read_text(encoding="utf-8")),
                                   "runOptions": 5}), encoding="utf-8")
    job, why = blocks.latest_block_build(project, projects, "count4")
    assert why is None and job["id"] == "asic-000000000002"
    _block_build(project, projects, "asic-000000000004", when="2026-10-08T00:00:04")
    stopped = damaged.parent.parent / "asic-000000000004" / "job.json"
    stopped.write_text(json.dumps({**json.loads(stopped.read_text(encoding="utf-8")),
                                   "status": "cancelled"}), encoding="utf-8")
    assert blocks.latest_block_build(project, projects, "count4")[0]["id"] == job["id"]

    design = tmp_path / "design"
    config, used, notes = blocks.macro_config(project, projects, design)
    assert used == {"count4": "asic-000000000002"}
    entry = config["MACROS"]["count4"]
    assert entry["gds"] == ["dir::macros/count4/count4.gds"]
    assert entry["spef"]["max_*"] == ["dir::macros/count4/count4.max.spef"]
    assert set(entry["lib"]) == {"nom_tt_025C_1v80", "max_ss_100C_1v60"}
    assert (design / "macros" / "count4" / "count4.lef").is_file()
    # Origins snap to the sky130 track grid (0.92 x 0.68 um).
    assert entry["instances"] == {"u_a": {"location": [30.36, 50.32], "orientation": "N"},
                                  "u_b": {"location": [149.96, 50.32], "orientation": "N"}}
    assert any("snapped to (30.36, 50.32)" in note for note in notes)
    assert config["PDN_MACRO_CONNECTIONS"] == ["u_a VPWR VGND VPWR VGND",
                                              "u_b VPWR VGND VPWR VGND"]
    assert config["PDN_VPITCH"] == 40 and config["FP_PRUNE_THRESHOLD"] == 25

    source = Path(project.root) / "blocks" / "count4.v"
    source.write_text(source.read_text() + "\n// edited\n")
    assert "out of date" in blocks.latest_block_build(project, projects, "count4")[1]
    with pytest.raises(blocks.BlockError,
                       match=r"search \(Ctrl\+Shift\+P\) for Build block count4"):
        blocks.macro_config(project, projects, design)


def test_a_block_build_is_not_the_project_build(tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000002")
    assert chip_guide(project, projects)["stages"][4]["detail"] == "No complete build yet."


def _rewrite(record: Path, **changes) -> None:
    data = json.loads(record.read_text(encoding="utf-8"))
    record.write_text(json.dumps({**data, **changes}), encoding="utf-8")


def _link(link: Path, target: Path) -> None:
    """A symbolic link, or a junction on Windows (which needs no privilege)."""
    try:
        os.symlink(target, link, target_is_directory=True)
        return
    except (OSError, NotImplementedError):
        pass
    if os.name == "nt":
        done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                              capture_output=True, check=False)
        if done.returncode == 0 and link.exists():
            return
    pytest.skip("this account cannot create directory links")


@pytest.mark.parametrize("forged", ["../../../outside", "absolute", "asic-000000000009", "", 7])
def test_a_block_record_whose_id_is_not_its_folder_is_never_used(tmp_path: Path,
                                                                 forged) -> None:
    """The id went unchecked into the path of the block's views: it could name a folder outside
    the project, whose files were then copied into the top design."""
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    run = Path(project.root) / ".wafersmith" / "runs" / "asic-000000000001"
    outside = tmp_path / "outside"
    shutil.copytree(run, outside)
    _rewrite(run / "job.json", id=str(outside) if forged == "absolute" else forged)
    job, why = blocks.latest_block_build(project, projects, "count4")
    assert job is None and "has not been built" in why
    with pytest.raises(blocks.BlockError, match="has not been built"):
        blocks.macro_config(project, projects, tmp_path / "design")


def test_a_block_run_folder_with_another_name_or_behind_a_link_is_never_used(
        tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    runs = Path(project.root) / ".wafersmith" / "runs"
    # A run folder name that is not a run id.
    (runs / "asic-000000000001").rename(runs / "asic-bad.name")
    _rewrite(runs / "asic-bad.name" / "job.json", id="asic-bad.name")
    assert blocks.latest_block_build(project, projects, "count4")[0] is None
    # A run folder that is a link, to a place outside the project or to another folder inside.
    for index, place in enumerate((tmp_path / "outside", Path(project.root) / "hidden")):
        job_id = f"asic-00000000000{index + 2}"
        _block_build(project, projects, job_id)
        place.mkdir()
        (runs / job_id).rename(place / job_id)
        _link(runs / job_id, place / job_id)
        assert blocks.latest_block_build(project, projects, "count4")[0] is None


@pytest.mark.parametrize("linked", [".wafersmith", ".wafersmith/runs"])
def test_block_builds_that_a_link_keeps_inside_the_project_are_still_used(tmp_path: Path,
                                                                          linked: str) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    root = Path(project.root)
    (root / linked).rename(root / "history")
    _link(root / linked, root / "history")
    job, why = blocks.latest_block_build(project, projects, "count4")
    assert why is None and job["id"] == "asic-000000000001"
    _, used, _ = blocks.macro_config(project, projects, tmp_path / "design")
    assert used == {"count4": "asic-000000000001"}
    assert (tmp_path / "design" / "macros" / "count4" / "count4.gds").is_file()


@pytest.mark.parametrize("linked", [".wafersmith", ".wafersmith/runs"])
def test_block_builds_that_a_link_leads_out_of_the_project_are_not_used(tmp_path: Path,
                                                                        linked: str) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    root = Path(project.root)
    (root / linked).rename(tmp_path / "outside")
    _link(root / linked, tmp_path / "outside")
    job, why = blocks.latest_block_build(project, projects, "count4")
    assert job is None and "has not been built" in why


@pytest.mark.parametrize("linked", ["design/runs/{id}/final", "design/runs/{id}/final/gds",
                                    "design/runs/{id}/final/spef/nom", "design/runs"])
def test_a_block_view_that_leaves_its_run_folder_is_never_copied(tmp_path: Path,
                                                                 linked: str) -> None:
    projects, project = _project(tmp_path)
    job_id = "asic-000000000001"
    _block_build(project, projects, job_id)
    run = Path(project.root) / ".wafersmith" / "runs" / job_id
    inside = run / linked.format(id=job_id)
    outside = tmp_path / "outside"
    inside.rename(outside)
    _link(inside, outside)
    with pytest.raises(blocks.BlockError, match="outside its run folder"):
        blocks.macro_config(project, projects, tmp_path / "design")
    assert not list((tmp_path / "design").rglob("*.gds")) or "gds" not in linked


@pytest.mark.parametrize("how", ["copied", "moved"])
def test_a_block_build_that_came_with_a_copied_or_moved_folder_must_be_built_again(
        tmp_path: Path, how: str) -> None:
    """The folder rule of the other job readers: a saved build counts only in the folder it
    names, so chip assembly takes nothing that came with the folder."""
    (tmp_path / "old").mkdir()
    projects, project = _project(tmp_path / "old")
    _block_build(project, projects, "asic-000000000001")
    new = tmp_path / "new" / "Blocks"
    new.parent.mkdir()
    (shutil.copytree if how == "copied" else shutil.move)(project.root, new)
    here = projects.open(str(new / Path(project.descriptorPath).name))
    assert blocks.latest_block_build(here, projects, "count4") == (
        None, "block count4 has not been built yet")
    design = tmp_path / "design"
    with pytest.raises(blocks.BlockError, match="Build the block first"):
        blocks.macro_config(here, projects, design)
    assert not design.exists()  # no view of the carried build was copied
    _block_build(here, projects, "asic-000000000002", when="2026-10-08T00:00:02")
    assert blocks.macro_config(here, projects, design)[1] == {"count4": "asic-000000000002"}
    # The folder that made the first build (the original, or the folder moved back) uses it.
    if how == "moved":
        shutil.move(new, project.root)
    there = projects.open(project.descriptorPath)
    assert blocks.macro_config(there, projects, design)[1] == {"count4": "asic-000000000001"}


@pytest.mark.parametrize("accepted", [True, False])
def test_a_newer_block_build_from_another_folder_does_not_replace_this_folders_own(
        tmp_path: Path, accepted: bool) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    _block_build(project, projects, "asic-000000000002", accepted=accepted,
                 when="2026-10-08T00:00:02")
    _rewrite(Path(project.root) / ".wafersmith" / "runs" / "asic-000000000002" / "job.json",
             projectRoot=str(tmp_path / "elsewhere"))
    job, why = blocks.latest_block_build(project, projects, "count4")
    assert why is None and job["id"] == "asic-000000000001"
    _, used, _ = blocks.macro_config(project, projects, tmp_path / "design")
    assert used == {"count4": "asic-000000000001"}


@pytest.mark.parametrize("spelling", ["another-case", "forward-slashes", "trailing-separator",
                                      "dot-segments", "extended-prefix"])
def test_a_block_build_saved_under_another_spelling_of_this_folder_is_used(
        tmp_path: Path, spelling: str) -> None:
    """Only builds from another folder have to be made again: one made here is not refused
    because its record spells the folder differently."""
    if os.name != "nt" and spelling in {"another-case", "extended-prefix"}:
        pytest.skip("on Windows only is this another spelling of the same folder")
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    root = project.root
    spelled = {"another-case": root.swapcase(), "forward-slashes": root.replace("\\", "/"),
               "trailing-separator": root + os.sep,
               "dot-segments": os.path.join(root, "blocks", ".."),
               "extended-prefix": "\\\\?\\" + root}
    _rewrite(Path(root) / ".wafersmith" / "runs" / "asic-000000000001" / "job.json",
             projectRoot=spelled[spelling])
    _, used, _ = blocks.macro_config(project, projects, tmp_path / "design")
    assert used == {"count4": "asic-000000000001"}


def test_block_builds_still_count_after_a_case_only_rename_of_the_folder(tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    old = Path(project.root)
    new = old.with_name(old.name.swapcase())
    old.rename(new)
    if not old.exists():
        pytest.skip("this filesystem tells the two spellings apart")
    here = projects.open(str(new / Path(project.descriptorPath).name))
    assert here.root != project.root
    _, used, _ = blocks.macro_config(here, projects, tmp_path / "design")
    assert used == {"count4": "asic-000000000001"}


@pytest.mark.skipif(os.name != "nt", reason="the extended path prefix is a Windows form")
def test_block_builds_count_in_a_folder_opened_through_the_extended_prefix(
        tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    prefixed = projects.open("\\\\?\\" + project.descriptorPath)
    _, used, _ = blocks.macro_config(prefixed, projects, tmp_path / "design")
    assert used == {"count4": "asic-000000000001"}
    # And a build recorded while it was open like that counts when it is opened plainly.
    _block_build(prefixed, projects, "asic-000000000002", when="2026-10-08T00:00:02")
    _, used, _ = blocks.macro_config(project, projects, tmp_path / "design-2")
    assert used == {"count4": "asic-000000000002"}


@pytest.mark.parametrize("saved", ["empty", "missing", "not-text", "relative", "parent",
                                   "inside", "sibling", "network-share", "not-a-path"])
def test_a_block_record_that_names_another_folder_is_neither_used_nor_looked_up(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, saved: str) -> None:
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    root = project.root
    record = Path(root) / ".wafersmith" / "runs" / "asic-000000000001" / "job.json"
    data = json.loads(record.read_text(encoding="utf-8"))
    del data["projectRoot"]
    named = {"empty": "", "not-text": 7, "relative": ".", "parent": str(Path(root).parent),
             "inside": os.path.join(root, "blocks"), "sibling": root + "-2",
             "network-share": "\\\\another-pc\\share\\Blocks",
             "not-a-path": os.path.join(root, "a\x00", "..")}
    if saved != "missing":
        data["projectRoot"] = named[saved]
    record.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(os.path, "samefile",
                        lambda *_: pytest.fail("a saved path was looked up"))
    assert blocks.latest_block_build(project, projects, "count4") == (
        None, "block count4 has not been built yet")


def test_a_spelling_in_another_case_counts_only_where_it_is_the_same_folder(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A case-sensitive directory can hold the original and a copy that differ in case only."""
    projects, project = _project(tmp_path)
    _block_build(project, projects, "asic-000000000001")
    _rewrite(Path(project.root) / ".wafersmith" / "runs" / "asic-000000000001" / "job.json",
             projectRoot=project.root.swapcase())
    monkeypatch.setattr(os.path, "samefile", lambda *_: False)
    assert blocks.latest_block_build(project, projects, "count4") == (
        None, "block count4 has not been built yet")


def test_snap() -> None:
    assert blocks.snap(30, 0.92) == 30.36 and blocks.snap(50, 0.68) == 50.32
    assert blocks.snap(0, 0.92) == 0


def test_blocks_inside_a_chip_are_core_instances(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Chip", "chip-blocks")
    _block_build(project, projects, "asic-000000000003")
    config, used, _ = blocks.macro_config(project, projects, tmp_path / "design")
    # The chip top instantiates the core as "core", so its macros are core.u_a / core.u_b.
    assert set(config["MACROS"]["count4"]["instances"]) == {"core.u_a", "core.u_b"}
    assert config["PDN_MACRO_CONNECTIONS"] == ["core.u_a VPWR VGND VPWR VGND",
                                              "core.u_b VPWR VGND VPWR VGND"]
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["asic"]["pdk"] = "gf180mcuD"
    with pytest.raises(blocks.BlockError, match="pad-ring chip are supported on sky130A only"):
        blocks.check_assembly(descriptor)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"] = {"profile": "tinytapeout-sky130-ttsky26d", "tiles": "1x1"}
    with pytest.raises(blocks.BlockError, match="shuttle target"):
        blocks.check_assembly(descriptor)
