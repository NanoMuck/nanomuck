"""Pin PDK signoff assets that a ciel PDK release does not ship (maintainer script).

GF180MCU: the ciel/open_pdks gf180mcu release used by LibreLane 3.0.14 has no KLayout DRC
runset. The wafer.space GF180MCU distribution (Apache-2.0, the PDK behind the wafer.space
GF180 shuttles) carries the foundry KLayout DRC deck. Files are fetched at a fixed commit
through the GitHub CLI and recorded with SHA-256 in MANIFEST.json.
"""

from __future__ import annotations

import base64
import hashlib
import json
import subprocess
from pathlib import Path

REPO, COMMIT = "wafer-space/gf180mcu", "ac7d8696de96a4d708e768b607ae37f02207a354"
PREFIX = "gf180mcuD/libs.tech/klayout/tech/drc/"


def gh(path: str) -> str:
    return subprocess.run(["gh", "api", path], check=True, capture_output=True,
                          text=True).stdout


def main() -> None:
    target = Path(__file__).resolve().parents[1] / "targets" / "pdks" / "gf180mcu" / "klayout-drc"
    tree = json.loads(gh(f"repos/{REPO}/git/trees/{COMMIT}?recursive=1"))["tree"]
    files = sorted(item["path"] for item in tree if item["type"] == "blob"
                   and item["path"].startswith(PREFIX) and item["path"].endswith(".drc"))
    manifest = {"pdk": "gf180mcu", "purpose": "KLayout DRC runset",
                "source": {"repository": f"https://github.com/{REPO}", "commit": COMMIT,
                           "license": "Apache-2.0", "path": PREFIX},
                "defines": {"feol": "true", "beol": "true", "offgrid": "true",
                            "run_mode": "deep", "metal_top": "11K", "metal_level": "5LM",
                            "mim_option": "B"},
                "files": {}}
    for path in files:
        data = base64.b64decode(json.loads(gh(f"repos/{REPO}/contents/{path}?ref={COMMIT}"))[
            "content"])
        relative = path[len(PREFIX):]
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        manifest["files"][relative] = hashlib.sha256(data).hexdigest()
    license_text = base64.b64decode(json.loads(gh(
        f"repos/{REPO}/contents/LICENSE?ref={COMMIT}"))["content"])
    (target / "LICENSE").write_bytes(license_text)
    (target / "MANIFEST.json").write_bytes(
        (json.dumps(manifest, indent=2) + "\n").encode("utf-8"))
    print(f"{len(files)} files pinned")


if __name__ == "__main__":
    main()
