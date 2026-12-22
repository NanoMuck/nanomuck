"""No personal data of the people who build NanoMuck leaves with it.

``scripts/personal_data_gate.py`` looks for it in the source tree (the test below runs that, so CI
does) and in what a release hands out (``scripts/release_assets.py`` runs that, see
``test_release_assets.py``). The other tests plant made-up data and check that the gate finds it,
that it never prints it, and that something it cannot open is never called clean.

Every planted text is put together while the tests run: written out here, the gate would find it.
"""

from __future__ import annotations

import bz2
import gzip
import hashlib
import io
import json
import lzma
import marshal
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest
from package_fixtures import installer_with_service, nsis_installer, one_file_program

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

import personal_data_gate as gate  # noqa: E402

COMBINED = ROOT / "examples" / "pwm-analog-chip" / "layout" / "combined"
NAME = "Zo" + "ltan"
USERS = "C:" + "\\Users\\"
FOLDER = USERS + NAME
MAIL = NAME.lower() + ".example" + "@" + "gmail.com"


@pytest.fixture(autouse=True)
def no_private_list(monkeypatch: pytest.MonkeyPatch) -> None:
    """The result must not depend on the list that the person running the tests may have."""
    monkeypatch.delenv(gate.TERMS_VARIABLE, raising=False)


def check(*paths: Path, allow: list[gate.Allowed] | None = None,
          terms: list[str] | None = None) -> gate.Gate:
    found = gate.Gate(allow or [], terms)
    found.scan_package(list(paths))
    return found


def packed_tar(entries: dict[str, bytes], mode: str = "w") -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode=mode) as archive:
        for name, data in entries.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return out.getvalue()


