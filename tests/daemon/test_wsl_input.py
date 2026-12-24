"""Every program that the service starts on Windows gets its input on purpose.

wsl.exe can wait for a key press or read what was meant for somebody else. So a call gives it an
empty input, unless it sends input (a terminal). No program is started here.
"""

from __future__ import annotations

import ast
import asyncio
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import nanomuckd
import pytest
from nanomuckd.models import RuntimeStatus
from nanomuckd.readiness import SystemHost
from nanomuckd.repair import SubprocessWslControl
from nanomuckd.runtime import WslSetupManager, wsl
from nanomuckd.runtime.wsl import DistributionList, WslRuntime

PACKAGE = Path(nanomuckd.__file__).resolve().parent
STARTS = {"run", "Popen", "call", "check_call", "check_output", "create_subprocess_exec",
          "create_subprocess_shell", "subprocess_exec", "subprocess_shell"}
# These have no place for an input at all, so nothing here may use them.
NEVER = {"system", "popen", "startfile", "getoutput", "getstatusoutput"}
# The calls that do not say which input they give. None of them can start wsl.exe.
NOT_WSL = {
    ("build_info.py", "revision"): "git, in a source checkout",
    ("readiness.py", "virtualization"): "PowerShell with a fixed question about the processor",
    ("repair.py", "find"): "PowerShell with a fixed question about running programs",
    ("runtime/linux.py", "tool_version"): "a tool of a Linux PC, where there is no wsl.exe",
    ("runtime/linux.py", "run"): "a tool of a Linux PC, where there is no wsl.exe",
}
# The calls that send input on purpose.
SEND_INPUT = {("runtime/base.py", "spawn"), ("runtime/wsl.py", "spawn"),
              ("runtime/awake.py", "hold_linux")}  # it stays while its input is open


def starts(source: str) -> list[tuple[str, int, str | None]]:
    """(function, line, input) of every call that starts a program. input: DEVNULL, PIPE, another
    expression, or None when the call does not name one."""
    found: list[tuple[str, int, str | None]] = []

    def owner_of(node: ast.expr) -> str:
        return ast.unparse(node).split(".")[0]

    # "from subprocess import run" and "import subprocess as sp" are found as well.
    tree = ast.parse(source)
    modules, names = {"subprocess", "asyncio", "os"}, set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules |= {item.asname for item in node.names if item.asname
                        and item.name.split(".")[0] in {"subprocess", "asyncio", "os"}}
        elif isinstance(node, ast.ImportFrom) and node.module in {"subprocess", "asyncio", "os"}:
            names |= {item.asname or item.name for item in node.names
                      if item.name in STARTS | NEVER
                      and (item.name != "run" or node.module == "subprocess")}

    def visit(node: ast.AST, function: str) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            function = node.name
        if isinstance(node, ast.Call):
            called = node.func
            if isinstance(called, ast.Attribute):
                name = called.attr
                is_start = (name in STARTS | NEVER and owner_of(called.value) in modules
                            and not (name == "run" and owner_of(called.value) == "asyncio"))
            else:
                name = called.id if isinstance(called, ast.Name) else ""
                is_start = name in names
            if is_start:
                given = [ast.unparse(word.value).rsplit(".", 1)[-1] for word in node.keywords
                         if word.arg == "stdin"]
                found.append((function, node.lineno, given[0] if given else None))
        for child in ast.iter_child_nodes(node):
            visit(child, function)

    visit(tree, "")
    return found


def test_the_search_sees_a_call_that_forgets_the_input() -> None:
    """Otherwise the next test could pass because it finds nothing."""
    assert starts("""
import subprocess as sp
from subprocess import run as go
from asyncio import create_subprocess_exec
def ask():
    command = ["wsl.exe", "--list"]
    sp.run(command, timeout=5, **background_process_kwargs())
    go(command)
    os.system("wsl.exe --shutdown")
async def tool():
    def inner(words):
        return subprocess.Popen(["wsl.exe", *words], stdin=subprocess.DEVNULL)
    await create_subprocess_exec("wsl.exe", stdin=asyncio.subprocess.PIPE)
    await runtime.run(command)
    asyncio.run(tool())
""") == [("ask", 7, None), ("ask", 8, None), ("ask", 9, None), ("inner", 12, "DEVNULL"),
         ("tool", 13, "PIPE")]


