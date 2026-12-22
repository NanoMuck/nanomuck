"""Pin the wafer.space GF180MCU run assets NanoMuck uses (maintainer script).

    python scripts/pin-wafer-space-assets.py run3

Downloads the official project template and precheck at fixed commits through the GitHub
CLI (`gh api`) and records every file's SHA-256 in MANIFEST.json. It also writes a few
derived files under `siliconbench/`, each recorded with the transformation applied:

* `config.json`, `slots.json`, `macros_5v.json`, `macros_3v3.json`: the template's YAML read
  with PyYAML, so the daemon needs no YAML parser;
* `pdn_cfg_nosram.tcl`: the template's power-grid script without its final block, which
  always sources an SRAM grid for `i_chip_core.sram_0`/`sram_1` and so fails for a core
  without SRAMs.

When a new run opens, add it below with the template and precheck tags wafer.space
announces, re-run, review the diff, and update daemon/nanomuckd/targets/wafer_space.py
and docs/WAFER_SPACE.md.
"""

from __future__ import annotations

import base64
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import yaml

RUNS = {
    "run3": {
        "template": ("wafer-space/gf180mcu-project-template",
                     "33194e694f02a392dcf561d7d9fbcc70714cf3af", "1.5.8"),
        "precheck": ("wafer-space/gf180mcu-precheck",
                     "8d58ff75fb9e2169a37876696eb470a42c6c9701", "1.7.3"),
        # flake.lock of the template; the precheck's (5fe3db1) is an ancestor.
        "librelane": "f18a07aabb2dd3d6a7e3acc8c3b3621baa784a08",
        "buildPdk": "f6eeac7dad085ffcc829ccfd721f7b4ce39edcf7",
        "precheckPdk": "d658698bd8bcf4e05fc7b5991a701247ba0d744c",
    },
}
# Files that only drive the template's own CI or development shell are not needed.
# flake.nix/flake.lock are kept: builds and prechecks run in exactly these environments.
SKIP = (".github/actions/", "shell.nix", "Dockerfile", ".dockerignore", "scripts/dev-shell",
        ".github/workflows/docker-publish.yml")
SRAM_BLOCK = 'puts "$::env(SRAM_DEFINE)"\n'


def gh(*args: str) -> str:
    return subprocess.run(["gh", "api", *args], check=True, capture_output=True,
                          text=True).stdout


def files(repo: str, ref: str) -> list[str]:
    tree = json.loads(gh(f"repos/{repo}/git/trees/{ref}?recursive=1"))
    # Upstream .gitignore files are left out: inside this repository they would make git
    # ignore pinned assets (the precheck's ignores *.gds, dropping its golden masks).
    return sorted(item["path"] for item in tree["tree"] if item["type"] == "blob"
                  and not item["path"].startswith(SKIP) and item["path"] not in SKIP
                  and Path(item["path"]).name != ".gitignore")


def fetch(repo: str, ref: str, path: str) -> bytes:
    return base64.b64decode(gh(f"repos/{repo}/contents/{path}?ref={ref}", "--jq", ".content"))


def main(run: str) -> None:
    spec = RUNS[run]
    target = Path(__file__).resolve().parents[1] / "targets" / "wafer-space" / run
    manifest = {"run": run, "pdk": "gf180mcuD", "librelane": spec["librelane"],
                "buildPdk": spec["buildPdk"], "precheckPdk": spec["precheckPdk"],
                "sources": {}, "files": {}, "derived": {}}

    def write(relative: str, data: bytes) -> None:
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        manifest["files"][relative] = hashlib.sha256(data).hexdigest()
        print(relative, file=sys.stderr)

    for prefix in ("template", "precheck"):
        repo, ref, tag = spec[prefix]
        manifest["sources"][prefix] = {"repository": f"https://github.com/{repo}",
                                       "tag": tag, "commit": ref, "license": "Apache-2.0"}
        for path in files(repo, ref):
            write(f"{prefix}/{path}", fetch(repo, ref, path))

    for prefix, expected in (("template", spec["librelane"]), ("precheck", None)):
        lock = json.loads((target / prefix / "flake.lock").read_text(encoding="utf-8"))
        rev = lock["nodes"]["librelane"]["locked"]["rev"]
        manifest["sources"][prefix]["librelane"] = rev
        assert expected is None or rev == expected, (prefix, rev)

    librelane = target / "template" / "librelane"
    slots = {path.stem.removeprefix("slot_"): yaml.safe_load(path.read_text(encoding="utf-8"))
             for path in sorted((librelane / "slots").glob("slot_*.yaml"))}
    write("siliconbench/slots.json", (json.dumps(slots, indent=2) + "\n").encode())
    manifest["derived"]["siliconbench/slots.json"] = "template/librelane/slots/*.yaml as JSON"
    config = yaml.safe_load((librelane / "config.yaml").read_text(encoding="utf-8"))
    write("siliconbench/config.json", (json.dumps(config, indent=2) + "\n").encode())
    manifest["derived"]["siliconbench/config.json"] = "template/librelane/config.yaml as JSON"
    for domain in ("5v", "3v3"):
        macros = yaml.safe_load((librelane / "macros" / f"macros_{domain}.yaml").read_text(
            encoding="utf-8"))
        name = f"siliconbench/macros_{domain}.json"
        write(name, (json.dumps(macros, indent=2) + "\n").encode())
        manifest["derived"][name] = f"template/librelane/macros/macros_{domain}.yaml as JSON"
    pdn = (librelane / "pdn" / "pdn_cfg.tcl").read_text(encoding="utf-8")
    assert pdn.count(SRAM_BLOCK) == 1, "pdn_cfg.tcl changed: review the SRAM block"
    write("siliconbench/pdn_cfg_nosram.tcl",
          (pdn[:pdn.index(SRAM_BLOCK)].rstrip() + "\n"
           "# SiliconBench: the template's SRAM grid block is removed here; this core\n"
           "# instantiates no SRAM macros.\n").encode())
    manifest["derived"]["siliconbench/pdn_cfg_nosram.tcl"] = (
        "template/librelane/pdn/pdn_cfg.tcl up to (not including) its final block, which "
        "sources pdn_5v_sram.tcl/pdn_3v3_sram.tcl for i_chip_core.sram_0/1")
    (target / "MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n",
                                          encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "run3")
