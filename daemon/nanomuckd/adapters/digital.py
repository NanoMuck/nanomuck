"""Fixed native Yosys workflows; no caller-provided synthesis commands."""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

from nanomuckd import counterexample, module_parameters, proof_reason
from nanomuckd.adapters.formal import Proof
from nanomuckd.adapters.verilator import SimulationFailed, failed
from nanomuckd.blocks import check_sources, frame_notes, missing_files
from nanomuckd.chip.service import top_module, top_options
from nanomuckd.digital import constraints_draft, structural_review
from nanomuckd.failures import with_syntax_hint
from nanomuckd.hdl import compiler_options, used_unlisted, yosys_path
from nanomuckd.models import JobArtifact
from nanomuckd.projects import ProjectError
from nanomuckd.run_verdict import report_items
from nanomuckd.runtime.base import stops_with_run
from nanomuckd.start_checks import CANDIDATE, DESIGN, PROOF, REFERENCE, before_start
from nanomuckd.tool_ready import tool_status


def quote(path):
    try:
        return yosys_path(path)
    except ProjectError as error:
        raise SimulationFailed(str(error)) from error


OWN_FILES = "The comparison used its own files. The values of Project settings do not reach them."
SAFE_OPTION = re.compile(r"-[ID][A-Za-z0-9_./+=()'-]*")  # ' and (): a Verilog number, 8'd3


def plain_option(item):
    # Yosys keeps the quotes of a quoted option (-I"src" searches for a directory whose name
    # contains quotation marks) and its script lexer is not a shell: include and define options
    # are passed unquoted, and only when they cannot contain anything the lexer treats specially.
    text = str(item)
    if not SAFE_OPTION.fullmatch(text):
        raise SimulationFailed(
            f"Unsupported character in compiler option {text!r}: use letters, digits and "
            "_ . / + = - ' ( ) only in include directories and defines")
    return text


