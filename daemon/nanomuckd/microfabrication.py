"""Phase A: process metadata and provenance, never fabrication authorization."""
from __future__ import annotations

import copy
import json
import math
import threading
from collections.abc import Iterable
from decimal import Decimal
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.projects.refusal import words
from nanomuckd.resource_files import shipped_file

RESOURCES = Path(__file__).parent / "resources"
LOCK = threading.Lock()

# Material property facts: the fixed vocabulary of names, the units each may be recorded in
# (first = canonical, the unit the name carries) and the factor to the canonical unit as an
# exact decimal string. "minimum" is the smallest physical value (None: any sign, e.g. a
# temperature coefficient). The same lists are in schemas/process-profile.schema.json (a test
# keeps the two in step). No typical values are recorded here on purpose: a number is either
# unknown, a labelled assumption or a confirmed fact with a source, never a built-in default.
PROPERTIES: dict[str, dict[str, Any]] = {
    "sheet_resistance_ohm_sq": {
        "label": "Sheet resistance", "canonicalUnit": "ohm/sq", "minimum": 0,
        "units": {"ohm/sq": "1", "kohm/sq": "1000", "mohm/sq": "0.001"},
        "description": "Resistance of one square of the film. A track of length L and width w "
        "has R = sheet resistance x L / w, ignoring contacts and corners.",
        "ask": "Measure it on a test coupon (four-point probe) or take the lab's value for the "
        "chosen film and thickness."},
    "resistivity_ohm_m": {
        "label": "Resistivity", "canonicalUnit": "ohm*m", "minimum": 0,
        "units": {"ohm*m": "1", "ohm*cm": "0.01", "uohm*cm": "0.00000001"},
        "description": "Electrical resistivity of the deposited film. Sheet resistance is "
        "resistivity divided by thickness.",
        "ask": "Thin films are usually more resistive than the bulk material: ask the lab or "
        "derive it from a measured sheet resistance and thickness."},
    "tcr_per_k": {
        "label": "Temperature coefficient of resistance", "canonicalUnit": "1/K",
        "minimum": None,
        "units": {"1/K": "1", "ppm/K": "0.000001", "%/K": "0.01"},
        "description": "Relative change of resistance per kelvin. Positive for most metals; "
        "it can be negative. Needed for temperature sensing and self-heating.",
        "ask": "Measure resistance at two or more temperatures; do not assume the bulk value."},
    "thermal_conductivity_w_mk": {
        "label": "Thermal conductivity", "canonicalUnit": "W/(m*K)", "minimum": 0,
        "units": {"W/(m*K)": "1", "W/(cm*K)": "100", "mW/(m*K)": "0.001"},
        "description": "How well the material conducts heat. Needed for heater and "
        "self-heating studies.",
        "ask": "Thin-film values differ from bulk values; ask the lab or cite a source."},
    "volumetric_heat_capacity_j_m3k": {
        "label": "Volumetric heat capacity", "canonicalUnit": "J/(m^3*K)", "minimum": 0,
        "units": {"J/(m^3*K)": "1", "J/(cm^3*K)": "1000000", "MJ/(m^3*K)": "1000000"},
        "description": "Heat needed to warm one cubic metre by one kelvin (density times "
        "specific heat). Needed for transient heating studies.",
        "ask": "Cite a source for the material; it can be derived from density and specific "
        "heat."},
    "density_kg_m3": {
        "label": "Mass density", "canonicalUnit": "kg/m^3", "minimum": 0,
        "units": {"kg/m^3": "1", "g/cm^3": "1000"},
        "description": "Mass per volume of the film material.",
        "ask": "Cite a source for the material and deposition method."},
    "thickness_tolerance_nm": {
        "label": "Thickness tolerance", "canonicalUnit": "nm", "minimum": 0,
        "units": {"nm": "1", "um": "1000"},
        "description": "Plus or minus deviation of the deposited thickness from the nominal "
        "thickness. A resistor's resistance scales with it directly.",
        "ask": "Ask the lab for the thickness uniformity and run-to-run tolerance of the "
        "deposition."},
}
PROPERTY_NAMES = tuple(PROPERTIES)
STATUSES = ("unknown", "assumed", "confirmed")


