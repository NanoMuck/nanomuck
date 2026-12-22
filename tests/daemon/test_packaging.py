"""Every path the package or the Windows build bundles must exist in a clean checkout.

A forced include of a path that git does not track (for example an emptied directory)
works on a developer machine and breaks every clean CI install.
"""

from __future__ import annotations

import json
import re
import runpy
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import get_args

import pytest
from nanomuckd import resource_files
from nanomuckd.declared_files import FIELDS, named, share_list
from nanomuckd.models import ProjectCreateRequest
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.templates import RELEASE, SOURCE_ONLY, TEMPLATES

ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / "scripts" / "build-windows.ps1"


def test_release_build_guard_and_generated_cleanup():
    script = (ROOT / "scripts/build-windows.ps1").read_text(encoding="utf-8")
    assert "param([switch]$Release)" in script
    assert "$Release -and $TreeStatus.Count -gt 0" in script
    assert '(Get-Item -LiteralPath $DaemonOutput).LastWriteTime -lt $BuildStarted' in script
    assert '"$Installer.sha256"' in script
    assert '"$Installer.manifest.json"' in script
    assert "Refusing cleanup outside generated staging directory" in script


def test_windows_desktop_and_daemon_are_packaged_without_console() -> None:
    entry = (ROOT / "src-tauri/src/main.rs").read_text(encoding="utf-8")
    assert '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]' in entry
    script = (ROOT / "scripts/build-windows.ps1").read_text(encoding="utf-8")
    assert "--windowed `" in script


def test_windowless_daemon_restores_missing_streams(tmp_path, monkeypatch) -> None:
    import sys

    from nanomuckd.__main__ import configure_windowless_stdio

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    configure_windowless_stdio()
    stream = sys.stdout
    try:
        assert stream is sys.stderr
        assert stream.isatty() is False
        stream.write("windowless startup diagnostics\n")
        stream.flush()
        assert "startup diagnostics" in (
            tmp_path / "NanoMuck/logs/nanomuckd.log"
        ).read_text(encoding="utf-8")
    finally:
        stream.close()


def test_daemon_preserves_existing_console_streams() -> None:
    import sys

    from nanomuckd.__main__ import configure_windowless_stdio

    original = (sys.stdout, sys.stderr)
    configure_windowless_stdio()
    assert (sys.stdout, sys.stderr) == original


def _tracked() -> set[str]:
    listed = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True,
                            check=True).stdout.splitlines()
    return set(listed)


def _exists_in_git(relative: str, tracked: set[str]) -> bool:
    relative = relative.replace("\\", "/").rstrip("/")
    return relative in tracked or any(path.startswith(relative + "/") for path in tracked)


def test_wheel_force_includes_are_tracked() -> None:
    config = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    includes = config["tool"]["hatch"]["build"]["targets"]["wheel"]["force-include"]
    tracked = _tracked()
    missing = [source for source in includes if not _exists_in_git(source, tracked)]
    assert not missing, f"force-include paths not tracked by git: {missing}"


def test_windows_build_bundles_only_tracked_paths() -> None:
    script = (ROOT / "scripts" / "build-windows.ps1").read_text(encoding="utf-8")
    tracked = _tracked()
    examples = re.search(r"foreach \(\$ExampleName in @\(([^)]*)\)\)", script).group(1)
    for name in re.findall(r"'([^']+)'", examples):
        assert _exists_in_git(f"examples/{name}", tracked), name
    for relative in re.findall(r"Join-Path \$RepoRoot '([^']+)'", script):
        if relative.startswith(("app\\dist", ".venv", "src-tauri", "work\\")) or relative == "work":
            continue  # build outputs (work\ also holds generated build configs)
        assert _exists_in_git(relative, tracked), relative


# ---------------------------------------------------------------------- the samples of New project


def staged_samples(script: str) -> list[str]:
    """The folders below examples/ that the Windows build copies."""
    return re.findall(r"'([^']+)'", re.search(
        r"foreach \(\$ExampleName in @\(([^)]*)\)\)", script).group(1))


def bundled_samples(script: str) -> dict[str, str]:
    """The copied folders that go into the service, and their place in it."""
    return dict(re.findall(
        r"--add-data \"\$\(Join-Path \$ExampleStage '([^']+)'\);([^\"]+)\"", script))


