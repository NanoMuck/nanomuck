"""Explicit RTL handoff, not execution of vendor project scripts or signoff."""

import hashlib
import json
import posixpath
import re
import time
from pathlib import Path, PurePosixPath
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from nanomuckd import project_trust
from nanomuckd.declared_files import existing, inside, places
from nanomuckd.default_folder import default_projects_folder
from nanomuckd.design_hierarchy import module_names
from nanomuckd.hdl import (
    called_data,
    data_files,
    dependencies,
    is_written,
    plain_name,
    posix_path,
)
from nanomuckd.projects import ProjectError
from nanomuckd.projects.parent_folder import refuse_inside_project
from nanomuckd.projects.project_file import ENDINGS, PROJECT_ENDING

GUIDE = """# FPGA-to-ASIC handoff

This package contains selected project inputs, not a bitstream or a tapeout certificate.
Preserve the source order, include directories, defines, the values for the parameters
of the top module and the separate simulation top in the project file. Package files
must be compiled before modules that use them.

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


SCANNED = 4 * 1024 * 1024   # a larger text is not read here
TAKEN = ("This folder holds a project with this name already. Open it instead, "
         "or choose another name.")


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
    refuse_inside_project(root.parent, default_projects_folder(), root)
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
        raise ProjectError(TAKEN)
    for top, names in ((request.top, request.sources),
                       (request.testbenchTop, request.sources + request.testbenches)):
        if top and (found := other_modules([root / name for name in names], top,
                                           request.defines)):
            files = (" and ".join([", ".join(names[:-1]), names[-1]]) if 1 < len(names) < 4
                     else names[0] if len(names) == 1 else "the chosen files")
            raise ProjectError(f"There is no module {top} in {files}. Found: "
                               f"{', '.join(found[:8])}{' and more' if len(found) > 8 else ''}.")
    target = root / f"{request.name}{PROJECT_ENDING}"
    project_trust.forget(root)  # files from elsewhere: ask again
    # Exclusive creation: never overwrite an existing project or its RTL.
    try:
        with target.open("x", encoding="utf-8") as stream:
            stream.write(json.dumps(descriptor, indent=2) + "\n")
    except FileExistsError as error:   # made by somebody else since the look above
        raise ProjectError(TAKEN) from error
    return projects.open(str(target))


def without_comments(text):
    """The text with every line where it was, and with its strings: a name can hold //."""
    return re.sub(r'"(?:\\.|[^"\\\n])*"|/\*.*?\*/|//[^\n]*', lambda m: m[0] if m[0][0] == '"'
                  else "\n" * m[0].count("\n") or " ", text, flags=re.S)


def defines_module(text, name):
    """Whether something with this name begins here that can be a top, in a comment or an `ifdef
    too. A comment can also stand between the word module and the name."""
    begins = re.compile(rf"\b(?:(?:macro)?module|program|interface)\s+(?:(?:automatic|static)\s+)?"
                        rf"{re.escape(name)}(?![\w$])")
    return any(begins.search(one) for one in (text, without_comments(text)))


def may_hide_a_module(text):
    """Whether a macro or an escaped name brings a module whose name cannot be read here."""
    return re.search(r"\bmodule\s+[`\\]|`define\b(?:\\\r?\n|[^\n])*\bmodule\b", text) is not None


def other_modules(paths, top, defines):
    """The modules in these files when the top is surely none of them. Empty when it is there, or
    may be: an included file or a macro can bring a module that these files do not show."""
    if any(path.stat().st_size > SCANNED for path in paths):
        return []
    texts = [path.read_text(encoding="utf-8", errors="replace") for path in paths]
    if any(defines_module(text, top) or may_hide_a_module(text) or "`include" in text
           for text in texts):
        return []
    return sorted({name for text in texts for name in module_names(text, set(defines))})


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


READMEM = re.compile(r'\$readmem[hb]\s*\(\s*(?:"([^"\n]+)"|([^,;]*))')