def schema() -> dict:
    name = "process-profile.schema.json"
    return json.loads(shipped_file(name, f"schemas/{name}").read_text("utf-8"))


def property_catalogue() -> list[dict[str, Any]]:
    """The property vocabulary for editors: name, plain-language label and description, the
    units that may be recorded (canonical first, with the exact factor to the canonical unit)
    and whether negative values are allowed."""
    return [{"name": name, "label": spec["label"], "description": spec["description"],
             "ask": spec["ask"], "canonicalUnit": spec["canonicalUnit"],
             "units": [{"unit": unit, "factorToCanonical": float(Decimal(factor)),
                        "canonical": unit == spec["canonicalUnit"]}
                       for unit, factor in spec["units"].items()],
             "minimum": spec["minimum"], "allowsNegative": spec["minimum"] is None}
            for name, spec in PROPERTIES.items()]


def to_canonical(name: str, value: float, unit: str) -> float:
    """The value in the property's canonical unit (exact decimal arithmetic, then rounded to
    the nearest float once). A value that is finite as recorded but overflows, or silently
    becomes zero, in the canonical unit is refused rather than handed to a calculation."""
    spec = PROPERTIES.get(name)
    if spec is None or not isinstance(unit, str) or unit not in spec["units"]:
        raise ProjectError(f"Unit {unit!r} is not allowed for {name}")
    try:
        number = float(value)
        converted = float(Decimal(repr(number)) * Decimal(spec["units"][unit]))
    except OverflowError as error:  # an integer too large for a float
        raise ProjectError(f"{name}: the value is too large to be a number here") from error
    if not math.isfinite(converted) or (converted == 0.0 and number != 0.0):
        raise ProjectError(f"{name}: {_short(value)} {unit} is outside the range of numbers that "
                           f"can be expressed in {spec['canonicalUnit']} (the unit calculations "
                           "use); check the value and its unit")
    return converted


def _short(value: Any, limit: int = 40) -> str:
    """A value for an error message, never a 400-digit number."""
    text = repr(value)
    return text if len(text) <= limit else text[:limit] + "..."


def _check_properties(profile: dict) -> None:
    """Material property facts, with plain-language messages; the schema enforces the same
    rules, but its own messages are terse. Malformed structure is left to the schema."""
    materials = profile.get("materials") if isinstance(profile, dict) else None
    if not isinstance(materials, list):
        return
    for m_index, material in enumerate(materials):
        listed = material.get("properties") if isinstance(material, dict) else None
        if not isinstance(listed, list):
            continue
        seen: set[str] = set()
        for p_index, prop in enumerate(listed):
            if not isinstance(prop, dict):
                continue
            name = prop.get("name")
            where = f"materials.{m_index}.properties.{p_index}"
            spec = PROPERTIES.get(name) if isinstance(name, str) else None
            if spec is None:
                raise ProjectError(f"Invalid process profile at {where}.name: {name!r} is not a "
                                   f"known material property (known: {', '.join(PROPERTY_NAMES)})")
            if name in seen:
                raise ProjectError(f"Invalid process profile at {where}.name: {name} is recorded "
                                   f"twice for material {material.get('id')}")
            seen.add(name)
            unit = prop.get("unit")
            if not isinstance(unit, str) or unit not in spec["units"]:
                raise ProjectError(
                    f"Invalid process profile at {where}.unit: {_short(unit)} is not an "
                    f"allowed unit for {name} (allowed: {', '.join(spec['units'])})")
            status, value = prop.get("status"), prop.get("value")
            if status not in STATUSES:
                raise ProjectError(f"Invalid process profile at {where}.status: {status!r} is "
                                   "not one of unknown, assumed, confirmed")
            if status == "unknown":
                if value is not None:
                    raise ProjectError(f"Invalid process profile at {where}.value: an unknown "
                                       f"{name} must have a null value, not {value!r}")
                continue
            if isinstance(value, bool) or not isinstance(value, int | float):
                raise ProjectError(
                    f"Invalid process profile at {where}.value: {name} is {status} but its value "
                    "is not a number (use status unknown when no value is available)")
            try:
                finite = math.isfinite(value)
            except OverflowError:  # an integer too large for a float
                finite = False
            if not finite:
                raise ProjectError(f"Invalid process profile at {where}.value: {name} must be a "
                                   f"finite number, not {_short(value)}")
            if spec["minimum"] is not None and value < spec["minimum"]:
                raise ProjectError(f"Invalid process profile at {where}.value: {name} cannot be "
                                   f"negative ({value})")
            if status == "confirmed" and not str(prop.get("source") or "").strip():
                raise ProjectError(_needs_source([f"{material.get('id')} / {spec['label']}"]))
            try:  # what calculations will receive must be finite and not collapse to zero
                to_canonical(name, value, unit)
            except ProjectError as error:
                raise ProjectError(f"Invalid process profile at {where}.value: {error}") from error