def test_every_program_the_service_starts_has_an_input_on_purpose() -> None:
    silent, sending, empty = set(), set(), set()
    for path in sorted(PACKAGE.rglob("*.py")):
        name = path.relative_to(PACKAGE).as_posix()
        for function, line, given in starts(path.read_text(encoding="utf-8")):
            place = (name, function)
            if given is None:
                assert place in NOT_WSL, (
                    f"{name}:{line} starts a program and does not say what its input is. Give it "
                    "stdin=subprocess.DEVNULL, or PIPE if it sends input on purpose.")
                silent.add(place)
            elif given == "PIPE":
                assert place in SEND_INPUT, f"{name}:{line} opens an input: does it send any?"
                sending.add(place)
            else:
                assert given == "DEVNULL", f"{name}:{line}: stdin={given}"
                empty.add(place)
    # The lists above name what is there, and the calls that start wsl.exe were really seen.
    assert silent == set(NOT_WSL) and sending == SEND_INPUT
    assert empty >= {("runtime/wsl.py", "_ask"), ("runtime/wsl.py", "_question"),
                     ("runtime/wsl.py", "run"), ("runtime/setup.py", "_wsl_installed"),
                     ("runtime/setup.py", "_run_setup"), ("readiness.py", "run"),
                     ("repair.py", "terminate")}


@pytest.mark.parametrize("ask", [
    lambda: DistributionList(patience=10).names(),
    lambda: SystemHost().wsl(),
    lambda: SubprocessWslControl().terminate("NanoMuck"),
    WslSetupManager._wsl_installed], ids=["list", "version", "terminate", "status"])
def test_a_short_question_to_wsl_has_an_empty_input(monkeypatch: pytest.MonkeyPatch, ask) -> None:  # noqa: ANN001
    inputs: list[object] = []

    def run(command: list[str], **options: Any) -> subprocess.CompletedProcess[bytes]:
        assert command[0] == "wsl.exe"
        inputs.append(options.get("stdin"))
        return subprocess.CompletedProcess(command, 1, stdout=b"", stderr=b"")

    monkeypatch.setattr(subprocess, "run", run)
    ask()
    assert inputs and set(inputs) == {subprocess.DEVNULL}


async def test_a_tool_has_an_empty_input_and_a_terminal_has_one(
        monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    inputs: list[object] = []

    async def start(*command: str, **options: Any) -> SimpleNamespace:
        assert command[0] == "wsl.exe"
        inputs.append(options.get("stdin"))

        async def communicate() -> tuple[bytes, None]:
            return b"/mnt/c/project", None

        async def wait() -> int:
            return 0

        async def read(_: int = 0) -> bytes:
            return b""

        return SimpleNamespace(pid=0, communicate=communicate, wait=wait, returncode=0,
                               stdout=SimpleNamespace(read=read))

    async def on_output(_: str) -> None:
        return None

    monkeypatch.setattr(wsl.asyncio, "create_subprocess_exec", start)
    runtime = WslRuntime("NanoMuck")
    monkeypatch.setattr(runtime, "status",
                        lambda: RuntimeStatus(type="wsl", status="available", detail=""))
    result = await runtime.run(["yosys"], tmp_path, on_output, asyncio.Event())
    assert result.returncode == 0 and inputs == [subprocess.DEVNULL] * 2      # the folder, the tool
    inputs.clear()
    await runtime.spawn(["bash"], tmp_path)
    assert inputs == [subprocess.DEVNULL, subprocess.PIPE]
