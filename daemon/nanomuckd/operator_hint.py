"""Two parts of an expression without an operator between them: ``zero = ( ~(|a) ~(|b) );``.

A tool says only "unexpected '~'". This says what is missing, and only where nothing else can be:
in a list a comma may be missing, in front of ``( ... )`` the name of an instance, behind ``?`` a
colon, and at the start of a line the ``;`` of the line before.
"""

from __future__ import annotations

import re
from collections.abc import Collection

SAID = re.compile(r"syntax error, unexpected '([~!(])'")
HIDDEN = re.compile(r"//[^\n]*|/\*.*?\*/|\"(?:\\.|[^\"\\\n])*\"", re.DOTALL)
WORD = re.compile(r"[\w$.']+$")
ASSIGNS = re.compile(r"(?<![=!<>])=(?![=>])")
CONDITIONS = {"if", "while", "case", "casex", "casez", "repeat", "wait"}
CLOSES = {")": "(", "]": "[", "}": "{"}
PART_CHARS = 40  # a longer part is not repeated in the hint


def _blank(text: str) -> str:
    """The text with every character at its place, but without the words of comments and strings."""
    def hide(found: re.Match[str]) -> str:
        fill = '"' if found[0][0] == '"' else " "
        return re.sub(r"[^\n]", fill, found[0])
    return HIDDEN.sub(hide, text)


def _opener(code: str, end: int) -> tuple[int, str] | None:
    """The bracket that is open in front of ``end``, and the text behind it at its own level.
    -1: none is open. None: the brackets do not fit together."""
    waiting: list[str] = []
    level: list[str] = []
    for at in range(end - 1, -1, -1):
        char = code[at]
        if char in CLOSES:
            waiting.append(CLOSES[char])
        elif char in "([{":
            if not waiting:
                return at, "".join(reversed(level))
            if waiting.pop() != char:
                return None
        elif not waiting:
            if char == ";":
                break
            level.append(char)
    return None if waiting else (-1, "".join(reversed(level)))


def _start(code: str, end: int, words: Collection[str]) -> int | None:
    """Where the value that ends at ``end`` begins; None when no value ends there."""
    at = end
    while at and code[at - 1] in ")]":
        found = _opener(code, at - 1)
        if found is None or found[0] < 0:
            return None
        at = found[0]
        if code[at] == "(":
            break
    before = code[:at].rstrip()
    word = WORD.search(before)
    if at < end and code[at] == "(":
        if before.endswith(("#", "@")) or (word and word[0] in words):
            return None  # "if (a)", "#(5)" and "@(posedge clk)" are no values
        at = word.start() if word and word.end() == at else at
    elif word is None or word[0] in words or before[:word.start()].endswith("`"):
        return None
    else:
        at = word.start()
    while at and code[at - 1] in "~!":
        at -= 1
    return at


def _part_behind(code: str, at: int) -> str | None:
    """The value that begins at ``at``, when it ends in the same line."""
    found = re.match(r"[~!]*[\w$.']*", code[at:])
    end = at + (found.end() if found else 0)
    while end < len(code) and code[end] in "([":
        depth = 0
        for end in range(end, len(code)):  # noqa: B020, PLW2901 - goes on where it stands
            depth += (code[end] in "([{") - (code[end] in ")]}")
            if code[end] == "\n":
                return None
            if not depth:
                break
        else:
            return None
        end += 1
    return code[at:end].strip() or None


def _only_an_operator(code: str, at: int) -> bool:
    """True when the place in front of ``at`` belongs to a value and to no list."""
    while True:
        found = _opener(code, at)
        if found is None:
            return False
        at, level = found
        if "," in level or "?" in level:
            return False
        before = code[:max(at, 0)].rstrip()
        word = WORD.search(before)
        if word and word[0] == "for":
            return False
        if ASSIGNS.search(level):
            return True
        if at < 0:
            return "<=" in level
        if code[at] != "(":
            return False
        if word:
            return word[0] in CONDITIONS
        if before.endswith(("#", "@", ")", "]")):
            return False


def missing_operator(message: str, text: str, line: int | None, column: int | None,
                     words: Collection[str]) -> str | None:
    """The hint for this syntax error in ``text``, or None where something else may be missing.
    ``words`` are the words of the language, which are no values."""
    said = SAID.search(message)
    rows = _blank(text).split("\n")
    if not said or not line or line > len(rows):
        return None
    token, row = said[1], rows[line - 1]
    code, first = "\n".join(rows), sum(len(item) + 1 for item in rows[:line - 1])
    fits: list[tuple[int, int]] = []
    for at in ([column - 1] if column else range(len(row))):
        if row[at:at + 1] != token or row[at + 1:at + 2] == "=":
            continue
        end = len(code[:first + at].rstrip())
        if token == "(" and (not row[:at].strip() or code[end - 1:end] not in (")", "]")):
            continue
        left = _start(code, end, words)
        if left is not None and _only_an_operator(code, first + at):
            fits.append((left, first + at))
    if len(fits) != 1:
        return None
    left, at = fits[0]
    one, two = text[left:len(code[:at].rstrip())], _part_behind(code, at)
    two = text[at:at + len(two)] if two and len(two) <= PART_CHARS else None
    if two and len(one) <= PART_CHARS and "\n" not in one:
        return f"Between {one} and {two} an operator is missing, such as & or |."
    return f"In front of {two or token} an operator is missing, such as & or |."
