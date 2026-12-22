"""sb-help, sb-ps and sb-where: the terminal says where things are and what is running."""

from __future__ import annotations

import importlib.util
import io
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("sb_tools",
                                              ROOT / "runtime" / "linux" / "sb-tools.py")
sb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sb)


def test_paths_map_between_windows_and_the_runtime() -> None:
    assert sb.to_windows("/mnt/e/my_chips/RV", "NanoMuck") == "E:\\my_chips\\RV"
    assert sb.to_windows("/mnt/c", "NanoMuck") == "C:\\"
    assert (sb.to_windows("/tmp/nanomuck-flow-asic-1", "NanoMuck")
            == "\\\\wsl.localhost\\NanoMuck\\tmp\\nanomuck-flow-asic-1")
    assert sb.to_linux("E:\\my_chips\\RV\\") == "/mnt/e/my_chips/RV"
    assert sb.to_linux('"C:/Users/me"') == "/mnt/c/Users/me"
    assert sb.to_linux("D:") == "/mnt/d"
    assert sb.to_linux("\\\\wsl.localhost\\NanoMuck\\tmp\\x") == "/tmp/x"
    assert sb.to_linux("\\\\wsl$\\NanoMuck") == "/"
    assert sb.to_linux("/home/user") is None


def _process(proc: Path, pid: int, ppid: int, comm: str, argv: list[str],
             rss_kb: int = 1000) -> None:
    directory = proc / str(pid)
    directory.mkdir()
    fields = ["S", str(ppid)] + ["0"] * 9 + ["100", "50"] + ["0"] * 6 + ["1000"] + ["0"] * 10
    (directory / "stat").write_text(f"{pid} ({comm}) " + " ".join(fields), encoding="utf-8")
    (directory / "cmdline").write_bytes(b"\0".join(part.encode() for part in argv) + b"\0")
    (directory / "status").write_text(f"Name:\t{comm}\nVmRSS:\t{rss_kb} kB\n", encoding="utf-8")


def test_processes_are_grouped_by_run_and_explained(tmp_path: Path) -> None:
    proc = tmp_path / "proc"
    proc.mkdir()
    (proc / "uptime").write_text("3600.0 100.0", encoding="utf-8")
    (proc / "meminfo").write_text("MemTotal: 8000000 kB\nMemAvailable: 2000000 kB\n"
                                  "SwapTotal: 0 kB\nSwapFree: 0 kB\n", encoding="utf-8")
    _process(proc, 1, 0, "systemd", ["/sbin/init"])
    _process(proc, 10, 1, "bash", ["bash", "ws-run.sh", "ws-flake", "abc", "librelane",
                                   "--run-tag", "asic-5ede3eacc351", "config.json"])
    _process(proc, 11, 10, ".librelane-wrap",
             ["/nix/store/x/bin/.librelane-wrapped", "config.json"])
    _process(proc, 12, 11, ".klayout-wrappe", ["/nix/store/y/bin/.klayout-wrapped", "-b", "-r",
                                               "drc.lydrc"], rss_kb=3_000_000)
    _process(proc, 20, 1, "python3",
             ["python3", "-I", "-B", ".wafersmith/tools/pty-bridge.py", "."])
    _process(proc, 21, 20, "bash", ["/bin/bash", "-il"])
    _process(proc, 30, 1, "nix-daemon", ["nix-daemon", "--daemon"])
    _process(proc, 40, 1, "cron", ["/usr/sbin/cron"])
    processes = {item["pid"]: item for item in sb.read_processes(proc)}
    assert processes[12]["job"] == "asic-5ede3eacc351"   # inherited from the build wrapper
    assert processes[12]["role"].startswith("KLayout")
    assert processes[11]["role"].startswith("LibreLane")
    assert processes[21]["terminal"]
    assert sb.describe(processes[21]) == "Shell of an IDE terminal tab"
    assert processes[20]["role"].startswith("Connects an IDE terminal")
    assert processes[40]["job"] is None and sb.describe(processes[40]) == ""

    out = io.StringIO()
    assert sb.ps([], proc, out) == 0
    text = out.getvalue()
    assert "asic-5ede3eacc351" in text and "2.9 GB" in text
    assert text.index("NanoMuck runs") < text.index("KLayout") < text.index("IDE terminals")
    assert "Shell of an IDE terminal tab" in text and "Nix: serves" in text
    assert "cron" not in text and "2 other processes" in text   # systemd and cron, behind -a
    assert "Memory: 5.7 GB of 7.6 GB in use" in text
    out = io.StringIO()
    sb.ps(["-a"], proc, out)
    assert "[cron]" in out.getvalue()


def test_help_names_the_project_both_ways(monkeypatch) -> None:
    monkeypatch.setenv("NANOMUCK_PROJECT_DIR", "/mnt/e/chips/RV")
    monkeypatch.setenv("WSL_DISTRO_NAME", "NanoMuck")
    out = io.StringIO()
    sb.help_text(out)
    text = out.getvalue()
    assert "/mnt/e/chips/RV" in text and "= E:\\chips\\RV" in text
    assert "not Windows PowerShell" in text and "sb-ps" in text
