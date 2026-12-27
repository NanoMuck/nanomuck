"""The file of a module that a proof uses and does not read.

A proof reads only the files on its own list (``digitalVerification.formal.sources``), not those of
the design. So a module that the project has can be missing there, and Yosys names only the module.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from nanomuckd.design_hierarchy import _which_define
from nanomuckd.failures import Reason
from nanomuckd.hdl import posix_path
from nanomuckd.projects import ProjectService
from nanomuckd.proof_reason import SETTINGS, UNCHECKED, listed

NOT_PART = re.compile(r"ERROR: Module `\\?(?P<name>\S+)' referenced in module .* is not part of "
                      r"the design\.")
# The words of ``missing``: only a file that stands alone there can be added with one press.
ONE_FILE = re.compile(r"the module \S+ is in (?P<file>.+), which is not on the list of the proof\.")


def missing(root: Path, names: Collection[str], lines: Iterable[str]) -> Reason | None:
    """Why the proof stopped, when another file of the project has the module that Yosys did not
    find in ``names``. None: it stopped for another reason, or no file has this module."""
    match = next((match for line in lines if (match := NOT_PART.search(line))), None)
    if match is None:
        return None
    module, taken = match["name"], {posix_path(name).casefold() for name in names}
    homes = _which_define(SimpleNamespace(root=str(root), descriptor={}), [module], [
        file.path for file in ProjectService().list_files(str(root))
        if file.kind == "file" and file.path.lower().endswith((".v", ".sv"))
        and file.path.casefold() not in taken
        and not any(part.startswith(".") for part in file.path.split("/"))],
        "synthesis").get(module, [])
    if not homes:
        return None
    one = len(homes) == 1
    return Reason(
        f"Not checked, because the module {module} is in {listed(homes)}, which "
        f"{'is' if one else 'are'} not on the list of the proof.",
        hint=f"Add {'it' if one else 'one of them'} to the files of the proof and run again. The "
             "proof reads only the files on this list: those with the rules, and those of the "
             "circuit.", action=SETTINGS, category=UNCHECKED)


def offer(message: str) -> dict[str, Any]:
    """What one press can do about this message (overview.py)."""
    match = ONE_FILE.search(message)
    return {"useFile": match["file"], "useFor": "proof"} if match else {}
