"""Pin the Tiny Tapeout digital-tile assets NanoMuck uses (maintainer script).

    python scripts/pin-tinytapeout-assets.py ttsky26d|ttgf26c|ttihp27a

Downloads exact files from the official repositories at fixed commits through the GitHub
CLI (`gh api`) and records their SHA-256 in MANIFEST.json. When a new shuttle opens, add it
below with the template commit its gds.yaml uses, re-run, review the diff, add the profile
to daemon/nanomuckd/targets/tinytapeout.py, and update docs/TINYTAPEOUT.md.
"""

from __future__ import annotations

import base64
import hashlib
import json
import subprocess
import sys
from pathlib import Path

SUPPORT = "TinyTapeout/tt-support-tools"
SUPPORT_2026 = "01d5d2814fa9dd61e9d211e0b235a4a592a9316a"  # ttsky26d and ttgf26c
TEMPLATE_FILES = [
    ".github/workflows/docs.yaml", ".github/workflows/fpga.yaml", ".github/workflows/gds.yaml",
    ".github/workflows/test.yaml", ".gitignore", "LICENSE", "README.md", "docs/info.md",
    "info.yaml", "src/config.json", "src/project.v", "test/Makefile", "test/README.md",
    "test/requirements.txt", "test/tb.gtkw", "test/tb.v", "test/test.py",
]
SHUTTLES = {
    "ttsky26d": {
        "template": ("TinyTapeout/ttsky-verilog-template",
                     "68c3fd3f3ec640e5edcb6a5f74f360ebc016bb2a"),
        "pdk": "sky130A", "tech": "sky130A", "suffix": "pg",
        "tiles": ["1x1", "1x2", "2x2", "3x2", "4x2", "6x2", "8x2"],
        "pdkVersion": "open_pdks 8afc8346a57fe1ab7934ba5a6056ea8b43078e71",
        "support": SUPPORT_2026, "librelane": "3.0.14",
    },
    "ttgf26c": {
        "template": ("TinyTapeout/ttgf-verilog-template",
                     "e0d770f2c5683019858465324f6a4c36e94504db"),
        "pdk": "gf180mcuD", "tech": "gf180mcuD", "suffix": "pgvdd",
        "tiles": ["1x1", "1x2", "2x2", "3x2", "3x4", "4x2", "4x4"],
        "pdkVersion": "open_pdks 54435919abffb937387ec956209f9cf5fd2dfbee",
        "support": SUPPORT_2026, "librelane": "3.0.14",
    },
    # The shuttle's own repository (TinyTapeout/tinytapeout-ihp-27a) uses this
    # tt-support-tools commit and sets the PDK to ihp-sg13cmos5l.
    "ttihp27a": {
        "template": ("TinyTapeout/ttihp-verilog-template",
                     "3b87b05b738e62103995470f655c4d218d6407fb"),
        "pdk": "ihp-sg13cmos5l", "tech": "ihp-sg13cmos5l", "suffix": "pgvdd",
        "tiles": ["1x1", "1x2", "2x2", "3x2", "3x4", "4x2", "4x4", "5x4", "6x2", "6x4",
                  "8x2", "8x4"],
        "pdkVersion": "IHP-Open-PDK e73adb4045731ddec21634146d536380057f6a26",
        "support": "a329b99ef7e38e8c7953c06e2a02fb94bf67dbdd", "librelane": "3.1.0rc1",
    },
}


def fetch(repo: str, ref: str, path: str) -> bytes:
    out = subprocess.run(["gh", "api", f"repos/{repo}/contents/{path}?ref={ref}",
                          "--jq", ".content"], check=True, capture_output=True, text=True)
    return base64.b64decode(out.stdout)


def main(shuttle: str) -> None:
    spec = SHUTTLES[shuttle]
    target = Path(__file__).resolve().parents[1] / "targets" / "tinytapeout" / shuttle
    support_files = ["LICENSE", f"tech/{spec['tech']}/tile_sizes.yaml",
                     *[f"tech/{spec['tech']}/def/tt_block_{tile}_{spec['suffix']}.def"
                       for tile in spec["tiles"]]]
    manifest = {"shuttle": shuttle, "pdk": spec["pdk"], "librelane": spec["librelane"],
                "pdkVersion": spec["pdkVersion"], "sources": {}, "files": {}}
    for (repo, ref), files, prefix in ((spec["template"], TEMPLATE_FILES, "template"),
                                       ((SUPPORT, spec["support"]), support_files, "support")):
        manifest["sources"][prefix] = {"repository": f"https://github.com/{repo}",
                                       "commit": ref, "license": "Apache-2.0"}
        for path in files:
            data = fetch(repo, ref, path)
            destination = target / prefix / path
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
            manifest["files"][f"{prefix}/{path}"] = hashlib.sha256(data).hexdigest()
            print(f"{prefix}/{path}", file=sys.stderr)
    (target / "MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "ttsky26d")
