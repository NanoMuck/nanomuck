"""MNT milestone 2: lab profile and run cards.

The lab profile (``mnt/lab.json``) says what one lab can do, with the lab's own document as the
source of every limit (a fact ``{value, status, source}``; unknown stays null). A run card
(``mnt/runs/<id>.json``) is made from the current process: one row per step with the planned values,
and fields for what really happened (actual values, operator, date, photos, deviation). It records
the process digest, so a card made from an older process is shown as out of date. A card can be
printed (``render_html``) or filled in on a tablet through the screen.
"""

from __future__ import annotations

import html
import json
import math
import re
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nanomuckd.mnt import process as process_file
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.workspace_ops import WorkspaceOps

LAB_PATH = "mnt/lab.json"
RUNS_DIR = "mnt/runs"
CARD_FILES = "run-*.json"
LOCK = threading.Lock()
# stored status -> words on the screen and on the printed card
STATUS_WORDS = {
    "pending": "to do",
    "done": "done",
    "skipped": "skipped",
    "deviated": "done differently",
}
ROW_STATUSES = tuple(STATUS_WORDS)
MACHINE_KINDS = (
    "mask-writer",
    "mask-aligner",
    "e-beam",
    "spin-coater",
    "furnace",
    "sputter",
    "evaporator",
    "lpcvd",
    "pecvd",
    "ald",
    "rie",
    "drie",
    "wet-bench",
    "koh-bath",
    "hf-vapour",
    "dicing-saw",
    "wire-bonder",
    "profilometer",
    "ellipsometer",
    "probe-station",
    "microscope",
    "afm",
    "sem",
    "other",
)
MAX_CARD_BYTES = 2_000_000
MAX_TITLE = 200
# planned-value field -> machine limit that bounds it from above
LIMIT_FOR = {"temperatureC": "maxTemperatureC", "thicknessNm": "maxThicknessNm"}
# planned-value field -> (words on the printed card, unit)
PLANNED_FIELDS = {
    "material": ("Material", ""),
    "thicknessNm": ("Thickness", "nm"),
    "mode": ("Way of deposition", ""),
    "side": ("Side", ""),
    "tone": ("Resist type", ""),
    "coverage": ("Resist surface", ""),
    "mask": ("Mask", ""),
    "doseMjCm2": ("Exposure dose", "mJ/cm²"),
    "method": ("Method", ""),
    "depthNm": ("Depth", "nm"),
    "overetchPercent": ("Over-etch", "%"),
    "etchant": ("Etchant", ""),
    "rateNmMin": ("Etch rate", "nm/min"),
    "ambient": ("Furnace gas", ""),
    "temperatureC": ("Temperature", "°C"),
    "timeMin": ("Time", "min"),
    "dopant": ("Dopant", ""),
    "profile": ("Doping source", ""),
    "surfaceCm3": ("Surface doping", "per cm³"),
    "doseCm2": ("Dose", "per cm²"),
    "backgroundCm3": ("Wafer doping", "per cm³"),
    "liftoff": ("Lift-off", ""),
    "resist": ("Resist", ""),
    "spinRpm": ("Spin speed", "rpm"),
    "developer": ("Developer", ""),
    "timeS": ("Time", "s"),
    "tool": ("Tool", ""),
    "durationMin": ("Time", "min"),
}


def blank_lab() -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "name": "My lab",
        "document": {"title": None, "source": None, "date": None},
        "machines": [],
        "contact": None,
        "notes": ["Fill the limits from the lab's own documents; leave unknown limits empty."],
    }