class DigitalAdapter:
    def __init__(self, runtime, projects, mode):
        self.runtime, self.projects, self.mode = runtime, projects, mode

    async def probe(self):
        return await tool_status(self.runtime, "yosys", "Yosys is ready.")

    @stops_with_run
    async def run(self, job, project, cancel, on_stage, on_log):
        root = Path(project.root)
        design = project.descriptor.get("design")
        if not design:
            raise SimulationFailed("This check requires a digital design")
        settings = project.descriptor.get("digitalVerification", {})
        output = root / ".wafersmith/runs" / job.id
        output.mkdir(parents=True, exist_ok=True)

        read = []  # the files that the tool reads, as the project names them

        def sources(names):
            paths = []
            read.extend(names)
            for name in names:
                path = self.projects._inside_root(project.root, name)
                if not path.is_file():
                    raise failed(f"Missing digital input: {name}", missing_files(
                        project.descriptor, [name], "digitalVerification"))
                paths.append(quote(path.relative_to(root).as_posix()))
            if not paths:
                raise SimulationFailed("No digital sources configured")
            return " ".join(paths)

        async def ready(names, at, top, tool="yosys", **more):
            """The module at the top and the files that the code names, before Yosys starts."""
            wrong = await asyncio.to_thread(
                before_start, project, self.projects, names, tool, at, top, **more)
            if wrong:
                raise failed("Nothing was started", wrong)

        options = " ".join(plain_option(item) for item in compiler_options(design))
        given = module_parameters.values(project.descriptor)
        whole_design = None  # the design with its blocks, when this check reads it
        beside = []  # what the result says as well
        relative = output.relative_to(root).as_posix()
        netlist = f"{relative}/structural.json"
        if self.mode == "formal":
            config = settings.get("formal")
            if not config:
                raise SimulationFailed("Set up the formal checks in Project "
                                       "settings, Digital verification, first.")
            if given and config["top"] == design["top"]:
                raise failed("Nothing was started", module_parameters.not_yet(project, "proof"))
            proven = sources(config["sources"])
            await ready(config["sources"], PROOF, config["top"], "proof")
            read_command = f"read_verilog -formal -sv {options} {proven}"
        elif self.mode == "equivalence":
            config = settings.get("equivalence")
            if not config:
                raise SimulationFailed(
                    "Set up the reference design in Project settings, Digital verification, "
                    "first."
                )
            models = config.get("cellModels", [])
            if "candidateSources" in config:
                compared = models + config["candidateSources"]
                beside = [OWN_FILES] if given else []
            elif given:
                raise failed("Nothing was started",
                             module_parameters.not_yet(project, "comparison"))
            else:
                whole_design = check_sources(
                    project.root, project.descriptor, "yosys", models=models)
                compared = whole_design.files
            candidate, reference = sources(compared), sources(config["referenceSources"])
            await ready(config["referenceSources"], REFERENCE, config["referenceTop"])
            await ready(compared, CANDIDATE if "candidateTop" in config else DESIGN,
                        config.get("candidateTop", design["top"]), values=whole_design is not None)
            script = (
                f"read_verilog -sv {options} {reference}\n"
                f"prep -top {config['referenceTop']} -flatten\n"
                f"rename {config['referenceTop']} gold\n"
                "design -stash reference\n"
                f"read_verilog -sv {options} "
                f"{candidate}\n"
                f"prep -top {config.get('candidateTop', design['top'])} -flatten\n"
                f"rename {config.get('candidateTop', design['top'])} gate\n"
                "design -copy-from reference -as gold gold\n"
                "equiv_make gold gate equiv\nhierarchy -top equiv\n"
                "select -assert-min 1 t:$equiv\nselect *\n"
                "async2sync\ndffunmap\nopt_clean\n"
                "equiv_simple -seq 8\nequiv_induct -seq 8\nequiv_status -assert\n"
            )
            scope = (
                "Yosys reference/candidate equivalence with declared models; unproven cells fail"
            )
        else:
            whole_design = check_sources(project.root, project.descriptor, "yosys")
            files = sources(whole_design.files)
            await ready(whole_design.files, DESIGN, design["top"])
            top = f"-top {design['top']}"
            prepared = (f"hierarchy {top}{top_options(given, 'design.parameters')}\nprep -flatten"
                        if given else f"prep {top} -flatten")
            script = (f"read_verilog -sv {options} {files}\n{prepared}\n"
                      f"write_json {quote(netlist)}\n")
            scope = "Structural clock/reset review" if self.mode == "cdc" else "Draft constraints"
        own_blocks = whole_design.own_blocks if whole_design else []
        for note in [*beside, *(frame_notes(whole_design) if whole_design else []),
                     *await asyncio.to_thread(used_unlisted, project, self.projects, read)]:
            await on_log(f"[nanomuck] {note}")
        if self.mode == "formal":
            proof = Proof(self.runtime, root, output, self.projects._atomic_write, cancel,
                          on_stage, on_log)
            outcome = await proof.run(config, read_command, read)
            if outcome is None:
                return []
            log_lines, reason, returncode = proof.log, outcome.reason, outcome.report["exitCode"]
            validated, scope = reason is None, outcome.report["scope"]
        else:
            script_path = output / "check.ys"
            self.projects._atomic_write(script_path, script)
            command = ["yosys", "-Q", "-T", "-s", script_path.relative_to(root).as_posix()]
            await on_stage(self.mode, command)
            log_lines = []

            async def capture(line):
                log_lines.append(line)
                await on_log(line)

            result = await self.runtime.run(command, root, capture, cancel)
            if result.cancelled:
                return []
            returncode = result.returncode
            validated = returncode == 0
            if self.mode == "equivalence":
                validated = validated and any(
                    "Equivalence successfully proven!" in line for line in log_lines)
                reason = proof_reason.of_equivalence(log_lines, read)
            else:
                reason = proof_reason.tool_error(log_lines, read)
        self.projects._atomic_write(output / "native.log", "\n".join(log_lines))
        wave = output / "counterexample.vcd"
        as_written = wave.with_name("counterexample.raw.vcd")
        if wave.is_file():
            found = wave.read_text(encoding="utf-8", errors="replace")
            dump = (output / "rules.txt").read_text(encoding="utf-8", errors="replace")
            self.projects._atomic_write(as_written, found)
            self.projects._atomic_write(wave, counterexample.readable(found, dump))
            await on_log(f"[nanomuck] {relative}/{as_written.name} is the counterexample as Yosys "
                         "wrote it.")
        report = {
            "scope": ". ".join([scope, *beside]),
            "exitCode": returncode,
            "toolVersion": await self.runtime.tool_version("yosys"),
            "status": "completed" if validated else "failed",
            "readyForTapeout": False,
        }
        if own_blocks:
            report["ownBlocks"] = own_blocks
        if self.mode == "formal":
            report.update(outcome.report, passed=validated)
        elif self.mode == "equivalence":
            report["passed"] = validated
            report["clockModel"] = "Yosys async2sync sampling semantics; not recovery/removal proof"
        elif returncode == 0:
            module = top_module(json.loads((root / netlist).read_text())["modules"], design["top"])
            if module is None:
                raise SimulationFailed(f"The answer of Yosys has no module {design['top']}. Start "
                                       "the check again")
            if self.mode == "cdc":
                report.update(structural_review(module, settings.get("cdc")))
                if own_blocks:
                    report["ownBlockInstances"] = [
                        name for name, cell in module.get("cells", {}).items()
                        if cell["type"] in own_blocks]
            else:
                asic = project.descriptor.get("asic") or {}
                review, sdc = constraints_draft(module, asic.get("clock"),
                                                settings.get("constraints"), design["top"],
                                                asic.get("pdk"), asic.get("scl"),
                                                asic.get("overrides"))
                report.update(review)
                self.projects._atomic_write(output / "constraints-draft.sdc", sdc)
            report["items"] = report_items(self.mode, report)
        path = output / f"{self.mode}-report.json"
        self.projects._atomic_write(path, json.dumps(report, indent=2) + "\n")
        artifacts = [
            JobArtifact(
                name=p.name,
                path=p.relative_to(root).as_posix(),
                mediaType="application/vnd.vcd"
                if p.suffix == ".vcd"
                else "application/json"
                if p.suffix == ".json"
                else "text/plain",
            )
            for p in sorted(output.iterdir())
            if p.suffix in {".json", ".ys", ".sdc", ".vcd", ".log"}
            and p.name not in {"job.json", as_written.name}
            and not p.name.startswith(("steps-", "reach-"))
        ]
        if not validated:
            job.artifacts = artifacts
            raise failed("" if reason else "Not checked, because the tool ended without an "
                         "answer. Its log names the last step",
                         with_syntax_hint(root, reason))
        return artifacts
