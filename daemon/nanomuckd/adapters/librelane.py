from __future__ import annotations

import asyncio
import hashlib
import json
import math
import re
import shutil
import xml.etree.ElementTree as ET
from collections import Counter, deque
from collections.abc import Awaitable, Callable
from contextlib import suppress
from contextvars import ContextVar
from dataclasses import replace
from pathlib import Path
from typing import Any

from nanomuckd import (
    blocks,
    build_evidence,
    cdc,
    chip_size,
    module_parameters,
    pdks,
    timing_file,
    wire_report,
)
from nanomuckd.build_resources import apply_cpu_limits
from nanomuckd.chip import magic_review, ring_proof
from nanomuckd.chip.drc_scope import (
    Box,
    Footprint,
    bucket_of,
    bucket_of_box,
    centre,
    die_size,
    generated_metal_near,
    klayout_markers,
    magic_boxes,
    magic_overlap_boxes,
    misoriented_pads,
    pad_footprints,
)
from nanomuckd.chip.electrical import split_pins, violators
from nanomuckd.chip.finishing import (
    FILL_DIR,
    FILL_MERGE_SCRIPT,
    FOUNDRY_DECK,
    SEAL_RING_DIR,
    SEAL_RING_FILES,
    fill_findings_text,
    filler_at,
)
from nanomuckd.chip.lef import LefMacro
from nanomuckd.chip.magic_log import scan_magic_logs
from nanomuckd.chip.planner import (
    ChipCodeError,
    ChipPlanError,
    ChipSetupError,
    PadPlanError,
)
from nanomuckd.chip.service import GENERATED_DIR, ChipService
from nanomuckd.chip.startup import SCENARIOS, parse_startup, startup_testbench
from nanomuckd.constraints import unused_timing
from nanomuckd.earlier_name import scratch_directory
from nanomuckd.failures import MORE_ROOM, Reason, sentence
from nanomuckd.flows import FlowAdapter, FlowFailed, cannot_start
from nanomuckd.flows.base import now_line
from nanomuckd.hdl import beside_folders, dependencies, used_unlisted
from nanomuckd.librelane_vars import LibreLaneCatalogue, OverrideError, resolve_overrides
from nanomuckd.models import (
    BuildCheck,
    BuildEvidence,
    FlowAdapterStatus,
    FlowMetrics,
    Job,
    JobArtifact,
    ProjectInfo,
)
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import ProcessResult, Runtime, RuntimeUnavailable
from nanomuckd.runtime.base import NoAnswer, stops_with_run
from nanomuckd.targets import tinytapeout, wafer_space
from nanomuckd.tool_ready import tool_status

CLOCKS, STARTS = "Clock domains and resets (structural CDC)", "Start values without a reset"
MEASURE_TRIES = 3  # of the KLayout measurement in _review_magic
CUT_OFF = ("[nanomuck] Stopped during the last checks. The files of the layout are in the project, "
           "but nothing says that they are good. Build again for a checked result.")
NOT_ENDED = "The build was stopped before this check had ended. The next build does it again."

# The Stop of the build that runs in this task, for the tools of its last checks. A check of a build
# that ended long ago runs in another task and has none.
_stop: ContextVar[asyncio.Event | None] = ContextVar("stop of this build", default=None)


def _stop_signal() -> asyncio.Event:
    return _stop.get() or asyncio.Event()

# Brings a finished run from its Linux scratch folder to the project. LibreLane 3.1 leaves links
# between a run's files, which Windows cannot open, so a link to a file of the run becomes a copy.
COPY_RUN_BACK = """
[ -d "$1" ] || exit 3
run="$(cd "$1" && pwd -P)" || exit 1
find "$run" -type l -print0 | while IFS= read -r -d '' link; do
  target="$(readlink -f -- "$link")" || continue
  case "$target" in "$run"/*) ;; *) continue ;; esac
  [ -f "$target" ] && cp --remove-destination -p -- "$target" "$link"
done
cp -a "$run" runs/
"""
NOTHING_TO_COPY = 3  # LibreLane was stopped before it made its run folder
COPY_AFTER_STOP = 600.0  # seconds that a stopped build may take to bring its steps to the project
STAGES = [
    ("lint", "RTL & lint"),
    ("synthesis", "Synthesis"),
    ("floorplan", "Floorplan"),
    ("pdn", "Power network"),
    ("placement", "Placement"),
    ("cts", "Clock tree"),
    ("routing", "Routing"),
    ("sta", "Timing analysis"),
    ("drc_lvs", "DRC & LVS"),
    ("gds", "GDSII"),
]


async def _ignore_line(_: str) -> None:
    return None


def _chip_stopped(error: ChipPlanError) -> FlowFailed:
    """The failed build for what stopped it before its first step, each kind at its own place. A
    kind that is not here goes on as it is: then no stage and no button claims it."""
    if isinstance(error, PadPlanError):  # the floorplan makes the pad ring
        said = f"Chip plan: {error}"
        return FlowFailed(said, stage="floorplan", category="configuration",
                          reason=Reason(said, action="tools.chip"))
    if isinstance(error, ChipCodeError):
        return FlowFailed(str(error), stage="lint", category="runtime", reason=error.reason)
    if isinstance(error, ChipSetupError):  # neither the code nor the plan was looked at
        said = str(error)
        if error.silent:
            return FlowFailed(said, category=error.category, reason=Reason(said))
        if "Setup and health" not in said:
            said = f"{said.rstrip('. ')}. Check Setup and health, then build again."
        return FlowFailed(said, category=error.category,
                          reason=Reason(said, action="tools.readiness"))
    raise error


def too_full(run: Path, tiles: str | None, kind: str = "tile", last: bool = False) -> str | None:
    """Plain words for a placement that failed because the gates do not fit, or None.

    GPL-0301 is OpenROAD's "more cells than room". DPL-0036 only says that placing failed, so it
    counts as too full only when the run, or the placer itself, reported at least 80 % use.
    ``last``: no larger tile helps.
    """
    errors = chip_size.errors_of(run)
    overfull = chip_size.TOO_MANY in errors
    if not overfull and chip_size.NO_PLACE not in errors:
        return None
    room = f"its {tiles} {kind}" if tiles else "the chip area"
    larger = ("Make the design smaller." if tiles and last else
              f"Choose a larger {kind}, or make the design smaller." if tiles else
              "Give it more area, or make the design smaller.")
    many = f"The design is too full for {room}: not all gates could be placed."
    if not overfull and (fill := chip_size.fill_of(run)):   # the placer also counts other things
        return f"{many} {fill.told()} {larger}" if fill.full else None
    used = re.findall(r"\[GPL-0301\] Utilization\s+([\d.]+)\s*%", errors)
    for log in [] if used else sorted(run.glob("*-openroad-globalplacement*/*.log")):
        used += re.findall(r"\[INFO GPL-0019\] Utilization:\s+([\d.]+)\s*%",
                           log.read_text(encoding="utf-8", errors="replace"))
    if not used or (not overfull and float(used[-1]) < 80):
        return None
    problem = (f"The design does not fit in {room}: its gates need" if overfull
               else f"{many} They need")
    return f"{problem} about {float(used[-1]):.0f} % of the room. {larger}"


