"""Process-node registry: model loading per node, pinned signoff assets, installation probe."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from nanomuckd import pdks
from nanomuckd.adapters.librelane import STAGES, LibreLaneAdapter
from nanomuckd.events import EventHub
from nanomuckd.jobs import FlowJobManager
from nanomuckd.librelane_vars import LibreLaneCatalogue
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.base import Runtime
from nanomuckd.runtime.wsl import LOOK, WslRuntime
from test_librelane_vars import CatalogueRuntime, _finish

ROOT = "/opt/siliconbench/pdks"


def test_model_header_maps_generic_corners_to_each_node() -> None:
    assert pdks.spice_model_header("sky130A", ROOT, "sf").splitlines()[1] == (
        f'.lib "{ROOT}/sky130A/libs.tech/ngspice/sky130.lib.spice" sf')
    gf180 = pdks.spice_model_header("gf180mcuD", ROOT, "tt").splitlines()
    assert gf180[1] == f'.include "{ROOT}/gf180mcuD/libs.tech/ngspice/design.ngspice"'
    assert gf180[2] == f'.lib "{ROOT}/gf180mcuD/libs.tech/ngspice/sm141064.ngspice" typical'
    assert pdks.spice_model_header("ihp-sg13g2", ROOT, "ff").splitlines()[1].endswith(
        'models/cornerMOSlv.lib" mos_ff')
    with pytest.raises(ValueError, match="no xx corner"):
        pdks.spice_model_header("sky130A", ROOT, "xx")
    with pytest.raises(ValueError, match="no analog model support"):
        pdks.spice_model_header("asap7", ROOT, "tt")


def test_analog_requirements_include_compiled_osdi_models() -> None:
    ihp = pdks.analog_requirements("ihp-sg13g2", ROOT)
    assert ihp["compiled model psp103.osdi"] == (
        f"{ROOT}/ihp-sg13g2/libs.tech/ngspice/osdi/psp103.osdi")
    assert "Xschem configuration" not in ihp
    assert "Xschem configuration" in pdks.analog_requirements("ihp-sg13g2", ROOT,
                                                               schematic=True)
    assert "model setup" in pdks.analog_requirements("gf180mcuD", ROOT)


def test_predictive_node_is_never_fabricable_or_supported() -> None:
    asap7 = pdks.node("asap7")
    assert asap7 is not None and not asap7.fabricable and asap7.status == "learning"
    assert asap7.domains["digital"].status == "experimental"  # ORFS learning flow
    assert all(d.status == "unsupported" for k, d in asap7.domains.items() if k != "digital")
    for profile in pdks.NODES.values():
        assert profile.fabricable == bool(profile.routes)


def test_each_kit_says_which_transistor_is_fast_in_a_mixed_corner() -> None:
    """The two letters mean the opposite in SKY130, as the currents of one transistor show."""
    fast = {name: profile.summary()["fastTransistor"] for name, profile in pdks.NODES.items()}
    assert fast == {
        "sky130A": {"sf": "n", "fs": "p"},
        "gf180mcuD": {"sf": "p", "fs": "n"},
        "ihp-sg13g2": {"sf": "p", "fs": "n"},
        "ihp-sg13cmos5l": {"sf": "p", "fs": "n"},
        "asap7": {}}


def test_the_sentences_about_a_node_name_no_commit() -> None:
    """Process nodes shows them; the revision itself is in docs/PDKS.md."""
    said = [text for entry in pdks.NODES.values()
            for text in (*entry.notes, *(domain.detail for domain in entry.domains.values()))]
    assert len(said) > 20
    assert [text for text in said
            if re.search(r"\b(?=\w*[a-f])(?=\w*\d)[0-9a-f]{7,40}\b", text)] == []


def test_pinned_klayout_deck_verifies_and_detects_tampering(tmp_path: Path,
                                                            monkeypatch) -> None:
    deck, manifest = pdks.verified_asset("gf180mcu/klayout-drc")
    assert (deck / "gf180mcu.drc").is_file()
    assert manifest["defines"]["metal_level"] == "5LM"
    copy = tmp_path / "gf180mcu" / "klayout-drc"
    shutil.copytree(deck, copy)
    monkeypatch.setattr(pdks, "asset_dir", lambda relative: tmp_path / relative)
    assert pdks.verified_asset("gf180mcu/klayout-drc")[0] == copy
    with (copy / "gf180mcu.drc").open("a", encoding="utf-8") as handle:
        handle.write("\n# edited\n")
    with pytest.raises(ValueError, match="changed or missing"):
        pdks.verified_asset("gf180mcu/klayout-drc")


class FileRuntime(Runtime):
    def __init__(self, root: Path) -> None:
        self.root = root

    def status(self) -> RuntimeStatus:
        return RuntimeStatus(type="linux", status="available", detail="test")

    async def tool_version(self, executable: str) -> str | None:
        return None

    async def run(self, *_: object) -> None:
        raise AssertionError("only files are asked for")

    def default_pdk_root(self) -> str:
        return str(self.root)

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        p = Path(path)
        return p.read_text(encoding="utf-8") if p.is_file() else None

    async def path_is_file(self, path: str) -> bool:
        return Path(path).is_file()

    async def path_is_dir(self, path: str) -> bool:
        return Path(path).is_dir()


def test_installation_reports_pin_and_missing_osdi(tmp_path: Path) -> None:
    profile = pdks.NODES["ihp-sg13g2"]
    base = tmp_path / "ihp-sg13g2"
    (base / "libs.ref" / "sg13g2_stdcell").mkdir(parents=True)
    (base / "SOURCES").write_text(f"IHP-Open-PDK {profile.librelane_pin}\n", encoding="utf-8")
    for path in pdks.analog_requirements(profile.id, str(tmp_path)).values():
        if not path.endswith("mosvar.osdi"):
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).touch()
    state = asyncio.run(pdks.installation(profile, FileRuntime(tmp_path)))
    assert state["installed"] and state["pinMatches"]
    assert state["scls"] == {"sg13g2_stdcell": True}
    assert not state["analogReady"]
    assert state["missing"] == ["compiled model mosvar.osdi"]
    missing = asyncio.run(pdks.installation(pdks.NODES["gf180mcuD"], FileRuntime(tmp_path)))
    assert not missing["installed"] and "How to install" in missing["detail"]


@pytest.fixture
def gf180(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "pdks"
    (root / "gf180mcuD" / "libs.tech" / "librelane").mkdir(parents=True)
    (root / "gf180mcuD" / "libs.tech" / "librelane" / "config.tcl").touch()
    (root / "gf180mcuD" / "libs.ref" / "gf180mcu_fd_sc_mcu7t5v0").mkdir(parents=True)
    monkeypatch.setenv("NANOMUCK_PDK_ROOT", str(root))


async def test_gf180_build_uses_the_pinned_foundry_drc_deck(tmp_path: Path, gf180: None) -> None:
    projects = ProjectService()
    runtime = CatalogueRuntime()
    adapter = LibreLaneAdapter(runtime, projects, LibreLaneCatalogue(runtime, projects))
    manager = FlowJobManager(adapter, EventHub(), projects, STAGES)
    project = projects.create(str(tmp_path), "Node", "gf180-node")
    assert project.descriptor["asic"]["pdk"] == "gf180mcuD"

    job = await _finish(manager, (await manager.create(
        project, options={"toStep": "Yosys.Synthesis"})).id)
    assert job.status == "succeeded", job.error
    config = json.loads((Path(project.root) / job.generatedConfig).read_text(encoding="utf-8"))
    assert config["KLAYOUT_DRC_RUNSET"] == "dir::pdk/klayout-drc/gf180mcu.drc"
    assert config["KLAYOUT_DRC_DEFINES"]["metal_top"] == "11K"
    design = Path(project.root) / job.generatedConfig
    assert (design.parent / "pdk" / "klayout-drc" / "gf180mcu.drc").is_file()
    assert job.toolVersions["klayoutDrcDeck"].endswith("@ac7d869")


# ---------------------------------------------------------------- one question for all files

def _installed_kits(root: Path) -> list[str]:
    """Two kits as they lie on the disk: GF180MCU complete, SKY130 without one library."""
    for node_id, scls in (("gf180mcuD", None), ("sky130A", ["sky130_fd_sc_hd"])):
        profile = pdks.NODES[node_id]
        base = root / node_id
        for scl in scls if scls is not None else profile.scls:
            (base / "libs.ref" / scl).mkdir(parents=True)
        (base / "SOURCES").write_text(f"open_pdks {profile.librelane_pin}\n", encoding="utf-8")
        for path in pdks.analog_requirements(node_id, root.as_posix()).values():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text("x", encoding="utf-8")
    return ["gf180mcuD", "sky130A"]


class _DiskRuntime(Runtime):
    """Files of this computer, and a count of the questions."""

    def __init__(self, root: Path) -> None:
        self.root, self.questions = root, 0

    def status(self):
        return SimpleNamespace(status="available")

    def default_pdk_root(self) -> str:
        return self.root.as_posix()

    async def tool_version(self, executable: str) -> str | None:
        raise AssertionError("only files are asked for")

    async def run(self, command, cwd, on_output, cancel):
        raise AssertionError("only files are asked for")

    async def path_is_file(self, path: str) -> bool:
        self.questions += 1
        return await super().path_is_file(path)

    async def path_is_dir(self, path: str) -> bool:
        self.questions += 1
        return await super().path_is_dir(path)

    async def read_text(self, path: str, limit: int = 65536) -> str | None:
        self.questions += 1
        return await super().read_text(path, limit)


def test_all_kits_are_looked_up_with_one_question(tmp_path, monkeypatch) -> None:
    """Every question starts wsl.exe. One after the other they took 27 seconds on a small PC."""
    monkeypatch.setattr(pdks, "pdk_root", lambda pdk, runtime: tmp_path.as_posix())
    there = _installed_kits(tmp_path)

    class AtOnce(_DiskRuntime):
        looks = 0

        async def look(self, files, folders, texts):
            found = await Runtime.look(self, files, folders, texts)
            self.looks, self.questions = self.looks + 1, 0
            return found

    slow, quick = _DiskRuntime(tmp_path), AtOnce(tmp_path)
    old = [asyncio.run(pdks.installation(profile, slow)) for profile in pdks.NODES.values()]
    new = asyncio.run(pdks.installations(quick))
    assert new == old
    assert [p for p, one in zip(pdks.NODES, new, strict=True) if one["installed"]] == sorted(
        there, key=list(pdks.NODES).index)
    assert dict(zip(pdks.NODES, new, strict=True))["sky130A"]["scls"] == {
        "sky130_fd_sc_hd": True, "sky130_fd_sc_hvl": False}
    assert slow.questions > 10
    assert (quick.looks, quick.questions) == (1, 0)


def test_wsl_reads_the_answers_to_many_questions(monkeypatch) -> None:
    runtime = WslRuntime.__new__(WslRuntime)
    asked = []

    async def capture(command, limit=None):
        asked.append(command)
        return 0, "f0\nd2\nt3\nt3 open_pdks abc 1\nt3 \nt3 last\nt9 other\nsomething else\nt4\n"

    monkeypatch.setattr(runtime, "_capture", capture, raising=False)
    there, texts = asyncio.run(runtime.look(["/a", "/b"], ["/c"], ["/d", "/e", "/f"]))
    assert len(asked) == 1
    assert asked[0][4:] == ["f/a", "f/b", "d/c", "t/d", "t/e", "t/f"]
    assert '"' not in asked[0][2]
    assert there == {"/a", "/c"}
    assert texts == {"/d": "open_pdks abc 1\n\nlast\n", "/e": ""}


@pytest.mark.skipif(shutil.which("sh") is None, reason="needs sh")
def test_the_question_to_linux_is_right(tmp_path) -> None:
    """The small program itself, in any sh."""
    (tmp_path / "two words.txt").write_bytes(b"one * 1\n\n  two\\x")
    (tmp_path / "empty").write_bytes(b"")
    base = tmp_path.as_posix()
    asked = [f"f{base}/two words.txt", f"f{base}", f"d{base}", f"d{base}/none",
             f"t{base}/two words.txt", f"t{base}/none", f"t{base}/empty"]
    done = subprocess.run(["sh", "-c", LOOK, "look", *asked], capture_output=True, text=True,
                          check=False, timeout=60)
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == ["f0", "d2", "t4", "t4 one * 1", "t4 ", "t4   two\\x", "t6"]
