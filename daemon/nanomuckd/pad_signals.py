"""What reads the pads of the wafer.space frame in the design.

The frame connects input_PAD[3] to input_in[3] of chip_core, whatever the design calls it. This
reads chip_core as text: a use that it cannot tell apart (an index that is no number, a part of the
module in another file) is never guessed at, and then no pad without another use counts as unused.
A pad for both ways never does: the design can drive it, which is not looked at here."""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

from nanomuckd.design_hierarchy import (
    MODULE,
    index_project,
    module_texts,
    preprocess,
    strip_comments,
)
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService
from nanomuckd.targets import wafer_space

USE = re.compile(r"(?<![\w$.\\])(input_in|bidir_in)\b\s*(?:\[([^\]]*)\])?")
VALUE = re.compile(r"\b([A-Za-z_][\w$]*)\s*(\[[^\]]*\])?\s*(?<![=!<>])(?:<=|=)(?!=)([^;]*);")
CONSTANT = re.compile(r"\b(?:localparam|parameter)\b[^=;,)]*?\b([A-Za-z_]\w*)\s*=\s*([^,;)]+)")
IGNORED = re.compile("unused", re.I)  # the usual name for the wire that takes what nobody needs
DECLARED = re.compile(r"\b(?:wire|reg|logic|bit|tri|integer)\b[^;=]*;")
NAME = re.compile(r"(?<![\w$.\\`'])[A-Za-z_][\w$]*")


def pad_signals(project: ProjectInfo, projects: ProjectService) -> dict[str, list[str]]:
    """Pad -> what takes its value, as "uart_rxd of u_soc", "enable" or "the code of chip_core". An
    empty list, only for a pad that is an input: nothing reads it. A pad that is not here: not
    known, or a pad for both ways that nothing reads."""
    modules, others, _ = index_project(project, projects, "synthesis")
    core = modules.get(wafer_space.CORE)
    if core is None:
        return {}
    try:
        text = (Path(project.root) / core.file).read_text(encoding="utf-8", errors="replace")
    except (OSError, ProjectError):
        return {}
    defines = {*((project.descriptor.get("design") or {}).get("defines") or {}), "SYNTHESIS"}
    inputs, bidir, _analog = wafer_space.PADS[wafer_space.slot_of(project.descriptor)]
    width = {"input_in": inputs, "bidir_in": bidir}
    whole_text = module_texts(text, set(defines)).get(core.name, "")
    body = re.sub(r"\b(?:input|output|inout)\b[^;]*;", " ", whole_text.partition(";")[2])
    known = dict(CONSTANT.findall(whole_text)) | {"NUM_INPUT_PADS": str(inputs),
                                                  "NUM_BIDIR_PADS": str(bidir)}
    takes: dict[tuple[str, int], list[str]] = {}
    unclear = set(width) if _elsewhere(text, defines, core.name, body) else set()
    left = Counter(_key(use) for use in USE.finditer(body))
    read = _read(body)

    def take(value: str, name: str, whole: str, from_zero: bool = True, lost: bool = False) -> None:
        """``name`` gets the value. ``whole`` stands behind it: " of u_soc". ``lost``: it is the
        wire for what nobody needs."""
        for use in USE.finditer(value):
            left[_key(use)] -= 1
            bits = _bits(use[2], width[use[1]], known)
            if bits is None:
                unclear.add(use[1])
                continue
            alone = value.strip() == use[0].strip()
            for bit in () if lost else bits:
                one = f"[{bit - bits[0]}]" if alone and from_zero and len(bits) > 1 else ""
                said = takes.setdefault((use[1], bit), [])
                if (reader := f"{name}{one}{whole}") not in said:
                    said.append(reader)

    for part in core.instances:
        module = modules.get(part.module) or others.get(part.module)
        ranges = {port.name: port.range for port in module.ports} if module else {}
        for port, value in part.connections.items():
            if port == "*":
                for name in width:
                    if name in ranges:
                        take(name, name, f" of {part.name}")
                    elif module is None:
                        unclear.add(name)
                continue
            up = ranges.get(port, "")
            take(value, port, f" of {part.name}", not up or up.replace(" ", "").endswith(":0]"))
        for value in part.positional:
            take(value, part.name, "")
    for name, index, value in VALUE.findall(body):
        if value.count("(") == value.count(")") and not re.search(r",\s*\w+\s*=", value):
            take(value, name + index, "", not index,
                 bool(IGNORED.search(name)) and name not in read)
    for key, times in left.items():
        if times > 0:
            use = USE.fullmatch(key)
            bits = _bits(use[2], width[use[1]], known)
            if bits is None:
                unclear.add(use[1])
            for bit in bits or ():
                takes.setdefault((use[1], bit), []).append(f"the code of {core.name}")
    # A part of the code that another `define would switch on is no reason to call a pad unused.
    off = Counter(map(_key, USE.finditer(strip_comments(text)))) - Counter(
        map(_key, USE.finditer(whole_text)))
    unclear |= {USE.fullmatch(key)[1] for key in off}
    found = {"rst_n_PAD": ["rst_n"]}
    for name, count in width.items():
        for bit in range(count):
            if (name, bit) in takes or name == "input_in" and name not in unclear:
                found[f"{name.removesuffix('_in')}_PAD[{bit}]"] = takes.get((name, bit), [])
    return found