def _overlap_boxes(feedback: Path) -> list[tuple[str, Box]]:
    """The illegal overlaps of an extraction step. Without the size of Magic's unit
    (cif_scale.txt) their places are not known: ValueError, unless there are none."""
    try:
        scale = float((feedback.parent / "cif_scale.txt").read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        if magic_overlap_boxes(feedback, 1.0):
            raise ValueError("cif_scale.txt is missing, so the places are not known") from None
        return []
    return magic_overlap_boxes(feedback, scale)


def _layout_files(run: Path) -> list[Path]:
    """What a later check of the pad ring reads: the final layout, its DEF, and the layout
    before metal fill."""
    sealed = build_evidence._latest_step(run, "klayout-sealring")  # noqa: SLF001
    return [*sorted((run / "final" / "gds").glob("*.gds")),
            *sorted((run / "final" / "def").glob("*.def")),
            *(sorted(sealed.glob("*.gds")) if sealed else [])]


def _layout_digests(run: Path) -> dict[str, str]:
    digests = {}
    for path in _layout_files(run):
        with path.open("rb") as handle:
            digests[path.relative_to(run).as_posix()] = hashlib.file_digest(
                handle, "sha256").hexdigest()
    return digests


def _changed_layout(run: Path, recorded: dict[str, str] | None) -> str | None:
    """A layout file that is no longer the one this build made. Its other checks (LVS, KLayout
    DRC, metal fill) belong to the build's layout, so a changed one cannot be accepted."""
    if recorded:
        now = _layout_digests(run)
        return next((name for name, digest in recorded.items() if now.get(name) != digest), None)
    # A build before 0.5.0-rc.5 kept no digests: all its final files are of one moment.
    metrics = run / "final" / "metrics.json"
    if not metrics.is_file():
        return None
    made = metrics.stat().st_mtime
    return next((path.relative_to(run).as_posix() for path in _layout_files(run)
                 if path.stat().st_mtime > made + 600), None)


class LibreLaneAdapter(FlowAdapter):
    id = "librelane"
    name = "LibreLane Classic"

    def __init__(
        self,
        runtime: Runtime,
        projects: ProjectService,
        catalogue: LibreLaneCatalogue | None = None,
        chip: ChipService | None = None,
    ) -> None:
        self.runtime = runtime
        self.projects = projects
        self.catalogue = catalogue or LibreLaneCatalogue(runtime, projects)
        self.chip = chip or ChipService(runtime, projects)

    async def _pdk_ready(self, root: str, pdk: str, scl: str) -> bool:
        base = root.rstrip("/\\")
        separator = "/" if base.startswith("/") else "\\"
        pdk_dir = separator.join((base, pdk))
        config_candidates = (
            separator.join((pdk_dir, "libs.tech", "librelane", "config.tcl")),
            separator.join((pdk_dir, "libs.tech", "openlane", "config.tcl")),
        )
        config_ready = await self.runtime.path_is_file(
            config_candidates[0]
        ) or await self.runtime.path_is_file(config_candidates[1])
        return config_ready and await self.runtime.path_is_dir(
            separator.join((pdk_dir, "libs.ref", scl))
        )

    async def probe(self, pdk: str, scl: str) -> FlowAdapterStatus:
        tool = await tool_status(self.runtime, "librelane", "")
        version, state = tool.version if tool.available else None, tool.state
        root = pdks.pdk_root(pdk, self.runtime)
        profile = pdks.node(pdk)
        own = profile.toolchain if profile else None
        pdk_ready, silent = False, None
        if state != "no_answer":
            try:
                pdk_ready = await self._pdk_ready(root, pdk, scl)
                if own and pdk_ready:  # both the PDK and the LibreLane that builds with it
                    pdk_ready = await pdks.own_toolchain_ready(profile, self.runtime)
            except NoAnswer as error:
                pdk_ready, silent = False, str(error)
        if not version:
            detail = tool.detail
        elif own and scl not in profile.scls:
            own = None  # nothing the build downloads would bring this library
            state, detail = "missing", f"{profile.title} has no cell library {scl}."
        elif silent:
            own, state, detail = None, "no_answer", silent
        elif own:
            version = own.librelane
            detail = (f"{profile.title} builds with its own LibreLane {own.librelane}"
                      + (", which is ready." if pdk_ready else
                         f". The first build downloads it and the PDK ({own.download})."))
        elif not pdk_ready:
            state = "missing"
            detail = f"LibreLane is ready, but {pdk}/{scl} was not found under {root}."
        else:
            detail = f"LibreLane and {pdk}/{scl} are ready."
        return FlowAdapterStatus(
            id=self.id,
            name=self.name,
            available=bool(version and (pdk_ready or own)),
            toolAvailable=version is not None,
            pdkAvailable=pdk_ready,
            version=version,
            state=state,
            detail=detail,
            pdk=pdk,
            scl=scl,
            pdkRoot=root,
        )

    @staticmethod
    def input_project(project: ProjectInfo) -> ProjectInfo:
        """Return the project view whose root holds the design inputs."""
        if not project.inputRoot:
            return project
        return ProjectInfo(
            root=project.inputRoot,
            descriptorPath=project.descriptorPath,
            descriptor=project.descriptor,
        )

    def input_files(self, project: ProjectInfo) -> set[str]:
        """Project-relative files copied into each LibreLane design directory."""
        descriptor = project.descriptor
        inputs, missing = dependencies(project, self.projects, descriptor["design"]["sources"])
        if missing:
            from nanomuckd.interop import not_there  # it needs the adapters, too

            raise FlowFailed(
                f"{' '.join(not_there(project, one) for one in sorted(missing))} "
                "(Unresolved HDL dependencies)", category="configuration")
        if descriptor["asic"].get("sdc"):
            inputs.add(descriptor["asic"]["sdc"])
        inputs.update(self.resolved_overrides(project)[1])
        if wafer_space.target_of(descriptor):
            try:
                inputs.update(wafer_space.block_files(descriptor))
            except wafer_space.TargetError as error:
                raise FlowFailed(f"wafer.space target: {error}",
                                 category="configuration") from error
        if "chip" in descriptor:
            top = descriptor["chip"].get("top", "chip_top")
            inputs.update({f"{GENERATED_DIR}/{top}.v", f"{GENERATED_DIR}/sb_pad_interface.lib",
                           f"{GENERATED_DIR}/sb_pad_cfg.tcl"})
            if descriptor["chip"].get("sealRing", True):
                inputs.add(f"{GENERATED_DIR}/sb_sealring.py")
                inputs.update(f"{GENERATED_DIR}/{SEAL_RING_DIR}/{name}"
                              for name in SEAL_RING_FILES)
            if descriptor["chip"].get("metalFill", True):
                inputs.add(f"{GENERATED_DIR}/sb_fill.py")
                inputs.add(f"{GENERATED_DIR}/{FILL_DIR}/{top}_fill_pattern.mag")
        return inputs

    def flow_name(self, project: ProjectInfo) -> str:
        """LibreLane Chip flow (pad ring, seal ring, fill) for a chip plan or a whole-chip
        target (wafer.space)."""
        descriptor = project.descriptor
        return ("Chip" if "chip" in descriptor or wafer_space.target_of(descriptor)
                else "Classic")

    def resolved_overrides(self, project: ProjectInfo) -> tuple[dict, list[str]]:
        """User-owned LibreLane variables, type-checked against the cached catalogue."""
        overrides = project.descriptor["asic"].get("overrides") or {}
        if not overrides:
            return {}, []
        try:
            return resolve_overrides(
                overrides, self.catalogue.cached(), self.flow_name(project),
                self.projects, project.root,
            )
        except OverrideError as error:
            raise FlowFailed(str(error), category="configuration") from error

    VERSIONED_TOOLS = ("yosys", "openroad", "klayout", "magic", "netgen")
    # What ll-run.sh prints before a build in a node's own toolchain.
    OWN_TOOL_LINE = re.compile(
        r"^\[(?:nanomuck|wafersmith)\] tool (yosys|openroad|klayout|magic|netgen|pdk): (\S.*)$")

    async def _record_tool_versions(self, job: Job, pdk: str, own_tools: bool = False) -> None:
        """The exact versions of the tools and the PDK this run used, saved with the job so a
        result reopened months later still says what produced it. Best effort: a tool that
        does not answer is simply not listed (never guessed). A node with its own toolchain
        does not use these tools: its build prints the ones it uses (OWN_TOOL_LINE). The same
        goes for a target with tools of its own (``own_tools``)."""
        if own_tools:
            return
        profile = pdks.node(pdk)
        if profile is not None and profile.toolchain is not None:
            job.toolVersions["librelane"] = profile.toolchain.label
            return
        versions = await asyncio.gather(
            *(self.runtime.tool_version(tool) for tool in self.VERSIONED_TOOLS),
            return_exceptions=True)
        for tool, version in zip(self.VERSIONED_TOOLS, versions, strict=True):
            if isinstance(version, str) and version:
                job.toolVersions.setdefault(tool, version)
        if profile is None or profile.librelane_pin is None:
            return
        try:
            installed = await pdks.installation(profile, self.runtime)
        except (OSError, ValueError, KeyError):
            return
        commits = installed.get("sourceCommits") or []
        if commits:
            match = ("matches the LibreLane pin" if installed.get("pinMatches")
                     else f"differs from the pin {profile.librelane_pin[:12]}")
            job.toolVersions.setdefault(
                "pdk", f"{pdk} open_pdks {', '.join(c[:12] for c in commits)} ({match})")

    @stops_with_run
    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, str], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> None:
        _stop.set(cancel)
        descriptor = project.descriptor
        asic = descriptor["asic"]
        ws_target = wafer_space.target_of(descriptor)
        status = await self.probe(asic["pdk"], asic["scl"])
        # A wafer.space build brings its own LibreLane and PDK root; it needs the runtime only.
        if not status.available and not (ws_target is not None and status.toolAvailable):
            raise cannot_start(status)

        await self._record_tool_versions(job, asic["pdk"], own_tools=ws_target is not None)
        root = Path(project.root)
        job_dir = root / ".wafersmith" / "runs" / job.id
        design_dir = job_dir / "design"
        input_project = self.input_project(project)
        if asic.get("overrides"):
            await self.catalogue.get(input_project.root)
            if self.catalogue.cached() is None:
                raise FlowFailed(
                    self.catalogue.last_error or "LibreLane catalogue unavailable",
                    category="configuration",
                )
        overrides, _ = self.resolved_overrides(input_project)
        block_name = descriptor.get("block")
        try:
            blocks.check_assembly(descriptor)
        except blocks.BlockError as error:
            raise FlowFailed(str(error), category="configuration") from error
        chip = None
        if "chip" in descriptor:
            for stage in job.stages:
                if stage.id == "floorplan":
                    stage.label = "Pad ring & floorplan"
            await on_log("[nanomuck] Making the pad ring from the chip plan")
            try:
                chip = await self.chip.generate(input_project)
            except ChipPlanError as error:
                raise _chip_stopped(error) from error
            await on_stage("lint", "The pad ring top is made from the chip plan")
            for warning in chip["plan"].warnings:
                await on_log(f"[nanomuck] chip plan: {warning}")
        tt_target = tinytapeout.target_of(descriptor)
        if tt_target is not None:
            await on_stage("lint", "Checking the Tiny Tapeout tile interface")
            try:
                tinytapeout.manifest(verify=True, shuttle=tinytapeout.shuttle_of(descriptor))
                ports = await self.chip.core_ports(input_project, read_only=False)
            except ChipPlanError as error:
                raise _chip_stopped(error) from error
            except tinytapeout.TargetError as error:
                raise FlowFailed(f"Tiny Tapeout target: {error}",
                                 category="configuration") from error
            problems = tinytapeout.process_errors(descriptor)
            # Tiny Tapeout's own tools set these, so GitHub would build another tile.
            owned = tinytapeout.tool_config(descriptor)
            problems += [f"{key} is set by Tiny Tapeout's own tools; remove it from the key "
                         "parameters" for key, value in overrides.items()
                         if key in owned and value != owned[key]]
            if problems:
                raise FlowFailed("Tiny Tapeout target: " + "; ".join(problems),
                                 category="configuration")
            problems = tinytapeout.interface_errors(descriptor["design"]["top"], ports)
            if not problems and descriptor["design"].get("defines"):
                # tt_tool.py reads the ports once more on GitHub, before any setting is known.
                try:
                    ports = await self.chip.core_ports(input_project, read_only=False,
                                                       without_defines=True)
                    problems = tinytapeout.interface_errors(descriptor["design"]["top"], ports)
                except ChipCodeError as error:
                    problems = [str(error)]
                except ChipPlanError as error:
                    raise _chip_stopped(error) from error
                if problems:
                    raise FlowFailed(
                        "Tiny Tapeout target: its tools read the sources without this project's "
                        "defines, and that does not work: "
                        + "; ".join(problems).rstrip(".") + ". Give each "
                        "define a default in the source (`ifndef NAME, `define NAME value, "
                        "`endif); the project's value still replaces it",
                        category="configuration")
            if problems:
                raise FlowFailed("Tiny Tapeout interface: " + "; ".join(problems),
                                 category="configuration")
        ws_run = None
        if ws_target is not None:
            await on_stage("lint", "Checking the wafer.space target")
            try:
                ws_run = wafer_space.run_of(descriptor)
                wafer_space.manifest(ws_run, verify=True)
                slot = wafer_space.slot_of(descriptor)
                ws_domain = wafer_space.domain_of(descriptor)
            except wafer_space.TargetError as error:
                raise FlowFailed(f"wafer.space target: {error}",
                                 category="configuration") from error
            if (descriptor["design"]["top"] != wafer_space.CORE or "chip" in descriptor
                    or asic["pdk"] != "gf180mcuD"):
                raise FlowFailed(
                    "wafer.space target: design.top must be chip_core (the template's chip_top "
                    "wraps it in the pad ring), on gf180mcuD, without a chip plan",
                    category="configuration")
            if asic.get("macros"):
                # Blocks of other projects would replace the template's macros (ID cells,
                # logo); a wafer.space chip lists its own hard blocks in target.blocks.
                raise FlowFailed(
                    "wafer.space target: list hard blocks in target.blocks, not asic.macros",
                    category="configuration")
        flow = self.flow_name(input_project)
        for relative in sorted(self.input_files(input_project)):
            source = self.projects._inside_root(input_project.root, relative)  # noqa: SLF001
            if not source.is_file():
                raise FlowFailed(
                    f"ASIC input does not exist: {relative}",
                    category="configuration",
                )
            destination = design_dir / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)

        for note in await asyncio.to_thread(used_unlisted, input_project, self.projects,
                                            descriptor["design"]["sources"]):
            await on_log(f"[nanomuck] {note}")

        config = {
            "meta": {"version": 2, "flow": flow},
            "DESIGN_NAME": chip["top"] if chip else descriptor["design"]["top"],
            "VERILOG_FILES": [f"dir::{path}" for path in descriptor["design"]["sources"]]
            + ([f"dir::{chip['verilog']}"] if chip else []),
            "CLOCK_PORT": asic["clock"]["port"],
            "CLOCK_PERIOD": asic["clock"]["periodNs"],
            "PDK": asic["pdk"],
            "STD_CELL_LIBRARY": asic["scl"],
        }
        if die_area := asic.get("dieArea"):
            config["FP_SIZING"] = "absolute"
            config["DIE_AREA"] = die_area
        config.update(asic.get("tuning", {}))
        if tt_target is not None:
            # Tiny Tapeout's merged configuration (template config.json + tt_tool user
            # config). KLayout XOR/DRC are re-enabled locally: check-only steps the
            # template skips because the official precheck runs DRC separately.
            # Tiny Tapeout's config_merged.json has no "meta" header, so LibreLane reads it
            # with version-1 semantics (integer booleans, legacy names). Match that exactly.
            config.pop("DIE_AREA", None)
            config.pop("meta", None)
            config.update(tinytapeout.flow_config(descriptor))
            config.update({"RUN_KLAYOUT_XOR": 1, "RUN_KLAYOUT_DRC": 1})
            tiles = tt_target.get("tiles", "1x1")
            shuttle = tinytapeout.shuttle_of(descriptor)
            destination = design_dir / tinytapeout.DEF_DIR / tinytapeout.def_name(tiles, shuttle)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(tinytapeout.def_template(tiles, shuttle), destination)
            job.toolVersions["target"] = f"{shuttle.profile} ({tiles})"
            job.toolVersions["targetBuildDigest"] = tinytapeout.build_digest(descriptor)
        if chip:
            config.pop("DIE_AREA", None)
            config.update(chip["config"])
            if config.get("KLAYOUT_FILLER_SCRIPT") and status.pdkRoot:
                config.setdefault("KLAYOUT_FILLER_DEFINES",
                                  {"pdk_root": status.pdkRoot, "pdk": asic["pdk"]})
            job.toolVersions["chipPlan"] = f"{len(chip['plan'].pads)} pads"
        if ws_run is not None:
            # wafer.space's own configuration (slot + macros + config, merged as its
            # Makefile passes them) with the template's files staged under ws/.
            try:
                config = wafer_space.flow_config(descriptor)
            except wafer_space.TargetError as error:
                raise FlowFailed(f"wafer.space target: {error}",
                                 category="configuration") from error
            if problems := wafer_space.block_placement_errors(descriptor, design_dir):
                raise FlowFailed("wafer.space target: " + "; ".join(problems),
                                 category="configuration")
            wafer_space.stage_design(descriptor, design_dir)
            shutil.copy2(tinytapeout.runtime_script(wafer_space.SCRIPT),
                         design_dir / wafer_space.SCRIPT)
            job.toolVersions["target"] = f"{ws_run.profile} ({slot})"
            job.toolVersions["targetBuildDigest"] = wafer_space.build_digest(descriptor)
            job.toolVersions["librelane"] = (f"{ws_run.librelane_version} "
                                             f"({ws_run.librelane[:7]}, wafer.space template)")
            job.toolVersions["pdk"] = (f"gf180mcuD {ws_run.build_pdk[:7]} "
                                       f"({ws_domain.scl}, {ws_domain.pad})")
        profile = pdks.node(asic["pdk"])
        if (ws_run is None and profile and profile.klayout_drc_asset
                and "KLAYOUT_DRC_RUNSET" not in overrides):
            # The PDK release ships no KLayout DRC runset: use the pinned foundry deck.
            try:
                deck, manifest = pdks.verified_asset(profile.klayout_drc_asset)
            except (OSError, ValueError) as error:
                raise FlowFailed(f"PDK signoff asset: {error}",
                                 category="configuration") from error
            destination = design_dir / "pdk" / "klayout-drc"
            shutil.rmtree(destination, ignore_errors=True)
            shutil.copytree(deck, destination)
            runset = next(name for name in manifest["files"] if "/" not in name)
            config["KLAYOUT_DRC_RUNSET"] = f"dir::pdk/klayout-drc/{runset}"
            config["KLAYOUT_DRC_DEFINES"] = manifest["defines"]
            job.toolVersions["klayoutDrcDeck"] = (
                f"{manifest['source']['repository']}@{manifest['source']['commit'][:7]}")
        if block_name:
            # A block hardened to be placed as a macro: its power grid and routing stay
            # below the top level's straps.
            config.update(blocks.MACRO_FLOWS[asic["pdk"]]["block_config"])
            job.toolVersions["block"] = block_name
        elif asic.get("macros"):
            try:
                macro_settings, used, notes = blocks.macro_config(
                    input_project, self.projects, design_dir)
            except blocks.BlockError as error:
                raise FlowFailed(str(error), category="configuration") from error
            config.update(macro_settings)
            job.toolVersions["blocks"] = ", ".join(f"{name}={job_id}"
                                                   for name, job_id in sorted(used.items()))
            job.toolVersions["macroPlacement"] = "; ".join(
                f"{instance} at ({place['location'][0]:g}, {place['location'][1]:g}) "
                f"{place['orientation']}"
                for entry in macro_settings["MACROS"].values()
                for instance, place in sorted(entry["instances"].items()))
            for note in notes:
                await on_log(f"[nanomuck] {note}")
        config.update(overrides)
        resources = asic.get("resources", {})
        apply_cpu_limits(config, resources)
        # The lint of the flow is Verilator: it looks beside a source only when it is told.
        folders = [*descriptor["design"].get("includeDirs", []), *beside_folders(
            input_project, self.projects, descriptor["design"]["sources"])]
        if folders:
            config["VERILOG_INCLUDE_DIRS"] = list(config.get("VERILOG_INCLUDE_DIRS", [])) + [
                f"dir::{path}" for path in folders]
        if descriptor["design"].get("defines"):
            config["SYNTH_DEFINES"] = [
                f"{name}={value}" for name, value in descriptor["design"]["defines"].items()
            ]
        if module_parameters.values(descriptor) and not chip:   # else the frame hands them on
            config["SYNTH_PARAMETERS"] = module_parameters.for_build(descriptor)
        # A chip with pads has other pins than the design inside: a file for the inner ports would
        # leave it without a clock. The flow then writes the timing from the chip plan.
        timing = chip["timing"] if chip else None
        if asic.get("sdc") and (timing is None or timing.used):
            for key in ("PNR_SDC_FILE", "SIGNOFF_SDC_FILE"):
                config[key] = f"dir::{asic['sdc']}"
        elif chip and not chip["plan"].clock_port:
            config["CLOCK_PORT"] = None  # the clock of the inner design is no pin of this chip
        if asic.get("sdc") and timing is not None:
            job.toolVersions["constraints"] = timing.record or asic["sdc"]
        if clocks := timing_file.two_clocks(input_project):
            await on_log(f"[nanomuck] {timing_file.said(clocks)} {timing_file.WHICH}")
        config_path = design_dir / "config.json"
        config_path.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(
            self.projects._atomic_write,  # noqa: SLF001
            config_path,
            json.dumps(config, indent=2) + "\n",
        )
        job.generatedConfig = config_path.relative_to(root).as_posix()
        job.artifacts = [
            JobArtifact(name="config.json", path=job.generatedConfig, mediaType="application/json")
        ]

        command = [
            "librelane",
            "--flow",
            flow,
            "--manual-pdk",
            "--pdk-root",
            status.pdkRoot,
            "--pdk",
            asic["pdk"],
            "--scl",
            asic["scl"],
            "--run-tag",
            job.id,
        ]
        if ws_run is not None:
            # The template's own Nix environment (its flake.lock pins LibreLane) and PDK,
            # beside the runtime's own (ws-run.sh). The flow and its step substitutions
            # come from the template's meta section.
            command = ["env", *wafer_space.build_env(descriptor), "bash", wafer_space.SCRIPT,
                       wafer_space.FLAKE_DIR, ws_run.build_pdk, "librelane",
                       "--pdk", asic["pdk"], "--scl", ws_domain.scl, "--pad", ws_domain.pad,
                       "--run-tag", job.id]
        elif profile is not None and profile.toolchain is not None:
            # The node's own LibreLane and PDK, beside the runtime's own (ll-run.sh).
            shutil.copy2(pdks.own_toolchain_script(), design_dir / pdks.OWN_TOOLCHAIN_SCRIPT)
            command = pdks.own_toolchain_command(
                profile, "librelane", "--flow", flow, "--scl", asic["scl"], "--run-tag", job.id)
        options = job.runOptions or {}
        if "threads" in resources:
            command += ["--jobs", str(resources["threads"])]
        job.toolVersions["cpuResources"] = json.dumps(resources, sort_keys=True)
        await on_log("[nanomuck] CPU resource settings (future-run snapshot): "
                     f"{resources or 'engine defaults'}; GPU acceleration is not enabled.")
        if options.get("toStep"):
            command += ["--to", options["toStep"]]
        for step in options.get("skipSteps", []):
            command += ["--skip", step]
        command.append("config.json")
        job.commands.append(command)

        async def inspect_output(line: str) -> None:
            await on_log(line)
            if used := self.OWN_TOOL_LINE.match(line.strip()):
                job.toolVersions[used[1]] = used[2].strip()
                return
            stage = self._stage_from_line(line)
            if stage:
                await on_stage(stage, line)

        wsl_work_dir = f"/tmp/nanomuck-flow-{job.id}"
        use_wsl_scratch = self.runtime.status().type == "wsl"
        if use_wsl_scratch:
            sync_in = await self.runtime.run(
                ["cp", "-a", ".", wsl_work_dir], design_dir, on_log, cancel
            )
            if sync_in.cancelled:
                await self.runtime.run(["rm", "-rf", wsl_work_dir], design_dir, on_log,
                                       asyncio.Event())
                return
            if sync_in.returncode != 0:
                raise FlowFailed(
                    "Could not prepare the WSL flow workspace.",
                    stage="lint",
                    category="runtime",
                )
            execution_command = [
                "bash",
                "-lc",
                'cd "$1" && shift && exec "$@"',
                "nanomuck-flow",
                wsl_work_dir,
                *command,
            ]
        else:
            execution_command = command

        result = await self.runtime.run(execution_command, design_dir, inspect_output, cancel)
        if use_wsl_scratch:
            copied = await self._copy_run_back(job, design_dir, wsl_work_dir, result,
                                               on_log, cancel)
            if not copied and result.returncode == 0 and not cancel.is_set():
                raise FlowFailed(
                    "The WSL flow finished, but its output could not be copied to the project. "
                    f"It is still in Linux, in {wsl_work_dir}.",
                    stage=job.stage,
                    category="runtime",
                )
        # A stop while a finished build was copied is a stop too: nothing is judged after it. One
        # that LibreLane had ended with an error keeps its error.
        stopped = result.cancelled or (cancel.is_set() and result.returncode == 0)
        # Keep the actual Yosys-mapped netlist visible even when a later
        # physical-design stage fails. It is the input to the gate schematic.
        synthesis_dir = design_dir / "runs" / job.id / "06-yosys-synthesis"
        for netlist_path in sorted(synthesis_dir.glob("*.nl.v")):
            job.artifacts.append(
                JobArtifact(
                    name=f"synthesis-{netlist_path.name}",
                    path=netlist_path.relative_to(root).as_posix(),
                    mediaType="text/plain",
                )
            )
        if chip and not stopped:
            unexpected, accepted = scan_magic_logs(design_dir / "runs" / job.id)
            for note in accepted:
                await on_log(f"[nanomuck] Accepted known PDK issue: {note}")
            if unexpected:
                for line in unexpected[:20]:
                    await on_log(f"[nanomuck] Magic error: {line}")
                raise FlowFailed(
                    f"Magic reported {len(unexpected)} unexpected error(s), e.g. {unexpected[0]}",
                    stage=job.stage, category="drc",
                )
        output_root = design_dir / "runs" / job.id
        chip_drc: dict[str, BuildCheck] | None = None
        if chip and not stopped:
            # Also after a LibreLane failure, so DRC findings are always located.
            try:
                chip_drc = await self._scope_drc(job, output_root, chip, asic["pdk"],
                                                 status.pdkRoot, on_log,
                                                 final=result.returncode == 0)
            except FlowFailed:
                if not cancel.is_set():
                    raise
            if cancel.is_set() and result.returncode == 0:
                job.artifacts.extend(self._collect_artifacts(root, output_root))
                await self._cut_off(output_root / "wafersmith-drc-scope.json", on_log)
                return
        if stopped:
            return
        if (result.returncode == pdks.UNPREPARED and ws_run is None
                and profile is not None and profile.toolchain is not None):
            raise FlowFailed(
                f"LibreLane {profile.toolchain.librelane} and the PDK for {profile.title} could "
                "not be downloaded, so nothing was built. Check the internet connection and the "
                "free disk space, then build again; the log says what stopped.",
                stage=job.stage, category="runtime")
        if result.returncode != 0:
            from nanomuckd.run_evidence import stop_reason  # imports this module
            located = [check.detail for check in (chip_drc or {}).values()
                       if check.status == "failed"]
            ended = f"LibreLane exited with code {result.returncode}"
            full = await asyncio.to_thread(no_place, output_root, descriptor)
            why = full or (None if located else await asyncio.to_thread(
                stop_reason, output_root, job.inputFingerprint))
            if why and why.hint == MORE_ROOM:
                why = replace(why, **_more_room(descriptor, output_root,
                                                pins=why.message.startswith("The pins")))
            failed = [] if options.get("toStep") else await self._judge_failed(
                job, root, output_root, chip, chip_drc, ws_run is not None, input_project,
                result.returncode, on_log)
            if failed and not why:
                why = Reason(f"{' and '.join(failed)} failed.")
            raise FlowFailed(
                full.message if full else (f"{ended}. Chip DRC: " + "; ".join(located) if located
                         else sentence(why, ended)),
                stage=job.stage,
                category=self._category(job.stage),
                reason=why, code=f"{build_evidence.EXIT_CODE}{result.returncode}",
            )

        if options.get("toStep"):
            # A deliberately partial debug run: report what exists, claim no GDS.
            job.stage = "partial"
            await on_log(
                f"[nanomuck] Stopped after {options['toStep']} by request; "
                "this partial run is not a complete build."
            )
            job.artifacts.extend(self._collect_artifacts(root, output_root))
            return
        gds_files = sorted((output_root / "final" / "gds").glob("*.gds"))
        if not gds_files:
            raise FlowFailed(
                "LibreLane exited successfully but no final GDS was produced.",
                stage="gds",
                category="unknown",
            )
        await on_stage("gds", "Confirmed final GDS artifact")
        await on_log(now_line("drawing the picture of the finished layout."))
        await self._render_layout_preview(
            design_dir,
            output_root,
            gds_files[0],
            on_log,
            cancel,
        )
        job.artifacts.extend(self._collect_artifacts(root, output_root))
        metrics_path = output_root / "final" / "metrics.json"
        if metrics_path.is_file():
            job.metrics = self._parse_metrics(metrics_path)
        electrical = await asyncio.to_thread(
            self._electrical_checks, output_root, chip["plan"] if chip else None,
            wafer_space.is_pad_pin if ws_run is not None else None,
            wafer_space.pad_load_limit(descriptor) if ws_run is not None else None)
        if cancel.is_set():
            await self._cut_off(None, on_log)
            return
        if chip and chip_drc is not None:
            chip_drc.update(electrical)
            if build_evidence.step_performed(build_evidence._latest_step(  # noqa: SLF001
                    output_root, "klayout-filler")):
                chip_drc["fill_drc"] = await self._fill_check(
                    output_root, chip["top"], asic["pdk"], status.pdkRoot, on_log)
                if cancel.is_set():
                    await self._cut_off(output_root / "wafersmith-fill-drc.lyrdb", on_log)
                    return
            chip_drc["startup"] = await self._startup_check(
                output_root, chip["plan"], descriptor["chip"], asic["pdk"], status.pdkRoot,
                on_log)
            if cancel.is_set():
                await self._cut_off(output_root / "wafersmith-startup.json", on_log)
                return
        extra = (tinytapeout.target_checks(output_root, descriptor)
                 if tt_target is not None else {})
        if tt_target is not None:
            extra["tt_precheck"] = await self._tt_precheck(
                output_root, descriptor, status.pdkRoot, on_log)
        if ws_run is not None:
            extra.update(wafer_space.target_checks(output_root, descriptor))
            if (judged := await self._ws_magic_check(output_root, on_log)) is not None:
                extra["magic_drc"] = judged
            if not cancel.is_set():
                extra["ws_precheck"] = await self._ws_precheck(output_root, descriptor, on_log)
        if not chip:
            extra = {**electrical, **extra}
        if cancel.is_set():
            await self._cut_off(None, on_log)
            return
        await on_log(now_line(
            "looking at the clocks, the resets and the start values of the design."))
        extra.update(await self._clock_checks(input_project))
        if cancel.is_set():
            await self._cut_off(None, on_log)
            return
        if asic.get("macros") and not block_name:
            used = job.toolVersions.get("blocks", "")
            extra["blocks"] = BuildCheck(
                id="blocks", label="Hardened blocks", status="passed",
                detail=f"Placed from accepted, current block builds: {used}; "
                       f"{job.toolVersions.get('macroPlacement', '')} (origins snapped to "
                       "the routing-track grid). Each block's "
                       "own DRC, LVS and timing were checked in its build; here LVS treats "
                       "each macro as a black box connected at its pins.")
        await self._accept_build(job, output_root, chip_drc, on_log, extra,
                                 self.acceptance_exemption(input_project, output_root))

    @staticmethod
    async def _cut_off(report: Path | None, on_log: Callable[[str], Awaitable[None]]) -> None:
        """Stop came during a last check: ``report`` holds a part of a result, which is none."""
        if report is not None:
            report.unlink(missing_ok=True)
        await on_log(CUT_OFF)

    def acceptance_exemption(self, project: ProjectInfo,
                             run: Path) -> build_evidence.Exemption | None:
        """Ports the target's own constraints leave untimed by design (wafer.space only),
        including pads that the run's final netlist proves are tied off or hold one level."""
        if wafer_space.target_of(project.descriptor) is None:
            return None
        return wafer_space.exemption_of(run)

    async def recheck_acceptance(self, job: Job, project: ProjectInfo,
                                 on_log: Callable[[str], Awaitable[None]]) -> BuildEvidence:
        """Recompute, from a finished build's own run directory and with the current rules, its
        timing-constraint check and, for a chip, everything about its pad ring. Every other
        recorded check stays as it was."""
        run = Path(job.projectRoot) / ".wafersmith" / "runs" / job.id / "design" / "runs" / job.id
        if job.buildEvidence is None or not run.is_dir():
            raise ValueError("This build has no recorded evidence or run directory to re-check")
        evidence = build_evidence.recheck_constraints(
            run, job.buildEvidence, self.acceptance_exemption(project, run),
            unused_timing(job.toolVersions.get("constraints")),
            ended=build_evidence.ended_by_tool(job))
        layouts = sorted((run / "final" / "def").glob("*.def"))
        scope = run / "wafersmith-drc-scope.json"
        if scope.is_file() and len(layouts) == 1:
            before = scope.read_text(encoding="utf-8")
            try:
                digests = json.loads(before).get("layout")
            except (ValueError, AttributeError):
                digests = None
            if changed := await asyncio.to_thread(_changed_layout, run, digests):
                raise ValueError(f"{changed} is not the file that this build made, so its checks "
                                 "do not count for it. Nothing was changed. Build again.")
            pdk = (project.descriptor.get("asic") or {}).get("pdk") or "sky130A"
            checks = await self._scope_drc(job, run, {"top": layouts[0].stem}, pdk,
                                           pdks.pdk_root(pdk, self.runtime), on_log)
            rails = checks.get("pad_rails")
            if rails is None or rails.status == "missing" or any(
                    ring_proof.UNAVAILABLE in check.detail for check in checks.values()):
                self.projects._atomic_write(scope, before)  # noqa: SLF001
                raise ValueError(
                    "The pad ring could not be checked: Magic or KLayout did not finish. The "
                    "result of this build is as it was. Look at the runtime in the status bar, "
                    "then try again. The logs are wafersmith-ring.log and "
                    f"wafersmith-window-drc.log in {run.relative_to(job.projectRoot).as_posix()}.")
            evidence = build_evidence.replace_checks(
                evidence, checks, ended=build_evidence.ended_by_tool(job))
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-build-evidence.json", evidence.model_dump_json(indent=2) + "\n")
        return evidence

    async def _judge_failed(self, job: Job, root: Path, run: Path, chip: dict | None,
                            chip_drc: dict[str, BuildCheck] | None, padded: bool,
                            project: ProjectInfo, code: int,
                            on_log: Callable[[str], Awaitable[None]]) -> list[str]:
        """What the checks of a build say that LibreLane ended with an error, as far as they ran:
        so a person sees every fault of a long build, not only the first. Returns the names of the
        checks that failed in a build that went to its end. It starts no tool, never accepts, and
        its own errors never hide the real failure. ``padded``: a target with a pad ring of its
        own, whose pins have other limits than the core."""
        try:
            metrics_path = run / "final" / "metrics.json"
            whole = metrics_path.is_file()  # the faults were counted and the flow went on
            extra = await asyncio.to_thread(
                self._electrical_checks, run, chip["plan"] if chip else None,
                wafer_space.is_pad_pin if padded else None,
                wafer_space.pad_load_limit(project.descriptor) if padded else None)
            if chip:
                chip_drc, extra = {**(chip_drc or {}), **extra}, {}
            if whole and tinytapeout.target_of(project.descriptor) is not None:
                extra.update(tinytapeout.target_checks(run, project.descriptor))
            if whole and padded:
                extra.update(wafer_space.target_checks(run, project.descriptor))
                if build_evidence._read_json(metrics_path).get(  # noqa: SLF001
                        "magic__drc_error__count"):
                    extra["magic_drc"] = BuildCheck(
                        id="magic_drc", label="Magic DRC", status="not_performed",
                        detail="Magic has findings. Which of them are real is looked at when the "
                               "other checks of a build are in order.")
            if whole:  # so nobody takes the list for complete, repairs one fault and builds again
                tiny = tinytapeout.target_of(project.descriptor) is not None
                for check, label in {
                        **({"tt_precheck": "Tiny Tapeout official precheck"} if tiny else {}),
                        **({"ws_precheck": "wafer.space official precheck"} if padded else {}),
                        "cdc": CLOCKS, "start_values": STARTS}.items():
                    extra.setdefault(check, BuildCheck(
                        id=check, label=label, status="not_performed",
                        detail="This check runs when the other checks of a build are in order."))
            evidence = await asyncio.to_thread(
                build_evidence.evaluate, run, chip_drc if chip else None, extra,
                self.acceptance_exemption(project, run),
                unused_timing(job.toolVersions.get("constraints")), code)
            if whole:
                job.artifacts.extend(self._collect_artifacts(root, run))
                job.metrics = self._parse_metrics(metrics_path)
            if any(check.status != "not_performed" for check in evidence.checks):
                await self._keep_evidence(job, run, evidence, on_log)
            return [check.label for check in evidence.checks
                    if whole and check.status == "failed"]
        except Exception as error:  # noqa: BLE001 - the failure of the build is what counts
            await on_log(f"[nanomuck] The checks of this build could not be judged: {error}")
            return []

    async def _keep_evidence(self, job: Job, run: Path, evidence: BuildEvidence,
                             on_log: Callable[[str], Awaitable[None]]) -> None:
        job.buildEvidence = evidence
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-build-evidence.json", evidence.model_dump_json(indent=2) + "\n")
        marks = {"passed": "ok", "failed": "FAIL", "missing": "MISSING", "review": "review",
                 "not_performed": "not performed"}
        for check in evidence.checks:
            await on_log(f"[nanomuck] {check.label}: {marks[check.status]} - {check.detail}")

    async def _accept_build(self, job: Job, run: Path, chip_drc: dict[str, BuildCheck] | None,
                            on_log: Callable[[str], Awaitable[None]],
                            extra: dict[str, BuildCheck] | None = None,
                            exempt: build_evidence.Exemption | None = None) -> None:
        """Fail closed: a finished flow is accepted only with complete, passing evidence."""
        evidence: BuildEvidence = build_evidence.evaluate(
            run, chip_drc, extra, exempt, unused_timing(job.toolVersions.get("constraints")))
        await self._keep_evidence(job, run, evidence, on_log)
        if not evidence.accepted:
            chip_failed = [check.detail for check in (chip_drc or {}).values()
                           if check.status == "failed"]
            message = ("Chip DRC: " + "; ".join(chip_failed) if chip_failed
                       else "Build not accepted: " + build_evidence.summary(evidence))
            category = "drc" if chip_failed else "evidence"
            raise FlowFailed(message, stage="drc_lvs", category=category)

    async def _render_layout_preview(
        self,
        design_dir: Path,
        output_root: Path,
        gds_path: Path,
        on_log: Callable[[str], Awaitable[None]],
        cancel: asyncio.Event,
    ) -> None:
        preview_path = output_root / "final" / "layout-preview.png"
        script_path = output_root / "render-layout.rb"
        script = """include RBA

layout = Layout.new
layout.read($input)
view = LayoutView.new
view.show_layout(layout, true)
view.max_hier
view.zoom_fit
view.save_image($output, 1200, 900)
"""
        await asyncio.to_thread(
            self.projects._atomic_write,  # noqa: SLF001
            script_path,
            script,
        )
        command = [
            "klayout",
            "-b",
            "-r",
            script_path.relative_to(design_dir).as_posix(),
            "-rd",
            f"input={gds_path.relative_to(design_dir).as_posix()}",
            "-rd",
            f"output={preview_path.relative_to(design_dir).as_posix()}",
        ]
        result = await self.runtime.run(command, design_dir, on_log, cancel)
        if result.returncode != 0 and cancel.is_set():
            preview_path.unlink(missing_ok=True)  # half a picture is none
        elif result.returncode != 0:
            await on_log(
                "[nanomuck] Layout preview could not be rendered; GDS remains available."
            )

    async def _scope_drc(self, job: Job, run: Path, chip: dict, pdk: str, pdk_root: str | None,
                         on_log: Callable[[str], Awaitable[None]],
                         final: bool = True) -> dict[str, BuildCheck]:
        """Chip DRC policy (see docs/RTL_TO_GDS.md). Returns one result per chip check.

        * Pad orientation: every pad's bond pad must face the die edge.
        * Supply rails: KLayout follows the metal of the whole chip from every supply pin of
          every pad cell. Two rails on one piece of metal, or one rail on two, fail.
        * KLayout checks full foundry geometry: findings strictly inside a pad cell are
          reviewed (never waived); seam and other findings fail.
        * Magic checks pads as abstract (maglef) views. A Magic finding at a pad seam or
          inside a pad is checked again on the real layout (chip/ring_proof.py). It fails if
          Magic finds it there too, passes with the proof written down if it is proven not to
          be there, and stays for review otherwise. Findings outside pads always fail.
        * Missing reports, or a re-check that cannot run, fail a finished build.
        """
        definition = run / "final" / "def" / f"{chip['top']}.def"
        reports = {
            "klayout_drc": ("KLayout DRC",
                            sorted(run.glob("*-klayout-drc/reports/drc.klayout.lyrdb")),
                            klayout_markers),
            "magic_drc": ("Magic DRC", sorted(run.glob("*-magic-drc/reports/drc.magic.rpt")),
                          magic_boxes),
            "illegal_overlap": (
                "Magic illegal overlap",
                sorted(run.glob("*-magic-spiceextraction/feedback.txt")),
                _overlap_boxes,
            ),
        }
        checks: dict[str, BuildCheck] = {}
        for check_id, (tool, found, _) in reports.items():
            if not found:
                checks[check_id] = BuildCheck(
                    id=check_id, label=tool, status="missing" if final else "not_performed",
                    detail=f"{tool}: no report was produced, so nothing was checked.")
        if not definition.is_file():
            if not final:
                return checks  # the flow stopped before writing final views; nothing to locate
            raise FlowFailed("The final DEF is missing; DRC findings cannot be located.",
                             stage="drc_lvs", category="drc")
        def_text = definition.read_text(encoding="utf-8", errors="replace")
        macros = await self.chip.pad_lef(pdk)
        footprints = pad_footprints(def_text, macros)
        checked, wrong = misoriented_pads(def_text, macros)
        if wrong:
            checks["pad_orientation"] = BuildCheck(
                id="pad_orientation", label="Pad orientation", status="failed",
                value=len(wrong), detail=f"{len(wrong)} of {checked} pads have their bond pad "
                f"facing the core: {', '.join(wrong[:8])}.")
        elif checked:
            checks["pad_orientation"] = BuildCheck(
                id="pad_orientation", label="Pad orientation", status="passed", value=0,
                detail=f"All {checked} pads face the die edge.")
        else:
            checks["pad_orientation"] = BuildCheck(
                id="pad_orientation", label="Pad orientation", status="missing",
                detail="No pad with bond-pad pin geometry was found to check.")
        if len([c for c in checks if c in reports]) == len(reports):
            await on_log("[nanomuck] No DRC report was produced for this chip.")
            return checks

        located: dict[str, list[tuple[str, tuple[float, float], Box, str]]] = {}
        recorded = self._recorded_counts(run)
        for check_id, (tool, found, reader) in list(reports.items()):
            if found:
                try:
                    read = reader(found[-1])
                    fault = None if len(read) >= recorded.get(check_id, 0) else (
                        f"the report has places for {len(read)} of the "
                        f"{recorded[check_id]} findings that the build counted")
                except (ValueError, ET.ParseError) as error:
                    fault = str(error)
                if fault:
                    checks[check_id] = BuildCheck(
                        id=check_id, label=tool, status="missing",
                        detail=f"{tool}: the report cannot be used: {fault}.")
                    reports[check_id] = (tool, [], reader)
                    continue
                items = [item if len(item) == 3 else (item[0], centre(item[1]), item[1])
                         for item in read]
                located[check_id] = [(rule, point, box, bucket_of_box(box, footprints)
                                      if check_id == "klayout_drc"
                                      else bucket_of(*point, footprints))
                                     for rule, point, box in items]
        candidates = [(check_id, index) for check_id in ("magic_drc", "illegal_overlap")
                      for index, item in enumerate(located.get(check_id, []))
                      if item[3] != "elsewhere"]
        rails, verdicts = await self._prove_ring(
            run, chip["top"], pdk, pdk_root, footprints, macros,
            [ring_proof.Finding(check_id, located[check_id][index][0],
                                located[check_id][index][2])
             for check_id, index in candidates], def_text, on_log)
        if _stop_signal().is_set():
            return checks if final else await self._ring_cut_off(
                run, checks, {reports[name][0]: (name, items) for name, items in located.items()},
                rails, len(footprints))
        checks["pad_rails"] = self._rails_check(rails, len(footprints))
        if checks["pad_rails"].status == "failed":
            await on_log(f"[nanomuck] Pad ring: {checks['pad_rails'].detail}")
        verdict_of = dict(zip(candidates, verdicts, strict=True))

        labels = {"pad_interior": "inside foundry pad cells",
                  "ring_seam": "at pad-ring cell seams", "elsewhere": "outside pad cells"}
        summary: dict = {"padCellFootprints": len(footprints), "padsChecked": checked,
                         "misorientedPads": wrong, "policy": self._scope_drc.__doc__,
                         "supplyRails": None if rails is None else {
                             "rails": rails.names, "pins": rails.pins, "shorts": rails.shorts,
                             "gaps": rails.gaps, "pinsOffMetal": rails.off_metal},
                         "layout": await asyncio.to_thread(_layout_digests, run),
                         "findings": {}}
        for check_id, (tool, found, _) in reports.items():
            if not found:
                summary["findings"][tool] = "missing"
                continue
            groups: dict[str, dict[str, dict[str, int]]] = {
                "failed": {}, "review": {}, "explained": {}}
            reasons: dict[str, dict[str, None]] = {"failed": {}, "review": {}, "explained": {}}
            pad_alone: dict[str, set[Box]] = {}
            records = []
            for index, (rule, point, box, bucket) in enumerate(located[check_id]):
                proof = verdict_of.get((check_id, index))
                if proof is None:
                    proof = ring_proof.Verdict("failed", "outside pad cells")
                    if check_id == "klayout_drc" and bucket == "pad_interior":
                        proof = ring_proof.Verdict("review", "inside foundry cell geometry")
                    elif check_id == "klayout_drc" and bucket == "ring_seam":
                        proof = ring_proof.Verdict("failed", "at a pad-ring seam")
                group = groups[proof.verdict].setdefault(bucket, {})
                group[rule] = group.get(rule, 0) + 1
                reasons[proof.verdict][proof.reason] = None
                for other, boxes in proof.own.items():
                    pad_alone.setdefault(other, set()).update(boxes)
                records.append({
                    "rule": rule, "x": round(point[0], 3), "y": round(point[1], 3),
                    "box": [round(value, 3) for value in box],
                    "layer": ring_proof.layer_of(rule), "bucket": bucket,
                    "pads": [f"{pad.instance} ({pad.master})" for pad in footprints
                             if ring_proof.touches(box, (pad.x0, pad.y0, pad.x1, pad.y1))],
                    "shapes": [str(piece) for piece in proof.pieces],
                    "realLayout": {
                        "onlyInChip": {name: boxes[:20] for name, boxes in proof.new.items()},
                        "samePadAlone": {name: boxes[:20] for name, boxes in proof.own.items()}},
                    "verdict": proof.verdict, "reason": proof.reason})
            summary["findings"][tool] = records

            def text(found: dict[str, dict[str, int]]) -> list[str]:
                return [f"{sum(rules.values())} {labels[bucket]} ("
                        + ", ".join(f"{rule} x{count}" for rule, count in sorted(rules.items()))
                        + ")" for bucket, rules in found.items()]

            total = len(located[check_id])
            explained = ""
            if groups["explained"]:
                explained = (f"{sum(sum(r.values()) for r in groups['explained'].values())} "
                             "report(s) from Magic's simplified view of the pad cells are proven "
                             "not to be faults: " + "; ".join(text(groups["explained"])) + ". "
                             + " ".join(f"{reason[0].upper()}{reason[1:]}."
                                        for reason in reasons["explained"]))
                if pad_alone:
                    explained += (" What Magic does report there, the foundry's pad cell has by "
                                  "itself at the same place: " + ", ".join(
                                      f"{rule} x{len(boxes)}"
                                      for rule, boxes in sorted(pad_alone.items())) + ".")
            if groups["failed"]:
                parts = text(groups["failed"])
                # Why, for what was checked again; "outside pad cells" is already said.
                why = [reason for reason in reasons["failed"] if reason not in {
                    "outside pad cells", "at a pad-ring seam"}]
                detail = "; ".join(f"{tool}: {part}" for part in parts) + (
                    f". Why: {'; '.join(why)}" if why else "")
                checks[check_id] = BuildCheck(id=check_id, label=tool, status="failed",
                                              value=total, detail=detail)
                for part in parts:
                    await on_log(f"[nanomuck] DRC failure: {tool}: {part}")
            elif groups["review"]:
                detail = "; ".join(text(groups["review"]))
                if check_id == "klayout_drc":
                    detail += ". Reported, not waived; review against your foundry rules."
                else:
                    detail += ". " + " ".join(f"{reason[0].upper()}{reason[1:]}."
                                              for reason in reasons["review"])
                if explained:
                    detail += f" {explained}"
                checks[check_id] = BuildCheck(id=check_id, label=tool, status="review",
                                              value=total, detail=detail)
                await on_log(f"[nanomuck] {tool}: {detail}")
            else:
                detail = f"0 findings in the real layout. {explained}" if explained else (
                    "0 findings.")
                checks[check_id] = BuildCheck(id=check_id, label=tool, status="passed",
                                              value=0, detail=detail)
                if explained:
                    await on_log(f"[nanomuck] {tool}: {detail}")
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-drc-scope.json", json.dumps(summary, indent=2) + "\n"
        )
        return checks

    async def _ring_cut_off(self, run: Path, checks: dict[str, BuildCheck],
                            located: dict[str, tuple[str, list[tuple[str, Any, Box, str]]]],
                            rails: ring_proof.Rails | None, cells: int) -> dict[str, BuildCheck]:
        """The chip checks of a build that LibreLane ended with an error and that was stopped while
        its pad ring was checked. What needs no tool is judged as in _scope_drc, in the same words:
        all that KLayout found, and what Magic found outside the pads. What waited for the pad ring
        or for Magic was not performed. The digests are kept: the ring can be checked later."""
        # The script for Magic is written when KLayout has ended, with a result or without one.
        followed = rails is not None or (run / "wafersmith-window-drc.tcl").is_file()
        checks["pad_rails"] = self._rails_check(rails, cells) if followed else BuildCheck(
            id="pad_rails", label="Pad ring supply rails", status="not_performed",
            detail=NOT_ENDED)
        words = {"pad_interior": "inside foundry pad cells",
                 "ring_seam": "at pad-ring cell seams", "elsewhere": "outside pad cells"}
        for tool, (check_id, items) in located.items():
            places: dict[str, Counter[str]] = {}
            for rule, _, _, bucket in items:
                if check_id == "klayout_drc" or bucket == "elsewhere":
                    places.setdefault(bucket, Counter())[rule] += 1
            waiting = len(items) - sum(rules.total() for rules in places.values())
            said = {bucket: f"{rules.total()} {words[bucket]} (" + ", ".join(
                f"{rule} x{count}" for rule, count in sorted(rules.items())) + ")"
                for bucket, rules in places.items()}
            value: int | None = len(items)
            if faults := [text for bucket, text in said.items() if bucket != "pad_interior"]:
                status, detail = "failed", "; ".join(f"{tool}: {text}" for text in faults) + (
                    f". When the build was stopped, {waiting} more at the pad cells had not been "
                    "checked yet." if waiting else "")
            elif waiting:
                status, value, detail = "not_performed", None, NOT_ENDED
            elif said:
                status, detail = "review", (f"{said['pad_interior']}. Reported, not waived; "
                                            "review against your foundry rules.")
            else:
                status, detail = "passed", "0 findings."
            checks[check_id] = BuildCheck(id=check_id, label=tool, status=status, value=value,
                                          detail=detail)
        self.projects._atomic_write(run / "wafersmith-drc-scope.json", json.dumps({  # noqa: SLF001
            "layout": await asyncio.to_thread(_layout_digests, run), "findings": {}},
            indent=2) + "\n")
        return checks

    @staticmethod
    def _recorded_counts(run: Path) -> dict[str, int]:
        """How many findings the build itself counted, from its metrics."""
        try:
            metrics = json.loads((run / "final" / "metrics.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        names = {"klayout_drc": "klayout__drc_error__count",
                 "magic_drc": "magic__drc_error__count",
                 "illegal_overlap": "magic__illegal_overlap__count"}
        return {check: int(metrics[name]) for check, name in names.items()
                if isinstance(metrics.get(name), int | float)}

    @staticmethod
    def _rails_check(rails: ring_proof.Rails | None, cells: int) -> BuildCheck:
        """Every supply rail of the pad ring is one piece of metal, and no two are joined."""
        label = "Pad ring supply rails"
        if rails is None:
            return BuildCheck(id="pad_rails", label=label, status="missing",
                              detail="The metal of the pad ring could not be followed; see "
                                     "wafersmith-ring.log.")
        parts = [f"{' and '.join(names)} are one piece of metal (a short)"
                 for names in rails.shorts]
        parts += [f"{name} is not one piece of metal around the ring" for name in rails.gaps]
        if rails.off_metal:
            parts.append(f"{rails.off_metal} of {rails.pins} supply pins are on no metal")
        if parts:
            return BuildCheck(id="pad_rails", label=label, status="failed", value=len(parts),
                              detail="; ".join(parts) + ".")
        return BuildCheck(id="pad_rails", label=label, status="passed", value=0,
                          detail=f"{len(rails.names)} rails, each one piece of metal through "
                                 f"{cells} pad cells, and none joined to another "
                                 f"({', '.join(rails.names)}). KLayout followed the metal of "
                                 "the whole chip.")

    @staticmethod
    def _electrical_checks(run: Path, plan: Any,
                           is_pad: Callable[[str], bool] | None = None,
                           pad_limit: Callable[[str], float | None] | None = None,
                           ) -> dict[str, BuildCheck]:
        """Slew/capacitance violators with corners, split into pad-ring and core pins for
        chips (chip/electrical.py; ``is_pad`` for a target's own pad ring). Advisory, as in
        LibreLane's default policy. ``pad_limit`` gives the load in pF that the pad library
        itself allows: when every pad keeps it and no core pin is listed, the check passes. The
        pins of the core are told by their wires (wire_report.py), which keeps them there."""
        instances = {pad.instance for pad in plan.pads} if plan else set()
        ports = {pad.port for pad in plan.pads if pad.port} if plan else set()
        corners: dict[str, set[str]] = {}
        found = violators(run, corners)
        checks: dict[str, BuildCheck] = {}
        for check_id, label, unit in (("max_slew", "Max slew", "ns"),
                                      ("max_cap", "Max capacitance", "pF")):
            ring, core = split_pins(found[check_id], instances, ports)
            if is_pad is not None:
                ring.update({pin: value for pin, value in core.items() if is_pad(pin)})
                core = {pin: value for pin, value in core.items() if not is_pad(pin)}
            if not ring and not core:
                continue  # the metric-based result stands
            if check_id == "max_cap" and ring and not core and pad_limit is not None:
                allowed = {pin: pad_limit(pin) for pin in ring}
                if all(limit is not None and ring[pin] <= limit
                       for pin, limit in allowed.items()):
                    driven = {pin: value for pin, value in ring.items()
                              if math.isfinite(allowed[pin])}
                    text = (f"core nets: 0 violations; {len(ring)} pad-ring pin(s) are above the "
                            "general limit for core cells, which is not made for pads")
                    if driven:
                        pin = max(driven, key=lambda name: driven[name] / allowed[name])
                        text += (f". Every one keeps the limit of the pad library: {pin} has "
                                 f"{driven[pin]:.3g} pF of {allowed[pin]:g} pF")
                    checks[check_id] = BuildCheck(
                        id=check_id, label=label, status="passed", required=False, value=0,
                        detail=text + ". The load of your board is not in these numbers.")
                    continue
            parts = []
            where = sorted(corners.get(check_id, set()))
            if core and (said := wire_report.core_words(run, check_id, core, unit)):
                parts.append(said)
            elif core:
                worst = sorted(core.items(), key=lambda item: -item[1])[:5]
                parts.append(f"{len(core)} core pin(s) exceed the limit at "
                             f"{len(where)} corner(s) ({', '.join(where[:4])}"
                             f"{', ...' if len(where) > 4 else ''}); worst " + ", ".join(
                                 f"{pin} {value:.3g} {unit}" for pin, value in worst))
            else:
                parts.append("core nets: 0 violations")
            if ring:
                worst = sorted(ring.items(), key=lambda item: -item[1])[:4]
                parts.append(
                    f"{len(ring)} pad-ring pin(s) (bond pads with the off-chip load, ring "
                    "AMUXBUS) exceed core standard-cell limits, which do not apply there; "
                    "worst " + ", ".join(f"{pin} {value:.3g} {unit}" for pin, value in worst)
                    + ". Review the off-chip edge rates against your board")
            checks[check_id] = BuildCheck(
                id=check_id, label=label, status="review", required=False,
                value=float(len(ring) + len(core)), detail="; ".join(parts) + ".")
        return checks

    async def _startup_check(self, run: Path, plan: Any, chip: dict, pdk: str,
                             pdk_root: str | None,
                             on_log: Callable[[str], Awaitable[None]]) -> BuildCheck:
        """Power-up behaviour of the generated pad configuration (chip/startup.py)."""
        label = "Power-up behaviour (foundry pad models)"
        reset_pin = chip.get("resetPin")
        source, names = startup_testbench(plan, reset_pin, chip.get("resetActiveLow", True))
        outputs = names[2:]
        if not outputs:
            return BuildCheck(id="startup", label=label, status="passed",
                              detail="No gpiov2 output pads to check.")
        if not pdk_root:
            return BuildCheck(id="startup", label=label, status="missing",
                              detail="The PDK root is unknown; the pad models cannot be loaded.")
        if reset_pin and not any(pad.instance == f"pad_{reset_pin}" and pad.kind == "input"
                                 for pad in plan.pads):
            return BuildCheck(id="startup", label=label, status="failed",
                              detail=f"chip.resetPin '{reset_pin}' is not an input pin.")
        verilog = f"{pdk_root}/{pdk}/libs.ref/sky130_fd_io/verilog"
        self.projects._atomic_write(run / "wafersmith-startup_tb.v", source)  # noqa: SLF001
        log: list[str] = []

        async def collect(line: str) -> None:
            log.append(line)

        await on_log(now_line("simulating the power-up of the pads with the foundry's models."))
        compiled = await self.runtime.run(
            ["iverilog", "-g2005", "-DFUNCTIONAL", "-DUSE_POWER_PINS", "-o",
             "wafersmith-startup.vvp", "wafersmith-startup_tb.v",
             f"{verilog}/sky130_ef_io.v", f"{verilog}/sky130_fd_io.v"],
            run, collect, _stop_signal())
        results = []
        if compiled.returncode == 0:
            for scenario in SCENARIOS:
                if _stop_signal().is_set():
                    break
                lines: list[str] = []

                async def keep(line: str, lines: list[str] = lines) -> None:
                    lines.append(line)

                args = ["vvp", "-n", "wafersmith-startup.vvp"]
                if scenario == "vddio_first":
                    args.append("+vddio_first")
                finished = await self.runtime.run(args, run, keep, _stop_signal())
                log += [f"== {scenario}", *lines]
                result = parse_startup(scenario, "\n".join(lines), names)
                result.completed = result.completed and finished.returncode == 0
                results.append(result)
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-startup.log", "\n".join(log) + "\n")
        self.projects._atomic_write(run / "wafersmith-startup.json", json.dumps({  # noqa: SLF001
            "resetPin": reset_pin, "outputs": outputs,
            "scenarios": [result.__dict__ for result in results]}, indent=2) + "\n")
        if compiled.returncode != 0 or len(results) != len(SCENARIOS) or not all(
                result.completed for result in results):
            reason = ("Icarus Verilog (iverilog) is not available or the pad models did not "
                      "compile" if compiled.returncode != 0 else "a scenario did not complete")
            return BuildCheck(id="startup", label=label, status="missing",
                              detail=f"Power-up simulation could not run: {reason}. "
                                     "See wafersmith-startup.log.")
        first, second = results
        undefined = [name for name, ok in first.defined_at_end.items() if not ok]
        pins = ", ".join(name.removeprefix("pad_") for name in second.undefined_vddio_only)
        if undefined and reset_pin:
            return BuildCheck(
                id="startup", label=label, status="failed", value=len(undefined),
                detail="With VCCD first and reset held, outputs never became defined: "
                       + ", ".join(name.removeprefix("pad_") for name in undefined) + ".")
        notes = []
        if not reset_pin:
            notes.append("No reset pin designated (chip.resetPin): output state after "
                         "power-up depends on core logic and is not verified")
        if second.undefined_vddio_only:
            notes.append(f"No power-on reset: outputs ({pins}) are undefined while VDDIO is "
                         "up and VCCD is not. Board requirement: ramp VCCD no later than "
                         "VDDIO and hold reset active until both rails are stable")
        if notes:
            return BuildCheck(id="startup", label=label, status="review",
                              detail="; ".join(notes) + ". Verified with VCCD first: all "
                              "outputs defined once reset was applied." if reset_pin else
                              "; ".join(notes) + ".")
        return BuildCheck(id="startup", label=label, status="passed",
                          detail="Outputs defined in both supply orders once reset was applied.")

    async def _clock_checks(self, project: ProjectInfo) -> dict[str, BuildCheck]:
        """Clock domains, resets and start values, all from one look at the elaborated RTL."""
        label = CLOCKS
        try:
            report = await cdc.analyze(Path(project.root), project.descriptor, self.runtime,
                                       self.projects._atomic_write,  # noqa: SLF001
                                       _stop_signal())
        except (ValueError, OSError, KeyError) as error:
            return {"cdc": BuildCheck(id="cdc", label=label, status="missing", required=False,
                                      detail=f"Not analysed: {error}")}
        judged = {"cdc": (label, cdc.verdict(report)),
                  "start_values": (STARTS, cdc.start_verdict(report))}
        return {check: BuildCheck(id=check, label=name, status=status, required=True, detail=detail)
                for check, (name, (status, detail)) in judged.items()}

    async def _tt_precheck(self, run: Path, descriptor: dict, pdk_root: str | None,
                           on_log: Callable[[str], Awaitable[None]]) -> BuildCheck:
        """Tiny Tapeout's official precheck (tt-support-tools, pinned) on the built tile."""
        label = "Tiny Tapeout official precheck"
        top = descriptor["design"]["top"]
        sources = {"gds": run / "final" / "gds" / f"{top}.gds",
                   "lef": run / "final" / "lef" / f"{top}.lef",
                   "v": tinytapeout.gate_level_netlist(run, descriptor)}
        missing = [str(path.relative_to(run)) for path in sources.values() if not path.is_file()]
        script = tinytapeout.precheck_script()
        if missing or not pdk_root or not script.is_file():
            return BuildCheck(id="tt_precheck", label=label, status="missing",
                              detail="Precheck inputs unavailable: "
                              + (", ".join(missing) or "PDK root or precheck script"))
        work = run / "wafersmith-tt-precheck"
        shutil.rmtree(work, ignore_errors=True)
        (work / "submission").mkdir(parents=True)
        for suffix, source in sources.items():
            shutil.copy2(source, work / "submission" / f"{top}.{suffix}")
        self.projects._atomic_write(work / "info.yaml", tinytapeout.info_yaml(descriptor))  # noqa: SLF001
        shutil.copy2(script, work / script.name)
        shuttle = tinytapeout.shuttle_of(descriptor)
        manifest = tinytapeout.manifest(verify=False, shuttle=shuttle)
        revision = manifest["sources"]["support"]["commit"]
        log: list[str] = []

        async def collect(line: str) -> None:
            if len(log) < 6000:
                log.append(line)

        await on_log(now_line(
            "running Tiny Tapeout's official precheck "
            f"(tt-support-tools {revision[:7]}, {shuttle.pdk} {shuttle.precheck_pdk[:7]} as the "
            "official precheck installs). This can take several minutes."))
        command = ["bash", script.name, revision, shuttle.pdk, shuttle.precheck_pdk,
                   f"submission/{top}.gds"]
        profile = pdks.node(shuttle.pdk)
        if profile is not None and profile.toolchain is not None:
            shutil.copy2(pdks.own_toolchain_script(), work / pdks.OWN_TOOLCHAIN_SCRIPT)
            command = pdks.own_toolchain_command(profile, "exec", *command)
        result = await self.runtime.run(command, work, collect, _stop_signal())
        self.projects._atomic_write(work / "precheck.log", "\n".join(log) + "\n")  # noqa: SLF001
        results = work / "tool" / "precheck" / "reports" / "results.xml"
        if not results.is_file():
            tail = " ".join(line.strip() for line in log[-3:])[-300:]
            return BuildCheck(id="tt_precheck", label=label, status="missing",
                              detail=f"The precheck did not produce results (exit "
                                     f"{result.returncode}): {tail}")
        outcome = tinytapeout.parse_precheck(results)
        failed = [(name, message) for name, message in outcome if message]
        if failed:
            return BuildCheck(id="tt_precheck", label=label, status="failed",
                              value=len(failed), detail=f"{len(failed)} of {len(outcome)} "
                              "checks failed: " + "; ".join(
                                  f"{name}: {message[:160]}" for name, message in failed[:6]))
        return BuildCheck(id="tt_precheck", label=label, status="passed", value=0,
                          detail=f"All {len(outcome)} official precheck checks passed: "
                                 + ", ".join(name for name, _ in outcome) + ".")

    async def _review_magic(self, work: Path, report: Path | None, gds: str, expected: int,
                            foundry_clean: bool, on_log: Callable[[str], Awaitable[None]],
                            wait: float = 10.0) -> magic_review.Review | None:
        """Which findings of a Magic report are real (chip/magic_review.py). A busy PC can
        fail to start a tool for a moment; that must not cost another build of an hour."""
        if report is None:
            return None

        async def command(args: list[str], where: Path) -> int:
            lines: deque[str] = deque(maxlen=3)

            async def collect(line: str) -> None:
                lines.append(line)

            for attempt in range(MEASURE_TRIES):
                if attempt:
                    await asyncio.sleep(wait)
                if _stop_signal().is_set():
                    break
                lines.clear()
                try:
                    done = await self.runtime.run(args, where, collect, _stop_signal())
                except (RuntimeUnavailable, OSError) as error:
                    reason = str(error)
                else:
                    if done.returncode == 0:
                        return 0
                    reason = f"KLayout ended with code {done.returncode}: {' '.join(lines)}"
                if _stop_signal().is_set():
                    break
                await on_log("[nanomuck] The N-wells of the finished chip could not be measured "
                             f"(try {attempt + 1} of {MEASURE_TRIES}): {reason[:300]}")
            return 1  # the findings stay unchecked; every other result is kept

        return await magic_review.review(work, report, gds, wafer_space.TOP, expected,
                                         foundry_clean, command)

    async def _ws_magic_check(self, run: Path,
                              on_log: Callable[[str], Awaitable[None]]) -> BuildCheck | None:
        """The Magic DRC result of a wafer.space chip, with every finding judged. None when
        there is nothing to judge: no findings, or a result that is missing or not proven,
        which the ordinary evidence rules then report."""
        metrics = build_evidence._read_json(run / "final" / "metrics.json")  # noqa: SLF001
        provenance = build_evidence.Provenance(run)
        count = metrics.get("magic__drc_error__count")
        if not isinstance(count, int | float) or count <= 0 or provenance.check(
                "magic__drc_error__count", count)[1]:
            return None
        foundry = metrics.get("klayout__drc_error__count")
        clean = (isinstance(foundry, int | float) and foundry == 0
                 and provenance.check("klayout__drc_error__count", foundry)[1] is None)
        step = build_evidence._latest_step(run, "magic-drc")  # noqa: SLF001
        await on_log(now_line(f"checking whether Magic's {count:g} finding(s) are real. "
                              "This can take several minutes."))
        review = await self._review_magic(
            run, step / "reports" / "drc.magic.rpt" if step else None,
            f"final/gds/{wafer_space.TOP}.gds", int(count), clean, on_log)
        return wafer_space.magic_check(review, int(count))

    async def _ws_precheck(self, run: Path, descriptor: dict,
                           on_log: Callable[[str], Awaitable[None]]) -> BuildCheck:
        """wafer.space's official precheck (pinned) on the built chip, on its own PDK."""
        ws_run = wafer_space.run_of(descriptor)
        slot = wafer_space.slot_of(descriptor)
        gds = run / "final" / "gds" / f"{wafer_space.TOP}.gds"
        if not gds.is_file():
            return BuildCheck(id="ws_precheck", label="wafer.space official precheck",
                              status="missing", detail="The final GDS is missing.")
        work = run / "wafersmith-ws-precheck"
        shutil.rmtree(work, ignore_errors=True)
        shutil.copytree(wafer_space.assets(ws_run) / "precheck", work / "tool")
        shutil.copy2(tinytapeout.runtime_script(wafer_space.SCRIPT), work / wafer_space.SCRIPT)
        manifest = wafer_space.manifest(ws_run, verify=False)
        log: deque[str] = deque(maxlen=4000)  # the tail; the precheck keeps its own logs

        async def collect(line: str) -> None:
            log.append(line)
            if "[nanomuck]" in line or "Running '" in line:
                await on_log(line)

        await on_log(now_line(
            "running wafer.space's official precheck "
            f"({manifest['sources']['precheck']['tag']}, gf180mcuD {ws_run.precheck_pdk[:7]}, "
            f"slot {slot}"
            + (", chip-on-board checks" if wafer_space.uses_cob(descriptor) else "")
            + "). It checks the whole chip again and can take a long time."))
        check_resources = descriptor["asic"].get("resources", {})
        result = await self.runtime.run(
            ["env", f"SB_CHECK_THREADS={check_resources.get('threads', 'max')}",
             f"SB_CHECK_WORKERS={check_resources.get('klayoutWorkers', 1)}",
             "bash", wafer_space.SCRIPT, "tool", ws_run.precheck_pdk, "precheck",
             "tool", f"../final/gds/{wafer_space.TOP}.gds", slot, wafer_space.TOP, "out",
             "cob" if wafer_space.uses_cob(descriptor) else "no-cob"],
            work, collect, _stop_signal())
        text = "\n".join(log)
        self.projects._atomic_write(work / "precheck.log", text + "\n")  # noqa: SLF001
        steps = work / "out" / "runs" / "precheck"
        review = None
        if warned := wafer_space.precheck_magic_warnings(steps, result.returncode):
            # Its KLayout check is clear (precheck_magic_warnings), so only Magic is in question.
            review = await self._review_magic(
                work, next(iter(sorted(steps.glob("*-magic-drc/reports/drc.magic.rpt"))), None),
                f"../final/gds/{wafer_space.TOP}.gds", warned, True, on_log)
        return wafer_space.precheck_check(text, result.returncode, steps, review)

    async def _fill_check(self, run: Path, top: str, pdk: str, pdk_root: str | None,
                          on_log: Callable[[str], Awaitable[None]]) -> BuildCheck:
        """Foundry KLayout deck on the final GDS with fill merged into the drawing layers.

        The PDK deck reads drawing datatypes only, while fill (datatype 99) is ordinary mask
        geometry; merging makes the deck check the fill with the design's rules."""
        label = "Metal fill (foundry deck, fill merged)"
        gds = run / "final" / "gds" / f"{top}.gds"
        if not pdk_root or not gds.is_file():
            return BuildCheck(id="fill_drc", label=label, status="missing",
                              detail="The final GDS or the PDK root is unavailable.")
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-fill-merge.py", FILL_MERGE_SCRIPT)
        log: list[str] = []

        async def collect(line: str) -> None:
            if len(log) < 4000:
                log.append(line)

        await on_log(now_line("checking the metal fill with the foundry KLayout deck. "
                              "This can take several minutes."))
        merged = await self.runtime.run(
            ["klayout", "-b", "-r", "wafersmith-fill-merge.py", "-rd",
             f"input={gds.relative_to(run).as_posix()}", "-rd",
             "output=wafersmith-fill-merged.gds"], run, collect, _stop_signal())
        report = run / "wafersmith-fill-drc.lyrdb"
        report.unlink(missing_ok=True)
        checked = None
        if merged.returncode == 0:
            checked = await self.runtime.run(
                ["klayout", "-b", "-zz", "-r", f"{pdk_root}/{pdk}/{FOUNDRY_DECK}",
                 "-rd", "input=wafersmith-fill-merged.gds", "-rd", f"topcell={top}",
                 "-rd", f"report={report.name}", "-rd", "feol=1", "-rd", "beol=1",
                 "-rd", "floating_metal=0", "-rd", "offgrid=1", "-rd", "seal=1",
                 "-rd", "threads=8"], run, collect, _stop_signal())
        (run / "wafersmith-fill-merged.gds").unlink(missing_ok=True)
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-fill-drc.log", "\n".join(log) + "\n")
        ran_beol = any("BEOL section" in line for line in log)
        if checked is None or checked.returncode != 0 or not report.is_file() or not ran_beol:
            return BuildCheck(id="fill_drc", label=label, status="missing",
                              detail="The fill check did not complete; see "
                                     "wafersmith-fill-drc.log.")
        findings = klayout_markers(report)
        if findings:
            rules, boxes = [rule for rule, _, _ in findings], [box for _, _, box in findings]
            placed = (None if any(math.isnan(value) for box in boxes for value in box)
                      else await asyncio.to_thread(filler_at, gds, top, boxes, rules))
            return BuildCheck(
                id="fill_drc", label=label, status="failed", value=len(findings),
                detail=(fill_findings_text(rules, placed) if placed is not None else
                        f"{len(findings)} finding(s) with fill merged: " + ", ".join(
                            f"{rule} x{rules.count(rule)}" for rule in sorted(set(rules)))))
        return BuildCheck(id="fill_drc", label=label, status="passed", value=0,
                          detail="0 findings with fill (datatype 99) merged into the drawing "
                                 "layers; FEOL and BEOL sections ran.")

    async def _prove_ring(self, run: Path, top: str, pdk: str, pdk_root: str | None,
                          footprints: list[Footprint], macros: dict[str, LefMacro],
                          findings: list[ring_proof.Finding], def_text: str,
                          on_log: Callable[[str], Awaitable[None]],
                          ) -> tuple[ring_proof.Rails | None, list[ring_proof.Verdict]]:
        """Follow the supply rails and check Magic's findings again on the real layout.

        Uses the last layout before metal fill: fill is verified separately, and re-reading a
        filled GDS takes tens of minutes in Magic."""
        sealed = build_evidence._latest_step(run, "klayout-sealring")  # noqa: SLF001
        filler = build_evidence._latest_step(run, "klayout-filler")  # noqa: SLF001
        gds = run / "final" / "gds" / f"{top}.gds"
        if build_evidence.step_performed(filler) and sealed and (sealed / f"{top}.gds").is_file():
            gds = sealed / f"{top}.gds"
        rails = windows = None
        areas = ring_proof.merged(ring_proof.grown(finding.box, ring_proof.MARGIN)
                                  for finding in findings)
        alone: list[tuple[str, Box]] = []
        near: list[list[tuple[Footprint, int]]] = []
        for area in areas:
            pads = []
            for pad in ring_proof.pads_near(area, footprints):
                place = ring_proof.grown(ring_proof.to_cell(area, pad, macros[pad.master]),
                                         ring_proof.ALONE_MARGIN)
                single = (pad.master, tuple(round(value, 3) for value in place))
                if single not in alone:
                    alone.append(single)
                pads.append((pad, alone.index(single)))
            near.append(pads)
        if pdk_root and gds.is_file() and not _stop_signal().is_set():
            name = gds.relative_to(run).as_posix()
            await on_log(now_line("following every supply rail through the metal of the pad "
                                  "ring. This can take several minutes."))
            rails = await self._follow_rails(
                run, ring_proof.ring_plan(name, top, footprints, macros, [
                    (finding.box, ring_proof.layer_of(finding.rule)) for finding in findings]))
            if areas and not _stop_signal().is_set():
                await on_log(now_line(
                    f"checking {len(findings)} Magic finding(s) at pad cells again on the real "
                    "layout. This can take several minutes."))
                windows = await self._check_real_layout(
                    run, ring_proof.recheck_script(name, top, areas, alone),
                    len(areas), len(alone), pdk, pdk_root,
                    {top: die_size(def_text), **{
                        master: (macros[master].width, macros[master].height)
                        for master, _ in alone}})
        verdicts = []
        for index, finding in enumerate(findings):
            own: dict[str, list[Box]] | None = None
            new: dict[str, list[Box]] = {}
            if windows is not None:
                reach = ring_proof.grown(finding.box, ring_proof.MARGIN)
                number = next(n for n, area in enumerate(areas)
                              if ring_proof.touches(reach, area))
                here = ring_proof.Window({
                    rule: kept for rule, boxes in windows[0][number].rules.items()
                    if (kept := [box for box in boxes if ring_proof.touches(box, reach)])})
                own, new = ring_proof.split_window(here, [
                    (pad, macros[pad.master], windows[1][single]) for pad, single in near[number]])
            layer = ring_proof.layer_of(finding.rule)
            generated = (finding.check == "illegal_overlap" and layer is not None
                         and generated_metal_near(def_text, layer, finding.box))
            verdicts.append(ring_proof.judge(finding, own, new, rails, index, generated))
        return rails, verdicts

    async def _follow_rails(self, run: Path, plan: str) -> ring_proof.Rails | None:
        """Run RING_SCRIPT in KLayout; None when it gave no result."""
        lines: list[str] = []

        async def collect(line: str) -> None:
            if len(lines) < 4000:
                lines.append(line)

        output = run / "wafersmith-ring.json"
        output.unlink(missing_ok=True)
        self.projects._atomic_write(run / "wafersmith-ring-plan.json", plan)  # noqa: SLF001
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-ring.py", ring_proof.RING_SCRIPT)
        result = await self.runtime.run(["klayout", "-b", "-r", "wafersmith-ring.py"], run,
                                        collect, _stop_signal())
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-ring.log", "\n".join(lines) + "\n")
        if result.returncode != 0 or not output.is_file():
            return None
        return ring_proof.read_rails(output.read_text(encoding="utf-8"))

    async def _check_real_layout(self, run: Path, script: str, areas: int, alone: int, pdk: str,
                                 pdk_root: str, sizes: dict[str, tuple[float, float]],
                                 ) -> tuple[list[ring_proof.Window],
                                            list[ring_proof.Window]] | None:
        """Run Magic's full rule set on the real layout; None when it did not finish, or had no
        cell of the right size to look at."""
        path = run / "wafersmith-window-drc.tcl"
        self.projects._atomic_write(path, script)  # noqa: SLF001
        rcfile = f"{pdk_root}/{pdk}/libs.tech/magic/{pdk}.magicrc"
        lines: list[str] = []

        async def collect(line: str) -> None:
            lines.append(line)

        result = await self.runtime.run(
            ["env", f"PDK_ROOT={pdk_root}", f"PDK={pdk}", "magic", "-dnull", "-noconsole",
             "-rcfile", rcfile, path.name], run, collect, _stop_signal())
        self.projects._atomic_write(  # noqa: SLF001
            run / "wafersmith-window-drc.log", "\n".join(lines) + "\n")
        if result.returncode != 0:
            return None
        return ring_proof.parse_recheck(lines, areas, alone, sizes)

    async def _copy_run_back(self, job: Job, design_dir: Path, work_dir: str,
                             result: ProcessResult,
                             on_log: Callable[[str], Awaitable[None]],
                             cancel: asyncio.Event) -> bool:
        """Brings what LibreLane made from Linux to the project, also after a stop: the steps that
        have ended are worth keeping. The signal of the stop is set by then, so the copy has one of
        its own, with a time limit. The Linux folder goes only when the project has its files."""
        if result.cancelled:
            await on_log(
                "[nanomuck] Stopping. The finished steps are being copied to the project.")
        else:
            await on_log(now_line("copying the files of the build from Linux into the project."))
        (design_dir / "runs").mkdir(parents=True, exist_ok=True)
        give_up = asyncio.Event()

        async def limit() -> None:
            await cancel.wait()
            await asyncio.sleep(COPY_AFTER_STOP)
            give_up.set()

        watch = asyncio.create_task(limit())
        try:
            copy = await self.runtime.run(
                ["bash", "-c", COPY_RUN_BACK, "nanomuck-copy-back", f"{work_dir}/runs/{job.id}"],
                design_dir, on_log, give_up)
            copied, code = copy.returncode == 0 and not copy.cancelled, copy.returncode
        except (RuntimeUnavailable, OSError) as error:
            copied, code = False, None
            await on_log(f"[nanomuck] {error}")
        finally:
            watch.cancel()
        if copied or (code == NOTHING_TO_COPY and result.returncode != 0):
            await self.runtime.run(["rm", "-rf", work_dir], design_dir, on_log, asyncio.Event())
            await self.ensure_debug_alias(job.id, design_dir)
        else:
            await on_log("[nanomuck] The steps of this build could not all be copied to the "
                         f"project. They are still in Linux, in {work_dir}.")
        if copied and result.cancelled:
            ended = len(list((design_dir / "runs" / job.id).glob("[0-9]*-*/state_out.json")))
            await on_log(f"[nanomuck] Finished steps kept in the project: {ended}.")
        return copied

    async def ensure_debug_alias(self, job_id: str, design_dir: Path) -> bool:
        """Point the run's former WSL scratch path at its copied-back outputs.

        Step COMMANDS, config.json and state files contain absolute scratch paths; the
        alias keeps them valid for manual debugging after the scratch copy is removed.
        Only applies to the managed WSL runtime and never replaces a real directory.
        """
        if self.runtime.status().type != "wsl" or not design_dir.is_dir():
            return False
        alias = scratch_directory(job_id, design_dir / "runs" / job_id)
        result = await self.runtime.run(
            ["bash", "-c", 'if [ -e "$1" ] && [ ! -L "$1" ]; then exit 3; fi; '
             'ln -sfn "$PWD" "$1"', "debug-alias", alias],
            design_dir, _ignore_line, asyncio.Event(),
        )
        return result.returncode == 0

    STEP_STAGES = (  # LibreLane step slug fragment -> IDE stage (first match wins)
        ("lint", "lint"), ("yosys", "synthesis"), ("synthesis", "synthesis"),
        # Before "antenna" and "placement": these two run ahead of the floorplan, and a stage
        # once reached is kept, so a placement failure used to be reported under routing.
        ("checkmacro", "floorplan"), ("manualmacro", "floorplan"),
        ("stamidpnr", None), ("staprepnr", None),          # mid-flow STA: no stage change
        ("stapostpnr", "sta"), ("rcx", "sta"), ("irdrop", "sta"),
        ("pdn", "pdn"), ("cts", "cts"), ("resizertimingpostcts", "cts"),
        ("globalrouting", "routing"), ("detailedrouting", "routing"), ("antenna", "routing"),
        ("fillinsertion", "routing"), ("wirelength", "routing"), ("disconnectedpins", "routing"),
        ("trdrc", "routing"),
        ("placement", "placement"), ("repairdesignpostgpl", "placement"),
        ("floorplan", "floorplan"), ("ioplacement", "floorplan"), ("tapendcap", "floorplan"),
        ("macro", "floorplan"), ("padring", "floorplan"),
        ("reportmanufacturability", "gds"),
        ("magic", "drc_lvs"), ("klayout", "drc_lvs"), ("netgen", "drc_lvs"), ("lvs", "drc_lvs"),
        ("drc", "drc_lvs"), ("xor", "drc_lvs"), ("spice", "drc_lvs"),
    )
    STEP_DIR_IN_LINE = re.compile(r"runs/[^/\s'\"]+/\d+-([a-z0-9_-]+)")
    STEP_ID_IN_LINE = re.compile(r"running '([a-z0-9]+)\.([a-z0-9]+)'")

    @classmethod
    def _stage_from_line(cls, line: str) -> str | None:
        """The IDE stage a log line belongs to, from what LibreLane states explicitly: the
        step directory it works in (``runs/<id>/43-openroad-detailedrouting/...``) or the step
        it starts (``Running 'OpenROAD.DetailedRouting'``). Free-text keywords are never used:
        the router mentions ``-output_drc`` and DRC counts, and a power-grid warning ends in
        "you may ignore these if LVS passes"; both used to switch the stage to DRC & LVS
        while routing was still running."""
        lowered = line.lower()
        step = cls.STEP_DIR_IN_LINE.search(lowered)
        slug = step[1] if step else None
        if slug is None and (started := cls.STEP_ID_IN_LINE.search(lowered)):
            slug = f"{started[1]}-{started[2]}"
        if slug is None:
            return None
        return next((stage for fragment, stage in cls.STEP_STAGES if fragment in slug), None)

    @staticmethod
    def _category(stage: str) -> str:
        return {
            "synthesis": "synthesis",
            "sta": "timing",
            "placement": "placement",
            "routing": "routing",
            "drc_lvs": "drc",
        }.get(stage, "runtime")

    @staticmethod
    def _collect_artifacts(root: Path, output_root: Path) -> list[JobArtifact]:
        patterns = (
            ("final/metrics.json", "application/json"),
            ("resolved.json", "application/json"),
            ("final/gds/*.gds", "application/octet-stream"),
            ("final/layout-preview.png", "image/png"),
            ("final/lef/*.lef", "text/plain"),
            ("final/nl/*.nl.v", "text/plain"),
            ("final/odb/*.odb", "application/octet-stream"),
            ("*-openroad-sta*/*/*.rpt", "text/plain"),
        )
        artifacts: list[JobArtifact] = []
        for pattern, media_type in patterns:
            for path in sorted(output_root.glob(pattern)):
                if path.is_file():
                    artifacts.append(
                        JobArtifact(
                            name=path.name,
                            path=path.relative_to(root).as_posix(),
                            mediaType=media_type,
                        )
                    )
        return artifacts

    @staticmethod
    def _parse_metrics(path: Path) -> FlowMetrics:
        raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))

        def value(*keys: str) -> Any:
            return next((raw[key] for key in keys if key in raw and raw[key] is not None), None)

        def number(*keys: str) -> float | None:
            candidate = value(*keys)
            try:
                return float(candidate) if candidate is not None else None
            except (TypeError, ValueError):
                return None

        def integer(*keys: str) -> int | None:
            candidate = number(*keys)
            return int(candidate) if candidate is not None else None

        return FlowMetrics(
            wns=build_evidence.timed_slack(number("timing__setup__ws", "timing__setup__wns")),
            tns=number("timing__setup__tns"),
            areaUm2=number("design__instance__area"),
            cellCount=integer("design__instance__count"),
            utilizationPercent=number("design__instance__utilization", "design__core__utilization"),
            wirelengthUm=number("route__wirelength"),
            drcCount=integer("route__drc_errors", "signoff__drc__errors"),
        )


