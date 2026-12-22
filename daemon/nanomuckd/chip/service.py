"""Chip planning service: core port discovery (Yosys), pad LEF loading and file generation."""

from __future__ import annotations

import asyncio
import json
import re
import shlex
from pathlib import Path
from typing import Any

from nanomuckd.blocks import check_sources
from nanomuckd.chip.finishing import (
    FILL_DIR,
    FILL_SCRIPT,
    GENERATOR,
    SEAL_RING_DIR,
    SEAL_RING_FILES,
    SEALRING_SCRIPT,
    empty_abstract,
)
from nanomuckd.chip.lef import LefMacro, parse_lef
from nanomuckd.chip.planner import (
    PAD_CFG_TCL,
    ChipPlan,
    ChipPlanError,
    chip_top_verilog,
    interface_library,
    librelane_config,
    plan_chip,
)
from nanomuckd.constraints import ChipTiming, chip_timing
from nanomuckd.hdl import compiler_options
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import ProcessResult, RuntimeUnavailable, nix_offline_reads

GENERATED_DIR = "chip/generated"
WORK_DIR = Path(".wafersmith") / "chip"
PAD_LEF = "libs.ref/sky130_fd_io/lef/sky130_ef_io.lef"
# Reading the core's ports for a view (the chip planner as it opens, a new SDC file). The limits
# and the NOT_INSTALLED message apply with the offline reads only (runtime/base.py).
CORE_PORTS_TIME_LIMIT = 180.0
CANCEL_MARGIN = 15.0  # starting the runtime, before its own time limit begins
NOT_INSTALLED = ("Yosys is not installed in the runtime, or its tool environment is incomplete. "
                 "Run setup (Setup and health): reading the core's ports never downloads or "
                 "builds tools.")


async def _ignore(_: str) -> None:
    return None


def _script_value(where: str, value: object) -> str:
    """A project value that goes into a Yosys script. A line break would start another command
    (a line beginning with "!" runs in a shell) and ";" would end this one, so both are refused:
    opening a downloaded project must not run anything it chooses."""
    text = str(value)
    if ";" in text or any(ord(char) < 32 or ord(char) == 127 for char in text):
        raise ChipPlanError(f"{where} cannot contain ';', a line break or another control "
                            f"character: {text!r}")
    return text


def _script_word(where: str, value: object) -> str:
    """An option or a parameter value of a Yosys script. Yosys is no shell: in ``'-DSTEP=8'"'"'d3'``
    it takes every quote for a part of the name. What its lexer does not treat specially goes in
    as it is, like a Verilog number."""
    text = _script_value(where, value)
    return text if re.fullmatch(r"[A-Za-z0-9_./+=()'-]+", text) else shlex.quote(text)


