"""Live WSL verification. Creates isolated learning projects under work/."""
from __future__ import annotations

import asyncio
import csv
import json
import math
import tempfile
from pathlib import Path

from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime.wsl import WslRuntime


async def main() -> None:
    parent = Path(tempfile.mkdtemp(prefix="analog-characterization-", dir="work"))
    projects = ProjectService()
    adapter = NgSpiceAdapter(WslRuntime(), projects)
    for template, name, analysis in [
        ("rc-transient", "RC frequency response", {
            "type": "ac", "source": "Vin", "start": "1", "stop": "100k",
            "points": 50, "signals": ["v(out)"],
        }),
        ("sky130-cmos-inverter", "SKY130 DC transfer", {
            "type": "dc", "source": "Vin", "start": "0", "stop": "1.8",
            "step": "0.01", "signals": ["v(in)", "v(out)"],
        }),
    ]:
        project = projects.create(str(parent), name, template)
        project.descriptor["analog"]["analysis"] = analysis
        projects.write_file(project.root, Path(project.descriptorPath).name,
                            json.dumps(project.descriptor, indent=2))
        job = Job(id="characterization-check", projectRoot=project.root, projectName=name)
        logs: list[str] = []

        async def on_log(line: str, output: list[str] = logs) -> None:
            output.append(line)

        async def on_stage(
            stage: str, command: list[str] | None, project_name: str = name
        ) -> None:
            print(project_name, stage, flush=True)

        try:
            artifacts = await adapter.run(job, project, asyncio.Event(), on_stage, on_log)
        except Exception:
            print("\n".join(logs[-35:]))
            raise
        path = Path(project.root) / artifacts[0].path
        with path.open() as handle:
            rows = list(csv.reader(handle))
        values = [[float(v) for v in row] for row in rows[1:]]
        if analysis["type"] == "ac":
            sample = min(values, key=lambda row: abs(row[0] - 1 / (2 * math.pi * 0.001)))
            assert abs(sample[1] - 1 / math.sqrt(2)) < 0.03, sample
            phase_path = Path(project.root) / next(
                a.path for a in artifacts if a.name == "phase.csv"
            )
            with phase_path.open() as handle:
                phase = list(csv.reader(handle))[1:]
            phase_sample = min(phase, key=lambda row: abs(float(row[0]) - sample[0]))
            assert abs(float(phase_sample[1]) + 45) < 3, phase_sample
        else:
            assert values[0][2] > 1.7 and values[-1][2] < 0.1, (values[0], values[-1])
        print(json.dumps({"project": project.descriptorPath, "samples": len(values),
                          "axis": rows[0][0], "verified": True}), flush=True)


asyncio.run(main())
