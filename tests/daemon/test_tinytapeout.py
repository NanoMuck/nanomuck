"""Tiny Tapeout SKY130 target profile (pinned assets; no EDA tools needed)."""

from __future__ import annotations

import json
import zipfile
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.projects import ProjectService
from nanomuckd.targets import tinytapeout as tt
from nanomuckd.targets import wafer_space
from nanomuckd.targets.tt_export import (
    ExportError,
    export_repository,
    export_status,
    latest_accepted_build,
)


def _project(tmp_path: Path):
    projects = ProjectService()
    return projects, projects.create(str(tmp_path), "Tile", "tt-counter")


def test_pinned_assets_verify_and_name_their_sources() -> None:
    manifest = tt.manifest(verify=True)
    assert manifest["shuttle"] == "ttsky26d" and manifest["librelane"] == "3.0.14"
    assert manifest["sources"]["template"]["commit"].startswith("68c3fd3")
    assert manifest["sources"]["support"]["commit"].startswith("01d5d28")


def test_flow_config_is_tiny_tapeouts_merged_configuration(tmp_path: Path) -> None:
    _, project = _project(tmp_path)
    config = tt.flow_config(project.descriptor)
    assert config["DIE_AREA"] == [0.0, 0.0, 161.0, 111.52]
    assert config["FP_DEF_TEMPLATE"] == "dir::target/tinytapeout/tt_block_1x1_pg.def"
    assert config["VDD_PIN"] == "VPWR" and config["GND_PIN"] == "VGND"
    assert config["RT_MAX_LAYER"] == "met4" and config["FP_PDN_VPITCH"] == 38.87
    assert config["DESIGN_NAME"] == "tt_um_wafersmith_counter"
    assert config["CLOCK_PERIOD"] == 20 and "//" not in config


def test_interface_rules() -> None:
    ports = {name: {"direction": d, "width": w} for name, (d, w) in tt.INTERFACE.items()}
    assert tt.interface_errors("tt_um_x", ports) == []
    bad = dict(ports, uo_out={"direction": "output", "width": 4}, extra={"direction": "input",
                                                                          "width": 1})
    errors = tt.interface_errors("counter", bad)
    assert any("tt_um_" in e for e in errors) and any("uo_out" in e for e in errors)
    assert any("unexpected ports: extra" in e for e in errors)


def test_info_yaml_fills_the_official_template(tmp_path: Path) -> None:
    _, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "Ada"
    text = tt.info_yaml(descriptor)
    assert 'top_module:  "tt_um_wafersmith_counter"' in text
    assert 'author:       "Ada"' in text and "clock_hz:     10000000" in text
    assert '    - "tt_um_wafersmith_counter.v"' in text and 'ui[0]: "enable"' in text
    assert "yaml_version: 6" in text
    assert tt.info_errors(project.descriptor) == [tt.NO_AUTHOR] == ["Author is empty"]
    project.descriptor["target"]["info"].update(title=" ", description="")
    project.descriptor["target"]["tiles"] = "8x4"
    project.descriptor["design"]["sources"] = ["a/top.v", "b/top.v"]
    said = tt.info_errors(project.descriptor)
    assert said[:3] == ["Title is empty", "Author is empty", "One-line description is empty"]
    assert said[3].startswith("The tile size 8x4 does not exist on ttsky26d. Choose one of these")
    assert said[4].startswith("Two source files have the same name.") and len(said) == 5


def test_the_messages_use_the_labels_of_the_window() -> None:
    panel = (Path(__file__).parents[2] / "app/src/components/TinyTapeoutPanel.tsx").read_text(
        encoding="utf-8")
    for key, label in tt.INFO_LABELS.items():
        assert f'key: "{key}", label: "{label}"' in panel


