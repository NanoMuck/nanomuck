"""A project file ends in .nanomuck, or in .sbproj from an older version. Everything that reads a
project has to know both: a place that knows one would call the other half of the projects none."""

from __future__ import annotations

import ast
import importlib.util
import json
import re
import shutil
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from nanomuckd import app as service
from nanomuckd import project_trust, tools
from nanomuckd.design_suite import DesignSuite
from nanomuckd.diagnostics import DiagnosticsService, PreviewRequest
from nanomuckd.interop import import_rtl
from nanomuckd.models import RtlImportRequest, ToolLaunchRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.project_file import (
    ENDINGS,
    OLD_ENDING,
    PROJECT_ENDING,
    is_project_file,
    project_files,
)
from nanomuckd.projects.templates import KEEPS_OLD_ENDING, RELEASE
from nanomuckd.updates.activity import native_tools_source

IDE = {"Origin": "http://tauri.localhost"}
SERVICE = Path(service.__file__).parent


def with_ending(folder: Path, ending: str, template: str = "counter") -> Path:
    """The file of a project that came from somewhere else and has this ending."""
    project = ProjectService().create(str(folder), "Lab", template)
    old = Path(project.descriptorPath)
    return old.rename(old.with_name(f"Lab{ending}"))


def test_a_new_project_ends_in_nanomuck_and_opens(tmp_path: Path) -> None:
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Traffic Light", "counter")
    assert [path.name for path in project_files(project.root)] == ["Traffic Light.nanomuck"]
    assert Path(project.descriptorPath) == Path(project.root) / "Traffic Light.nanomuck"
    assert projects.open(project.descriptorPath).descriptor["name"] == "Traffic Light"


@pytest.mark.parametrize("template", RELEASE)
def test_every_sample_makes_a_project_with_one_project_file(tmp_path: Path, template: str) -> None:
    project = ProjectService().create(str(tmp_path), "Lab", template)
    ending = OLD_ENDING if template in KEEPS_OLD_ENDING else PROJECT_ENDING
    assert [path.name for path in project_files(project.root)] == [f"Lab{ending}"]
    assert ProjectService().open(project.descriptorPath).descriptor["name"] == "Lab"


def test_the_vector_script_finds_the_defines_of_a_new_inference_project(tmp_path: Path) -> None:
    """The script of this sample looks for the project file itself. When it finds none, it goes on
    without the parameters of the project and writes wrong test vectors."""
    projects = ProjectService()
    project = projects.create(str(tmp_path), "Lab", "inference-mac")
    design = {**project.descriptor["design"], "defines": {"SB_DATA_BITS": "6"}}
    projects.replace_descriptor(project, {**project.descriptor, "design": design})
    spec = importlib.util.spec_from_file_location(
        "gen_vectors_of_a_project", Path(project.root) / "ref" / "gen_vectors.py")
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    assert script.project_state(project.root) == (design["top"], {"SB_DATA_BITS": "6"})


@pytest.mark.parametrize("ending", ENDINGS)
def test_an_import_never_puts_a_second_project_file_beside_the_first(
        tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)
    before = path.read_bytes()
    with pytest.raises(ProjectError, match="holds a project with this name already. Open it"):
        import_rtl(RtlImportRequest(root=str(path.parent), name="Lab", top="counter",
                                    sources=["src/counter.sv"]), ProjectService())
    assert project_files(path.parent) == [path] and path.read_bytes() == before


def test_an_import_makes_a_project_that_ends_in_nanomuck(tmp_path: Path) -> None:
    (tmp_path / "core.sv").write_text("module core; endmodule\n", encoding="utf-8")
    project = import_rtl(RtlImportRequest(root=str(tmp_path), name="Demo", top="core",
                                          sources=["core.sv"]), ProjectService())
    assert Path(project.descriptorPath).name == "Demo.nanomuck"
    assert project_files(tmp_path) == [Path(project.descriptorPath)]


