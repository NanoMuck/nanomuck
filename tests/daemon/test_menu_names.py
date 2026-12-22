"""The documents name a command the way the window offers it.

The menu button holds File, Edit, Run, Tools, Terminal, View and Help, but not every command: a menu
shows what people look for in it. **Find an action** (Ctrl+Shift+P) finds all of them, so a document
names the search and never "Tools, then X", which older versions had with other rows.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
OLD_MENU = re.compile(
    # "Run → X", "**Tools** > X", "Tools -> X"; the Design suite has a tab with the name Tools
    r"(?<!suite → )\b(?:Run|Tools|Project|Terminal)\*{0,2}\s*(?:→|->|>)\s*\*{0,2}[A-Za-z]"
    # "**Tools, Setup readiness**"
    r"|\*\*(?:Run|Tools|Project|Terminal),\s[A-Z]"
    # "the *Run* menu", "Tools menu"
    r"|\b(?:Run|Tools|Project|Terminal)\*{0,2}\s+menu\b")
SEARCH = re.compile(r"[Ss]earch(?:\s\(Ctrl\+Shift\+P\))?\sfor\s\*\*([^*]+)\*\*"
                    r"(?:,\sthen\sfor\s\*\*([^*]+)\*\*)?")
NOT_CHECKED = {
    "docs/RELEASE_NOTES.md": "says what earlier versions were like",
    "docs/RELEASE_HISTORY.md": "says what earlier versions were like",
    "docs/UI_AUDIT.md": "describes the window before the redesign",
    "docs/UI_DESIGN_V2.md": "describes the window before the redesign",
    "docs/evidence/": "records are not rewritten",
    "docs/BETA_VERIFICATION.md": "records are not rewritten",
    "docs/RELEASE_CANDIDATE_REVIEW": "records are not rewritten",
}
KEPT = {
    # dated notes that say what the window was like then
    ("docs/INSTALLABILITY_AND_PARITY_AUDIT.md", "Tools menu"),
}


def documents() -> list[str]:
    out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z", "--", "*.md"], check=True,
                         capture_output=True).stdout.decode("utf-8")
    return [name for name in out.split("\0") if name and not name.startswith(tuple(NOT_CHECKED))]


def command_titles() -> list[str]:
    source = (ROOT / "app/src/ide/commands.ts").read_text(encoding="utf-8")
    titles = re.findall(r'\bcmd\("[^"]+", (?:"[^"]+"|GROUP_LABEL\.\w+), "([^"]+)"', source)
    # two commands whose title depends on the project
    assert ': "Simulate RTL"' in source and "`Build block ${block}" in source
    return [*titles, "Simulate RTL", "Build block"]


def test_no_document_sends_the_reader_to_a_menu_that_is_gone() -> None:
    names = documents()
    assert "README.md" in names and "docs/FIRST_CHIP.md" in names
    assert "examples/counter/GUIDE.md" in names  # the guides that every new project starts with
    found = []
    for name in names:
        text = (ROOT / name).read_text(encoding="utf-8")
        for kept in (words for path, words in KEPT if path == name):
            text = text.replace(kept, "")
        found += [f"{name}:{text.count(chr(10), 0, match.start()) + 1}: {match[0]!r}"
                  for match in OLD_MENU.finditer(text)]
    assert found == []


def test_no_text_of_the_window_or_the_service_names_a_menu_that_is_gone() -> None:
    """The project schema and the examples too: the window shows their descriptions."""
    out = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z", "--", "app/src", "schemas",
                          "daemon/nanomuckd", "examples/*.sbproj"],
                         check=True, capture_output=True).stdout
    names = [name for name in out.decode("utf-8").split("\0")
             if name.endswith((".ts", ".tsx", ".py", ".json", ".sbproj")) and ".test." not in name]
    assert "schemas/project.schema.json" in names and "app/src/App.tsx" in names
    assert "examples/counter/counter.sbproj" in names
    assert [(name, match[0]) for name in names for match in
            OLD_MENU.finditer((ROOT / name).read_text(encoding="utf-8"))] == []


@pytest.mark.parametrize(("text", "old"), [
    ("Run → Build ASIC", True), ("**Tools → Process nodes…**", True), ("**Tools** > Updates", True),
    ("**Tools, Setup readiness**", True), ("Tools ->\nBuild experiments", True),
    ("Past runs are in the *Run* menu", True), ("gear icon or Tools menu", True),
    ("Design suite → Tools → **Find available versions**", False), ("File → New project", False),
    ("Tools, combinations and versions", False), ("Run the tools, then look", False),
    ("Past runs are in the **Run** list", False), ("the menu button at the top left", False),
])
def test_both_ways_of_writing_an_old_menu_are_recognised(text: str, old: bool) -> None:
    assert bool(OLD_MENU.search(text)) is old


def test_every_name_to_search_for_is_the_title_of_a_command() -> None:
    titles = command_titles()
    assert len(titles) > 60
    names = [(document, name) for document in documents()
             for match in SEARCH.finditer((ROOT / document).read_text(encoding="utf-8"))
             for name in match.groups() if name]
    assert len(names) > 25
    assert [item for item in names if not any(title.startswith(item[1]) for title in titles)] == []
