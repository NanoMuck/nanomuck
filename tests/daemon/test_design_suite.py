import hashlib
import json
import shutil
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZIP_LZMA, ZipFile

import pytest
from nanomuckd import design_suite
from nanomuckd.adapters.icarus import IcarusAdapter
from nanomuckd.adapters.verilator import VerilatorAdapter
from nanomuckd.design_suite import (
    BINDINGS,
    MANIFEST,
    DesignSuite,
    binding_path,
    safe_bundle_path,
    validate_manifest,
)
from nanomuckd.models import RuntimeStatus
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime.base import ToolAnswer


@pytest.fixture
def suite(tmp_path, monkeypatch):
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(tmp_path / "machine-settings"))
    projects = ProjectService()
    project = projects.create(str(tmp_path), "shared", "counter")
    return DesignSuite(projects, None), project


def test_suite_save_stale_and_local_bindings(suite):
    service, project = suite
    state = service.state(project)
    manifest = {"tools": {"verilator": {"enabled": True, "version": "5.020"}}}
    saved = service.save(
        project, manifest, {"verilator": "/opt/verilator/bin/verilator"}, state["sha256"]
    )
    assert saved["bindings"]["verilator"].startswith("/opt")
    with pytest.raises(ProjectError, match="changed"):
        service.save(project, manifest, {}, state["sha256"])
    with pytest.raises(ProjectError, match="Verilator: write the place of the program"):
        service.save(project, manifest, {"verilator": "verilator --evil"}, saved["sha256"])
    assert MANIFEST in service.projects.input_fingerprint(project)
    assert "toolBindings" in service.projects.input_fingerprint(project)
    assert not Path(project.root, BINDINGS).exists()


def test_bundle_roundtrip_inert_and_private_bindings_excluded(suite, tmp_path):
    service, project = suite
    state = service.state(project)
    service.save(
        project,
        {"tools": {"verilator": {"version": "auto"}}},
        {"verilator": "/private/computer/tool"},
        state["sha256"],
    )
    descriptor = Path(project.descriptorPath).name
    selected = [descriptor, "src/counter.sv", "tb/counter_tb.sv", "README.md"]
    result = service.export(project, selected, True)
    archive = Path(project.root) / result["path"]
    with ZipFile(archive) as zipped:
        assert BINDINGS not in zipped.namelist()
        assert all(not name.startswith(".wafersmith") for name in zipped.namelist())
        assert b"/private/computer/tool" not in b"".join(zipped.read(n) for n in zipped.namelist())
    restored = service.import_bundle(str(archive), str(tmp_path / "recipient"))
    assert (
        Path(restored.root, "src/counter.sv").read_bytes()
        == Path(project.root, "src/counter.sv").read_bytes()
    )
    assert service.state(restored)["bindings"] == {}
    with pytest.raises(ProjectError, match="exists already. Choose a new folder"):
        service.import_bundle(str(archive), restored.root)


@pytest.mark.parametrize(
    "name",
    [
        "../escape",
        "/root",
        "C:relative",
        "foo.v:key",
        "a\\b",
        "NUL.txt",
        "folder./a",
        "a ",
        ".env",
        ".wafersmith/local/a",
        "private.key",
        "foo\nbar",
    ],
)
def test_unsafe_portable_names(name):
    with pytest.raises(ProjectError):
        safe_bundle_path(name)


@pytest.mark.parametrize(("name", "said"), [
    ("keys/my key.pem", "key or a password"), ("credentials.json", "key or a password"),
    (".env", "Hidden files"), ("bin/tool.exe", "Programs"), ("old.zip", "ZIP inside a ZIP"),
    ("NUL.txt", "does not work on every computer: NUL.txt"),
])
def test_a_refused_file_says_what_it_is(name, said):
    with pytest.raises(ProjectError, match=said):
        safe_bundle_path(name)


def test_an_emptied_version_means_the_one_that_is_there():
    tools = {"verilator": {"enabled": True, "version": ""}}
    assert validate_manifest({"tools": tools})["tools"]["verilator"]["version"] == "auto"
    assert tools["verilator"]["version"] == ""  # what was handed over is not changed
    with pytest.raises(ProjectError, match="Verilator, field version has a wrong value"):
        validate_manifest({"tools": {"verilator": {"version": "9" * 200}}})


