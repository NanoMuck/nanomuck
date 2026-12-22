"""Opt-in real-tool integration check using fresh copies of the teaching examples."""

import asyncio
import json
import sys
import tempfile
from pathlib import Path

from nanomuckd.adapters.cace import CaceAdapter
from nanomuckd.adapters.monte_carlo import MonteCarloAdapter
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime

sys.stdout.reconfigure(encoding="utf-8")


async def main():
    projects = ProjectService()
    runtime = detect_runtime()
    with tempfile.TemporaryDirectory(prefix="nanomuck-characterization-") as directory:
        rc = projects.create(directory, "RC characterization", "rc-transient")
        ota = projects.create(directory, "OTA mismatch", "sky130-ota")

        async def stage(name, command):
            print(name, flush=True)

        async def log(line):
            if any(word in line.lower() for word in ("error", "failed", "summary", "parameter")):
                print(line, flush=True)

        cace_job = Job(id="cace-live", projectRoot=rc.root, projectName="RC")
        try:
            artifacts = await CaceAdapter(runtime, projects).run(
                cace_job, rc, asyncio.Event(), stage, log
            )
        except Exception:
            generated = next(Path(rc.root).rglob("settling.spice"), None)
            if generated:
                print(generated.read_text(), flush=True)
            raise
        print("CACE artifacts:", [a.name for a in artifacts], flush=True)
        for project, label in ((rc, "tolerance"), (ota, "mismatch")):
            project.descriptor["monteCarlo"]["samples"] = 3
            reports = []
            for repeat in range(2):
                job = Job(id=f"mc-{label}-{repeat}", projectRoot=project.root, projectName=label)
                artifacts = await MonteCarloAdapter(runtime, projects).run(
                    job, project, asyncio.Event(), stage, log
                )
                report = json.loads((Path(project.root) / artifacts[0].path).read_text())
                reports.append(report)
            assert reports[0]["records"] == reports[1]["records"], (
                "Seeded results were not reproducible"
            )
            values = [next(iter(row["measurements"].values())) for row in reports[0]["records"]]
            assert len(set(values)) > 1, f"{label} produced no variation"
            print(label, "reproducible:", values, flush=True)


asyncio.run(main())
