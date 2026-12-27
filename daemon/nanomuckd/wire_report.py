"""What a saved build says about its overloaded wires (wire_load.py finds them).

A build keeps the list in its run folder. For a build of an older version it is read once from the
reports and the netlist, which are in the same folder, and remembered as long as they do not change.
"""

from __future__ import annotations

import json
import os
import threading
from collections import OrderedDict
from collections.abc import Collection
from functools import lru_cache
from pathlib import Path
from typing import Any

from nanomuckd import wire_load
from nanomuckd.timing_check import corner_words

KEPT, VERSION = "wafersmith-wires.json", 1
MAX_KEPT_BYTES = 20_000_000
# A list in Problems must not wait for the netlist of a very large chip that has no saved list.
QUICK_NETLIST_BYTES = 30_000_000
MAX_REMEMBERED = 8
STRICTER = 0.95      # single cells have limits of their own, a little below that of the library

_lock = threading.Lock()
_remembered: OrderedDict[tuple, dict[str, Any]] = OrderedDict()


def _stamp(run: Path, netlist: Path | None) -> tuple:
    files = [*sorted(run.glob(f"{wire_load.STEP}/*/checks.rpt")), *([netlist] if netlist else [])]
    return (str(run), *((path.name, (seen := path.stat()).st_mtime_ns, seen.st_size)
                        for path in files))


def of_run(run: Path, *, quick: bool = False) -> dict[str, Any]:
    """``state``: "read"; "no_times" when the build has no timing with its real wires; "no_netlist"
    when only the pins are known; "large" when reading was not worth the time (``quick``). Only
    with "read" are there ``wires``, the worst first, and ``unknown``, the pins on none of them."""
    try:
        if saved := _kept(run):
            return saved
        netlist = wire_load.netlist_file(run)
        if not any(run.glob(f"{wire_load.STEP}/*/checks.rpt")):
            return {"state": "no_times"}
        if quick and netlist and netlist.stat().st_size > QUICK_NETLIST_BYTES:
            return {"state": "large"}
        stamp = _stamp(run, netlist)
        with _lock:
            if stamp in _remembered:
                _remembered.move_to_end(stamp)
                return _remembered[stamp]
        answer = _as_dict(wire_load.overloaded(run))
    except (OSError, ValueError, RecursionError):
        return {"state": "no_netlist"}
    with _lock:
        _remembered[stamp] = answer
        while len(_remembered) > MAX_REMEMBERED:
            _remembered.popitem(last=False)
    return answer


def _as_dict(found: wire_load.Overloaded | None) -> dict[str, Any]:
    if found is None:
        return {"state": "no_netlist"}
    return {"state": "read", "version": VERSION, "unknown": found.unknown,
            "wires": [wire.as_dict() for wire in found.wires]}


def _kept(run: Path) -> dict[str, Any] | None:
    path = run / KEPT
    try:
        if path.stat().st_size > MAX_KEPT_BYTES:
            return None
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    good = (isinstance(saved, dict) and saved.get("version") == VERSION
            and saved.get("state") == "read" and isinstance(saved.get("wires"), list)
            and isinstance(saved.get("unknown"), dict)
            and all(_is_number(count) for count in saved["unknown"].values())
            and all(_whole(wire) for wire in saved["wires"]))
    return saved if good else None


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _whole(wire: Any) -> bool:
    """Whether an entry has all that the Overview and the timing page take from it. One that has
    not makes the whole list worth nothing: then the reports are read again."""
    if not isinstance(wire, dict):
        return False
    made_from, worst = wire.get("madeFrom"), wire.get("worst")
    return (all(isinstance(wire.get(key), str) for key in ("net", "driver", "cell"))
            and _is_number(wire.get("loads")) and isinstance(wire.get("root"), str | None)
            and isinstance(made_from, list) and all(isinstance(name, str) for name in made_from)
            and isinstance(worst, dict) and all(
                isinstance(one, dict) and isinstance(one.get("corner"), str)
                and _is_number(one.get("value")) and _is_number(one.get("limit"))
                for one in worst.values()))


@lru_cache(maxsize=1)     # a build asks twice, for the edges and for the load
def _found(run: Path, _stamp: tuple) -> wire_load.Overloaded | None:
    return wire_load.overloaded(run)


def core_words(run: Path, check: str, pins: Collection[str], unit: str) -> str | None:
    """The finding of a build about the ``pins`` of its core, told by wires, and the list kept for
    the window. None: the wires are not known, so the pins have to speak for themselves. Nothing
    that goes wrong here may cost a finished build its result."""
    try:
        found = _found(run, _stamp(run, wire_load.netlist_file(run)))
        said = found and in_words(found, check, pins, unit,
                                  wire_load.library_slew(run) if check == "max_slew" else None)
        if said:
            part = run / f"{KEPT}.part"
            part.write_text(json.dumps(_as_dict(found), indent=1) + "\n", encoding="utf-8")
            os.replace(part, run / KEPT)
        return said or None
    except Exception:  # noqa: BLE001 - see above
        return None


def in_words(found: wire_load.Overloaded, check: str, pins: Collection[str],
             unit: str, library: float | None = None) -> str | None:
    """"93 pins on 6 wires are over the limit. The worst: ...", for the listed ``pins`` only.
    ``library``: what the cell library itself allows. A limit of the build that is stricter leaves
    open how bad the wire is, so both are said."""
    wires = [(wire, on_it) for wire in found.wires
             if (on_it := len(wire.pins.get(check, set()).intersection(pins)))]
    if not wires:
        return None
    count, rest = sum(on_it for _, on_it in wires), len(pins) - sum(n for _, n in wires)
    worst = max((wire for wire, _ in wires),
                key=lambda wire: wire_load.factor(*wire.worst[check][:2]))
    value, limit, corner = worst.worst[check]
    said = (f"{count} pin{'s' * (count != 1)} on {len(wires)} wire{'s' * (len(wires) != 1)} "
            f"{'is' if count == 1 else 'are'} over the limit. The worst: "
            f"{wire_load.sentence(worst)}; {value:.3g} {unit}, and {limit:.3g} {unit} is allowed "
            f"({corner_words(corner)})")
    if library and limit < STRICTER * library:
        said += (f". The cell library allows {library:.3g} {unit} in general, and the worst wire "
                 f"{'is over that too' if value > library else 'keeps that'}")
    if rest:
        said += (f". {rest} more pin{'s are' if rest > 1 else ' is'} over it, and the netlist does "
                 f"not name {'their wires' if rest > 1 else 'its wire'}")
    return said
