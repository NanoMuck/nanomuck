"""Replacement for LibreLane's Magic fatal-error capture in chip builds.

The foundry sky130_fd_io GDS contains one malformed polygon (an unclosed boundary in
``sky130_fd_io__overlay_vddio_lvc``). Magic reports it while reading the whole IO
library, and LibreLane's heuristic treats it as fatal, which stops every padframe
build. NanoMuck disables that heuristic for chip builds only and re-applies the
same patterns afterwards, allowing just the exact known PDK message.
"""

from __future__ import annotations

import re
from pathlib import Path

# Same patterns as librelane.steps.magic.MagicOutputProcessor (LibreLane 3.0.14).
FATAL_PATTERNS = [re.compile(rx) for rx in (
    r"DEF read.*\(Error\).*",
    r"LEF read.*\(Error\).*",
    r"Error while reading cell(?!.*Warning:).*",
    r".*Calma output error.*",
    r".*is an abstract view.*",
)]
KNOWN_PDK_ISSUES = [(
    re.compile(r'Error while reading cell "sky130_fd_io__overlay_vddio_lvc" '
               r"\(byte position \d+\): Boundary is not closed\."),
    "Known malformed polygon in the foundry sky130_fd_io GDS "
    "(cell sky130_fd_io__overlay_vddio_lvc)",
)]


def scan_magic_logs(run_directory: Path) -> tuple[list[str], list[str]]:
    """Return (unexpected fatal lines, accepted known-PDK notes) from Magic step logs."""
    unexpected: list[str] = []
    accepted: list[str] = []
    for log in sorted(run_directory.glob("*-magic-*/*.log")):
        try:
            lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            if not any(pattern.match(line) for pattern in FATAL_PATTERNS):
                continue
            known = next((note for pattern, note in KNOWN_PDK_ISSUES if pattern.match(line)), None)
            entry = f"{log.parent.name}: {line.strip()}"
            if known:
                if known not in accepted:
                    accepted.append(known)
            else:
                unexpected.append(entry)
    return unexpected, accepted
