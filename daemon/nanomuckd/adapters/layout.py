from __future__ import annotations

import asyncio
import json
import re
import shutil
from collections import Counter
from collections.abc import Awaitable, Callable
from pathlib import Path

from nanomuckd import magic_parts, pdks
from nanomuckd.adapters import klayout_checks, lvs_judge, pnp_size
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.chip import magic_review
from nanomuckd.models import Job, JobArtifact, ProjectInfo, ToolStatus
from nanomuckd.projects import ProjectService
from nanomuckd.runtime import Runtime, RuntimeUnavailable

MEDIA = {".png": "image/png", ".json": "application/json", ".gds": "application/gdsii",
         ".lyrdb": "application/xml"}
LAYOUT_NODES = tuple(name for name, profile in pdks.NODES.items() if profile.physical)
# The technology and layer files of KLayout are for its window; no check reads them.
CHECK_FILES = ("Magic configuration", "Netgen setup", "KLayout DRC rules", "KLayout LVS rules")
# All rules of the kit. Without this line Magic checks only its "fast" ones. LibreLane's
# scripts/magic/drc.tcl sets the same, and Magic answers with FULL_RULES.
FULL_RULES = 'DRC style is now "drc(full)"'
UNKNOWN_LAYER = re.compile(r'Unrecognized layer \(type\) name "([^"]+)"')
UNREAD_PART = re.compile(r"(?:File|Cell) (\S+?)(?:\.mag)? (?:couldn't be read|is unavailable)")


def title(pdk: str) -> str:
    return "SKY130A" if pdk == "sky130A" else pdks.NODES[pdk].title


async def missing_file(pdk: str, runtime: Runtime, *labels: str) -> str | None:
    """What is not installed of a node's files for layout (``labels``: only these), or None."""
    if pdk not in LAYOUT_NODES:
        return f"{pdk} has no layout support in NanoMuck."
    profile = pdks.NODES[pdk]
    if profile.toolchain and not await pdks.own_toolchain_ready(profile, runtime):
        return (f"{profile.title} needs its own tools ({profile.toolchain.download}), which are "
                f"not there yet. {pdks.install_hint(profile)}")
    for label, path in pdks.physical_files(pdk, runtime).items():
        if label in (labels or CHECK_FILES) and not await runtime.path_is_file(path):
            return f"{profile.title} {label} is missing: {path}. {pdks.install_hint(profile)}"
    return None


def magic_command(pdk: str, magic: pdks.Magic, script: str) -> list[str]:
    """Magic with the node's files, for a ``script`` that is named from the project folder.

    prlimit: Magic warns when it may open more than 1024 files at once (the limit of the Tcl
    version it is built with), and WSL allows more.
    """
    return pdks.tool_command(
        pdk, "env", f"PDK_ROOT={magic.root}", "prlimit", "--nofile=1024:1024",
        magic.program, "-dnull", "-noconsole", "-rcfile", magic.configuration, script,
        script=f"{script.rpartition('/')[0]}/{pdks.OWN_TOOLCHAIN_SCRIPT}")


def copy_own_tools(pdk: str, run_dir: Path) -> None:
    """Puts the script that starts a node's own tools into the run, if the node has any."""
    if pdks.NODES[pdk].toolchain:
        shutil.copy2(pdks.own_toolchain_script(), run_dir / pdks.OWN_TOOLCHAIN_SCRIPT)


# Magic makes two mistakes with the PNP transistors of this process: it reports that their N-well is
# missing (``magic_review``), and it writes one model name for all sizes (``pnp_size``).
HAS_PNP_MISTAKES = "gf180mcuD"
PLACES = "magic-drc.rpt"
OUTLINE = "block.lef"  # what a chip needs to place this layout as a block (block_files)


