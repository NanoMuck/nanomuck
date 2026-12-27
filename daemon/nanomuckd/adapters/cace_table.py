"""Every value that CACE measured, with its limit and with the case in which it was worst.

The verdicts come from CACE's own table (summary.md), but its Pass also stands beside a value that
it did not compare (``_judged``). It does not say in which case a value was measured, and it writes
three places, so a small number can be 0.000 there. The numbers come from
the folders of the cases, ``parameters/<parameter>/run_<number>/``, which hold the conditions and
one line of plain numbers.
"""

from __future__ import annotations

import contextlib
import math
import re
import statistics
from pathlib import Path

import yaml

from nanomuckd import pdks

SUMMARY = "summary.md"  # CACE's table: each limit, the worst value, Pass or Fail
CASES = "cases.json"  # what ``case_table`` gives, for the window
CASE_FILES = {".yaml", ".data", ".spice"}  # the conditions, the values and the circuit
CORNERS = {"tt": "typical", "ss": "slow", "ff": "fast"}
MIXED = {"n": "fast n / slow p", "p": "slow n / fast p"}  # by the transistor that is fast
PREFIXES = {"f": 1e15, "p": 1e12, "n": 1e9, "u": 1e6, "m": 1e3, "": 1.0, "k": 1e-3, "M": 1e-6,
            "G": 1e-9}
# Why a value is neither inside nor outside, although CACE says Pass.
LOOSE = "the data sheet sets fail: false"
TARGET_ONLY = ("CACE did not compare the typical target. Give the value a minimum and a maximum in "
               "the data sheet")
OVER = "CACE says Pass, but a case is outside"
GONE = "CACE says Pass, but {} of {} {} gave no value"
NO_NUMBER = "CACE says Pass, but gives no number"
UNSAID = "CACE says Pass. The data sheet does not say if CACE compared the value"
AIM = {True: "CACE compared {} with the typical target",
       False: "CACE's number for the typical target: {}, not compared",
       None: "CACE's number for the typical target: {}"}
# How CACE makes one number of all cases, by its own words in the data sheet, and what it takes
# without such a word.
MADE = {"minimum": min, "maximum": max, "average": statistics.mean, "median": statistics.median}
USUAL = {"minimum": "minimum", "typical": "median", "maximum": "maximum"}


def number(text: str) -> tuple[float, str] | None:
    found = re.fullmatch(r"([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(\S*)", text, re.I)
    return (float(found[1]), found[2]) if found and math.isfinite(float(found[1])) else None


def outside(limit: str, value: str, highest: bool) -> bool:
    """Whether the value misses this limit; also when the two cannot be compared."""
    if not limit or limit == "any":
        return False
    asked, measured = number(limit), number(value)
    if asked is None or measured is None or asked[1] != measured[1]:
        return True
    return measured[0] > asked[0] if highest else measured[0] < asked[0]


def summary_rows(run_dir: Path) -> list[list[str]]:
    """The rows of CACE's table: parameter, tool, result, limit and value at least, typical, at
    most, and the verdict."""
    table = max(run_dir.glob(f"*/{SUMMARY}"), default=None)
    if table is None:
        return []
    rows = [[cell.replace("\u200b", "").strip() for cell in line.strip().strip("|").split("|")]
            for line in table.read_text(encoding="utf-8").splitlines() if line.startswith("|")]
    return [row for row in rows if len(row) == 10 and row[-1] != "Status" and row[0][:1] != ":"]


def _inside(owner: object, *names: object) -> dict:
    """What a data sheet has at this place; empty when that is no mapping."""
    for name in names:
        owner = owner.get(name) if isinstance(owner, dict) else None
    return owner if isinstance(owner, dict) else {}


def _mapping(path: Path) -> dict:
    with contextlib.suppress(OSError, ValueError, yaml.YAMLError):
        return _inside({"file": yaml.safe_load(path.read_text(encoding="utf-8"))}, "file")
    return {}  # the table stands without what this file says


def _same(one: object, other: object) -> bool:
    try:
        return math.isclose(float(str(one)), float(str(other)), rel_tol=1e-9)
    except ValueError:
        return str(one) == str(other)


def _text(value: float, unit: str) -> str:
    """As CACE writes it: three places with a unit. A small value keeps the digits that count."""
    digits = "3g" if 0 < abs(value) < 0.1 else "3f" if unit else "10g"
    return f"{value:.{digits}} {unit}".strip()


def _side(value: float, limit: float) -> float:
    return 0.0 if math.isclose(value, limit, rel_tol=1e-9) else math.copysign(1.0, value - limit)


