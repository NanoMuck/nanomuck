"""NanoMuck terminal helpers: where things are and what is running.

  sb-help            where you are, how Windows and Linux paths map, what to run
  sb-ps [-a]         every process, grouped by the NanoMuck run it belongs to
  sb-where PATH      the same location as a Windows path or as a Linux path

Installed by the IDE into <project>/.wafersmith/tools; standard library only.
Usage: python3 sb-tools.py help|ps|where [arguments]
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

JOB = re.compile(r"nanomuck-flow-([a-z_]+-[0-9a-f]{6,})|--run-tag[ =]([a-z_]+-[0-9a-f]{6,})"
                 r"|\.wafersmith/runs/([a-z_]+-[0-9a-f]{6,})")
# What a process does, from its program name (first match wins).
ROLES = (
    (r"openroad", "OpenROAD: floorplan, placement, clock tree, routing or timing"),
    (r"yosys", "Yosys: synthesis (RTL to gates)"),
    (r"klayout", "KLayout: DRC, fill, density, XOR or GDS (or a layout window)"),
    (r"magic", "Magic: DRC, extraction or GDS"),
    (r"netgen", "Netgen: LVS (does the layout match the netlist)"),
    (r"verilator|iverilog|vvp|\bvtop\b|\bvchip", "Simulation: compiling or running a testbench"),
    (r"ngspice|xyce", "SPICE simulation"),
    (r"librelane|openlane", "LibreLane: runs the build steps one after another"),
    (r"pty-bridge", "Connects an IDE terminal tab to its shell"),
    (r"embedded-tool-session|xvfb|x11vnc|websockify|xpra",
     "Shows a native tool window inside the IDE"),
    (r"nix-daemon", "Nix: serves the pinned tool versions (idle unless a build starts)"),
    (r"\bnix\b", "Nix: preparing the pinned tool environment"),
    (r"sb-tools", "This sb-ps command"),
)
SHELLS = {"bash", "sh", "zsh", "dash", "-bash"}
INTERPRETERS = {"python", "python3", "bash", "sh", "env", "nix", "perl", "tclsh"}


def distro() -> str:
    return os.environ.get("WSL_DISTRO_NAME") or "NanoMuck"


def to_windows(path: str, name: str | None = None) -> str:
    """A Linux path as Windows sees it: /mnt/e/x -> E:\\x, anything else through the
    runtime's network share (\\\\wsl.localhost\\<distribution>\\...)."""
    match = re.match(r"^/mnt/([a-zA-Z])(/.*)?$", path)
    if match:
        return f"{match[1].upper()}:" + (match[2] or "/").replace("/", "\\")
    return f"\\\\wsl.localhost\\{name or distro()}" + path.replace("/", "\\")


def to_linux(path: str) -> str | None:
    """A Windows path as this shell sees it, or None if it already is a Linux path."""
    text = path.strip().strip('"')
    match = re.match(r"^([A-Za-z]):(?:[\\/](.*))?$", text)
    if match:
        rest = (match[2] or "").replace("\\", "/").rstrip("/")
        return f"/mnt/{match[1].lower()}" + (f"/{rest}" if rest else "")
    match = re.match(r"^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/][^\\/]+(.*)$", text, re.IGNORECASE)
    if match:
        return match[1].replace("\\", "/") or "/"
    return None


def role(comm: str, argv: list[str]) -> str:
    names = [comm] + [os.path.basename(part) for part in argv[:1]]
    if names[-1].lower().rstrip("0123456789.") in INTERPRETERS or comm in INTERPRETERS:
        names += [os.path.basename(part) for part in argv[1:4] if not part.startswith("-")]
        names += [part for part in argv[1:6] if part.startswith("-m") or "librelane" in part]
    text = " ".join(names).lower()
    return next((label for pattern, label in ROLES if re.search(pattern, text)), "")


