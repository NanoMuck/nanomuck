"""Classify design-rule (slew/capacitance/fanout) violators of a chip build.

LibreLane applies the core standard-cell limits (``MAX_TRANSITION_CONSTRAINT``,
``MAX_CAPACITANCE_CONSTRAINT``, ``MAX_FANOUT_CONSTRAINT``) to every net, including the
pad ring: bond-pad pins carrying the off-chip load and the ring's abutment buses
(``AMUXBUS_A/B``) that connect every ring cell. Those limits are not meaningful there, but
the off-chip edge rates are real board-level behaviour. This module separates pad-ring pins
from core pins so the checklist says exactly which is which.
"""

from __future__ import annotations

import re
from pathlib import Path

SECTIONS = {"max slew": "max_slew", "max capacitance": "max_cap", "max fanout": "max_fanout"}


def violators(run: Path, corners: dict[str, set[str]] | None = None
              ) -> dict[str, dict[str, float]]:
    """Worst value per violating pin for each check, over every post-route STA corner.
    ``corners`` (if given) collects the corners where each check has violators."""
    found: dict[str, dict[str, float]] = {key: {} for key in SECTIONS.values()}
    for report in sorted(run.glob("*-openroad-stapostpnr/*/checks.rpt")):
        corner = report.parent.name
        section = None
        for line in report.read_text(encoding="utf-8", errors="replace").splitlines():
            stripped = line.strip()
            if stripped in SECTIONS:
                section = SECTIONS[stripped]
                continue
            if stripped.startswith("====") or stripped.endswith("violation count"):
                section = None
                continue
            match = re.match(r"(\S+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+\(VIOLATED\)", stripped)
            if section and match:
                pin, value = match[1], float(match[3])
                found[section][pin] = max(value, found[section].get(pin, value))
                if corners is not None:
                    corners.setdefault(section, set()).add(corner)
    return found


def split_pins(pins: dict[str, float], pad_instances: set[str], pad_ports: set[str]
               ) -> tuple[dict[str, float], dict[str, float]]:
    """(pad-ring pins, core pins)."""
    ring, core = {}, {}
    for pin, value in pins.items():
        owner = pin.split("/", 1)[0]
        target = ring if (owner in pad_instances or pin in pad_ports) else core
        target[pin] = value
    return ring, core
