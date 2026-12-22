"""Explicit gate-netlist timing analysis; never a tapeout certification."""

import hashlib
import json
import re
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import JobArtifact, ToolStatus
from nanomuckd.projects import ProjectError


class StaRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    netlist: str
    liberty: list[str] = Field(min_length=1, max_length=16)
    sdc: str
    spef: str | None = None
    top: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_$]*$", max_length=160)
    trustedInputs: bool = False


def tcl_path(value):
    if any(char in value for char in "{}\r\n\\"):
        raise ProjectError("Unsupported Tcl input path; use forward slashes without braces")
    return "{" + value + "}"


class OpenStaAdapter:
    def __init__(self, runtime, projects, request=None):
        self.runtime, self.projects, self.request = runtime, projects, request

    async def probe(self):
        version = await self.runtime.tool_version("sta")
        return ToolStatus(
            name="sta",
            available=bool(version),
            version=version,
            detail="OpenSTA is ready." if version else "Install/bind OpenSTA (sta).",
        )

    async def run(self, job, project, cancel, on_stage, on_log):
        request = self.request
        if not request or not request.trustedInputs:
            raise ProjectError("Approve trusted inputs: SDC executes Tcl in the runtime")
        root = Path(project.root)
        names = [request.netlist, *request.liberty, request.sdc]
        if request.spef:
            names.append(request.spef)
        snapshots = {}
        for name in names:
            tcl_path(name)
            path = self.projects._inside_root(project.root, name)
            if not path.is_file():
                raise ProjectError(f"Timing input is missing: {name}")
            snapshots[name] = hashlib.sha256(path.read_bytes()).hexdigest()
        directory = root / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        commands = [
            *(f"read_liberty {tcl_path(name)}" for name in request.liberty),
            f"read_verilog {tcl_path(request.netlist)}",
            f"link_design {{{request.top}}}",
            f"read_sdc {tcl_path(request.sdc)}",
        ]
        if request.spef:
            commands.append(f"read_spef {tcl_path(request.spef)}")
        commands += [
            "check_setup",
            "report_checks -path_delay min_max",
            "report_check_types -violators",
            "report_worst_slack -max",
            "report_worst_slack -min",
        ]
        script = (
            "if {[catch {\n"
            + "\n".join(commands)
            + (
                '\n} sb_error]} {puts stderr "SB_STA_FAILED:$sb_error"; exit 1}\n'
                "puts SB_STA_COMPLETE\nexit\n"
            )
        )
        self.projects._atomic_write(directory / "timing.tcl", script)
        self.projects._atomic_write(
            directory / "inputs.json",
            json.dumps(
                {
                    "request": request.model_dump(),
                    "sha256": snapshots,
                    "parasiticsIncluded": bool(request.spef),
                    "readyForTapeout": False,
                },
                indent=2,
            ),
        )
        lines = []

        async def output(line):
            lines.append(line)
            await on_log(line)

        command = ["sta", "-exit", (directory / "timing.tcl").relative_to(root).as_posix()]
        await on_stage("run", command)
        result = await self.runtime.run(command, root, output, cancel)
        self.projects._atomic_write(directory / "timing.rpt", "\n".join(lines) + "\n")
        if result.cancelled:
            return []
        if (
            result.returncode
            or "SB_STA_COMPLETE" not in lines
            or any(re.match(r"\s*(Error:|SB_STA_FAILED:)", line) for line in lines)
        ):
            raise SimulationFailed("OpenSTA failed; inspect timing.rpt and input settings")
        for name, fingerprint in snapshots.items():
            if (
                hashlib.sha256(
                    self.projects._inside_root(project.root, name).read_bytes()
                ).hexdigest()
                != fingerprint
            ):
                raise SimulationFailed("Timing inputs changed during analysis; rerun")
        return [
            JobArtifact(
                name=name,
                path=(directory / name).relative_to(root).as_posix(),
                mediaType="application/json" if name.endswith("json") else "text/plain",
            )
            for name in ["timing.rpt", "inputs.json", "timing.tcl"]
        ]
