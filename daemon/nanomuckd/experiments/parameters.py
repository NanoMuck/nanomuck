"""Experiment parameters that existing adapters demonstrably consume.

Every entry maps to one project-descriptor field that an adapter reads when it
generates its tool input. Bounds and choices come from the project schema so the
experiment UI cannot drift from the descriptor validator.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass
from typing import Any

from nanomuckd import pdks
from nanomuckd.projects import ProjectService

UNSET = None


@dataclass(frozen=True)
class ParameterSpec:
    id: str
    label: str
    unit: str
    kind: str  # "number" | "enum" | "spice"
    description: str
    consumedBy: str

    @property
    def path(self) -> tuple[str, ...]:
        return tuple(self.id.split("."))


@dataclass(frozen=True)
class WorkflowSpec:
    id: str
    label: str
    adapter: str
    parameters: tuple[ParameterSpec, ...]


ASIC_PARAMETERS = (
    ParameterSpec(
        "asic.tuning.FP_CORE_UTIL",
        "Core utilization",
        "%",
        "number",
        "Target core utilization for automatic floorplan sizing. Lower values leave more "
        "routing space and produce a larger core. Ignored when a fixed die area is set.",
        "LibreLane config.json FP_CORE_UTIL",
    ),
    ParameterSpec(
        "asic.tuning.PL_TARGET_DENSITY_PCT",
        "Placement density",
        "%",
        "number",
        "Global placement target density (percent, e.g. 55 — not 0.55). Dense placement can "
        "increase routing congestion.",
        "LibreLane config.json PL_TARGET_DENSITY_PCT",
    ),
    ParameterSpec(
        "asic.tuning.SYNTH_STRATEGY",
        "Synthesis strategy",
        "",
        "enum",
        "Yosys/ABC mapping strategy (area versus delay). A strategy is an exploration knob, "
        "not a timing guarantee.",
        "LibreLane config.json SYNTH_STRATEGY",
    ),
    ParameterSpec(
        "asic.clock.periodNs",
        "Clock period",
        "ns",
        "number",
        "Clock period for synthesis and the flow's default timing constraints. A project SDC "
        "file that hard-codes its own period remains authoritative for PnR/signoff STA.",
        "LibreLane config.json CLOCK_PERIOD",
    ),
)

ANALOG_PARAMETERS = (
    ParameterSpec(
        "analog.corner",
        "Transistor model corner",
        "",
        "enum",
        "Slow, typical or fast transistors, from the models of the process node in analog.pdk "
        "(sky130A, gf180mcuD, ihp-sg13g2 or ihp-sg13cmos5l). On gf180mcuD and the IHP nodes "
        "resistors, capacitors, bipolars and diodes stay typical. A corner sweep is not Monte "
        "Carlo and does not change the supply or the temperature.",
        "ngspice .lib <model file of the node> <corner>",
    ),
    ParameterSpec(
        "analog.analysis.stop",
        "Analysis stop",
        "s | V | Hz",
        "spice",
        "Stop time (transient), sweep end (DC) or stop frequency (AC). SPICE suffixes such as "
        "1n, 10u and 1meg are accepted.",
        "ngspice tran/dc/ac command",
    ),
    ParameterSpec(
        "analog.analysis.step",
        "Analysis step",
        "s | V",
        "spice",
        "Transient print step or DC sweep increment. Smaller steps produce more samples and "
        "longer runs.",
        "ngspice tran/dc command",
    ),
)

WORKFLOWS = {
    "asic": WorkflowSpec("asic", "Digital ASIC · LibreLane Classic", "librelane", ASIC_PARAMETERS),
    "analog": WorkflowSpec("analog", "Analog SPICE · ngspice", "ngspice", ANALOG_PARAMETERS),
}

MIXED_SIGNAL_REASON = (
    "No general executable mixed-signal workflow exists. The PWM-to-analog bridge is "
    "example-specific and needs manual stage ordering, so it is not offered as an experiment. "
    "Run its digital and analog sections as separate experiments."
)


def get_path(descriptor: dict[str, Any], path: tuple[str, ...]) -> Any:
    node: Any = descriptor
    for part in path:
        if not isinstance(node, dict) or part not in node:
            return UNSET
        node = node[part]
    return node


def set_path(descriptor: dict[str, Any], path: tuple[str, ...], value: Any) -> dict[str, Any]:
    result = copy.deepcopy(descriptor)
    node = result
    for part in path[:-1]:
        node = node.setdefault(part, {})
    node[path[-1]] = value
    return result


def schema_node(schema: dict[str, Any], path: tuple[str, ...]) -> dict[str, Any]:
    node = schema
    for part in path:
        if "$ref" in node:
            node = schema["$defs"][node["$ref"].split("/")[-1]]
        node = node["properties"][part]
    return node


def describe(spec: ParameterSpec, projects: ProjectService) -> dict[str, Any]:
    node = schema_node(projects.settings_schema(), spec.path)
    result: dict[str, Any] = {
        "id": spec.id,
        "label": spec.label,
        "unit": spec.unit,
        "kind": spec.kind,
        "description": spec.description,
        "consumedBy": spec.consumedBy,
    }
    for key in ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "pattern"):
        if key in node:
            result[key] = node[key]
    if "enum" in node:
        result["options"] = list(node["enum"])
    return result


def applicability(spec: ParameterSpec, descriptor: dict[str, Any]) -> tuple[bool, str | None]:
    """Return whether the adapter would use the field for this baseline, and why not."""
    if spec.id == "asic.tuning.FP_CORE_UTIL" and descriptor.get("asic", {}).get("dieArea"):
        return False, (
            "This project sets a fixed die area, so LibreLane runs with FP_SIZING=absolute and "
            "ignores core utilization. Remove asic.dieArea in Project build settings to compare "
            "utilization."
        )
    if spec.id == "analog.corner":
        node = pdks.node(descriptor.get("analog", {}).get("pdk") or "")
        if node is None or node.analog is None:
            return False, ("Model corners need a process node with device models: set analog.pdk, "
                           "for example to sky130A.")
    if spec.id == "analog.analysis.step" and (
        descriptor.get("analog", {}).get("analysis", {}).get("type") == "ac"
    ):
        return False, "AC analysis uses a point count, not a step."
    return True, None


def caution(spec: ParameterSpec, descriptor: dict[str, Any], projects: ProjectService,
            root: str) -> str | None:
    if spec.id != "asic.clock.periodNs" or not descriptor.get("asic", {}).get("sdc"):
        return None
    sdc = descriptor["asic"]["sdc"]
    try:
        text = projects.read_file(root, sdc)
    except (OSError, ValueError):
        return f"SDC {sdc} could not be read; it may override the clock period."
    if re.search(r"create_clock[^\n]*-period\s+[0-9.]+", text):
        return (
            f"{sdc} hard-codes a clock period. PnR/signoff STA uses the SDC value, so timing "
            "deltas may not reflect the candidate clock period."
        )
    return None


def normalize(spec: ParameterSpec, value: Any, projects: ProjectService) -> Any:
    """Validate one candidate value against the schema-derived bounds."""
    info = describe(spec, projects)
    if spec.kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{spec.label}: '{value}' is not a number")
        number = float(value)
        if number != number or number in {float("inf"), float("-inf")}:
            raise ValueError(f"{spec.label}: value must be finite")
        if "minimum" in info and number < info["minimum"]:
            raise ValueError(f"{spec.label}: {value} {spec.unit} is below {info['minimum']}")
        if "maximum" in info and number > info["maximum"]:
            raise ValueError(f"{spec.label}: {value} {spec.unit} is above {info['maximum']}")
        if "exclusiveMinimum" in info and number <= info["exclusiveMinimum"]:
            raise ValueError(
                f"{spec.label}: {value} {spec.unit} must be greater than {info['exclusiveMinimum']}"
            )
        if "exclusiveMaximum" in info and number >= info["exclusiveMaximum"]:
            raise ValueError(
                f"{spec.label}: {value} {spec.unit} must be less than {info['exclusiveMaximum']}"
            )
        return int(number) if number.is_integer() else number
    if spec.kind == "enum":
        if value not in info["options"]:
            raise ValueError(f"{spec.label}: '{value}' is not one of {info['options']}")
        return value
    if not isinstance(value, str) or not re.fullmatch(info["pattern"], value.strip()):
        raise ValueError(f"{spec.label}: '{value}' is not a SPICE value such as 10n or 1meg")
    return value.strip()