def test_target_checks_against_the_official_def(tmp_path: Path) -> None:
    _, project = _project(tmp_path)
    run = tmp_path / "run"
    (run / "final" / "def").mkdir(parents=True)
    template = tt.def_template("1x1").read_text(encoding="utf-8")
    power = ("SPECIALNETS 2 ;\n- VPWR ( * VPWR ) + USE POWER\n  + ROUTED met4 1600 + SHAPE "
             "STRIPE ( 20000 5000 ) ( 20000 100000 ) ;\n- VGND ( * VGND ) + USE GROUND\n  + "
             "ROUTED met4 1600 + SHAPE STRIPE ( 40000 5000 ) ( 40000 100000 ) ;\n"
             "END SPECIALNETS\n")
    final = run / "final" / "def" / "tt_um_wafersmith_counter.def"
    # The template's own SPECIALNETS (pins only) is replaced by routed met4 stripes.
    start, end = template.index("SPECIALNETS"), template.index("END SPECIALNETS") + 16
    final.write_text(template[:start] + power + template[end:], encoding="utf-8")
    (run / "resolved.json").write_text(json.dumps({"DIE_AREA": [0, 0, 161, 111.52]}))
    checks = tt.target_checks(run, project.descriptor)
    assert {c.id: c.status for c in checks.values()} == {
        "tt_tile": "passed", "tt_pins": "passed", "tt_met5": "passed", "tt_power": "passed"}
    moved = template.replace("PLACED ( 143980 111020 )", "PLACED ( 140000 111020 )", 1)
    final.write_text(moved[:start] + power.replace("met4", "met5") + moved[end:],
                     encoding="utf-8")
    checks = tt.target_checks(run, project.descriptor)
    assert checks["tt_pins"].status == "failed" and "clk" in checks["tt_pins"].detail
    assert checks["tt_met5"].status == "failed" and checks["tt_power"].status == "failed"


def _fake_build(project, projects: ProjectService, accepted: bool = True) -> str:
    job_id = "asic-tt0001"
    run = Path(project.root) / ".wafersmith" / "runs" / job_id
    (run / "design" / "runs" / job_id / "final" / "gds").mkdir(parents=True, exist_ok=True)
    (run / "design" / "runs" / job_id / "final" / "gds" / "tile.gds").write_bytes(b"GDS")
    (run / "design" / "config.json").write_text(json.dumps(tt.flow_config(project.descriptor)),
                                                encoding="utf-8")
    (run / "job.json").write_text(json.dumps({
        "id": job_id, "kind": "asic_flow", "projectRoot": project.root, "status":
        "succeeded" if accepted else "failed", "stage": "gds", "createdAt": "2026-10-07T00:00",
        "inputFingerprint": projects.input_fingerprint(project),
        "toolVersions": {"target": f"{tt.PROFILE} (1x1)",
                         "targetBuildDigest": tt.build_digest(project.descriptor)},
        "buildEvidence": {"accepted": accepted, "policy": "", "checks": []},
        "error": None if accepted else "Build not accepted: LVS missing",
    }), encoding="utf-8")
    return job_id


