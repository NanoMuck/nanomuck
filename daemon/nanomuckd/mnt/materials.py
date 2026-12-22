"""Materials library of the MNT workbench: every value names its source.

The library (``resources/mnt-materials.json``) holds bulk literature values. Nothing in it is used
silently: a calculator never reads the library by itself. A person either copies a value into a
calculator, or adopts it into the project's process profile, where it becomes an *assumed* fact
whose source is the library citation (``adopt``). Adoption goes through ``microfabrication.save`` so
the profile's revision and SHA-256 protection apply unchanged.
"""

from __future__ import annotations

import copy
import json
import threading
from decimal import Decimal
from pathlib import Path
from typing import Any

from nanomuckd import microfabrication
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

LIBRARY_FILE = Path(__file__).resolve().parents[1] / "resources" / "mnt-materials.json"
_CACHE: dict[str, Any] = {}
_LOCK = threading.Lock()
# What people read instead of the stored name, unit and value: stored name -> (label, stored unit,
# [(unit on the screen, factor as an exact decimal)]). The density has two units, because tables
# use g/cm³ and the calculators ask for kg/m³.
WORDS: dict[str, tuple[str, str, tuple[tuple[str, str], ...]]] = {
    "density_kg_m3": ("Density", "kg/m^3", (("g/cm³", "0.001"), ("kg/m³", "1"))),
    "relative_permittivity": ("Relative permittivity", "", (("", "1"),)),
    "refractive_index": ("Refractive index", "", (("", "1"),)),
    "bandgap_ev": ("Band gap", "eV", (("eV", "1"),)),
    "electron_affinity_ev": ("Electron affinity", "eV", (("eV", "1"),)),
    "intrinsic_carrier_cm3": ("Intrinsic carrier density", "cm^-3", (("per cm³", "1"),)),
    "youngs_modulus_100_pa": ("Young's modulus <100>", "Pa", (("GPa", "1e-9"),)),
    "youngs_modulus_110_pa": ("Young's modulus <110>", "Pa", (("GPa", "1e-9"),)),
    "biaxial_modulus_pa": ("Biaxial modulus", "Pa", (("GPa", "1e-9"),)),
    "resistivity_ohm_m": ("Resistivity", "ohm*m", (("µΩ·cm", "1e8"),)),
    "thermal_conductivity_w_mk": ("Thermal conductivity", "W/(m*K)", (("W/(m·K)", "1"),)),
    "tcr_per_k": ("Temperature coefficient of resistance", "1/K", (("ppm/K", "1e6"),)),
}


def _decimal(number: Decimal) -> str:
    """The number with every digit it has, as it can be typed into a calculator."""
    plain = format(number.normalize(), "f")
    if len(plain.lstrip("0.")) <= 8 and len(plain) <= 12:
        return plain
    digits, _, exponent = format(number.normalize(), "e").partition("e")
    return f"{digits}e{int(exponent)}"


def shown(prop: dict[str, Any]) -> str:
    """The value with a readable unit, not rounded: 130000000000 Pa is 130 GPa."""
    texts = [
        f"{_decimal(Decimal(repr(prop['value'])) * Decimal(factor))} {unit}".strip()
        for unit, factor in WORDS[prop["name"]][2]
    ]
    return texts[0] + "".join(f" ({text})" for text in texts[1:])


def library() -> dict[str, Any]:
    with _LOCK:
        if "library" not in _CACHE:
            data = json.loads(LIBRARY_FILE.read_text("utf-8"))
            _check(data)
            _CACHE["library"] = data
        return copy.deepcopy(_CACHE["library"])


def _check(data: dict) -> None:
    ids = set()
    for material in data["materials"]:
        if material["id"] in ids:
            raise ValueError(f"material {material['id']} listed twice")
        ids.add(material["id"])
        for prop in material["properties"]:
            if prop["source"] not in data["sources"]:
                raise ValueError(
                    f"{material['id']}.{prop['name']} names unknown source {prop['source']}"
                )
            if prop["name"] not in WORDS or WORDS[prop["name"]][1] != prop["unit"]:
                raise ValueError(
                    f"{material['id']}.{prop['name']} in {prop['unit']!r} has no readable label"
                )


def material(material_id: str) -> dict[str, Any]:
    for item in library()["materials"]:
        if item["id"] == material_id:
            return item
    raise ProjectError(f"The materials library has no material {material_id!r}")


def listing() -> dict[str, Any]:
    """The library with each property's source spelled out, its readable label and value, and
    whether it can be adopted into a process profile (only names of the profile's property
    vocabulary can)."""
    data = library()
    for item in data["materials"]:
        for prop in item["properties"]:
            prop["sourceText"] = data["sources"][prop["source"]]
            prop["label"] = WORDS[prop["name"]][0]
            prop["shown"] = shown(prop)
            prop["adoptable"] = prop["name"] in microfabrication.PROPERTY_NAMES
            prop["status"] = "assumed"
    data["fabricationApproved"] = False
    return data


def adopt(
    project: ProjectInfo,
    projects: ProjectService,
    *,
    profile_material: str,
    library_material: str,
    property_name: str,
    expected_sha256: str,
    revision: str | None = None,
) -> dict[str, Any]:
    """Record one library value as an ASSUMED property fact of a material of the process profile.
    A confirmed value already there is never replaced; the profile's revision must change."""
    state = microfabrication.inspect(project, projects)
    if not state["configured"]:
        raise ProjectError(
            "Create the process profile first (Microfabrication → Process & materials)"
        )
    if state["sha256"] != expected_sha256:
        raise ProjectError(
            "The process profile changed on disk. Reload it before adopting a value."
        )
    if property_name not in microfabrication.PROPERTY_NAMES:
        raise ProjectError(f"{property_name} is not a property the process profile records")
    item = material(library_material)
    prop = next((p for p in item["properties"] if p["name"] == property_name), None)
    if prop is None:
        label = WORDS.get(property_name, (property_name,))[0]
        raise ProjectError(f"The library has no value for {label} of {item['name']}")
    profile = state["profile"]
    existing = microfabrication.get_property(profile, profile_material, property_name)
    if existing is not None and existing.get("status") == "confirmed":
        raise ProjectError(
            f"{profile_material} already has a confirmed value for {WORDS[property_name][0]}; a "
            "library value never replaces a confirmed one"
        )
    source = (
        f"NanoMuck materials library: {item['name']}, {library()['sources'][prop['source']]}"
    )
    fact = {
        "name": property_name,
        "value": prop["value"],
        "unit": prop["unit"],
        "status": "assumed",
        "source": source[:512],
        "note": (
            "Bulk literature value adopted from the materials library; thin films "
            "differ. " + prop.get("note", "")
        ).strip(),
    }
    updated = microfabrication.set_property(profile, profile_material, fact)
    updated["revision"] = revision or _next_revision(profile["revision"])
    saved = microfabrication.save(project, projects, updated, expected_sha256)
    return {**saved, "adopted": fact}


def _next_revision(revision: str) -> str:
    head, _, tail = revision.rpartition(".")
    if tail.isdigit() and head:
        return f"{head}.{int(tail) + 1}"
    return f"{revision}.1"
