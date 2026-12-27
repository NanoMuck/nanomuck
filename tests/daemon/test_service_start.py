"""The background service starts, and leaves a log that says what happened: the log file of the
service the desktop app starts (nanomuckd/__main__.py), and the installer's question "is it
still running" (src-tauri/windows/hooks.nsh). What the window and the shell say about a failed start
is tested where it is written: app/src/runtime/useDaemon.test.ts, src-tauri/src/launch_trust.rs."""

from __future__ import annotations

import asyncio
import contextlib
import io
import json
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import uuid
from asyncio import proactor_events
from itertools import count
from pathlib import Path
from types import SimpleNamespace

import httpx
import nanomuckd.__main__ as entry
import pytest
from nanomuckd import __version__
from nanomuckd.diagnostics import DiagnosticsService, PreviewRequest

REPO = Path(__file__).resolve().parents[2]
SECRET = "terminal-secret-0123456789"
PROJECT = "C:/Users/ada/projects/secret-chip"


@contextlib.contextmanager
def streams(monkeypatch, tmp_path):
    """Streams of the test's own in place of pytest's, and a private log folder."""
    out, err = io.StringIO(), io.StringIO()
    with monkeypatch.context() as patch:
        patch.setenv("LOCALAPPDATA", str(tmp_path))
        patch.setattr(sys, "stdout", out)
        patch.setattr(sys, "stderr", err)
        try:
            yield SimpleNamespace(patch=patch, out=out, err=err,
                                  log=tmp_path / "NanoMuck/logs/nanomuckd.log")
        finally:
            sys.stdout.close()
            sys.stderr.close()


# ------------------------------------------------------------------------------ where it writes


def test_the_service_the_app_starts_writes_its_log_although_it_has_streams(monkeypatch, tmp_path):
    with streams(monkeypatch, tmp_path) as given:
        given.patch.setenv(entry.SERVICE_LOG, "1")
        assert entry.configure_windowless_stdio() is True
        assert sys.stdout is sys.stderr and sys.stdout not in (given.out, given.err)
        print("the first line of the service")
        # A terminal opened in the app must not hand the setting on to a service started by hand.
        assert entry.SERVICE_LOG not in os.environ
    first, second = given.log.read_text(encoding="utf-8").splitlines()
    assert re.fullmatch(
        rf"\d{{4}}-\d\d-\d\dT\d\d:\d\d:\d\dZ NanoMuck service {re.escape(__version__)}, "
        rf"build \S+, process {os.getpid()}", first), first
    assert second == "the first line of the service"


@pytest.mark.parametrize("value", [None, "", "0", "true"])
def test_without_the_setting_the_streams_stay_and_no_file_appears(monkeypatch, tmp_path, value):
    with streams(monkeypatch, tmp_path) as given:
        given.patch.delenv(entry.SERVICE_LOG, raising=False)
        if value is not None:
            given.patch.setenv(entry.SERVICE_LOG, value)
        assert entry.configure_windowless_stdio() is False
        assert (sys.stdout, sys.stderr) == (given.out, given.err)
        assert not given.log.parent.exists()


def test_a_folder_that_cannot_be_written_does_not_stop_the_start(monkeypatch, tmp_path):
    (tmp_path / "NanoMuck").write_text("a file where the folder should be", encoding="utf-8")
    with streams(monkeypatch, tmp_path) as given:
        given.patch.setenv(entry.SERVICE_LOG, "1")
        assert entry.configure_windowless_stdio() is False
        assert (sys.stdout, sys.stderr) == (given.out, given.err)
        # Without any stream the service still gets one that accepts everything.
        given.patch.setattr(sys, "stdout", None)
        given.patch.setattr(sys, "stderr", None)
        assert entry.configure_windowless_stdio() is False
        print("nobody reads this")
        print("nor this", file=sys.stderr)


# ------------------------------------------------------------------------------------ its size


