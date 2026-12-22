"""Projects from the time when the program was called SiliconBench and then Wafersmith."""

import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

import pytest
from nanomuckd import earlier_name
from nanomuckd.declared_files import share_list
from nanomuckd.design_suite import BUNDLE, MANIFEST, DesignSuite
from nanomuckd.job_records import read_record, run_folder
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.script_runner import snapshot_project
from nanomuckd.toolchains import lock as locks
from nanomuckd.workspace_ops import WorkspaceOps

OLD_RUN = ".siliconbench/runs/sim-0123456789ab/job.json"


@pytest.fixture
def project(tmp_path, monkeypatch):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    projects = ProjectService()
    made = projects.create(str(tmp_path), "old", "counter")
    run = Path(made.root) / OLD_RUN
    run.parent.mkdir(parents=True)
    run.write_text('{"root": "C:/Users/ada/needle"}', encoding="utf-8")
    return projects, made


def test_the_runs_of_the_old_program_are_kept_but_neither_shown_nor_changed(project):
    projects, made = project
    assert not [item.path for item in projects.list_files(made.root)
                if item.path.startswith(".siliconbench")]
    work = WorkspaceOps(projects)
    assert "needle" not in json.dumps(work.search(made.root, "needle"))
    with pytest.raises(ProjectError):
        work.rename(made.root, OLD_RUN, ".siliconbench/runs/other.json", made.descriptorPath)
    with pytest.raises(ProjectError):
        work.trash(made.root, OLD_RUN, made.descriptorPath)
    assert not [name for name in snapshot_project(Path(made.root)).files if "siliconbench" in name]
    assert (Path(made.root) / OLD_RUN).is_file()


def test_an_old_tool_record_is_read_and_updated_where_it_is(project):
    _, made = project
    folder = Path(made.root)
    old, new = folder / "siliconbench.lock.json", folder / "nanomuck.lock.json"
    assert locks.lock_path(made.descriptorPath) == new                  # a project without one
    old.write_text("not json", encoding="utf-8")
    read = locks.read_lock(locks.lock_path(made.descriptorPath))
    assert read.state == "invalid" and read.path == old      # seen, not taken for "no record"
    with pytest.raises(locks.LockConflict, match="siliconbench.lock.json"):
        lock = _lock()
        locks.write_lock(locks.lock_path(made.descriptorPath), lock)
    locks.write_lock(locks.lock_path(made.descriptorPath), lock, replace_invalid=True)
    assert locks.read_lock(old).state == "valid" and not new.exists()   # one file, not two
    new.write_text("{}", encoding="utf-8")
    assert locks.lock_path(made.descriptorPath) == new                  # the new name goes first


def test_names_of_both_earlier_programs_are_found_the_newest_first(tmp_path):
    assert earlier_name.kept_name(tmp_path, "nanomuck.lock.json", earlier_name.LOCK) == (
        "nanomuck.lock.json")
    for name in ("siliconbench.lock.json", "wafersmith.lock.json", "nanomuck.lock.json"):
        (tmp_path / name).write_text("{}", encoding="utf-8")
        assert earlier_name.kept_name(tmp_path, "nanomuck.lock.json", earlier_name.LOCK) == name


def test_a_build_of_wafersmith_is_still_in_the_project(project):
    """The folder of the builds kept its name, so nothing has to be built again."""
    projects, made = project
    run = Path(made.root) / ".wafersmith/runs/sim-0123456789ab"
    run.mkdir(parents=True)
    (run / "job.json").write_text(json.dumps({
        "id": "sim-0123456789ab", "kind": "simulation", "projectId": "old",
        "projectRoot": made.root, "status": "succeeded", "createdAt": "2026-12-20T10:00:00Z",
        "logs": ["[wafersmith] done"], "artifacts": []}), encoding="utf-8")
    found = run_folder(made.root, "sim-0123456789ab")
    assert found and read_record(found / "job.json")["status"] == "succeeded"


def _lock():
    from test_toolchains import make_lock

    return make_lock()


def test_the_tool_requirements_of_an_old_project_count(project):
    projects, made = project
    suite, folder = DesignSuite(projects, None), Path(made.root)
    old = folder / "siliconbench-suite.json"
    wanted = {"tools": {"verilator": {"enabled": True, "version": "5.020"}}}
    old.write_text(json.dumps({"schemaVersion": 1, **wanted}), encoding="utf-8")
    state = suite.state(made)
    assert state["manifest"]["tools"]["verilator"]["version"] == "5.020"
    assert "siliconbench-suite.json" in projects.input_fingerprint(made)
    wanted["tools"]["verilator"]["version"] = "5.030"
    suite.save(made, wanted, {}, state["sha256"])
    assert "5.030" in old.read_text(encoding="utf-8") and not (folder / MANIFEST).exists()