def _elsewhere(text: str, defines: set[str], module: str, body: str) -> bool:
    """Whether a part of the module stands in another file: an `include in it, a macro that neither
    this file nor the project defines, or the `define without which the module is not there."""
    includes: list[int] = []
    active = preprocess(text, set(defines), lambda _file, line: includes.append(line))
    for match in MODULE.finditer(active):
        if match[1] == module:
            end = re.compile(r"\bendmodule\b").search(active, match.end())
            first = active.count("\n", 0, match.start()) + 1
            last = active.count("\n", 0, end.start() if end else None) + 1
            known = {*defines, *re.findall(r"`define\s+(\w+)", strip_comments(text))}
            return (any(first <= line <= last for line in includes)
                    or not known.issuperset(re.findall(r"`([A-Za-z_]\w*)", body)))
    return True


def _read(body: str) -> set[str]:
    """The names that stand anywhere but in their declaration and left of the = that sets them. An
    index there is read: led[place] = 1 needs the value of place."""
    values = VALUE.sub(lambda set_: f" {set_[2] or ''} = {set_[3]};"
                       if set_[3].count("(") == set_[3].count(")") else set_[0], body)
    return set(NAME.findall(DECLARED.sub(" ", values)))


def _key(use: re.Match) -> str:
    return "".join(use[0].split())


def _bits(index: str | None, width: int, known: dict[str, str]) -> range | None:
    """The bits of "", "3", "8:1" or "4 +: 2". None: not told by numbers alone."""
    if index is None:
        return range(width)
    if match := re.fullmatch(r"(.+?)([+-]):(.+)", index):
        start, count = _number(match[1], known), _number(match[3], known)
        if start is None or not count:
            return None
        ends = [start, start + count - 1 if match[2] == "+" else start - count + 1]
    else:
        ends = [_number(part, known) for part in index.split(":")]
        if None in ends:
            return None
    low, high = min(ends), max(ends)
    return range(low, high + 1) if 0 <= low and high < width else None


def _number(text: str, known: dict[str, str], deep: int = 0) -> int | None:
    """What a sum of numbers and named constants gives. None: it holds something else."""
    def value(name: re.Match) -> str:
        found = _number(known[name[0]], known, deep + 1) if name[0] in known and deep < 4 else None
        return name[0] if found is None or found < 0 else str(found)

    text = re.sub(r"[A-Za-z_]\w*", value, re.sub(r"\d*'s?d(\d+)", r"\1", text)).replace(" ", "")
    if not re.fullmatch(r"\(*\d+\)*(?:[+-]\d+\)*)*", text):
        return None
    return sum(int(sign + part) for sign, part in re.findall(r"([+-]?)(\d+)", text))
