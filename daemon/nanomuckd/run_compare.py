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
    for key in sorted(set(before) | set(after)):
        old_value, new_value = before.get(key), after.get(key)
        delta = (new_value - old_value if isinstance(old_value, (int, float))
                 and isinstance(new_value, (int, float)) else None)
        measurements.append({"name": key, "before": old_value, "after": new_value, "delta": delta})
    return {
        "newer": newer.id, "older": older.id,
        "parameters": changed, "files": files,
        "settingsChanged": newer.settingsDigest != older.settingsDigest,
        "configsRecorded": bool(a) and bool(b),
        "measurements": measurements,
        "checks": [{"name": key, "before": checks_a.get(key), "after": checks_b.get(key)}
                   for checks_a, checks_b in [(
                       {check.id: check.status for check in older.buildEvidence.checks}
                       if older.buildEvidence else {},
                       {check.id: check.status for check in newer.buildEvidence.checks}
                       if newer.buildEvidence else {})]
                   for key in sorted(set(checks_a) | set(checks_b))],
    }
