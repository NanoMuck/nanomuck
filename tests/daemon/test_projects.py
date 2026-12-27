"""Project creation: the parent folder, and Windows path limits."""

from __future__ import annotations

import errno
import json
import os
import re
import shutil
from importlib import import_module
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from nanomuckd.app import app
from nanomuckd.projects import ProjectError, ProjectService, service
from nanomuckd.workspace_ops import WorkspaceOps


def test_too_long_windows_project_path_is_refused_clearly(tmp_path: Path, monkeypatch) -> None:
    """Windows fails on paths of 260+ characters with a misleading "file not found";
    creation refuses first and says what to do, and leaves nothing behind."""
    import nanomuckd.projects.service as service_module

    monkeypatch.setattr(service_module, "IS_WINDOWS", True)
    # The folder fits; files inside the new project do not. The test folder can be short or long,
    # so the length is counted from it.
    deep = tmp_path / ("d" * (215 - len(str(tmp_path))))
    deep.mkdir(parents=True)
    with pytest.raises(ProjectError, match="too long for Windows"):
        ProjectService().create(str(deep), "it-microfabrication-process",
                                "microfabrication-process")
    assert list(deep.iterdir()) == []
    project = ProjectService().create(str(tmp_path), "short", "microfabrication-process")
    assert Path(project.descriptorPath).is_file()


# ------------------------------------------------------------------------- the tests of a project

MORE = [{"name": "Reset", "top": "reset_tb", "files": ["tb/reset_tb.sv"]},
        {"name": "Überlauf in Icarus", "top": "overflow_tb", "engine": "icarus"}]


def saved_with(project, **simulation) -> dict:
    """The project file as a person writes it by hand, and as the service reads it."""
    descriptor = json.loads(Path(project.descriptorPath).read_text(encoding="utf-8"))
    descriptor["simulation"] |= simulation
    Path(project.descriptorPath).write_text(json.dumps(descriptor), encoding="utf-8")
    return ProjectService().open(project.descriptorPath).descriptor["simulation"]


def test_a_project_names_several_tests(tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "Several", "counter")
    first = {"name": "Counts up", "files": ["tb/counter_tb.sv"]}
    seen = saved_with(project, **first, moreTests=MORE)
    assert (seen["name"], seen["files"], seen["moreTests"]) == (*first.values(), MORE)
    held = ProjectService().open(project.descriptorPath)
    fewer = json.loads(json.dumps(held.descriptor))
    del fewer["simulation"]["moreTests"][1]
    ProjectService().save_settings(project.descriptorPath, held.descriptor, fewer)
    assert saved_with(project)["moreTests"] == MORE[:1]
    assert saved_with(project, engine="icarus")["engine"] == "icarus"


def test_two_tests_need_two_names(tmp_path: Path) -> None:
    for first, more in (({"name": "Reset"}, MORE), ({}, [*MORE, MORE[0] | {"name": "RESET"}]),
                        ({}, [{"name": "Counter_TB", "top": "a"}])):
        project = ProjectService().create(str(tmp_path), f"With {more[-1]['name']}", "counter")
        with pytest.raises(ProjectError, match="Give each test a name of its own"):
            saved_with(project, **first, moreTests=more)


