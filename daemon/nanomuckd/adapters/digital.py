"""Fixed native Yosys workflows; no caller-provided synthesis commands."""

from __future__ import annotations

import json
import re
from pathlib import Path

from nanomuckd import counterexample, proof_reason
from nanomuckd.adapters.verilator import SimulationFailed, failed
from nanomuckd.blocks import check_sources, frame_notes, missing_files
from nanomuckd.digital import constraints_draft, structural_review
from nanomuckd.hdl import compiler_options, yosys_path
from nanomuckd.models import JobArtifact, ToolStatus
from nanomuckd.projects import ProjectError
from nanomuckd.run_verdict import report_items


def quote(path):
    try:
        return yosys_path(path)
    except ProjectError as error:
        raise SimulationFailed(str(error)) from error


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
        version = await self.runtime.tool_version("yosys")
        return ToolStatus(
            name="yosys",
            available=bool(version),
            version=version,
            detail="Yosys ready" if version else "Yosys is unavailable",
        )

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

        options = " ".join(plain_option(item) for item in compiler_options(design))
        whole_design = None  # the design with its blocks, when this check reads it
        relative = output.relative_to(root).as_posix()
        dump, wave = output / "rules.txt", output / "counterexample.vcd"
        netlist = f"{relative}/structural.json"
        if self.mode == "formal":
            config = settings.get("formal")
            if not config:
                raise SimulationFailed("Configure digitalVerification.formal sources/top/depth")
            depth = config["depth"]
            induction = config.get("mode", "bounded") == "induction"
            clock_conversion = "clk2fflogic" if config.get("multiclock") else "async2sync"
            capabilities = []

            async def capability_log(line):
                capabilities.append(line)

            capability_command = ["yosys", "-Q", "-T", "-p", "help chformal"]
            await on_stage("capabilities", capability_command)
            capability_result = await self.runtime.run(
                capability_command, root, capability_log, cancel)
            if capability_result.cancelled:
                return []
            if capability_result.returncode:
                raise SimulationFailed("Could not determine Yosys formal capabilities")
            lower = "chformal -lower\n" if "-lower" in "\n".join(capabilities) else ""
            # A rule in a clocked block can only be lowered when its clock has become logic, and it
            # is judged one step after its clock edge: one step more, else the last edge is not
            # checked, and with a depth of 1 nothing is.
            steps = f"-seq {depth + 1} "
            script = (
                f"read_verilog -formal -sv {options} {sources(config['sources'])}\n"
                f"hierarchy -check -top {config['top']}\n"
                f"prep -top {config['top']} -flatten\n"
                f"{clock_conversion}\n{lower}"
                "select -assert-min 1 t:$assert\nselect *\n"
                "dffunmap\nopt_clean\n"
                f"tee -q -o {quote(relative + '/' + dump.name)} dump t:$assert x:*\n"
                "select -set rules t:$assert %x:+[A,EN] t:$assert %d\n"
                f"sat {steps}-set-def-inputs -set-assumes -show-ports -timeout 60\n"
                # With induction, -seq would leave the first steps unchecked.
                f"sat {'' if induction else steps}-set-def-inputs -set-assumes -prove-asserts "
                + (f"-tempinduct -maxsteps {depth} " if induction else "")
                + "-verify -timeout 60 -show-ports -show-public -show @rules -dump_vcd "
                f"{quote(relative + '/' + wave.name)}\n"
            )
            scope = (
                "Temporal induction under declared harness assumptions"
                if induction
                else f"Bounded assertions through {depth} logical steps; not an unbounded proof"
            )
        elif self.mode == "equivalence":
            config = settings.get("equivalence")
            if not config:
                raise SimulationFailed(
                    "Configure digitalVerification.equivalence referenceSources/top"
                )
            models = config.get("cellModels", [])
            if "candidateSources" in config:
                candidate = sources(models + config["candidateSources"])
            else:
                whole_design = check_sources(
                    project.root, project.descriptor, "yosys", models=models)
                candidate = sources(whole_design.files)
            script = (
                f"read_verilog -sv {options} {sources(config['referenceSources'])}\n"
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
            script = (
                f"read_verilog -sv {options} {sources(whole_design.files)}\n"
                f"prep -top {design['top']} -flatten\nwrite_json {quote(netlist)}\n"
            )
            scope = "Structural clock/reset review" if self.mode == "cdc" else "Draft constraints"
        own_blocks = whole_design.own_blocks if whole_design else []
        for note in frame_notes(whole_design) if whole_design else []:
            await on_log(f"[nanomuck] {note}")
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
        native_log = "\n".join(log_lines)
        self.projects._atomic_write(output / "native.log", native_log)
        said = {name: file.read_text(encoding="utf-8", errors="replace") if file.is_file() else ""
                for name, file in (("dump", dump), ("wave", wave))}
        as_written = wave.with_name("counterexample.raw.vcd")
        if said["wave"]:
            self.projects._atomic_write(as_written, said["wave"])
            self.projects._atomic_write(wave, counterexample.readable(**said))
            await on_log(f"[nanomuck] {relative}/{as_written.name} is the counterexample as Yosys "
                         "wrote it.")
        validated = result.returncode == 0
        if self.mode == "formal":
            validated = validated and "SAT solving finished - model found:" in native_log
            proof_marker = (
                "Induction step proven: SUCCESS!"
                if induction
                else "SAT proof finished - no model found: SUCCESS!"
            )
            validated = validated and proof_marker in native_log
        elif self.mode == "equivalence":
            validated = validated and "Equivalence successfully proven!" in native_log
        report = {
            "scope": scope,
            "exitCode": result.returncode,
            "toolVersion": await self.runtime.tool_version("yosys"),
            "status": "completed" if validated else "failed",
            "readyForTapeout": False,
        }
        if own_blocks:
            report["ownBlocks"] = own_blocks
        if self.mode == "formal":
            report.update(
                {
                    "depth": depth,
                    "mode": "induction" if induction else "bounded",
                    "passed": validated,
                    "assumptionsSatisfiable": "SAT solving finished - model found:" in native_log,
                    "assumptions": "Harness $assume cells; arbitrary initial register state",
                    "clockModel": "Logical Yosys SAT steps, not multi-clock physical time",
                }
            )
        elif self.mode == "equivalence":
            report["passed"] = validated
            report["clockModel"] = "Yosys async2sync sampling semantics; not recovery/removal proof"
        elif result.returncode == 0:
            module = json.loads((root / netlist).read_text())["modules"][design["top"]]
            if self.mode == "cdc":
                report.update(structural_review(module, settings.get("cdc")))
                if own_blocks:
                    report["ownBlockInstances"] = [
                        name for name, cell in module.get("cells", {}).items()
                        if cell["type"] in own_blocks]
            else:
                review, sdc = constraints_draft(
                    module,
                    project.descriptor.get("asic", {}).get("clock"),
                    settings.get("constraints"),
                )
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
        ]
        if not validated:
            job.artifacts = artifacts
            if self.mode == "formal":
                reason = proof_reason.of_formal(
                    log_lines, read, top=config["top"], depth=depth, induction=induction, **said)
            elif self.mode == "equivalence":
                reason = proof_reason.of_equivalence(log_lines, read)
            else:
                reason = proof_reason.tool_error(log_lines, read)
            raise failed(f"Native {self.mode} failed or was unproven; see tool log", reason)
        return artifacts