def _needs_source(labels: list[str]) -> str:
    return (f"{', '.join(labels)}: a confirmed fact needs its source (a document or a person)")


def _check_sources(profile: dict) -> None:
    """Every confirmed fact names its source. Asked before the schema, whose own message for this
    frequent mistake names only a field and a type. Malformed structure is left to the schema."""
    try:
        missing = [row["label"] for row in facts(profile) if row["fact"]["status"] == "confirmed"
                   and not str(row["fact"]["source"] or "").strip()]
    except (KeyError, TypeError, AttributeError):
        return
    if missing:
        raise ProjectError(_needs_source(missing))


def _label(profile: dict, path: list[Any]) -> str | None:
    """The name of a value on the screen, from its place in the text. None: it has no field."""
    match path:
        case [("substrate" | "name" | "revision" | "laboratory") as key, *_]:
            return {"substrate": "Substrate", "name": "Name of the process",
                    "revision": "Process revision", "laboratory": "Laboratory"}[key]
        case ["materials", int(row), ("material" | "thicknessNm") as key, _]:
            return f"{profile['materials'][row]['id']} {key.removesuffix('Nm')}"
        case ["masks", int(row), ("layer" | "datatype" | "polarity") as key, _]:
            return f"{profile['masks'][row]['id']} {key}"
        case ["rules", int(row), "valueUm", _]:
            return str(profile["rules"][row]["description"])
    return None


def validate(profile: dict) -> None:
    _check_properties(profile)
    _check_sources(profile)
    errors = list(Draft202012Validator(schema()).iter_errors(profile))
    if errors:
        error = errors[0]
        location = ".".join(map(str, error.path)) or "profile"
        try:
            label = _label(profile, list(error.path))
        except KeyError:  # the row lacks its name as well
            label = None
        raise ProjectError(f"{label}: {words(error)} In the text: {location}" if label else
                           f"Invalid process profile at {location}: {words(error)}")
    for group in ("materials", "masks", "rules"):
        ids = [row["id"] for row in profile[group]]
        if len(ids) != len(set(ids)):
            raise ProjectError(f"Duplicate IDs in {group}")
    mappings = []
    for mask in profile["masks"]:
        pair = (mask["layer"]["value"], mask["datatype"]["value"])
        if None not in pair:
            if pair in mappings:
                raise ProjectError("Two masks share the same GDS layer/datatype")
            mappings.append(pair)
    for row in facts(profile):
        fact = row["fact"]
        if isinstance(fact["value"], int | float) and not math.isfinite(fact["value"]):
            raise ProjectError("Process values must be finite")
        if fact["status"] == "confirmed" and not str(fact["source"]).strip():
            raise ProjectError(_needs_source([row["label"]]))