def _measured(value: float, unit: str, limits: list[float]) -> str:
    """The number of a case. CACE rounds only a value with a unit. It gets more than three places
    when they would put it at a limit, or on its other side."""
    written = [_text(value, unit)] if unit else []
    written += [f"{value:.{digits}g} {unit}".strip() for digits in (10, 17)]
    return next((text for text in written if all(
        _side(float(text.split()[0]), limit) == _side(value, limit) for limit in limits)),
        written[0])


def corner_words(pdk: object, corner: object) -> str:
    """"slow transistors (ss)". Which transistor is fast in sf and fs depends on the kit."""
    kit = pdks.node(str(pdk))
    fast = kit.analog.fast_transistor.get(str(corner)) if kit and kit.analog else None
    words = MIXED[fast] if fast else CORNERS.get(str(corner))
    return f"{words} transistors ({corner})" if words else f"corner {corner}"


class _Cases:
    """The cases of one parameter: the conditions of each, and one number for each column."""

    def __init__(self, folder: Path, columns: int, sheet: dict, parameter: dict) -> None:
        self.folders = sorted(folder.glob("run_*"))
        self.given = [_mapping(case / "conditions.yaml") for case in self.folders]
        written = [self._written(case) for case in self.folders]
        self.numbers = [self._numbers(words, columns) for words in written]
        # With "collate" the numbers stand one folder deeper, where they are not read.
        self.empty = [not words and (words is not None or not any(case.glob("*/**/*.data")))
                      for case, words in zip(self.folders, written, strict=True)]
        self.wrote = any(words is not None for words in written)  # in a file that is read here
        # "N" is CACE's own count of the cases. What is the same in all of them says nothing.
        self.varied = [name for name in dict.fromkeys(name for case in self.given for name in case)
                       if name != "N" and len({str(case.get(name)) for case in self.given}) > 1]
        about = _inside(sheet, "default_conditions"), _inside(parameter, "conditions")
        self.usual = {name: value for part in about for name in part
                      if (value := _inside(part, name).get("typical")) is not None}
        power = {str(name).lower() for name in _inside(sheet, "pins")
                 if _inside(sheet, "pins", name).get("type") == "power"}
        self.supplies = [name for name in self.varied if str(name).lower() in power and all(
            _inside(part, name).get("unit", "V") == "V" for part in about)]

    @staticmethod
    def _written(case: Path) -> list[str] | None:
        """What a case wrote; None when it left no such file."""
        with contextlib.suppress(OSError, StopIteration, ValueError):
            return next(case.glob("*.data")).read_text(encoding="utf-8").split()
        return None

    @staticmethod
    def _numbers(words: list[str] | None, columns: int) -> list[float]:
        """Empty for a case that stopped, and for one with curves or several rows of values."""
        with contextlib.suppress(ValueError):
            if words and len(words) == columns:
                return [float(word) for word in words]
        return []

    def gone(self, at: int | None) -> int:
        """How many cases gave no value for this column. A curve is one."""
        return sum(empty or bool(at is not None and found and not math.isfinite(found[at]))
                   for empty, found in zip(self.empty, self.numbers, strict=True))

    def column(self, at: int | None) -> list[float | None]:
        """The numbers of one column; None for a value that the files of the cases do not have."""
        return [found[at] if at is not None and found and math.isfinite(found[at]) else None
                for found in self.numbers]

    def typical(self) -> int | None:
        """The one case with the typical conditions of the data sheet."""
        if not self.usual or any(name not in self.usual for name in self.varied):
            return None
        found = [at for at, given in enumerate(self.given) if all(
            _same(given[name], value) for name, value in self.usual.items() if name in given)]
        return found[0] if len(found) == 1 else None

    def _words(self, name: str, given: dict) -> str:
        """A condition for a person. The name of the data sheet stays when it says no more."""
        value = given.get(name)
        if str(name).lower() == "corner":
            return corner_words(given.get("PDK"), value)
        if str(name).lower() == "temperature":
            return f"{value} \u00b0C"
        if name in self.supplies:
            return f"{'supply' if len(self.supplies) == 1 else name} {value} V"
        return f"{name} {value}"

    def listed(self, run_dir: Path) -> list[dict]:
        return [{
            "at": ", ".join(self._words(name, given) for name in self.varied),
            "given": ", ".join(f"{name} {given.get(name)}" for name in self.varied),
            "folder": folder.relative_to(run_dir).as_posix(),
            "files": sorted(path.name for path in folder.iterdir()
                            if path.suffix.lower() in CASE_FILES),
        } for folder, given in zip(self.folders, self.given, strict=True)]


