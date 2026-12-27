"""Whether a recorded result still describes the current project.

A result is current only if *both* its input files and the descriptor settings that
produced it are unchanged. Input files are compared through ``inputFingerprint``, and of those
only the ones that this kind of run can read (``READS``): a file with timing rules does not make a
simulation old. Whatever is not known to be of another part of the project counts. Settings
are compared through ``settingsDigest``: a digest of only the settings that kind of job reads, so
editing (say) an analog corner does not invalidate a digital build, while changing the clock, die
area, PDK, overrides, pads or target does. The four digital checks share a kind, so a record of it
holds one digest for each of them (``settings_digest``).

Jobs recorded before ``settingsDigest`` existed have none and are treated as stale: we
cannot prove their settings match, so they do not count as evidence.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from pathlib import Path
from typing import Any

from nanomuckd.file_times import last_touched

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
    "conditions": ("analog",),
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

# The digital checks: the id of a run begins with its name (run_verdict.check_mode).
CHECKS = ("formal", "equivalence", "cdc", "constraints")
# The parts of a project that a kind of run reads, taken from its adapter: those that its settings
# name (Fingerprint.groups), and those that only the adapter knows (run_reads.files_of_runs). A kind
# that is not here is compared with every file: a sign-off speaks about the whole project.
READS: dict[str, tuple[str, ...]] = {
    "simulation": ("design", "tests", "frames"),
    "rtl_lint": ("design", "frames"),  # neither this nor the chip build takes the testbenches
    # No digital check reads the timing file. The other tools that share the kind can.
    "digital_verification:formal": ("proof",),
    "digital_verification:equivalence": ("comparison",),
    "digital_verification:cdc": ("design", "frames"),
    "digital_verification:constraints": ("design", "frames"),
    "digital_verification": ("design", "checks", "build"),
    "asic_flow": ("design", "build"),
    "analog_simulation": ("spice",),
    "monte_carlo": ("samples",),
    "conditions": ("spice",),
    "characterization": ("characterized",),
    "layout_verification": ("layout",),
    "post_layout_simulation": ("layout", "bench"),
    "rc_transient": ("layout", "bench"),
    # Drawn from the mask set alone; which process belonged to it is only noted.
    "microfabrication:mnt_mask_export": ("masks",),
}
# Until the descriptor is known: the parts that hold the files of such a part. None: any file.
WITHIN = {"frames": ("build",), "proof": ("design", "checks"),
          "comparison": ("design", "checks", "build"), "spice": ("analog",),
          "samples": ("analog",), "characterized": None}
FILES_CHANGED = "design files changed since"
SETTINGS_CHANGED = "settings changed since"
# Stands before the digest of all settings in a record that names every file which a run of the
# project can read and which was there. Versions before 0.6.0 did not find all of them.
RULES = "2:"
OTHER_INPUTS = {"toolBindings": "the choice of tools", "runtimeGeneration": "the installed tools"}


class Fingerprint(dict[str, str]):
    """The digests of all input files of a project, and which part of the project names each. A file
    can belong to several parts. A record keeps the digests only: its files are looked up in the
    parts of today. ``later``: files that no rule of the versions before 0.6.0 finds, so that their
    records are silent about each (``_as_it_was``)."""

    def __init__(self, root: str = "", groups: dict[str, set[str]] | None = None):
        super().__init__()
        self.root, self.groups = root, {} if groups is None else groups
        self.later: set[str] = set()
        self._touched: dict[str, float] = {}
        self._runs: tuple[Any, dict[str, set[str]]] = None, {}
        # Of a project with several tests: the settings of the project, those that one test sees,
        # and the files for it, by its number, and which files a run was compared with, by its id.
        self.views: dict[int, tuple[dict[str, Any], dict[str, Any], Fingerprint]] = {}
        self.views_of_jobs: dict[str, Fingerprint] = {}
        self._whole: tuple[Fingerprint, dict[str, Any]] | None = None

    def of_test(self, name: str, descriptor: dict[str, Any]) -> Fingerprint:
        """The same files for one of the tests of this project: what only the others read belongs
        to another part then."""
        tests = self.groups.get("tests", set())
        own = self.groups.get(f"tests:{name}", tests)
        seen = Fingerprint(self.root, self.groups | {"tests": own, "other tests": tests - own})
        seen.update(self)
        seen.later, seen._touched, seen._whole = self.later, self._touched, (self, descriptor)
        return seen

    def of_runs(self, descriptor: dict[str, Any] | None) -> dict[str, set[str]]:
        """The parts that only an adapter knows, found once: a list of runs asks for each run."""
        if self._whole:   # none of them is about a test
            whole, descriptor = self._whole
            return whole.of_runs(descriptor)
        if descriptor is not None and self._runs[0] is not descriptor:
            from nanomuckd.run_reads import files_of_runs  # reads the project through this module

            self._runs = descriptor, files_of_runs(descriptor, self.root, self.groups,
                                                   files_of(self))
        return self._runs[1]

    def touched(self, name: str) -> float:
        """When something was last done to this file, or to a folder between it and the project:
        a file can come with its whole folder. Found once, like the parts above."""
        if name not in self._touched:
            place = Path(name)
            self._touched[name] = max(last_touched(Path(self.root, part))
                                      for part in (place, *place.parents) if part.name)
        return self._touched[name]


def _check(job: dict[str, Any]) -> str | None:
    """Which digital check a run is."""
    name = str(job.get("id") or "").partition("-")[0]
    return name if job.get("kind") == "digital_verification" and name in CHECKS else None


def _digest(settings: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(settings, sort_keys=True).encode()).hexdigest()


def _without(settings: Any, *names: str) -> Any:
    return ({key: value for key, value in settings.items() if key not in names}
            if isinstance(settings, dict) else settings)


def _sections(descriptor: dict[str, Any], kind: str) -> dict[str, Any]:
    """All settings of a kind of run. Its digest is what versions before 0.6.0 recorded."""
    relevant = {}
    for name in SECTIONS[kind]:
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
    return relevant


def _read_settings(descriptor: dict[str, Any], kind: str, check: str | None = None
                   ) -> dict[str, Any]:
    """Of these settings only what the adapter of this run reads."""
    held = _sections(descriptor, kind)
    analog, design = held.get("analog"), held.get("design")
    if kind in {"analog_simulation", "conditions"} and analog and analog.get("schematic"):
        held["analog"] = _without(analog, "netlist")  # the drawing is what it simulates
    if kind == "conditions" and analog:  # each case has a corner and a temperature of its own
        held["analog"] = _without(held["analog"], "corner") | {
            "analysis": _without(analog.get("analysis"), "temperature")}
    if kind == "monte_carlo" and analog:  # it has measurements of its own instead of the limits
        held["analog"] = _without(analog, "checks", *(["schematic"] if analog.get("netlist")
                                                      else []))
    if kind == "rtl_lint" or check:
        held["design"] = _without(design, "testbenches")
    if check:
        settings = descriptor.get("digitalVerification") or {}
        held["digitalVerification"] = settings.get(check)
        own_files = check == "equivalence" and "candidateSources" in (settings.get(check) or {})
        if check == "formal" or own_files:  # not the files of the design, but how they are read
            held.pop("blocks", None)
            held["design"] = {key: value for key, value in (design or {}).items() if key in {
                "dependencies", "includeDirs", "defines", *(["top"] if own_files else [])}}
            # No proof of the design itself starts with values: one from before is not about them.
            if check == "formal" and (given := (design or {}).get("parameters")) and (
                    settings.get(check) or {}).get("top") == design.get("top"):
                held["design"]["parameters"] = given
            return held
        if check == "constraints":
            asic = descriptor.get("asic") or {}
            held["asic"] = {key: asic.get(key) for key in ("clock", "pdk", "scl")} | {
                key: value for key, value in (asic.get("overrides") or {}).items()
                if key.endswith("_CONSTRAINT") or key == "OUTPUT_CAP_LOAD"}
    if kind in {"simulation", "rtl_lint"} or check:
        from nanomuckd.run_reads import frames

        if empty := frames(descriptor):
            held["frames"] = empty
    return held


def settings_digest(descriptor: dict[str, Any], kind: str) -> str | None:
    """What a record keeps of the settings that its run reads. The kind does not say which digital
    check it is: a record of one has the digest of all their settings, and one for each check."""
    if kind not in SECTIONS:
        return None
    if kind != "digital_verification":
        return _digest(_read_settings(descriptor, kind))
    return " ".join([_digest(_sections(descriptor, kind)), *(
        f"{check}:{_digest(_read_settings(descriptor, kind, check))[:16]}" for check in CHECKS)])


def _same_settings(job: dict[str, Any], descriptor: dict[str, Any]) -> bool:
    kind, check = str(job.get("kind") or ""), _check(job)
    recorded, now = str(job["settingsDigest"]), settings_digest(descriptor, kind)
    if recorded == now or now is None:
        return recorded == now
    of_all, *of_checks = recorded.split()
    if check and of_checks:
        return any(part in now.split()[1:] for part in of_checks if part.startswith(f"{check}:"))
    return of_all == _digest(_sections(descriptor, kind))  # one of an earlier version, or a tool


def files_of(fingerprint: dict[str, str] | None) -> dict[str, str]:
    return {key: value for key, value in (fingerprint or {}).items() if key != "descriptor"}


def bridge_decks(descriptor: dict[str, Any]) -> list[str]:
    """The SPICE decks that RTL → SPICE writes the recorded digital waveform into."""
    bench = descriptor.get("layout", {}).get("postLayout", {}).get("bench")
    return [name for name in (descriptor.get("analog", {}).get("netlist"), bench) if name]


def _as_it_was(name: str, job: dict[str, Any], current_files: dict[str, str]) -> bool:
    """For a file that a record is silent about: whether the run had this very file. As a rule the
    file was not there then, and it is a change. Only the versions before 0.6.0 did not look for
    those of ``later``: with one of them, the run had the file when nothing was done to it, nor to
    a folder on the way to it, since before the run was asked for."""
    if name not in getattr(current_files, "later", ()) or _marked(job.get("inputFingerprint")):
        return False
    try:
        began = datetime.fromisoformat(str(job["createdAt"]).replace("Z", "+00:00")).timestamp()
        # In doubt it is a change. Not noticed: an older file that was copied over this one (Windows
        # leaves every time as it was) or was moved from another disk into the main folder, whose
        # own time does not count. A file that is gone is in no list, so nobody asks for it here.
        return current_files.touched(name) < began
    except (KeyError, OSError, OverflowError, ValueError):
        return False


def _marked(fingerprint: dict[str, str] | None) -> bool:
    return str((fingerprint or {}).get("descriptor")).startswith(RULES)


def _without_mark(fingerprint: dict[str, str]) -> dict[str, str]:
    return fingerprint | {"descriptor": str(fingerprint.get("descriptor")).removeprefix(RULES)}


def same_inputs(job: dict[str, Any], current_files: dict[str, str]) -> bool:
    """Whether all files and settings of the project are as this run recorded them, also those that
    it does not read: a sign-off speaks about the whole project."""
    recorded = job.get("inputFingerprint") or {}
    return _without_mark(recorded) == _without_mark({
        name: digest for name, digest in current_files.items()
        if name in recorded or not _as_it_was(name, job, current_files)})


def _as_run(job: dict[str, Any], descriptor: dict[str, Any],
            current_files: dict[str, str]) -> tuple[dict[str, Any], dict[str, str]]:
    """What a run is compared with. A simulation knows nothing of the other tests."""
    if job.get("kind") != "simulation":
        return descriptor, current_files
    from nanomuckd.project_tests import as_run  # it uses this module

    return as_run(job, descriptor, current_files)


def changed_files(job: dict[str, Any], current_files: dict[str, str],
                  descriptor: dict[str, Any] | None = None) -> list[str]:
    """The files that this run can have read and that are not as they were. Without the
    ``descriptor`` the parts are known that ``staleness`` has asked for with the same files, or
    else only which setting names a file: then more files can count."""
    if descriptor is None:
        current_files = getattr(current_files, "views_of_jobs", {}).get(job.get("id"),
                                                                        current_files)
    else:
        descriptor, current_files = _as_run(job, descriptor, current_files)
    recorded, now = files_of(job.get("inputFingerprint")), files_of(current_files)
    changed = sorted(name for name in recorded.keys() | now.keys()
                     if recorded.get(name) != now.get(name)
                     and (name in recorded or not _as_it_was(name, job, current_files)))
    kind = str(job.get("kind") or "")
    check = _check(job)
    reads = READS.get(f"{kind}:{check or job.get('stage')}") or READS.get(kind)
    if not changed or reads is None or not isinstance(current_files, Fingerprint):
        return changed
    root, groups = Path(current_files.root), current_files.groups
    parts = groups | current_files.of_runs(descriptor)
    own: set[str] = set()
    for part in reads:
        places = (part,) if part in parts else WITHIN.get(part, ())
        if places is None:
            return changed
        own = own.union(*(parts.get(place, ()) for place in places))

    def counts(name: str) -> bool:
        if name in own:
            return True
        if any(name in names for names in groups.values()):
            return False
        if name in now:
            return True  # of no part that is known: it may have been read
        # No setting names it any more. When this run needed the setting, its settings digest says
        # so; a file that is gone from the folder counts, whoever needed it.
        if name.startswith(HANDOFFS) and (check or "design" in reads):
            return False  # made from the waveform of a digital run, for a circuit
        if kind == "digital_verification" and not check and name.lower().endswith(".sdc"):
            return True  # its settings digest does not hold the section that names this file
        file = root / name
        if kind == "characterization" and file.is_file():  # it finds its circuit without a setting
            return hashlib.sha256(file.read_bytes()).hexdigest() != recorded.get(name)
        return not file.is_file()

    return [name for name in changed if counts(name)]


def read_by(kind: str, fingerprint: dict[str, str] | None, current_files: dict[str, str],
            descriptor: dict[str, Any]) -> dict[str, str]:
    """The files of a record that this kind of run can read: without those that only another part
    of the project names today. A file that no part names stays, because it may have been read."""
    groups = getattr(current_files, "groups", {})
    parts = groups | current_files.of_runs(descriptor) if groups else {}
    own = set().union(*(parts.get(part, ()) for part in READS[kind]))
    others = set().union(*groups.values()) - own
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
    descriptor, current_files = _as_run(job, descriptor, current_files)
    if changed_files(job, current_files, descriptor):
        return FILES_CHANGED
    if job.get("settingsDigest") is None:
        return "recorded before settings were tracked"
    return None if _same_settings(job, descriptor) else SETTINGS_CHANGED