def test_export_refuses_without_a_fresh_accepted_build(tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "Ada"
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    with pytest.raises(ExportError, match="No Tiny Tapeout build"):
        export_repository(project, projects)
    _fake_build(project, projects, accepted=False)
    with pytest.raises(ExportError, match="not accepted"):
        export_repository(project, projects)
    _fake_build(project, projects)
    # A build that was cancelled afterwards says nothing; one that failed or still runs refuses.
    record = Path(project.root) / ".wafersmith" / "runs" / "asic-tt0001" / "job.json"
    later = record.parent.parent / "asic-tt0002"
    later.mkdir()
    for status in ("cancelled", "failed", "running"):
        (later / "job.json").write_text(json.dumps({
            **json.loads(record.read_text(encoding="utf-8")), "id": "asic-tt0002",
            "status": status, "createdAt": "2026-10-07T01:00", "buildEvidence": None}),
            encoding="utf-8")
        if status == "cancelled":
            assert latest_accepted_build(project, projects)["id"] == "asic-tt0001"
        else:
            with pytest.raises(ExportError, match="not accepted"):
                latest_accepted_build(project, projects)
    (later / "job.json").unlink()
    source = Path(project.root) / "src" / "tt_um_wafersmith_counter.v"
    source.write_text(source.read_text() + "\n// edited\n")
    with pytest.raises(ExportError, match="stale"):
        export_repository(project, projects)


@pytest.mark.parametrize("status", ["succeeded", "failed", "running", "queued"])
def test_a_run_that_makes_no_chip_does_not_hide_the_accepted_tile(tmp_path: Path, status) -> None:
    """"Check the timing" is a build that ends after the gates. The tile that was accepted before it
    stays the one for the export; so it does after the build of a block or of an experiment."""
    projects, project = _project(tmp_path)
    built = _fake_build(project, projects)
    record = Path(project.root) / ".wafersmith" / "runs" / built / "job.json"
    later = record.parent.parent / "asic-tt0002"
    later.mkdir()
    for more in ({"runOptions": {"toStep": "OpenROAD.STAPrePNR"},
                  "stage": "partial" if status == "succeeded" else "synthesis"},
                 {"runOptions": {"block": "ram"}}, {"experiment": {"id": "e"}}):
        (later / "job.json").write_text(json.dumps({
            **json.loads(record.read_text(encoding="utf-8")), "id": "asic-tt0002",
            "status": status, "createdAt": "2026-10-07T01:00", "buildEvidence": None, **more}),
            encoding="utf-8")
        assert latest_accepted_build(project, projects)["id"] == built, more
    # A whole build after it counts, and alone such a run is no build of the tile.
    record.unlink()
    with pytest.raises(ExportError, match="No Tiny Tapeout build exists yet"):
        latest_accepted_build(project, projects)


@pytest.mark.parametrize(("day", "last", "written"), [
    ("2999-12-31", "Submit through the Tiny Tapeout app before the shuttle deadline",
     "3. Submit through the Tiny Tapeout app before the shuttle deadline. Check the current\n"
     "   deadline and price there.\n"),
    ("2026-11-30", "This round closed on 2026-11-30: keep the export and look for the next "
                   "round on tinytapeout.com",
     "3. This round closed on 2026-11-30. Keep this folder and look for the next round on\n"
     "   tinytapeout.com.\n")])
def test_the_last_step_after_an_export_fits_the_date(tmp_path: Path, monkeypatch, day: str,
                                                     last: str, written: str) -> None:
    projects, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "Ada"
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    _fake_build(project, projects)
    monkeypatch.setitem(tt.SHUTTLES, tt.PROFILE, replace(tt.DEFAULT, deadline=day))
    result = export_repository(project, projects)
    assert result["next"][-1] == last
    bringup = (Path(project.root) / result["path"] / "docs/bringup.md").read_text(encoding="utf-8")
    assert f"\n{written}\n## External hardware\n" in bringup
    assert bringup.count("deadline") == (0 if "closed" in last else 2)


def test_export_writes_the_official_layout(tmp_path: Path) -> None:
    projects, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "Ada"
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    _fake_build(project, projects)
    # Datasheet text may change without a rebuild.
    edited = json.loads(json.dumps(project.descriptor))
    edited["target"]["info"]["description"] = "Up/down counter"
    project = projects.save_settings(project.descriptorPath, project.descriptor, edited)
    result = export_repository(project, projects)
    out = Path(project.root) / result["path"]
    for name in ("info.yaml", "src/tt_um_wafersmith_counter.v", "src/config.json",
                 ".github/workflows/gds.yaml", "test/tb.v", "test/test.py", "test/Makefile",
                 "docs/info.md", "docs/bringup.md", "LICENSE", "NANOMUCK_EVIDENCE.json"):
        assert (out / name).is_file(), name
    assert not (out / "src" / "project.v").exists()
    assert "tt_um_wafersmith_counter user_project" in (out / "test" / "tb.v").read_text()
    assert "PROJECT_SOURCES = tt_um_wafersmith_counter.v" in (out / "test/Makefile").read_text()
    assert "uses: TinyTapeout/tt-gds-action@ttsky26d" in (
        out / ".github/workflows/gds.yaml").read_text()
    config = (out / "src" / "config.json").read_text()
    assert '"CLOCK_PERIOD": 20' in config and "DO NOT EDIT" in config
    evidence = json.loads((out / "NANOMUCK_EVIDENCE.json").read_text())
    assert evidence["localBuild"]["job"] == "asic-tt0001"
    assert "not a shuttle acceptance" in evidence["note"]
    with zipfile.ZipFile(Path(project.root) / result["zip"]) as archive:
        assert any(name.endswith("info.yaml") for name in archive.namelist())


NOTHING_MORE = "None required beyond the Tiny Tapeout demo board."


@pytest.mark.parametrize(("given", "said"), [
    (None, NOTHING_MORE), ("  ", NOTHING_MORE),
    (" QSPI Pmod <flash & RAM> on `uio`; load 100 % of it first. \n",
     "QSPI Pmod <flash & RAM> on `uio`; load 100 % of it first.")])
def test_the_export_names_the_hardware_the_chip_needs(tmp_path: Path, given, said) -> None:
    projects, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "Ada"
    if given is not None:
        descriptor["target"]["info"]["externalHardware"] = given
    project = projects.save_settings(project.descriptorPath, project.descriptor, descriptor)
    build = _fake_build(project, projects)
    out = Path(project.root) / export_repository(project, projects)["path"]
    section = f"\n## External hardware\n\n{said}\n"
    info, bringup = ((out / "docs" / name).read_text(encoding="utf-8")
                     for name in ("info.md", "bringup.md"))
    assert info.endswith(section)
    # Before the steps: the hardware is plugged in before the board gets power.
    assert bringup.index(section) < bringup.index("\n## First power-up on the demo board\n")
    # Another text needs another export and no new build.
    assert export_status(project, projects, build)[1] is None
    edited = json.loads(json.dumps(project.descriptor))
    edited["target"]["info"]["externalHardware"] = "A logic analyser."
    project = projects.save_settings(project.descriptorPath, project.descriptor, edited)
    assert "export again" in export_status(project, projects, build)[1]


def test_precheck_results_are_parsed(tmp_path: Path) -> None:
    results = tmp_path / "results.xml"
    results.write_text(
        '<testsuites><testsuite name="Tiny Tapeout Prechecks">'
        '<testcase name="Magic DRC" time="1"/>'
        '<testcase name="Pin check" time="1"><error message="pin clk moved">tb</error></testcase>'
        "</testsuite></testsuites>", encoding="utf-8")
    assert tt.parse_precheck(results) == [("Magic DRC", None), ("Pin check", "pin clk moved")]
    assert tt.precheck_script().name == "tt-precheck.sh" and tt.precheck_script().is_file()
    script = tt.precheck_script().read_bytes()
    assert b"\r\n" not in script and b'realpath "$4"' in script


def test_gf180_shuttle_uses_its_own_pins_and_libraries(tmp_path: Path) -> None:
    gf = tt.SHUTTLES["tinytapeout-gf180-ttgf26c"]
    manifest = tt.manifest(verify=True, shuttle=gf)
    assert manifest["shuttle"] == "ttgf26c" and manifest["pdk"] == "gf180mcuD"
    assert manifest["sources"]["template"]["commit"].startswith("e0d770f")
    project = ProjectService().create(str(tmp_path), "GF", "ttgf-counter")
    assert tt.shuttle_of(project.descriptor) is gf
    config = tt.flow_config(project.descriptor)
    assert config["DIE_AREA"] == [0.0, 0.0, 346.64, 160.72]
    assert config["FP_DEF_TEMPLATE"] == "dir::target/tinytapeout/tt_block_1x1_pgvdd.def"
    assert config["RT_MAX_LAYER"] == "Metal4"
    # tt-support-tools' GF180 settings: 3.3 V libraries and corners, never the 5 V defaults.
    assert config["VDD_PIN_VOLTAGE"] == 3.3 and config["DEFAULT_CORNER"] == "nom_tt_025C_3v30"
    assert config["LIB_SLOWEST"].endswith("ss_125C_3v00.lib")
    assert "max_ss_125C_3v00" in config["STA_CORNERS"]
    assert gf.precheck_pdk.startswith("e8daeda") and gf.tt_args == "--gf"
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["tiles"] = "6x2"  # a SKY130 size, not offered on GF180
    with pytest.raises(tt.TargetError, match="Tiles must be one of 1x1"):
        tt.flow_config(descriptor)


def test_status_of_a_target_without_asic_is_a_list_and_not_a_crash(tmp_path: Path) -> None:
    _, project = _project(tmp_path)
    descriptor = json.loads(json.dumps(project.descriptor))
    descriptor["target"]["info"]["author"] = "Ada"
    del descriptor["asic"]
    assert tt.info_errors(descriptor) == [tt.NO_ASIC]
    with pytest.raises(tt.TargetError, match="Digital ASIC build"):
        tt.flow_config(descriptor)
    assert "clock_hz:     10000000" in tt.info_yaml(descriptor)  # its own clock is enough
    del descriptor["target"]["info"]["clockHz"]
    with pytest.raises(tt.TargetError, match="Digital ASIC build"):
        tt.info_yaml(descriptor)
    del descriptor["design"]
    assert tt.info_errors(descriptor) == [tt.NO_ASIC, tt.NO_DESIGN]
    for reader in (tt.flow_config, tt.info_yaml):
        with pytest.raises(tt.TargetError):
            reader(descriptor)


def test_every_round_says_what_a_project_needs_for_it() -> None:
    rounds = tt.rounds()
    assert [item["profile"] for item in rounds] == list(tt.SHUTTLES)
    ihp = next(item for item in rounds if item["shuttle"] == "ttihp27a")
    assert (ihp["pdk"], ihp["scl"]) == ("ihp-sg13cmos5l", "sg13cmos5l_stdcell")
    assert ihp["process"] == "IHP SG13CMOS5L" and ihp["deadline"] == "2027-03-08"
    assert ihp["tiles"][0] == "1x1" and "8x4" in ihp["tiles"]
    json.dumps(rounds)


def test_the_schema_names_process_and_library_of_every_round() -> None:
    """Project settings read them from the schema: they must be the ones the service builds with."""
    target = json.loads((Path(__file__).parents[2] / "schemas/project.schema.json").read_text(
        encoding="utf-8"))["properties"]["target"]
    noted = target["x-profiles"]
    assert list(noted) == target["properties"]["profile"]["enum"]
    assert set(noted) == set(tt.SHUTTLES) | set(wafer_space.RUNS)
    for profile, shuttle in tt.SHUTTLES.items():
        assert (noted[profile]["pdk"], noted[profile]["scl"]) == (shuttle.pdk, shuttle.scl)
    for profile in wafer_space.RUNS:
        assert noted[profile]["pdk"] == "gf180mcuD"
        assert noted[profile]["scl"] == {name: domain.scl
                                         for name, domain in wafer_space.DOMAINS.items()}
    fields = set().union(*(item["fields"] for item in noted.values()))
    assert fields | {"profile"} == set(target["properties"])


@pytest.mark.parametrize("item", tt.rounds(), ids=lambda item: item["shuttle"])
def test_what_the_window_writes_is_a_tile_of_the_round(tmp_path: Path, item: dict) -> None:
    projects = ProjectService()
    descriptor = projects.create(str(tmp_path), "Own", "counter").descriptor
    descriptor["design"]["top"] = "tt_um_own"
    descriptor["target"] = {"profile": item["profile"], "tiles": item["tiles"][-1],
                            "info": {"title": "Own", "clockHz": 12_500_000}}
    descriptor["asic"] = {"flow": "librelane", "pdk": item["pdk"], "scl": item["scl"],
                          "clock": {"port": "clk", "periodNs": 80}}
    projects._validate(descriptor)
    assert tt.info_errors(descriptor) == ["Author is empty", "One-line description is empty"]
    config = tt.flow_config(descriptor)
    assert config["DIE_AREA"] == tt.tile_area(item["tiles"][-1], tt.SHUTTLES[item["profile"]])
    assert config["CLOCK_PERIOD"] == 80


@pytest.mark.parametrize(("gone", "said"), [
    (["asic"], [tt.NO_ASIC]), (["asic", "design", "simulation"], [tt.NO_ASIC, tt.NO_DESIGN])])
def test_every_view_opens_for_a_target_without_a_part(tmp_path: Path, gone: list[str],
                                                      said: list[str]) -> None:
    _, project = _project(tmp_path)
    path = Path(project.descriptorPath)
    descriptor = json.loads(path.read_text(encoding="utf-8"))
    for part in gone:
        del descriptor[part]
    path.write_text(json.dumps(descriptor), encoding="utf-8")
    client = TestClient(app)
    for route in ("targets/tinytapeout", "projects/overview", "projects/guide"):
        answer = client.get(f"/api/v1/{route}", params={"descriptorPath": str(path)})
        assert answer.status_code == 200, (route, answer.text)
    status = client.get("/api/v1/targets/tinytapeout", params={"descriptorPath": str(path)}).json()
    assert set(said) <= set(status["infoErrors"])
    assert status["ready"] is False
