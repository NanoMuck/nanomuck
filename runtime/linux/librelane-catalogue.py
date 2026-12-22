"""Print the installed LibreLane flow/step configuration variables as JSON.

Run inside LibreLane's own environment, e.g.:
    librelane-python librelane-catalogue.py Classic Chip
The output is the authoritative list of variables the installed version accepts;
NanoMuck uses it to validate user-owned overrides instead of guessing.
"""

from __future__ import annotations

import os  # loaded by Python's own start-up, so no file beside this script can stand in for it
import sys

if __name__ == "__main__":
    # Never import from the folder this script is in: only the runtime's own modules.
    _HERE = os.path.dirname(os.path.realpath(__file__))
    sys.path[:] = [entry for entry in sys.path if os.path.realpath(entry or os.curdir) != _HERE]

import json  # noqa: E402


def describe_type(kind) -> str:
    text = str(kind) if getattr(kind, "__args__", None) else (
        getattr(kind, "__name__", None) or str(kind)
    )
    for prefix in ("typing.", "librelane.config.variable.", "librelane.config.", "decimal.",
                   "pathlib."):
        text = text.replace(prefix, "")
    return text.replace("<class '", "").replace("'>", "")


def entry(variable, source: str) -> dict:
    default = variable.default
    if not isinstance(default, (str, int, float, bool, list, type(None))):
        default = str(default)
    return {
        "name": variable.name,
        "type": describe_type(variable.type),
        "description": variable.description,
        "default": default,
        "units": getattr(variable, "units", None),
        "pdk": bool(getattr(variable, "pdk", False)),
        "steps": [source],
    }


def main(flow_names: list[str], output: str | None = None) -> None:
    import librelane
    from librelane.config.flow import flow_common_variables
    from librelane.flows import Flow

    result = {"version": getattr(librelane, "__version__", "unknown"), "flows": {}}
    for flow_name in flow_names:
        flow = Flow.factory.get(flow_name)
        if flow is None:
            continue
        variables = {}
        steps = []
        for variable in flow_common_variables + list(getattr(flow, "config_vars", [])):
            variables.setdefault(variable.name, entry(variable, "(flow)"))
        for step in flow.Steps:
            steps.append({"id": step.id, "name": getattr(step, "name", step.id)})
            for variable in step.config_vars:
                if variable.name in variables:
                    variables[variable.name]["steps"].append(step.id)
                else:
                    variables[variable.name] = entry(variable, step.id)
        result["flows"][flow_name] = {"steps": steps, "variables": sorted(
            variables.values(), key=lambda item: item["name"]
        )}
    if output:
        with open(output, "w", encoding="utf-8") as handle:
            json.dump(result, handle)
    else:
        json.dump(result, sys.stdout)


if __name__ == "__main__":
    arguments = sys.argv[1:]
    output = None
    if "--output" in arguments:
        index = arguments.index("--output")
        output = arguments[index + 1]
        del arguments[index:index + 2]
    main(arguments or ["Classic"], output)