def test_a_full_log_is_kept_once_and_a_new_one_starts(monkeypatch, tmp_path):
    with streams(monkeypatch, tmp_path) as given:
        given.log.parent.mkdir(parents=True)
        old = given.log.with_name("nanomuckd.log.1")
        old.write_text("the one before", encoding="utf-8")
        given.log.write_bytes(b"x" * (entry.LOG_LIMIT + 1))
        given.patch.setenv(entry.SERVICE_LOG, "1")
        entry.configure_windowless_stdio()
        assert old.stat().st_size == entry.LOG_LIMIT + 1
        assert len(given.log.read_text(encoding="utf-8").splitlines()) == 1


def pair_size(log: Path) -> int:
    return sum(path.stat().st_size for path in log.parent.iterdir())


def test_a_service_that_runs_for_weeks_never_fills_the_disk(tmp_path):
    log = entry.ServiceLog(tmp_path / "nanomuckd.log")
    line, largest = "warning " * 8000 + "\n", 0
    for _ in range(400):                                          # about 25 MB
        log.write(line)
        largest = max(largest, pair_size(tmp_path / "nanomuckd.log"))
    log.write("the last line\n")
    log.close()
    assert entry.LOG_LIMIT < largest <= 2 * entry.LOG_LIMIT
    assert sorted(path.name for path in tmp_path.iterdir()) == ["nanomuckd.log",
                                                                "nanomuckd.log.1"]
    assert (tmp_path / "nanomuckd.log").read_text(encoding="utf-8").endswith("the last line\n")


def test_two_services_at_once_cannot_make_it_grow_either(tmp_path, monkeypatch):
    """Two quick starts of the app: the second service has the file open too, and Windows does not
    rename a file that another process holds."""
    monkeypatch.setattr(entry, "LOG_LIMIT", 10_000)
    path = tmp_path / "nanomuckd.log"
    first, second = entry.ServiceLog(path), entry.ServiceLog(path)
    for index in range(500):
        first.write(f"first {index} {'x' * 90}\n")
        second.write(f"second {index}\n")
        assert pair_size(path) <= 20_000
    first.close()
    second.close()
    assert "second 499\n" in path.read_text(encoding="utf-8")


def test_a_disk_that_refuses_costs_lines_not_the_service(tmp_path):
    log = entry.ServiceLog(tmp_path / "nanomuckd.log")
    log._file.close()                                             # every write fails from here on
    assert log.write("lost\n") == 5


# ------------------------------------------------------------------------------ what it contains


@pytest.mark.parametrize("to_file", [True, False])
def test_the_lines_of_single_requests_stay_out_of_the_file_only(monkeypatch, to_file):
    from nanomuckd import service_life, trust

    served, blanked = [], []
    monkeypatch.setattr(entry, "configure_windowless_stdio", lambda: to_file)
    monkeypatch.setattr(trust, "install_log_redaction", lambda: blanked.append(True))
    monkeypatch.setattr(service_life, "serve", lambda server: served.append(server.config))
    monkeypatch.setattr(sys, "argv", ["nanomuckd", "--port", "9999"])
    event_loop = logging.getLogger("asyncio")
    monkeypatch.setattr(event_loop, "filters", [])                # entry.main() adds one
    entry.main()
    [config] = served
    assert (config.host, config.port, config.should_reload) == ("127.0.0.1", 9999, False)
    assert config.access_log is not to_file
    assert config.timeout_graceful_shutdown == 5       # closing never waits for a stuck answer
    assert bool(blanked) is to_file
    assert [type(item) for item in event_loop.filters] == [entry.DroppedConnections] * to_file


