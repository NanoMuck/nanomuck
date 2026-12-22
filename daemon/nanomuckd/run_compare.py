"""What changed between two builds: LibreLane parameters, design files and settings.

Each ASIC build records the configuration it ran with (``generatedConfig``) and a
fingerprint of its input files; comparing two builds shows which parameters differ and
which files changed, so a different result can be traced to its cause.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from nanomuckd.freshness import files_of
from nanomuckd.models import Job

# A field of FlowMetrics: its words and its unit on the screen, in the order of the table.
MEASUREMENTS = {
    "wns": ("Worst time reserve (WNS)", "ns"), "tns": ("Sum of all late paths (TNS)", "ns"),
    "areaUm2": ("Cell area", "µm²"), "cellCount": ("Cells", ""),
    "utilizationPercent": ("Utilisation", "%"), "wirelengthUm": ("Wire length", "µm"),
    "drcCount": ("Design rule errors (DRC)", ""),
}


def percent(value: Any) -> Any:
    """LibreLane gives the utilisation as a part of one, and the records keep it so. A value above
    one is a percent already: a chip that is filled to less than 1 % does not happen."""
    fraction = isinstance(value, int | float) and value <= 1
    return round(value * 100, 4) if fraction else value


def _checks(job: Job) -> dict[str, tuple[str, str]]:
    evidence = job.buildEvidence
    return {check.id: (check.label, check.status) for check in evidence.checks} if evidence else {}


def _config(job: Job) -> dict[str, Any]:
    if not job.generatedConfig:
        return {}
    try:
        data = json.loads((Path(job.projectRoot) / job.generatedConfig).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {key: value for key, value in data.items() if key != "meta"}


def compare(newer: Job, older: Job) -> dict[str, Any]:
    a, b = _config(older), _config(newer)
    changed = [{"name": key, "before": a.get(key), "after": b.get(key)}
               for key in sorted(set(a) | set(b)) if a.get(key) != b.get(key)]
    files_a, files_b = files_of(older.inputFingerprint), files_of(newer.inputFingerprint)
    files = [{"path": path, "change": "added" if path not in files_a else
              "removed" if path not in files_b else "modified"}
             for path in sorted(set(files_a) | set(files_b))
             if files_a.get(path) != files_b.get(path)]
    before = older.metrics.model_dump() if older.metrics else {}
    after = newer.metrics.model_dump() if newer.metrics else {}
    measurements = []
    for key in [*MEASUREMENTS, *sorted((set(before) | set(after)) - set(MEASUREMENTS))]:
        if key not in before and key not in after:
            continue
        label, unit = MEASUREMENTS.get(key, (key, ""))
        old_value, new_value = before.get(key), after.get(key)
        if unit == "%":
            old_value, new_value = percent(old_value), percent(new_value)
        delta = (round(new_value - old_value, 9) if isinstance(old_value, (int, float))
                 and isinstance(new_value, (int, float)) else None)
        measurements.append({"name": key, "label": label, "unit": unit,
                             "before": old_value, "after": new_value, "delta": delta})
    checks_a, checks_b = _checks(older), _checks(newer)
    return {
        "newer": newer.id, "older": older.id,
        "parameters": changed, "files": files,
        "settingsChanged": newer.settingsDigest != older.settingsDigest,
        "configsRecorded": bool(a) and bool(b),
        "measurements": measurements,
        "checks": [{"name": key, "label": (checks_b.get(key) or checks_a[key])[0],
                    "before": checks_a.get(key, ("", None))[1],
                    "after": checks_b.get(key, ("", None))[1]}
                   for key in sorted(set(checks_a) | set(checks_b))],
    }
