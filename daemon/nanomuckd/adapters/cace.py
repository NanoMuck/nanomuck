from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd import pdks
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import Runtime


class CaceAdapter:
    """Run a project-owned CACE datasheet with the installed native toolchain."""

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects

    async def probe(self) -> ToolStatus:
        version = await self.runtime.tool_version("cace")
        return ToolStatus(
            name="cace",
            available=version is not None,
            version=version,
            detail="CACE characterization is available."
            if version
            else "CACE is unavailable in the runtime.",
        )

    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[JobArtifact]:
        config = project.descriptor.get("characterization")
        if not config:
            raise SimulationFailed(
                "Add a characterization.datasheet to the project descriptor first."
            )
        datasheet = self.projects._inside_root(project.root, config["datasheet"])  # noqa: SLF001
        if not datasheet.is_file() or datasheet.suffix.lower() not in {".yaml", ".yml"}:
            raise SimulationFailed("CACE datasheet must be a project-contained YAML file.")
        root = Path(project.root)
        run_dir = root / ".wafersmith" / "runs" / job.id / "cace"
        run_dir.mkdir(parents=True, exist_ok=True)
        named = (project.descriptor.get("analog") or {}).get("pdk")
        pdk = named or "sky130A"
        if named:
            # CACE takes the PDK of the datasheet, whatever the environment says.
            sheet = re.search(r"(?m)^PDK:[ \t]*[\"']?([\w-]+)",
                              datasheet.read_text(encoding="utf-8"))
            if sheet and sheet[1] != named:
                raise SimulationFailed(
                    f"The CACE datasheet says PDK: {sheet[1]}, but analog.pdk of this project is "
                    f"{named}. Set both to the same process node."
                )
        startup = await self._startup_settings(named, run_dir.parent / "init", root, cancel,
                                               on_stage, on_log)
        if cancel.is_set():
            return []
        command = [
            *startup,
            "env",
            f"PDK_ROOT={pdks.pdk_root(pdk, self.runtime)}",
            f"PDK={pdk}",
            "cace",
            datasheet.relative_to(root).as_posix(),
            "--source",
            config.get("source", "schematic"),
            "--run-path",
            run_dir.relative_to(root).as_posix(),
            "--no-progress-bar",
            "--sequential",
        ]
        if config.get("parameter"):
            command += ["--parameter", config["parameter"]]
        await on_stage("characterization", command)
        result = await self.runtime.run(command, root, on_log, cancel)
        if result.cancelled:
            return []
        if result.returncode != 0:
            raise SimulationFailed(
                f"CACE exited with code {result.returncode}; inspect the run log."
            )
        artifacts: list[JobArtifact] = []
        for path in sorted(run_dir.rglob("*")):
            if not path.is_file() or len(artifacts) >= 200:
                continue
            suffix = path.suffix.lower()
            if suffix not in {
                ".yaml",
                ".yml",
                ".json",
                ".csv",
                ".svg",
                ".png",
                ".txt",
                ".log",
                ".md",
                ".data",
                ".spice",
            }:
                continue
            media = {
                ".json": "application/json",
                ".csv": "text/csv",
                ".svg": "image/svg+xml",
                ".png": "image/png",
            }.get(suffix, "text/plain")
            artifacts.append(
                JobArtifact(name=path.name, path=path.relative_to(root).as_posix(), mediaType=media)
            )
        return artifacts

    async def _startup_settings(
        self,
        pdk: str | None,
        folder: Path,
        root: Path,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[str]:
        """Command prefix that gives every ngspice of the run the PDK's start-up settings.

        CACE runs ngspice in a folder of its own for each case, so a .spiceinit beside the deck is
        not found. ngspice also looks in the folder named by SPICE_USERINIT_DIR.
        """
        if pdk is None:
            return []
        profile = pdks.node(pdk)
        if profile is None or profile.analog is None:
            raise SimulationFailed(f"{pdk} has no analog model support in NanoMuck")
        missing = await pdks.missing_analog_files(pdk, self.runtime, schematic=True)
        for label, path in missing.items():
            raise SimulationFailed(f"{profile.title} {label} is missing: {path}. "
                                   f"{pdks.install_hint(profile, label)}")
        if profile.analog.spinit is None:
            return []
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / ".spiceinit"
        copy = ["cp", f"{pdks.pdk_root(pdk, self.runtime)}/{pdk}/{profile.analog.spinit}",
                target.relative_to(root).as_posix()]
        await on_stage("pdk_config", copy)
        result = await self.runtime.run(copy, root, on_log, cancel)
        if result.cancelled:
            return []
        if result.returncode != 0 or not target.is_file():
            raise SimulationFailed(f"Could not load the {pdk} ngspice startup settings")
        # The command starts in the project folder, so $PWD is that folder as the tools see it.
        return ["bash", "-c", 'SPICE_USERINIT_DIR="$PWD/$1" exec "${@:2}"', "cace-startup",
                folder.relative_to(root).as_posix()]