def test_a_dropped_connection_is_not_logged_as_a_crash_and_every_other_trace_stays(
        monkeypatch, caplog):
    def reset(number: int = 10054) -> ConnectionResetError:
        error = ConnectionResetError(number, "An existing connection was forcibly closed")
        error.winerror = number
        return error

    def closing(of_the_socket: Exception | None, of_the_service: Exception | None = None) -> str:
        """What the event loop logs when it closes a connection of Windows and this comes up."""
        caplog.clear()
        loop = asyncio.new_event_loop()
        # Like the socket's own functions this one is C: the trace holds no line of Python for it.
        answer = loop.create_future()
        if of_the_socket is None:
            answer.set_result(-1)
        else:
            answer.set_exception(of_the_socket)

        def connection_lost(_error: Exception | None) -> None:
            if of_the_service is not None:
                raise of_the_service

        transport = object.__new__(proactor_events._ProactorBasePipeTransport)
        transport._called_connection_lost, transport._server = False, None
        transport._protocol = SimpleNamespace(connection_lost=connection_lost)
        transport._sock = SimpleNamespace(shutdown=None, fileno=answer.result, close=lambda: None)
        loop.call_soon(transport._call_connection_lost, None)
        loop.call_soon(loop.stop)
        loop.run_forever()
        loop.close()
        transport._sock = None
        return caplog.text

    event_loop = logging.getLogger("asyncio")
    monkeypatch.setattr(event_loop, "filters", [])
    unfiltered = closing(reset())
    assert "Exception in callback _ProactorBasePipeTransport._call_connection_lost(" in unfiltered
    assert unfiltered.count('  File "') == 2 and "ConnectionResetError" in unfiltered

    event_loop.addFilter(entry.DroppedConnections())
    assert closing(reset()) == ""
    assert "10053" in closing(reset(10053))                       # another error at the same place
    assert "RuntimeError: x" in closing(RuntimeError("x"))
    assert "in connection_lost" in closing(None, reset())         # the same error from our own code
    assert "ValueError: ours" in closing(reset(), ValueError("ours"))    # and one hidden behind it
    caplog.clear()
    try:
        raise reset()
    except ConnectionResetError:
        event_loop.exception("from somewhere else")
    event_loop.error("no trace at all")
    assert "from somewhere else" in caplog.text and "no trace at all" in caplog.text


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def stop_tree(process: subprocess.Popen) -> None:
    """The venv's python.exe is a launcher that runs the real interpreter as a child: stop both."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True,
                       check=False)
    else:
        process.terminate()
    process.wait(timeout=30)


def start_service(profile: Path, port: int) -> subprocess.Popen:
    """The service as the shell starts it: no console, its output discarded, the setting on."""
    environment = {
        **os.environ,
        # What is in front of the path stays there (a guard that keeps tests away from WSL).
        "PYTHONPATH": os.pathsep.join(filter(None, [os.environ.get("PYTHONPATH"),
                                                    str(REPO / "daemon")])),
        "LOCALAPPDATA": str(profile), "NANOMUCK_SETTINGS_DIR": str(profile / "settings"),
        entry.SERVICE_LOG: "1",
    }
    environment.pop("NANOMUCK_ALLOWED_HOSTS", None)
    environment.pop("NANOMUCK_TOKEN", None)
    return subprocess.Popen(
        [sys.executable, "-m", "nanomuckd", "--port", str(port)], cwd=REPO, env=environment,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)


def test_a_real_service_logs_its_start_but_no_secret_and_no_project_path(tmp_path):
    from websockets.exceptions import InvalidStatus
    from websockets.sync.client import connect

    port = free_port()
    log = tmp_path / "NanoMuck/logs/nanomuckd.log"
    process = start_service(tmp_path, port)
    try:
        deadline = time.monotonic() + 120
        while True:
            assert process.poll() is None, log.read_text(encoding="utf-8")
            try:
                answer = httpx.get(f"http://127.0.0.1:{port}/api/v1/health", timeout=5,
                                   params={"descriptorPath": PROJECT})
                break
            except httpx.HTTPError:
                assert time.monotonic() < deadline, "the service did not answer within 120 s"
                time.sleep(0.25)
        assert answer.status_code == 200
        # The secret of a terminal travels in its address; the token mode is off, as shipped.
        with pytest.raises(InvalidStatus):
            connect(f"ws://127.0.0.1:{port}/ws/v1/terminals/t1?token={SECRET}", open_timeout=15)
        time.sleep(0.5)

        # A second start while the first service holds the port says why it ended.
        second = start_service(tmp_path, port)
        try:
            assert second.wait(timeout=120) != 0
        finally:
            stop_tree(second)
    finally:
        stop_tree(process)

    text = log.read_text(encoding="utf-8")
    assert text.count(f"NanoMuck service {__version__}, build ") == 2
    assert "Uvicorn running on" in text
    assert re.search(r"ERROR:.*address", text), text                       # the port was taken
    assert "/ws/v1/terminals/t1?token=[redacted]" in text     # control: the line is there, blanked
    assert SECRET not in text
    assert "secret-chip" not in text and "/api/v1/health" not in text

    # And so the diagnostics bundle, which people send to others, has neither.
    service = DiagnosticsService(None, None, None, daemon_log=log, state_root=tmp_path / "state",
                                 forbidden=[])
    bundled = SimpleNamespace(text="", available=True, reason="")
    asyncio.run(service._collect_daemon_log(bundled, PreviewRequest()))
    assert "Uvicorn running on" in bundled.text
    assert SECRET not in bundled.text and "secret-chip" not in bundled.text


# --------------------------------------------------------------------------------- the installer

HOOKS = REPO / "src-tauri/windows/hooks.nsh"
SYSTEM = Path(os.environ.get("SystemRoot", "C:/Windows"))


def powershell_texts() -> list[str]:
    """The two PowerShell texts of hooks.nsh as NSIS hands them on: the question, and the stop."""
    texts = re.findall(r'-Command "(.*)"`$', HOOKS.read_text(encoding="utf-8"), re.MULTILINE)
    return [text.replace("$$", "$") for text in texts]


def test_the_stop_uses_the_filter_of_the_question() -> None:
    """Stopping is not run by any test (a mistake would stop a service somebody uses), so it has to
    select its processes with the very text that is run below."""
    question, stop = powershell_texts()
    head, rest = question.split("if (Get-CimInstance", 1)
    select = "Get-CimInstance" + rest.split(") { exit 10 }", 1)[0]
    assert stop.startswith(head)
    assert select.replace("${PROGRAM}", "nanomuckd.exe") + " | ForEach-Object" in stop
    assert max(len(question), len(stop)) < 1000               # an NSIS text holds 1024 characters


@pytest.mark.skipif(os.name != "nt", reason="the installer and its PowerShell are Windows only")
@pytest.mark.parametrize("bits", ["System32", "SysWOW64"])    # the installer itself is 32-bit
def test_the_installer_sees_only_a_program_that_runs_from_its_folder(tmp_path, bits) -> None:
    powershell = SYSTEM / bits / "WindowsPowerShell/v1.0/powershell.exe"
    if not powershell.is_file():
        pytest.skip(f"no Windows PowerShell in {bits}")
    folder = tmp_path / "O'Brien test"
    folder.mkdir()
    program = folder / "nanomuckd.exe"
    shutil.copy(SYSTEM / "System32/PING.EXE", program)
    question = powershell_texts()[0].replace("${PROGRAM}", program.name)

    def ask(where: str | None, text: str = question) -> int:
        environment = {key: value for key, value in os.environ.items()
                       if key != "NANOMUCK_INSTALL_DIR"}
        if where is not None:
            environment["NANOMUCK_INSTALL_DIR"] = where
        return subprocess.run([powershell, "-NoProfile", "-NonInteractive", "-Command", text],
                              env=environment, capture_output=True, timeout=120,
                              check=False).returncode

    process = subprocess.Popen([program, "-n", "300", "127.0.0.1"], stdout=subprocess.DEVNULL,
                               creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        assert ask(str(folder)) == 10
        assert ask(str(folder).upper() + "\\") == 10
        assert ask(str(folder)[:-1]) == 0                       # another folder, the same beginning
        assert ask(str(folder), question.replace("Win32_Process", "Win32_NoSuchThing")) == 2
        assert ask("") == 2 and ask(None) == 2                 # never "every service on this PC"
        assert process.poll() is None, "control: it ran all the time"
    finally:
        process.kill()
        process.wait(timeout=30)
    assert ask(str(folder)) == 0


def makensis() -> Path | None:
    """The NSIS that the Tauri tool keeps for building the installer, if this PC has built one."""
    home = os.environ.get("USERPROFILE")
    tool = Path(home) / "AppData/Local/tauri/NSIS/makensis.exe" if home else None
    return tool if tool and tool.is_file() else None


@pytest.mark.skipif(makensis() is None, reason="needs the NSIS of the Tauri tool")
def test_the_hooks_compile_without_a_warning(tmp_path) -> None:
    """In a small installer of the test's own, which is never run. The two variables are the ones
    of Tauri's template, which declares them after it includes the hooks, as here."""
    (tmp_path / "stub.nsi").write_text(rf"""Unicode true
Name "stub"
OutFile "stub.exe"
InstallDir "$TEMP\nanomuck-stub"
RequestExecutionLevel user
!include "{HOOKS}"
Var PassiveMode
Var UpdateMode
Page instfiles
UninstPage instfiles
Section Install
  StrCpy $PassiveMode 0
  StrCpy $UpdateMode 0
  !insertmacro NSIS_HOOK_PREINSTALL
  WriteUninstaller "$INSTDIR\uninstall.exe"
  !insertmacro NSIS_HOOK_POSTINSTALL
SectionEnd
Section Uninstall
  !insertmacro NSIS_HOOK_PREUNINSTALL
  !insertmacro NSIS_HOOK_POSTUNINSTALL
SectionEnd
""", encoding="utf-8-sig")
    built = subprocess.run([makensis(), "/WX", "/V3", "stub.nsi"], cwd=tmp_path, timeout=120,
                           capture_output=True, text=True, errors="replace", check=False)
    assert built.returncode == 0, built.stdout[-3000:] + built.stderr[-1000:]
    assert (tmp_path / "stub.exe").is_file()


