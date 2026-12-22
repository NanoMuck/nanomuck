from __future__ import annotations

import json
import re
from pathlib import Path

from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import JobArtifact, ToolStatus


class SignoffAdapter:
    """Execute the project's target-specific acceptance checks and retain evidence."""

    def __init__(self, runtime, projects):
        self.runtime = runtime
        self.projects = projects

    async def probe(self):
        status = self.runtime.status()
        return ToolStatus(
            name="target signoff", available=status.status == "available", detail=status.detail
        )

    async def run(self, job, project, cancel, on_stage, on_log):
        config = project.descriptor.get("signoff", {})
        if not config.get("target") or not config.get("ruleReference") or not config.get("checks"):
            raise SimulationFailed(
                "Configure a target, acceptance-rule reference and native signoff checks first."
            )
        root = Path(project.root)
        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        results = []
        artifacts = []
        for index, check in enumerate(config["checks"]):
            if cancel.is_set():
                return []
            report_path = (
                self.projects._inside_root(project.root, check["report"])
                if check.get("report")
                else None
            )
            previous = (
                report_path.stat().st_mtime_ns if report_path and report_path.is_file() else None
            )
            lines = []

            async def log(line, captured=lines):
                captured.append(line)
                await on_log(line)

            await on_stage(check["id"], check["command"])
            result = await self.runtime.run(check["command"], root, log, cancel)
            if result.cancelled:
                return []
            text = "\n".join(lines)
            fresh = True
            if report_path:
                fresh = report_path.is_file() and report_path.stat().st_mtime_ns != previous
                text = report_path.read_text(encoding="utf-8", errors="replace") if fresh else ""
            passed = (
                result.returncode == 0
                and fresh
                and bool(re.search(check["passPattern"], text, re.MULTILINE))
            )
            missing = []
            for relative in check.get("artifacts", []):
                path = self.projects._inside_root(project.root, relative)
                if not path.is_file():
                    missing.append(relative)
                else:
                    artifacts.append(
                        JobArtifact(
                            name=path.name, path=relative, mediaType="application/octet-stream"
                        )
                    )
            passed &= not missing
            log_path = run_dir / f"{check['id']}.log"
            self.projects._atomic_write(log_path, "\n".join(lines) + "\n")
            artifacts.append(
                JobArtifact(
                    name=log_path.name,
                    path=log_path.relative_to(root).as_posix(),
                    mediaType="text/plain",
                )
            )
            if report_path and fresh:
                artifacts.append(
                    JobArtifact(
                        name=report_path.name,
                        path=report_path.relative_to(root).as_posix(),
                        mediaType="text/plain",
                    )
                )
            results.append(
                {
                    "id": check["id"],
                    "label": check["label"],
                    "passed": passed,
                    "returncode": result.returncode,
                    "freshReport": fresh,
                    "missingArtifacts": missing,
                    "command": check["command"],
                }
            )
            job.progress = (index + 1) / len(config["checks"])
        current_inputs = self.projects.input_fingerprint(project)
        unchanged = current_inputs == job.inputFingerprint
        required = set(config["requiredChecks"])
        successful = {check["id"] for check in results if check["passed"]}
        checks_passed = required <= successful and unchanged
        report = {
            "target": config["target"],
            "ruleReference": config["ruleReference"],
            "checks": results,
            "requiredChecks": sorted(required),
            "missingChecks": sorted(required - successful),
            "inputsUnchanged": unchanged,
            "inputFingerprint": job.inputFingerprint,
            "targetChecksPassed": checks_passed,
            "readyForTapeout": False,
            "detail": (
                "Target automation completed. Submission acceptance and checks outside "
                "this profile require target review."
            ),
        }
        path = run_dir / "signoff-report.json"
        self.projects._atomic_write(path, json.dumps(report, indent=2) + "\n")
        artifacts.insert(
            0,
            JobArtifact(
                name=path.name, path=path.relative_to(root).as_posix(), mediaType="application/json"
            ),
        )
        job.artifacts = artifacts
        if not checks_passed:
            raise SimulationFailed(
                "Target checks failed, are missing, or inputs changed; "
                "inspect signoff-report.json."
            )
        return artifacts