def finding_lines(places: str | None) -> str:
    """Magic's findings by rule. ``places``: also each place in micrometres into this file."""
    rule = '  puts stdout "SB_DRC_RULE=[llength $boxes] $why"\n'
    if places is None:
        return "foreach {why boxes} [drc listall why] {\n" + rule + "}\n"
    return (
        f"set places [open {places} w]\nset scale [cif scale out]\n"
        "foreach {why boxes} [drc listall why] {\n" + rule
        + "  puts $places $why\n  foreach box $boxes {\n    set line {}\n"
        "    foreach value $box {append line [format { %.3fum} [expr {$scale * $value}]]}\n"
        "    puts $places $line\n  }\n}\nclose $places\n")


async def _not_in_the_kit(pdk: str, kit: str, names: list[str], runtime: Runtime, folder: Path,
                          cancel: asyncio.Event) -> list[str]:
    """``names`` without those that Magic finds in the libraries of the kit by the name alone."""
    asked = [word for name in names for word in ("-o", "-name", f"{name}.mag")][1:]
    there: set[str] = set()

    async def collect(line: str) -> None:
        there.add(line.strip().rpartition("/")[2].removesuffix(".mag"))

    await runtime.run(["find", "-L", f"{kit}/{pdk}/libs.ref", "-maxdepth", "3", "(", *asked, ")"],
                      folder, collect, cancel)
    return [name for name in names if name not in there]


async def copy_parts(pdk: str, kit: str, runtime: Runtime, root: Path, source: Path, run_dir: Path,
                     cell: str, on_log: Callable[[str], Awaitable[None]],
                     cancel: asyncio.Event) -> None:
    """Puts the parts of the drawing into the run, where Magic looks for them (``magic_parts``)."""
    parts = await asyncio.to_thread(magic_parts.parts, root, source)
    named = source.relative_to(root).as_posix()
    beside = named.rpartition("/")[0]
    if parts.too_many:
        raise SimulationFailed(f"{named} has more than {magic_parts.MOST_PARTS} different parts. "
                               "NanoMuck cannot check a drawing with so many.")
    missing = parts.missing and await _not_in_the_kit(
        pdk, kit, parts.missing, runtime, root, cancel)
    if missing and not cancel.is_set():
        raise SimulationFailed(
            f"These parts of the drawing were not found: {', '.join(missing)}. Looked in "
            f"{f'{beside}/ and in ' if beside else ''}the project folder. Put their .mag files "
            "beside the drawing.")
    if any(target.rpartition("/")[2] == f"{cell}.mag" for target in parts.found):
        raise SimulationFailed(
            f"{named} uses a part with the name {cell}, but the project settings give this name "
            f"to the whole drawing. Its cell is {source.stem}: change it in Project settings.")
    for target, part in parts.found.items():
        (run_dir / target).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(part, run_dir / target)
    for copy, content in parts.rewritten.items():
        (run_dir / (copy or f"{cell}.mag")).write_bytes(content)
    for name in parts.seen_twice:
        first = next((part for part in parts.found.values()
                      if part.stem.casefold() == name.casefold()), source.resolve())
        place = first.parent.relative_to(root.resolve()).as_posix()
        await on_log(f"[nanomuck] {name}.mag is in {place}/ and in the project folder; the one in "
                     f"{place}/ is used.")


def unread_parts(names: set[str], source: str) -> str:
    return (f"Magic could not read the part {', '.join(sorted(names))} of {source}. It leaves it "
            "out, so no check of this drawing would be complete")


async def first_ready(probe: Callable[[str], Awaitable[ToolStatus]]) -> ToolStatus:
    """The status for no node in particular: the first node that is ready, else SKY130's."""
    statuses = []
    for pdk in LAYOUT_NODES:
        statuses.append(await probe(pdk))
        if statuses[-1].available:
            return statuses[-1]
    return statuses[0]