def registry(key: str) -> dict:
    """Everything below a key of this person: names to texts, and names to further keys."""
    import winreg
    found: dict = {}
    with contextlib.suppress(FileNotFoundError), winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, key) as opened:
        keys, values, _ = winreg.QueryInfoKey(opened)
        found = {name: text for name, text, _ in (winreg.EnumValue(opened, number)
                                                  for number in range(values))}
        for name in [winreg.EnumKey(opened, number) for number in range(keys)]:
            found[name + "\\"] = registry(f"{key}\\{name}")
    return found


def write_registry(key: str, tree: dict) -> None:
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key) as opened:
        for name, value in tree.items():
            if name.endswith("\\"):
                write_registry(f"{key}\\{name[:-1]}", value)
            else:
                winreg.SetValueEx(opened, name, 0, winreg.REG_SZ, value)


@pytest.fixture
def classes():
    """A key of the test's own in the place of Software\\Classes: which program opens which file on
    this PC stays as it is."""
    import winreg
    key = f"Software\\NanoMuck-test-{uuid.uuid4().hex}"

    def remove(place: str) -> None:
        for name in registry(place):
            if name.endswith("\\"):
                remove(f"{place}\\{name[:-1]}")
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, place)

    write_registry(key, {})
    yield key
    remove(key)