def validate_lab(lab: Any) -> None:
    if not isinstance(lab, dict) or lab.get("schemaVersion") != 1:
        raise ProjectError("The lab profile must be a JSON object with schemaVersion 1")
    if not isinstance(lab.get("name"), str) or not lab["name"].strip():
        raise ProjectError("The lab profile needs a name")
    machines = lab.get("machines", [])
    if not isinstance(machines, list):
        raise ProjectError("The machines of the lab profile must be a list")
    ids = set()
    for machine in machines:
        if (
            not isinstance(machine, dict)
            or not isinstance(machine.get("id"), str)
            or machine["id"] in ids
        ):
            raise ProjectError("Every machine needs its own id")
        ids.add(machine["id"])
        if machine.get("kind") not in MACHINE_KINDS:
            raise ProjectError(
                f"Machine {machine['id']}: kind must be one of {', '.join(MACHINE_KINDS)}"
            )
        limits = machine.get("limits") or {}
        if not isinstance(limits, dict):
            raise ProjectError(f"Machine {machine['id']}: limits must be a JSON object")
        for key, fact in limits.items():
            if not isinstance(fact, dict) or fact.get("status") not in (
                "unknown",
                "assumed",
                "confirmed",
            ):
                raise ProjectError(
                    f"Machine {machine['id']}: limit {key} must be a fact {{value, status, source}}"
                )
            if fact["status"] == "confirmed" and not fact.get("source"):
                raise ProjectError(
                    f"Machine {machine['id']}: a confirmed limit {key} needs its source"
                )
            if fact.get("value") is not None and (
                isinstance(fact["value"], bool) or not isinstance(fact["value"], (int, float, str))
            ):
                raise ProjectError(f"Machine {machine['id']}: limit {key} has an invalid value")
            if (
                key in LIMIT_FOR.values()
                and fact.get("value") is not None
                and (
                    not isinstance(fact["value"], (int, float)) or not math.isfinite(fact["value"])
                )
            ):
                # A text such as "1000 °C" could not be compared, and the check would be skipped.
                raise ProjectError(
                    f"Machine {machine['id']}: limit {key} must be a plain number without a unit"
                )


def _load(projects: ProjectService, root: str, path: str) -> Any:
    try:
        return json.loads(projects.read_file(root, path))
    except ValueError as error:
        if isinstance(error, ProjectError):
            raise
        raise ProjectError(f"{path} is not valid JSON: {error}") from error


def _file_text(document: dict, path: str) -> str:
    text = json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    if len(text.encode("utf-8")) > MAX_CARD_BYTES:
        raise ProjectError(f"{path} would be larger than 2 MB")
    return text


