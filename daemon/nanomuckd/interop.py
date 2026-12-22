"""Explicit RTL handoff, not execution of vendor project scripts or signoff."""

import hashlib
import json
import re
from pathlib import Path
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from nanomuckd import project_trust
from nanomuckd.hdl import dependencies
from nanomuckd.projects import ProjectError
from nanomuckd.projects.project_file import ENDINGS, PROJECT_ENDING

GUIDE = """# FPGA-to-ASIC handoff

This package contains selected project inputs, not a bitstream or a tapeout certificate.
Preserve the source order, include directories, defines and separate simulation top
in the project file. Package files must be compiled before modules that use them.

1. Re-run the existing FPGA reference tests and record expected outputs/latency.
2. Run NanoMuck simulation with a self-checking testbench, then RTL lint and
   structural CDC/reset review. A text portability scan is not compilation/proof.
3. Replace FPGA-only PLLs, DSPs, RAM primitives and board I/O with explicit ASIC
   implementations. Do not use simulation blackboxes as physical implementations.
   Verify ROM/weights, signed arithmetic, saturation, reset and backpressure.
4. Compare FPGA and ASIC-core output vectors. Add formal/equivalence checks where
   applicable, explicit clock/I/O constraints and memory/power/area budgets.
5. Configure a real ASIC library/PDK and run synthesis/place/route. Inspect native
   OpenROAD/KLayout outputs and timing/DRC/LVS evidence.
6. Select a shuttle and integrate pads, power, reset/clock and any hard macros;
   perform target-specific full-chip signoff before submission.

Board pin constraints (XDC/QSF/PCF), bitstreams and vendor build Tcl are not ASIC
constraints. NanoMuck does not yet build/program FPGA boards or run Vivado,
Quartus, nextpnr or VHDL flows. Use those tools separately for board validation.
FPGA place and route, FPGA timing closure and board bring-up were NOT performed by
NanoMuck for this package; any FPGA resource figure in it is a synthesis estimate.
SystemVerilog acceptance depends on the installed Verilator/Yosys versions.
Missing or encrypted vendor IP needs a licensed/portable replacement.

For an inference engine, bring synthesizable RTL, top/interface specification,
ordered source list, includes/defines, weight initialization files and their
redistribution permissions, golden input/output vectors, clocks/resets and
throughput/latency/precision targets. A Python/ONNX model is not directly RTL.
Review all licenses before sharing this archive; no rights are inferred.
"""

VENDOR = re.compile(
    r"\b(?:DSP48\w*|RAMB\w*|MMCME\w*|PLLE\w*|BUFG\w*|IBUF\w*|OBUF\w*|"
    r"altsyncram|altpll|altera_\w+|xpm_\w+|TRELLIS_\w+|"
    # Lattice iCE40 primitives only. A bare SB_\w+ also matched a project's own SB_* macros
    # (found when the inference lab's SB_DATA_BITS and friends were flagged as vendor IP).
    r"SB_(?:LUT4|CARRY|DFF\w*|RAM\w*|IO|IO_\w+|GB|GB_IO|PLL\w*|HFOSC|LFOSC|SPRAM\w*|MAC16|I2C|SPI|"
    r"LEDDA_IP|RGBA_DRV|RGB_DRV|IR_DRV|BARCODE_DRV|LED_DRV_CUR|WARMBOOT|FILTER_50NS))\b",
    re.I,
)