@pytest.mark.skipif(makensis() is None, reason="needs the NSIS of the Tauri tool")
@pytest.mark.parametrize("before", [
    {},
    # MATLAB has .sbproj, and another program stands in both lists.
    {".sbproj\\": {"": "MATLAB.sbproj.24.2", "OpenWithProgids\\": {"Other.Program": ""}},
     ".nanomuck\\": {"OpenWithProgids\\": {"Other.Program": ""}}},
    {".sbproj\\": {"": "MATLAB.sbproj.24.2"}},
], ids=["nothing", "others in both lists", "only a default"])
def test_the_installer_brings_the_project_files_and_the_uninstaller_takes_only_ours_back(
        tmp_path, classes, before) -> None:
    """The two macros really run, each in a small program of the test's own."""
    home, turn = tmp_path / "O'Brien test ü", count(1)

    def run(macro: str, update: int = 0) -> dict:
        # A file of its own each time: Windows can hold a program for a moment after its end.
        stub = tmp_path / f"stub{next(turn)}.exe"
        (tmp_path / "stub.nsi").write_text(rf"""Unicode true
Name "stub"
OutFile "{stub.name}"
SilentInstall silent
RequestExecutionLevel user
!define NANOMUCK_CLASSES "{classes}"
!include "{HOOKS}"
Var PassiveMode
Var UpdateMode
Section
  StrCpy $INSTDIR "{home}"
  StrCpy $PassiveMode 0
  StrCpy $UpdateMode {update}
  !insertmacro {macro}
SectionEnd
""", encoding="utf-8-sig")
        subprocess.run([makensis(), "/V1", "stub.nsi"], cwd=tmp_path, timeout=120, check=True)
        subprocess.run([stub], timeout=60, check=True,
                       env={**os.environ, "TEMP": str(tmp_path), "TMP": str(tmp_path)})
        return registry(classes)

    write_registry(classes, before)
    installed = run("NSIS_HOOK_POSTINSTALL")
    program = f'"{home}\\nanomuck.exe"'
    assert installed["NanoMuck.Project\\"] == {
        "": "NanoMuck project", "AlwaysShowExt": "", "DefaultIcon\\": {"": f"{program},0"},
        "shell\\": {"open\\": {"command\\": {"": f'{program} "%1"'}}}}
    assert installed[".nanomuck\\"][""] == "NanoMuck.Project"
    for ending in (".nanomuck\\", ".sbproj\\"):
        lists = [tree.get(ending, {}).get("OpenWithProgids\\", {}) for tree in (before, installed)]
        assert lists[1] == {**lists[0], "NanoMuck.Project": ""}
    assert installed[".sbproj\\"].get("") == before.get(".sbproj\\", {}).get("")

    assert run("NSIS_HOOK_POSTINSTALL") == installed            # installed over itself
    assert run("NANOMUCK_FORGET_FILES", update=1) == installed  # the new version comes at once
    assert run("NANOMUCK_FORGET_FILES") == before
    write_registry(classes, {".nanomuck\\": {"": "Other.Program"}})  # taken over meanwhile
    assert run("NANOMUCK_FORGET_FILES")[".nanomuck\\"][""] == "Other.Program"