def wheel_samples(pyproject: str) -> dict[str, str]:
    """The same for the Python package. A single file of a sample counts as a folder of its own,
    so a sample that is packed file by file is not a packed sample."""
    includes = tomllib.loads(pyproject)["tool"]["hatch"]["build"]["targets"]["wheel"][
        "force-include"]
    return {source.removeprefix("examples/"): target for source, target in includes.items()
            if source.startswith("examples")}


def shown_samples(text: str) -> list[tuple[str, str, str]]:
    """Id, area and name of the samples on the create card (app/src/templates.ts)."""
    table = text.split("export const PROJECT_EXAMPLES = [", 1)[1].split("\n] as const", 1)[0]
    rows = re.findall(r'^  \{ id: "([^"]+)", area: "([^"]+)", name: "([^"]+)", type: ', table, re.M)
    assert len(rows) == len(re.findall(r"\bid:", table)) == table.count("\n"), "one line per sample"
    return rows


def packing_faults(folders: list[str], places: dict[str, str] | None = None) -> list[str]:
    """Why a list of packed example folders is not exactly the offered samples."""
    offered = [folder for folder, _ in RELEASE.values()]
    kept = [folder for folder, _ in SOURCE_ONLY.values()]
    found = [f"offered, but not packed: {folder}" for folder in offered if folder not in folders]
    for folder in folders:
        inside = [other for other in kept
                  if f"{other}/".startswith(f"{folder}/") or folder.startswith(f"{other}/")]
        if inside:
            found.append(f"in the source only, but packed with {folder}: {', '.join(inside)}")
        elif folder not in offered:
            found.append(f"not a whole folder of an offered sample: {folder}")
    found += [f"packed twice: {folder}" for folder in set(folders) if folders.count(folder) > 1]
    found += [f"packed into another place: {folder} -> {target}"
              for folder, target in (places or {}).items()
              if target != f"nanomuckd/resources/{folder}"]
    return found


def missing_files(folder: str, project: str, tracked: set[str], root: Path = ROOT) -> list[str]:
    """What an installed copy of a sample would lack: the packages hold the files that Git tracks,
    so a file that is only on this disk counts as missing."""
    base = root / "examples" / folder
    packed = {name.removeprefix(f"examples/{folder}/") for name in tracked
              if name.startswith(f"examples/{folder}/")
              # What scripts/build-windows.ps1 leaves out of every sample.
              and not re.search(r"(^|/)(\.wafersmith|__pycache__)(/|$)|\.(ext|pyc)$", name)}
    wanted = {project: "its project file", "README.md": "its page", "GUIDE.md": "its guide"}
    descriptor = json.loads((base / project).read_text(encoding="utf-8"))
    for place, why in FIELDS.items():
        wanted |= {name: why for name in named(descriptor, place)}
    for page in ("README.md", "GUIDE.md"):
        text = (base / page).read_text(encoding="utf-8") if (base / page).is_file() else ""
        links = re.findall(r"\]\(([^)#\s]+)[^)]*\)", text)
        # A link out of the sample is no file of it: a web page, or a page of docs/.
        wanted |= {name: f"a link in {page}" for name in links
                   if not re.match(r"[a-z]+:|\.\./", name)}
        # A name in `code` can also be a file that a run or the person makes, so only those that
        # are on this disk count.
        wanted |= {name: f"named in {page}" for name in re.findall(r"`([\w./-]+\.\w+)`", text)
                   if (base / name).is_file() and base in (base / name).resolve().parents}
    return [f"{name} ({why})" for name, why in sorted(wanted.items()) if name not in packed]


