"""Bridge a pseudo-terminal shell to plain stdin/stdout pipes for the NanoMuck IDE.

stdin carries frames: 1 byte type + 4 byte big-endian length + payload.
  b"d" data for the shell, b"r" resize with payload b"<cols> <rows>".
stdout carries raw terminal output. The shell exits when stdin closes.
Usage: python3 pty-bridge.py <working-directory> [initial command]
"""

from __future__ import annotations

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def resize(fd: int, payload: bytes) -> None:
    try:
        cols, rows = (max(2, min(int(value), 1000)) for value in payload.split()[:2])
    except ValueError:
        return
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def windows_path(path: str) -> str:
    """The same folder as Windows Explorer sees it (see sb-tools.py)."""
    if path.startswith("/mnt/") and len(path) >= 6 and path[5].isalpha() and path[6:7] in ("", "/"):
        return path[5].upper() + ":" + (path[6:] or "/").replace("/", "\\")
    distro = os.environ.get("WSL_DISTRO_NAME") or "NanoMuck"
    return "\\\\wsl.localhost\\" + distro + path.replace("/", "\\")


def shell_path(path: str, tools: str) -> str:
    """The shell's PATH with the project's helper folder last, so a program a project ships there
    never stands in for a system command (the shell's own start-up files run several)."""
    return os.pathsep.join(part for part in (path, os.path.abspath(tools)) if part)


def prompt_name(project: str) -> str:
    """The project's name as the prompt shows it: one short line without control signs."""
    return "".join(sign for sign in project if sign.isprintable()).strip()[:30] or "project"


def prompt_environment(name: str) -> dict[str, str]:
    """"Traffic Light/rtl $" in place of a login prompt that shows the account and this PC's name.

    It is set before each prompt, after the shell's own start-up files. A prompt without the PC's
    name in it (\\h) stays: somebody chose it. The name is only a value, so no part of it is run.
    """
    prompt = '${PWD/#"$NANOMUCK_PROJECT_DIR"/"$NANOMUCK_PROMPT"} \\$ '
    return {"NANOMUCK_PROMPT": name,
            "PROMPT_COMMAND": f"case \"$PS1\" in *\\\\[hH]*) PS1='{prompt}';; esac"}


def main() -> int:
    workdir = sys.argv[1] if len(sys.argv) > 1 else "."
    initial = sys.argv[2] if len(sys.argv) > 2 else ""
    shell = os.environ.get("SHELL") or "/bin/bash"
    tools = os.environ.get("NANOMUCK_TOOLS_BIN")
    if tools:
        os.environ["PATH"] = shell_path(os.environ.get("PATH", ""), tools)
        os.environ["NANOMUCK_TOOLS_BIN"] = os.path.abspath(tools)
    project = os.path.abspath(".")
    os.environ["NANOMUCK_PROJECT_DIR"] = project
    os.environ.update(prompt_environment(prompt_name(os.environ.get("NANOMUCK_PROJECT", ""))))
    pid, master = pty.fork()
    if pid == 0:
        try:
            os.chdir(workdir)
        except OSError as error:
            print(f"[nanomuck] cannot enter {workdir}: {error}", flush=True)
        os.environ["TERM"] = "xterm-256color"
        cyan, dim, reset = chr(27) + "[36m", chr(27) + "[90m", chr(27) + "[0m"
        print(cyan + "[NanoMuck]" + reset + " Linux shell (bash) in the NanoMuck runtime"
              " - not Windows PowerShell.", flush=True)
        print("  project  " + project + "  =  " + windows_path(project), flush=True)
        print("  PDK=" + os.environ.get("PDK", "(unset)") + "  PDK_ROOT="
              + os.environ.get("PDK_ROOT", "(unset)"), flush=True)
        print(dim + "  sb-help: where things are   sb-ps: what is running   "
              "sb-where PATH: Windows <-> Linux path" + reset, flush=True)
        os.environ.setdefault("COLORTERM", "truecolor")
        if initial:
            os.environ["NANOMUCK_INITIAL_COMMAND"] = initial
            # Run the requested command, then stay in an interactive shell.
            os.execvp(shell, [shell, "-l", "-c", f'{initial}; exec "{shell}" -il'])
        os.execvp(shell, [shell, "-il"])
    stdin = sys.stdin.buffer.fileno()
    stdout = sys.stdout.buffer.fileno()
    buffer = b""
    try:
        while True:
            readable, _, _ = select.select([master, stdin], [], [])
            if master in readable:
                try:
                    data = os.read(master, 65536)
                except OSError:
                    break
                if not data:
                    break
                os.write(stdout, data)
            if stdin in readable:
                chunk = os.read(stdin, 65536)
                if not chunk:
                    break
                buffer += chunk
                while len(buffer) >= 5:
                    kind = buffer[:1]
                    length = struct.unpack(">I", buffer[1:5])[0]
                    if len(buffer) < 5 + length:
                        break
                    payload, buffer = buffer[5:5 + length], buffer[5 + length:]
                    if kind == b"d":
                        os.write(master, payload)
                    elif kind == b"r":
                        resize(master, payload)
    finally:
        try:
            os.kill(pid, signal.SIGHUP)
        except ProcessLookupError:
            pass
        try:
            os.waitpid(pid, 0)
        except ChildProcessError:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