def read_processes(proc: Path = Path("/proc")) -> list[dict]:
    processes = []
    for entry in proc.iterdir() if proc.is_dir() else []:
        if not entry.name.isdigit():
            continue
        try:
            stat = (entry / "stat").read_text(encoding="utf-8", errors="replace")
            argv = [part.decode(errors="replace") for part in
                    (entry / "cmdline").read_bytes().split(b"\0") if part]
            status = (entry / "status").read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue  # exited while listing, or not ours
        comm = stat[stat.index("(") + 1:stat.rindex(")")]
        fields = stat[stat.rindex(")") + 2:].split()
        rss = re.search(r"VmRSS:\s+(\d+)", status)
        try:
            cwd = os.readlink(entry / "cwd")
        except OSError:
            cwd = ""
        processes.append({
            "pid": int(entry.name), "ppid": int(fields[1]), "comm": comm, "argv": argv,
            "cpu": (int(fields[11]) + int(fields[12])), "start": int(fields[19]),
            "rss": int(rss[1]) * 1024 if rss else 0, "cwd": cwd,
        })
    by_pid = {item["pid"]: item for item in processes}
    for item in processes:
        found = JOB.search(" ".join(item["argv"]) + " " + item["cwd"])
        item["job"] = next((group for group in found.groups() if group), None) if found else None
        item["role"] = role(item["comm"], item["argv"])
    for item in processes:  # a tool belongs to the run of its parent process
        parent, seen = item, set()
        while not item["job"] and parent["ppid"] in by_pid and parent["pid"] not in seen:
            seen.add(parent["pid"])
            parent = by_pid[parent["ppid"]]
            item["job"] = parent["job"]
        parent, seen = item, set()
        item["terminal"] = False
        while parent["ppid"] in by_pid and parent["pid"] not in seen:
            seen.add(parent["pid"])
            parent = by_pid[parent["ppid"]]
            if "pty-bridge" in " ".join(parent["argv"]):
                item["terminal"] = True
                break
    return processes


