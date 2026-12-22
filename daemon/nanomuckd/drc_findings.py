"""Locate every DRC finding of a LibreLane run, so the IDE can open the layout on it.

Reads the newest KLayout and Magic DRC marker databases (``reports/*.lyrdb``) in the run and
returns each finding's rule, cell and bounding box in micrometres. The IDE opens the
final GDS in KLayout with the same marker database loaded and zoomed to the box. The box of a
finding inside another cell is in that cell's coordinates; ``chipBox`` is its place on the chip.

The check of a drawing (``layout-...``) keeps its markers and its GDS in the run folder itself.

A chip build also has ``wafersmith-drc-scope.json``: what the check of the pad ring found out
about each finding (layer, pad cells, verdict and why). It adds that to the findings, and it is
the only place of Magic's illegal overlaps, which are in no marker database.
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from nanomuckd.chip.drc_scope import CellPlaces

NUMBER = re.compile(r"-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?")
LIMIT = 500
SCOPE_FILE = "wafersmith-drc-scope.json"
DRAWING_MARKERS = "drc.lyrdb"
DRAWING_GDS = "layout.gds"
SCOPE_TOOLS = {"KLayout DRC": "KLayout", "Magic DRC": "Magic", "Magic illegal overlap": "Magic"}


def _latest(run: Path, suffix: str) -> Path | None:
    steps = sorted((path for path in run.glob(f"*-{suffix}") if path.is_dir()),
                   key=lambda path: int(path.name.split("-", 1)[0]))
    return steps[-1] if steps else None


def _box(value: str) -> list[float] | None:
    numbers = [float(text) for text in NUMBER.findall(value)]
    if len(numbers) < 4:
        return None
    xs, ys = numbers[0::2], numbers[1::2]
    return [min(xs), min(ys), max(xs), max(ys)]


def parse_lyrdb(path: Path, tool: str, root: Path) -> list[dict[str, Any]]:
    try:
        tree = ET.parse(path).getroot()
    except (OSError, ET.ParseError):
        return []
    findings = []
    places = CellPlaces(tree)
    for item in tree.iter("item"):
        value = item.findtext("values/value") or ""
        box = _box(value.split(":", 1)[-1])
        if box is None:
            continue
        cell = (item.findtext("cell") or "").strip("'")
        finding = {
            "tool": tool, "rule": (item.findtext("category") or "").strip("'"),
            "cell": cell, "box": box, "markers": path.relative_to(root).as_posix()}
        if not places.is_top(cell):
            placed = places.box(cell, box)
            finding["chipBox"] = placed and [round(value, 4) for value in placed]
        findings.append(finding)
        if len(findings) >= LIMIT:
            break
    return findings


def drawing_findings(project_root: Path, run: Path) -> dict[str, Any]:
    """The places of the rule findings of a layout check, and its GDS to open them on."""
    markers, gds = run / DRAWING_MARKERS, run / DRAWING_GDS
    findings = parse_lyrdb(markers, "KLayout", project_root)
    return {"gds": gds.relative_to(project_root).as_posix() if gds.is_file() else None,
            "findings": findings, "truncated": len(findings) >= LIMIT,
            "leftOut": max(0, _items(markers) - len(findings)) if len(findings) < LIMIT else 0}


def _items(path: Path) -> int:
    try:
        return sum(1 for _ in ET.parse(path).getroot().iter("item"))
    except (OSError, ET.ParseError):
        return 0


def _scope(run: Path) -> dict[str, list[dict[str, Any]]]:
    """The located findings of a chip build by tool; empty for other builds and old records
    (before 0.5.0-rc.5 only the centre of a finding was kept)."""
    try:
        findings = json.loads((run / SCOPE_FILE).read_text(encoding="utf-8"))["findings"]
        return {tool: [record for record in records if len(record.get("box") or []) == 4]
                for tool, records in findings.items() if isinstance(records, list)}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {}


def _same_rule(marker: str, report: str) -> bool:
    """Magic's markers carry the short name of a rule, its report the sentence with that name
    at the end: ``nwell.4`` and ``All nwells must contain metal-connected N+ taps (nwell.4)``."""
    return marker == report or bool(marker) and report.endswith(f"({marker})")


def _same_box(box: list[float], other: list[float]) -> bool:
    return all(abs(a - b) < 0.011 for a, b in zip(box, other, strict=True))


def _explain(finding: dict[str, Any], record: dict[str, Any]) -> dict[str, Any]:
    return {**finding, "layer": record.get("layer"), "pads": record.get("pads") or [],
            "shapes": record.get("shapes") or [], "verdict": record.get("verdict"),
            "reason": record.get("reason")}


def run_findings(project_root: Path, run: Path) -> dict[str, Any]:
    """All located DRC findings of a run, plus the final GDS to open them on."""
    findings: list[dict[str, Any]] = []
    for tool, suffix in (("KLayout", "klayout-drc"), ("Magic", "magic-drc")):
        step = _latest(run, suffix)
        for report in sorted(step.glob("reports/*.lyrdb")) if step else []:
            findings += parse_lyrdb(report, tool, project_root)
    findings += parse_lyrdb(run / "wafersmith-fill-drc.lyrdb", "KLayout", project_root)
    scope = _scope(run)
    for tool, name in SCOPE_TOOLS.items():
        for record in scope.get(tool, []):
            if tool == "Magic illegal overlap":
                findings.append(_explain({
                    "tool": name, "rule": record["rule"], "cell": "", "box": record["box"],
                    "markers": None}, record))
                continue
            same = next((index for index, finding in enumerate(findings)
                         if finding["tool"] == name
                         and _same_rule(finding["rule"], record["rule"])
                         and "verdict" not in finding
                         and any(_same_box(box, record["box"])
                                 for box in (finding["box"], finding.get("chipBox")) if box)),
                        None)
            if same is not None:
                findings[same] = _explain(findings[same], record)
    gds = next(iter(sorted((run / "final" / "gds").glob("*.gds"))), None)
    return {"gds": gds.relative_to(project_root).as_posix() if gds else None,
            "findings": findings[:LIMIT], "truncated": len(findings) > LIMIT}


def _ruby_text(text: str) -> str:
    """A Ruby string with exactly this text: in single quotes ``#{...}`` is not run."""
    return "'" + text.replace("\\", "\\\\").replace("'", "\\'") + "'"