def _scale(shown: list[tuple[str, float]], unit: str) -> float | None:
    """What a number of a case is multiplied with to get the one of CACE's table: 1e9 for ns, 100
    for %. ``shown``: values of that table, each with the number that it should come from. None when
    they do not fit: then CACE did not take the value of one case, but for example a mean."""
    said = [(read[0], text.removesuffix(read[1]).strip(), raw) for text, raw in shown
            if (read := number(text))]
    scale = next((10.0 ** round(math.log10(value / raw)) for value, _, raw in said
                  if value * raw > 0), None)
    if scale is None:  # every value is 0, or CACE has none
        known = re.fullmatch(r"([fpnumkMG]?)(?:V|A|s|Hz|F|H|W|[Oo]hms?)", unit)
        scale = PREFIXES[known[1]] if known else {
            "%": 100.0, "dB": 1.0, "deg": 1.0, "": 1.0}.get(unit)
    if scale is None:
        return None
    for value, digits, raw in said:
        mantissa, _, power = digits.lower().partition("e")
        last = 10.0 ** (int(power or 0) - len(mantissa.partition(".")[2]))  # its last digit
        if abs(value - raw * scale) > 0.51 * last:
            return None
    return scale


def _made(text: str, raw: list[float | None], how: str, unit: str, limits: list[float]) -> str:
    """A number that CACE made of all cases, with the digits that its three places do not show. It
    stays as CACE wrote it when the numbers of the cases do not lead to it."""
    if not (unit and raw) or None in raw or how not in MADE or (
            number(text) or (0, ""))[1] != unit:
        return text
    value = MADE[how](raw)
    scale = _scale([(text, value)], unit)
    return text if scale is None else _measured(value * scale, unit, limits)


def _limit(least: str, target: str, most: str) -> str:
    ends = [(number(least) or (0, ""))[1], (number(most) or (0, ""))[1]]
    if least and most and ends[0] == ends[1]:
        said = [f"{least.removesuffix(ends[0]).strip()} to {most}"]
    else:
        said = [f"at {word} {end}" for word, end in (("least", least), ("most", most)) if end]
    return ", ".join([*said, *([f"typical {target}"] if target else [])])


def _compared(spec: dict, end: str) -> bool | None:
    """Whether CACE compares this end of a value. Its "fail" is true by default for a minimum and a
    maximum, and false for a typical target. None: the sheet does not show it."""
    said = spec[end].get("fail", end != "typical") if isinstance(spec.get(end), dict) else None
    return said if isinstance(said, bool) else None


def _judged(row: list[str], spec: dict, found: list[dict], gone: int) -> tuple[str, str | None]:
    """The result for the window, and why it is no better. CACE says Pass also for a value that it
    did not compare: "inside" is only one that it compared, or whose numbers show it."""
    if not row[9].startswith("Pass"):
        return ("outside" if row[9].startswith("Fail") else "none"), None
    # Where a limit stands in the row, with its number behind it. A target is no limit beside one.
    places = {"minimum": 3, "maximum": 7} if {row[3], row[7]} - {"", "any"} else {"typical": 5}
    asked = {name: at for name, at in places.items() if row[at] not in ("", "any")}
    if not asked:
        return "unlimited", None
    compared = [_compared(spec, name) for name in asked]
    over = any(one["outside"] for one in found)
    if "typical" in asked and False in compared:
        return "unchecked", TARGET_ONLY
    if False in compared and (over or not found or not all(one["room"] for one in found)):
        return "unchecked", LOOSE
    if over:
        return "unclear", OVER
    if gone:
        return "unclear", GONE.format(gone, len(found), "case" if len(found) == 1 else "cases")
    if not all(row[at + 1] for at in asked.values()):
        return "unclear", NO_NUMBER
    if None in compared and ("typical" in asked or outside(row[3], row[4], False)
                             or outside(row[7], row[8], True)):
        return "unclear", UNSAID
    return "inside", None


