from __future__ import annotations

import asyncio

from nanomuckd.models import RuntimeCheck, RuntimeStatus, ToolchainStatus, ToolProbe
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import ToolAnswer

TOOLS = (
    ("verilator", "Verilator", "digital"),
    ("librelane", "LibreLane (OpenLane 2)", "digital"),
    ("yosys", "Yosys", "digital"),
    ("openroad", "OpenROAD", "digital"),
    ("klayout", "KLayout", "verification"),
    ("magic", "Magic", "analog"),
    ("netgen", "Netgen", "verification"),
    ("xschem", "Xschem", "analog"),
    ("ngspice", "ngspice", "mixed_signal"),
    ("cace", "CACE", "mixed_signal"),
)

OOM_POLICY_FILE = "/etc/systemd/system.conf.d/siliconbench.conf"
SWAP_FILE = "/var/lib/siliconbench/swapfile"

TOOL_SENTENCES = {
    "ready": "{name} is available in the Linux runtime.",
    "off": "{name} is switched off in this project's tools.",
    "missing": "{name} was not found in the Linux runtime.",
    "other_version": "{version} is installed. This project asks for {asked}.",
    "no_answer": "{name} gave no answer. Linux may be busy.",
}


class ToolchainService:
    def __init__(self, runtime: Runtime) -> None:
        self.runtime = runtime

    async def status(self) -> ToolchainStatus:
        runtime_status = await asyncio.to_thread(self.runtime.status)

        async def probe(tool_id: str, name: str, domain: str) -> ToolProbe:
            if runtime_status.status == "available":
                answer = await self.runtime.tool_answer(tool_id)
            else:
                answer = ToolAnswer("no_answer" if runtime_status.status == "unknown"
                                    else "missing")
            return ToolProbe(
                id=tool_id,
                name=name,
                domain=domain,  # type: ignore[arg-type]
                available=answer.state == "ready",
                version=answer.version,
                state=answer.state,
                detail=TOOL_SENTENCES[answer.state].format(
                    name=name, version=answer.version, asked=answer.asked),
            )

        tools = await asyncio.gather(*(probe(*spec) for spec in TOOLS))
        checks = (await self.runtime_checks()
                  if runtime_status.type == "wsl" and runtime_status.status == "available"
                  else [])
        return ToolchainStatus(
            ready=all(tool.available for tool in tools),
            runtime=runtime_status,
            tools=list(tools),
            checks=checks,
        )

    @staticmethod
    def not_checked(reason: str) -> ToolchainStatus:
        """The answer while setup works on the runtime: nothing inside it is started."""
        return ToolchainStatus(
            ready=False,
            runtime=RuntimeStatus(type="wsl", status="not_configured", detail=reason),
            tools=[ToolProbe(id=tool_id, name=name, domain=domain,  # type: ignore[arg-type]
                             available=False, detail=reason) for tool_id, name, domain in TOOLS])

    async def runtime_checks(self) -> list[RuntimeCheck]:
        """Settings the runtime setup applies (runtime/windows/provision-eda.sh) that an
        older installation may lack. Repair in Runtime Setup reruns the setup and adds them."""
        oom = await self.runtime.read_text(OOM_POLICY_FILE) or ""
        swaps = await self.runtime.read_text("/proc/swaps") or ""
        oom_ok = "DefaultOOMPolicy=continue" in oom
        return [
            RuntimeCheck(
                id="oom_policy", label="One out-of-memory tool cannot stop every session",
                ok=oom_ok,
                detail="systemd lets an out-of-memory process fail alone." if oom_ok else
                "With systemd's default policy, one tool killed for lack of memory makes "
                "systemd stop every WSL session (builds included) until the distribution "
                "restarts. Open Runtime Setup and choose Repair to fix it."),
            RuntimeCheck(
                id="swap", label="Extra swap for large builds",
                ok=SWAP_FILE in swaps,
                detail=f"{SWAP_FILE} is active." if SWAP_FILE in swaps else
                f"{SWAP_FILE} is not active (systemd ignores fstab swap under WSL), so a "
                "large build has only WSL's own swap. Open Runtime Setup and choose Repair to "
                "enable it at every start."),
        ]