def import_rtl(request, projects):
    # Native Linux tools and portable ZIPs require forward-slash relative paths,
    # even when a Windows user entered backslashes in the import dialog.
    request = request.model_copy(
        update={
            field: [projects._safe_relative(name).as_posix() for name in getattr(request, field)]
            for field in ("sources", "testbenches", "includeDirs", "dependencies")
        }
    )
    root = Path(request.root).expanduser().resolve(strict=True)
    if not root.is_dir():
        raise ProjectError("Choose an existing RTL project folder")
    if not request.sources:
        raise ProjectError("Select at least one ordered RTL source")
    if request.testbenches and not request.testbenchTop:
        raise ProjectError("Set a simulation top when selecting testbench files")
    if set(request.sources) & set(request.testbenches):
        raise ProjectError("Keep synthesizable RTL and testbench lists separate")
    for group in (request.sources, request.testbenches, request.dependencies):
        if len(set(group)) != len(group):
            raise ProjectError("Duplicate file in selected source list")
        for name in group:
            if not projects._inside_root(str(root), name).is_file():
                raise ProjectError(f"Missing selected file: {name}")
    for name in request.sources + request.testbenches:
        if Path(name).suffix.lower() not in {".v", ".sv"}:
            raise ProjectError(
                "This importer supports Verilog/SystemVerilog; VHDL is not integrated"
            )
    for name in request.includeDirs:
        if not projects._inside_root(str(root), name).is_dir():
            raise ProjectError(f"Missing include directory: {name}")
    descriptor = {
        "schemaVersion": 1,
        "name": request.name,
        "description": "Imported RTL: run native checks before claiming portability "
        "or chip readiness.",
        "design": {
            "top": request.top,
            "sources": request.sources,
            "testbenches": request.testbenches,
            "includeDirs": request.includeDirs,
            "dependencies": request.dependencies,
            "defines": request.defines,
        },
        "simulation": {
            "engine": "verilator",
            "top": request.testbenchTop or request.top,
            "trace": True,
        },
    }
    if bool(request.clockPort) != (request.clockPeriodNs is not None):
        raise ProjectError("Supply both clock port and period, or leave both unset")
    if request.clockPort:
        descriptor["asic"] = {
            "flow": "librelane",
            "pdk": "sky130A",
            "scl": "sky130_fd_sc_hd",
            "clock": {"port": request.clockPort, "periodNs": request.clockPeriodNs},
        }
    projects._validate(descriptor)
    # An import that is refused changes nothing, the person's yes included.
    if any((root / f"{request.name}{ending}").exists() for ending in ENDINGS):
        raise ProjectError("This folder holds a project with this name already. Open it instead, "
                           "or choose another name.")
    target = root / f"{request.name}{PROJECT_ENDING}"
    project_trust.forget(root)  # files from elsewhere: ask again
    # Exclusive creation: never overwrite an existing project or its RTL.
    with target.open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(descriptor, indent=2) + "\n")
    return projects.open(str(target))


DECLARED = re.compile(r"\b(?:reg|logic|bit)\b(?:\s+(?:signed|unsigned)\b)?(?:\s*\[[^\]]*\])*")
STARTED = re.compile(r"\s*(\w+)(?:\s*\[[^\]]*\])*\s*(=(?!=))?[^,;()]*(?:\([^()]*\)[^,;()]*)*")
BLOCK = re.compile(r"\b(?:begin|end|case[xz]?|endcase)\b|;")
ASSIGNED = re.compile(r"(?<![\w.$'])([A-Za-z_][\w.]*)(?:\s*\[[^\]]*\])*\s*(?:=(?!=)|<=)")