@pytest.mark.parametrize(("wrong", "sentence"), [
    ({"name": ""}, "simulation.name: It is empty."),
    ({"name": "n" * 61}, "simulation.name: It is too long. It can have 60 characters."),
    ({"name": " Reset"}, 'simulation.name: " Reset" is not in the accepted form. An example of '
                         "this form: Random steps"),
    ({"name": "Reset "}, '"Reset " is not in the accepted form'),
    ({"name": "two\nlines"}, "is not in the accepted form"),
    ({"name": "Reset\n"}, "is not in the accepted form"),
    ({"files": ["../other/tb.sv"]}, 'simulation.files.0: "../other/tb.sv" is not a place inside'),
    ({"files": ["tb/./a.sv", "tb/a.sv", "."]}, "Path must be a non-empty project-relative path"),
    ({"moreTests": []}, "simulation.moreTests: It needs at least 1 entry."),
    ({"moreTests": [{"name": f"T{n}", "top": "a"} for n in range(64)]},
     "simulation.moreTests: It has too many entries. It can have 63."),
    ({"moreTests": [{"top": "a"}]}, "simulation.moreTests.0: 'name' is a required property"),
    ({"moreTests": [{"name": "Reset"}]},
     "simulation.moreTests.0 (Reset): 'top' is a required property"),
    ({"moreTests": [MORE[0] | {"trace": True}]}, "simulation.moreTests.0 (Reset): \"trace\" is not "
     'known here. Known here: "name", "top", "files", "engine", "plusargs" and "seed".'),
    ({"plusargs": []}, "simulation.plusargs: It needs at least 1 entry."),
    ({"plusargs": [f"+A{n}" for n in range(33)]},
     "simulation.plusargs: It has too many entries. It can have 32."),
    ({"plusargs": ["+" + "A" * 200]},
     "simulation.plusargs.0: It is too long. It can have 200 characters."),
    ({"plusargs": ["LEN=20"]}, 'simulation.plusargs.0: "LEN=20" is not in the accepted form. An '
                               "example of this form: +LEN=20"),
    ({"plusargs": ["+LEN=20\n"]}, "is not in the accepted form"),
    ({"plusargs": ["+LEN=two words"]}, "is not in the accepted form"),
    ({"seed": 0}, "simulation.seed: It must be at least 1."),
    ({"seed": 2147483648}, "simulation.seed: It must be at most 2147483647."),
    ({"seed": "each"}, 'simulation.seed: "each" is not in the accepted form. An example of this '
                       "form: new"),
    ({"seed": "new\n"}, "simulation.seed: It is too long. It can have 3 characters."),
    ({"seed": 1.5}, "simulation.seed: It must be"),
    ({"moreTests": [MORE[0] | {"seed": 0}]},
     "simulation.moreTests.0 (Reset).seed: It must be at least 1."),
    ({"moreTests": [MORE[0] | {"engine": "vcs"}]},
     'simulation.moreTests.0 (Reset).engine: "vcs" is not possible here. Use one of these: '
     "verilator, icarus."),
    ({"moreTests": [MORE[0] | {"files": ["C:/other/tb.sv"]}]},
     'simulation.moreTests.0 (Reset).files.0: "C:/other/tb.sv" is not a place inside'),
    ({"moreTests": [MORE[0] | {"files": ["."]}]},
     "Path must be a non-empty project-relative path"),
])
def test_what_a_test_cannot_have_is_named_with_its_place(tmp_path: Path, wrong, sentence) -> None:
    project = ProjectService().create(str(tmp_path), "Several", "counter")
    with pytest.raises(ProjectError) as refused:
        saved_with(project, **wrong)
    assert sentence in str(refused.value)


def test_a_test_has_options_and_a_number(tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "Numbers", "counter")
    asked = {"plusargs": ["+LEN=20", "+FILE=data/a-b_c.mem", "+T=1:2,3@4", "+FAST"], "seed": 48213}
    seen = saved_with(project, **asked, moreTests=[MORE[0] | asked | {"seed": "new"}])
    assert {key: seen[key] for key in asked} == asked
    assert seen["moreTests"] == [MORE[0] | asked | {"seed": "new"}]


def test_an_option_for_the_simulator_itself_is_refused(tmp_path: Path) -> None:
    """+verilator+... changes how the simulator works: with this one a test could never fail."""
    project = ProjectService().create(str(tmp_path), "Options", "counter")
    for wrong in ("+verilator+error+limit+0", "+verilator+seed+5"):
        with pytest.raises(ProjectError, match="is not in the accepted form"):
            saved_with(project, plusargs=[wrong])


def test_a_number_and_the_option_seed_are_refused(tmp_path: Path) -> None:
    project = ProjectService().create(str(tmp_path), "Both", "counter")
    with pytest.raises(ProjectError, match='The test "counter_tb" has a random number and the '
                                           r"option \+seed\. Use one of them\."):
        saved_with(project, plusargs=["+seed=5"], seed=7)