def test_only_an_installer_somebody_watches_asks_to_close_the_window_and_it_asks_first() -> None:
    script = HOOKS.read_text(encoding="utf-8")

    def macro(name: str) -> str:
        return script.split(f"!macro {name}\n", 1)[1].split("!macroend", 1)[0]

    before = macro("NSIS_HOOK_PREINSTALL")
    assert before.index("NANOMUCK_ASK_TO_CLOSE") < before.index("NANOMUCK_STOP_SERVICE")
    ask = macro("NANOMUCK_ASK_TO_CLOSE")
    assert ask.split("nanomuck_open:")[0].split() == [
        "${IfNot}", "${Silent}", "${AndIf}", "$PassiveMode", "<>", "1",
        "${AndIf}", "$UpdateMode", "<>", "1"]
    assert "Nothing has been changed yet." in ask
    assert ask.index("IDRETRY nanomuck_open") < ask.index("Abort")
    assert "RMDir /r" not in script


def test_the_installer_brings_webview2_and_the_script_the_guide_names() -> None:
    """docs/PDKS.md promised a script that was only inside the service's program. WebView2,
    which draws the window, is fetched when it is missing (Tauri's default, now written down)."""
    bundle = json.loads((REPO / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))["bundle"]
    assert bundle["windows"]["webviewInstallMode"] == {"type": "downloadBootstrapper",
                                                       "silent": True}
    source, target = "runtime/linux/install-pdk-nodes.sh", "runtime/linux/install-pdk-nodes.sh"
    assert bundle["resources"][f"../{source}"] == target
    guide = (REPO / "docs/PDKS.md").read_text(encoding="utf-8")
    # The guide goes to the folder of the installed program and starts the script there.
    folder, script = f"NanoMuck/{target}".rsplit("/", 1)
    assert f'cd "$env:LOCALAPPDATA\\{folder}"'.replace("/", "\\") in guide
    assert f"bash ./{script} " in guide
    assert "resources/runtime" not in guide
    # It runs inside Linux: the installer must not pack it with Windows line ends.
    assert b"\r" not in (REPO / source).read_bytes()
    attribute = subprocess.run(["git", "check-attr", "eol", "--", source], cwd=REPO,
                               capture_output=True, text=True, check=True).stdout
    assert attribute.strip().endswith("eol: lf")


