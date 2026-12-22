"""INS-3: docs/THIRD_PARTY.md says what the release tooling and the pinned source files say.

The document was rewritten while the tool was still being changed, and for a while it named a
switch that the tool no longer had. These checks keep its statements about the wrapper's
switches and about the pinned source files tied to the files they describe: when the tool, the
pins or the owner's permission change, the document has to change with them.

Nothing here downloads, builds or publishes anything.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs" / "THIRD_PARTY.md"
WRAPPER = ROOT / "scripts" / "make-release-assets.ps1"
SOURCES = ROOT / "THIRD_PARTY" / "licenses" / "SOURCES.json"
TOOL = ROOT / "scripts" / "release_assets.py"


def squash(text: str) -> str:
    return " ".join(text.split())


def wrapper_switches() -> set[str]:
    """The parameter names of the wrapper's param block, with their aliases."""
    text = WRAPPER.read_text(encoding="utf-8")
    block = text[text.index("param("):]
    block = block[: block.index("\n)")]
    return set(re.findall(r"\]\s*\$([A-Za-z]+)", block)) | set(
        re.findall(r"Alias\('([A-Za-z]+)'\)", block))


def pin(component: str) -> dict[str, Any]:
    record = json.loads(SOURCES.read_text(encoding="utf-8"))
    return next(p for p in record["sourceArchives"] if p["component"] == component)


def test_the_parser_of_the_wrapper_finds_the_switches_the_tool_is_run_with() -> None:
    assert {"Installer", "Output", "SourceFolder", "AllowMissingSources",
            "Timestamp"} <= wrapper_switches()


def test_the_document_names_only_wrapper_switches_that_exist() -> None:
    """A switch that was removed (the fetch of PyInstaller's source) must leave the text too."""
    doc = DOC.read_text(encoding="utf-8")
    used = set(re.findall(r"(?<![\w-])-((?:Fetch|Klayout|SourceF|Allow)[A-Za-z]*)\b", doc))
    assert "SourceFolder" in used
    assert used <= wrapper_switches(), sorted(used - wrapper_switches())
    assert "fetch-held" not in doc.lower() and "fetchheld" not in doc.lower()
    # and the tool itself has no way to download anything but the pins it was told about
    assert "fetch-held" not in TOOL.read_text(encoding="utf-8")
    assert "FetchHeld" not in WRAPPER.read_text(encoding="utf-8")


def test_the_document_states_the_size_and_digest_of_the_pinned_klayout_file() -> None:
    klayout = pin("klayout")
    doc = DOC.read_text(encoding="utf-8")
    assert f"{klayout['bytes']:,} bytes" in doc
    assert klayout["sha256"] in doc
    assert klayout["release"] is True


def test_the_document_says_that_the_pinned_files_were_obtained_with_permission() -> None:
    text = squash(DOC.read_text(encoding="utf-8"))
    assert "downloaded with the owner's permission" in text
    record = json.loads(SOURCES.read_text(encoding="utf-8"))
    assert {p["component"] for p in record["sourceArchives"] if p["release"]} == {
        "klayout", "pyinstaller", "pthreads-win32", "graphviz", "expat"}
    assert all(re.fullmatch("[0-9a-f]{64}", p["sha256"]) for p in record["sourceArchives"])