def test_tampered_bundle_rejected_without_destination(suite, tmp_path):
    service, project = suite
    result = service.export(project, [Path(project.descriptorPath).name, "src/counter.sv"], True)
    archive = Path(project.root, result["path"])
    with ZipFile(archive) as original:
        entries = {name: original.read(name) for name in original.namelist()}
    entries["src/counter.sv"] = b"tampered"
    bad = tmp_path / "tampered.zip"
    with ZipFile(bad, "w") as zipped:
        for name, data in entries.items():
            zipped.writestr(name, data)
    with pytest.raises(ProjectError):
        service.import_bundle(str(bad), str(tmp_path / "bad-recipient"))
    assert not (tmp_path / "bad-recipient").exists()
    assert not list(tmp_path.glob(".sb-import-*"))


def test_rights_and_descriptor_required(suite):
    service, project = suite
    with pytest.raises(ProjectError, match="rights"):
        service.export(project, ["src/counter.sv"], False)
    with pytest.raises(ProjectError, match="descriptor"):
        service.export(project, ["src/counter.sv"], True)


def test_unknown_tools_and_secret_fields_rejected(suite):
    service, project = suite
    for manifest in ({"tools": {"arbitrary": {}}}, {"apiKey": "secret"}):
        with pytest.raises(ProjectError):
            service.save(project, manifest, {}, service.state(project)["sha256"])
    assert not Path(project.root, MANIFEST).exists()


def test_bundle_case_collision(suite, tmp_path):
    service, _ = suite
    bad = tmp_path / "duplicate.zip"
    with ZipFile(bad, "w") as zipped:
        zipped.writestr("A.v", b"a")
        zipped.writestr("a.v", b"b")
    with pytest.raises(ProjectError):
        service.import_bundle(str(bad), str(tmp_path / "target"))


@pytest.mark.parametrize(
    "manifest",
    [
        [],
        {"schemaVersion": 1, "sha256": {}, "descriptor": 5},
        {"schemaVersion": 1, "sha256": {}, "descriptor": "missing.sbproj"},
    ],
)
def test_malformed_bundle_metadata(suite, tmp_path, manifest):
    import json

    service, _ = suite
    bad = tmp_path / "metadata.zip"
    with ZipFile(bad, "w") as zipped:
        zipped.writestr("nanomuck-bundle.json", json.dumps(manifest))
        zipped.writestr("BUNDLE-README.md", "read")
    with pytest.raises(ProjectError):
        service.import_bundle(str(bad), str(tmp_path / "bad"))
    assert not (tmp_path / "bad").exists()


def test_corrupt_zip_and_shared_binding_file_ignored(suite, tmp_path):
    import json

    service, project = suite
    bad = tmp_path / "bad.zip"
    bad.write_bytes(b"not a zip")
    with pytest.raises(ProjectError):
        service.import_bundle(str(bad), str(tmp_path / "bad"))
    local = Path(project.root, BINDINGS)
    local.parent.mkdir(parents=True)
    local.write_text(json.dumps({"verilator": "scripts/payload"}))
    assert service.state(project)["bindings"] == {}
    assert not binding_path(project.root).exists()


@pytest.mark.parametrize(
    "bad", [{"verilator": "scripts/payload"}, {"yosys": "-o"}, {"yosys": "a\nb"}, []]
)
def test_invalid_machine_bindings_never_used(suite, bad):
    import json

    from nanomuckd.runtime.suite import suite_scope

    service, project = suite
    location = binding_path(project.root)
    location.parent.mkdir(parents=True)
    location.write_text(json.dumps(bad))
    with pytest.raises(ProjectError):
        service.state(project)
    with pytest.raises(ProjectError):
        with suite_scope(project):
            pytest.fail("invalid bindings activated")


def shared_zip(service, project, tmp_path, change=lambda entries: None, name="received.zip"):
    """A ZIP of the project as a colleague sends it, with ``change`` made to its entries."""
    selected = [Path(project.descriptorPath).name, "src/counter.sv"]
    result = service.export(project, selected, True)
    with ZipFile(Path(project.root, result["path"])) as original:
        entries = {name: original.read(name) for name in original.namelist()}
    change(entries)
    archive = tmp_path / name
    with ZipFile(archive, "w") as zipped:
        for key, data in entries.items():
            zipped.writestr(key, data)
    return archive