def test_no_other_place_knows_the_ending() -> None:
    """A place that spells an ending itself is a place that forgets the other one. Free are the list
    itself, the file names of the samples, and the one sentence that tells a person both."""
    found = []
    for path in sorted(SERVICE.rglob("*.py")):
        if path.name in {"project_file.py", "templates.py"} and path.parent.name == "projects":
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        notes = {id(node.value) for node in ast.walk(tree) if isinstance(node, ast.Expr)}
        found += [f"{path.relative_to(SERVICE).as_posix()}:{node.lineno}" for node in ast.walk(tree)
                  if isinstance(node, ast.Constant) and isinstance(node.value, str)
                  and id(node) not in notes
                  and not node.value.startswith("Choose a NanoMuck project: ")
                  and any(re.search(rf"{re.escape(ending)}(?![\w-])", node.value)
                          for ending in ENDINGS)]
    assert found == []


@pytest.mark.parametrize("ending", [*ENDINGS, ".SBPROJ", ".NanoMuck"])
def test_both_endings_open(tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)
    project = ProjectService().open(str(path))
    assert Path(project.descriptorPath).name == f"Lab{ending}"
    assert project.descriptor["name"] == "Lab"


def test_another_file_or_folder_is_refused_and_the_reason_names_both_endings(
        tmp_path: Path) -> None:
    root = with_ending(tmp_path, ".nanomuck").parent
    (root / "folder.nanomuck").mkdir()
    for wrong in (root / "src" / "counter.sv", root / "folder.nanomuck", root):
        with pytest.raises(ProjectError) as refused:
            ProjectService().open(str(wrong))
        assert str(refused.value) == ("Choose a NanoMuck project: a file that ends in .nanomuck, "
                                      "or in .sbproj from an older version.")


def test_a_project_that_was_moved_away_is_said_in_plain_words(tmp_path: Path) -> None:
    """The program opens the last project by itself at its start; Windows says "[WinError 3]"."""
    root = with_ending(tmp_path, ".nanomuck").parent
    gone = str(root / "Old name.nanomuck")
    for path in (gone, str(tmp_path / "no folder" / "My chip.nanomuck")):
        with pytest.raises(ProjectError) as refused:
            ProjectService().open(path)
        assert str(refused.value) == (f"{path} is not there any more. It was moved, renamed or "
                                      "deleted. Press Open project and choose it again.")


def test_a_folder_named_x_nanomuck_is_no_project_file(tmp_path: Path) -> None:
    root = with_ending(tmp_path, ".nanomuck").parent
    (root / "copy.nanomuck").mkdir()
    shutil.copyfile(root / "Lab.nanomuck", root / "Before.sbproj")
    assert [path.name for path in project_files(root)] == ["Before.sbproj", "Lab.nanomuck"]
    assert project_files(tmp_path) == [] == project_files(tmp_path / "gone")
    assert not is_project_file("Lab.sbproj.bak") and not is_project_file(".nanomuck")


@pytest.mark.parametrize("ending", ENDINGS)
def test_a_project_keeps_its_file_name_when_it_is_saved(tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)
    projects = ProjectService()
    project = projects.open(str(path))
    changed = projects.replace_descriptor(project, {**project.descriptor, "name": "Other"})
    projects.write_file(project.root, path.name, json.dumps({**changed.descriptor, "name": "Lab"}))
    assert [found.name for found in project_files(project.root)] == [path.name]
    assert projects.open(str(path)).descriptor["name"] == "Lab"


@pytest.mark.parametrize("ending", [*ENDINGS, ".SBPROJ"])
def test_a_broken_project_file_is_not_written_whatever_its_ending(
        tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)
    before = path.read_bytes()
    for broken in ("{", json.dumps({"name": "Lab"})):
        with pytest.raises(ProjectError):
            ProjectService().write_file(str(path.parent), path.name, broken)
    assert path.read_bytes() == before


@pytest.mark.parametrize("ending", ENDINGS)
def test_another_layout_of_the_same_settings_is_no_change_by_somebody_else(
        tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)
    settings = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps(settings, indent=4), encoding="utf-8")
    ProjectService().write_file(str(path.parent), path.name, json.dumps(settings, indent=1),
                                expected=json.dumps(settings))
    assert path.read_text(encoding="utf-8") == json.dumps(settings, indent=1)