def old_zip(suite, made, folder: Path, **changed: bytes) -> Path:
    """What Share project of 0.5.0-rc.3 wrote: the same content, the old names."""
    names = [Path(made.descriptorPath).name, "src/counter.sv", "tb/counter_tb.sv", "README.md"]
    result = suite.export(made, names, True)
    target = folder / "from-rc3.zip"
    with ZipFile(Path(made.root) / result["path"]) as new, ZipFile(target, "w") as old:
        files = {name: new.read(name) for name in new.namelist()}
        listed = json.loads(files.pop(BUNDLE))
        files["siliconbench-suite.json"] = files.pop(MANIFEST)
        listed["sha256"]["siliconbench-suite.json"] = listed["sha256"].pop(MANIFEST)
        for name, data in {**files, **changed}.items():
            old.writestr(name, data)
        old.writestr("siliconbench-bundle.json", json.dumps(listed))
    return target


def test_a_zip_shared_from_the_old_program_is_imported_and_checked(project, tmp_path):
    projects, made = project
    suite = DesignSuite(projects, None)
    wanted = {"tools": {"verilator": {"enabled": True, "version": "5.020"}}}
    suite.save(made, wanted, {}, suite.state(made)["sha256"])
    archive = old_zip(suite, made, tmp_path)
    restored = suite.import_bundle(str(archive), str(tmp_path / "recipient"))
    source = Path(restored.root, "src/counter.sv").read_bytes()
    assert hashlib.sha256(source).digest() == hashlib.sha256(
        Path(made.root, "src/counter.sv").read_bytes()).digest()
    assert suite.state(restored)["manifest"]["tools"]["verilator"]["version"] == "5.020"
    # Shared again, it holds each list once, under the new name.
    listed = share_list(restored, projects)
    assert not [item.path for item in [*listed.files, *listed.others]
                if item.path in {*earlier_name.SUITE, *earlier_name.BUNDLE}]
    with pytest.raises(ProjectError, match="Reserved"):
        suite.export(restored, [Path(restored.descriptorPath).name, earlier_name.SUITE[0]], True)
    damaged = old_zip(suite, made, tmp_path, **{"README.md": b"somebody changed this"})
    with pytest.raises(ProjectError, match="changed or damaged"):
        suite.import_bundle(str(damaged), str(tmp_path / "second"))


def test_the_linux_folder_of_a_build_is_the_one_that_its_files_name(tmp_path):
    """The debug path must be the path in COMMANDS and state_in.json, also of a Wafersmith build."""
    assert earlier_name.scratch_directory("asic-1", tmp_path) == "/tmp/nanomuck-flow-asic-1"
    (tmp_path / "resolved.json").write_text(
        '{"SDC": "/tmp/wafersmith-flow-asic-1/top.sdc"}', encoding="utf-8")
    assert earlier_name.scratch_directory("asic-1", tmp_path) == "/tmp/wafersmith-flow-asic-1"
    assert earlier_name.scratch_directory("asic-2", tmp_path) == "/tmp/nanomuck-flow-asic-2"


def test_a_tool_version_installed_by_wafersmith_keeps_its_builds_current(
        project, tmp_path, monkeypatch):
    service, made = project
    monkeypatch.delenv("NANOMUCK_SETTINGS_DIR", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    assert "runtimeGeneration" not in service.input_fingerprint(made)
    old = tmp_path / "local/Wafersmith/runtime-generation.json"
    old.parent.mkdir(parents=True)
    old.write_text('{"generation": "1"}', encoding="utf-8")
    recorded = service.input_fingerprint(made)["runtimeGeneration"]
    assert recorded == hashlib.sha256(old.read_bytes()).hexdigest()
    own = tmp_path / "local/NanoMuck/runtime-generation.json"
    own.parent.mkdir(parents=True)
    own.write_text('{"generation": "2"}', encoding="utf-8")  # NanoMuck installed a version itself
    assert service.input_fingerprint(made)["runtimeGeneration"] != recorded
    assert old.read_text(encoding="utf-8") == '{"generation": "1"}'