def test_the_samples_are_the_same_everywhere() -> None:
    """Offered by the service, shown on the create card, copied by the Windows build, added to
    the service by it and packed into the Python package: one list in five places."""
    script = BUILD.read_text(encoding="utf-8")
    shown = shown_samples((ROOT / "app" / "src" / "templates.ts").read_text(encoding="utf-8"))
    staged, bundled = staged_samples(script), bundled_samples(script)
    wheel = wheel_samples((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert [sample for sample, _, _ in shown] == list(RELEASE)
    assert packing_faults(staged) == []
    assert packing_faults(list(bundled), bundled) == []
    assert packing_faults(list(wheel), wheel) == []


def test_every_example_is_offered_or_kept_and_the_service_knows_it() -> None:
    assert not set(RELEASE) & set(SOURCE_ONLY)
    folders = {path.parent.relative_to(ROOT / "examples").as_posix()
               for path in (ROOT / "examples").rglob("*.sbproj")
               if ".wafersmith" not in path.parts}
    assert folders == {folder for folder, _ in TEMPLATES.values()}
    assert set(get_args(ProjectCreateRequest.model_fields["template"].annotation)) == set(TEMPLATES)


@pytest.mark.parametrize("sample", RELEASE)
def test_an_offered_sample_is_packed_with_every_file_it_needs(sample: str) -> None:
    assert missing_files(*RELEASE[sample], _tracked()) == []


def test_the_packing_checks_notice_a_wrong_list() -> None:
    offered = [folder for folder, _ in RELEASE.values()]
    fifo = "digital-learning/digital-fifo"
    assert packing_faults(offered) == []
    assert packing_faults([name for name in offered if name != "counter"]) == [
        "offered, but not packed: counter"]
    for wrong, said in {
            "riscv-ooo": "in the source only, but packed with riscv-ooo: riscv-ooo",
            "pwm-analog-chip/submission": "in the source only, but packed with "
                                          "pwm-analog-chip/submission: pwm-analog-chip",
            "counter/src": "not a whole folder of an offered sample: counter/src",
            "counter": "packed twice: counter"}.items():
        assert packing_faults([*offered, wrong]) == [said]
    # The parent folder brings five examples that are not offered.
    [missing, parent] = packing_faults(
        ["digital-learning" if name == fifo else name for name in offered])
    assert missing == f"offered, but not packed: {fifo}" and "digital-alu" in parent
    assert packing_faults(offered, {"counter": "nanomuckd/resources/digital"}) == [
        "packed into another place: counter -> nanomuckd/resources/digital"]
    # A sample that is packed file by file does not count as packed.
    files = ('[tool.hatch.build.targets.wheel.force-include]\n'
             '"examples/counter/src" = "nanomuckd/resources/counter/src"\n')
    assert "offered, but not packed: counter" in packing_faults(list(wheel_samples(files)))


@pytest.mark.parametrize(("gone", "said"), [
    ("README.md", "README.md (a link in GUIDE.md)"),
    ("GUIDE.md", "GUIDE.md (a link in README.md)"),
    ("counter.sbproj", "counter.sbproj (its project file)"),
    ("constraints/counter.sdc", "constraints/counter.sdc (named in GUIDE.md)"),
    ("tb/counter_tb.sv", "tb/counter_tb.sv (a link in GUIDE.md)")])
def test_a_sample_without_one_of_its_files_is_noticed(gone: str, said: str) -> None:
    found = missing_files(*RELEASE["counter"], _tracked() - {f"examples/counter/{gone}"})
    assert found == [said]


def test_a_file_that_only_the_project_file_names_is_noticed(tmp_path: Path) -> None:
    sample = tmp_path / "examples" / "new"
    sample.mkdir(parents=True)
    (sample / "new.sbproj").write_text(json.dumps({
        "design": {"sources": ["src/a.sv"]}, "target": {"test": "test/test.py"}}), "utf-8")
    (sample / "README.md").write_text("[GUIDE.md](GUIDE.md), `notes.txt`, `made-by-a-run.vcd`")
    (sample / "notes.txt").write_text("on this disk only")
    tracked = {f"examples/new/{name}" for name in ("new.sbproj", "README.md", "src/a.sv")}
    assert missing_files("new", "new.sbproj", tracked, tmp_path) == [
        "GUIDE.md (a link in README.md)", "notes.txt (named in README.md)",
        "test/test.py (test of the chip target)"]


@pytest.fixture(scope="module")
def installed(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The service's own folder as the Windows build fills it: the schema and, of examples/, the
    tracked files of the folders that the build copies."""
    package = tmp_path_factory.mktemp("service") / "nanomuckd"
    places = bundled_samples(BUILD.read_text(encoding="utf-8"))
    for name in _tracked():
        for folder, target in places.items():
            if name.startswith(f"examples/{folder}/"):
                copy = package.parent / target / name.removeprefix(f"examples/{folder}/")
                copy.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / name, copy)
    shutil.copyfile(ROOT / "schemas/project.schema.json",
                    package / "resources" / "project.schema.json")
    return package


@pytest.fixture
def installed_service(installed: Path, monkeypatch: pytest.MonkeyPatch) -> ProjectService:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(resource_files, "PACKAGE", installed)
    return ProjectService()


def test_the_installed_service_makes_every_offered_sample_complete(
        installed_service: ProjectService, tmp_path: Path) -> None:
    for sample in RELEASE:
        project = installed_service.create(str(tmp_path), f"My {sample}", sample)
        assert {"README.md", "GUIDE.md"} <= {path.name for path in Path(project.root).iterdir()}
        assert [item.path for item in share_list(project, installed_service).files
                if item.state != "present"] == [], sample


def test_the_installed_service_says_that_another_example_is_not_part_of_it(
        installed_service: ProjectService, tmp_path: Path) -> None:
    for sample in SOURCE_ONLY:
        with pytest.raises(ProjectError) as refused:
            installed_service.create(str(tmp_path), "Mine", sample)
        assert str(refused.value) == ("This example is not part of this version. It is in the "
                                      "source of NanoMuck."), sample
        assert list(tmp_path.iterdir()) == []


def test_a_project_made_from_an_example_that_left_the_offer_still_opens(
        installed_service: ProjectService) -> None:
    for folder, name in SOURCE_ONLY.values():
        path = ROOT / "examples" / folder / name          # a project is a copy of this folder
        assert installed_service.open(str(path)).descriptorPath == str(path)


def test_the_check_of_a_packaged_program_notices_each_fault(tmp_path: Path) -> None:
    """scripts/check-packaged-evidence.py, without a program: its rules on a list of files."""
    script = runpy.run_path(str(ROOT / "scripts" / "check-packaged-evidence.py"))
    offered, kept = {"a": ("a", "a.sbproj")}, {"b": ("more/b", "b.sbproj")}
    for name, data in {"a.sbproj": b"{}\r\n", "src/a.sv": b"module a;\r\n"}.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_bytes(data)
    sources = {"a/a.sbproj": tmp_path / "a.sbproj", "a/src/a.sv": tmp_path / "src/a.sv"}
    home = script["PREFIX"]
    good = {home + name: path.read_bytes() for name, path in sources.items()}
    good |= {home + "targets/x/info.yaml": b"", "klayout/db.pyd": b""}

    def found(**change: bytes | None) -> list[str]:
        files = {name: data for name, data in (good | change).items() if data is not None}
        return script["wrong"](files, files.__getitem__, offered, kept, sources)

    assert found() == []
    for change, said in (
            ({home + "a/src/a.sv": None}, "missing in the program: a/src/a.sv"),
            ({home + "a/src/a.sv": b"module b;\r\n"}, "differs from the source: a/src/a.sv"),
            ({home + "a/src/a.sv": b"module a;\n"},
             "differs from the source in its line ends: a/src/a.sv"),
            ({home + "a/notes.txt": b""}, "packaged, but not tracked in the source: a/notes.txt"),
            ({home + "more/b/src/b.sv": b""},
             "not a sample of New project, but packaged: more/b/src/b.sv"),
            ({home + "c/c.sbproj": b""}, "not a sample of New project, but packaged: c/c.sbproj"),
            ({home + "d/d.nanomuck": b""},
             "not a sample of New project, but packaged: d/d.nanomuck"),
            ({home + "targets/.wafersmith/x": b""},
             f"a local run folder is packaged: {home}targets/.wafersmith/x")):
        assert found(**change) == [said]
    real = script["tracked_files"](ROOT, RELEASE)
    assert "counter/GUIDE.md" in real and "digital-learning/digital-fifo/README.md" in real
    assert not [name for name in real if name.startswith("digital-learning/digital-alu")]


def test_runtime_shell_scripts_use_unix_line_endings() -> None:
    """Scripts run by bash in the runtime; a CR breaks `set -o pipefail` and every line."""
    scripts = sorted((Path(__file__).resolve().parents[2] / "runtime" / "linux").glob("*.sh"))
    scripts += sorted((ROOT / "runtime" / "windows").glob("*.sh"))
    assert scripts
    assert [script.name for script in scripts if b"\r" in script.read_bytes()] == []


def test_runtime_survives_an_oom_kill_and_a_restart() -> None:
    """One OOM-killed tool must not stop every WSL session (systemd's init.scope), and the
    swap file must come back after the distribution restarts (fstab swap is ignored)."""
    script = (ROOT / "runtime" / "windows" / "provision-eda.sh").read_text(encoding="utf-8")
    assert "DefaultOOMPolicy=continue" in script
    assert "/etc/systemd/system.conf.d/siliconbench.conf" in script
    assert "systemctl enable siliconbench-swap.service" in script
    # The policy must be written for the minimal runtime too, before the toolchain exit.
    assert script.index("DefaultOOMPolicy") < script.index("if ! $install_toolchain")


def test_every_pinned_target_file_is_tracked() -> None:
    """A pinned asset that git ignores is missing from every clean checkout and CI build,
    so the MANIFEST hash check would refuse the target there."""
    root = Path(__file__).resolve().parents[2]
    listed = subprocess.run(["git", "ls-files", "--", "targets"], cwd=root, capture_output=True,
                            text=True, check=False)
    if listed.returncode != 0:
        pytest.skip("not a git checkout")
    tracked = set(listed.stdout.split("\n"))
    names = [str(manifest.parent.relative_to(root) / name).replace("\\", "/")
             for manifest in root.glob("targets/**/MANIFEST.json")
             for name in json.loads(manifest.read_text(encoding="utf-8")).get("files", {})]
    # NUL-separated bytes: text mode on Windows would turn newlines into CRLF and no path
    # would match.
    ignored = subprocess.run(["git", "check-ignore", "--no-index", "--stdin", "-z"], cwd=root,
                             input="\0".join(names).encode(), capture_output=True,
                             check=False)
    found = [name for name in ignored.stdout.decode().split("\0") if name]
    assert names and found == [], f"ignored pinned assets: {found}"
    assert tracked  # the target assets are part of the repository


def test_every_stylesheet_colour_has_all_themes() -> None:
    """A colour added to styles.css without running scripts/generate-themes.py would exist
    only in the dark theme: light and high-contrast would show it unchanged."""
    text = (ROOT / "app" / "src" / "styles.css").read_text(encoding="utf-8")
    begin, end = "/* THEME:BEGIN", "/* THEME:END */"
    assert begin in text and end in text, "run scripts/generate-themes.py"
    generated, body = text[:text.index(end)], text[text.index(end):]
    raw = re.findall(r"#[0-9a-fA-F]{3,8}\b", body)
    assert raw == [], f"raw colours outside the theme block (run generate-themes.py): {raw[:5]}"
    used = set(re.findall(r"var\(--c-([0-9a-f]{8})\)", body))
    for theme in (':root {', ':root[data-theme="light"] {', ':root[data-theme="contrast"] {'):
        block = generated[generated.index(theme):].split("}", 1)[0]
        defined = set(re.findall(r"--c-([0-9a-f]{8}):", block))
        assert used <= defined, f"{theme} lacks {sorted(used - defined)[:5]}"


def test_installer_stops_the_running_service_before_replacing_or_removing_it() -> None:
    """The service may still finish a build after its window is closed (two processes, PyInstaller's
    launcher and the service); install and uninstall must stop it or nanomuckd.exe stays locked."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    hooks = config["bundle"]["windows"]["nsis"]["installerHooks"]
    script = (ROOT / "src-tauri" / hooks).read_text(encoding="utf-8")
    for macro in ("NSIS_HOOK_PREINSTALL", "NSIS_HOOK_PREUNINSTALL"):
        body = script.split(f"!macro {macro}", 1)[1].split("!macroend", 1)[0]
        assert "NANOMUCK_STOP_SERVICE" in body, macro
        # The window holds its service: a wait before it is closed is for nothing.
        code = [line.strip() for line in body.splitlines()[1:] if line.strip()]
        assert code == ["!insertmacro NANOMUCK_ASK_TO_CLOSE", "!insertmacro NANOMUCK_STOP_SERVICE"]
    # The program stays for a few seconds without a window, until its service has ended.
    ask = script.split("!macro NANOMUCK_ASK_TO_CLOSE\n", 1)[1].split("!macroend", 1)[0]
    assert "If you have just closed it, wait a few seconds first." in ask
    assert "/SD IDOK" in script            # silent install/uninstall proceeds
    # Only this installation's service, and the folder is never written into the PowerShell text: an
    # apostrophe in it would end the text (tests/daemon/test_service_start.py runs the question).
    commands = [line for line in script.splitlines() if "nsExec::" in line]
    assert len(commands) == 2
    for command in commands:
        assert "$$_.ExecutablePath.StartsWith($$d, 'OrdinalIgnoreCase')" in command
        assert "$INSTDIR" not in command
        # The installer is 32-bit; Get-Process cannot see a 64-bit process's path there.
        assert "Get-CimInstance Win32_Process" in command and "Get-Process" not in command
    # A window that was closed a moment ago: its service ends by itself, so wait before asking.
    stop = script.split("!macro NANOMUCK_STOP_SERVICE\n", 1)[1].split("!macroend", 1)[0]
    wait, rest = stop.split("${Loop}", 1)
    assert "${Do}" in wait and "Sleep 1000" in wait and "MessageBox" not in wait
    assert wait.index('NANOMUCK_FIND "nanomuckd.exe"') < wait.index("${ExitDo}")
    assert wait.index("${ExitDo}") < wait.index("Sleep 1000"), "gone: go on at once"
    # Only an update that the program started itself meets no question: it has just asked the
    # service what runs. /P alone can be a person, whose build would stop without a word.
    question = rest[:rest.index("MessageBox")].split()
    assert question == ["${If}", "$0", "==", '"10"', "${If}", "$UpdateMode", "<>", "1"]
    assert "PassiveMode" not in stop


def test_the_installer_registers_our_ending_and_never_takes_sbproj() -> None:
    """MATLAB uses .sbproj too. tests/daemon/test_service_start.py runs the two macros."""
    script = (ROOT / "src-tauri/windows/hooks.nsh").read_text(encoding="utf-8")
    writes = [line.strip() for line in script.splitlines() if "WriteReg" in line]
    assert writes and all(line.startswith('WriteRegStr HKCU "${NANOMUCK_CLASSES}\\')
                          for line in writes)          # one person's installation, no other place
    assert [line.removeprefix('WriteRegStr HKCU "${NANOMUCK_CLASSES}\\') for line in writes
            if ".sbproj" in line] == ['.sbproj\\OpenWithProgids" "NanoMuck.Project" ""']
    assert '!define NANOMUCK_CLASSES "Software\\Classes"' in script
    # A folder with a space in the path of the account, and a project with one in its name.
    assert """'"$INSTDIR\\nanomuck.exe" "%1"'""" in script
    # The runs in test_service_start.py leave the Explorer of this PC alone, so they do not show it.
    tell = script.split("!macro NANOMUCK_TELL_EXPLORER\n", 1)[1].split("!macroend", 1)[0]
    assert "shell32::SHChangeNotify(i 0x08000000," in tell
    assert script.count("!insertmacro NANOMUCK_TELL_EXPLORER") == 2
    # Taken back when the program is gone, not before the questions of the uninstaller.
    removed = script.split("!macro NSIS_HOOK_POSTUNINSTALL\n", 1)[1].split("!macroend", 1)[0]
    assert "!insertmacro NANOMUCK_FORGET_FILES" in removed


def test_an_uninstaller_that_runs_in_place_moves_itself_out_of_the_install_folder() -> None:
    """The installer's "Already installed -> Uninstall" page starts uninstall.exe with _?=<folder>
    (it then runs in place, and a running program cannot be deleted), so the template's own Delete
    leaves it behind. The hook moves it out (a running program can be moved) and must touch
    nothing when the file is already gone (Windows Settings runs a copy from %TEMP%)."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    hooks = config["bundle"]["windows"]["nsis"]["installerHooks"]
    script = (ROOT / "src-tauri" / hooks).read_text(encoding="utf-8")
    body = script.split("!macro NSIS_HOOK_POSTUNINSTALL", 1)[1].split("!macroend", 1)[0]
    code = "\n".join(line for line in body.splitlines() if not line.lstrip().startswith(";"))
    assert '${If} ${FileExists} "$INSTDIR\\uninstall.exe"' in code   # only when it is still there
    assert 'Rename "$INSTDIR\\uninstall.exe"' in code                  # moved, not deleted
    assert 'Delete "$INSTDIR\\uninstall.exe"' not in code              # a running file cannot be
    assert 'RMDir "$INSTDIR"' in code and "RMDir /r" not in code     # never the person's files


def test_the_start_menu_shortcut_stays_out_of_the_folder_wslg_manages() -> None:
    """Measured on the development PC (2026-11-24): WSLg keeps the shortcuts of the Linux apps of
    the managed distribution in Start Menu\\Programs\\<distribution name>, which is NanoMuck,
    and removes any other shortcut from that folder when the distribution starts: a test
    NanoMuck.lnk was gone seconds after `wsl -d NanoMuck`, while one in Programs\\ itself
    and one in Programs\\NanoMuck IDE\\ stayed. With startMenuFolder "NanoMuck" the
    installer's shortcut was never there once the runtime had started (neither with alpha.5 nor
    after the owner's install of the beta)."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    nsis = config["bundle"]["windows"]["nsis"]
    distribution = "NanoMuck"        # NANOMUCK_WSL_DISTRO's default (runtime/wsl.py)
    assert str(nsis.get("startMenuFolder", "")).strip().lower() != distribution.lower()


def test_the_installed_smoke_calls_no_script_a_legal_text() -> None:
    """It compares every resource of the installer, and not all of them are legal texts."""
    resources = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text("utf-8"))["bundle"][
        "resources"]
    assert "runtime/linux/install-pdk-nodes.sh" in resources.values()
    said = [line for line in (ROOT / "scripts/smoke-installed.ps1").read_text("utf-8").splitlines()
            if re.search(r"\blegal\b", line) and "legal texts and scripts" not in line]
    assert said == []


def test_every_version_identity_matches() -> None:
    """The release identity lives in eight places; the installer name, the daemon's health
    response and the title bar must all show the same version."""
    def read_json(path: str) -> dict:
        return json.loads((ROOT / path).read_text(encoding="utf-8"))

    lock = read_json("package-lock.json")
    cargo_lock = (ROOT / "src-tauri" / "Cargo.lock").read_text(encoding="utf-8")
    init = (ROOT / "daemon" / "nanomuckd" / "__init__.py").read_text(encoding="utf-8")
    versions = {
        "package.json": read_json("package.json")["version"],
        "app/package.json": read_json("app/package.json")["version"],
        "package-lock.json": lock["version"],
        "package-lock.json root": lock["packages"][""]["version"],
        "package-lock.json app": lock["packages"]["app"]["version"],
        "tauri.conf.json": read_json("src-tauri/tauri.conf.json")["version"],
        "Cargo.toml": tomllib.loads((ROOT / "src-tauri" / "Cargo.toml").read_text(
            encoding="utf-8"))["package"]["version"],
        "Cargo.lock": re.search(r'name = "nanomuck"\nversion = "([^"]+)"', cargo_lock)[1],
        "nanomuckd.__version__": re.search(r'__version__ = "([^"]+)"', init)[1],
    }
    assert len(set(versions.values())) == 1, versions
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    # pyproject holds the PEP 440 spelling of the same version (0.4.0-alpha.1 -> 0.4.0a1).
    pep440 = re.sub(r"-(alpha|beta|rc)\.?", lambda m: {"alpha": "a", "beta": "b", "rc": "rc"}[m[1]],
                    versions["package.json"])
    assert pyproject["project"]["version"] == pep440


def test_desktop_frames_only_local_tools_and_the_official_course_ide() -> None:
    """The learning workbench may embed the official Nand2Tetris Web IDE on request; the desktop
    security policy must allow exactly that origin besides the local tool sessions."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    policy = config["app"]["security"]["csp"]
    frames = next(part for part in policy.split(";") if part.strip().startswith("frame-src"))
    assert frames.split()[1:] == ["http://127.0.0.1:*", "https://nand2tetris.github.io"]
    assert "unsafe-eval'" not in policy.replace("wasm-unsafe-eval'", "")


def test_the_desktop_policy_lets_the_window_call_its_own_shell() -> None:
    """The window calls the shell's commands at ipc://localhost, on Windows at
    http://ipc.localhost. A policy without them (0.5.0-beta.1) refuses each first call, which Tauri
    then repeats over its fallback: every launch logged a refused update_support call. Nothing
    else the window may connect to changes: its own origin and the service."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    policy = config["app"]["security"]["csp"]
    [connect] = [part.split() for part in policy.split(";")
                 if part.strip().startswith("connect-src")]
    assert connect == ["connect-src", "'self'", "ipc:", "http://ipc.localhost",
                       "http://127.0.0.1:8765", "ws://127.0.0.1:8765"]


def test_the_desktop_window_loads_pictures_from_the_service() -> None:
    """Run images and project images are <img> requests to the service. A policy without its
    origin (0.5.0-beta.3) blocks each one, and the window shows a broken picture."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    policy = config["app"]["security"]["csp"]
    [images] = [part.split() for part in policy.split(";") if part.strip().startswith("img-src")]
    assert images == ["img-src", "'self'", "asset:", "data:", "blob:", "http://127.0.0.1:8765"]


def test_the_desktop_window_leaves_drag_and_drop_to_the_page() -> None:
    """The shell's own file drop handler, on by default, takes over the drop targets on Windows:
    dragging a panel tab or a waveform signal then cannot drop. The app listens for no shell
    drop event; the page itself keeps a dropped file from replacing it (app/src/ide/fileDrop.ts)."""
    config = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    assert [window.get("dragDropEnabled") for window in config["app"]["windows"]] == [False]


def test_component_stylesheets_use_only_theme_tokens() -> None:
    """Component stylesheets (outside the generated theme block) must not hard-code colours and
    may only use theme tokens every theme defines, or light/high-contrast break silently."""
    styles = (ROOT / "app" / "src" / "styles.css").read_text(encoding="utf-8")
    generated = styles[:styles.index("/* THEME:END */")]
    themes = {}
    for selector in (':root {', ':root[data-theme="light"] {', ':root[data-theme="contrast"] {'):
        block = generated[generated.index(selector):].split("}", 1)[0]
        themes[selector] = set(re.findall(r"--c-([0-9a-f]{8}):", block))
    for sheet in sorted((ROOT / "app" / "src" / "components").glob("*.css")):
        text = re.sub(r"/\*.*?\*/", "", sheet.read_text(encoding="utf-8"), flags=re.S)
        raw = re.findall(r"#[0-9a-fA-F]{3,8}\b|\brgba?\(", text)
        assert raw == [], f"raw colour in {sheet.name}"
        used = set(re.findall(r"var\(--c-([0-9a-f]{8})\)", text))
        for selector, defined in themes.items():
            assert used <= defined, f"{sheet.name}: {selector} lacks {sorted(used - defined)[:5]}"


def test_every_schema_the_daemon_loads_is_packaged() -> None:
    """The daemon reads each schemas/*.json from the repository in a checkout and from
    nanomuckd/resources in a wheel or the PyInstaller bundle. A schema missing from either
    packaging list works on every developer machine and in the test suite, and fails with a bare
    500 in the installed app (found by review: the inference lab was dead after install)."""
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    force = pyproject["tool"]["hatch"]["build"]["targets"]["wheel"]["force-include"]
    script = (ROOT / "scripts/build-windows.ps1").read_text(encoding="utf-8")
    missing = []
    for schema in sorted((ROOT / "schemas").glob("*.json")):
        name = schema.name
        if force.get(f"schemas/{name}") != f"nanomuckd/resources/{name}":
            missing.append(f"pyproject.toml force-include: {name}")
        backslash = chr(92)  # the PowerShell script spells Windows paths with backslashes
        if f"schemas{backslash}{name}');nanomuckd/resources" not in script:
            missing.append(f"scripts/build-windows.ps1 --add-data: {name}")
    # The toolchain bundle manifests the daemon resolves pins against: an installed daemon reads
    # only its packaged copy (nanomuckd/toolchains/manifest.py), never the repository's.
    if force.get("runtime/toolchains") != "nanomuckd/resources/toolchains":
        missing.append("pyproject.toml force-include: runtime/toolchains")
    if f"runtime{chr(92)}toolchains');nanomuckd/resources/toolchains" not in script:
        missing.append("scripts/build-windows.ps1 --add-data: runtime/toolchains")
    assert missing == [], missing