def packed_zip(entries: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return out.getvalue()


# ------------------------------------------------------------------------------- the repository


def test_the_source_tree_holds_no_personal_data(capsys: pytest.CaptureFixture[str]) -> None:
    code = gate.main(["source"])
    out = capsys.readouterr().out
    assert code == gate.EXIT_OK, out
    assert " 0 findings, 0 not read; private terms: not checked" in out


def test_the_fingerprints_of_the_scrubbed_evidence_are_current() -> None:
    """The private folder in three evidence files was replaced; every record that holds the
    fingerprint of one of them (or of a file that holds it) was brought up to date with it."""
    def digest(path: Path) -> str:
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def record(name: str) -> dict:
        return json.loads((COMBINED / name).read_text(encoding="utf-8"))

    review = record("reliability-review.json")["nativeCoreEmScreen"]
    log = digest(COMBINED / "core-em-native.log")
    assert record("core-em-screen.json")["nativeLogSha256"] == log
    assert review["report"]["nativeLogSha256"] == log
    assert review["sha256"] == digest(COMBINED / "core-em-screen.json")
    assert review["report"] == record("core-em-screen.json")
    files = record("verification.json")["files"]
    assert files["layout/combined/density.log"] == digest(COMBINED / "density.log")
    stale = [name for name, expected in files.items()
             if digest(ROOT / "examples" / "pwm-analog-chip" / name) != expected]
    assert stale == []


def test_the_change_of_the_evidence_is_written_down() -> None:
    for document in ("examples/pwm-analog-chip/TAPEOUT_READINESS.md",
                     "docs/CERTIFICATION_AND_LICENSING.md"):
        text = " ".join((ROOT / document).read_text(encoding="utf-8").split())
        assert "On 2026-12-15 the private folder prefix in three evidence files" in text, document
        assert "No measured value was changed and no tool was run again." in text, document


# ------------------------------------------------------------------------------- the rules


@pytest.mark.parametrize("encoding", ["utf-8", "utf-16", "utf-16-le"])
@pytest.mark.parametrize(("text", "rule"), [
    (FOLDER + "\\chips", "home-folder"),
    (FOLDER.upper(), "home-folder"),
    (FOLDER.lower().replace("\\", "/") + "/chips", "home-folder"),
    (FOLDER.replace("\\", "\\\\") + "\\\\chips", "home-folder"),  # as JSON and source code write it
    ("/mnt/d" + "/Users/" + NAME + "/chips", "home-folder"),
    ("/c" + "/Users/" + NAME + "/chips", "home-folder"),  # as Git Bash writes it
    ("none" + FOLDER, "home-folder"),  # a word directly before it
    ("saved to '" + "/ho" + "me/" + NAME.lower() + "'", "home-folder"),
    (USERS + "Łukasz", "home-folder"),
    (USERS + "AdaLovelace", "home-folder"),  # a longer name than one that is allowed
    (MAIL, "personal-mail"),
    ("<" + MAIL.upper() + ">", "personal-mail"),
    (NAME + "@" + "web.de", "personal-mail"),
])
def test_a_planted_text_is_found_in_both_encodings(
    tmp_path: Path, text: str, rule: str, encoding: str
) -> None:
    (tmp_path / "a.bin").write_bytes(b"\x01" + f"before {text} after".encode(encoding))
    found = check(tmp_path)
    assert dict(found.findings) == {("a.bin", rule): 1}
    assert found.exit_code(source=False) == gate.EXIT_FOUND


@pytest.mark.parametrize("text", [
    USERS + "Ada\\chips", USERS + "O'Brien\\x", USERS + "Jürgen\\x", USERS + "you\\x",
    USERS + "<user>\\x", USERS + "%USERNAME%\\x", USERS + "{name}", USERS + "$USER",
    USERS + "Public", "/ho" + "me/nanomuck/.cache", "/ho" + "me/runner/work",
    "/opt/ho" + "me/" + NAME, "https://example.com/ho" + "me/" + NAME,
    "%USERPROFILE%\\chips", "git@" + "github.com:x/y.git",
    "someone" + "@" + "example.invalid", "a@" + "gmailx.com", "a@" + "me.company",
    "https://users/" + NAME,
])
def test_made_up_names_placeholders_and_ordinary_addresses_pass(tmp_path: Path, text: str) -> None:
    (tmp_path / "a.txt").write_text(text, encoding="utf-8")
    (tmp_path / "b.txt").write_text(text, encoding="utf-16")
    assert check(tmp_path).findings == {}


def compiled(text: str) -> bytes:
    """A compiled Python module that holds this text and directly after it another one."""
    return marshal.dumps(
        compile(f"def f():\n    return ({text!r}, 'another text')", "m.py", "exec"))


@pytest.mark.parametrize("start", [
    FOLDER + "\\", FOLDER.replace("\\", "/") + "/", "/mnt/c" + "/Users/" + NAME + "/",
    "/ho" + "me/" + NAME.lower() + "/",
])
def test_a_home_folder_in_a_compiled_module_is_found_whatever_its_length(start: str) -> None:
    """Python keeps the length of a text in the byte before it: 70 is also an F, 50 is also a 2."""
    missed = []
    for length in range(len(start), 140):
        found = gate.Gate()
        found.look("m", compiled(start.ljust(length, "a")))
        if found.findings != {("m", "home-folder"): 1}:
            missed.append(length)
    assert missed == []


def test_a_mail_address_in_a_compiled_module_is_found_before_another_text() -> None:
    found = gate.Gate()
    found.look("m", compiled(MAIL))
    assert found.findings == {("m", "personal-mail"): 1}


def test_what_stands_around_a_match_counts_in_a_text_and_not_in_a_program() -> None:
    """The texts of a program follow each other without a gap, so nothing can be read from it."""
    words = ("a value" + "/ho" + "me/" + NAME + " a@" + "me.company").encode()
    for data, expected in ((words, {}), (b"\0" + words, {("x", "home-folder"): 1,
                                                          ("x", "personal-mail"): 1})):
        found = gate.Gate()
        found.look("x", data)
        assert found.findings == expected


def test_the_output_names_file_rule_and_count_and_never_the_text(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "out"
    folder.mkdir()
    (folder / "log.txt").write_text(f"{FOLDER}\\a {FOLDER}\\b {MAIL} Hush-Hush", encoding="utf-8")
    (folder / "files.zip").write_bytes(packed_zip({f"C/{MAIL}/x.txt": b"x", "hush-hush.txt": b""}))
    words = tmp_path / "words.txt"
    words.write_text("hush-hush\n\n", encoding="utf-8")
    monkeypatch.setenv(gate.TERMS_VARIABLE, str(words))
    assert gate.main(["package", str(folder)]) == gate.EXIT_FOUND
    out = capsys.readouterr().out
    assert "FOUND home-folder: 2 in log.txt" in out and "FOUND personal-mail: 1 in log.txt" in out
    assert "FOUND private-term: 1 in log.txt" in out
    assert "FOUND personal-mail: 1 in files.zip!C/[hidden]/x.txt" in out
    assert "FOUND private-term: 1 in files.zip![hidden].txt" in out
    assert "private terms: 1 checked" in out
    for secret in (NAME, MAIL, "hush", str(words)):
        assert secret.lower() not in out.lower()


def test_private_words_come_from_a_file_outside_and_an_address_is_no_exception(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    handle = "hushperson"
    folder, words = tmp_path / "out", tmp_path / "words.txt"
    folder.mkdir()
    (folder / "a.txt").write_text(
        "https://github.com/someone/nanomuck/issues", encoding="utf-8")
    words.write_text(handle[:5] + "\n", encoding="utf-8")  # the handle starts with it
    monkeypatch.setenv(gate.TERMS_VARIABLE, str(words))
    assert gate.main(["package", str(folder)]) == gate.EXIT_OK
    (folder / "b.txt").write_text(
        f"by {handle}, see https://github.com/{handle}/nanomuck", encoding="utf-8")
    assert gate.main(["package", str(folder)]) == gate.EXIT_FOUND
    assert "FOUND private-term: 2 in b.txt" in capsys.readouterr().out
    # a list that was asked for and cannot be used is an error, not "nothing to look for"
    for content in (None, "", "ab\n"):
        words.unlink(missing_ok=True)
        if content is not None:
            words.write_text(content, encoding="utf-8")
        assert gate.main(["package", str(folder)]) == gate.EXIT_UNREADABLE


# ------------------------------------------------------------------------------- packed files


def test_a_zip_inside_a_tar_is_opened(tmp_path: Path) -> None:
    inner = packed_zip({"notes/log.txt": FOLDER.encode(), "clean.txt": b"nothing"})
    for number, data in enumerate((
            packed_tar({"deep/files.zip": inner}), packed_tar({"deep/files.zip": inner}, "w:gz"),
            packed_tar({"deep/files.zip": inner}, "w:xz"),
            packed_tar({"deep/files.zip": inner}, "w:bz2"),
            gzip.compress(inner), bz2.compress(inner), lzma.compress(inner))):
        path = tmp_path / f"{number}.bin"  # known by its content, not by its name
        path.write_bytes(data)
        found = check(path)
        assert [(label.rsplit("!", 1)[1], rule) for label, rule in found.findings] == [
            ("notes/log.txt", "home-folder")], number
        assert found.unreadable == []


@pytest.mark.parametrize("data", [
    pytest.param(packed_zip({"a.txt": b"text" * 50})[:60], id="cut-off-zip"),
    pytest.param(gzip.compress(b"text" * 500)[:-12], id="cut-off-gz"),
    pytest.param(b"7z\xbc\xaf\x27\x1c" + b"\0" * 40, id="7z"),
    pytest.param(b"not a zip at all", id="only-named-zip"),
    pytest.param(one_file_program({"a": b"text"})[:20] + one_file_program({"a": b"text"})[40:],
                 id="damaged-program"),
    pytest.param(nsis_installer([b"a", b"text" * 500])[:-30], id="cut-off-installer"),
])
def test_what_cannot_be_opened_is_an_error_and_not_a_pass(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], data: bytes
) -> None:
    for name, content in (("a.zip", data), ("b.bin", packed_tar({"inside.zip": data}))):
        path = tmp_path / name
        path.write_bytes(content)
        assert gate.main(["package", str(path)]) == gate.EXIT_UNREADABLE
        assert "NOT READ " + name in capsys.readouterr().out


def test_too_many_layers_and_too_much_data_are_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = b"text"
    for _ in range(gate.MAX_DEPTH + 1):
        data = packed_zip({"a.zip": data})
    (tmp_path / "deep.zip").write_bytes(data)
    assert check(tmp_path / "deep.zip").exit_code(source=False) == gate.EXIT_UNREADABLE
    (tmp_path / "big.zip").write_bytes(packed_zip({"a.txt": b"0" * 5000}))
    assert check(tmp_path / "big.zip").exit_code(source=False) == gate.EXIT_OK
    monkeypatch.setattr(gate, "MAX_PART", 4000)
    assert check(tmp_path / "big.zip").exit_code(source=False) == gate.EXIT_UNREADABLE


def test_a_file_or_folder_that_is_not_there_is_an_error(tmp_path: Path) -> None:
    assert gate.main(["package", str(tmp_path / "none")]) == gate.EXIT_UNREADABLE
    assert gate.main(["package", str(tmp_path)]) == gate.EXIT_UNREADABLE  # an empty folder


def test_the_service_program_inside_the_installer_is_opened(tmp_path: Path) -> None:
    setup = tmp_path / "NanoMuck_1.2.3_x64-setup.exe"
    setup.write_bytes(installer_with_service())
    found = check(setup)
    assert (found.findings, found.unreadable) == ({}, [])
    assert found.opened["installer"] == 1 and found.opened["program"] == 1

    setup.write_bytes(installer_with_service(
        {"nanomuckd/resources/pwm/a.log": FOLDER.encode(), "ok.txt": b"ok"},
        {"nanomuckd.app": b"code", "nanomuckd.mail": compiled(MAIL),
         "nanomuckd.trust": compiled((FOLDER + "\\").ljust(70, "a"))}))
    found = check(setup)
    assert sorted(label.split("!", 2)[2] for label, _rule in found.findings) == [
        "PYZ.pyz!nanomuckd.mail", "PYZ.pyz!nanomuckd.trust",
        "nanomuckd/resources/pwm/a.log"]


@pytest.mark.parametrize(("name", "data"), [
    ("NanoMuck_1.2.3_x64-setup.exe", b"MZ an installer in another format"),
    ("NanoMuck_1.2.3_x64-setup.exe", nsis_installer([b"script", b"MZ a shell, no service"])),
    ("nanomuckd.exe", b"MZ a program in another format"),
])
def test_an_installer_or_service_that_was_not_opened_is_never_called_clean(
    tmp_path: Path, name: str, data: bytes
) -> None:
    (tmp_path / name).write_bytes(data)
    assert check(tmp_path / name).exit_code(source=False) == gate.EXIT_UNREADABLE


def test_the_program_reader_agrees_with_pyinstaller(tmp_path: Path) -> None:
    """The gate and the fixtures know the format by heart; PyInstaller judges both."""
    readers = pytest.importorskip("PyInstaller.archive.readers")
    writers = pytest.importorskip("PyInstaller.archive.writers")
    source = tmp_path / "log.txt"
    source.write_bytes(b"line\r\n" * 4000)
    code = compile("x = 'a constant'", "m.py", "exec")
    writers.ZlibArchiveWriter(str(tmp_path / "PYZ.pyz"), [("pkg.m", "m.py", "PYMODULE")],
                              {"pkg.m": code})
    target = tmp_path / "p.pkg"
    writers.CArchiveWriter(str(target), [
        ("data/log.txt", str(source), True, "x"), ("data/raw.txt", str(source), False, "x"),
        ("PYZ.pyz", str(tmp_path / "PYZ.pyz"), False, "z")], "python313.dll")
    data = b"MZ" + b"\0" * 100 + target.read_bytes()
    parts = dict(gate.program_parts(data))
    assert parts["data/log.txt"] == parts["data/raw.txt"] == source.read_bytes()
    assert b"a constant" in dict(gate.module_parts(parts["PYZ.pyz"]))["pkg.m"]
    # and the other way round: PyInstaller reads what the fixture writes
    target.write_bytes(one_file_program({"data/a.txt": b"text"}, {"pkg.m": b"code"}))
    archive = readers.CArchiveReader(str(target))
    assert archive.extract("data/a.txt") == b"text" and "PYZ.pyz" in archive.toc


# ------------------------------------------------------------------------------- the allow list


def small_repository(path: Path, files: dict[str, str], allowed: list[dict]) -> Path:
    (path / "scripts").mkdir(parents=True)
    (path / gate.ALLOW_FILE).write_text(json.dumps({"allowed": allowed}), encoding="utf-8")
    for name, text in files.items():
        (path / name).parent.mkdir(parents=True, exist_ok=True)
        (path / name).write_text(text, encoding="utf-8")
    for command in (["init", "-q"], ["add", "-A"]):
        subprocess.run(["git", "-C", str(path), *command], check=True, capture_output=True)
    return path


def entry(path: str, rule: str = "personal-mail", **extra: object) -> dict:
    return {"path": path, "rule": rule, "reason": "The author named in a licence text.", **extra}


def test_an_allowed_file_passes_for_its_rule_only_and_also_inside_the_source_archive(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    root = small_repository(
        tmp_path / "r", {"legal/LICENCE": f"(c) {MAIL}"}, [entry("legal/LICENCE")])
    assert gate.main(["source", "--root", str(root)]) == gate.EXIT_OK
    (tmp_path / "source.zip").write_bytes(packed_zip({"app-1.0/legal/LICENCE": MAIL.encode()}))
    allow = gate.load_allow(root / gate.ALLOW_FILE)
    assert check(tmp_path / "source.zip", allow=allow).findings == {}
    (root / "legal" / "LICENCE").write_text(f"(c) {MAIL} {FOLDER}", encoding="utf-8")
    assert gate.main(["source", "--root", str(root)]) == gate.EXIT_FOUND
    assert "FOUND home-folder: 1 in legal/LICENCE" in capsys.readouterr().out


def test_an_entry_of_the_allow_list_that_matches_nothing_is_an_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    files = {"README.md": "nothing"}
    root = small_repository(tmp_path / "a", files, [entry("legal/LICENCE")])
    assert gate.main(["source", "--root", str(root)]) == gate.EXIT_FOUND
    assert "NOT USED: the allow list has legal/LICENCE (personal-mail)" in capsys.readouterr().out
    # the source tree cannot judge these two: one is about built files, one needs the private list
    root = small_repository(tmp_path / "b", files, [
        entry("*.dll", packageOnly=True), entry("OWNERS", "private-term")])
    assert gate.main(["source", "--root", str(root)]) == gate.EXIT_OK


def test_an_allowed_test_file_passes_with_its_made_up_names_only() -> None:
    """A real diagnostics text is most likely to be pasted into these files: each entry for a home
    folder in a file of ours says which names it is for."""
    ours = [entry for entry in gate.load_allow(ROOT / gate.ALLOW_FILE)
            if entry.rule == "home-folder" and not entry.package_only
            and not entry.path.startswith("targets/")]  # pinned templates of other projects
    assert len(ours) == 4
    for item in ours:
        content = (ROOT / item.path).read_bytes()
        for planted, expected in (("", {}), (FOLDER, {(item.path, "home-folder"): 1})):
            found = gate.Gate([item])
            found.look(item.path, content + planted.encode())
            assert found.findings == expected, item.path


@pytest.mark.parametrize("damage", [
    {"rule": "anything"}, {"reason": ""}, {"reason": "ok"},
    {"names": ["ada"]}, {"rule": "home-folder", "names": []}, {"rule": "home-folder", "names": [1]},
])
def test_an_entry_without_a_known_rule_and_a_reason_is_refused(
    tmp_path: Path, damage: dict
) -> None:
    root = small_repository(tmp_path / "r", {"a": "x"}, [{**entry("a"), **damage}])
    assert gate.main(["source", "--root", str(root)]) == gate.EXIT_UNREADABLE
