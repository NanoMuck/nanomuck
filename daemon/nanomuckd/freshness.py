"""Whether a recorded result still describes the current project.

A result is current only if *both* its input files and the descriptor settings that
produced it are unchanged. Input files are compared through ``inputFingerprint``. Settings
are compared through ``settingsDigest``: a digest of only the descriptor sections that kind
of job reads, so editing (say) an analog corner does not invalidate a digital build, while
changing the clock, die area, PDK, overrides, pads or target does.

Jobs recorded before ``settingsDigest`` existed have none and are treated as stale: we
cannot prove their settings match, so they do not count as evidence.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

# Descriptor sections each job kind depends on. Tiny Tapeout datasheet text
# (target.info, target.test) does not change the build.
SECTIONS: dict[str, tuple[str, ...]] = {
    "microfabrication": ("microfabrication",),
    "asic_flow": ("design", "asic", "chip", "target", "blocks"),
    "simulation": ("design", "simulation", "blocks"),
    "rtl_lint": ("design",),
    "digital_verification": ("design", "digitalVerification"),
    "analog_simulation": ("analog",),
    "monte_carlo": ("analog", "monteCarlo"),  # samples, seed, spread and limits
    "layout_verification": ("layout",),
    "post_layout_simulation": ("layout",),
    "rc_transient": ("layout",),
    "characterization": ("characterization",),
}
# Read by these checks since 0.5.0-rc.3, and only when the project has them: a recorded run of a
# project without blocks keeps its digest.
SECTIONS_WHEN_PRESENT = {"rtl_lint": ("blocks",), "digital_verification": ("blocks",)}
# One value of another section: CACE takes the process from the analog settings.
VALUES_WHEN_PRESENT = {"characterization": (("analog", "pdk"),)}
NON_BUILD_TARGET_KEYS = {"info", "test"}


def settings_digest(descriptor: dict[str, Any], kind: str) -> str | None:
    sections = SECTIONS.get(kind)
    if sections is None:
        return None
    relevant = {}
    for name in sections:
        value = descriptor.get(name)
        if name == "target" and isinstance(value, dict):
            value = {k: v for k, v in value.items() if k not in NON_BUILD_TARGET_KEYS}
        relevant[name] = value
    for name in SECTIONS_WHEN_PRESENT.get(kind, ()):
        if descriptor.get(name):
            relevant[name] = descriptor[name]
    for section, key in VALUES_WHEN_PRESENT.get(kind, ()):
        if value := (descriptor.get(section) or {}).get(key):
            relevant[f"{section}.{key}"] = value
    return hashlib.sha256(json.dumps(relevant, sort_keys=True).encode()).hexdigest()


def files_of(fingerprint: dict[str, str] | None) -> dict[str, str]:
    return {key: value for key, value in (fingerprint or {}).items() if key != "descriptor"}


def bridge_decks(descriptor: dict[str, Any]) -> list[str]:
    """The SPICE decks that RTL → SPICE writes the recorded digital waveform into."""
    bench = descriptor.get("layout", {}).get("postLayout", {}).get("bench")
    return [name for name in (descriptor.get("analog", {}).get("netlist"), bench) if name]


def staleness(job: dict[str, Any], descriptor: dict[str, Any],
              current_files: dict[str, str]) -> str | None:
    """None when the job is current; otherwise a short reason it is not."""
    recorded_files, files_now = files_of(job.get("inputFingerprint")), files_of(current_files)
    if job.get("kind") == "simulation":
        # A digital simulation does not read these decks, and RTL → SPICE writes its result into
        # them. Without this, using a waveform would make the same waveform out of date.
        design = descriptor.get("design", {})
        digital = {*design.get("sources", []), *design.get("testbenches", []),
                   *design.get("dependencies", [])}
        for name in set(bridge_decks(descriptor)) - digital:
            recorded_files.pop(name, None)
            files_now.pop(name, None)
    if recorded_files != files_now:
        return "design files changed since"
    recorded = job.get("settingsDigest")
    if recorded is None:
        return "recorded before settings were tracked"
    if recorded != settings_digest(descriptor, job.get("kind", "")):
        return "settings changed since"
    return None
