"""Run physical-passive analog corner simulations without changing the project."""

import asyncio
import csv
import json
from pathlib import Path
from uuid import uuid4

from nanomuckd.adapters import NgSpiceAdapter
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime


async def main():
    root = Path(__file__).resolve().parents[1] / "examples/pwm-analog-chip"
    projects = ProjectService()
    project = projects.open(str(root / "pwm-analog-chip.sbproj"))
    project.descriptor["analog"]["netlist"] = "analog/pwm_physical.cir"
    results = []

    async def stage(name, command):
        pass

    async def log(line):
        if "Error" in line or "ERROR" in line:
            print(line, flush=True)

    for corner in ("tt", "ss", "ff"):
        project.descriptor["analog"]["corner"] = corner
        job = Job(
            id=f"physical-{corner}-{uuid4().hex[:8]}",
            projectRoot=project.root,
            projectName=project.descriptor["name"],
        )
        artifacts = await NgSpiceAdapter(detect_runtime(), projects).run(
            job, project, asyncio.Event(), stage, log
        )
        waveform = next(a.path for a in artifacts if a.name == "waveforms.csv")
        with (root / waveform).open() as stream:
            rows = list(csv.DictReader(stream))
        result = {
            "corner": corner,
            "samples": len(rows),
            "last_sample": rows[-1],
            "waveform": waveform,
        }
        results.append(result)
        print(json.dumps(result), flush=True)
    (root / "layout/combined/physical-corners.json").write_text(
        json.dumps(results, indent=2) + "\n"
    )


asyncio.run(main())
