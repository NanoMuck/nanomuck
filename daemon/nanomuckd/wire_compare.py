"""The overloaded wires of a build beside those of the build before it.

A repair can change little, and the numbers of pins hide it: 94 pins and 93 pins can be the same
wires. Which wire is which is certain only while both builds started from the same gates, because
the synthesis numbers its wires anew (_3104_). Otherwise the kind of the driving cell and the
registers decide, and the answer says that it is likely and not certain.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

from nanomuckd import wire_load, wire_report
from nanomuckd.build_evidence import _latest_step, _read_json, judge_corners
from nanomuckd.timing_check import corner_slacks, corner_words

SAME_CHIP = ("DESIGN_NAME", "PDK", "STD_CELL_LIBRARY")
OWN = {"meta", "DESIGN_DIR"}                       # of every run its own
MAX_LISTED = 20
MORE = 1.1         # a worst value that grew or fell by less is no change
MANY = 1.25        # the same for the number of wires, and of pins on wires without a name
FEW = 5            # fewer such pins can all be on one wire: both numbers are said, no more
KINDS = (("max_slew", "edge", "too slow"), ("max_cap", "load", "too big"))
_SYNTHESIS = re.compile(r"_\d+_")                  # a number that the synthesis gave
_REPAIR = re.compile(r"RUN_POST_(?:GPL|GRT)_DESIGN_REPAIR|RUN_POST_(?:CTS|GRT)_RESIZER_TIMING|"
                     r"(?:GRT_)?DESIGN_REPAIR_\w+|(?:PL|GRT)_RESIZER_\w+")


def beside(run: Path, before: Path, wires: list[dict], earlier: list[dict], *,
           unknown: Mapping[str, int], unknown_before: Mapping[str, int],
           lost: Mapping[str, str] | None = None) -> dict[str, Any]:
    """Both run folders of LibreLane with their lists of wires (wire_report.of_run). ``rows``: for
    each wire of ``run``, in its order, ``state`` and the wire before. ``unknown``: for each check
    the pins over its limit whose wires the netlist does not name, as at a memory block. They cannot
    be compared one by one, but while there are any, nothing is called solved. ``lost``: the other
    checks that passed before and do not now, with their names: then nothing helped."""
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
    late = _late_now(run, before)
    failing = "".join(late.values()) + _lost(
        [name for check, name in (lost or {}).items() if check not in late])
    return {"said": _said(counts, wires, earlier, settings, files, limit, sure,
                          (unknown_before, unknown), bool(failing)) + failing, **counts,
            "unknown": sum(unknown_before.values()),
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


def _metrics(run: Path) -> dict:
    step = _latest_step(run, "openroad-stapostpnr")
    metrics = _read_json(step / "state_out.json").get("metrics") if step else None
    return metrics if isinstance(metrics, dict) else {}


def worst_slack(run: Path) -> dict | None:
    """The slowest path of all cases after the layout. None: not recorded."""
    slacks = corner_slacks(_metrics(run))["setup"]
    if not slacks:
        return None
    corner, value = min(slacks.items(), key=lambda item: item[1])
    return {"value": round(value, 3) or value, "corner": corner}   # -0.0003 is not in time


def _late_now(run: Path, before: Path) -> dict[str, str]:
    """The checks of the times that were good before and are not now, each with its sentence: the
    worst case of all, or else the cases that this build is judged by. Of the others, the slow ones
    are often late in both builds."""
    said = {}
    for kind in ("setup", "hold"):
        then, now = (judge_corners(_metrics(folder), _read_json(folder / "resolved.json"), kind)
                     for folder in (before, run))
        both = then.timed.keys() & now.timed.keys()   # else a case would stand beside another one
        for cases in (both, both & now.judged.keys()):
            old, new = ({case: of.timed[case] for case in cases} for of in (then, now))
            if cases and min(old.values()) >= 0 > min(new.values()):
                corner, slack = min(new.items(), key=lambda item: item[1])
                where = ("" if cases == then.timed.keys() == now.timed.keys()
                         else "In the typical case " if corner_words(corner).startswith("typical")
                         else "In the cases that both builds timed, " if cases == both
                         else "In the cases that a build is judged by and that both builds timed, ")
                much = f"{-slack:.2f} ns" if slack <= -0.01 else "under 0.01 ns"
                words = where + (
                    f"the slowest path was in time before and is {much} too late now."
                    if kind == "setup" else
                    f"no path was too early before, and now the worst one is {much} too early.")
                said[kind] = f" {words[0].upper()}{words[1:]}"
                break
    return said


def _lost(names: list[str]) -> str:
    if len(names) < 2:
        return "".join(f" {name} passed before and does not now." for name in names)
    return f" {', '.join(names[:-1])} and {names[-1]} passed before and do not now."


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
        _REPAIR.fullmatch(item["name"]) and _does_more(item) for item in settings or [])


def _does_more(item: dict) -> bool:
    """A repair with a smaller margin leaves more, and that is no harm that it did."""
    if item["after"] in (None, "False"):
        return False
    try:
        now, then = float(item["after"]), float(item["before"])
    except (TypeError, ValueError):
        return True     # a switch, or a number that the build before did not have
    if item["name"].endswith("_WIRE_LENGTH"):   # the longest wire that is left alone, 0: any
        return 0 < now and (now < then or not then)
    return now > then


def _said(counts: dict[str, int], wires: list[dict], earlier: list[dict],
          settings: list[dict] | None, files: list[dict] | None, limit: dict | None,
          sure: bool, unnamed: tuple[Mapping[str, int], Mapping[str, int]], failing: bool) -> str:
    """Whatever decides the first words is said behind them, too. ``failing``: a check that has
    nothing to do with the wires passed before and does not now."""
    old, still, new = counts["old"], counts["still"], counts["new"]
    then, now = (sum(pins.values()) for pins in unnamed)
    fresh = {check: said for check, *words in KINDS
             if (said := _new_fault(check, *words, wires, earlier, unnamed))}
    was_good = "".join(said for check, said in fresh.items() if not unnamed[0].get(check))
    slow = all("max_slew" in wire["worst"] for wire in [*wires, *earlier])
    over = "too slow" if slow else "over a limit"
    if not old and not new:
        if now:
            return (f"The netlist names no wire that is over a limit, but {_unnamed(now)} over it. "
                    f"The build before had {then or 'no'} such pin{'s' * (then > 1)}."
                    + was_good * bool(then))
        if then:
            return ("No wire inside the chip is over a limit any more. In the build before, "
                    f"{_unnamed(then, was=True)} over it.")
        return "No wire inside the chip is over a limit, in this build and in the one before."
    if not old and then:
        return ("In the build before, the netlist named no wire over a limit, but "
                f"{_unnamed(then, was=True)} over it. Now {new} wire{'s are' if new > 1 else ' is'}"
                f" {over}.{was_good}")
    if not old:
        return (f"The build before had no wire over a limit. Now {_are(new)} {over}."
                + (fresh.get("max_cap", "") if slow else ""))
    if limit:
        return (f"The limit is not the same: {limit['after']:.3g} ns now, {limit['before']:.3g} ns "
                f"before. So the numbers of wires cannot be compared: {len(wires)} now, "
                f"{old} before.{was_good}")
    of_old = (f"all {old} wires are" if still == old > 1 else "the wire is" if still == old
              else f"{still} of {old} wires {'is' if still == 1 else 'are'}")
    if still:
        result = f"{of_old} still {over}"
    else:
        result = (f"none of the {old} wires is {over} any more" if old > 1
                  else f"the wire is not {over} any more")
    better, worse, moved = _worst_moved(wires, earlier, unnamed, fresh)
    better = better or (still + new) * MANY < old or now * MANY < then and then - now >= FEW
    worse = worse or failing or still + new > MANY * old or now > MANY * then and now - then >= FEW
    # When there were none, a sentence about a new fault can have the same pins already.
    told = not then and all(check in fresh and not _over(wires, check)
                            for check, pins in unnamed[1].items() if pins)
    pins_moved = not told and (now > then or now * MANY < then)
    if new:
        result += f", {'and' if still else 'but'} {_others(new)}"
    elif now and not still and not told:
        result += f", but {_unnamed(now)} over a limit"
        result += f" ({then or 'none'} before)" if pins_moved else ""
    if pins_moved and (still or new):
        moved += (f" Pins over a limit on wires without a name: {then or 'none'} before, "
                  f"{now or 'none'} now.")
    if settings == [] and files == []:
        lead = "Nothing was changed since the build before: "
    elif not _by_repair(settings, files):
        lead = "Since the build before: "
    elif worse and not better:
        lead = "The repair made it worse: "
    elif worse or now > then or better and still + new > old:   # no one word says both
        lead = "Since the build before: "
    elif not still and not new and not now:
        lead = "The repair solved it: "
    else:
        lead = "The repair helped: " if better else "The repair changed little: "
    return f"{lead}{result}.{moved}" + (
        "" if sure else " Which wire is which is likely, not certain: the names of wires can "
                        "change from build to build.")


def _unnamed(count: int, was: bool = False) -> str:
    return (f"{count} pins on wires without a name {'were' if was else 'are'}" if count > 1
            else f"1 pin on a wire without a name {'was' if was else 'is'}")


def _are(count: int) -> str:
    return f"{count} {'is' if count == 1 else 'are'}"


def _others(count: int) -> str:
    return f"{count} other{'s are' if count > 1 else ' is'} now"


def _new_fault(check: str, what: str, fault: str, wires: list[dict], earlier: list[dict],
               unnamed: tuple[Mapping[str, int], Mapping[str, int]]) -> str:
    """That this check has wires over its limit and had none before, however little they are over
    it. Empty: it is not so. The pins of the pads are in no list, so only the inside is meant."""
    now, then = _over(wires, check), _over(earlier, check)
    had, left = (pins.get(check, 0) for pins in unnamed)
    if then or not now and (had or not left):
        return ""
    return f" Before, no {what}{_named(had)} inside the chip was {fault}. Now " + (
        f"the worst one{_named(left)} is {_times(now)}." if now
        else f"{_unnamed(left)} over the limit.")


def _worst_moved(wires: list[dict], earlier: list[dict],
                 unnamed: tuple[Mapping[str, int], Mapping[str, int]],
                 fresh: Mapping[str, str]) -> tuple[bool, bool, str]:
    """Whether the worst edge or the worst load is clearly nearer to its limit than before, whether
    one is clearly further from it, and the sentence that says so: the number of wires does not.
    ``fresh``: the sentences about the checks that were good before: such a fault is always worse.
    """
    better, worse, said = False, bool(fresh), ""
    for check, what, fault in KINDS:
        now, then = _over(wires, check), _over(earlier, check)
        if check in fresh or not then:
            said += fresh.get(check, "")
            continue
        had, left = (pins.get(check, 0) for pins in unnamed)
        if not now:
            better = better or then > MORE
            said += f" No {what}{_named(left)} inside the chip is {fault} any more." * bool(wires)
        elif now > MORE * then or then > MORE * now:
            better, worse = better or then > now, worse or now > then
            # The edges have one limit. Each cell has its own for the load.
            first, last = (_worst(rows, check)["value"] for rows in (earlier, wires))
            both = "1.00" not in (f"{then:.2f}", f"{now:.2f}")
            said += f" The worst {what}{_named(had or left)} went from " + (
                f"{first:.3g} to {last:.3g} ns."
                if check == "max_slew" and (last > first) == (now > then)
                else f"{then:.2f} to {now:.2f} times its limit." if both
                else f"{_times(then)} to {_times(now)}.")
    return better, worse, said


def _named(others: int) -> str:
    """``others``: there are pins over this limit, too, whose wires the netlist does not name."""
    return " on a wire with a name" if others else ""


def _times(over: float) -> str:
    """1.003 is over the limit, and "1.00 times its limit" does not say so."""
    return ("just over its limit" if f"{over:.2f}" == "1.00" else f"{over:.2f} times its limit")


def _over(wires: Iterable[dict], check: str) -> float:
    """The worst value of one check as a multiple of its limit. 0: there is none."""
    return max((wire["worst"][check]["value"] / wire["worst"][check]["limit"] for wire in wires
                if check in wire["worst"] and wire["worst"][check]["limit"] > 0), default=0.0)


def previous(run: Path, candidates: Iterable[tuple[dict, Path]]) -> tuple[dict, Path, dict] | None:
    """The newest of ``candidates`` (newest first) of the same chip whose wires can be read."""
    for job, before in candidates:
        if same_chip(run, before) and (found := wire_report.of_run(before))["state"] == "read":
            return job, before, found
    return None