def memory_file(project, projects, name, source, built):
    """What keeps a tool from the file that ``$readmemh`` names in this source: the words, and the
    file that belongs on the project's list for it. None when nothing does.

    A simulation gets the listed files under their path in the project and under their bare name
    (hdl.stage_data_files). The chip build, for a source that is ``built`` into the chip, gets them
    only under their path: Yosys reads the name from the project folder and then from the folder of
    the source. A file in one of these two places needs no list (hdl.called_data)."""
    name = plain_name(name)
    folder, last = posixpath.dirname(source), name.replace("\\", "/").rpartition("/")[2]

    def built_from(file):
        return not built or file in {name, posixpath.join(folder, name)}

    def one_of(files):
        return (f"More than one file has the name {name}: {', '.join(files[:4])}. Write it with "
                f'its folder, for example "{files[0]}".', None)

    listed = data_files(project)
    fits = [name] if name in listed else [file for file in listed if is_written(file, name)]
    if len(fits) > 1:
        return one_of(fits)
    if fits:   # a listed file that is gone is said once
        return None if built_from(fits[0]) or not (Path(project.root) / fits[0]).is_file() else (
            f"A simulation finds {name}, the chip build does not: it lies in "
            f"{posixpath.dirname(fits[0])}/. Move it beside {source}.", None)
    if called_data(project, projects, source, name):
        return None
    beside = (Path(project.root) / source).parent
    found = next(filter(None, (inside(project, file) for file in places(project, name, beside))),
                 None)
    if not found:
        same = [file.path for file in projects.list_files(project.root)
                if file.kind == "file" and PurePosixPath(file.path).name == last]
        if last == name:
            if len(same) > 1:
                return one_of(same)
            if not same:
                return f"The data file {name} was not found. Put it beside {source}.", None
            found = same[0]
        elif not same:
            return (f"The data file {name} was not found. Put it beside {source}, and write "
                    f'"{last}" there.', None)
        elif len(same) > 1:
            return (f"The project has {', '.join(same[:4])}. Write the one you mean in place of "
                    f'{name}, for example "{same[0]}".', None)
        else:
            near = posixpath.dirname(same[0]) == folder
            return (f'The project has {same[0]}. Write "{last if near else same[0]}" in place of '
                    f"{name}.", None if same[0] in listed else same[0])
    if is_written(found, name) and built:
        return (f"The data file {name} lies in {posixpath.dirname(found)}/, and the chip build "
                f"does not look there. Move it beside {source}.", None)
    if is_written(found, name):
        return (f"The data file {name} lies in {posixpath.dirname(found)}/. A simulation finds it "
                "there only when it is on the project's list. Add it to the list.", found)
    return (f'Not every tool finds "{name}". Write "{found}" there, the path from the project '
            "folder.", None if found in listed else found)


def place_of_include(name, file):
    """How the file ``name`` has to write an include of ``file``, and the include folder for it: the
    simulators look only in include folders."""
    folder, _, last = file.rpartition("/")
    return (last, folder) if folder else (posixpath.relpath(file, posixpath.dirname(name)),
                                          posixpath.dirname(name))


def from_project_folder(name, include, file, folders):
    """The words for an include that names an existing file by its path in the project."""
    right, folder = place_of_include(name, file)
    return (f"{name} includes {include}. The file is there, but an include counts from an include "
            f'folder, not from the project folder. Write "{right}" in {name}'
            + ("." if folder in folders else f", and put {folder} on the list of include folders."))


def not_there(project, missing):
    """What ``hdl.dependencies`` did not find, in words."""
    kind, _, rest = missing.partition(":")
    name, _, include = rest.partition(":")
    if kind == "include-directory":
        return f"The include folder {name} is not there. Take it off the list, or put it back."
    if kind == "dynamic-include":
        return (f"In {name} a macro makes the name of an included file, so it was not looked for. "
                "Put the files it can be on the project's list.")
    file = existing(project, include)
    if file and (file := inside(project, file)):
        folders = map(posix_path, project.descriptor["design"].get("includeDirs", []))
        return from_project_folder(name, include, file, set(folders))
    return (f"{name} includes {include}, which was not found. Put the file into the project, or "
            "its folder on the list of include folders.")


