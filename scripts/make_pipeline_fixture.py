#!/usr/bin/env python
"""Write a recorded RTL-to-GDS run into an existing project, for the browser tests.

    .venv\\Scripts\\python.exe scripts\\make_pipeline_fixture.py <project.nanomuck> <kind> [--id ID]

kinds: passing | timing-failure | real-timing-failure | lint-failure | killed-tool | partial |
interrupted, and two failed simulations: syntax-error | failing-testbench

The run is written the way LibreLane 3.0.14 leaves one (step directories, flow.log, a real tiny
GDS) with the project's own input fingerprint, so the record is current and the viewer has a real
file to read. Prints one JSON line {"id", "gds"}. No EDA tool runs; the files only exist so the
IDE can be tested without a runtime. (The helpers are shared with tests/daemon/test_pipeline.py.)

``real-timing-failure`` is a trimmed copy of a real build, the Counter with a 1 ns clock (its
reports and flow.log are LibreLane's own); see tests/daemon/evidence_fixtures.py. The others are
written by hand and carry a one-line report per step.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "daemon"), str(ROOT / "tests" / "daemon")]

from evidence_fixtures import install_counter_1ns  # noqa: E402
from nanomuckd.projects import ProjectService  # noqa: E402
from pipeline_fixtures import PASSING, evidence, write_job, write_run  # noqa: E402

FAILING_LOG = (
    "Running 'Checker.SetupViolations' at 'runs/{id}/21-checker-setupviolations'…\n"
    "Setup violations found in the following corners:\n"
    "* max_ss_100C_1v60\n* nom_ss_100C_1v60\n"
    "Running 'Misc.ReportManufacturability' at 'runs/{id}/22-misc-reportmanufacturability'…\n"
)
# A source file with a syntax error, and a router that the system stopped for lack of memory. Both
# are written by hand: no such run was recorded, so the tools' own wording is not checked.
STOPPED = {
    "lint-failure": ("lint", "runtime", "checker-linterrors", 2,
                     "Running 'Verilator.Lint' at 'runs/{id}/01-verilator-lint'…\n"
                     "Running 'Checker.LintErrors' at 'runs/{id}/02-checker-linterrors'…\n"
                     "1 Lint errors found.\n"),
    "killed-tool": ("routing", "routing", "openroad-detailedrouting", 14,
                    "Running 'OpenROAD.DetailedRouting' at "
                    "'runs/{id}/14-openroad-detailedrouting'…\n"
                    "OpenROAD.DetailedRouting: Interrupted (SIGKILL)\n"),
}
# What Verilator prints in the forms that docs/evidence/wave-w7-2026-11-29.md lists.
SIMULATIONS = {
    "syntax-error": ("compile", "Verilator compilation failed with exit code 1", [
        "%Error: src/counter.sv:11:3: syntax error, unexpected always_ff",
        "   11 |   always_ff @(posedge clk or negedge rst_n) begin", "      |   ^~~~~~~~~",
        "%Error: Exiting due to 1 error(s)"]),
    "failing-testbench": ("run", "Simulation failed with exit code 134", [
        "[55000] %Fatal: counter_tb.sv:22: Assertion failed in counter_tb: "
        "count mismatch at cycle 5: got 4",
        "%Error: tb/counter_tb.sv:22: Verilog $stop", "Aborting..."]),
}


def simulated(projects: ProjectService, project, job_id: str, kind: str) -> None:
    stage, error, logs = SIMULATIONS[kind]
    path = write_job(projects, project, job_id, kind="simulation", status="failed", stage=stage,
                     error=error)
    job = json.loads(path.read_text(encoding="utf-8"))
    job["logs"] = logs
    if kind == "failing-testbench":
        shutil.copy(ROOT / "app" / "e2e" / "fixtures" / "wave" / "real" / "counter.vcd",
                    path.parent / "counter.vcd")
        job["artifacts"] = [{"name": "counter.vcd", "mediaType": "application/vnd.vcd",
                             "path": f".wafersmith/runs/{job_id}/counter.vcd"}]
    path.write_text(json.dumps(job, indent=2), encoding="utf-8")


def stopped(projects: ProjectService, project, job_id: str, kind: str) -> None:
    stage, category, broken, upto, log = STOPPED[kind]
    error = "LibreLane exited with code 2"
    path = write_job(projects, project, job_id, status="failed", stage=stage, error=error)
    job = json.loads(path.read_text(encoding="utf-8"))
    job["logs"] = log.format(id=job_id).splitlines()
    job["errorDetails"] = {"stage": stage, "tool": "librelane", "message": error,
                           "category": category,
                           "rawLogReference": f".wafersmith/runs/{job_id}/job.json"}
    path.write_text(json.dumps(job, indent=2), encoding="utf-8")
    run = write_run(project, job_id, upto=upto, broken=broken, gds=False,
                    flow_log=log.format(id=job_id))
    (run / f"{upto:02d}-{broken}" / "reports" / f"{broken}.rpt").unlink()
    if kind == "lint-failure":
        lint = run / "01-verilator-lint"
        (lint / "reports" / "verilator-lint.rpt").unlink()
        (lint / "verilator-lint.log").write_text(
            "%Error: ../../../../../../src/counter.sv:9:5: syntax error, unexpected always_ff\n"
            "%Error: Exiting due to 1 error(s)\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("descriptor")
    parser.add_argument("kind", choices=["passing", "timing-failure", "real-timing-failure",
                                         *STOPPED, *SIMULATIONS, "partial", "interrupted"])
    parser.add_argument("--id", default="asic-fixture00001")
    args = parser.parse_args()
    projects = ProjectService()
    project = projects.open(args.descriptor)
    job_id = args.id
    if args.kind == "passing":
        write_job(projects, project, job_id, evidence=evidence(PASSING))
        write_run(project, job_id)
    elif args.kind == "timing-failure":
        write_job(projects, project, job_id, status="failed", error="LibreLane exited with code 2")
        run = write_run(project, job_id, broken="checker-setupviolations",
                        flow_log=FAILING_LOG.format(id=job_id))
        (run / "21-checker-setupviolations" / "state_out.json").unlink(missing_ok=True)
    elif args.kind == "real-timing-failure":
        install_counter_1ns(projects, project, job_id)
    elif args.kind in STOPPED:
        stopped(projects, project, job_id, args.kind)
    elif args.kind in SIMULATIONS:
        simulated(projects, project, job_id, args.kind)
    elif args.kind == "partial":
        write_job(projects, project, job_id, stage="partial",
                  options={"toStep": "OpenROAD.Floorplan"})
        write_run(project, job_id, upto=7, gds=False)
    else:
        write_job(projects, project, job_id, status="running", stage="cts", stage_status="idle")
        write_run(project, job_id, upto=12, broken="openroad-cts", gds=False)
    gds = f".wafersmith/runs/{job_id}/design/runs/{job_id}/final/gds/counter.gds"
    print(json.dumps({"id": job_id, "gds": gds if args.kind in {
        "passing", "timing-failure", "real-timing-failure"} else None}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
