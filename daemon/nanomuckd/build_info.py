"""Which source revision this daemon was built from.

The installer build writes ``resources/revision.txt`` (scripts/build-windows.ps1); a source
checkout asks git. The IDE shows the revision next to its own, so an installed app that lags
the newest build is visible instead of silent.
"""

from __future__ import annotations

import os
import subprocess
from functools import cache
from pathlib import Path


@cache
def revision() -> str:
    if os.environ.get("NANOMUCK_REVISION"):
        return os.environ["NANOMUCK_REVISION"].strip()[:40]
    packaged = Path(__file__).resolve().parent / "resources" / "revision.txt"
    try:
        return packaged.read_text(encoding="utf-8").strip()[:40] or "unknown"
    except OSError:
        pass
    try:
        result = subprocess.run(["git", "rev-parse", "--short=7", "HEAD"],
                                cwd=Path(__file__).resolve().parents[2], capture_output=True,
                                text=True, timeout=5, check=False)
        return result.stdout.strip() or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"