def portability(project, projects):
    design = project.descriptor.get("design")
    if not design:
        raise ProjectError("FPGA-to-ASIC review requires a digital design")
    paths, missing = dependencies(project, projects, design["sources"] + design["testbenches"])
    built, not_found = dependencies(project, projects, design["sources"])
    # A testbench may begin with start values and read data: it is no part of the chip, also when it
    # lies in an include folder.
    chip = built - set(map(posix_path, design["testbenches"]))
    findings = []

    def finding(severity, code, detail, path=None, line=None, declare=None):
        findings.append(dict(severity=severity, code=code, detail=detail, path=path, line=line,
                             **({"declare": declare} if declare else {})))

    for name in sorted(missing):
        finding("blocker", "dependency", not_there(project, name))
    chosen = [projects._inside_root(project.root, name) for name in built
              if name.lower().endswith((".v", ".sv", ".vh", ".svh"))]
    texts = [path.read_text(encoding="utf-8", errors="replace") for path in chosen
             if path.is_file() and path.stat().st_size <= SCANNED]
    # A file that is not there or not read here has a finding of its own, and may hold the top.
    if texts and len(texts) == len(chosen) and not not_found and not any(
            defines_module(text, design["top"]) or may_hide_a_module(text) for text in texts):
        finding("warning", "top",
                f"The top module {design['top']} was not found in the chosen files.")
    if not design["testbenches"]:
        finding(
            "blocker",
            "testbench",
            "No testbench is chosen, so nothing checks what the design does. Add one that compares "
            "its outputs with what they should be.",
        )
    if not project.descriptor.get("asic"):
        finding(
            "blocker",
            "asic-config",
            "The chip has no process and no clock yet. Set them in Project settings: the timing "
            "file of an FPGA board does not say them.",
        )
    for name in sorted(paths):
        path = projects._inside_root(project.root, name)
        if not path.is_file():
            finding("blocker", "missing-file", f"{name} is on the project's list, but it is not "
                    "there. Put it back, or take it off the list.", name)
            continue
        if path.suffix.lower() in {".xci", ".dcp", ".qip", ".vhd", ".vhdl"}:
            finding(
                "blocker",
                "unsupported-input",
                "This is VHDL or a finished block of an FPGA maker, and nothing here can build it. "
                "Bring the same block as Verilog or SystemVerilog.",
                name,
            )
        if path.suffix.lower() not in {".v", ".sv", ".vh", ".svh"}:
            continue
        if path.stat().st_size > SCANNED:
            finding(
                "blocker",
                "scan-limit",
                "This file is larger than 4 MB and was not looked through. Look through it "
                "yourself.",
                name,
            )
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        text = without_comments(text)
        if name in chip and (started := start_values(text)):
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
                    "This line seems to use a part that only an FPGA has. Write it in plain "
                    "Verilog, or use a tested block made for the chip.",
                    name,
                    number,
                )
            if re.search(r"`pragma\s+protect|begin_protected", line):
                finding(
                    "blocker",
                    "encrypted-ip",
                    "This code is encrypted, and the open tools cannot read it. Ask its maker for "
                    "code that can be read, or replace it.",
                    name,
                    number,
                )
        for match in READMEM.finditer(text):
            number, comes_from = text.count("\n", 0, match.start()) + 1, (match[2] or "").strip()
            if match[1]:
                if wrong := memory_file(project, projects, match[1], name, name in chip):
                    finding("blocker", "memory-file", wrong[0], name, number, wrong[1])
            else:
                finding(
                    "warning" if data_files(project) else "blocker",
                    "memory-file",
                    f"The name of the data file comes from {comes_from}, so it was not looked for. "
                    "Make sure that the file is on the project's list."
                    if re.fullmatch(r"`?\w+", comes_from) else
                    "The name of the data file is put together here, so it was not looked for. "
                    "Make sure that every file it can be is on the project's list.",
                    name,
                    number,
                )
            if name in chip:   # what only a test reads never becomes a part of the chip
                finding(
                    "warning",
                    "memory-mapping",
                    "An FPGA fills this memory when it starts, a chip does not. Decide what it "
                    "becomes there (a ROM of gates, or a RAM that the circuit fills after the "
                    "reset) and look at its size.",
                    name,
                    number,
                )
    finding(
        "warning",
        "coverage",
        "This review only looks through the text. Simulate the design and run the RTL lint, the "
        "synthesis and the chip checks before you rely on it.",
    )
    finding(
        "warning",
        "licenses",
        "Nobody checked the licences here. Make sure that you may pass on the code, the blocks "
        "and the data before you share them.",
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


MANIFEST = "nanomuck-handoff-manifest.json"
RESERVED = {"NANOMUCK-HANDOFF.md", MANIFEST, "wafersmith-handoff-manifest.json"}
BOARD_FILES = (".xdc", ".qsf", ".pcf", ".ucf", ".lpf")   # pins and clocks of an FPGA board


def export_handoff(project, projects):
    from nanomuckd.import_proposal import names_in  # it needs this file first

    review = portability(project, projects)
    paths = set(review["inputs"])
    descriptor_name = Path(project.descriptorPath).relative_to(project.root).as_posix()
    paths.add(descriptor_name)
    if project.descriptor.get("asic", {}).get("sdc"):
        paths.add(project.descriptor["asic"]["sdc"])
    snapshots = {}
    total = 0
    for name in sorted(paths):
        if name in RESERVED:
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
    there, _ = names_in(Path(project.root), time.monotonic() + 2)
    left_out = sorted(name for name in there
                      if name.lower().endswith(BOARD_FILES) and name not in snapshots)[:20]
    manifest = {
        "schemaVersion": 1,
        "readyForTapeout": False,
        "review": review,
        "leftOut": left_out,
        "sha256": {name: hashlib.sha256(data).hexdigest() for name, data in snapshots.items()},
    }
    name = f".wafersmith/exports/handoff-{uuid4().hex[:12]}.zip"
    target = projects._inside_root(project.root, name)
    target.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(target, "x", ZIP_DEFLATED) as archive:
        for path, data in snapshots.items():
            archive.writestr(path, data)
        archive.writestr("NANOMUCK-HANDOFF.md", GUIDE)
        archive.writestr(MANIFEST, json.dumps(manifest, indent=2))
    return {
        "path": name,
        "readyForTapeout": False,
        "files": len(snapshots),
        "included": sorted(snapshots),
        "leftOut": left_out,
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
    }