def facts(profile: dict) -> list[dict[str, Any]]:
    rows = [{"label": "Substrate", "unit": "", "fact": profile["substrate"]}]
    for material in profile["materials"]:
        rows += [{"label": f"{material['id']} / material", "unit": "",
                  "fact": material["material"]},
                 {"label": f"{material['id']} / thickness", "unit": "nm",
                  "fact": material["thicknessNm"]}]
        rows += [{"label": f"{material['id']} / {prop['name']}", "unit": prop["unit"],
                  "fact": {key: prop[key] for key in ("value", "status", "source", "note")}}
                 for prop in material.get("properties", [])]
    for mask in profile["masks"]:
        rows += [{"label": f"{mask['id']} / {key}", "unit": "", "fact": mask[key]}
                 for key in ("layer", "datatype", "polarity")]
    rows += [{"label": rule["description"], "unit": "µm", "fact": rule["valueUm"]}
             for rule in profile["rules"]]
    return rows


class MissingFactsError(ProjectError):
    """Material facts a calculation needs that the profile does not provide. ``missing`` lists
    each one: {"material", "name", "reason"} with reason ``material_not_found``,
    ``not_recorded``, ``unknown`` or ``not_confirmed``."""

    def __init__(self, message: str, missing: list[dict[str, str]]) -> None:
        super().__init__(message)
        self.missing = missing


_REASONS = {"material_not_found": "no such material in the profile",
            "not_recorded": "not recorded in the profile", "unknown": "unknown, no value",
            "not_confirmed": "assumed, but a confirmed value is required"}


def get_property(profile: dict, material_id: str, name: str) -> dict | None:
    """The recorded fact for one material property, or None when it is not recorded."""
    for material in profile.get("materials", []):
        if material.get("id") == material_id:
            return next((prop for prop in material.get("properties", [])
                         if prop.get("name") == name), None)
    return None


def require_properties(profile: dict, material_ids: Iterable[str] | str,
                       names: Iterable[str], *, confirmed_only: bool = False
                       ) -> dict[str, dict[str, dict[str, Any]]]:
    """The facts a calculation needs, in canonical units: {material: {name: {value, unit,
    status, source, note, recorded: {value, unit}}}}.

    Nothing is defaulted. A fact that is absent or unknown (null value), a material the
    profile does not have, or (with ``confirmed_only``) an assumed value raises
    MissingFactsError naming every missing fact at once, so one message says everything the
    user has to record. An assumed value is returned with its status: the caller must keep
    its result labelled exploratory."""
    wanted = [material_ids] if isinstance(material_ids, str) else list(material_ids)
    needed = [names] if isinstance(names, str) else list(names)
    bad = [name for name in needed if name not in PROPERTIES]
    if bad:
        raise ProjectError(f"Unknown material property name: {', '.join(map(str, bad))} "
                           f"(known: {', '.join(PROPERTY_NAMES)})")
    found: dict[str, dict[str, dict[str, Any]]] = {}
    missing: list[dict[str, str]] = []
    known = {material.get("id") for material in profile.get("materials", [])}
    for material_id in wanted:
        if material_id not in known:
            missing += [{"material": material_id, "name": name, "reason": "material_not_found"}
                        for name in needed]
            continue
        for name in needed:
            prop = get_property(profile, material_id, name)
            if prop is None:
                missing.append({"material": material_id, "name": name, "reason": "not_recorded"})
            elif prop.get("value") is None or prop.get("status") == "unknown":
                missing.append({"material": material_id, "name": name, "reason": "unknown"})
            elif confirmed_only and prop.get("status") != "confirmed":
                missing.append({"material": material_id, "name": name,
                                "reason": "not_confirmed"})
            else:
                found.setdefault(material_id, {})[name] = {
                    "value": to_canonical(name, prop["value"], prop["unit"]),
                    "unit": PROPERTIES[name]["canonicalUnit"], "status": prop["status"],
                    "source": prop.get("source"), "note": prop.get("note", ""),
                    "recorded": {"value": prop["value"], "unit": prop["unit"]}}
    if missing:
        listing = "; ".join(f"{item['material']} / {item['name']} ({_REASONS[item['reason']]})"
                            for item in missing)
        raise MissingFactsError(
            f"Missing material facts: {listing}. Record each in the process profile as assumed "
            "(with a source) or confirmed (with a reference); nothing is defaulted.", missing)
    return found


