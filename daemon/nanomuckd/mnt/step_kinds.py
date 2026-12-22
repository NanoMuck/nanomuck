"""What a process step can be, for the fields in the window (GET /api/v1/mnt/process/kinds).

Names, limits and choices come from the tables of the check itself (``process.STEP_SPECS`` and
``LARGEST``), so the fields and the check cannot differ. Only the words stand here.
"""

from __future__ import annotations

from typing import Any

from nanomuckd.mnt import materials, process, process_sim, runcards

RECORDED = "Recorded only: the drawing does not change."
# kind -> (title, how it is drawn when RULES has no single sentence, what the fields do not say)
KIND_WORDS: dict[str, tuple[str, str, str]] = {
    "deposit": ("Deposit a film", "", ""),
    "spin": ("Spin on photoresist", "", ""),
    "expose": ("Expose through a mask", "", ""),
    "develop": ("Develop the photoresist", "", ""),
    "etch": (
        "Etch",
        "One material is removed where nothing covers it. The method decides the direction.",
        "Without a depth the uncovered layer is etched through.",
    ),
    "release": (
        "Release (etch the layer below away)",
        "",
        "Without a depth the etch reaches as far as the layer is thick.",
    ),
    "oxidize": (
        "Grow oxide in the furnace",
        "",
        "Give the thickness, or the gas, the temperature and the time.",
    ),
    "strip": ("Strip or lift off a material", "", ""),
    "diffuse": (
        "Dope silicon in the furnace",
        "",
        "A constant source needs the surface doping, a limited source needs the dose.",
    ),
    "clean": ("Clean", RECORDED, ""),
    "anneal": ("Anneal", RECORDED, ""),
    "bond": ("Bond", RECORDED, ""),
    "dice": ("Dice into chips", RECORDED, ""),
    "inspect": ("Inspect or measure", RECORDED, ""),
    "note": ("Note", RECORDED, ""),
}
CHOICE_WORDS = {
    "directional": "straight down (evaporation, sputtering)",
    "conformal": "equally on every surface (LPCVD, ALD)",
    "front": "front side",
    "back": "back side",
    "both": "both sides",
    "positive": "positive: the exposed part goes away",
    "negative": "negative: the exposed part stays",
    "follows-surface": "follows the surface",
    "planarizing": "makes a flat top",
    "dry-anisotropic": "dry, straight down",
    "wet-isotropic": "wet, equally in all directions",
    "koh-anisotropic": "KOH, silicon only, walls at 54.74°",
    "dry": "dry oxygen",
    "wet": "steam (wet)",
    "boron": "boron (p)",
    "phosphorus": "phosphorus (n)",
    "arsenic": "arsenic (n)",
    "antimony": "antimony (n)",
    "constant-source": "constant source: the surface keeps its doping",
    "limited-source": "limited source: one dose moves inwards",
}
# The same for every kind. ``equipment`` and ``planned`` stand only in the text.
COMMON_FIELDS = (("title", "Name of the step", 256), ("note", "Note", 4000))


def _text(name: str, label: str, letters: int = 256) -> dict[str, Any]:
    """A field for a text that can stay empty; the other types change what differs."""
    return {
        "name": name,
        "label": label,
        "unit": "",
        "required": False,
        "type": "text",
        "choices": [],
        "minimum": None,
        "maximum": None,
        "above": None,
        "maximumLetters": letters,
        "default": None,  # the value that counts when nothing is written
        "empty": None,  # the same in words, when it is no single value
    }


def _field(kind: str, name: str, spec: Any, required: bool) -> dict[str, Any]:
    label, unit = runcards.PLANNED_FIELDS[name]
    field = {**_text(name, label), "unit": unit, "required": required}
    if isinstance(spec, tuple):
        field["type"] = "choice"
        field["choices"] = [{"value": value, "label": CHOICE_WORDS[value]} for value in spec]
        if name == "side" and not required:
            # Nothing written means the front, only a plain strip works on both sides.
            field["default"] = None if kind == "strip" else "front"
            field["empty"] = "both sides; a lift-off: the front" if kind == "strip" else None
        elif not required:
            field["empty"] = "not given"
    elif spec == "bool":
        field["type"] = "yesno"
    elif spec == process.TEXT:
        field["type"] = name if name in ("material", "mask") else "text"
    else:
        coolest = process.COOLEST.get(kind) if name == "temperatureC" else None
        smallest = process.SMALLEST.get(name, coolest)
        field["type"] = "number"
        field["maximum"] = process.LARGEST[name]
        if smallest is not None:
            field["minimum"] = smallest
        elif spec == process.POSITIVE:
            field["above"] = 0
        else:
            field["minimum"] = 0
    return field


def describe() -> dict[str, Any]:
    kinds = []
    for kind, specs in process.STEP_SPECS.items():
        title, rule, hint = KIND_WORDS[kind]
        fields = [_field(kind, name, spec, True) for name, spec in specs["required"].items()]
        fields += [_field(kind, name, spec, False) for name, spec in specs["optional"].items()]
        fields += [_text(*common) for common in COMMON_FIELDS]
        kinds.append(
            {
                "kind": kind,
                "title": title,
                "rule": rule or process_sim.RULES[kind],
                "hint": hint,
                "fields": fields,
            }
        )
    known = materials.library()["materials"]
    return {
        "kinds": kinds,
        "materials": [{"id": item["id"], "name": item["name"].split(" (")[0]} for item in known],
        "fabricationApproved": False,
    }