def _frame(descriptor: dict[str, Any]) -> chip_size.Frame | None:
    """The tile or the slot that the target of this project gives it. Its size is not free."""
    tile, slot = tinytapeout.target_of(descriptor), wafer_space.target_of(descriptor)
    boxes: dict[str, list[float]] = {}
    with suppress(tinytapeout.TargetError, wafer_space.TargetError, OSError, ValueError, KeyError):
        if tile is not None:
            shuttle = tinytapeout.shuttle_of(descriptor)
            boxes = {name: tinytapeout.tile_area(name, shuttle) for name in shuttle.tiles}
        elif slot is not None:
            boxes = {one["name"]: one["dieArea"] for one in wafer_space.status(descriptor)["slots"]}
    sizes = {name: (float(box[2]) - float(box[0]), float(box[3]) - float(box[1]))
             for name, box in boxes.items()}
    if tile is not None:
        return chip_size.Frame("tile", tile.get("tiles", "1x1"), "Tile size in Tiny Tapeout",
                               "tools.tinytapeout", sizes)
    return None if slot is None else chip_size.Frame(
        "slot", slot.get("slot", "0p5x0p5"), "Slot in wafer.space", "tools.waferspace", sizes)


def _more_room(descriptor: dict[str, Any], run: Path, pins: bool = False
               ) -> dict[str, str | None]:
    """What to do when a build needs more room, and where: a press on the problem opens it. No
    window has the size of a block. ``pins``: it was the pins that did not fit."""
    if frame := _frame(descriptor):
        return {"action": frame.action, "hint": frame.hint(chip_size.fill_of(run))}
    fixed = chip_size.fixed_by(descriptor, pins)   # a variable, which is among the build settings
    return {"action": None if descriptor.get("block") else
            "tools.chip" if "chip" in descriptor and not fixed else "settings.asic",
            "hint": chip_size.larger(descriptor, run, pins)}


def no_place(run: Path, descriptor: dict[str, Any]) -> Reason | None:
    """Why a build ended whose gates found no place, with a size to try, or None."""
    errors = chip_size.errors_of(run)
    if chip_size.TOO_MANY not in errors and chip_size.NO_PLACE not in errors:
        return None
    frame, fill = _frame(descriptor), chip_size.fill_of(run)
    said = (too_full(run, frame.name, frame.kind, frame.larger(fill) == []) if frame else
            too_full(run, None))
    todo = _more_room(descriptor, run)
    if said is None and chip_size.NO_PLACE in errors:
        share = (f" They take about {100 * fill.gates / fill.room:.0f} % of the room."
                 if fill and fill.known else "")
        what = frame.kind if frame else chip_size.what(descriptor)
        said = (f"Detailed placement found no place for some of the gates.{share} Two usual "
                f"reasons: the {what} is too small for its gates and the ones that the build adds, "
                "or too many gates stand in one spot, because of a hard block or a high placement "
                "density.")
        if fill and fill.known:   # there is room, so a larger chip is the second thing to try
            todo["hint"] = ("Lower the placement density first, under Key parameters in the ASIC "
                            f"flow panel. If that is not enough: {todo['hint']}")
    return Reason(said, **todo) if said else None