def test_a_build_without_updates_does_not_call_itself_an_alpha() -> None:
    updates = (REPO / "src-tauri/src/updates.rs").read_text(encoding="utf-8")
    assert "Developer and alpha builds" not in updates
    assert updates.count("This build is updated by installing the newest build by hand.") == 2


# ------------------------------------------------------------------------------------- the shell


def test_the_shell_decides_as_before_and_only_reports() -> None:
    """No unit test can start a Tauri app, so the order is read from the source: something on the
    port is used and nothing is started; a failed start is reported and the window still opens."""
    lib = (REPO / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    start = lib[lib.index("fn start_daemon("):lib.index("fn stop_daemon(")]
    # The log is looked at before the service can write to it: the report names the file only when
    # this start changed it.
    assert start.index("if daemon_is_running()") < start.index("ServiceStart::PortInUse") \
        < start.index("log_stamp(") < start.index("start_without_token(") \
        < start.index("ServiceStart::Started(log_before)")
    setup = lib[lib.index(".setup("):lib.index(".build(context)")]
    reported = "launch_trust::report_start(app.handle(), start_daemon(app.handle()));"
    said = setup.split(reported, 1)[1]
    assert said.split()[:1] == ["Ok(())"]
    trust = (REPO / "src-tauri/src/launch_trust.rs").read_text(encoding="utf-8")
    report = trust[trust.index("pub fn report_start("):trust.index("#[cfg(test)]")]
    assert "std::thread::spawn" in report
    for word in ("exit(", "kill", "stop_daemon", "close("):
        assert word not in report, word


def test_both_ways_of_starting_make_the_window_in_one_place() -> None:
    """With the access token and without it: what one window can do, the other can too."""
    source = {path.name: path.read_text(encoding="utf-8")
              for path in (REPO / "src-tauri/src").glob("*.rs")}
    assert [name for name, text in source.items()
            if "WebviewWindowBuilder::from_config(" in text] == ["window.rs"]
    lib = source["lib.rs"]
    assert "if token_mode {" not in lib[:lib.index("launch_trust::hold_windows_back(")]
    setup = lib[lib.index(".setup("):lib.index(".build(context)")]
    # As before the window opens first, and whatever the service does after it.
    assert setup.index("return Ok(());") < setup.index("window::open_all(app.handle(), None)?;") \
        < setup.index("launch_trust::report_start(")
    trust = source["launch_trust.rs"]
    # The deadlock that its comment names: never on the main thread there.
    launch = trust[trust.index("fn launch("):trust.index("fn fail(")]
    assert "crate::window::open_all(handle, Some(&script))" in launch
    assert "std::thread::spawn" in trust[trust.index("pub fn start("):trust.index("fn launch(")]


def test_the_title_of_the_page_is_the_title_of_the_window() -> None:
    """The name of the project and the dot for unsaved text: the webview does not pass them on."""
    window = (REPO / "src-tauri/src/window.rs").read_text(encoding="utf-8")
    heard = window[window.index(".on_document_title_changed("):window.index("builder.build()?")]
    assert "window.set_title(&title)" in heard


def test_a_second_start_is_looked_for_before_anything_else() -> None:
    """Before the token is made, the port is asked or a window can flash."""
    lib = (REPO / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    run = lib[lib.index("pub fn run() {"):]
    assert run.split()[3:8] == ["{", "if", "!instance::start()", "{", "return;"]
    assert run.index("instance::ready(") < run.index("window::open_all(")
    instance = (REPO / "src-tauri/src/instance.rs").read_text(encoding="utf-8")
    code = instance[:instance.index("#[cfg(test)]")]
    # The program that is built for people is the one that has the lock: no test is compiled so.
    assert code.count("if !cfg!(debug_assertions) {") == 1 and "#[cfg(debug" not in code
    # The page listens to this name and takes the file with this command.
    assert 'OPEN_EVENT: &str = "nanomuck://open-project"' in code
    assert "instance::project_to_open" in lib


def test_the_window_hands_links_and_downloads_to_the_shell() -> None:
    """Without a handler the desktop window drops a link that wants a new window, without a word,
    and a download gets a box of the browser part."""
    window = (REPO / "src-tauri/src/window.rs").read_text(encoding="utf-8")
    made = window[window.index("WebviewWindowBuilder::from_config("):]
    assert ".on_new_window(|url, _| outside::new_window(&url))" in made
    assert ".on_download(outside::download)" in made
    lib = (REPO / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    for command in ("open_web", "page_tells_saved", "show_saved"):
        assert f"outside::{command}" in lib
    # The page gets these through the shell only: nothing here gives it a program to start.
    allowed = (REPO / "src-tauri/capabilities/default.json").read_text(encoding="utf-8")
    assert "shell:" not in allowed and "opener:" not in allowed
    outside = (REPO / "src-tauri/src/outside.rs").read_text(encoding="utf-8")
    code = outside[:outside.index("#[cfg(test)]")]
    assert code.count("Command::new(windows_program(") == code.count("Command::new(") == 2
    assert "cmd" not in code


def test_the_window_is_shown_wherever_it_goes_and_its_place_is_kept_at_every_end() -> None:
    window = (REPO / "src-tauri/src/window.rs").read_text(encoding="utf-8")
    made = window[window.index("fn open("):]
    built = made[made.index(".build()?"):]
    # Hidden only while it is moved: nothing after it was built can leave before it is shown.
    assert made.index(".visible(false)") < made.index(".build()?")
    assert built.index("window_place::restore(") < built.index("window.show()")
    assert "?" not in built[len(".build()?"):] and "return" not in built
    lib = (REPO / "src-tauri/src/lib.rs").read_text(encoding="utf-8")
    ends = lib[lib.index("app.run("):]
    # The end of the service can take a while; the window is gone by then.
    assert ends.index("window_place::save()") < ends.index("service::end()")
    updates = (REPO / "src-tauri/src/updates.rs").read_text(encoding="utf-8")
    hook = updates[updates.index(".on_before_exit("):]
    assert hook.index("window_place::save()") < hook.index("service::end_before_update()")


# ------------------------------------------------------------------------------------ the advice

ADVICE = ("Close and reopen NanoMuck. If this stays, restart the computer: the background "
          "service can keep running after the window closes. If it still stays, run the newest "
          "installer; your projects and recorded runs are kept.")


def test_the_advice_never_stops_at_close_and_reopen() -> None:
    """Closing the window leaves the service running, so reopening alone brings back the one that
    hangs. Every place that tells people to reopen goes on to the restart of the computer."""
    from nanomuckd.readiness import RESTART_ADVICE

    assert RESTART_ADVICE == ADVICE
    expected = {"app/src/ide/readiness.ts": 1, "app/src/App.tsx": 1,
                "docs/user-guide/FIRST_RUN.md": 3, "docs/user-guide/TROUBLESHOOTING_TOOLS.md": 1,
                "docs/user-guide/WORKSPACE.md": 1}
    for name, times in expected.items():
        text = " ".join((REPO / name).read_text(encoding="utf-8").split())
        assert text.count(ADVICE) == times, name
    sources = [path for folder, kinds in (("app/src", ("*.ts", "*.tsx")),
                                          ("daemon/nanomuckd", ("*.py",)))
               for kind in kinds for path in (REPO / folder).rglob(kind)]
    found = 0
    for path in sources:
        # Joins the pieces of a text that Python writes over several lines.
        text = re.sub(r'"\s+f?"', "", path.read_text(encoding="utf-8"))
        for match in re.finditer(r"(?i)close and reopen nanomuck", text):
            found += 1
            assert "restart the computer" in text[match.end():match.end() + 60], path.name
    assert found >= 5


def test_the_readiness_and_repair_texts_carry_the_advice() -> None:
    from nanomuckd import readiness

    daemon = readiness.DaemonInfo(version="0.5.0", revision="abc1234", api_version=1,
                                  uptime_seconds=1, python="3.13", system="Windows")
    for version, revision in (("0.4.0", "abc1234"), ("0.5.0", "def5678")):
        facts = SimpleNamespace(daemon=daemon, app_version=version, app_revision=revision)
        part = readiness.app_component(facts)
        assert part.state == "attention" and part.detail.endswith(ADVICE)
