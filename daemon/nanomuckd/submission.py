"""Prepare an offline target workspace, never claim unverified chip acceptance."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path
from uuid import uuid4

from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.resource_files import shipped_file

TEMPLATE_REVISION = "301590bc02ffeabc2bb176489de9db0818a4b958"
SUPPORT_REVISION = "01d5d2814fa9dd61e9d211e0b235a4a592a9316a"
TOP = "tt_um_siliconbench_pwm"
ASSETS = "targets/tinytapeout/ttsky-analog"


def prepare_submission(project: ProjectInfo, projects: ProjectService) -> dict:
    if project.descriptor.get("design", {}).get("top") != "pwm4":
        raise ProjectError("This step is for the PWM to Analog Lab and projects made from it")
    if not project.descriptor.get("analog") or not project.descriptor.get("layout"):
        raise ProjectError("This step needs the circuit and the layout of the PWM to Analog Lab")
    assets = shipped_file(ASSETS, ASSETS)
    names = ["info.yaml", "project.v", "gds.yaml", "LICENSE", "tt_analog_1x2.def"]
    if any(not (assets / name).is_file() for name in names):
        raise ProjectError("Pinned Tiny Tapeout assets are missing from this app build")
    root = Path(project.root)
    initial_fingerprint = projects.input_fingerprint(project)
    destination = root / ".wafersmith" / "submissions" / f"ttsky-{uuid4().hex[:12]}"
    destination.mkdir(parents=True, exist_ok=False)
    files = {}

    def write(relative: str, contents: str) -> None:
        path = projects._inside_root(str(destination), relative)
        path.parent.mkdir(parents=True, exist_ok=True)
        projects._atomic_write(path, contents)
        files[relative] = hashlib.sha256(path.read_bytes()).hexdigest()

    for name in names:
        write(f"upstream/{name}", (assets / name).read_text(encoding="utf-8"))
    info = (assets / "info.yaml").read_text(encoding="utf-8")
    info = info.replace('"tt_um_example"', f'"{TOP}"')
    info = info.replace('title:        ""', 'title:        "NanoMuck PWM analog learning chip"')
    info = info.replace('author:       ""', 'author:       "TODO: your author name"')
    info = info.replace("clock_hz:     0", "clock_hz:     10000000")
    info = info.replace('description:  ""', 'description:  "PWM filter and OTA buffer integration"')
    for pin, label in {
        "ui[0]": "duty bit 0",
        "ui[1]": "duty bit 1",
        "ui[2]": "duty bit 2",
        "ui[3]": "duty bit 3",
        "uo[0]": "PWM monitor",
        "ua[0]": "buffered analog output",
        "ua[1]": "filter node probe",
    }.items():
        info = info.replace(f'{pin}: ""', f'{pin}: "{label}"')
    write("info.yaml", info)
    # An analog custom-GDS interface is a port-only stub, not a synthesized chip.
    stub = (assets / "project.v").read_text(encoding="utf-8").replace("tt_um_example", TOP)
    write("src/project.v", stub)
    write("LICENSE", (assets / "LICENSE").read_text(encoding="utf-8"))
    write("layout/tt_analog_1x2.def", (assets / "tt_analog_1x2.def").read_text(encoding="utf-8"))
    write(
        "layout/start.tcl",
        "# Open with native Magic, using SKY130A.\n"
        "set base [file dirname [info script]]\n"
        "set status_file [open [file join $base template-load.txt] w]\n"
        "if {[catch {def read [file join $base tt_analog_1x2.def]} reason]} {\n"
        '  puts $status_file "FAILED: $reason"\n'
        "  close $status_file\n"
        "  error $reason\n"
        "}\n"
        'puts $status_file "LOADED: [cellname list top]"\n'
        "close $status_file\n"
        "view\n",
    )
    # Preserve upstream CI as reference. It is not enabled or uploaded automatically.
    write(
        "integration/connection-plan.json",
        json.dumps(
            {
                "status": "planned-not-routed",
                "pdk": "sky130A",
                "supply": "VDPWR=1.8V",
                "connections": [
                    ["ui_in[3:0]", "pwm4.duty"],
                    ["clk", "pwm4.clk"],
                    ["rst_n", "pwm4.rst_n"],
                    ["pwm4.pwm_out", "uo_out[0]", "PDK resistor input"],
                    ["PDK resistor output", "PDK capacitor", "OTA.VINP", "ua[1]"],
                    ["OTA.VOUT", "OTA.VINN", "ua[0]"],
                ],
                "tieoffs": ["uo_out[7:1]", "uio_out[7:0]", "uio_oe[7:0]"],
                "warning": "Ideal simulation R/C are not physical PDK devices",
            },
            indent=2,
        )
        + "\n",
    )
    copied = set()
    excluded_generated = []
    declared_dependencies = set(project.descriptor.get("design", {}).get("dependencies", []))
    for item in projects.list_files(project.root):
        if item.kind != "file" or item.path.startswith((".wafersmith/", "submission/")):
            continue
        path = projects._inside_root(project.root, item.path)
        # Bulk waveforms are derived evidence, not source. Preserve them in the
        # original project and bind an exclusion inventory instead of copying
        # multi-megabyte traces into every submission preparation workspace.
        if (
            item.path.startswith("layout/combined/pvt/")
            and path.suffix.lower() == ".csv"
            and item.path not in declared_dependencies
        ):
            excluded_generated.append(
                {
                    "path": item.path,
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    "reason": "Generated PVT waveform retained in original project",
                }
            )
            continue
        if path.suffix.lower() not in {
            ".sv",
            ".v",
            ".cir",
            ".spice",
            ".mag",
            ".tcl",
            ".md",
            ".py",
            ".sch",
            ".sym",
            ".yaml",
            ".json",
            ".sdc",
            ".csv",
        }:
            continue
        if path.stat().st_size > 10_000_000:
            raise ProjectError(f"Source exceeds export size limit: {item.path}")
        write(f"source_design/{item.path}", path.read_text(encoding="utf-8"))
        copied.add(item.path)
    write(f"source_design/project{Path(project.descriptorPath).suffix}",
          json.dumps(project.descriptor, indent=2) + "\n")
    blockers = [
        "Replace the author placeholder and choose the actual SKY shuttle revision",
        "Replace ideal resistor/capacitor with physical SKY130 devices",
        "Integrate digital and analog macros into the official DEF boundary",
        "Route signal connections, power stripes and unused-output tieoffs",
        "Generate whole-chip GDS and LEF; block-level outputs are not substitutes",
        "Pass whole-chip DRC/LVS, antenna/density, extraction and corner checks",
        "Run official Tiny Tapeout precheck and submission review",
    ]
    integration = None
    proof_path = root / "layout/combined/verification.json"
    if proof_path.is_file():
        proof = json.loads(proof_path.read_text(encoding="utf-8"))
        if proof.get("schemaVersion") != 1 or not proof.get("files"):
            raise ProjectError("Integrated verification record is invalid; rerun native checks")
        for relative, expected in proof["files"].items():
            source = projects._inside_root(project.root, relative)
            if not source.is_file() or hashlib.sha256(source.read_bytes()).hexdigest() != expected:
                raise ProjectError(
                    f"Integrated evidence is stale: {relative}. Rerun native checks."
                )
        for source_name, target_name in {
            "routed.gds": f"gds/{TOP}.gds",
            "routed.lef": f"lef/{TOP}.lef",
            "final.spice": "evidence/extracted.spice",
            "fullchip-lvs.log": "evidence/fullchip-lvs.log",
            "full-flat.spice": "evidence/full-flat.spice",
            "full-flat-lvs.log": "evidence/full-flat-lvs.log",
            "extracted-capacitance.spice": "evidence/extracted-capacitance.spice",
            "extracted-performance.json": "evidence/extracted-performance.json",
            "fullchip-rc.spice": "evidence/fullchip-rc.spice",
            "fullchip-rc-performance.json": "evidence/fullchip-rc-performance.json",
            "rc-extraction.log": "evidence/rc-extraction.log",
            "antenna.log": "evidence/antenna.log",
            "density.lyrdb": "evidence/density.lyrdb",
            "DEMO_SPEC.md": "evidence/DEMO_SPEC.md",
            "SIMULATOR_COMPATIBILITY.md": "evidence/SIMULATOR_COMPATIBILITY.md",
            "precheck-results.md": "evidence/precheck-results.md",
            "precheck-results.xml": "evidence/precheck-results.xml",
            "physical-corners.json": "evidence/physical-corners.json",
            "verification.json": "evidence/verification.json",
        }.items():
            # Existing user projects may carry an earlier valid record. Export
            # only evidence that their record binds; new examples bind all of it.
            if source_name != "verification.json" and (
                f"layout/combined/{source_name}" not in proof["files"]
            ):
                continue
            source = projects._inside_root(project.root, f"layout/combined/{source_name}")
            target = projects._inside_root(str(destination), target_name)
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temporary:
                temporary_name = temporary.name
                with source.open("rb") as stream:
                    shutil.copyfileobj(stream, temporary)
            os.replace(temporary_name, target)
            files[target_name] = hashlib.sha256(target.read_bytes()).hexdigest()
        blockers = [
            "Complete author metadata and confirm the actual shuttle reservation",
            *proof["remaining"],
        ]
        integration = {
            "layout": f"gds/{TOP}.gds",
            "precheck": proof["precheck"],
            "pdkRevision": proof["pdkRevision"],
            "lvsScope": proof["lvsScope"],
        }
        plan = json.loads((destination / "integration/connection-plan.json").read_text())
        plan["status"] = "routed-native-layout-with-recorded-checks"
        plan["warning"] = "Checks cover the recorded design only; shuttle acceptance is outstanding"
        write("integration/connection-plan.json", json.dumps(plan, indent=2) + "\n")
    write(
        "README.md",
        "# Tiny Tapeout SKY130 integration workspace\n\n"
        "This is a preparation workspace, NOT a tapeout-ready chip.\n\n"
        "Open layout/start.tcl in native Magic to load the unchanged official 1x2 DEF.\n"
        "Source designs are preserved under source_design/. The custom-GDS interface\n"
        "stub in src/project.v declares pins only; do not synthesize it as the chip.\n"
        "Bulk PVT waveforms stay in the original project; "
        "exclusions are hash-listed in the manifest.\n"
        "Use integration/connection-plan.json as the wiring checklist.\n\n"
        "The official CI is retained in upstream/gds.yaml as a reference, not enabled.\n"
        "It expects completed gds/ and lef/ outputs. Preserve upstream attribution.\n\n"
        + "\n".join(f"- {item}" for item in blockers)
        + (
            "\n\nChecked integrated GDS/LEF are in gds/ and lef/. Open the GDS in native KLayout.\n"
            "Reports in evidence/ are hash-bound to these source files.\n"
            "This is not shuttle acceptance.\n"
            if integration
            else ""
        )
        + "\n",
    )
    report = {
        "target": "Tiny Tapeout SKY130",
        "stage": "checked physical integration" if integration else "submission preparation",
        "readyForTapeout": False,
        "directory": destination.relative_to(root).as_posix(),
        "templateRevision": TEMPLATE_REVISION,
        "supportRevision": SUPPORT_REVISION,
        "ruleReference": "https://tinytapeout.com/specs/analog/",
        "upstream": "https://github.com/TinyTapeout/ttsky-analog-template",
        "inputFingerprint": initial_fingerprint,
        "sourceFiles": sorted(copied),
        "excludedGeneratedArtifacts": excluded_generated,
        "files": files,
        "blockers": blockers,
        "integration": integration,
    }
    if initial_fingerprint != projects.input_fingerprint(project):
        raise ProjectError("The design changed during export; prepare a fresh workspace")
    write("submission-manifest.json", json.dumps(report, indent=2) + "\n")
    return report
