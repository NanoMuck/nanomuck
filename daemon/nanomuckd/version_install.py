"""Explicit apt package versions from configured repositories, not arbitrary installers."""

import asyncio
import hashlib
import json
import re
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.design_suite import binding_path
from nanomuckd.models import JobArtifact, ToolStatus
from nanomuckd.projects import ProjectError

PACKAGES = {
    "iverilog": "iverilog",
    "gtkwave": "gtkwave",
    "sta": "opensta",
    "ngspice": "ngspice",
    "yosys": "yosys",
    "verilator": "verilator",
    "klayout": "klayout",
    "magic": "magic",
}


class InstallRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    tool: str
    version: str = Field(pattern=r"^[0-9][A-Za-z0-9.+:~_-]{0,159}$")
    approved: bool = False
    expectedPlanSha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class VersionQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    descriptorPath: str
    tool: str


async def repository_versions(runtime, project, tool, cancel):
    if tool not in PACKAGES:
        raise ProjectError(
            "No supported repository installer for this tool; use a verified external binding"
        )
    if runtime.status().type not in {"wsl", "linux"}:
        raise ProjectError("Repository discovery requires an apt Linux/WSL runtime")
    package = PACKAGES[tool]
    output = await capture(runtime, ["apt-cache", "madison", package], Path(project.root), cancel)
    versions = []
    for line in output.splitlines():
        columns = [column.strip() for column in line.split("|")]
        if (
            len(columns) == 3
            and columns[0] == package
            and columns[2].endswith(" Packages")
            and re.fullmatch(r"[0-9][A-Za-z0-9.+:~_-]{0,159}", columns[1])
        ):
            if columns[1] not in versions:
                versions.append(columns[1])
    return {
        "tool": tool,
        "package": package,
        "versions": versions,
        "repositoryOutput": output,
        "warning": (
            "Configured repository cache only. No repositories added or refreshed; "
            "availability is not compatibility."
        ),
    }


async def capture(runtime, command, root, cancel):
    lines = []
    total, overflow = 0, False

    async def output(line):
        nonlocal total, overflow
        total += len(line.encode(errors="replace")) + 1
        if total > 65536 or len(line.encode(errors="replace")) > 4096:
            overflow = True
        elif not overflow:
            lines.append(line)

    result = await runtime.run(command, root, output, cancel)
    if result.cancelled or result.returncode:
        raise ProjectError("Package plan failed; check apt repositories and version availability")
    if overflow:
        raise ProjectError("Package plan is too large to review; no install attempted")
    return "\n".join(lines)


async def plan(runtime, project, request, cancel):
    discovered = await repository_versions(runtime, project, request.tool, cancel)
    package = discovered["package"]
    root = Path(project.root)
    available, versions = discovered["repositoryOutput"], discovered["versions"]
    if request.version not in versions:
        raise ProjectError(
            "Exact package version is not in configured repositories; no install attempted"
        )
    target = f"{package}={request.version}"
    simulation = await capture(
        runtime,
        [
            "apt-get",
            "-o",
            "APT::Get::AllowUnauthenticated=false",
            "-o",
            "Acquire::AllowInsecureRepositories=false",
            "--simulate",
            "install",
            "--no-remove",
            "--no-install-recommends",
            "--",
            target,
        ],
        root,
        cancel,
    )
    if any(value in simulation.lower() for value in ["downgraded", "remv "]):
        raise ProjectError("Downgrade/removal plans are unsupported; no install attempted")
    command = [
        "sudo",
        "-n",
        "apt-get",
        "-o",
        "APT::Get::AllowUnauthenticated=false",
        "-o",
        "Acquire::AllowInsecureRepositories=false",
        "install",
        "--no-remove",
        "--no-install-recommends",
        "--assume-yes",
        "--",
        target,
    ]
    fingerprint = hashlib.sha256(json.dumps([command, available, simulation]).encode()).hexdigest()
    return {
        "tool": request.tool,
        "package": target,
        "command": command,
        "sha256": fingerprint,
        "repositoryVersions": available,
        "packageChanges": simulation,
        "warning": "Review dependencies. This modifies the shared runtime, not just this project. "
        "Requires existing sudo permission; apt authentication stays enabled. "
        "Not a compatibility guarantee. No PDK or LibreLane bundle changes.",
    }


class VersionInstallAdapter:
    def __init__(self, runtime, projects, request=None):
        self.runtime, self.projects, self.request = runtime, projects, request

    async def probe(self):
        version = await self.runtime.tool_version("apt-get")
        return ToolStatus(
            name="apt-get",
            available=bool(version),
            version=version,
            detail="apt-get is ready." if version else "apt-get is unavailable",
        )

    async def run(self, job, project, cancel, on_stage, on_log):
        if not self.request or not self.request.approved:
            raise ProjectError("Explicit package installation approval is required")
        preview = await plan(self.runtime, project, self.request, cancel)
        if self.request.expectedPlanSha256 != preview["sha256"]:
            raise ProjectError("Installation plan changed; preview and approve a new plan")
        directory = Path(project.root) / ".wafersmith" / "runs" / job.id
        directory.mkdir(parents=True, exist_ok=True)
        self.projects._atomic_write(directory / "install-plan.json", json.dumps(preview, indent=2))
        await on_stage("run", preview["command"])
        if cancel.is_set():
            return []
        generation = binding_path(project.root).parent.parent / "runtime-generation.json"
        generation.parent.mkdir(parents=True, exist_ok=True)
        self.projects._atomic_write(
            generation,
            json.dumps({"generation": uuid4().hex, "package": preview["package"], "jobId": job.id}),
        )
        # Once apt starts, do not terminate dpkg mid-transaction. The API refuses cancellation.
        result = await self.runtime.run(
            preview["command"], Path(project.root), on_log, asyncio.Event()
        )
        if result.cancelled:
            return []
        if result.returncode:
            raise SimulationFailed(
                "Package installation failed; inspect logs. No permissions were bypassed."
            )
        return [
            JobArtifact(
                name="install-plan.json",
                path=(directory / "install-plan.json").relative_to(project.root).as_posix(),
                mediaType="application/json",
            )
        ]