class ChipService:
    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects
        self._lef: dict[str, dict[str, LefMacro]] = {}

    async def pad_lef(self, pdk: str) -> dict[str, LefMacro]:
        if pdk != "sky130A":
            raise ChipPlanError("Chip assembly currently supports the sky130A PDK only")
        if pdk not in self._lef:
            root = self.runtime.default_pdk_root().rstrip("/\\")
            separator = "/" if root.startswith("/") else "\\"
            path = separator.join((root, pdk, *PAD_LEF.split("/")))
            text = await self.runtime.read_text(path, limit=4_000_000)
            if not text:
                raise ChipPlanError(f"The sky130_ef_io pad LEF is missing from the runtime: {path}")
            self._lef[pdk] = parse_lef(text)
        return self._lef[pdk]

    async def seal_ring(self, project: ProjectInfo, die: list[float]) -> list[str]:
        """Run the PDK's seal ring generator (Magic) for this die into chip/generated."""
        pdk = project.descriptor["asic"]["pdk"]
        pdk_root = self.runtime.default_pdk_root().rstrip("/\\")
        separator = "/" if pdk_root.startswith("/") else "\\"
        generator = separator.join((pdk_root, pdk, *GENERATOR.split("/")))
        root = Path(project.root)
        work = root / WORK_DIR / "sealring-work"
        target = root / GENERATED_DIR / SEAL_RING_DIR
        work.mkdir(parents=True, exist_ok=True)
        target.mkdir(parents=True, exist_ok=True)
        relative = Path("..", "..", "..", GENERATED_DIR, SEAL_RING_DIR).as_posix()
        lines: list[str] = []

        async def collect(line: str) -> None:
            if len(lines) < 400:
                lines.append(line)

        result = await self.runtime.run(
            ["python3", generator, f"{die[2] - die[0]:.3f}", f"{die[3] - die[1]:.3f}",
             relative, "-outer", "-force"], work, collect, asyncio.Event())
        missing = [name for name in SEAL_RING_FILES if not (target / name).is_file()]
        if result.returncode != 0 or missing:
            raise ChipPlanError("The PDK seal ring generator failed: "
                                + (" ".join(lines[-5:]) or f"missing {missing}"))
        return list(SEAL_RING_FILES)

    async def core_ports(self, project: ProjectInfo, *,
                         read_only: bool = True,
                         without_defines: bool = False) -> dict[str, dict[str, Any]]:
        """Elaborate the core top with Yosys and return its ports (parameters applied).

        ``read_only`` (every view) uses the runtime's read-only run, which with the offline reads
        forbids Nix downloads and builds, and then limits the time. Only a build job, which the
        person starts and can follow, passes False. ``without_defines`` reads the ports as Tiny
        Tapeout's tt_tool.py does on GitHub: interfaces only, and without the project's defines."""
        descriptor = project.descriptor
        design = descriptor["design"]
        root = Path(project.root)
        work = root / WORK_DIR
        work.mkdir(parents=True, exist_ok=True)
        output = work / "core-ports.json"
        output.unlink(missing_ok=True)
        options = " ".join(
            _script_word("design.includeDirs and design.defines", option)
            for option in compiler_options(
                {**design, "defines": {}} if without_defines else design))
        # Blocks are read too, so the core's instances of them elaborate.
        try:
            files = check_sources(project.root, descriptor, "yosys").files
        except ProjectError as error:
            raise ChipPlanError(f"design.sources: {error}") from error
        sources = " ".join(shlex.quote(_script_value("design.sources", path)) for path in files)
        parameters = "".join(
            f" -chparam {_script_value('chip.coreParameters', name)} "
            f"{_script_word(f'chip.coreParameters.{name}', value)}"
            for name, value in ((descriptor.get("chip") or {}).get("coreParameters") or {}).items()
        )
        top = _script_value("design.top", design["top"])
        script = (
            f"read_verilog {'-lib ' if without_defines else ''}-sv {options} {sources}\n"
            f"hierarchy -top {top}{parameters}\n"
            "proc\n"  # the JSON backend rejects modules that still contain processes
            f"write_json {output.relative_to(root).as_posix()}\n"
        )
        script_path = work / "core-ports.ys"
        self.projects._atomic_write(script_path, script)  # noqa: SLF001
        lines: list[str] = []

        async def collect(line: str) -> None:
            if len(lines) < 400:
                lines.append(line)

        command = ["yosys", "-q", "-s", script_path.relative_to(root).as_posix()]
        if read_only:
            result = await self._read_with_yosys(command, root, collect, lines)
        else:
            result = await self.runtime.run(command, root, collect, asyncio.Event())
        if result.returncode != 0 or not output.is_file():
            detail = " ".join(line for line in lines if "ERROR" in line.upper())[-600:]
            raise ChipPlanError(f"Yosys could not elaborate {design['top']}: {detail or 'see log'}")
        modules = json.loads(output.read_text(encoding="utf-8")).get("modules", {})
        top = next((module for name, module in modules.items()
                    if name == design["top"] or name.startswith(f"$paramod\\{design['top']}\\")),
                   None)
        if top is None:
            raise ChipPlanError(f"Yosys output does not contain module {design['top']}")
        return {name: {"direction": port["direction"], "width": len(port["bits"])}
                for name, port in top.get("ports", {}).items()}

    async def _read_with_yosys(self, command: list[str], root: Path, collect,
                               lines: list[str]) -> ProcessResult:
        """Yosys for a view. Without the offline reads it runs as in 0.5.0-beta.1; with them it
        gives up after ``CORE_PORTS_TIME_LIMIT`` and says when its environment is missing."""
        offline = nix_offline_reads()
        cancel = asyncio.Event()
        deadline = (asyncio.get_running_loop().call_later(
            CORE_PORTS_TIME_LIMIT + CANCEL_MARGIN, cancel.set) if offline else None)
        try:
            result = await self.runtime.run_read_only(
                command, root, collect, cancel, CORE_PORTS_TIME_LIMIT)
        except RuntimeUnavailable as error:
            raise ChipPlanError(str(error)) from error
        finally:
            if deadline:
                deadline.cancel()
        if not offline:
            return result
        if cancel.is_set() or result.returncode == 124:
            raise ChipPlanError(
                "Yosys did not finish reading the core's ports within "
                f"{CORE_PORTS_TIME_LIMIT:.0f} s. Check Setup and health, then try again.")
        # A failure Yosys did not report itself may be a tool environment that is not there.
        if (result.returncode != 0 and not any(line.startswith("ERROR") for line in lines)
                and not await self.runtime.tool_version("yosys")):
            said = " ".join(lines[-5:])[-600:] or f"exit code {result.returncode}"
            raise ChipPlanError(f"{NOT_INSTALLED} The runtime said: {said}")
        return result

    async def plan(self, project: ProjectInfo, *,
                   read_only: bool = True) -> tuple[ChipPlan, dict[str, Any]]:
        descriptor = project.descriptor
        if "chip" not in descriptor or "design" not in descriptor or "asic" not in descriptor:
            raise ChipPlanError("Chip assembly needs design, asic and chip sections")
        macros = await self.pad_lef(descriptor["asic"]["pdk"])
        ports = await self.core_ports(project, read_only=read_only)
        clock, sdc = descriptor["asic"]["clock"]["port"], descriptor["asic"].get("sdc")
        plan = plan_chip(descriptor["chip"], descriptor["design"]["top"], ports, macros, clock)
        if plan.top == descriptor["design"]["top"]:
            raise ChipPlanError("The chip top name must differ from the core module name")
        timing = self.timing(project, plan)
        if timing.note:
            plan.warnings.append(timing.note)
        if not plan.clock_port and not (sdc and timing.used):
            plan.warnings.append(f"No input pad carries {clock}, the clock of the design. Choose "
                                 "the clock pin in Chip & pads. Without it no register is timed.")
        return plan, ports

    def timing(self, project: ProjectInfo, plan: ChipPlan) -> ChipTiming:
        """Whether the project's timing file (asic.sdc) is one for the pins of this chip."""
        name = project.descriptor["asic"].get("sdc")
        try:
            text = self.projects._inside_root(  # noqa: SLF001
                project.root, name).read_text(encoding="utf-8", errors="replace") if name else None
        except (ProjectError, OSError):
            text = None  # a missing file stops the build with its own message
        if text is None:
            return ChipTiming(True)
        return chip_timing(name, text, [pad.port for pad in plan.pads if pad.port],
                           bool(plan.clock_port))

    async def generate(self, project: ProjectInfo) -> dict[str, Any]:
        """Write chip_top.v, the interface Liberty and the resolved plan into the project.

        Part of a build job, so Yosys runs as the build's other tools do."""
        plan, ports = await self.plan(project, read_only=False)
        descriptor = project.descriptor
        macros = await self.pad_lef(descriptor["asic"]["pdk"])
        root = Path(project.root)
        generated = root / GENERATED_DIR
        generated.mkdir(parents=True, exist_ok=True)
        files = {
            f"{GENERATED_DIR}/{plan.top}.v": chip_top_verilog(
                plan, descriptor["design"]["top"],
                descriptor["chip"].get("coreParameters") or {}, ports,
            ),
            f"{GENERATED_DIR}/sb_pad_interface.lib": interface_library(plan, macros),
            f"{GENERATED_DIR}/sb_pad_cfg.tcl": PAD_CFG_TCL,
            f"{GENERATED_DIR}/sb_sealring.py": SEALRING_SCRIPT,
            f"{GENERATED_DIR}/sb_fill.py": FILL_SCRIPT,
            f"{GENERATED_DIR}/chip-plan.json": json.dumps(
                {"kind": "wafersmith.chip-plan", "version": 1, "corePorts": ports,
                 **plan.summary()}, indent=2) + "\n",
        }
        for relative, content in files.items():
            self.projects._atomic_write(root / relative, content)  # noqa: SLF001
        if descriptor["chip"].get("metalFill", True):
            relative = f"{GENERATED_DIR}/{FILL_DIR}/{plan.top}_fill_pattern.mag"
            (root / relative).parent.mkdir(parents=True, exist_ok=True)
            self.projects._atomic_write(  # noqa: SLF001
                root / relative, empty_abstract(f"{plan.top}_fill_pattern"))
            files[relative] = ""
        if descriptor["chip"].get("sealRing", True):
            files.update({f"{GENERATED_DIR}/{SEAL_RING_DIR}/{name}": ""
                          for name in await self.seal_ring(project, plan.die)})
        return {
            "plan": plan,
            "timing": self.timing(project, plan),
            "files": list(files),
            "top": plan.top,
            "verilog": f"{GENERATED_DIR}/{plan.top}.v",
            "config": librelane_config(plan, descriptor["chip"], GENERATED_DIR),
        }
