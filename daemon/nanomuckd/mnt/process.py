"""The MNT process file: one file at the centre (MNT plan, section 4).

``mnt/process.json`` inside the project holds the substrate, the cut line, the masks (typed
intervals along the cut) and the ordered steps. Cross-section, run cards and reports read this one
file. The mask set (``mnt/masks.json``) is a document of its own: nothing takes the intervals from
it or compares the two. The digest of the process (SHA-256 of the canonical JSON) is recorded by
every result that used it, so a result whose digest differs from the current one is shown as out of
date. Saving uses the same protection as the process profile: the caller sends the SHA-256 it read
and a changed document needs a new revision.

The project descriptor is not changed: the file lives at a fixed project-relative path, so old
projects open unchanged and a project without the file simply has no process yet.
"""

from __future__ import annotations

import copy
import difflib
import hashlib
import json
import math
import threading
from pathlib import Path
from typing import Any

from nanomuckd.mnt import materials, process_sim, showcase
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

PATH = "mnt/process.json"
MAX_BYTES = 512_000
MAX_STEPS = 120
MAX_COLUMNS = 4000
LOCK = threading.Lock()

SIDES = ("front", "back", "both")
NOT_NEGATIVE = "zero or more"
POSITIVE = "positive"
TEXT = "text"
NOTE_TEXT = "longer text"
# Largest value of each number, far above anything a wafer process uses. A typing mistake such as a
# thickness in picometres is refused by name instead of drawing nonsense. Temperatures: the range
# the oxidation and diffusion calculators accept.
LARGEST = {
    "thicknessNm": 1e7,
    "depthNm": 1e7,
    "thicknessUm": 1e4,
    "lengthUm": 3e5,
    "overetchPercent": 1000,
    "spinRpm": 2e4,
    "doseMjCm2": 1e6,
    "timeS": 1e6,
    "timeMin": 1e5,
    "durationMin": 1e6,
    "rateNmMin": 1e7,
    "temperatureC": 1300,
    "surfaceCm3": 1e22,
    "backgroundCm3": 1e22,
    "doseCm2": 1e18,
}
SMALLEST = {"lengthUm": 0.01}
COOLEST = {"oxidize": 600, "diffuse": 700}  # °C

# kind -> {field: spec}; spec is a type keyword or a tuple of allowed strings.
# Fields listed under "required" must be present; "optional" may be present.
STEP_SPECS: dict[str, dict[str, dict[str, Any]]] = {
    "deposit": {
        "required": {
            "material": TEXT,
            "thicknessNm": POSITIVE,
            "mode": ("directional", "conformal"),
        },
        "optional": {"side": SIDES, "method": TEXT},
    },
    "spin": {
        "required": {
            "thicknessNm": POSITIVE,
            "tone": ("positive", "negative"),
            "coverage": ("follows-surface", "planarizing"),
        },
        "optional": {"side": ("front", "back"), "resist": TEXT, "spinRpm": POSITIVE},
    },
    "expose": {
        "required": {"mask": TEXT},
        "optional": {"side": ("front", "back"), "doseMjCm2": POSITIVE, "tool": TEXT},
    },
    "develop": {
        "required": {},
        "optional": {"side": ("front", "back"), "developer": TEXT, "timeS": POSITIVE},
    },
    "etch": {
        "required": {
            "material": TEXT,
            "method": ("dry-anisotropic", "wet-isotropic", "koh-anisotropic"),
        },
        "optional": {
            "depthNm": POSITIVE,
            "overetchPercent": NOT_NEGATIVE,
            "side": ("front", "back"),
            "etchant": TEXT,
            "rateNmMin": POSITIVE,
        },
    },
    "release": {
        "required": {"material": TEXT},
        "optional": {"depthNm": POSITIVE, "side": ("front", "back"), "etchant": TEXT},
    },
    "oxidize": {
        "required": {"side": SIDES},
        "optional": {
            "ambient": ("dry", "wet"),
            "temperatureC": POSITIVE,
            "timeMin": POSITIVE,
            "thicknessNm": POSITIVE,
        },
    },
    "strip": {
        "required": {"material": TEXT},
        "optional": {"liftoff": "bool", "side": SIDES, "method": TEXT},
    },
    "diffuse": {
        "required": {
            "dopant": ("boron", "phosphorus", "arsenic", "antimony"),
            "temperatureC": POSITIVE,
            "timeMin": POSITIVE,
            "profile": ("constant-source", "limited-source"),
            "backgroundCm3": POSITIVE,
        },
        "optional": {"surfaceCm3": POSITIVE, "doseCm2": POSITIVE, "side": ("front", "back")},
    },
}
for _kind in process_sim.RECORD_ONLY:
    STEP_SPECS[_kind] = {"required": {}, "optional": {"side": SIDES, "durationMin": POSITIVE}}
