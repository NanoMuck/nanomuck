"""What Windows and Python say about a file, as a sentence that a person can act on.

Only texts with ``[WinError N]`` or ``[Errno N]`` of the table change; every other text stays as it
is, so that no message of a tool is hidden behind a guess.
"""

from __future__ import annotations

import json
import re
from pathlib import PureWindowsPath

GONE = "This file or folder is not there any more"
LOCKED = "This file or folder is write-protected or used by another program"
TAKEN = "There is already a file or folder with this name"
FULL = "The disk is full"
NAME = "The name is too long or has a letter that Windows does not allow"
WINDOWS = {2: GONE, 3: GONE, 5: LOCKED, 17: TAKEN, 28: FULL, 32: LOCKED, 33: LOCKED, 39: FULL,
           112: FULL, 123: NAME, 183: TAKEN, 206: NAME}
POSIX = {2: GONE, 13: LOCKED, 17: TAKEN, 28: FULL, 36: NAME, 63: NAME}
NUMBER = re.compile(r"\[(WinError|Errno) (\d+)\][^'\"\n]*")
QUOTED = re.compile(r"'((?:[^'\\]|\\.)+)'|\"((?:[^\"\\]|\\.)+)\"")
# The hidden copy that a file is written into first: its name, a point and eight letters.
HALF_WRITTEN = re.compile(r"^\.?(.+\.[A-Za-z0-9]+)\.[a-z0-9_]{8}$")


def short_path(path: str) -> str:
    """The last two parts, and the real name instead of the one of a copy that is being written."""
    parts = [part for part in PureWindowsPath(path.replace("\\\\", "\\")).parts if part[-1] != "\\"]
    if parts and (real := HALF_WRITTEN.match(parts[-1])):
        parts[-1] = real[1]
    name = "/".join(parts[-2:])
    return name if len(name) <= 80 else f"{name[:60]}…"


def plain(text: str) -> str:
    found = NUMBER.search(text)
    sentence = found and (WINDOWS if found[1] == "WinError" else POSIX).get(int(found[2]))
    if not found or not sentence:
        return text
    named = QUOTED.search(text, found.start())
    path = short_path(named[1] or named[2]) if named else ""
    return f"{text[:found.start()]}{sentence}{f': {path}' if path else ''}."


JSON_FAULTS = {
    "Expecting ',' delimiter": "a comma is missing",
    "Expecting property name enclosed in double quotes":
        "a name in double quotes is expected here; perhaps there is one comma too many before it",
    "Illegal trailing comma before end of object": "there is one comma too many",
    "Illegal trailing comma before end of array": "there is one comma too many",
    "Expecting ':' delimiter": "a colon is missing after the name",
    "Expecting value": "a value is missing",
    "Extra data": "there is text after the last bracket",
    "Unterminated string starting at": "a text has no closing quotation mark",
    "Invalid control character at": "a text has no closing quotation mark",
}


def json_fault(error: json.JSONDecodeError) -> str:
    """Where the file has to be changed. A missing comma belongs to the line before the place at
    which Python notices it."""
    line = error.lineno
    if error.msg == "Expecting ',' delimiter":
        before = error.doc[:error.pos].rstrip()
        line = before.count("\n") + 1
    return f"line {line}: {JSON_FAULTS.get(error.msg, error.msg)}"


def unreadable(name: str, error: Exception) -> str:
    """Why a project file cannot be opened. The window finds the place by the words "Line N"
    (app/src/ide/projectRepair.ts)."""
    if isinstance(error, json.JSONDecodeError):
        why = json_fault(error) if error.doc.strip() else "it is empty"
    elif isinstance(error, UnicodeError):
        why = "it is not a text in UTF-8: save it as UTF-8 in the program that wrote it"
    else:
        why = str(error)
    return f"The project file {name} cannot be read. {why[:1].upper()}{why[1:]}."
