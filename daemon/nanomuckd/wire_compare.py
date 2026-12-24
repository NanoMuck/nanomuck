"""The overloaded wires of a build beside those of the build before it.

A repair can change little, and the numbers of pins hide it: 94 pins and 93 pins can be the same
wires. Which wire is which is certain only while both builds started from the same gates, because
the synthesis numbers its wires anew (_3104_). Otherwise the kind of the driving cell and the
registers decide, and the answer says that it is likely and not certain.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from nanomuckd import wire_load, wire_report
from nanomuckd.build_evidence import _latest_step, _read_json
from nanomuckd.timing_check import corner_slacks

SAME_CHIP = ("DESIGN_NAME", "PDK", "STD_CELL_LIBRARY")
OWN = {"meta", "DESIGN_DIR"}                       # of every run its own
MAX_LISTED = 20
_SYNTHESIS = re.compile(r"_\d+_")                  # a number that the synthesis gave
_REPAIR = re.compile(r"RUN_POST_(?:GPL|GRT)_DESIGN_REPAIR|RUN_POST_(?:CTS|GRT)_RESIZER_TIMING|"
                     r"(?:GRT_)?DESIGN_REPAIR_\w+|(?:PL|GRT)_RESIZER_\w+")


def beside(run: Path, before: Path, wires: list[dict], earlier: list[dict], *, unknown: int,
           unknown_before: int) -> dict[str, Any]:
    """Both run folders of LibreLane with their lists of wires (wire_report.of_run). ``rows``: for
    each wire of ``run``, in its order, ``state`` and the wire before. ``unknown``: the pins over a
    limit whose wires the netlist does not name, as at a memory block. They cannot be compared one
    by one, but while there are any, nothing is called solved."""
    same_gates = _same_gates(run, before)
    pairs = match(wires, earlier, same_gates)
    still = {id(old) for old, _ in pairs.values()}
    gone = [old for old in earlier if id(old) not in still]
    settings, files = changed_settings(run, before), changed_files(run, before)
    limit = _limit_changed(wires, earlier)
    rows = [{"state": "before" if at in pairs else "new", "sure": pairs[at][1] if at in pairs
             else same_gates, "before": pairs[at][0] if at in pairs else None}
            for at in range(len(wires))]
    counts = {"old": len(earlier), "still": len(still), "gone": len(gone),
              "new": sum(row["state"] == "new" for row in rows)}
    sure = all(row["sure"] for row in rows) if wires and earlier else True
    return {"said": _said(counts, wires, earlier, settings, files, limit, sure,
                          (unknown_before, unknown)), **counts, "unknown": unknown_before,
            "sure": sure, "rows": rows, "goneWires": gone, "limit": limit, "sameGates": same_gates,
            "worst": {check: {"before": _worst(earlier, check), "after": _worst(wires, check)}
                      for check in ("max_slew", "max_cap")},
            "slack": {"before": worst_slack(before), "after": worst_slack(run)},
            "settings": settings and settings[:MAX_LISTED], "files": files and files[:MAX_LISTED],
            "more": max(0, len(settings or []) - MAX_LISTED) + max(
                0, len(files or []) - MAX_LISTED)}


def same_chip(run: Path, before: Path) -> bool:
    now, then = _read_json(run / "resolved.json"), _read_json(before / "resolved.json")
    return bool(now.get("DESIGN_NAME")) and all(now.get(key) == then.get(key) for key in SAME_CHIP)


def _same_gates(run: Path, before: Path) -> bool:
    """Whether both builds began with the very same netlist from the synthesis."""
    found = []
    for folder in (run, before):
        step = _latest_step(folder, "yosys-synthesis")
        files = sorted(step.glob("*.nl.v")) if step else []
        if len(files) != 1:
            return False
        found.append(files[0])
    return _same_file(*found)


def _same_file(one: Path, other: Path) -> bool:
    try:
        size = one.stat().st_size
        return size == other.stat().st_size and size <= wire_load.MAX_NETLIST_BYTES and (
            one.read_bytes() == other.read_bytes())
    except OSError:
        return False


def _gate(wire: dict) -> str:
    """The driving cell without its size, which a repair changes: nor2_2 and nor2_8 are nor2."""
    return re.sub(r"_?\d+$|x[\dp]+(?:_\w+)?$", "", wire_load.cell_words(wire["cell"]))


def match(wires: list[dict], earlier: list[dict],
          same_gates: bool) -> dict[int, tuple[dict, bool]]:
    """Place in ``wires`` -> (the same wire in the earlier build, whether that is certain)."""
    pairs: dict[int, tuple[dict, bool]] = {}
    by_name = {old["net"]: old for old in earlier}
    behind = {old["root"]: old for old in reversed(earlier) if old.get("root")}
    for at, wire in enumerate(wires):
        # A buffer of a repair divides a wire: the part behind it still belongs to the old wire.
        for name in filter(None, (wire["net"], wire.get("root"))):
            made = wire_load.is_made(name)
            certain = not made or (same_gates and _SYNTHESIS.fullmatch(name) is not None)
            if certain and (old := by_name.get(name) or behind.get(name)):
                pairs[at] = (old, True)
                break
    if same_gates:
        return pairs | _likely(wires, earlier, pairs, only_tool_names=True)
    return pairs | _likely(wires, earlier, pairs)


def _likely(wires: list[dict], earlier: list[dict], pairs: dict[int, tuple[dict, bool]],
            only_tool_names: bool = False) -> dict[int, tuple[dict, bool]]:
    """The rest by the kind of the driving cell and the registers. Of several that fit, the ones
    with the nearest number of inputs. ``only_tool_names``: with the same gates a number of the
    synthesis that differs is another wire, and only names like net76 are left to guess."""
    used = {id(old) for old, _ in pairs.values()}
    groups: dict[tuple, list[dict]] = defaultdict(list)

    def open_name(wire: dict) -> bool:
        return not only_tool_names or _SYNTHESIS.fullmatch(wire["net"]) is None

    for old in earlier:
        if id(old) not in used and old["madeFrom"] and wire_load.is_made(old["net"]) and (
                open_name(old)):
            groups[(_gate(old), *old["madeFrom"])].append(old)
    found = {}
    for at, wire in enumerate(wires):
        if at in pairs or not wire_load.is_made(wire["net"]) or not open_name(wire):
            continue
        if group := groups.get((_gate(wire), *wire["madeFrom"])):
            nearest = min(group, key=lambda old: abs(old["loads"] - wire["loads"]))
            group.remove(nearest)
            found[at] = (nearest, False)
    return found


def _worst(wires: list[dict], check: str) -> dict | None:
    return max((wire["worst"][check] for wire in wires if check in wire["worst"]),
               key=lambda worst: worst["value"], default=None)


def _limit_changed(wires: list[dict], earlier: list[dict]) -> dict | None:
    """Another limit for slow edges, from the timing file or the settings. The cells have limits of
    their own that differ by a few parts in a hundred, so only a real step counts."""
    def of(rows: list[dict]) -> float | None:
        limits = sorted(row["worst"]["max_slew"]["limit"] for row in rows
                        if "max_slew" in row["worst"])
        return limits[len(limits) // 2] if limits else None

    now, then = of(wires), of(earlier)
    if not now or not then or abs(now - then) <= 0.1 * max(now, then):
        return None
    return {"before": then, "after": now}


def worst_slack(run: Path) -> dict | None:
    """The slowest path of all cases after the layout. None: not recorded."""
    step = _latest_step(run, "openroad-stapostpnr")
    metrics = _read_json(step / "state_out.json").get("metrics") if step else None
    slacks = corner_slacks(metrics if isinstance(metrics, dict) else {})["setup"]
    if not slacks:
        return None
    corner, value = min(slacks.items(), key=lambda item: item[1])
    return {"value": round(value, 3), "corner": corner}


def changed_settings(run: Path, before: Path) -> list[dict] | None:
    """The settings that differ, from what LibreLane itself used. None: not recorded."""
    now, then = _read_json(run / "resolved.json"), _read_json(before / "resolved.json")
    if not now or not then:
        return None

    def plain(values: dict, key: str) -> str | None:
        """Every run works in a folder of its own: its name is no difference."""
        text = None if values.get(key) is None else str(values[key])
        folder = values.get("DESIGN_DIR")
        return text and text.replace(folder, ".") if isinstance(folder, str) and folder else text

    return [{"name": key, "before": old and old[:200], "after": new and new[:200]}
            for key in sorted((now.keys() | then.keys()) - OWN)
            if (old := plain(then, key)) != (new := plain(now, key))]


def changed_files(run: Path, before: Path) -> list[dict] | None:
    """The files of the project that differ, from the copies that both builds took. None: a build
    has no copy any more."""
    folders = [folder.parents[1] for folder in (run, before)]   # .../design/runs/<run>
    if any(folder.name != "design" for folder in folders):
        return None
    now, then = map(_sources, folders)
    if not now or not then:
        return None
    return [{"path": name, "change": "added" if name not in then else "removed"
             if name not in now else "modified"} for name in sorted(now.keys() | then.keys())
            if name not in now or name not in then or not _same_file(now[name], then[name])]


def _sources(folder: Path) -> dict[str, Path]:
    found = {}
    for top in sorted(folder.iterdir()) if folder.is_dir() else []:
        if top.name in {"runs", "config.json"}:
            continue
        for path in [top] if top.is_file() else sorted(top.rglob("*")):
            if path.is_file():
                found[path.relative_to(folder).as_posix()] = path
    return found


def _by_repair(settings: list[dict] | None, files: list[dict] | None) -> bool:
    """Whether the only difference is a repair that was switched on or set to do more."""
    return bool(settings) and files == [] and all(
        _REPAIR.fullmatch(item["name"]) and item["after"] not in (None, "False")
        for item in settings or [])


def _said(counts: dict[str, int], wires: list[dict], earlier: list[dict],
          settings: list[dict] | None, files: list[dict] | None, limit: dict | None,
          sure: bool, unknown: tuple[int, int]) -> str:
    old, still, new = counts["old"], counts["still"], counts["new"]
    then, now = unknown
    slow = all("max_slew" in wire["worst"] for wire in [*wires, *earlier])
    over = "too slow" if slow else "over a limit"
    if not old and not new:
        if now:
            return (f"The netlist names no wire that is over a limit, but {_unnamed(now)} over it. "
                    f"The build before had {then or 'no'} such pin{'s' * (then > 1)}.")
        if then:
            return ("No wire inside the chip is over a limit any more. In the build before, "
                    f"{_unnamed(then, was=True)} over it.")
        return "No wire inside the chip is over a limit, in this build and in the one before."
    if not old and then:
        return ("In the build before, the netlist named no wire over a limit, but "
                f"{_unnamed(then, was=True)} over it. Now {new} wire{'s are' if new > 1 else ' is'}"
                f" {over}.")
    if not old:
        return (f"The build before had no wire over a limit. Now {_are(new)} {over}.")
    if limit:
        return (f"The limit is not the same: {limit['after']:.3g} ns now, {limit['before']:.3g} ns "
                f"before. So the numbers of wires cannot be compared: {len(wires)} now, "
                f"{old} before.")
    of_old = (f"all {old} wires are" if still == old > 1 else "the wire is" if still == old
              else f"{still} of {old} wires {'is' if still == 1 else 'are'}")
    if still:
        result = f"{of_old} still {over}"
    else:
        result = (f"none of the {old} wires is {over} any more" if old > 1
                  else f"the wire is not {over} any more")
    if new:
        result += f", {'and' if still else 'but'} {_others(new)}"
    elif now and not still:
        result += f", but {_unnamed(now)} over a limit"
    if settings == [] and files == []:
        lead = "Nothing was changed since the build before: "
    elif not _by_repair(settings, files):
        lead = "Since the build before: "
    elif not still and not new:
        lead = ("The repair solved it: " if not now else "The repair helped: " if now <= then
                else "Since the build before: ")
    elif (still + new) * 2 >= old and _excess(wires) * 2 >= _excess(earlier):
        lead = "The repair changed little: "
    else:
        lead = "The repair helped: "
    return f"{lead}{result}." + ("" if sure else " Which wire is which is likely, not certain: the "
                                                 "names of wires can change from build to build.")


def _unnamed(count: int, was: bool = False) -> str:
    return (f"{count} pins on wires without a name {'were' if was else 'are'}" if count > 1
            else f"1 pin on a wire without a name {'was' if was else 'is'}")


def _are(count: int) -> str:
    return f"{count} {'is' if count == 1 else 'are'}"


def _others(count: int) -> str:
    return f"{count} other{'s are' if count > 1 else ' is'} now"


def _excess(wires: Iterable[dict]) -> float:
    """How far the worst wire is above its limit, as a part of the limit."""
    return max((worst["value"] / worst["limit"] - 1 for wire in wires
                for worst in wire["worst"].values() if worst["limit"] > 0), default=0.0)


def previous(run: Path, candidates: Iterable[tuple[dict, Path]]) -> tuple[dict, Path, dict] | None:
    """The newest of ``candidates`` (newest first) of the same chip whose wires can be read."""
    for job, before in candidates:
        if same_chip(run, before) and (found := wire_report.of_run(before))["state"] == "read":
            return job, before, found
    return None
