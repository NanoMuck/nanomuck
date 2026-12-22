"""Check that the exported official DEF actually loads in native SKY130 Magic."""

import asyncio
import tempfile
from pathlib import Path

from nanomuckd.models import ToolLaunchRequest
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime
from nanomuckd.submission import prepare_submission
from nanomuckd.tools import EmbeddedToolManager


async def main():
    projects = ProjectService()
    manager = EmbeddedToolManager(detect_runtime(), projects)
    with tempfile.TemporaryDirectory(prefix="nanomuck-target-") as directory:
        project = projects.create(directory, "Target floorplan", "pwm-analog-chip")
        report = prepare_submission(project, projects)
        relative = f"{report['directory']}/layout/start.tcl"
        launch = await manager.launch(
            ToolLaunchRequest(
                tool="magic",
                projectRoot=project.root,
                path=relative,
                pdk="sky130A",
            )
        )
        try:
            status_file = Path(project.root) / report["directory"] / "layout/template-load.txt"
            for _ in range(45):
                await asyncio.sleep(1)
                if status_file.is_file():
                    result = status_file.read_text()
                    assert result.startswith("LOADED:"), result
                    print(f"Native Magic official DEF load: {result.strip()}", flush=True)
                    break
            else:
                raise RuntimeError("Native template load timed out")
        finally:
            await manager.stop(launch.id)


if __name__ == "__main__":
    asyncio.run(main())
