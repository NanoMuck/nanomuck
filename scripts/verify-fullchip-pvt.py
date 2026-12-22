"""Resumable 27-condition native transistor/RC sweep; never synthesize passing evidence."""

import argparse
import asyncio
import hashlib
import json
import os
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from nanomuckd.projects import ProjectService
from nanomuckd.pvt_recovery import export_retry_cases, preserve_waveform

REPO = Path(__file__).resolve().parents[1]
ROOT = REPO / "examples/pwm-analog-chip"
OUTPUT = ROOT / "layout/combined"
PDK = "0536d02d875c8f67dd7cca3902ac457e62f20005"


def cases():
    return [
        {
            "id": f"{corner}-{temperature}C-{voltage:g}V",
            "corner": corner,
            "temperature": temperature,
            "voltage": voltage,
        }
        for corner in ("ss", "ff", "tt")
        for temperature in (125, -40, 27)
        for voltage in (1.6, 1.95, 1.8)
    ]


def reusable(report, case, source_hash):
    return (
        report.get("status") == "completed"
        and report.get("sourceSha256") == source_hash
        and report.get("pdkRevision") == PDK
        and report.get("corner") == case["corner"]
        and report.get("temperatureC") == case["temperature"]
        and report.get("voltageV") == case["voltage"]
        and report.get("settlingReview", {}).get("passed") is True
        and report.get("casePassed") is True
        and report.get("instrumentationVersion") == 2
        and report.get("waveformSha256") is not None
    )


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, choices=range(1, 5), default=3)
    parser.add_argument(
        "--retry-export-failures",
        action="store_true",
        help="Retry only terminal waveform-export or cached-copy failures",
    )
    parser.add_argument(
        "--wait-for-running-batch",
        action="store_true",
        help="Queue recovery behind the current native batch without interrupting it",
    )
    args = parser.parse_args()
    source_hash = hashlib.sha256((OUTPUT / "fullchip-rc.spice").read_bytes()).hexdigest()
    destination = OUTPUT / "pvt"
    destination.mkdir(exist_ok=True)
    lock = destination / "runner.lock"
    if args.wait_for_running_batch:
        if not args.retry_export_failures:
            parser.error("Waiting is supported only for export recovery")
        while lock.exists():
            await asyncio.sleep(30)
        source_hash = hashlib.sha256((OUTPUT / "fullchip-rc.spice").read_bytes()).hexdigest()
    selected_cases = cases()
    recovery_matrix = None
    if args.retry_export_failures:
        recovery_matrix = json.loads((OUTPUT / "fullchip-pvt.json").read_text())
        if recovery_matrix.get("pdkRevision") != PDK:
            raise RuntimeError("PDK revision changed; cannot reuse this PVT batch")
        selected_cases = export_retry_cases(
            recovery_matrix,
            source_hash,
            selected_cases,
            lambda name: (destination / f"{name}.log").read_text(
                encoding="utf-8", errors="replace"
            ),
        )
        if not selected_cases:
            print("No export-only failures to retry", flush=True)
            return
    # An exclusive lock prevents two runners from overwriting the same case reports.
    descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    os.write(descriptor, str(os.getpid()).encode())
    os.close(descriptor)
    service = ProjectService()
    matrix = {
        "status": "running",
        "sourceSha256": source_hash,
        "pdkRevision": PDK,
        "startedAt": datetime.now(UTC).isoformat(),
        "scope": __doc__,
        "load": "500 ohm / 5 pF on both analog pads; half duty; 10 MHz clock",
        "readyForTapeout": False,
        "cases": {},
    }
    if recovery_matrix is not None:
        matrix = recovery_matrix
        matrix["status"] = "running"
        matrix["exportRecoveryStartedAt"] = datetime.now(UTC).isoformat()
        matrix["exportRecoveryCases"] = [case["id"] for case in selected_cases]

    def checkpoint():
        service._atomic_write(OUTPUT / "fullchip-pvt.json", json.dumps(matrix, indent=2) + "\n")

    async def command(arguments, log):
        with log.open("ab") as stream:
            process = await asyncio.create_subprocess_exec(
                sys.executable,
                *arguments,
                cwd=REPO,
                stdout=stream,
                stderr=stream,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            return await process.wait()

    gate = asyncio.Semaphore(args.jobs)

    async def run(case):
        async with gate:
            name = f"fullchip-pvt-{case['id']}.json"
            path = OUTPUT / name
            log = destination / f"{case['id']}.log"
            matrix["cases"][case["id"]] = {**case, "status": "running"}
            checkpoint()
            try:
                old = json.loads(path.read_text()) if path.exists() else {}
                cached = reusable(old, case, source_hash)
                if cached:
                    waveform = service._inside_root(str(ROOT), old["waveform"])
                    cached = (
                        waveform.is_file()
                        and hashlib.sha256(waveform.read_bytes()).hexdigest()
                        == old["waveformSha256"]
                    )
                for stop in (60, 120, 240):
                    if not cached:
                        code = await command(
                            [
                                "scripts/verify-fullchip-rc.py",
                                "--corner",
                                case["corner"],
                                "--temperature",
                                str(case["temperature"]),
                                "--voltage",
                                str(case["voltage"]),
                                "--stop-us",
                                str(stop),
                                "--report",
                                name,
                            ],
                            log,
                        )
                        if code:
                            raise RuntimeError(f"Simulator exited {code}; see {log.name}")
                    code = await command(["scripts/review-settled-rc.py", str(path)], log)
                    result = json.loads(path.read_text())
                    if result.get("sourceSha256") != source_hash:
                        raise RuntimeError(
                            "Design changed during PVT; do not reuse mixed-input evidence"
                        )
                    if code == 0:
                        waveform = service._inside_root(str(ROOT), result["waveform"])
                        target = destination / f"{case['id']}.csv"
                        preserve_waveform(waveform, target)
                        result["waveform"] = target.relative_to(ROOT).as_posix()
                        result["waveformSha256"] = hashlib.sha256(target.read_bytes()).hexdigest()
                        service._atomic_write(path, json.dumps(result, indent=2) + "\n")
                        matrix["cases"][case["id"]] = {
                            **case,
                            "status": "passed",
                            "report": path.relative_to(ROOT).as_posix(),
                            "reportSha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                            "stopS": result["stopS"],
                            "settling": result["settlingReview"],
                        }
                        break
                    if result.get("settlingReview", {}).get("passed") is not False:
                        raise RuntimeError(
                            "Electrical/functional check failed; inspect case report"
                        )
                    cached = False
                else:
                    raise RuntimeError("Not settled even after 240 us")
            except Exception as error:
                matrix["cases"][case["id"]] = {**case, "status": "failed", "error": str(error)}
            checkpoint()
            print(f"{case['id']}: {matrix['cases'][case['id']]['status']}", flush=True)

    try:
        await asyncio.gather(*(run(case) for case in selected_cases))
        matrix["status"] = (
            "passed" if all(c["status"] == "passed" for c in matrix["cases"].values()) else "failed"
        )
        matrix["finishedAt"] = datetime.now(UTC).isoformat()
        checkpoint()
    finally:
        lock.unlink(missing_ok=True)
    if args.retry_export_failures:
        await command(
            ["scripts/review-chip-reliability.py"], destination / "export-recovery-review.log"
        )
    if matrix["status"] != "passed":
        raise SystemExit("One or more native PVT cases failed; inspect the recorded findings")


if __name__ == "__main__":
    asyncio.run(main())