def test_a_project_with_one_test_has_no_new_key(tmp_path: Path) -> None:
    """Old versions refuse a file with a key they do not know: they still open every such project,
    also after its settings were saved again."""
    for number, path in enumerate(sorted((Path(__file__).parents[2] / "examples").rglob(
            "*.sbproj"))):
        descriptor = json.loads(path.read_text(encoding="utf-8"))
        assert set(descriptor.get("simulation", {})) <= {"engine", "top", "trace", "traceDepth"}
        assert descriptor.get("simulation", {}).get("engine", "verilator") == "verilator", number
    project = ProjectService().create(str(tmp_path), "One", "counter")
    held = ProjectService().open(project.descriptorPath)
    ProjectService().save_settings(project.descriptorPath, held.descriptor,
                                   held.descriptor | {"description": "changed"})
    assert set(saved_with(project)) <= {"engine", "top", "trace", "traceDepth"}


# ------------------------------------------------------------------------- the files of a project


def test_the_list_of_files_is_the_one_rglob_gives_without_the_skipped_folders(
        tmp_path: Path) -> None:
    for name in ("rtl/top.v", "rtl/sub/a.v", "Docs/b.md", "zed.txt", ".hidden/c",
                 "node_modules/x/y.js", "rtl/__pycache__/z.pyc", ".wafersmith/runs/r/job.json"):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text("x", encoding="utf-8")
    outside = tmp_path.parent / "outside"
    outside.mkdir()
    (outside / "inside.v").write_text("x", encoding="utf-8")
    if os.name == "nt":
        import _winapi  # a junction needs no administrator, a link would
        _winapi.CreateJunction(str(outside), str(tmp_path / "linked"))
    else:
        (tmp_path / "linked").symlink_to(outside, target_is_directory=True)
    skipped = {"node_modules", "__pycache__", ".wafersmith"}
    expected = [(path, path.is_dir()) for path in sorted(tmp_path.rglob("*"))
                if not skipped & set(path.relative_to(tmp_path).parts)]
    assert service.walk_project(tmp_path, skipped) == expected
    listed = {item.path: item.kind for item in ProjectService().list_files(str(tmp_path))}
    assert listed["linked"] == "directory"
    assert listed["rtl/sub/a.v"] == "file"
    assert not any("node_modules" in path or ".wafersmith" in path for path in listed)


def test_a_skipped_folder_is_never_entered(tmp_path: Path, monkeypatch) -> None:
    for name in ("rtl/top.v", ".wafersmith/runs/asic-1/big.txt"):
        (tmp_path / name).parent.mkdir(parents=True)
        (tmp_path / name).write_text("counter", encoding="utf-8")
    entered: list[str] = []
    real = os.scandir
    monkeypatch.setattr(service.os, "scandir",
                        lambda path: entered.append(Path(path).name) or real(path))
    projects = ProjectService()
    projects.list_files(str(tmp_path))
    found = WorkspaceOps(projects).search(str(tmp_path), "counter")
    assert [item["path"] for item in found["results"]] == ["rtl/top.v"]
    assert set(entered) == {tmp_path.name, "rtl"}


# --------------------------------------------------------------- the parent folder of a new project

PROJECTS = "/api/v1/projects"


def create(parent: str, name: str = "Counter Lab"):
    return TestClient(app).post(
        PROJECTS, json={"parentPath": parent, "name": name, "template": "counter"})


def plain(answer, *, status: int = 400) -> str:
    """The sentence a person reads: no error number, no class name of Python."""
    assert answer.status_code == status, answer.text
    detail = answer.json()["detail"]
    said = detail["message"] if isinstance(detail, dict) else detail
    assert said.endswith(".")
    assert not re.search(r"errno|winerror|Error|\[|\\\\\\\\", said, re.IGNORECASE), said
    return said


@pytest.mark.parametrize(("name", "said"), [
    ("AUX", "Windows keeps the name AUX for itself"), ("con.v2", "Windows keeps the name con"),
    ("Counter Lab.", "Do not end the name with a space or a dot"),
    ("Counter Lab ", "Do not end the name with a space or a dot")])
