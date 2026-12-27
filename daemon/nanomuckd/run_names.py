"""Readable metadata only: run IDs and artifact directories never change."""

from datetime import UTC, datetime
from typing import Any

KIND_LABELS = {
    "simulation": "RTL simulation", "rtl_lint": "RTL lint",
    "digital_verification": "Digital verification", "asic_flow": "ASIC build",
    "analog_simulation": "SPICE simulation",
    "layout_verification": "Layout check (DRC, LVS)",
    "post_layout_simulation": "Simulation with wire capacitance",
    "rc_transient": "Simulation with wire resistance and capacitance",
    "characterization": "CACE characterization", "monte_carlo": "Monte Carlo",
    "conditions": "Test hot, cold, slow, fast",
    "tapeout_signoff": "Target checks", "microfabrication": "Exploratory mask review export",
}


# The digital checks share one kind: their run's id begins with the name of the check. The window
# has the same four names (`app/src/ide/runName.ts`), and its cards too.
CHECK_NAMES = {"formal": "Formal checks", "equivalence": "Reference equivalence",
               "cdc": "Clock / reset review", "constraints": "Draft constraints"}


# LibreLane's name of the first timing step, right after the gates are made. A build that ends there
# answers one question, so it is called after it.
TIMING_STEP, TIMING_NAME = "OpenROAD.STAPrePNR", "Timing before layout"


def run_word(kind: str) -> str:
    """The kind of a run in the middle of a sentence: "ASIC build", "layout check (DRC, LVS)"."""
    label = KIND_LABELS.get(kind, kind.replace("_", " "))
    return label if label[1:2].isupper() else label[:1].lower() + label[1:]


def run_name(record: dict[str, Any]) -> str:
    if record.get("runName"):
        return str(record["runName"])
    project = str(record.get("projectName") or "Project")[:80]
    kind = str(record.get("kind") or "run")
    label = KIND_LABELS.get(kind, kind.replace("_", " ").title())
    if kind == "digital_verification":
        label = CHECK_NAMES.get(str(record.get("id") or "").partition("-")[0], label)
    options = record.get("runOptions") or {}
    if block := options.get("block"):
        label += f" / {str(block)[:40]}"
    test = record.get("test")
    if isinstance(test, dict) and test.get("name"):   # one of several
        label += f" / {str(test['name'])[:40]}"
    if step := options.get("toStep"):  # such a run makes no chip, and its name says so
        label = TIMING_NAME if step == TIMING_STEP and not block else f"{label}, up to {step[:60]}"
    date = record.get("createdAt")
    try:
        if isinstance(date, str):
            date = datetime.fromisoformat(date.replace("Z", "+00:00"))
        if not isinstance(date, datetime):
            raise ValueError("No recorded date")
        stamp = date.replace(tzinfo=UTC) if date.tzinfo is None else date.astimezone(UTC)
        suffix = stamp.strftime("%d %b %Y, %H:%M:%S UTC")
    except (ValueError, TypeError, OverflowError):  # overflow: no UTC form (year 0 or 10000)
        suffix = "Undated run"
    return f"{project} · {label} · {suffix}"
