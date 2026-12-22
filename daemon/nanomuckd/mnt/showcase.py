"""The ten showcase projects of the MNT plan (section 6) and their process templates."""

from __future__ import annotations

import copy
import json
import threading
from pathlib import Path
from typing import Any

from nanomuckd.projects import ProjectError

SHOWCASE_FILE = Path(__file__).resolve().parents[1] / "resources" / "mnt-showcase.json"
_CACHE: dict[str, Any] = {}
_LOCK = threading.Lock()


def _data() -> dict[str, Any]:
    with _LOCK:
        if "data" not in _CACHE:
            _CACHE["data"] = json.loads(SHOWCASE_FILE.read_text("utf-8"))
        return _CACHE["data"]


def projects() -> list[dict[str, Any]]:
    """The showcase list without the (large) process documents."""
    result = []
    for item in _data()["projects"]:
        entry = {key: copy.deepcopy(value) for key, value in item.items() if key != "process"}
        entry["hasProcess"] = "process" in item or "processFrom" in item
        result.append(entry)
    return result


def projects_with_titles() -> list[dict[str, Any]]:
    """The list for the screen: the tools of each project with the titles people see there."""
    from nanomuckd.mnt import masks, registry

    result = projects()
    for entry in result:
        for key in ("calculators", "evaluations"):
            entry[f"{key[:-1]}Titles"] = [
                {"id": item, "title": registry.get(item).title, "area": registry.get(item).area}
                for item in entry[key]
            ]
        entry["maskDeviceTitles"] = [masks.LIBRARY[item]["title"] for item in entry["maskDevices"]]
    return result


def project(project_id: str) -> dict[str, Any]:
    for item in _data()["projects"]:
        if item["id"] == project_id:
            return copy.deepcopy(item)
    raise ProjectError(f"There is no showcase project {project_id!r}")


def process_template(project_id: str) -> dict[str, Any]:
    item = project(project_id)
    if "processFrom" in item:
        item = project(item["processFrom"])
    if "process" not in item:
        raise ProjectError(f"The showcase project {project_id!r} has no process")
    return copy.deepcopy(item["process"])