def test_a_name_that_windows_cannot_use_is_refused_as_project_name(
        tmp_path: Path, name: str, said: str) -> None:
    answer = create(str(tmp_path), name)
    assert answer.status_code == 422
    assert said in answer.json()["detail"][0]["msg"]
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("ending", [".nanomuck", ".sbproj"])
def test_a_project_is_not_made_inside_another_one(tmp_path: Path, monkeypatch, ending: str) -> None:
    """Its files would belong to both, and the way out is named: the folder beside the other one."""
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    chips = tmp_path / "chips"
    outer, deep = chips / "Counter one", chips / "Counter one" / "rtl" / "old"
    deep.mkdir(parents=True)
    (outer / f"Counter one{ending}").write_text("{}", encoding="utf-8")
    (outer / "A copy.nanomuck").write_text(json.dumps({"design": {"sources": ["rtl/a.v"]}}))
    (outer / "rtl" / "a.v").write_text("", encoding="utf-8")
    before = sorted(tmp_path.rglob("*"))
    for parent in (outer, deep):
        answer = create(str(parent))
        assert plain(answer) == (
            f"{parent} belongs to the project Counter one. Its project file is "
            f"{outer / f'Counter one{ending}'}. A project cannot stand inside another one. "
            f"Choose {chips}, or another folder outside this project. If the file lies there by "
            "mistake, move it to another folder and try again.")
        checked = TestClient(app).post(f"{PROJECTS}/check", json={
            "parentPath": str(parent), "name": "Counter Lab", "template": "empty"})
        assert (checked.status_code, checked.json()) == (400, answer.json())
    assert sorted(tmp_path.rglob("*")) == before
    assert create(str(chips)).status_code == 201


def test_a_project_file_that_lies_in_the_home_folder_blocks_nothing_below_it(
        tmp_path: Path, monkeypatch) -> None:
    home = tmp_path / "ada"
    (home / "chips").mkdir(parents=True)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    for folder in (tmp_path, home):
        (folder / "copy.nanomuck").write_text("{}", encoding="utf-8")
    assert create(str(home / "chips")).status_code == 201
    assert create(str(home / "NanoMuck")).status_code == 201


FRIEND = json.dumps({"schemaVersion": 1, "name": "PWM", "design": {
    "top": "pwm", "sources": ["src/pwm.v", "../elsewhere/real.v"], "testbenches": []}})


@pytest.mark.parametrize("text", ["{}", FRIEND, "[1]", "{ not json", "\udcff"],
                         ids=["no settings", "from a friend", "a list", "broken", "no text"])
def test_a_loose_project_file_makes_no_project_of_the_folder_it_lies_in(
        tmp_path: Path, monkeypatch, text: str) -> None:
    """Somebody sent it, or it is a copy: nothing that it names is there."""
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    (tmp_path / "elsewhere").mkdir()
    (tmp_path / "elsewhere" / "real.v").write_text("", encoding="utf-8")
    for folder in (tmp_path / "NanoMuck", tmp_path / "chips"):
        folder.mkdir()
        assert create(str(folder), "First").status_code == 201
        loose = folder / "from a friend.nanomuck"
        loose.write_bytes(text.encode("utf-8", "surrogateescape"))
        assert create(str(folder), "Second").status_code == 201
        (folder / "empty folder").mkdir()
        assert create(str(folder / "empty folder"), "Third").status_code == 201


@pytest.mark.parametrize("template", ["counter", "nanowire-sensor"])
def test_a_project_whose_folder_got_another_name_is_still_one(
        tmp_path: Path, template: str) -> None:
    """What its file names lies there, or the files of the MNT workbench do."""
    made = ProjectService().create(str(tmp_path), "Counter one", template)
    (tmp_path / "Counter one").rename(tmp_path / "Copy of it")
    file = tmp_path / "Copy of it" / Path(made.descriptorPath).name
    if template == "counter":  # nothing says to which of two files the folder mnt belongs
        (file.parent / "a loose one.nanomuck").write_text(FRIEND, encoding="utf-8")
    said = plain(create(str(file.parent), "Second"))
    assert f"{file.parent} belongs to the project Counter one. Its project file is {file}." in said
    assert f"Choose {tmp_path}, or another folder outside this project." in said