def refused(service, archive, destination):
    """The sentence of a refused import, which leaves nothing behind."""
    destination = Path(destination)
    before = set(destination.parent.iterdir()) if destination.parent.is_dir() else set()
    with pytest.raises(ProjectError) as caught:
        service.import_bundle(str(archive), str(destination))
    after = set(destination.parent.iterdir()) if destination.parent.is_dir() else set()
    assert after == before
    return str(caught.value)


def with_manifest(**values):
    def change(entries):
        manifest = json.loads(entries["nanomuck-bundle.json"]) | values
        entries["nanomuck-bundle.json"] = json.dumps(manifest).encode()
    return change


@pytest.mark.parametrize(("change", "sentence"), [
    (lambda e: e.update({"src/counter.sv": b"x"}), "src/counter.sv in this ZIP was changed or dam"),
    (lambda e: e.pop("src/counter.sv"), "src/counter.sv was removed from this ZIP"),
    (lambda e: e.update({"notes.txt": b"x"}), "notes.txt was added to this ZIP"),
    (lambda e: e.update({"../up.v": b"x"}), "holds ../up.v, which may not be unpacked"),
    (lambda e: e.update({"a/\u202egpj.exe": b"x"}), "holds a/gpj.exe, which may not be unpacked"),
    (lambda e: e.update({"SRC/counter.sv": b"x"}), "holds SRC/counter.sv twice"),
    (lambda e: e.update({f"many/{n}.v": b"" for n in range(2000)}), "at most 2000 files and 64"),
    (lambda e: e.update({"nanomuck-bundle.json": b"{"}), "does not hold a NanoMuck proj"),
    (with_manifest(schemaVersion=2), "made by another version of NanoMuck"),
    (with_manifest(sha256=[]), "The list of files in this ZIP is damaged"),
    (with_manifest(descriptor=7), "The list of files in this ZIP is damaged"),
])
def test_a_refused_zip_says_its_own_reason(suite, tmp_path, change, sentence):
    service, project = suite
    archive = shared_zip(service, project, tmp_path, change)
    message = refused(service, archive, tmp_path / "received")
    assert sentence in message
    assert "Traceback" not in message and "\u202e" not in message


def test_the_readme_in_a_shared_zip_speaks_to_both_readers(suite, tmp_path):
    """The person who imported the ZIP has the project open; the other one only has the file."""
    service, project = suite
    with ZipFile(shared_zip(service, project, tmp_path)) as archive:
        text = archive.read("BUNDLE-README.md").decode("utf-8")
    opened, only_zip = text.split("## You only have the ZIP")
    assert "## It is open in NanoMuck" in opened and "The import is done." in opened
    assert "executes the project's own code" in opened and "not included" in opened
    assert "Open a shared project (ZIP)" in only_zip


@pytest.mark.parametrize("value", ["PASTE THIS \u202e", "PASTE THIS " * 500_000],
                         ids=["short", "5 MB"])
def test_a_refused_project_file_is_named_without_its_text(suite, tmp_path, value):
    """A stranger's ZIP must not put its own sentence into a message of NanoMuck."""
    service, project = suite
    name = Path(project.descriptorPath).name

    def change(entries):
        descriptor = json.loads(entries[name]) | {"asic": value, "PASTE THIS": 1}
        entries[name] = json.dumps(descriptor).encode()
        with_manifest(sha256={key: hashlib.sha256(data).hexdigest() for key, data in entries.items()
                              if key not in ("nanomuck-bundle.json", "BUNDLE-README.md")})(
            entries)

    message = refused(service, shared_zip(service, project, tmp_path, change), tmp_path / "got")
    assert f"The project file {name} in this ZIP cannot be used by this version" in message
    assert "PASTE" not in message and "\u202e" not in message and len(message) < 300