def lab_state(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    if not (Path(project.root) / LAB_PATH).is_file():
        return {"configured": False, "path": LAB_PATH, "lab": blank_lab()}
    lab = _load(projects, project.root, LAB_PATH)
    validate_lab(lab)
    return {
        "configured": True,
        "path": LAB_PATH,
        "lab": lab,
        "sha256": projects.file_sha256(project.root, LAB_PATH),
    }


def save_lab(
    project: ProjectInfo, projects: ProjectService, lab: dict, expected: str | None
) -> dict[str, Any]:
    with LOCK:
        validate_lab(lab)
        state = lab_state(project, projects)
        if state["configured"] and state["sha256"] != expected:
            raise ProjectError("The lab profile changed on disk. Reload it before saving.")
        projects.write_file(project.root, LAB_PATH, _file_text(lab, LAB_PATH))
        return lab_state(project, projects)


def _planned(step: dict) -> dict[str, Any]:
    return {key: step[key] for key in PLANNED_FIELDS if key in step and step[key] is not None}


def lab_warnings(step: dict, lab: dict | None) -> list[str]:
    """Planned values above a known limit of the machine the step names (``equipment``)."""
    if not lab or not step.get("equipment"):
        return []
    machine = next((m for m in lab.get("machines", []) if m["id"] == step["equipment"]), None)
    if machine is None:
        return [f"The lab profile has no machine called {step['equipment']!r}."]
    warnings = []
    for field, limit in LIMIT_FOR.items():
        fact = (machine.get("limits") or {}).get(limit)
        if (
            field in step
            and fact
            and isinstance(fact.get("value"), (int, float))
            and step[field] > fact["value"]
        ):
            words, unit = PLANNED_FIELDS[field]
            warnings.append(
                f"{words} {step[field]:g} {unit} is above what this machine allows: {limit} = "
                f"{fact['value']:g} {unit} ({fact['status']}, {fact.get('source') or 'no source'})."
            )
    return warnings


_ID = re.compile(r"run-[0-9a-f]{12}")


def _run_path(run_id: str) -> str:
    if not _ID.fullmatch(run_id):
        raise ProjectError("Unknown run card id")
    return f"{RUNS_DIR}/{run_id}.json"


def create(
    project: ProjectInfo, projects: ProjectService, title: str, samples: list[str]
) -> dict[str, Any]:
    with LOCK:
        state = process_file.inspect(project, projects)
        if not state["configured"]:
            raise ProjectError("Create the process first; a run card is made from it")
        lab = lab_state(project, projects)
        process = state["process"]
        run_id = f"run-{uuid.uuid4().hex[:12]}"
        rows = []
        for number, step in enumerate(process["steps"], start=1):
            rows.append(
                {
                    "number": number,
                    "stepId": step["id"],
                    "title": step.get("title") or step["kind"],
                    "kind": step["kind"],
                    "side": step.get("side", "front"),
                    "equipment": step.get("equipment"),
                    "planned": _planned(step),
                    "actual": {},
                    "operator": None,
                    "date": None,
                    "status": "pending",
                    "deviation": None,
                    "photos": [],
                    "note": step.get("note"),
                    "labWarnings": lab_warnings(step, lab["lab"] if lab["configured"] else None),
                }
            )
        card = {
            "schemaVersion": 1,
            "id": run_id,
            "title": (title or process["name"])[:MAX_TITLE],
            "samples": [str(s)[:64] for s in samples][:50],
            "processName": process["name"],
            "processRevision": process["revision"],
            "processDigest": state["digest"],
            "createdAt": datetime.now(UTC).isoformat(timespec="seconds"),
            "rows": rows,
            "fabricationApproved": False,
            "scope": "A record of what was planned and what was done. The lab approves runs, not "
            "this card.",
        }
        path = _run_path(run_id)
        projects.write_file(project.root, path, _file_text(card, path))
        return get(project, projects, run_id)


def _check_card(card: Any, path: str) -> None:
    """Refuse a damaged card by name. The file can come from another person's project."""
    texts = ("id", "title", "processName", "processRevision", "processDigest", "createdAt")
    good = (
        isinstance(card, dict)
        and all(isinstance(card.get(key), str) for key in texts)
        and isinstance(card.get("samples"), list)
        and isinstance(card.get("rows"), list)
        and all(
            isinstance(row, dict)
            and isinstance(row.get("number"), int)
            and isinstance(row.get("title"), str)
            and isinstance(row.get("kind"), str)
            and isinstance(row.get("planned"), dict)
            and isinstance(row.get("actual"), dict)
            and isinstance(row.get("labWarnings", []), list)
            and row.get("status") in ROW_STATUSES
            for row in card["rows"]
        )
    )
    if not good:
        raise ProjectError(f"{path} is not a complete run card")


def _current_digest(project: ProjectInfo, projects: ProjectService) -> str | None:
    """None without a usable process file. A card is a record of work that was done: it stays
    readable when the process file is missing or damaged, and is then shown as out of date."""
    try:
        return process_file.inspect(project, projects).get("digest")
    except ProjectError:
        return None


def get(project: ProjectInfo, projects: ProjectService, run_id: str) -> dict[str, Any]:
    return _state(project, projects, run_id, _current_digest(project, projects))


def _state(
    project: ProjectInfo, projects: ProjectService, run_id: str, current: str | None
) -> dict[str, Any]:
    path = _run_path(run_id)
    card = _load(projects, project.root, path)
    _check_card(card, path)
    return {
        "card": card,
        "path": path,
        "sha256": projects.file_sha256(project.root, path),
        "outOfDate": current != card["processDigest"],
        "progress": _progress(card),
        "plannedLabels": {
            name: {"label": words, "unit": unit} for name, (words, unit) in PLANNED_FIELDS.items()
        },
        "statusWords": dict(STATUS_WORDS),
    }


def _progress(card: dict) -> dict[str, int]:
    counts = {status: 0 for status in ROW_STATUSES}
    for row in card["rows"]:
        counts[row["status"]] += 1
    return counts


def listing(project: ProjectInfo, projects: ProjectService) -> dict[str, Any]:
    folder = Path(project.root) / RUNS_DIR
    cards = []
    if folder.is_dir():
        current = _current_digest(project, projects)
        for path in sorted(folder.glob(CARD_FILES)):
            try:
                state = _state(project, projects, path.stem, current)
            except (ProjectError, OSError):
                cards.append({"id": path.stem, "unreadable": True})
                continue
            card = state["card"]
            cards.append(
                {
                    "id": card["id"],
                    "title": card["title"],
                    "createdAt": card["createdAt"],
                    "processRevision": card["processRevision"],
                    "outOfDate": state["outOfDate"],
                    "progress": state["progress"],
                }
            )
    cards.sort(key=lambda card: card.get("createdAt", ""), reverse=True)  # newest first
    return {"cards": cards}


def _check_actual(actual: Any) -> None:
    if not isinstance(actual, dict) or len(json.dumps(actual)) > 8000:
        raise ProjectError("Actual values must be a small list of names and values")
    for name, value in actual.items():
        if isinstance(value, float) and not math.isfinite(value):
            raise ProjectError(f"Actual value {name!r} is not a number that can be stored")
        if not isinstance(value, (str, int, float, bool)):
            raise ProjectError(f"Actual value {name!r} must be a number or a text")


def update_row(
    project: ProjectInfo,
    projects: ProjectService,
    run_id: str,
    number: int,
    changes: dict[str, Any],
    expected: str,
) -> dict[str, Any]:
    """Record what happened at one step. Only actual values, operator, date, status, deviation and
    photos can change; planned values stay as they were when the card was made."""
    with LOCK:
        state = get(project, projects, run_id)
        if state["sha256"] != expected:
            raise ProjectError("The run card changed on disk. Reload it before saving.")
        card = state["card"]
        row = next((r for r in card["rows"] if r["number"] == number), None)
        if row is None:
            raise ProjectError(f"The run card has no step {number}")
        allowed = {"actual", "operator", "date", "status", "deviation", "photos"}
        unknown = set(changes) - allowed
        if unknown:
            raise ProjectError(
                f"These fields cannot be changed on a run card: {', '.join(sorted(unknown))}"
            )
        if "status" in changes and changes["status"] not in ROW_STATUSES:
            raise ProjectError(f"Status must be one of {', '.join(ROW_STATUSES)}")
        if "actual" in changes:
            _check_actual(changes["actual"])
        if "photos" in changes:
            photos = changes["photos"]
            if not isinstance(photos, list) or len(photos) > 20:
                raise ProjectError("At most 20 photos per step")
            for photo in photos:
                target = projects._inside_root(project.root, str(photo))
                if target.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"):
                    raise ProjectError("Photos must be image files inside the project")
                if not target.is_file():
                    raise ProjectError(f"Photo {photo} does not exist in the project")
        for key in ("operator", "date", "deviation"):
            if (
                key in changes
                and changes[key] is not None
                and (not isinstance(changes[key], str) or len(changes[key]) > 2000)
            ):
                raise ProjectError(f"{key} must be text of at most 2000 characters")
        row.update(changes)
        if row["status"] == "deviated" and not (row.get("deviation") or "").strip():
            raise ProjectError(
                'Fill in "What was different" first. The status "done differently" needs this '
                "text for as long as you keep it"
            )
        path = _run_path(run_id)
        projects.write_file(project.root, path, _file_text(card, path))
        return get(project, projects, run_id)


def rename(
    project: ProjectInfo, projects: ProjectService, run_id: str, title: str, expected: str
) -> dict[str, Any]:
    """Another title. Nothing else on the card changes."""
    title = title.strip()
    if not 1 <= len(title) <= MAX_TITLE:
        raise ProjectError(f"The title of a run card has 1 to {MAX_TITLE} letters")
    with LOCK:
        state = get(project, projects, run_id)
        if state["sha256"] != expected:
            raise ProjectError("The run card changed on disk. Reload it before saving.")
        path = _run_path(run_id)
        text = _file_text({**state["card"], "title": title}, path)
        projects.write_file(project.root, path, text)
        return get(project, projects, run_id)


def remove(project: ProjectInfo, projects: ProjectService, run_id: str) -> dict[str, Any]:
    """Moves the card to the trash of the project, also one that is damaged, and every file that
    ``listing`` shows, whatever its name. Gives the others."""
    with LOCK:
        files = (Path(project.root) / RUNS_DIR).glob(CARD_FILES)
        name = next((file.name for file in files if file.stem == run_id), None)
        path = f"{RUNS_DIR}/{name}" if name else _run_path(run_id)
        WorkspaceOps(projects).trash(project.root, path, project.descriptorPath)
        return listing(project, projects)


def _planned_text(name: str, value: Any) -> str:
    words, unit = PLANNED_FIELDS.get(name, (name, ""))
    if isinstance(value, bool):
        value = "yes" if value else "no"
    return f"{words}: {value}{f' {unit}' if unit else ''}"


def _local_time(stamp: str) -> str:
    """The stored UTC time in the time zone of this computer, with the month as an English word."""
    try:
        when = datetime.fromisoformat(stamp).astimezone()
    except (ValueError, OverflowError, OSError):  # a card file that somebody changed by hand
        return stamp
    month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()[when.month - 1]
    return f"{when.day} {month} {when.year} {when:%H:%M}"


def render_html(card: dict, out_of_date: bool) -> str:
    """A self-contained page to print or to fill in by hand."""

    def e(value: Any) -> str:  # every value of the card file is escaped, numbers too
        return html.escape("" if value is None else str(value))

    made = e(_local_time(card["createdAt"]))
    rows = []
    for row in card["rows"]:
        planned = "<br>".join(e(_planned_text(k, v)) for k, v in row["planned"].items()) or "&nbsp;"
        if row.get("note"):
            planned += f"<br><small>{e(row['note'])}</small>"
        actual = "<br>".join(f"{e(k)}: {e(v)}" for k, v in row["actual"].items()) or "&nbsp;"
        status = e(STATUS_WORDS[row["status"]])
        warn = "".join(f"<div class=w>{e(w)}</div>" for w in row.get("labWarnings", []))
        machine = f" · {e(row['equipment'])}" if row.get("equipment") else ""
        rows.append(
            f"<tr><td>{e(row['number'])}</td><td><b>{e(row['title'])}</b><br>"
            f"<small>{e(row['kind'])} · {e(row.get('side'))}{machine}</small>{warn}</td>"
            f"<td>{planned}</td><td>{actual}</td><td>{e(row.get('operator'))}</td>"
            f"<td>{e(row.get('date'))}</td><td>{status}</td>"
            f"<td>{e(row.get('deviation'))}</td></tr>"
        )
    stale = (
        "<p class=w>The process changed after this card was made (the card shows an older revision "
        "of it).</p>"
        if out_of_date
        else ""
    )
    return (
        "<!doctype html><html lang=en><head><meta charset=utf-8><title>"
        + e(card["title"])
        + "</title><style>body{font:12px sans-serif;margin:16px;background:#fff;color:#000}"
        "table{border-collapse:collapse;width:100%}"
        "td,th{border:1px solid #888;padding:4px;vertical-align:top;text-align:left}"
        "th{background:#eee}.w{color:#a00}small{color:#555}tr{break-inside:avoid}</style></head>"
        f"<body><h1>{e(card['title'])}</h1>"
        f"<p>Process {e(card['processName'])}, revision {e(card['processRevision'])}"
        f" · fingerprint {e(card['processDigest'][:12])} · made {made}</p>"
        f"<p>Samples: {e(', '.join(str(s) for s in card['samples']) or '—')}</p>{stale}"
        "<p><b>Not an approval.</b> Follow the lab's own procedures and safety sheets.</p>"
        "<table><tr><th>#</th><th>Step</th><th>Planned</th><th>Actual</th><th>Operator</th>"
        "<th>Date</th><th>Status</th><th>What was different</th></tr>"
        + "".join(rows)
        + "</table></body></html>"
    )
