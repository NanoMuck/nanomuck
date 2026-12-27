"""Evidence inventory, not a foundry or shuttle signoff certificate."""

from __future__ import annotations

import hashlib
from pathlib import Path

from nanomuckd import project_tests
from nanomuckd.freshness import same_inputs
from nanomuckd.job_records import read_record, readable
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectService
from nanomuckd.run_verdict import current_run
from nanomuckd.timing_check import part_run


def assess_signoff(project: ProjectInfo, projects: ProjectService) -> dict:
    root = Path(project.root)
    runs = root / ".wafersmith" / "runs"
    recorded = []
    for path in runs.glob("*/job.json") if runs.is_dir() else []:
        job = read_record(path)
        if job is not None and job.get("projectRoot") == project.root and readable(job):
            recorded.append(job)

    fingerprint = projects.input_fingerprint(project)
    of_tests: dict[int, dict[str, str]] = {}

    def inputs(job: dict) -> dict[str, str]:
        """The files of today. A simulation was given only those of its test, so it is compared
        with what this test would get now."""
        test = project_tests.owner_of(job, project.descriptor) if job.get(
            "kind") == "simulation" else None
        if test is None or (seen := project_tests.view(project, test)) is project:
            return fingerprint
        if test.number not in of_tests:
            of_tests[test.number] = projects.input_fingerprint(seen)
        return of_tests[test.number]

    recorded.sort(key=lambda job: job.get("createdAt") or "", reverse=True)
    current = [job for job in recorded if same_inputs(job, inputs(job))]

    checks = []

    def add(name: str, passed: bool, detail: str) -> None:
        checks.append({"name": name, "passed": passed, "detail": detail})

    target = project.descriptor.get("signoff", {}).get("target")
    add(
        "Target shuttle and acceptance rules",
        bool(target),
        target or "No target shuttle was selected; foundry-specific signoff is unavailable.",
    )
    # A build that was stopped after a step, a trial and the build of a single block are no build of
    # this chip, however well they ended.
    whole = [job for job in current
             if not part_run(job) and not job.get("experiment")
             and not (job.get("runOptions") or {}).get("block")]
    required = (
        ("asic_flow", "Digital physical flow"),
        ("layout_verification", "Analog DRC and LVS"),
        ("characterization", "CACE characterization"),
    )
    for kind, label in required:
        applicable = (
            kind == "asic_flow"
            and "asic" in project.descriptor
            or kind == "layout_verification"
            and "layout" in project.descriptor
            or kind == "characterization"
            and "characterization" in project.descriptor
        )
        if not applicable:
            continue
        matching = [job for job in whole if job.get("kind") == kind]
        passed = (current_run(matching) or {}).get("status") == "succeeded"
        add(
            label,
            passed,
            "Latest run matches the current design and succeeded"
            if passed
            else "No current successful run, or the latest run did not succeed",
        )

    target_jobs = [job for job in current if job.get("kind") == "tapeout_signoff"]
    target_checks_passed = (current_run(target_jobs) or {}).get("status") == "succeeded"
    add(
        "Configured native target checks",
        target_checks_passed,
        "Latest current-design target run succeeded"
        if target_checks_passed
        else "Run the configured target profile; no current successful result exists",
    )

    manifest = []
    for job in whole:
        if job.get("status") != "succeeded":
            continue
        for artifact in job.get("artifacts", []):
            try:
                path = projects._inside_root(project.root, artifact["path"])  # noqa: SLF001
            except (KeyError, OSError, ValueError):
                continue
            if path.is_file():
                digest = hashlib.sha256()
                with path.open("rb") as source:
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        digest.update(chunk)
                manifest.append(
                    {"job": job["id"], "path": artifact["path"], "sha256": digest.hexdigest()}
                )
    add(
        "Target-specific final signoff",
        False,
        "Requires target-specific pad, power, antenna, timing, DRC/LVS, density "
        "and submission acceptance. NanoMuck does not certify these.",
    )
    return {
        "readyForTapeout": False,
        "targetChecksPassed": target_checks_passed,
        "checks": checks,
        "evidence": manifest,
    }