def test_what_cannot_go_into_a_zip_is_said_in_plain_words(suite):
    service, project = suite
    name, root = Path(project.descriptorPath).name, Path(project.root)
    for selected, sentence in (
            ([name, "src/gone.sv"], "There is no file src/gone.sv in this project"),
            ([name, *(f"{n}.v" for n in range(2000))], "A ZIP holds at most 2000 files"),
            ([name, "large.bin"], "A ZIP holds at most 64 MiB")):
        if selected[-1] == "large.bin":
            (root / "large.bin").write_bytes(bytes(64 * 1024 * 1024))
        with pytest.raises(ProjectError, match=sentence):
            service.export(project, selected, True)


def test_a_zipped_folder_a_text_file_and_half_a_zip_are_told_apart(suite, tmp_path):
    service, project = suite
    ordinary = shutil.make_archive(str(tmp_path / "ordinary"), "zip", project.root)
    own = Path(project.descriptorPath).name
    message = refused(service, ordinary, tmp_path / "a")
    assert "was not made with Share project" in message and f"open {own} in it" in message
    photos = tmp_path / "photos.zip"
    with ZipFile(photos, "w") as archive:
        archive.writestr("holiday/sea.jpg", b"jpg")
        archive.writestr("holiday/list.txt", b"text")
        archive.writestr("holiday/first.nanomuck/", b"")  # a folder is no project file
    assert refused(service, photos, tmp_path / "a") == (
        "There is no NanoMuck project in this ZIP. Ask the sender to use Share project.")
    text = tmp_path / "text.zip"
    text.write_text("not a ZIP", encoding="utf-8")
    assert "This is not a ZIP file" in refused(service, text, tmp_path / "a")
    half = shared_zip(service, project, tmp_path, name="half.zip")
    half.write_bytes(half.read_bytes()[:900])
    assert "did not arrive whole" in refused(service, half, tmp_path / "a")
    assert "There is no file" in refused(service, tmp_path / "gone.zip", tmp_path / "a")
    # One byte flipped on a USB stick: the ZIP opens, one file of it does not.
    flipped = shared_zip(service, project, tmp_path, name="flipped.zip")
    data = bytearray(flipped.read_bytes())
    data[data.index(b"module counter")] ^= 1
    flipped.write_bytes(bytes(data))
    assert "src/counter.sv in this ZIP is damaged" in refused(service, flipped, tmp_path / "a")


@pytest.mark.parametrize("packing", [ZIP_DEFLATED, ZIP_BZIP2, ZIP_LZMA],
                         ids=["deflate", "bzip2", "lzma"])
@pytest.mark.parametrize("place", [4, 40], ids=["start", "middle"])
def test_damaged_data_is_a_plain_refusal_however_the_zip_is_packed(
        suite, tmp_path, packing, place):
    """Another program may pack a ZIP again, and each packing reports damage in its own way."""
    service, project = suite
    plain, packed = shared_zip(service, project, tmp_path), tmp_path / "packed.zip"
    with ZipFile(plain) as original, ZipFile(packed, "w", packing) as again:
        for name in original.namelist():
            again.writestr(name, original.read(name))
    with ZipFile(packed) as archive:
        entry = archive.getinfo("src/counter.sv")
        start = entry.header_offset + 30 + len(entry.filename.encode())
        assert entry.compress_size > place + 24
    data = bytearray(packed.read_bytes())
    data[start + place:start + place + 24] = b"\xff" * 24
    packed.write_bytes(data)
    message = refused(service, packed, tmp_path / "received")
    assert "ZIP" in message and "Traceback" not in message and len(message) < 300


def test_the_largest_shared_project_can_be_imported(suite, tmp_path):
    service, project = suite
    names = [Path(project.descriptorPath).name]
    Path(project.root, "many").mkdir()
    for number in range(1999):
        Path(project.root, "many", f"{number}.v").write_text("", encoding="utf-8")
        names.append(f"many/{number}.v")
    archive = Path(project.root, service.export(project, names, True)["path"])
    restored = service.import_bundle(str(archive), str(tmp_path / "large"))
    assert len(list(Path(restored.root, "many").iterdir())) == 1999


