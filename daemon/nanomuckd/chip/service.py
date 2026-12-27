"""Chip planning service: core port discovery (Yosys), pad LEF loading and file generation."""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import shlex
from collections.abc import Awaitable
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
    ChipCodeError,
    ChipPlan,
    ChipSetupError,
    PadPlanError,
    chip_top_verilog,
    interface_library,
    librelane_config,
    plan_chip,
)
from nanomuckd.constraints import ChipTiming, chip_timing
from nanomuckd.failures import Reason, flow_reason, sentence
from nanomuckd.hdl import compiler_options, dependencies
from nanomuckd.models import ProjectInfo
from nanomuckd.module_parameters import for_chip
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.runtime import Runtime
from nanomuckd.runtime.base import (
    NoAnswer,
    ProcessResult,
    RuntimeUnavailable,
    nix_offline_reads,
)
from nanomuckd.tool_ready import why_not

GENERATED_DIR = "chip/generated"
WORK_DIR = Path(".wafersmith") / "chip"
PAD_LEF = "libs.ref/sky130_fd_io/lef/sky130_ef_io.lef"
# Reading the core's ports for a view (the chip planner as it opens, a new SDC file). The limits
# and the NOT_INSTALLED message apply with the offline reads only (runtime/base.py).
CORE_PORTS_TIME_LIMIT = 180.0
CANCEL_MARGIN = 15.0  # starting the runtime, before its own time limit begins
NO_YOSYS = ("Yosys is not installed in the runtime, or its tool environment is incomplete. "
            "Run setup (Setup and health)")
NOT_INSTALLED = f"{NO_YOSYS}: reading the core's ports never downloads or builds tools."
# How a shell, wsl.exe and asyncio name a program that the system ended (137, 9, -9), and one that
# broke by itself.
STOPPED = {128 + 9, 9, -9, 128 + 15, 15, -15}
CRASHED = {128 + 6, 6, -6, 128 + 11, 11, -11}
NO_MEMORY = re.compile(r"\bKilled\b|std::bad_alloc|Cannot allocate memory")


async def _ignore(_: str) -> None:
    return None


def _script_value(where: str, value: object) -> str:
    """A project value that goes into a Yosys script. A line break would start another command
    (a line beginning with "!" runs in a shell) and ";" would end this one, so both are refused:
    opening a downloaded project must not run anything it chooses."""
    text = str(value)
    if ";" in text or any(ord(char) < 32 or ord(char) == 127 for char in text):
        raise _setting(where, f"{where} cannot contain ';', a line break or another control "
                              f"character: {text!r}")
    return text


def _setting(where: str, said: str) -> ChipCodeError:
    """A fault of a setting such as "design.top". The form for chip has no parameters."""
    section, _, name = where.partition(".")
    form = section == "design"
    return ChipCodeError(said, Reason(
        said, action="settings.design" if form else None, category="configuration",
        hint=None if form else
        f"It stands in the project file under {section}, {name.partition('.')[0]}."))


def _script_word(where: str, value: object) -> str:
    """An option or a parameter value of a Yosys script. Yosys is no shell: in ``'-DSTEP=8'"'"'d3'``
    it takes every quote for a part of the name. What its lexer does not treat specially goes in
    as it is, like a Verilog number."""
    text = _script_value(where, value)
    return text if re.fullmatch(r"[A-Za-z0-9_./+=()'-]+", text) else shlex.quote(text)


def top_options(given: dict[str, Any], where: str = "chip.coreParameters") -> str:
    """The values of the parameters of the module at the top, for ``hierarchy -top`` in Yosys.
    ``where``: the setting that a refused one is in."""
    return "".join(f" -chparam {_script_value(where, name)} "
                   f"{_script_word(f'{where}.{name}', value)}" for name, value in given.items())