def start_values(text):
    """The names in a design source that get a value when the program starts, with their lines:
    ``reg x = 1`` and what an ``initial`` block sets. Words only; code for simulation is left
    out."""
    kept, branches = [], []
    for line in text.splitlines():
        word = re.match(r"\s*`(ifdef|ifndef|elsif|else|endif)\b\s*(\w*)", line)
        if word:
            kind, name = word.groups()
            # What only a simulator reads: it is off in synthesis.
            chip = name.upper() in {"SYNTHESIS", "SYNTH", "YOSYS"}
            simulator = name.upper() in {"SIMULATION", "SIM", "COCOTB_SIM", "FORMAL", "__ICARUS__",
                                         "VERILATOR"}
            if kind in {"ifdef", "ifndef"}:
                branches.append("off" if chip and kind == "ifndef" or simulator and kind == "ifdef"
                                else "on" if chip or simulator else "either")
            elif kind == "else" and branches:
                branches[-1] = {"off": "on", "on": "off"}.get(branches[-1], "either")
            elif kind == "endif" and branches:
                branches.pop()
        kept.append("" if word or "off" in branches else re.sub(r'"[^"]*"', '""', line))
    text = "\n".join(kept)
    found = {}

    def add(name, at):
        if name not in found:
            found[name] = text.count("\n", 0, at) + 1

    places = []
    for kind in DECLARED.finditer(text):
        before = text[max(0, kind.start() - 60):kind.start()]
        if re.search(r"\b(?:parameter|localparam|const|automatic|typedef)\s+(?:\w+\s+)*$", before):
            continue
        at = kind.end()
        while declared := STARTED.match(text, at):
            if declared[1] in {"input", "output", "inout", "reg", "logic", "wire", "bit"}:
                break
            if declared[2]:
                places.append((declared.start(1), declared[1]))
            at = declared.end()
            if text[at:at + 1] != ",":
                break
            at += 1
    # What stands in the brackets of a loop or a condition sets no register, and its semicolons end
    # no block. Everything keeps its place.
    text = re.sub(r"(?<=\bfor)HEAD|(?<=\bif)HEAD|(?<=\bwhile)HEAD|(?<=\brepeat)HEAD"
                  .replace("HEAD", r"\s*\((?:[^()]|\([^()]*\))*\)"),
                  lambda match: re.sub(r"[^\n]", " ", match[0]), text)
    for block in re.finditer(r"\binitial\b", text):
        end, depth = block.end(), 0
        for word in BLOCK.finditer(text, end):
            depth += (word[0] == "begin" or word[0].startswith("case")) - word[0].startswith("end")
            if depth <= 0:
                end = word.end()
                break
        body = text[block.end():end]
        places += [(block.end() + one.start(1), one[1]) for one in ASSIGNED.finditer(body)]
    for at, name in sorted(places):
        add(name, at)
    return list(found.items())


def portability(project, projects):
    design = project.descriptor.get("design")
    if not design:
        raise ProjectError("FPGA-to-ASIC review requires a digital design")
    paths, missing = dependencies(project, projects, design["sources"] + design["testbenches"])
    # A testbench may begin with start values: it is no part of the chip.
    built, _ = dependencies(project, projects, design["sources"])
    findings = []

    def finding(severity, code, detail, path=None, line=None):
        findings.append(dict(severity=severity, code=code, detail=detail, path=path, line=line))

    for name in sorted(missing):
        finding("blocker", "dependency", f"Unresolved HDL dependency: {name}")
    if not design["testbenches"]:
        finding(
            "blocker",
            "testbench",
            "No self-checking testbench selected; simulation is not functional verification.",
        )
    if not project.descriptor.get("asic"):
        finding(
            "blocker",
            "asic-config",
            "ASIC clock/PDK configuration is not set. "
            "Board timing constraints cannot be reused automatically.",
        )
    for name in sorted(paths):
        path = projects._inside_root(project.root, name)
        if not path.is_file():
            finding("blocker", "missing-file", f"Missing input: {name}", name)
            continue
        if path.suffix.lower() in {".xci", ".dcp", ".qip", ".vhd", ".vhdl"}:
            finding(
                "blocker",
                "unsupported-input",
                "Vendor IP/checkpoint or VHDL input is not integrated; "
                "provide a supported, licensed RTL implementation.",
                name,
            )
        if path.suffix.lower() not in {".v", ".sv", ".vh", ".svh"}:
            continue
        if path.stat().st_size > 4 * 1024 * 1024:
            finding(
                "blocker",
                "scan-limit",
                "HDL input exceeds 4 MiB text scan limit; review it manually.",
                name,
            )
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        text = re.sub(r"/\*.*?\*/|//[^\n]*", lambda m: "\n" * m[0].count("\n"), text, flags=re.S)
        if name in built and (started := start_values(text)):
            names = [one for one, _ in started]
            finding(
                "warning",
                "start-value",
                f"The start value{'s' * (len(names) > 1)} of {', '.join(names[:3])}"
                + (f" and {len(names) - 3} more" if len(names) > 3 else "")
                + f" work{'s' * (len(names) == 1)} only in an FPGA. In a chip a reset must set "
                + ("it." if len(names) == 1 else "them."),
                name,
                started[0][1],
            )
        for number, line in enumerate(text.splitlines(), 1):
            if VENDOR.search(line):
                finding(
                    "blocker",
                    "vendor-ip",
                    "Possible FPGA-specific primitive/IP: "
                    "replace or supply verified ASIC implementation.",
                    name,
                    number,
                )
            if re.search(r"`pragma\s+protect|begin_protected", line):
                finding(
                    "blocker",
                    "encrypted-ip",
                    "Encrypted IP is not supported by this open-source flow.",
                    name,
                    number,
                )
            if "$readmem" in line:
                match = re.search(r'\$readmem[hb]\s*\(\s*"([^"\n]+)"', line)
                if not match:
                    finding(
                        "blocker",
                        "memory-file",
                        "Dynamic memory filename: declare all files in design.dependencies "
                        "and review initialization semantics.",
                        name,
                        number,
                    )
                else:
                    memory = match[1]
                    try:
                        location = projects._inside_root(project.root, memory)
                        declared = memory in paths
                        valid = location.is_file() and declared
                    except ProjectError:
                        valid = False
                    if not valid:
                        finding(
                            "blocker",
                            "memory-file",
                            f"Memory file {memory} must exist inside the project "
                            "and be declared in design.dependencies.",
                            name,
                            number,
                        )
                    finding(
                        "warning",
                        "memory-mapping",
                        "Review ROM/RAM mapping, initialization, capacity and silicon cost; "
                        "FPGA memory behavior is not an ASIC macro.",
                        name,
                        number,
                    )
    finding(
        "warning",
        "coverage",
        "Heuristic text scan only: native simulation, elaboration, equivalence "
        "and physical checks are still required.",
    )
    finding(
        "warning",
        "licenses",
        "Confirm redistribution rights for RTL, IP, weights and data before sharing.",
    )
    return {
        "status": "needs-review"
        if any(f["severity"] == "blocker" for f in findings)
        else "no-text-blockers",
        "readyForTapeout": False,
        "findings": findings,
        "inputs": sorted(paths),
        "fingerprint": projects.input_fingerprint(project),
        "platforms": [
            {
                "name": "Verilator simulation",
                "support": "Integrated; requires runnable testbench and supported RTL",
            },
            {
                "name": "Yosys + LibreLane / SKY130",
                "support": "Integrated ASIC core flow; native checks required",
            },
            {
                "name": "OpenROAD / KLayout",
                "support": "Integrated native physical output inspection",
            },
            {
                "name": "Vivado / Quartus / nextpnr",
                "support": "External FPGA validation only; no build/program integration",
            },
            {
                "name": "VHDL / encrypted vendor IP / ONNX",
                "support": "Not integrated; explicit conversion/replacement required",
            },
        ],
    }


