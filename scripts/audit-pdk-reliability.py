"""Inventory installed PDK resources without confusing ESD cells with qualification."""

import argparse
import hashlib
import json
import re
from pathlib import Path


def current_density_rules(text):
    layers = {}
    for name, block in re.findall(r"(?ms)^LAYER\s+(\w+)\s*\n(.*?)^END\s+\1\s*$", text):
        kind = re.search(r"\bTYPE\s+(ROUTING|CUT)\s*;", block)
        width = re.search(r"\bWIDTH\s+([\d.eE+-]+)\s*;", block)
        limits = {}
        for mode, category, value, comment in re.findall(
            r"(DC|AC)CURRENTDENSITY\s+(AVERAGE|RMS|PEAK)\s+([\d.eE+-]+)\s*;([^\n]*)", block
        ):
            limits[f"{mode}_{category}"] = {"value": float(value), "comment": comment.strip()}
        if kind and limits:
            layers[name] = {
                "type": kind[1],
                "minimumWidthUm": float(width[1]) if width else None,
                "units": "mA/um" if kind[1] == "ROUTING" else "mA/cut",
                "limits": limits,
            }
    return layers


def inventory(pdk):
    pdk = pdk.resolve(strict=True)
    files = sorted(p for p in pdk.rglob("*") if p.is_file())
    esd = [
        p
        for p in files
        if "esd" in p.name.lower() and p.suffix in {".mag", ".spice", ".lef", ".gds"}
    ]
    qualification_name = re.compile(
        r"(^|[^a-z0-9])(em|electromigration|reliability|ageing|aging|tddb|bti|hci)([^a-z0-9]|$)"
    )
    candidates = [p for p in files if qualification_name.search(p.name.lower())]
    techlef = pdk / "libs.ref/sky130_fd_sc_hd/techlef/sky130_fd_sc_hd__nom.tlef"
    em = current_density_rules(techlef.read_text()) if techlef.is_file() else {}

    def entry(path):
        return {
            "path": path.relative_to(pdk).as_posix(),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }

    return {
        "pdkResolvedPath": str(pdk),
        "fileCount": len(files),
        "searchScope": "Recursive filename inventory; not approval of any model or deck",
        "esdCellResources": [entry(p) for p in esd],
        "qualificationCandidates": [entry(p) for p in candidates],
        "nativeEmRules": {
            "source": entry(techlef) if em else None,
            "layers": em,
            "scope": "Native technology LEF current limits; not a lifetime qualification deck",
        },
        "qualified": False,
        "readyForTapeout": False,
        "findings": [
            {
                "check": "EM",
                "status": "requires_qualified_inputs",
                "required": [
                    "Temperature/lifetime derating beyond the native LEF limits",
                    "Per-segment dynamic current evidence and geometry mapping",
                    "Approved pass/fail report for the exact layout",
                ],
            },
            {
                "check": "Aging",
                "status": "requires_qualified_inputs",
                "required": [
                    "Approved BTI/HCI/TDDB models and simulator",
                    "Mission lifetime, temperature and operating duty profile",
                    "Aged performance report bound to the exact layout",
                ],
            },
            {
                "check": "ESD/latch-up",
                "status": "requires_qualified_inputs",
                "required": [
                    "Selected shuttle's complete pad/switch/supply protection network",
                    "Approved HBM/CDM/latch-up requirements and qualification evidence",
                    "Whole-assembly connectivity and acceptance review",
                ],
            },
        ],
        "sources": [
            "https://github.com/google/skywater-pdk/blob/main/docs/verification.rst",
            "https://github.com/TinyTapeout/tt-multiplexer/blob/main/ol2/tt_top/openframe_project_wrapper.v",
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdk", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = inventory(args.pdk)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(report, indent=2) + "\n")
    temporary.replace(args.output)
    print(
        json.dumps(
            {
                "files": report["fileCount"],
                "esdResources": len(report["esdCellResources"]),
                "qualificationCandidates": len(report["qualificationCandidates"]),
                "qualified": False,
            }
        )
    )


if __name__ == "__main__":
    main()
