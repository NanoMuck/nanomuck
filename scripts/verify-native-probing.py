"""Live checks against disposable native SKY130 sessions; never user projects."""

import asyncio
import tempfile
from pathlib import Path

from nanomuckd.models import ToolLaunchRequest
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import detect_runtime
from nanomuckd.tools import EmbeddedToolManager


async def main():
    projects = ProjectService()
    manager = EmbeddedToolManager(detect_runtime(), projects)
    with tempfile.TemporaryDirectory(prefix="nanomuck-probe-") as directory:
        for tool, key in [("xschem", "analog"), ("magic", "layout")]:
            project = projects.create(
                directory,
                f"Probe {tool}",
                "sky130-cmos-inverter" if tool == "xschem" else "sky130-ota",
            )
            net = "out" if tool == "xschem" else "VOUT"
            config = project.descriptor[key]
            source = config["schematic"] if tool == "xschem" else config["source"]
            launch = await manager.launch(
                ToolLaunchRequest(
                    tool=tool,
                    projectRoot=project.root,
                    path=source,
                    pdk="sky130A",
                    focus=net,
                )
            )
            script = Path(project.root) / ".wafersmith" / "embedded" / f"{launch.id}.tcl"
            if tool == "xschem":
                projects._atomic_write(
                    script, script.read_text() + "\nafter 2500 {xschem select_hilight_net}\n"
                )
            try:
                for _ in range(90):
                    await asyncio.sleep(1)
                    state = manager.get(launch.id)
                    if state.status == "failed":
                        raise RuntimeError("\n".join(state.logs))
                    if net in state.selectedNets:
                        print(f"{tool}: {net} highlight and native selection verified", flush=True)
                        break
                else:
                    raise RuntimeError(f"{tool}: no {net} selection: {state.logs[-30:]}")
            finally:
                await manager.stop(launch.id)


if __name__ == "__main__":
    asyncio.run(main())