def export_handoff(project, projects):
    review = portability(project, projects)
    paths = set(review["inputs"])
    descriptor_name = Path(project.descriptorPath).relative_to(project.root).as_posix()
    paths.add(descriptor_name)
    if project.descriptor.get("asic", {}).get("sdc"):
        paths.add(project.descriptor["asic"]["sdc"])
    snapshots = {}
    total = 0
    for name in sorted(paths):
        if name in {"NANOMUCK-HANDOFF.md", "wafersmith-handoff-manifest.json"}:
            raise ProjectError("Input conflicts with a reserved handoff filename")
        path = projects._inside_root(project.root, name)
        if not path.is_file():
            raise ProjectError(f"Cannot package missing input: {name}")
        total += path.stat().st_size
        if total > 64 * 1024 * 1024:
            raise ProjectError("Selected inputs exceed the 64 MiB handoff limit")
        snapshots[name] = path.read_bytes()
    # Snapshot consistency: do not export a report for inputs edited during packaging.
    if review["fingerprint"] != projects.input_fingerprint(project):
        raise ProjectError("Inputs changed during export; retry after saving")
    manifest = {
        "schemaVersion": 1,
        "readyForTapeout": False,
        "review": review,
        "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in snapshots.items()},
    }
    name = f".wafersmith/exports/handoff-{uuid4().hex[:12]}.zip"
    target = projects._inside_root(project.root, name)
    target.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(target, "x", ZIP_DEFLATED) as archive:
        for path, data in snapshots.items():
            archive.writestr(path, data)
        archive.writestr("NANOMUCK-HANDOFF.md", GUIDE)
        archive.writestr("wafersmith-handoff-manifest.json", json.dumps(manifest, indent=2))
    return {
        "path": name,
        "readyForTapeout": False,
        "files": len(snapshots),
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
    }