def test_an_empty_project_is_one_too(tmp_path: Path) -> None:
    ProjectService().create(str(tmp_path), "Nothing yet", "empty")
    assert "belongs to the project Nothing yet." in plain(create(str(tmp_path / "Nothing yet")))


def test_a_project_file_that_lies_on_the_drive_itself_blocks_nothing_below_it(
        tmp_path: Path, monkeypatch) -> None:
    places, drive = import_module("nanomuckd.projects.parent_folder"), Path(tmp_path.anchor)
    monkeypatch.setattr(places, "project_files", lambda folder: (
        [folder / "copy.nanomuck"] if folder == drive else []))
    for parent in (tmp_path, drive):
        places.refuse_inside_project(parent, Path("Q:/ada/NanoMuck"))


@pytest.mark.parametrize("person", ["ada", "O'Brien", "Jürgen"])
def test_the_default_folder_is_made_by_the_first_project_and_not_before(
        tmp_path: Path, monkeypatch, person: str) -> None:
    home = tmp_path / person
    home.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    folder = home / "NanoMuck"
    # A project that is refused leaves nothing behind, the folder included.
    monkeypatch.setattr(service, "WINDOWS_MAX_PATH", 20)
    monkeypatch.setattr(service, "IS_WINDOWS", True)
    assert "too long for Windows" in plain(create(str(folder)))
    assert not folder.exists()
    monkeypatch.undo()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    made = create(str(folder))
    assert made.status_code == 201, made.text
    assert Path(made.json()["root"]) == (folder / "Counter Lab").resolve()
    assert create(str(folder), "Second").status_code == 201


def test_any_other_missing_folder_is_named_and_made_only_when_asked(tmp_path: Path) -> None:
    missing = tmp_path / "Jürgen's chips"
    answer = create(str(missing))
    assert plain(answer) == f"The folder {missing} does not exist."
    assert answer.json()["detail"] == {"code": "folder_missing", "folder": str(missing),
                                       "message": f"The folder {missing} does not exist.",
                                       "canCreate": True}
    assert not missing.exists()
    made = TestClient(app).post(f"{PROJECTS}/folder", json={"path": str(missing)})
    assert made.status_code == 201, made.text
    assert made.json() == {"path": str(missing), "exists": True}
    assert list(missing.iterdir()) == []
    assert create(str(missing)).status_code == 201

    # Only that one folder: nothing above it is made, and the window does not offer it.
    deep = tmp_path / "not there" / "chips"
    assert create(str(deep)).json()["detail"]["canCreate"] is False
    refused = TestClient(app).post(f"{PROJECTS}/folder", json={"path": str(deep)})
    assert plain(refused).startswith(f"The folder {deep.parent} does not exist either.")
    assert not deep.parent.exists()


def test_a_parent_that_cannot_be_used_is_said_in_one_plain_sentence(tmp_path: Path) -> None:
    (tmp_path / "notes.txt").write_text("", encoding="utf-8")
    assert "is a file, not a folder" in plain(create(str(tmp_path / "notes.txt")))
    assert plain(create("  ")) == "Choose a parent folder."
    for typed in ("chips", "..\\chips"):  # never a folder beside the program
        assert plain(create(typed)).startswith("Enter the full path")
    (tmp_path / "Counter Lab").mkdir()
    assert "already exists. Choose another project name" in plain(create(str(tmp_path)))
    if os.name == "nt":
        assert "cannot be used" in plain(create(f"{tmp_path}\\a?b"))
        free = next(letter for letter in "QXYZVW" if not Path(f"{letter}:\\").exists())
        assert plain(create(f"{free}:\\chips")).startswith(f"{free}:\\ is not available.")


