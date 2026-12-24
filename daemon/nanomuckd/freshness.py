"""Whether a recorded result still describes the current project.

A result is current only if *both* its input files and the descriptor settings that
produced it are unchanged. Input files are compared through ``inputFingerprint``, and of those
only the ones that this kind of run can read (``READS``): a file with timing rules does not make a
simulation old. Whatever is not known to be of another part of the project counts. Settings
are compared through ``settingsDigest``: a digest of only the descriptor sections that kind
of job reads, so editing (say) an analog corner does not invalidate a digital build, while
changing the clock, die area, PDK, overrides, pads or target does.

Jobs recorded before ``settingsDigest`` existed have none and are treated as stale: we
cannot prove their settings match, so they do not count as evidence.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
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
HANDOFFS = ".wafersmith/handoffs/"  # SPICE sources of recorded digital signals (mixed_bridge)

# The parts of a project (Fingerprint.groups) that a kind of run reads, taken from its adapter. A
# kind that is not here is compared with every file: a characterization finds its circuits through
# the datasheet, and a sign-off speaks about the whole project.
READS: dict[str, tuple[str, ...]] = {
    "simulation": ("design", "tests"),
    "rtl_lint": ("design",),  # and the chip build: neither takes the testbenches
    "digital_verification": ("design", "checks", "build"),  # the clock review reads the SDC file
    "asic_flow": ("design", "build"),
    "analog_simulation": ("analog",),
    "monte_carlo": ("analog",),
    "layout_verification": ("layout",),
    "post_layout_simulation": ("layout", "bench"),
    "rc_transient": ("layout", "bench"),
    # Drawn from the mask set alone; which process belonged to it is only noted.
    "microfabrication:mnt_mask_export": ("masks",),
}
FILES_CHANGED = "design files changed since"
OTHER_INPUTS = {"toolBindings": "the choice of tools", "runtimeGeneration": "the installed tools"}


class Fingerprint(dict[str, str]):
    """The digests of all input files of a project, and which part of the project names each. A file
    can belong to several parts. A record keeps the digests only: its files are looked up in the
    parts of today."""

    def __init__(self, root: str = "", groups: dict[str, set[str]] | None = None):
        super().__init__()
        self.root, self.groups = root, {} if groups is None else groups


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


def changed_files(job: dict[str, Any], current_files: dict[str, str]) -> list[str]:
    """The files that this run can have read and that are not as they were."""
    recorded, now = files_of(job.get("inputFingerprint")), files_of(current_files)
    changed = sorted(name for name in recorded.keys() | now.keys()
                     if recorded.get(name) != now.get(name))
    kind = str(job.get("kind") or "")
    reads = READS.get(f"{kind}:{job.get('stage')}") or READS.get(kind)
    if not changed or reads is None or not isinstance(current_files, Fingerprint):
        return changed
    root, groups = Path(current_files.root), current_files.groups

    def counts(name: str) -> bool:
        parts = {part for part, names in groups.items() if name in names}
        if parts:
            return not parts.isdisjoint(reads)
        if name in now:
            return True  # of no part that is known: it may have been read
        # No setting names it any more. When this run needed the setting, its settings digest says
        # so; a file that is gone from the folder counts, whoever needed it.
        if name.startswith(HANDOFFS) and "design" in reads:
            return False  # made from the waveform of a digital run, for a circuit
        if kind == "digital_verification" and name.lower().endswith(".sdc"):
            return True  # its settings digest does not hold the section that names this file
        return not (root / name).is_file()

    return [name for name in changed if counts(name)]


def read_by(kind: str, fingerprint: dict[str, str] | None,
            current_files: dict[str, str]) -> dict[str, str]:
    """The files of a record that this kind of run can read: without those that only another part
    of the project names today. A file that no part names stays, because it may have been read."""
    parts = getattr(current_files, "groups", {})
    own = set().union(*(names for part, names in parts.items() if part in READS[kind]))
    others = set().union(*parts.values()) - own
    return {name: digest for name, digest in files_of(fingerprint).items() if name not in others}


def said(names: list[str]) -> str:
    """The changed files in words, for one line."""
    names = [OTHER_INPUTS.get(name, name) for name in names]
    if not names or any(":" in name for name in names):  # "include:a.v:b.vh" is no name of a file
        return FILES_CHANGED
    if len(names) > 3:
        return f"{names[0]}, {names[1]} and {len(names) - 2} more files changed since"
    return f"{', '.join(names[:-1])}{' and ' if names[1:] else ''}{names[-1]} changed since"


def staleness(job: dict[str, Any], descriptor: dict[str, Any],
              current_files: dict[str, str]) -> str | None:
    """None when the job is current; otherwise a short reason it is not."""
    if changed_files(job, current_files):
        return FILES_CHANGED
    recorded = job.get("settingsDigest")
    if recorded is None:
        return "recorded before settings were tracked"
    if recorded != settings_digest(descriptor, job.get("kind", "")):
        return "settings changed since"
    return None
