"""Exercise native digital verification without restarting the running PVT service."""

import asyncio
import json
from pathlib import Path
from uuid import uuid4

from nanomuckd.adapters.digital import DigitalAdapter
from nanomuckd.models import Job
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime


async def main():
    repo = Path(__file__).resolve().parents[1]
    projects = ProjectService()
    runtime = detect_runtime()
    for mode in ("formal", "equivalence", "cdc", "constraints"):
        example = "digital-verification" if mode in {"formal", "equivalence"} else "tiny8-processor"
        project = projects.open(str(repo / "examples" / example / f"{example}.sbproj"))
        job = Job(id=f"{mode}-native-{uuid4().hex[:8]}", kind="digital_verification",
                  projectRoot=project.root, projectName=project.descriptor["name"])

        async def stage(name, command):
            print(name, command, flush=True)

        async def log(line):
            if "ERROR" in line or "SUCCESS" in line or "proven" in line:
                print(line, flush=True)

        artifacts = await DigitalAdapter(runtime, projects, mode).run(
            job, project, asyncio.Event(), stage, log)
        report_path = next(a.path for a in artifacts if a.name == f"{mode}-report.json")
        report = json.loads((Path(project.root) / report_path).read_text())
        print(json.dumps({"mode": mode, "report": report_path,
                          "status": report["status"], "passed": report.get("passed"),
                          "registers": report.get("registerCount")}), flush=True)


if __name__ == "__main__":
    asyncio.run(main())