def _value(row: list[str], spec: dict, cases: _Cases | None, at: int | None, first: int) -> dict:
    """One value of the data sheet: what CACE says of it, and its cases, the worst one first.
    ``at``: its column in the files of the cases, None when a script made it from them."""
    least, target, most = ("" if limit == "any" else limit for limit in (row[3], row[5], row[7]))
    low, middle, high = row[4], row[6], row[8]
    bounds = [number(least), number(most)]
    read = [one for one in (number(low), number(high), *bounds, number(target)) if one]
    own = str(spec.get("unit") or "")
    unit = next((one[1] for one in read if one[1]), "" if read else own)
    raw = cases.column(at) if cases else []
    known = [one for one in raw if one is not None]
    # A mean of several cases is no value of one, also when its three places fit to all of them.
    how = {end: str(_inside(spec, end).get("calculation", usual)) for end, usual in USUAL.items()}
    mean = len(raw) > 1 and any(how[end] != end for end in ("minimum", "maximum"))
    scale = _scale([(text, end) for text, end in ((low, min(known)), (high, max(known))) if text],
                   unit or own) if known and not mean else None
    limits = [one[0] for one in (*bounds, number(target)) if one and one[1] in (unit, "")]
    order: list[tuple[bool, float]] = []
    found = []
    for case, one in enumerate(raw):
        value = one * scale if one is not None and scale is not None else None
        room = min(((0.0 if math.isclose(value, bound[0], rel_tol=1e-9)
                     else sign * (value - bound[0]), word) for bound, sign, word in zip(
            bounds, (1, -1), ("under", "over"), strict=True) if bound and bound[1] in (unit, "")),
            default=None) if value is not None else None
        said = None
        if room:
            size = _text(abs(room[0]), unit)
            said = (f"{size} to spare" if room[0] > 0 else f"{size} {room[1]} the limit"
                    if room[0] else "exactly at the limit")
        found.append({"case": first + case, "room": said, "outside": bool(room and room[0] < 0),
                      "value": None if value is None else _measured(value, unit, limits)})
        order.append((value is not None, room[0] if room else -(value or 0)))
    ended = row[9].startswith(("Pass", "Fail"))
    # A run without any .data file has its values in files that are not read here.
    gone = cases.gone(at) if cases and (cases.wrote or not ended) else 0
    verdict, why = _judged(row, spec, found, gone)
    typical = None
    if cases and scale is not None:
        if ended:  # CACE has three places, and that can be 0.000 A
            low, high = (_measured(end * scale, unit, limits) for end in (min(known), max(known)))
        usual = cases.typical()
        if usual is not None and raw[usual] is not None:
            typical = _measured(raw[usual] * scale, unit, limits)
    elif mean:
        low, high = (_made(text, raw, how[end], unit, limits)
                     for text, end in ((low, "minimum"), (high, "maximum")))
    compared = _compared(spec, "typical") if ended else None
    aim = AIM[compared].format(
        _made(middle, raw, how["typical"], unit, limits)) if target and middle else None
    return {"name": row[0], "limit": _limit(least, target, most) or None, "lowest": low or None,
            "typical": typical, "highest": high or None, "verdict": verdict, "why": why,
            "aim": aim, "gone": gone,
            "cases": [found[case] for case in sorted(range(len(found)), key=order.__getitem__)]}


def case_table(run_dir: Path, datasheet: Path) -> dict | None:
    """``values``: one entry for each row of ``summary_rows``. ``cases``: what they point to. None
    for a run without CACE's table."""
    rows = summary_rows(run_dir)
    if not rows:
        return None
    sheet = _mapping(datasheet)
    folders = {path.name: path for path in run_dir.glob("*/parameters/*") if path.is_dir()}
    read: dict[object, tuple[int, _Cases]] = {}
    listed: list[dict] = []
    values, taken = [], set()
    for row in rows:
        places = []
        for title, parameter in _inside(sheet, "parameters").items():
            tool = _inside(parameter, "tool") or _inside(parameter, "simulate")  # older sheets
            tool = _inside(tool, "ngspice") if title in folders else {}
            columns = tool["variables"] if isinstance(tool.get("variables"), list) else []
            # A value that a script makes is no column, but it comes from the same cases. One of
            # another tool, such as a rule check, has none.
            if (title, row[2]) not in taken and (
                    row[2] in columns or row[2] in _inside(parameter, "spec")):
                spec = _inside(parameter, "spec", row[2])
                # The row has the name of the value, or else that of its parameter, or else its key.
                name = spec.get("display", _inside(parameter).get("display", title))
                places.append((name == row[0], bool(tool), title, columns, spec))
        _, simulated, title, columns, spec = max(
            places, key=lambda place: place[:2], default=(False, False, None, [], {}))
        taken.add((title, row[2]))
        if not simulated:
            values.append(_value(row, spec, None, None, 0))
            continue
        if title not in read:
            read[title] = len(listed), _Cases(folders[title], len(columns), sheet,
                                              _inside(sheet, "parameters", title))
            listed += read[title][1].listed(run_dir)
        first, cases = read[title]
        at = columns.index(row[2]) if row[2] in columns else None
        values.append(_value(row, spec, cases, at, first))
    return {"cases": listed, "values": values}