def size(count: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if count < 1024 or unit == "GB":
            return f"{count:.0f} {unit}" if unit in ("B", "KB") else f"{count:.1f} {unit}"
        count /= 1024
    return ""


def duration(seconds: float) -> str:
    seconds = max(0, int(seconds))
    hours, rest = divmod(seconds, 3600)
    return f"{hours}h{rest // 60:02d}m" if hours else f"{rest // 60}m{rest % 60:02d}s"


def describe(item: dict) -> str:
    if item["role"]:
        return item["role"]
    if item["terminal"] and item["comm"] in SHELLS:
        return "Shell of an IDE terminal tab"
    if item["job"]:
        return "Part of this run (wrapper or helper)"
    return ""


def ps(argv: list[str], proc: Path = Path("/proc"), out=sys.stdout) -> int:
    show_all = "-a" in argv or "--all" in argv
    processes = [item for item in read_processes(proc) if item["pid"] != os.getpid()]
    tick = os.sysconf("SC_CLK_TCK") if hasattr(os, "sysconf") else 100
    try:
        uptime = float((proc / "uptime").read_text().split()[0])
    except (OSError, ValueError, IndexError):
        uptime = 0.0

    def row(item: dict) -> str:
        age = duration(uptime - item["start"] / tick) if uptime else "?"
        return (f"  {item['pid']:>7}  {size(item['rss']):>8}  {age:>7}  "
                f"{describe(item) or item['comm']}  [{item['comm']}]")

    header = f"  {'PID':>7}  {'MEMORY':>8}  {'RUNNING':>7}  WHAT"
    jobs: dict[str, list[dict]] = {}
    for item in processes:
        if item["job"]:
            jobs.setdefault(item["job"], []).append(item)
    print("NanoMuck runs", file=out)
    if not jobs:
        print("  (none: no build or simulation is running in this runtime)", file=out)
    for job, items in sorted(jobs.items()):
        scratch = f"/tmp/nanomuck-flow-{job}"
        where = f"build folder {scratch} = {to_windows(scratch)}" if Path(scratch).is_dir() else ""
        print(f"\n  {job}  {size(sum(i['rss'] for i in items))} in use  {where}", file=out)
        print(header, file=out)
        for item in sorted(items, key=lambda i: -i["rss"]):
            print(row(item), file=out)
    ide = [item for item in processes if not item["job"] and (item["terminal"] or item["role"])]
    print("\nIDE terminals, tool windows and services", file=out)
    print(header, file=out)
    for item in sorted(ide, key=lambda i: i["pid"]):
        print(row(item), file=out)
    rest = [item for item in processes if not item["job"] and item not in ide]
    if show_all:
        print("\nEverything else (Linux system services and other shells)", file=out)
        print(header, file=out)
        for item in sorted(rest, key=lambda i: i["pid"]):
            print(row(item), file=out)
    else:
        print(f"\n{len(rest)} other processes (Linux system services, other shells): "
              "sb-ps -a lists them.", file=out)
    try:
        info = dict(re.findall(r"^(\w+):\s+(\d+)", (proc / "meminfo").read_text(), re.M))
        total, free = int(info["MemTotal"]) * 1024, int(info["MemAvailable"]) * 1024
        swap = int(info.get("SwapTotal", 0)) * 1024
        swap_used = swap - int(info.get("SwapFree", 0)) * 1024
        print(f"Memory: {size(total - free)} of {size(total)} in use; swap {size(swap_used)} "
              f"of {size(swap)}.", file=out)
    except (OSError, KeyError, ValueError):
        pass
    print("Stop a run from the IDE (Runs -> Cancel), not with kill: the IDE then records it "
          "as cancelled and keeps its logs.", file=out)
    return 0


def where(argv: list[str], out=sys.stdout) -> int:
    if not argv:
        print("usage: sb-where PATH   (a Windows path like E:\\chips\\x, or a Linux path)",
              file=out)
        return 2
    path = " ".join(argv)
    linux = to_linux(path)
    if linux is not None:
        state = "exists" if os.path.exists(linux) else "does not exist"
        print(f"Linux:   {linux}   ({state})", file=out)
        print(f"Windows: {path}", file=out)
    else:
        absolute = os.path.abspath(os.path.expanduser(path))
        print(f"Linux:   {absolute}", file=out)
        print(f"Windows: {to_windows(absolute)}", file=out)
    return 0


def help_text(out=sys.stdout) -> int:
    project = os.environ.get("NANOMUCK_PROJECT_DIR") or os.getcwd()
    name = distro()
    lines = [
        "NanoMuck terminal",
        f"  This is bash on Linux, inside the NanoMuck runtime (the WSL distribution "
        f"'{name}'), not Windows PowerShell.",
        "  Windows drives are under /mnt:  C:\\ = /mnt/c,  E:\\ = /mnt/e.",
        f"  This runtime's own files, from Windows Explorer: \\\\wsl.localhost\\{name}\\",
        "",
        "Where things are",
        f"  Your project       {project}",
        f"                     = {to_windows(project, name)}",
        "  Its runs           .wafersmith/runs/<run id>/   logs, reports and outputs of "
        "every run",
        "  A running build    /tmp/nanomuck-flow-<run id>/   copied into the project "
        "when it ends",
        f"  PDKs               {os.environ.get('PDK_ROOT', '(PDK_ROOT unset)')}   "
        f"PDK={os.environ.get('PDK', '(unset)')}  "
        f"cells={os.environ.get('STD_CELL_LIBRARY', '(unset)')}",
        "  Helper commands    "
        + os.environ.get("NANOMUCK_TOOLS_BIN", ".wafersmith/tools/bin"),
        "",
        "Commands",
        "  sb-ps              what is running, and which run each process belongs to",
        "  sb-where PATH      the same location as a Windows or a Linux path",
        "  librelane-shell    a shell with LibreLane's exact tools (openroad, yosys, magic, "
        "klayout, netgen)",
        "  librelane-python   Python inside LibreLane (librelane.steps eject / run)",
        "",
        "Why so many processes?",
        "  A build runs LibreLane, which starts one tool per step (Yosys, OpenROAD, Magic,",
        "  KLayout, Netgen), several at once for the timing corners. Each terminal tab and",
        "  each embedded tool window adds a few more, and Linux runs its own services.",
        "  sb-ps groups them by run and says what each one does.",
        "  Stop runs from the IDE (Runs -> Cancel), not with kill.",
    ]
    print("\n".join(lines), file=out)
    return 0


def main(argv: list[str]) -> int:
    command, rest = (argv[0], argv[1:]) if argv else ("help", [])
    if command == "ps":
        return ps(rest)
    if command == "where":
        return where(rest)
    return help_text()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
