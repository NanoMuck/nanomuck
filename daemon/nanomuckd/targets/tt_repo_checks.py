"""Run an exported Tiny Tapeout repository's own CI checks locally, before pushing it.

The exported repository carries the shuttle's official workflows. Three of them can run
without GitHub, using the same commands and pinned versions:

* ``test``: the cocotb RTL test (``test/``), as ``.github/workflows/test.yaml`` runs it;
* ``gl_test``: the same test on the gate-level netlist (the file the GDS action hands to
  ``tt-gds-action/gl_test``: ``final/pnl``, on IHP ``final/nl``) with the process's cell
  models;
* ``docs``: ``tt_tool.py --check-docs`` from the pinned tt-support-tools.

They run on a scratch copy, so the export stays byte-identical, and the results are stored
in the export's record. They do not replace the GitHub runs: those are authoritative, and
the ``gds``/``precheck`` jobs there rebuild the design with the official action.
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import stat
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nanomuckd import pdks
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.targets import tinytapeout as tt
from nanomuckd.targets.tt_export import ExportError, export_status, latest_accepted_build

SCRIPT = "tt-repo-checks.sh"
CHECKS = ("test", "gl_test", "docs")
RESULT = re.compile(r"^NANOMUCK-RESULT (\w+) (pass|fail)$")


def script_path() -> Path:
    return tt.runtime_script(SCRIPT)


def _record_path(project: ProjectInfo, name: str) -> Path:
    return Path(project.root) / ".wafersmith" / "submissions" / f"{name}.export.json"


def _clear(folder: Path) -> None:
    """Remove the working copy of an earlier run. It holds tt-support-tools with its Git data,
    whose pack files are read-only, and Windows does not delete a read-only file."""
    if not folder.exists():
        return
    try:
        for path in folder.rglob("*"):
            if path.is_file() and not path.is_symlink():
                path.chmod(path.stat().st_mode | stat.S_IWRITE)
        shutil.rmtree(folder)
    except OSError as error:
        raise ExportError(f"The files of the last check could not be removed ({error}). Close "
                          "programs that use them, then run the checks again.") from error


async def run_repo_checks(project: ProjectInfo, projects: ProjectService, runtime: Any,
                          pdk_root: str) -> dict[str, Any]:
    build = latest_accepted_build(project, projects)
    archive, why = export_status(project, projects, build["id"])
    if why:
        raise ExportError(f"Export the current build first: {why}.")
    name = archive.removesuffix(".zip")
    root = Path(project.root)
    export_dir = root / ".wafersmith" / "submissions" / name
    runs = sorted((root / ".wafersmith" / "runs" / build["id"] / "design" / "runs").glob("*"))
    netlist = tt.gate_level_netlist(runs[-1], project.descriptor) if runs else None
    if netlist is None or not netlist.is_file():
        raise ExportError(f"The accepted build {build['id']} has no netlist "
                          + (netlist.relative_to(runs[-1]).as_posix() if netlist else "")
                          + " for the gate-level test.")
    work = root / ".wafersmith" / "submissions" / f"{name}-checks"
    _clear(work)
    shutil.copytree(export_dir, work)
    shutil.copy2(netlist, work / "test" / "gate_level_netlist.v")
    shutil.copy2(script_path(), work / SCRIPT)
    shuttle = tt.shuttle_of(project.descriptor)
    revision = tt.manifest(verify=False, shuttle=shuttle)["sources"]["support"]["commit"]
    log: list[str] = []

    async def collect(line: str) -> None:
        if len(log) < 20000:
            log.append(line)

    command = ["bash", SCRIPT, revision, pdk_root, shuttle.pdk, shuttle.tt_args]
    node = pdks.node(shuttle.pdk)
    if node is not None and node.toolchain is not None:
        shutil.copy2(pdks.own_toolchain_script(), work / pdks.OWN_TOOLCHAIN_SCRIPT)
        command = pdks.own_toolchain_command(node, "exec", *command)
    result = await runtime.run(command, work, collect, asyncio.Event())
    projects._atomic_write(work / "repo-checks.log", "\n".join(log) + "\n")  # noqa: SLF001
    if result.returncode == pdks.UNPREPARED:
        reason = next((line.split("] ", 1)[1] for line in reversed(log)
                       if line.startswith("[nanomuck] ")), "the tools could not be installed")
        raise ExportError(f"The repository checks could not run: {reason}. They need an internet "
                          "connection the first time. Run them again; the log is "
                          f"{(work / 'repo-checks.log').relative_to(root).as_posix()}.")
    outcome = {match.group(1): match.group(2) == "pass"
               for match in (RESULT.match(line.strip()) for line in log) if match}
    checks = {}
    for check in CHECKS:
        passed = outcome.get(check)
        checks[check] = {"status": "passed" if passed else "failed" if passed is False
                         else "missing"}
    versions = next((line.split("] ", 1)[1] for line in log
                     if line.startswith("[nanomuck] Icarus")), None)
    summary = {
        "ranAt": datetime.now(UTC).isoformat(), "build": build["id"], "export": name,
        "checks": checks, "tools": versions, "exitCode": result.returncode,
        "log": (work / "repo-checks.log").relative_to(root).as_posix(),
        "note": "Local run of the exported repository's test, gl_test and docs workflows. "
                "The GitHub runs are authoritative.",
    }
    record_path = _record_path(project, name)
    record = json.loads(record_path.read_text(encoding="utf-8"))
    record["repoChecks"] = summary
    projects._atomic_write(record_path, json.dumps(record, indent=2) + "\n")  # noqa: SLF001
    return summary


def export_record(project: ProjectInfo, name: str) -> dict[str, Any] | None:
    try:
        return json.loads(_record_path(project, name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def repo_checks_of(project: ProjectInfo, name: str) -> dict[str, Any] | None:
    return (export_record(project, name) or {}).get("repoChecks")


def check_github(project: ProjectInfo, projects: ProjectService, repository: str,
                 fetch: Any = None) -> dict[str, Any]:
    """Read back the official workflows for the current export; store them on its record."""
    from nanomuckd.targets import tt_github

    build = latest_accepted_build(project, projects)
    archive, why = export_status(project, projects, build["id"])
    if why:
        raise ExportError(f"Export the current build first: {why}.")
    name = archive.removesuffix(".zip")
    record = export_record(project, name) or {}
    result = tt_github.fetch_results(tt_github.parse_repository(repository),
                                     record.get("files") or {},
                                     fetch or tt_github.http_get)
    record["github"] = result
    projects._atomic_write(_record_path(project, name),  # noqa: SLF001
                           json.dumps(record, indent=2) + "\n")
    return result
