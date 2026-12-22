"""A stand-in for wsl.exe: it changes a scenario.json and prints bytes the way wsl.exe does
(its own messages in UTF-16, the output of Linux programs in UTF-8). It never runs anything.

The answers are written from memory of WSL and from its documentation, not captured on a PC
without WSL or with virtualization off: see docs/user-guide/RUNTIME_SETUP.md.
"""

import json
import sys
from pathlib import Path, PureWindowsPath

case, arguments = Path(sys.argv[1]), sys.argv[2:]
scenario_file = case / "scenario.json"
scenario = json.loads(scenario_file.read_text(encoding="utf-8-sig"))
with (case / "calls.txt").open("a", encoding="utf-8") as calls:
    calls.write("wsl " + " ".join(arguments) + "\n")
words = " ".join(arguments)


def say(text: str, encoding: str = "utf-16-le") -> None:
    sys.stdout.buffer.write((text + "\r\n").encode(encoding))


def linux(text: str) -> None:
    sys.stdout.buffer.write((text + "\n").encode("utf-8"))
    sys.stdout.buffer.flush()


def finish(code: int, **changes: object) -> None:
    scenario.update(changes)
    scenario_file.write_text(json.dumps(scenario), encoding="utf-8")
    sys.exit(code)


def from_linux_path(path: str) -> Path:
    """/mnt/c/x -> C:/x: what a program inside Linux would open."""
    return Path(f"{path[5]}:/{path[7:]}") if path.startswith("/mnt/") else Path(path)


if words == "--status":
    if scenario["available"]:
        say(scenario.get("normalText", "Default Version: 2"))
        finish(0)
    say(scenario.get("statusText", "The Windows Subsystem for Linux is not installed."))
    finish(scenario.get("statusExit", 1))

if words == "--list --quiet":
    for name in scenario["distributions"]:
        say(name)
    finish(0)

if words == "--help":
    say("Usage: wsl.exe [Argument] [Options...] [CommandLine]")
    if scenario.get("knowsLocation", True):
        say("    --install [Distro] [Options...]\r\n        --location <Location>\r\n"
            "        --name <Name>")
    finish(0)

if words.startswith("--install --no-distribution"):
    outcome = scenario.get("wslInstall", "works")
    say("Downloading: Windows Subsystem for Linux")
    if outcome == "fails":
        say("The server name or address could not be resolved")
        finish(1)
    if outcome == "works" and "vmPlatform" in scenario:
        scenario["vmPlatform"] = True
    finish(0, available=outcome == "works",
           servicingPending=outcome == "restart" or scenario.get("servicingPending", False))

if words.startswith("--set-default-version"):
    finish(0)

if words.startswith("--update"):
    say("Checking for updates.")
    finish(scenario.get("updateExit", 0))

if arguments[:1] == ["--install"]:
    name = arguments[arguments.index("--name") + 1]
    location = Path(arguments[arguments.index("--location") + 1])
    (location / "ext4.vhdx").write_bytes(b"disk")
    if scenario.get("distributionInstall") == "stopped":
        say("Catastrophic failure")
        finish(1)
    finish(0, distributions=[*scenario["distributions"], name])

if arguments[:1] == ["--terminate"]:
    finish(0)

if "--exec" in arguments:
    command = arguments[arguments.index("--exec") + 1:]
    if command[0] == "wslpath":
        path = PureWindowsPath(command[-1])
        linux("/mnt/" + path.drive[0].lower() + "/" + "/".join(path.parts[1:]))
        finish(0)
    if command[0] == "bash":
        if not from_linux_path(command[1]).is_file():
            linux(f"bash: {command[1]}: No such file or directory")
            finish(127)
        for line in scenario.get("provision", ["[nanomuck] Installing base packages"]):
            linux(line)
        finish(scenario.get("provisionExit", 0))
    if command[0] == "siliconbench-toolchain-doctor":
        for line in scenario.get("doctor", ["verilator    Verilator 5.020",
                                            "[nanomuck] All tools answered"]):
            linux(line)
        finish(scenario.get("doctorExit", 0))
    if command[0] == "id":
        linux("uid=1000(nanomuck)")
        finish(0)

say(f"The stand-in does not know: {words}")
finish(98)