def test_only_the_suggested_projects_folder_is_created(suite, tmp_path, monkeypatch):
    service, project = suite
    home = tmp_path / "Jürgen"
    home.mkdir()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    archive = shared_zip(service, project, tmp_path)
    assert "There is no folder" in refused(service, archive, home / "Other" / "shared")
    bad = shared_zip(service, project, tmp_path, lambda e: e.update({"src/counter.sv": b"x"}),
                     "bad.zip")
    refused(service, bad, home / "NanoMuck" / "shared")
    assert list(home.iterdir()) == []  # a refused ZIP leaves no folder behind either
    restored = service.import_bundle(str(archive), str(home / "NanoMuck" / "shared"))
    assert Path(restored.root) == home / "NanoMuck" / "shared"


def test_a_shared_project_is_not_unpacked_inside_another_one(suite, tmp_path):
    """The rule for a new project: the files would belong to both."""
    service, project = suite
    archive, root = shared_zip(service, project, tmp_path), Path(project.root)
    before = sorted(root.rglob("*"))
    for target in (root / "copy", root / "src" / "copy"):
        said = refused(service, archive, target)
        assert said.startswith(f"{target.parent} belongs to the project shared. Its project file "
                               f"is {project.descriptorPath}. ")
        assert f"Choose {tmp_path}, or another folder outside this project." in said
    assert sorted(root.rglob("*")) == before
    # A loose project file beside it is no project.
    (tmp_path / "from a friend.nanomuck").write_text("{}", encoding="utf-8")
    assert service.import_bundle(str(archive), str(tmp_path / "received")).root


def test_a_folder_that_cannot_be_written_is_named(suite, tmp_path, monkeypatch):
    service, project = suite
    archive = shared_zip(service, project, tmp_path)

    def denied(**_):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(design_suite.tempfile, "mkdtemp", denied)
    message = refused(service, archive, tmp_path / "received")
    assert f"cannot write to {tmp_path} (Permission denied)" in message


def test_paths_too_long_for_windows_are_refused_before_writing(suite, tmp_path, monkeypatch):
    service, project = suite
    deep = "src/" + "d" * 80 + ".v"
    Path(project.root, deep).write_text("", encoding="utf-8")
    selected = [Path(project.descriptorPath).name, deep]
    archive = Path(project.root, service.export(project, selected, True)["path"])
    parent = tmp_path / ("p" * (259 - len(str(tmp_path)) - 1 - 1 - 20 - 1 - len(deep)))
    parent.mkdir()
    monkeypatch.setattr("nanomuckd.projects.service.IS_WINDOWS", True)
    started = []
    mkdtemp = design_suite.tempfile.mkdtemp
    monkeypatch.setattr(design_suite.tempfile, "mkdtemp",
                        lambda **options: started.append(1) or mkdtemp(**options))
    message = refused(service, archive, parent / ("n" * 21))
    assert "too long for Windows: a file in it needs 260 characters" in message
    assert message.endswith("for example C:\\chips.") and not started
    assert service.import_bundle(str(archive), str(parent / ("n" * 20))).root


def test_the_zip_is_named_after_the_project(suite, tmp_path):
    service, project = suite
    for name, label in (("shared", "shared"), ("Jürgen: ALU/2", "J-rgen- ALU-2"), ("…", "project")):
        named = project.model_copy(update={"descriptor": project.descriptor | {"name": name}})
        path = service.export(named, [Path(project.descriptorPath).name], True)["path"]
        assert path.startswith(f".wafersmith/exports/{label}-") and path.endswith(".zip")
        assert Path(project.root, path).is_file()


@pytest.fixture
def answers(suite, monkeypatch):
    """Save tool wishes and say what Linux answers about each tool; returns the check."""
    service, project = suite
    service.runtime = SimpleNamespace(status=lambda: RuntimeStatus(
        type="wsl", status="available", detail="Test"))

    async def check(tools, said):
        async def tool_answer(self, executable):
            answer = said[executable]
            if isinstance(answer, Exception):
                raise answer
            return answer

        monkeypatch.setattr("nanomuckd.runtime.suite.SuiteRuntime.tool_answer", tool_answer)
        service.save(project, {"tools": tools}, {}, service.state(project)["sha256"])
        return await service.inspect(project)

    return check


