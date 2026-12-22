"""Files that ship with NanoMuck: schemas, templates and the setup scripts.

The installed service is one file that unpacks itself into a folder under %TEMP%, so "the folder
above the program" is %TEMP% itself, where any program of this account can put a file. A frozen
service therefore uses its own packaged copy and nothing else: it must never read a schema from
there, and least of all run a setup script from there as an administrator. A source checkout has
no packaged copies and reads the repository's files.
"""

from __future__ import annotations

import sys
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent


def is_frozen() -> bool:
    """Whether this is the packaged service (PyInstaller) and not a source checkout."""
    return bool(getattr(sys, "frozen", False))


def shipped_file(packaged: str, source: str) -> Path:
    """``resources/<packaged>`` of the service; in a source checkout ``<source>`` of the
    repository when it is there. scripts/build-windows.ps1 packages every name asked for here
    (tests/daemon/test_resource_files.py compares the two)."""
    own = PACKAGE / "resources" / packaged
    if is_frozen():
        return own
    checkout = PACKAGE.parents[1] / source
    return checkout if checkout.exists() else own