# KLayout draws only the top level of a layout and asks at every start whether that is meant. The
# name of the setting is that of KLayout 0.30; a version that does not know it goes on as before.
KLAYOUT_ALL_LEVELS = """\
begin
  RBA::Application.instance.set_config("full-hierarchy-new-cell", "true")
rescue StandardError => error
  puts "NanoMuck: KLayout will ask about the levels: #{error.message}"
end"""


def klayout_start_macro() -> str:
    """KLayout startup macro for a layout that KLayout opens itself: all its levels are drawn."""
    return KLAYOUT_ALL_LEVELS + """
window = RBA::Application.instance.main_window
view = window && window.current_view
view.max_hier if view
"""


def klayout_focus_macro(gds: str, markers: str | None, box: list[float]) -> str:
    """KLayout startup macro: open the GDS, load the marker database, zoom to ``box`` (in the
    coordinates of the top cell) and draw a frame around it.

    KLayout runs it before its window stands, and draws its own first picture after it. So a
    timer looks at the picture and zooms again until the place stays in it."""
    x1, y1, x2, y2 = box
    margin = max(2.0, 0.5 * max(x2 - x1, y2 - y1))
    lines = [
        KLAYOUT_ALL_LEVELS,
        "mw = RBA::Application.instance.main_window",
        f"mw.load_layout({_ruby_text(gds)}, 0)",
        "view = mw.current_view",
        "view.max_hier",
    ]
    if markers:
        lines += ["index = view.create_rdb('NanoMuck DRC')",
                  f"view.rdb(index).load({_ruby_text(markers)})",
                  "view.show_rdb(index, view.active_cellview_index)"]
    lines += [f"place = RBA::DBox.new({x1 - margin:.12g}, {y1 - margin:.12g}, "
              f"{x2 + margin:.12g}, {y2 + margin:.12g})",
              "view.zoom_box(place)",
              "begin",
              "  $nanomuck_mark = RBA::Marker.new(view)",
              f"  $nanomuck_mark.set(RBA::DBox.new({x1}, {y1}, {x2}, {y2}))",
              "  $nanomuck_mark.line_width = 3",
              FOCUS_TIMER]
    return "\n".join(lines)


# Three looks in a row that find the place end it, so it does not hold the picture against a person.
FOCUS_TIMER = """\
  $nanomuck_timer = RBA::QTimer.new(mw)
  $nanomuck_timer.interval = 300
  looks = 0
  still = 0
  $nanomuck_timer.timeout do
    begin
      looks += 1
      shown = view.box
      there = shown.contains?(place.center) &&
              (shown.width < 1.1 * place.width || shown.height < 1.1 * place.height)
      still = there ? still + 1 : 0
      view.zoom_box(place) unless there
      if still == 3 || looks == 20
        $nanomuck_timer.stop
        puts "NanoMuck: the picture shows #{view.box}, the place is in #{place}"
        $stdout.flush
      end
    rescue => error
      $nanomuck_timer.stop
      puts "NanoMuck: the place could not be shown again: #{error.message}"
    end
  end
  $nanomuck_timer.start
rescue StandardError => error
  puts "NanoMuck: the place could not be marked: #{error.message}"
end
"""