async def test_another_version_is_named_and_not_called_missing(answers):
    result = await answers(
        {name: {"version": asked} for name, asked in (
            ("verilator", "5.038"), ("yosys", "auto"), ("magic", "auto"), ("klayout", "auto"))},
        {"verilator": ToolAnswer("other_version", "Verilator 5.020 2024-01-01 rev x", "5.038"),
         "yosys": ToolAnswer("ready", "Yosys 0.46 (git sha1 e97731dd9)"),
         "magic": ToolAnswer("missing"), "klayout": TimeoutError()})
    rows = {row["id"]: row for row in result["checks"]}
    assert rows["verilator"] == {
        "id": "verilator", "state": "other_version", "available": True, "matches": False,
        "version": "Verilator 5.020 2024-01-01 rev x", "requested": "5.038",
        "detail": "5.020 is installed. This project asks for 5.038."}
    assert [(rows[name]["available"], rows[name]["matches"], rows[name]["detail"])
            for name in ("yosys", "magic", "klayout")] == [
        (True, True, "Installed: 0.46."), (False, False, "Not installed."),
        (False, False, "It gave no answer. Try again.")]
    assert result["requirementsMatched"] is False


async def test_an_empty_list_is_no_mismatch(answers):
    result = await answers({"verilator": {"enabled": False}}, {})
    assert (result["checks"], result["requirementsMatched"]) == ([], None)


async def test_icarus_without_its_second_program_is_said(answers):
    icarus = ToolAnswer("ready", "Icarus Verilog version 12.0 (stable)")
    result = await answers({"iverilog": {}, "vvp": {"enabled": False}}, {"iverilog": icarus})
    assert [(row["id"], row["matches"], row["detail"]) for row in result["checks"]] == [
        ("iverilog", True, "Installed: 12.0."), ("vvp", False, "Icarus needs vvp too.")]
    assert result["requirementsMatched"] is False
    # Never named, it is taken from this PC, so it is asked like the others.
    result = await answers({"iverilog": {}}, {"iverilog": icarus, "vvp": icarus})
    assert result["requirementsMatched"] is True


@pytest.mark.parametrize(("answer", "detail"), [
    (ToolAnswer("other_version", "Verilator 5.020 2024-01-01 rev x", "5.038"),
     "Verilator 5.020 is installed. This project asks for 5.038."),
    (ToolAnswer("off"), "Verilator is switched off in this project's tools."),
    (ToolAnswer("no_answer"), "Verilator gave no answer. Linux may be busy. Try again."),
    (ToolAnswer("missing"), "Test Verilator simulation cannot start."),
    (ToolAnswer("ready", "Verilator 5.020"), "Verilator is ready."),
])
async def test_the_simulator_says_why_it_cannot_start(answer, detail):
    async def tool_answer(_name):
        return answer

    runtime = SimpleNamespace(tool_answer=tool_answer, status=lambda: RuntimeStatus(
        type="wsl", status="available", detail="Test"))
    status = await VerilatorAdapter(runtime, None).probe()
    assert (status.detail, status.state, status.asked, status.available) == (
        detail, answer.state, answer.asked, answer.state == "ready")


@pytest.mark.parametrize(("compiler", "runner", "detail", "state"), [
    (ToolAnswer("ready", "Icarus Verilog version 12.0 (stable)"), ToolAnswer("off"),
     "Icarus needs vvp too, and vvp is switched off in this project's tools.", "off"),
    (ToolAnswer("other_version", "Icarus Verilog version 11.0 (stable)", "12.0"),
     ToolAnswer("ready", "x"), "Icarus 11.0 is installed. This project asks for 12.0.",
     "other_version"),
    (ToolAnswer("ready", "x"), ToolAnswer("no_answer"),
     "Icarus needs vvp too, and vvp gave no answer. Linux may be busy. Try again.", "no_answer"),
    (ToolAnswer("missing"), ToolAnswer("missing"),
     "Icarus is not installed. Install its programs iverilog and vvp.", "missing"),
    (ToolAnswer("ready", "x"), ToolAnswer("ready", "x"), "Icarus and vvp are ready.", "ready"),
])
async def test_icarus_says_which_of_its_programs_is_not_ready(compiler, runner, detail, state):
    async def tool_answer(name):
        return compiler if name == "iverilog" else runner

    status = await IcarusAdapter(SimpleNamespace(tool_answer=tool_answer), None).probe()
    assert (status.detail, status.state, status.available) == (detail, state, state == "ready")