class LayoutVerificationAdapter:
    """Design rules (Magic and the foundry's KLayout deck), extraction and LVS of a layout."""

    def __init__(self, runtime: Runtime, projects: ProjectService) -> None:
        self.runtime = runtime
        self.projects = projects

    async def probe(self, pdk: str | None = None) -> ToolStatus:
        if pdk is None:
            return await first_ready(self.probe)
        magic = await pdks.magic_for(pdk, self.runtime) if pdk in LAYOUT_NODES else None
        return await self._status(pdk, magic)

    async def _status(self, pdk: str, magic: pdks.Magic | None) -> ToolStatus:
        """``probe`` for the Magic that is going to run."""
        own = pdks.NODES[pdk].toolchain if pdk in pdks.NODES else None
        # WSL can transiently reject multiple simultaneous cold-start probes.
        tools = {} if own else {
            name: (magic.version if name == "Magic" and magic else None)
            or await self.runtime.tool_version(name.lower())
            for name in ("Magic", "Netgen", "KLayout")
        }
        absent = [name for name, version in tools.items() if not version]
        missing = f"missing: {', '.join(absent)}." if absent else await missing_file(
            pdk, self.runtime)
        versions = f"LibreLane {own.label}" if own else ", ".join(filter(None, tools.values()))
        return ToolStatus(
            name="layout-verification", available=missing is None, version=versions or None,
            detail=(f"Layout verification is unavailable; {missing}" if missing
                    else f"Magic, Netgen, KLayout, and {title(pdk)} are ready.")
        )

    def _measure(self, on_log: Callable[[str], Awaitable[None]],
                 cancel: asyncio.Event) -> Callable[[list[str], Path], Awaitable[int]]:
        """Runs the measurement of ``magic_review``. Without an answer every finding counts."""
        async def command(words: list[str], folder: Path) -> int:
            lines: list[str] = []

            async def collect(line: str) -> None:
                lines.append(line)

            try:
                done = await self.runtime.run(words, folder, collect, cancel)
            except (RuntimeUnavailable, OSError) as error:
                lines, code = [str(error)], 1
            else:
                code = done.returncode
            if code and not cancel.is_set():
                await on_log("[nanomuck] KLayout could not measure the N-wells: "
                             f"{' '.join(lines[-3:])[:300]}")
            return code

        return command

    async def run(
        self,
        job: Job,
        project: ProjectInfo,
        cancel: asyncio.Event,
        on_stage: Callable[[str, list[str] | None], Awaitable[None]],
        on_log: Callable[[str], Awaitable[None]],
    ) -> list[JobArtifact]:
        layout = project.descriptor.get("layout")
        if not layout:
            raise SimulationFailed("This project does not define a physical layout.")
        pdk = layout["pdk"]
        if pdk not in LAYOUT_NODES:
            raise SimulationFailed((await self.probe(pdk)).detail)
        magic = await pdks.magic_for(pdk, self.runtime)
        status = await self._status(pdk, magic)
        if not status.available:
            raise SimulationFailed(status.detail)
        job.toolVersions[status.name] = status.version or "unknown"
        if magic.warning:
            await on_log(f"[nanomuck] {magic.warning}")
        root = Path(project.root)
        source = self.projects._inside_root(project.root, layout["source"])  # noqa: SLF001
        if not source.is_file():
            raise SimulationFailed(f"Layout source does not exist: {layout['source']}")
        files = pdks.physical_files(pdk, self.runtime)
        technology = re.search(r"(?m)^tech (\S+)", source.read_text(encoding="utf-8",
                                                                    errors="replace")[:500])
        wanted = pdks.NODES[pdk].physical.magic_tech
        if technology and technology[1] != wanted:
            raise SimulationFailed(f"{layout['source']} is drawn for {technology[1]}, but the "
                                   f"project settings name {pdk} (technology {wanted}).")
        reference = layout["reference"]
        if "spice" in reference:
            reference_file = self.projects._inside_root(project.root, reference["spice"])  # noqa: SLF001
            if not reference_file.is_file():
                raise SimulationFailed(f"Layout reference does not exist: {reference['spice']}")
            reference_spice = reference_file.relative_to(root).as_posix()
        else:
            library = reference["library"]
            reference_spice = (f"{pdks.pdk_root(pdk, self.runtime)}/{pdk}/libs.ref/{library}/"
                               f"spice/{library}.spice")

        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        relative_run = run_dir.relative_to(root).as_posix()
        copy_own_tools(pdk, run_dir)
        shutil.copy2(source, run_dir / f"{layout['cell']}.mag")
        await copy_parts(pdk, magic.root, self.runtime, root, source, run_dir, layout["cell"],
                         on_log, cancel)
        if cancel.is_set():
            return []

        async def step(stage: str, command: list[str], folder: Path,
                       log: Callable[[str], Awaitable[None]], failure: str) -> bool:
            """Runs one tool. False: the run was cancelled."""
            await on_stage(stage, command)
            result = await self.runtime.run(command, folder, log, cancel)
            if not result.cancelled and result.returncode != 0:
                raise SimulationFailed(failure)
            return not result.cancelled

        def keep(*names: str) -> None:
            job.artifacts = [*job.artifacts, *(
                JobArtifact(name=name, path=f"{relative_run}/{name}",
                            mediaType=MEDIA.get(Path(name).suffix, "text/plain"))
                for name in names if (run_dir / name).is_file())]

        async def rules(stage: str, command: list[str], log_name: str,
                        failure: str) -> list[str] | None:
            """Runs a KLayout rule deck. Its thousands of lines go into a file of their own."""
            lines: list[str] = []

            async def collect(line: str) -> None:
                lines.append(line)

            try:
                return lines if await step(stage, command, run_dir, collect,
                                           f"{failure}; see {log_name}") else None
            finally:
                self.projects._atomic_write(  # noqa: SLF001
                    run_dir / log_name, "\n".join(lines) + "\n")
                keep(log_name)

        # Magic: design rules, the drawn circuit, and the layout as GDSII. "extract do local" must
        # not stand here: it cancels "extract path", and the .ext files then land in the project.
        # The rules come last: after the full rules Magic 8.3.623 no longer finds the resistors.
        # A fault while the outline is written must not end the script before the rules: "catch".
        magic_script = run_dir / "verify.tcl"
        self.projects._atomic_write(magic_script, (  # noqa: SLF001
            f"load {relative_run}/{layout['cell']}.mag\nselect top cell\nexpand\n"
            f"extract path {relative_run}/extfiles\n"
            "extract all\next2spice lvs\next2spice cthresh infinite\n"
            f"ext2spice -p {relative_run}/extfiles -o {relative_run}/extracted.spice\n"
            "ext2spice cthresh 0.1\n"
            f"ext2spice -p {relative_run}/extfiles -o {relative_run}/parasitic.spice\n"
            f"gds write {relative_run}/layout.gds\n"
            f"if {{[catch {{lef write {relative_run}/{OUTLINE} -pinonly}} fault]}} "
            "{puts stdout $fault}\n"
            "drc euclidean on\ndrc style drc(full)\ndrc check\ndrc catchup\n"
            'set drccount [drc list count total]\nputs stdout "SB_DRC_COUNT=$drccount"\n'
            + finding_lines(f"{relative_run}/{PLACES}" if pdk == HAS_PNP_MISTAKES else None)
            + "quit -noprompt\n"
        ))
        drc_count: int | None = None
        full_rules = False
        unknown_layers: set[str] = set()
        unread: set[str] = set()
        magic_findings: list[dict] = []

        async def magic_log(line: str) -> None:
            nonlocal drc_count, full_rules
            full_rules = full_rules or FULL_RULES in line
            if match := UNKNOWN_LAYER.search(line):
                unknown_layers.add(match[1])
            if match := UNREAD_PART.search(line):
                unread.add(match[1])
            if match := re.search(r"SB_DRC_COUNT=(\d+)", line):
                drc_count = int(match[1])
            if match := re.search(r"SB_DRC_RULE=(\d+) (.+)", line):
                magic_findings.append({"rule": match[2], "count": int(match[1])})
            await on_log(line)

        failure = "Magic DRC and extraction did not complete successfully"
        command = magic_command(pdk, magic, f"{relative_run}/verify.tcl")
        if not await step("drc_extract", command, root, magic_log, failure):
            return []
        if unread:
            raise SimulationFailed(unread_parts(unread, layout["source"]))
        if drc_count is None:
            raise SimulationFailed(failure)
        if unknown_layers:
            raise SimulationFailed(
                f"Magic does not know the layer {', '.join(sorted(unknown_layers))} of "
                f"{layout['source']} in the process {pdk}. It leaves these shapes out, so no "
                "check of this drawing would be complete")
        if not full_rules:
            raise SimulationFailed("Magic did not load all design rules of the PDK, so its count "
                                   "is not complete")
        if not (run_dir / "parasitic.spice").is_file():
            raise SimulationFailed("Magic did not produce the capacitance-aware SPICE netlist")
        if not (run_dir / OUTLINE).is_file():
            await on_log("[nanomuck] Magic wrote no outline (LEF). The checks do not need it; "
                         "block files for a chip cannot be made from this run.")
        if pdk == HAS_PNP_MISTAKES and (named := pnp_size.names(run_dir / "extfiles")):
            for name in ("extracted.spice", "parasitic.spice"):
                netlist = run_dir / name
                self.projects._atomic_write(  # noqa: SLF001
                    netlist, pnp_size.renamed(netlist.read_text(encoding="utf-8"), named))
            for cell, model in named.items():
                await on_log(f"[nanomuck] The PNP in the cell {cell} is {model}: its emitter "
                             f"measures {pnp_size.size_text(model)} um. Magic wrote "
                             f"{pnp_size.MAGIC_WRITES}, one name for all sizes.")

        self.projects._atomic_write(  # noqa: SLF001
            run_dir / "render.py",
            "import pya\nview = pya.LayoutView()\nview.load_layout(input)\n"
            "view.active_cellview().cell_name = cell\nview.max_hier()\nview.zoom_fit()\n"
            "view.save_image(output, 1400, 900)\n",
        )
        command = pdks.tool_command(
            pdk, "klayout", "-b", "-r", f"{relative_run}/render.py",
            "-rd", f"input={relative_run}/layout.gds", "-rd", f"cell={layout['cell']}",
            "-rd", f"output={relative_run}/layout.png",
            script=f"{relative_run}/{pdks.OWN_TOOLCHAIN_SCRIPT}")
        if not await step("render", command, root, on_log,
                          "KLayout could not render the extracted layout"):
            return []

        # The foundry's own design rules, on the GDSII that Magic wrote.
        command, deck = klayout_checks.drc_command(pdk, self.runtime, run_dir, layout["cell"])
        job.toolVersions["klayoutDrcDeck"] = deck
        if await rules("klayout_drc", command, "klayout-drc.log",
                       "The foundry's KLayout design rules did not complete") is None:
            return []
        foundry = klayout_checks.read_findings(run_dir / klayout_checks.MARKERS, layout["cell"])
        not_faults, unjudged, review = 0, "", None
        listed = sum(finding["count"] for finding in magic_findings)
        # Fewer places than findings: nobody could say something about the others.
        if pdk == HAS_PNP_MISTAKES and 0 < drc_count <= listed:
            review = await magic_review.review(
                run_dir, run_dir / PLACES, "layout.gds", layout["cell"], listed,
                foundry.count == 0, self._measure(on_log, cancel))
            if cancel.is_set():
                return []
            if review and review.false_alarms:
                not_faults, drc_count = len(review.false_alarms), review.blocking
                magic_findings = [{"rule": rule, "count": count} for rule, count in Counter(
                    finding.rule for finding in (*review.real, *review.unchecked)).items()]
                await on_log(f"[nanomuck] {magic_review.false_alarm_text(not_faults)}.")
            elif review and review.unchecked:
                unjudged = (
                    f"{len(review.unchecked)} of Magic's findings are about a missing N-well. For "
                    "a PNP transistor they are often false alarms. " + (
                        "NanoMuck could not measure the wells this time. Run the check again"
                        if review.foundry_clean else
                        "NanoMuck can only prove that when the foundry's rules find nothing, so "
                        "correct those findings first"))
        if pdk == HAS_PNP_MISTAKES and review is None and any(
                finding["rule"] == magic_review.WELL_RULE for finding in magic_findings):
            unjudged = ("Magic did not list the place of every finding, so NanoMuck could not "
                        "check those about a missing N-well. For a PNP transistor they are often "
                        "false alarms. Run the check again")
        self.projects._atomic_write(run_dir / "drc.json", json.dumps({  # noqa: SLF001
            "cell": layout["cell"], "violations": drc_count + foundry.count,
            "magic": {"violations": drc_count, "findings": magic_findings,
                      **({"notFaults": not_faults} if not_faults else {})},
            "klayout": {"violations": foundry.count, "rules": foundry.rules,
                        "findings": foundry.found},
        }, indent=2) + "\n")
        await on_log(f"[nanomuck] Magic design rules: {drc_count} finding(s)")
        await on_log(f"[nanomuck] Foundry design rules (KLayout, {foundry.rules} rules): "
                     f"{foundry.count} finding(s)")
        keep("layout.png", "drc.json", klayout_checks.MARKERS, "extracted.spice",
             "parasitic.spice", "layout.gds", OUTLINE, "verify.tcl", PLACES)

        # The drawn circuit against the reference circuit.
        netgen_lines: list[str] = []

        async def netgen_log(line: str) -> None:
            netgen_lines.append(line)
            await on_log(line)

        command = pdks.tool_command(
            pdk, "netgen", "-batch", "lvs", f"{relative_run}/extracted.spice {layout['cell']}",
            f"{reference_spice} {reference['cell']}", files["Netgen setup"],
            f"{relative_run}/lvs.json", "-json",
            script=f"{relative_run}/{pdks.OWN_TOOLCHAIN_SCRIPT}")
        failure = "Netgen LVS did not complete successfully"
        if not await step("lvs", command, root, netgen_log, failure):
            return []
        try:
            report = (run_dir / "lvs.json").read_text(encoding="utf-8")
            differences = lvs_judge.problems(report, layout["cell"], reference["cell"],
                                             netgen_lines)
        except OSError as error:
            raise SimulationFailed(f"{failure}: it wrote no report") from error
        except ValueError as error:
            raise SimulationFailed(str(error)) from error
        keep("lvs.json")
        if not differences:
            await on_log(f"[nanomuck] Netgen: layout and reference match "
                         f"({lvs_judge.summary(report)})")

        faults = []
        if drc_count:
            faults.append(f"Magic found {drc_count} DRC violation(s)"
                          + klayout_checks.named(magic_findings))
        if unjudged:
            faults.append(unjudged)
        if foundry.count:
            faults.append(f"The foundry's KLayout rules found {foundry.count} DRC violation(s)"
                          + klayout_checks.named(foundry.found))
        if differences:
            faults.append("Netgen LVS found a layout-versus-reference mismatch: "
                          + "; ".join(differences))

        # IHP's kits bring a second comparison, for KLayout.
        if "KLayout LVS rules" in files:
            second = klayout_checks.lvs_reference(
                reference_file.read_text(encoding="utf-8"), reference["cell"], layout["cell"]
            ) if "spice" in reference else None
            if second is None:
                await on_log("[nanomuck] Only Netgen compared the circuits. KLayout's "
                             "comparison is for a reference circuit in the project that is made "
                             "of transistors.")
            else:
                self.projects._atomic_write(  # noqa: SLF001
                    run_dir / klayout_checks.LVS_REFERENCE, second)
                lines = await rules(
                    "klayout_lvs", klayout_checks.lvs_command(pdk, self.runtime, layout["cell"]),
                    "klayout-lvs.log", "KLayout LVS did not complete")
                if lines is None:
                    return []
                keep(klayout_checks.LVS_REPORT, "klayout-extracted.cir")
                problem = klayout_checks.lvs_problem(run_dir, lines)
                if problem:
                    faults.append(f"KLayout LVS is no match: {problem}")
                else:
                    await on_log("[nanomuck] KLayout: layout and reference match")
        if faults:
            if magic.warning:
                faults.append("If the drawing has 1k poly resistors or MIM capacitors, the "
                              f"reason can also be the program. {magic.warning}")
            raise SimulationFailed(". ".join(faults))
        return job.artifacts
