from __future__ import annotations

import asyncio
from time import monotonic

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


# When a project opens, the list of tools and the readiness check ask this in the same moment. Each
# tool is a program that Windows starts, one after the other: on a slow PC 30 starts took 28 s, and
# a run that was started meanwhile waited behind them. Whoever asks later gets a newer answer, for
# example after a tool was installed.
SAME_MOMENT = 2.0


class ToolchainService:
    def __init__(self, runtime: Runtime) -> None:
        self.runtime = runtime
        self._asked: tuple[float, asyncio.Task[ToolchainStatus]] | None = None

    async def status(self) -> ToolchainStatus:
        began, asked = self._asked or (0.0, None)
        if (asked is None or asked.done() or monotonic() - began > SAME_MOMENT
                or asked.get_loop() is not asyncio.get_running_loop()):
            asked = asyncio.create_task(self._status())
            self._asked = monotonic(), asked
        return await asyncio.shield(asked)     # one that goes away does not end it for the other

    async def _status(self) -> ToolchainStatus:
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