def set_property(profile: dict, material_id: str, fact: dict[str, Any]) -> dict:
    """A copy of the profile with the property fact added to (or replacing the fact of the same
    name on) the material. The copy is not validated or saved: that is the caller's save."""
    result = copy.deepcopy(profile)
    material = next((item for item in result["materials"] if item["id"] == material_id), None)
    if material is None:
        raise ProjectError(f"The process profile has no material {material_id!r}")
    listed = [prop for prop in material.get("properties", []) if prop.get("name") != fact["name"]]
    material["properties"] = sorted(
        [*listed, copy.deepcopy(fact)],
        key=lambda prop: PROPERTY_NAMES.index(prop["name"]) if prop["name"] in PROPERTY_NAMES
        else len(PROPERTY_NAMES))
    return result


def inspect(project: ProjectInfo, projects: ProjectService) -> dict:
    path = (project.descriptor.get("microfabrication") or {}).get("profile")
    if not path:
        return {"configured": False, "fabricationApproved": False}
    raw = projects.read_file(project.root, path)
    if len(raw.encode("utf-8")) > 256_000:
        raise ProjectError("Process profile exceeds 256 KB")
    try:
        profile = json.loads(raw)
    except ValueError as error:
        raise ProjectError("Process profile is not valid JSON") from error
    validate(profile)
    rows = facts(profile)
    return {"configured": True, "fabricationApproved": False,
            "profile": profile, "path": path,
            "sha256": projects.file_sha256(project.root, path), "facts": rows,
            "counts": {status: sum(row["fact"]["status"] == status for row in rows)
                       for status in ("unknown", "assumed", "confirmed")},
            "scope": "Exploratory—not approved for fabrication. Confirmation is user-recorded "
            "provenance, not independent verification or lab authorization."}


def initialize(project: ProjectInfo, projects: ProjectService) -> dict:
    with LOCK:
        if project.descriptor.get("microfabrication"):
            return inspect(project, projects)
        path = "process/process-profile.json"
        # Never overwrite an existing user file, including a file left by an interrupted setup.
        if (Path(project.root) / path).exists():
            raise ProjectError("process/process-profile.json already exists; attach it in settings")
        raw = (RESOURCES / "microfabrication-starter.json").read_text("utf-8")
        validate(json.loads(raw))
        projects.write_file(project.root, path, raw)
        descriptor = {**project.descriptor, "microfabrication": {"profile": path}}
        next_project = projects.save_settings(
            project.descriptorPath, project.descriptor, descriptor)
        return inspect(next_project, projects)


def save(project: ProjectInfo, projects: ProjectService, profile: dict, expected: str) -> dict:
    with LOCK:
        current = inspect(project, projects)
        if not current["configured"]:
            raise ProjectError("Initialize or attach a process profile first")
        if current["sha256"] != expected:
            raise ProjectError("Process profile changed on disk. Reload before saving.")
        validate(profile)
        if profile != current["profile"] and profile["revision"] == current["profile"]["revision"]:
            raise ProjectError("Change the profile revision when changing process knowledge")
        raw = json.dumps(profile, indent=2, ensure_ascii=False) + "\n"
        if len(raw.encode("utf-8")) > 256_000:
            raise ProjectError("Process profile exceeds 256 KB")
        projects.write_file(project.root, current["path"], raw)
        return inspect(project, projects)