def test_checking_a_new_project_says_what_creating_it_would_say_and_makes_nothing(
        tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    (tmp_path / "notes.txt").write_text("", encoding="utf-8")
    (tmp_path / "Taken").mkdir()
    before = sorted(tmp_path.rglob("*"))

    def check(parent: str, name: str = "Counter Lab", template: str = "empty"):
        return TestClient(app).post(f"{PROJECTS}/check", json={
            "parentPath": parent, "name": name, "template": template})

    good = check(str(tmp_path))
    assert good.status_code == 200
    assert Path(good.json()["path"]) == (tmp_path / "Counter Lab").resolve()
    # The suggested folder is made with the first project: not there yet is not wrong.
    assert check(str(tmp_path / "NanoMuck")).status_code == 200
    for parent, name in ((str(tmp_path), "Taken"), (str(tmp_path), "CON"),
                         (str(tmp_path / "notes.txt"), "a"), (str(tmp_path / "no"), "a"),
                         (str(tmp_path / "no" / "chips"), "a"), ("chips", "a"), ("  ", "a")):
        said, made = check(parent, name), create(parent, name)
        assert said.status_code == made.status_code >= 400
        assert said.json() == made.json()
    assert sorted(tmp_path.rglob("*")) == before


def test_a_folder_that_allows_no_new_folder_is_said_before_the_long_form(
        tmp_path: Path, monkeypatch) -> None:
    def refuse(path: Path, *args, **kwargs) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(Path, "mkdir", refuse)
    with pytest.raises(ProjectError, match="does not allow NanoMuck to write"):
        ProjectService().check_new(str(tmp_path), "Counter Lab")


@pytest.mark.parametrize(("error", "said"), [
    (PermissionError(13, "Access is denied"), "does not allow NanoMuck"),
    (OSError(errno.ENOSPC, "No space left on device"), "not enough free space"),
    (OSError(errno.EIO, "Input/output error"), "cannot be used"),
], ids=["not allowed", "disk full", "other"])
@pytest.mark.parametrize("step", ["folder", "third file", "project file"])
def test_a_copy_that_fails_says_why_and_leaves_nothing_behind(
        tmp_path: Path, monkeypatch, step: str, error: OSError, said: str) -> None:
    """shutil.copytree hides the reason of a single file behind an error of its own; and a folder
    left half made refused the next try with "already exists"."""
    (tmp_path / "mine.txt").write_text("kept", encoding="utf-8")
    copied: list[str] = []
    copy, mkdir, write = shutil.copy2, Path.mkdir, ProjectService._atomic_write

    def copy2(source, target, **kwargs):
        copied.append(str(target))
        if step == "third file" and len(copied) > 2:
            raise error
        return copy(source, target, **kwargs)

    def make(path: Path, *args, **kwargs) -> None:
        if step == "folder" and path.name == "Counter Lab":
            raise error
        mkdir(path, *args, **kwargs)

    def save(target: Path, content: str) -> None:
        if step == "project file":
            raise error
        write(target, content)

    with monkeypatch.context() as patch:
        patch.setattr(service.shutil, "copy2", copy2)
        patch.setattr(Path, "mkdir", make)
        patch.setattr(ProjectService, "_atomic_write", staticmethod(save))
        answer = plain(create(str(tmp_path)))
    assert said in answer and str(tmp_path) in answer
    assert [path.name for path in tmp_path.iterdir()] == ["mine.txt"]
    again = create(str(tmp_path))
    assert again.status_code == 201, again.text


def test_a_project_folder_that_somebody_else_made_meanwhile_is_not_removed(
        tmp_path: Path, monkeypatch) -> None:
    theirs = tmp_path / "Counter Lab" / "theirs.txt"
    measure = service.project_path_length

    def meanwhile(*args) -> int:  # after the check that the name is free
        theirs.parent.mkdir()
        theirs.write_text("kept", encoding="utf-8")
        return measure(*args)

    monkeypatch.setattr(service, "project_path_length", meanwhile)
    plain(create(str(tmp_path)))
    assert [path.name for path in theirs.parent.iterdir()] == ["theirs.txt"]