COMMON = {"id", "kind", "title", "note", "planned", "equipment"}


def _plain_numbers(value: Any) -> Any:
    """Whole numbers written one way: 525.0, 5.25e2 and 525 are the same number. The screen writes
    1e19 as 10000000000000000000, so without this a save without a change would look like a
    change."""
    if isinstance(value, dict):
        return {key: _plain_numbers(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_plain_numbers(item) for item in value]
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return value


def canonical(process: dict) -> bytes:
    return json.dumps(
        _plain_numbers(process), sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")


def _file_text(process: dict) -> str:
    """The text of the process file. Its size is checked here, before anything is written: a file
    above the limit could not be opened again."""
    text = json.dumps(process, indent=2, ensure_ascii=False) + "\n"
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ProjectError("The process file would be larger than 512 KB")
    return text


def digest(process: dict) -> str:
    return hashlib.sha256(canonical(process)).hexdigest()


def _check_value(where: str, name: str, value: Any, spec: Any) -> None:
    if isinstance(spec, tuple):
        if value not in spec:
            raise ProjectError(f"{where}: {name} must be one of {', '.join(spec)}")
    elif spec == TEXT:
        if not isinstance(value, str) or not value.strip() or len(value) > 256:
            raise ProjectError(
                f"{where}: {name} must be a non-empty text of at most 256 characters"
            )
    elif spec == NOTE_TEXT:
        if not isinstance(value, str) or len(value) > 4000:
            raise ProjectError(f"{where}: {name} must be a text of at most 4000 characters")
    elif spec == "bool":
        if not isinstance(value, bool):
            raise ProjectError(f"{where}: {name} must be true or false")
    else:
        if not _is_number(value):
            raise ProjectError(f"{where}: {name} must be a number")
        if spec == POSITIVE and value <= 0:
            raise ProjectError(f"{where}: {name} must be greater than zero")
        if spec == NOT_NEGATIVE and value < 0:
            raise ProjectError(f"{where}: {name} must not be negative")
        if value < SMALLEST.get(name, 0):
            raise ProjectError(f"{where}: {name} must be at least {SMALLEST[name]:g}")
        if value > LARGEST[name]:
            raise ProjectError(f"{where}: {name} must be at most {LARGEST[name]:g}")


def _is_number(value: Any) -> bool:
    """A finite number. A whole number too large for a float is not usable either."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def validate(process: Any) -> None:
    """Refuse a document the cross-section cannot use; messages name the place and the reason."""
    if not isinstance(process, dict):
        raise ProjectError("The process must be a JSON object")
    if process.get("schemaVersion") != 1:
        raise ProjectError("The process file must have schemaVersion 1")
    for key in ("id", "name", "revision"):
        if not isinstance(process.get(key), str) or not process[key].strip():
            raise ProjectError(f"The process needs a {key}")
    substrate = process.get("substrate")
    if not isinstance(substrate, dict):
        raise ProjectError("The process needs a substrate")
    _check_value("Substrate", "material", substrate.get("material"), TEXT)
    _check_value("Substrate", "thicknessUm", substrate.get("thicknessUm"), POSITIVE)
    if substrate.get("orientation") not in ("100", "111", None):
        raise ProjectError("Substrate orientation must be 100 or 111")
    cut = process.get("cut")
    if not isinstance(cut, dict):
        raise ProjectError("The process needs a cut line (lengthUm and columns)")
    _check_value("Cut", "lengthUm", cut.get("lengthUm"), POSITIVE)
    columns = cut.get("columns")
    if (
        not isinstance(columns, int)
        or isinstance(columns, bool)
        or not 10 <= columns <= MAX_COLUMNS
    ):
        raise ProjectError(f"Cut columns must be a whole number from 10 to {MAX_COLUMNS}")
    masks = process.get("masks", [])
    if not isinstance(masks, list):
        raise ProjectError("masks must be a list")
    mask_ids = set()
    for index, mask in enumerate(masks, start=1):
        where = f"Mask {index}"
        if not isinstance(mask, dict):
            raise ProjectError(f"{where} must be an object")
        _check_value(where, "id", mask.get("id"), TEXT)
        if mask["id"] in mask_ids:
            raise ProjectError(f"{where}: the id {mask['id']!r} is used twice")
        mask_ids.add(mask["id"])
        if mask.get("intervalsAre") not in ("clear", "opaque"):
            raise ProjectError(f"{where}: intervalsAre must be clear or opaque")
        intervals = mask.get("intervals")
        if not isinstance(intervals, list):
            raise ProjectError(f"{where}: intervals must be a list of [start, end] in µm")
        for pair in intervals:
            if (
                not isinstance(pair, list)
                or len(pair) != 2
                or not all(_is_number(v) for v in pair)
                or pair[0] >= pair[1]
            ):
                raise ProjectError(f"{where}: each interval is [start, end] with start < end")
    steps = process.get("steps")
    if not isinstance(steps, list) or len(steps) > MAX_STEPS:
        raise ProjectError(f"steps must be a list of at most {MAX_STEPS} steps")
    ids = set()
    for number, step in enumerate(steps, start=1):
        where = f"Step {number}"
        if not isinstance(step, dict):
            raise ProjectError(f"{where} must be an object")
        _check_value(where, "id", step.get("id"), TEXT)
        if step["id"] in ids:
            raise ProjectError(f"{where}: the id {step['id']!r} is used twice")
        ids.add(step["id"])
        spec = STEP_SPECS.get(step.get("kind"))
        if spec is None:
            raise ProjectError(
                f"{where}: unknown kind {step.get('kind')!r}; allowed: "
                f"{', '.join(sorted(STEP_SPECS))}"
            )
        for name in ("title", "equipment"):
            if step.get(name) is not None:
                _check_value(where, name, step[name], TEXT)
        if step.get("note") is not None:
            _check_value(where, "note", step["note"], NOTE_TEXT)
        where = f"{where} ({step.get('title') or step['kind']})"
        for name, value_spec in spec["required"].items():
            if name not in step:
                raise ProjectError(f"{where}: {name} is missing")
            _check_value(where, name, step[name], value_spec)
        for name, value_spec in spec["optional"].items():
            if name in step and step[name] is not None:
                _check_value(where, name, step[name], value_spec)
        unknown = set(step) - set(spec["required"]) - set(spec["optional"]) - COMMON
        if unknown:
            raise ProjectError(f"{where}: unknown fields {', '.join(sorted(unknown))}")
        if step["kind"] == "expose" and step["mask"] not in mask_ids:
            raise ProjectError(f"{where}: mask {step['mask']!r} is not defined")
        if step["kind"] == "oxidize":
            furnace = all(step.get(k) is not None for k in ("ambient", "temperatureC", "timeMin"))
            if not furnace and step.get("thicknessNm") is None:
                raise ProjectError(
                    f"{where}: give ambient, temperatureC and timeMin (Deal–Grove) "
                    "or a fixed thicknessNm"
                )
        if step["kind"] == "diffuse":
            key = "surfaceCm3" if step["profile"] == "constant-source" else "doseCm2"
            if step.get(key) is None:
                raise ProjectError(f"{where}: {key} is missing for a {step['profile']} diffusion")
            if step["profile"] == "constant-source" and step["backgroundCm3"] >= step["surfaceCm3"]:
                raise ProjectError(
                    f"{where}: surfaceCm3 must be higher than backgroundCm3, or no junction forms"
                )
        if step["kind"] in COOLEST and step.get("temperatureC") is not None:
            if step["temperatureC"] < COOLEST[step["kind"]]:
                raise ProjectError(
                    f"{where}: temperatureC must be at least {COOLEST[step['kind']]}; the formula "
                    "has no values for a colder furnace"
                )
        if (
            step["kind"] == "oxidize"
            and step.get("thicknessNm") is None
            and substrate.get("orientation") is None
        ):
            raise ProjectError(
                f"{where}: the oxide grows at a different speed on (100) and (111) silicon. Give "
                "the substrate an orientation"
            )
        if step["kind"] == "etch" and step["method"] == "koh-anisotropic":
            if substrate.get("orientation") != "100":
                raise ProjectError(f"{where}: the KOH rule needs a (100) substrate")
            if step["material"] != "si":
                raise ProjectError(
                    f"{where}: the KOH rule (54.74° walls) is for silicon, not {step['material']}"
                )
    if len(canonical(process)) > MAX_BYTES:
        raise ProjectError("The process file is larger than 512 KB")


def blank(name: str = "New process") -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "id": "process",
        "name": name,
        "revision": "0.1.0",
        "substrate": {"material": "si", "thicknessUm": 525, "orientation": "100"},
        "cut": {"lengthUm": 200, "columns": 400},
        "masks": [],
        "steps": [],
    }


def inspect(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    if not (Path(project.root) / PATH).is_file():
        return {"configured": False, "path": PATH, "fabricationApproved": False}
    raw = projects.read_file(project.root, PATH)
    if len(raw.encode("utf-8")) > MAX_BYTES:
        raise ProjectError("The process file is larger than 512 KB")
    try:
        process = json.loads(raw)
    except ValueError as error:
        raise ProjectError(f"{PATH} is not valid JSON: {error}") from error
    validate(process)
    return {
        "configured": True,
        "path": PATH,
        "process": process,
        "sha256": projects.file_sha256(project.root, PATH),
        "digest": digest(process),
        "fabricationApproved": False,
    }


def initialize(
    project: ProjectInfo, projects: ProjectService, template: str | None
) -> dict[str, Any]:
    with LOCK:
        if (Path(project.root) / PATH).exists():
            raise ProjectError(
                f"This project already has a process ({PATH}); it is not overwritten. Open it "
                "under Process, or make a new project for another process."
            )
        document = copy.deepcopy(showcase.process_template(template)) if template else blank()
        validate(document)
        projects.write_file(project.root, PATH, _file_text(document))
        return inspect(project, projects)


def save(
    project: ProjectInfo, projects: ProjectService, process: dict, expected: str
) -> dict[str, Any]:
    with LOCK:
        state = inspect(project, projects)
        if not state["configured"]:
            raise ProjectError("Create the process first")
        if state["sha256"] != expected:
            raise ProjectError("The process file changed on disk. Reload it before saving.")
        validate(process)
        if process != state["process"] and process["revision"] == state["process"]["revision"]:
            raise ProjectError("Change the process revision when you change the process")
        projects.write_file(project.root, PATH, _file_text(process))
        return inspect(project, projects)


# What people in the laboratory say, for a film that has another name in the library.
LAB_WORDS = {"oxide": "sio2", "silicon oxide": "sio2", "chrome": "cr"}
REMOVING = {"etch", "release", "strip"}


def _same_words(word: str, name: str) -> bool:
    """Whether every word differs by a slip only: "nitrid" is nitride, "oxynitride" is not."""
    ours, theirs = word.split(), name.split()
    return len(ours) == len(theirs) and all(
        difflib.SequenceMatcher(None, a, b).ratio() >= 0.85
        for a, b in zip(ours, theirs, strict=True))


def _unknown_material(typed: str, known: dict[str, str], *, drawn: bool = True) -> str | None:
    """What to say about a material that the library does not have; None when it has it. ``drawn``:
    this step puts it on."""
    if typed in known:
        return None
    said, word = f'"{typed}" is not in the materials library.', typed.strip().lower()
    # "nitride" is a part of one name. The other way round it is another material: aluminium oxide
    # is no aluminium. Short names are formulas, and there one letter more is another material too.
    near = next((i for i, name in known.items() if word in (i.lower(), name.lower())), None)
    near = near or next((i for i, name in known.items() if word in name.lower().split()), None)
    near = near or (LAB_WORDS.get(word) if LAB_WORDS.get(word) in known else None)
    if near is None and len(word) > 4:
        names = {name.lower(): i for i, name in known.items()}
        near = next((names[name] for name in difflib.get_close_matches(word, names, 3, 0.8)
                     if _same_words(word, name)), None)
    if near is None and not drawn:
        return f"{said} No step before this one puts it on."
    if near is None:
        return f"{said} It is drawn, but no values are known for it."
    return f"{said} Did you mean {near} ({known[near]})?"


def simulate(process: dict) -> dict[str, Any]:
    validate(process)
    try:
        result = process_sim.simulate(process)
    except process_sim.ProcessError as error:
        raise ProjectError(str(error)) from error
    known = {m["id"]: m["name"].split(" (")[0] for m in materials.library()["materials"]}
    seen = set()
    for source, drawn in zip(
        [process["substrate"], *process["steps"]], result["steps"], strict=True
    ):
        name = source.get("material")
        if name and name not in seen and (said := _unknown_material(
                name, known, drawn=source.get("kind") not in REMOVING)):
            drawn["notes"].append(said)
        seen.add(name)
    return {**result, "digest": digest(process), "fabricationApproved": False}
