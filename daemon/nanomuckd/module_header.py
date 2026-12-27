"""The parameters and the pins of one module as its source writes them, without a tool.

``design_hierarchy`` finds the modules and what they place in each other. This reader looks closer
at the head of one: the type, the sign, the widths and the array of each pin, and each parameter
with its value. All of it is cut out of the text, so that it can go into another file as it is.

A pin that cannot be read leaves no pins at all: a list with a hole would look like a whole one.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from itertools import chain

from nanomuckd.design_hierarchy import (
    DIRECTIONS,
    KEYWORDS,
    MAX_INCLUDES,
    NETS,
    TOKEN,
    Module,
    Token,
    _balanced,
    _defines,
    _split_commas,
    index_project,
    preprocess,
)
from nanomuckd.hdl import include_target, posix_path
from nanomuckd.models import ProjectInfo
from nanomuckd.projects import ProjectError, ProjectService

# These words before a name say nothing about its type.
PLAIN = NETS | {"bit", "var", "signed", "unsigned"}
# Parts of a module with declarations of their own, and the word that closes them.
INNER = {"function": "endfunction", "task": "endtask", "generate": "endgenerate", "begin": "end",
         "specify": "endspecify", "clocking": "endclocking", "class": "endclass"}
SPACE = re.compile(r'("(?:\\.|[^"\\])*")|\s+')


@dataclass(frozen=True)
class Parameter:
    name: str
    type: str     # as written: "int", "logic [7:0]", "" when none is, "type" for "parameter type T"
    value: str    # what stands behind the "=", "" when nothing does
    line: int
    local: bool   # it cannot be changed from outside
    array: str = ""
    beside: bool = False   # only because the head has a list, and this one stands in the body


@dataclass(frozen=True)
class Pin:
    name: str
    direction: str   # input, output, inout; "" for an interface
    type: str        # "" for wire, reg, logic and bit, else as written: "pkg::state_t"
    signed: bool
    range: str       # what stands before the name: "[WIDTH-1:0]", "[3:0][7:0]"
    array: str       # what stands behind the name: "[0:3]"
    line: int


@dataclass(frozen=True)
class Header:
    module: str
    file: str
    parameters: tuple[Parameter, ...]   # those of the header first, then those of the body
    pins: tuple[Pin, ...]
    body: str   # the module without comments and without what an `ifdef leaves out
    bare: bool = False   # its list of pins is empty, and so nothing in it was left unread
    includes: bool = False   # a part of it stands in another file, which was not read for this
    listed: bool = False   # "#( ... )" stands behind its name, and it can be empty


@dataclass
class Word(Token):
    start: int
    end: int


def _words(text: str) -> list[Word]:
    """The tokens with their places, without attributes: ``(* keep *)``."""
    found, line, at = [], 1, 0
    for match in TOKEN.finditer(text):
        if match.lastgroup != "ws":
            line += text.count("\n", at, match.start())
            at = match.start()
            found.append(Word(match.lastgroup or "op", match[0], line, at, match.end()))
    kept, index = [], 0
    while index < len(found):
        if [word.text for word in found[index:index + 2]] == ["(", "*"] \
                and index + 2 < len(found) and found[index + 2].kind == "id":
            index = next((end + 2 for end in range(index + 3, len(found) - 1)
                          if found[end].text == "*" and found[end + 1].text == ")"), len(found))
            continue
        kept.append(found[index])
        index += 1
    return kept


def _cut(text: str, start: int, end: int) -> str:
    """A piece of the source in one line. The tokens alone would not do: they have no ``$``, and
    without its spaces ``a & &b`` is something else."""
    return SPACE.sub(lambda found: found[1] or " ", text[start:end]).strip()


def _declared(part: list[Word]) -> tuple[list[Word], Word, list[Word], int] | None:
    """What stands before a name, the name, the array behind it, and where its "=" is."""
    depth, at, equals = 0, None, len(part)
    for index, word in enumerate(part):
        if word.text == "=" and depth == 0:
            equals = index
            break
        depth += (word.text in {"(", "[", "{"}) - (word.text in {")", "]", "}"})
        if word.kind == "id" and depth == 0:
            at = index
    if at is None:
        return None
    behind = part[at + 1:equals]
    if behind and (behind[0].text, behind[-1].text) != ("[", "]"):
        return None
    return part[:at], part[at], behind, equals


def _spanned(text: str, words: list[Word]) -> str:
    return _cut(text, words[0].start, words[-1].end) if words else ""


def _parameters(text: str, parts: list[list[Word]], kind: str, local: bool) -> list[Parameter]:
    """A part without a word of its own goes on as the one before it: ``parameter int A = 1, B``."""
    found, written = [], ""
    for part in parts:
        own = bool(part) and part[0].text in {"parameter", "localparam"}
        if own:
            kind, part = part[0].text, part[1:]
        if (read := _declared(part)) is None:
            continue
        head, name, array, equals = read
        if own or head:
            written = _spanned(text, head)
        value = _cut(text, part[equals].end, part[-1].end) if equals < len(part) else ""
        found.append(Parameter(name.text, written, value, name.line,
                               local or kind == "localparam", _spanned(text, array),
                               local and kind != "localparam"))
    return found


def _kind(text: str, head: list[Word]) -> tuple[str, bool, str]:
    """The type of a pin, whether it is signed, and its widths."""
    at = len(head)
    while at and head[at - 1].text == "]":
        depth = 0
        while at:
            at -= 1
            depth += (head[at].text == "]") - (head[at].text == "[")
            if not depth:
                break
    named = [word for word in head[:at] if word.text not in PLAIN]
    return (_spanned(text, named), any(word.text == "signed" for word in head[:at]),
            _spanned(text, head[at:]))


def _pins(text: str, parts: list[list[Word]]) -> tuple[Pin, ...]:
    found, direction, kind = [], "", ("", False, "")
    for part in parts:
        if (read := _declared(part)) is None:
            return ()
        head, name, array, _ = read
        if not (head or found):
            return ()
        if head:
            if own := head[0].text in DIRECTIONS:
                direction, head = head[0].text, head[1:]
            kind = _kind(text, head)
            if not own and not kind[0]:
                direction = direction or "inout"   # so says the language
        interface = "." in kind[0] or kind[0] == "interface"
        found.append(Pin(name.text, "" if interface else direction, *kind,
                         _spanned(text, array), name.line))
    return tuple(found)


def _statements(words: list[Word]) -> Iterator[list[Word]]:
    """What declares pins and parameters at the level of the module, not inside of its parts."""
    at = 0

    def behind(end: str, again: str = "") -> int:
        depth, index = 0, at
        while index < len(words):
            depth += (words[index].text == again) - (words[index].text == end)
            index += 1
            if depth <= 0 and words[index - 1].text == end:
                break
        return index

    while at < len(words):
        word = words[at].text
        if word in INNER:
            at = behind(INNER[word], word)
        elif word in {"import", "export"}:   # import "DPI-C" function ... has no endfunction
            at = behind(";")
        elif word in DIRECTIONS | {"parameter", "localparam"}:
            start, at = at, behind(";")
            yield words[start:at - (words[at - 1].text == ";")]
        else:
            at += 1


def _header(text: str, words: list[Word], file: str, includes: list[int],
            last: int) -> Header | None:
    """``words``: from the word module on, up to its end in the line ``last``. ``includes``: the
    lines that bring in another file."""
    def there(at: int) -> str:
        return words[at].text if at < len(words) else ""

    at = 1
    while there(at) in {"automatic", "static"}:
        at += 1
    if at >= len(words) or words[at].kind != "id" or words[at].text in KEYWORDS:
        return None
    name, at = words[at].text, at + 1
    while there(at) == "import":
        at = next((end + 1 for end in range(at, len(words)) if there(end) == ";"), len(words))
    parameters: list[Parameter] = []
    ports: list[list[Word]] = []
    listed = there(at) == "#" and there(at + 1) == "("
    if listed:
        start, at = at + 2, _balanced(words, at + 1)
        parameters = _parameters(text, _split_commas(words[start:at - 1]), "parameter", False)
    if there(at) == "(":
        start, at = at + 1, _balanced(words, at)
        ports = _split_commas(words[start:at - 1])
    declared: dict[str, Pin] = {}
    for statement in _statements(words[at + 1:]) if there(at) == ";" else ():
        parts = _split_commas(statement)
        if statement[0].text in DIRECTIONS:
            declared.update((pin.name, pin) for pin in _pins(text, parts))
        else:   # beside a list in the header the language makes them local
            parameters += _parameters(text, parts, statement[0].text, listed)
    names = [part[0].text for part in ports if len(part) == 1 and part[0].kind == "id"]
    unread = there(at) != ";" or any(words[0].line <= line <= words[at].line for line in includes)
    if unread:
        pins: tuple[Pin, ...] = ()
    elif len(names) == len(ports):   # the old way: only names here, the rest in the body
        pins = tuple(declared[one] for one in names) if declared.keys() >= set(names) else ()
    else:
        pins = _pins(text, ports)
    return Header(name, file, tuple(parameters), pins, text[words[0].start:words[-1].end],
                  not (unread or ports or declared),
                  any(words[0].line <= line <= last for line in includes), listed)


def given_to(head: Header, module: str, name: str, line: int) -> tuple[str, list[tuple[str, str]]]:
    """The "#( ... )" of the instance ``name`` of ``module`` as the source writes it, "" when there
    is none, and each of its parts with the name of the parameter, "" when it goes by its place.
    ``line``: that of the instance, counted from the head of the module that holds it."""
    words = _words(head.body)
    for at, word in enumerate(words):
        if word.text != module:
            continue
        end = (_balanced(words, at + 2) if [one.text for one in words[at + 1:at + 3]] == ["#", "("]
               else at + 1)
        if end < len(words) and (words[end].text, words[end].line) == (name, line):
            parts = _split_commas(words[at + 3:end - 1])
            return _spanned(head.body, words[at + 1:end]), [
                (part[1].text if part[0].text == "." and len(part) > 1 else "",
                 _spanned(head.body, part)) for part in parts if part]
    return "", []


def headers_of(text: str, file: str, defines: set[str],
               include: Callable[[str | None, int], None] | None = None) -> dict[str, Header]:
    """The modules of a text. ``defines`` and ``include`` as in ``preprocess``: the names that the
    text defines go into the set."""
    includes: list[int] = []

    def seen(name: str | None, line: int) -> None:
        includes.append(line)
        if include:
            include(name, line)

    active = preprocess(text, defines, seen)
    words = _words(active)
    marks = [index for index, word in enumerate(words)
             if word.text in {"module", "macromodule", "endmodule"}]
    found: dict[str, Header] = {}
    for start, end in zip(marks, [*marks, len(words)][1:], strict=True):
        last = words[end].line if end < len(words) else active.count("\n") + 1
        if words[start].text != "endmodule" and (
                read := _header(active, words[start:end], file, includes, last)):
            found.setdefault(read.module, read)
    return found


def header(project: ProjectInfo, projects: ProjectService, module: str,
           view: str = "synthesis") -> Header | None:
    """The head of a module of the project. None when no source holds it."""
    if (indexed := index_project(project, projects, view)[0].get(module)) is None:
        return None
    return headers(project, projects, {module: indexed}, view).get(module)


def headers(project: ProjectInfo, projects: ProjectService, modules: dict[str, Module],
            view: str = "synthesis") -> dict[str, Header]:
    """The heads of these modules of the index, from one reading of the project. One that cannot
    be read is not among them.

    The sources are read in their order up to the last file with one of them, as the tools do:
    what one of them defines decides which part of a later one counts."""
    design = project.descriptor.get("design") or {}
    defines = _defines(design, view)
    holding = {posix_path(one.file): one.file for one in modules.values()}
    found: dict[str, Header] = {}
    reads: Counter[str] = Counter()

    def read(relative: str, inside: tuple[str, ...]) -> None:
        def include(name: str | None, _line: int) -> None:
            try:
                target = include_target(project, projects, relative, name) if name else None
                if target and target not in inside and reads[target] < 2 \
                        and len(inside) <= MAX_INCLUDES:
                    read(target, (*inside, target))
            except (OSError, ProjectError):
                return

        reads[relative] += 1
        text = projects._inside_root(project.root, relative).read_text(  # noqa: SLF001
            encoding="utf-8", errors="replace")
        if relative not in holding:
            preprocess(text, defines, include)
            return
        for name, one in headers_of(text, holding[relative], defines, include).items():
            if name in modules and posix_path(modules[name].file) == relative:
                found.setdefault(name, one)

    # Behind the sources come the files that no list names, or that hold more once all is defined.
    left = (one.file for name, one in modules.items() if name not in found)
    for relative in map(posix_path, chain(design.get("sources") or [], left)):
        if len(found) == len(modules):
            break
        try:
            read(relative, (relative,))
        except (OSError, ProjectError):
            continue
    return found
