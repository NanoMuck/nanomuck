"""Where a signal of the netlist stands in the source.

The netlist of a chip is flat: ``core.alu.sum[3]`` is a bit of ``sum`` in the module of the
instance ``alu``. Only a place that is the only one is an answer: a wrong line helps nobody.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

from nanomuckd import design_hierarchy

MAX_BYTES = 2_000_000
SOURCES = {".v", ".sv", ".vh", ".svh"}
_KINDS = re.compile(r"reg|logic|bit|wire|tri|integer|input|output|inout|[A-Za-z]\w*_t")
_TOKEN = re.compile(r"[()\[\]{};,=]|[A-Za-z_][\w$]*")


class Place(NamedTuple):
    name: str     # as the source writes it: IR, not IR[31:27]
    file: str
    line: int


@lru_cache(maxsize=64)
def _read(path: str, file: str, _changed: int, _size: int
          ) -> list[tuple[design_hierarchy.Module, dict[str, int]]]:
    """The modules of a file, each with the line where each of its signals is declared first."""
    text = design_hierarchy.strip_comments(
        Path(path).read_text(encoding="utf-8", errors="replace"))
    modules = sorted(design_hierarchy.parse(text, file, set()), key=lambda one: one.line)
    lines: list[dict[str, int]] = [{} for _ in modules]
    for name, line in _declared(text):
        at = sum(module.line <= line for module in modules) - 1
        if at >= 0:
            lines[at].setdefault(name, line)
    return list(zip(modules, lines, strict=True))


def _declared(text: str) -> Iterator[tuple[str, int]]:
    """Each declared name with its line: "output reg [3:0] a, b = 0;" declares a and b."""
    line, seen = 1, 0
    going, given, depth = False, False, 0
    name: tuple[str, int] | None = None
    for match in _TOKEN.finditer(text):
        token = match[0]
        if not going:
            going, given, depth, name = _KINDS.fullmatch(token) is not None, False, 0, None
        elif token in "([{":
            depth += 1
        elif token in ")]}":
            depth -= 1
        elif depth == 0 and token == "=":
            given = True          # what follows is the start value
        elif depth == 0 and token not in ",;" and not given:
            line += text.count("\n", seen, match.start())
            seen = match.start()
            name = None if _KINDS.fullmatch(token) else (token, line)
        if going and (depth < 0 or (depth == 0 and token in ",;")):
            if name:
                yield name
            going, given, name = token == ",", False, None


def find(root: Path, files: Iterable[str], top: str, signal: str) -> Place | None:
    """The one declaration of ``signal`` in ``files`` (below ``root``, as they are now)."""
    *path, last = re.sub(r"\[[^\]]*\]", "", signal).split(".")
    modules: dict[str, tuple[design_hierarchy.Module, dict[str, int]]] = {}
    for file in files:
        place = root / file
        try:
            seen = place.stat()
            if place.suffix.lower() not in SOURCES or seen.st_size > MAX_BYTES:
                continue
            modules |= {one[0].name: one for one in _read(
                str(place), file, seen.st_mtime_ns, seen.st_size)}
        except (OSError, ValueError, RecursionError):
            continue
    here = modules.get(top)
    for instance in path:
        below = next((item.module for item in here[0].instances if item.name == instance), None
                     ) if here else None
        here = modules.get(below) if below else None
    found = [Place(last, module.file, lines[last]) for module, lines in (
        [here] if here else modules.values()) if last in lines]
    return found[0] if len(found) == 1 else None