def top_module(modules: dict[str, dict[str, Any]], top: str) -> dict[str, Any] | None:
    """The module at the top in the JSON of Yosys, which marks it. With other values for its
    parameters it can have a made name: ``$paramod\\top\\WIDTH=...`` or ``$paramod$1f2e...\\top``. A
    module that places itself again with another value is there under both."""
    made = re.compile(rf"\$paramod(?:\\{re.escape(top)}\\.*|\$[0-9a-f]+\\{re.escape(top)})", re.S)
    named = [modules[name] for name in sorted(modules, key=lambda name: name != top)
             if name == top or made.fullmatch(name)]
    return next((body for body in named
                 if "1" in str((body.get("attributes") or {}).get("top", ""))),
                named[0] if named else None)


class ChipService:
    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects
        self._lef: dict[str, dict[str, LefMacro]] = {}

    async def pad_lef(self, pdk: str) -> dict[str, LefMacro]:
        if pdk != "sky130A":
            raise PadPlanError(f"This plan has the pads of sky130A, and the project uses {pdk}. "
                               "Choose sky130A in Project settings, or press Remove chip plan in "
                               "Chip & pads.")
        if pdk not in self._lef:
            root = self.runtime.default_pdk_root().rstrip("/\\")
            separator = "/" if root.startswith("/") else "\\"
            path = separator.join((root, pdk, *PAD_LEF.split("/")))
            text = await self.runtime.read_text(path, limit=4_000_000)
            # No text can also mean that Linux gave no answer. Whether the file is there is certain.
            if not text and await self._answer(self.runtime.path_is_file(path)):
                text = await self.runtime.read_text(path, limit=4_000_000)
                if not text:
                    raise ChipSetupError(str(NoAnswer()), "runtime", silent=True)
            if not text:
                raise ChipSetupError(
                    f"The file of the sky130_ef_io pads is not in the runtime: {path}. "
                    "Run setup (Setup and health), then try again.", "pdk")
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
            lines.append(line)
            del lines[:-400]  # what stopped it stands in its last lines

        result = await self._answer(self.runtime.run(
            ["python3", generator, f"{die[2] - die[0]:.3f}", f"{die[3] - die[1]:.3f}",
             relative, "-outer", "-force"], work, collect, asyncio.Event()))
        missing = [name for name in SEAL_RING_FILES if not (target / name).is_file()]
        if result.returncode != 0 or missing:
            raise ChipSetupError("The PDK seal ring generator failed: "
                                 + (" ".join(lines[-5:]) or f"missing {missing}"), "runtime")
        return list(SEAL_RING_FILES)

    @staticmethod
    async def _answer(run: Awaitable[ProcessResult]) -> ProcessResult:
        try:
            return await run
        except RuntimeUnavailable as error:
            raise ChipSetupError(str(error), "runtime", isinstance(error, NoAnswer)) from error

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
            raise _setting("design.sources", f"design.sources: {error}") from error
        sources = " ".join(shlex.quote(_script_value("design.sources", path)) for path in files)
        parameters = top_options(for_chip(descriptor))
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
            lines.append(line)
            del lines[:-400]  # it stops at an error, so that is one of its last lines

        command = ["yosys", "-q", "-s", script_path.relative_to(root).as_posix()]
        if read_only:
            result = await self._read_with_yosys(command, root, collect, lines, design["top"])
        else:
            result = await self._answer(self.runtime.run(command, root, collect, asyncio.Event()))
            self._finished(result, lines, design["top"])
            await self._installed(result, lines, f"{NO_YOSYS}, then build again.")
        if result.returncode != 0 or not output.is_file():
            ended = f"Yosys could not elaborate {design['top']}"
            names = set(files)
            with contextlib.suppress(ProjectError, OSError):  # a mistake can stand in a header
                names, _missing = dependencies(project, self.projects, files)
            found = flow_reason(lines, names)
            said = " ".join(lines[-5:])[-600:] or f"exit code {result.returncode}"
            why = found[0] if found else Reason(f"{ended}: {said}")
            raise ChipCodeError(sentence(why, ended) if found else why.message, why)
        modules = json.loads(output.read_text(encoding="utf-8")).get("modules", {})
        top = top_module(modules, design["top"])
        if top is None:
            raise _setting("design.top",
                           f"Yosys output does not contain module {design['top']}")
        return {name: {"direction": port["direction"], "width": len(port["bits"])}
                for name, port in top.get("ports", {}).items()}

    async def _read_with_yosys(self, command: list[str], root: Path, collect,
                               lines: list[str], top: str) -> ProcessResult:
        """Yosys for a view. Without the offline reads it runs as in 0.5.0-beta.1; with them it
        gives up after ``CORE_PORTS_TIME_LIMIT`` and says when its environment is missing."""
        offline = nix_offline_reads()
        cancel = asyncio.Event()
        deadline = (asyncio.get_running_loop().call_later(
            CORE_PORTS_TIME_LIMIT + CANCEL_MARGIN, cancel.set) if offline else None)
        try:
            result = await self._answer(self.runtime.run_read_only(
                command, root, collect, cancel, CORE_PORTS_TIME_LIMIT))
        finally:
            if deadline:
                deadline.cancel()
        if offline and (cancel.is_set() or result.returncode == 124):
            raise ChipSetupError(
                "Yosys did not finish reading the core's ports within "
                f"{CORE_PORTS_TIME_LIMIT:.0f} s. Check Setup and health, then try again.",
                "runtime")
        self._finished(result, lines, top)
        if offline:
            await self._installed(result, lines, NOT_INSTALLED)
        return result

    @staticmethod
    def _finished(result: ProcessResult, lines: list[str], top: str) -> None:
        """Raises when Yosys was stopped or crashed: then it has not judged the code, and it is not
        missing either. A mistake that it named before still counts."""
        if result.returncode == 0 or any("ERROR:" in line for line in lines):
            return
        if result.returncode in STOPPED or any(map(NO_MEMORY.search, lines)):
            raise ChipSetupError(
                "The system stopped Yosys before it was done, often because the memory was full. "
                "Close other programs, then try again. If that does not help, look at Setup and "
                "health.", "runtime")
        if result.returncode in CRASHED:
            raise ChipSetupError(
                f"Yosys crashed while it read {top} (exit code {result.returncode}). It found no "
                "mistake in the Verilog before that. Try again. If it crashes again, look at "
                "Setup and health, or take back the last change of the Verilog.", "runtime")

    async def _installed(self, result: ProcessResult, lines: list[str], missing: str) -> None:
        """A failure Yosys did not report itself may be a tool environment that is not there."""
        if result.returncode == 0 or any("ERROR:" in line for line in lines):
            return
        answer = await self.runtime.tool_answer("yosys")
        if answer.state not in ("missing", "no_answer"):
            return
        said = " ".join(lines[-5:])[-600:] or f"exit code {result.returncode}"
        if answer.state == "missing":
            raise ChipSetupError(f"{missing} The runtime said: {said}", "missing_dependency")
        raise ChipSetupError(
            f"{why_not(self.runtime, 'yosys', answer)} If this comes again, look at Setup and "
            f"health. The runtime said: {said}", "runtime")

    async def plan(self, project: ProjectInfo, *,
                   read_only: bool = True) -> tuple[ChipPlan, dict[str, Any]]:
        descriptor = project.descriptor
        if "chip" not in descriptor or "design" not in descriptor or "asic" not in descriptor:
            raise PadPlanError("Chip assembly needs design, asic and chip sections")
        macros = await self.pad_lef(descriptor["asic"]["pdk"])
        ports = await self.core_ports(project, read_only=read_only)
        clock, sdc = descriptor["asic"]["clock"]["port"], descriptor["asic"].get("sdc")
        plan = plan_chip(descriptor["chip"], descriptor["design"]["top"], ports, macros, clock)
        if plan.top == descriptor["design"]["top"]:
            raise PadPlanError("The chip top name must differ from the core module name")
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
                for_chip(descriptor), ports,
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