@pytest.mark.parametrize("ending", ENDINGS)
def test_a_project_from_elsewhere_is_asked_about_by_its_name_and_can_get_the_yes(
        tmp_path: Path, ending: str) -> None:
    """The folder alone is known where a terminal or a native tool is opened."""
    path = with_ending(tmp_path, ending)
    with pytest.raises(project_trust.ProjectNotTrusted) as asked:
        project_trust.require_trust(str(path.parent))
    assert (asked.value.name, asked.value.descriptor_path) == ("Lab", str(path))
    yes = TestClient(service.app, headers=IDE).post(
        "/api/v1/projects/trust", json={"root": str(path.parent)})
    assert yes.status_code == 200 and yes.json()["trusted"] is True, yes.text
    project_trust.require_trust(str(path.parent))


def test_a_folder_without_a_project_gets_no_yes(tmp_path: Path) -> None:
    refused = TestClient(service.app, headers=IDE).post(
        "/api/v1/projects/trust", json={"root": str(tmp_path)})
    assert refused.status_code == 400
    assert refused.json()["detail"] == "This folder holds no NanoMuck project."


@pytest.mark.parametrize("ending", ENDINGS)
def test_a_shared_zip_with_either_ending_is_taken(tmp_path: Path, monkeypatch,
                                                  ending: str) -> None:
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    path = with_ending(tmp_path, ending)
    projects = ProjectService()
    suite = DesignSuite(projects, None)
    shared = suite.export(projects.open(str(path)), [path.name, "src/counter.sv"], True)
    restored = suite.import_bundle(str(path.parent / shared["path"]), str(tmp_path / "recipient"))
    assert Path(restored.descriptorPath).name == path.name
    # The list in the ZIP has to name a project file, not just any file.
    other = tmp_path / "other.zip"
    with ZipFile(path.parent / shared["path"]) as original, ZipFile(other, "w") as changed:
        for name in original.namelist():
            text = original.read(name)
            if b'"descriptor"' in text and name != path.name:
                text = text.replace(f'"{path.name}"'.encode(), b'"src/counter.sv"', 1)
            changed.writestr(name, text)
    with pytest.raises(ProjectError, match="list of files in this ZIP is damaged"):
        suite.import_bundle(str(other), str(tmp_path / "second"))


@pytest.mark.parametrize("ending", ENDINGS)
def test_a_native_tool_takes_the_process_from_the_project(tmp_path: Path, ending: str) -> None:
    root = with_ending(tmp_path, ending, "gf180-node").parent
    request = ToolLaunchRequest(tool="magic", projectRoot=str(root))
    assert tools.process_node(request, root, None, ProjectService()) == "gf180mcuD"


@pytest.mark.parametrize("ending", ENDINGS)
async def test_a_problem_report_finds_the_project_file(tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)

    async def lock_status(project) -> dict:
        return {"state": "unpinned", "summary": Path(project.descriptorPath).name}

    source = SimpleNamespace(resolver=SimpleNamespace(lock_status=lock_status),
                             projects=ProjectService(),
                             _roots=lambda options: [str(path.parent), str(tmp_path / "gone")])
    entry = SimpleNamespace(text="")
    await DiagnosticsService._collect_locks(source, entry, PreviewRequest())
    found, gone = json.loads(entry.text)["projects"]
    assert found["summary"] == path.name and gone["state"] == "no project file found"


@pytest.mark.parametrize("ending", ENDINGS)
def test_an_open_native_tool_names_its_project(tmp_path: Path, ending: str) -> None:
    path = with_ending(tmp_path, ending)
    launch = SimpleNamespace(id="embed-1", tool="magic", path=None, status="running",
                             projectRoot=str(path.parent))
    (reason,) = native_tools_source(SimpleNamespace(_launches={"embed-1": launch}), None)()
    assert reason.descriptorPath == str(path)
    # Two project files: which of them is open is not known here.
    shutil.copyfile(path, path.with_name(f"Second{ENDINGS[ending == ENDINGS[0]]}"))
    (reason,) = native_tools_source(SimpleNamespace(_launches={"embed-1": launch}), None)()
    assert reason.descriptorPath is None


def test_the_window_and_the_shell_know_the_same_endings() -> None:
    repo = Path(__file__).parents[2]
    for place in ("app/src/ide/projectFile.ts", "src-tauri/src/instance.rs"):
        text = (repo / place).read_text(encoding="utf-8")
        found = re.search(r"const PROJECT_ENDINGS[^=]*= \[([^]]*)\]", text)
        assert found, place
        assert tuple(f".{name}" for name in re.findall(r'"(\w+)"', found[1])) == ENDINGS, place
