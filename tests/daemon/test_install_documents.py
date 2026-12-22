"""What a stranger reads before, during and after the installation, and whom they can write to.

The facts come from ``src-tauri/`` (what the installer does) and the owner's decisions: reports
go to the project's page on GitHub, security reports in private; no reply time and no support
period is promised.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUIDE = "docs/user-guide/INSTALL.md"
PAGE = "https://github.com/nanomuck/nanomuck"
SMART_APP_CONTROL = (
    "On some new Windows 11 PCs Smart App Control blocks unsigned programs. If it blocks this one, "
    "this version cannot be used on that PC. Do not turn it off.")


def text_of(name: str) -> str:
    """A document on one line, without the marks for bold and quotes."""
    text = (ROOT / name).read_text(encoding="utf-8").replace("**", "")
    return " ".join(re.sub(r"^> ?", "", text, flags=re.MULTILINE).split())


def anchors(path: Path) -> set[str]:
    titles = re.findall(r"^#+ +(.+)$", path.read_text(encoding="utf-8"), re.MULTILINE)
    return {re.sub(r"[^\w\- ]", "", title.lower()).strip().replace(" ", "-") for title in titles}


def test_the_guide_says_where_its_links_lead_when_it_lies_beside_the_installer() -> None:
    """The release folder holds a copy of the guide and not the pages that it links to."""
    assert "in the folder `docs` of the file `nanomuck-<version>-source.zip`" in text_of(GUIDE)
    tool = (ROOT / "scripts/release_assets.py").read_text(encoding="utf-8")
    assert 'f"nanomuck-{version}-source.zip"' in tool


def test_every_link_of_the_guide_resolves() -> None:
    path = ROOT / GUIDE
    links = re.findall(r"\]\(([^)\s]+)\)", path.read_text(encoding="utf-8"))
    assert links
    for target in links:
        if target.startswith(f"{PAGE}/"):
            continue  # the project's own page on GitHub
        name, _, fragment = target.partition("#")
        destination = (path.parent / name).resolve()
        assert destination.is_file(), target
        assert not fragment or fragment in anchors(destination), target


@pytest.mark.parametrize("name", ["README.md", "docs/README.md", "docs/TROUBLESHOOTING.md",
                                  "docs/ALPHA_TESTER_GUIDE.md", "docs/SUPPORT_MATRIX.md"])
def test_the_documents_a_stranger_opens_first_lead_to_the_guide(name: str) -> None:
    text = (ROOT / name).read_text(encoding="utf-8")
    assert "user-guide/INSTALL.md)" in text
    if name.endswith("GUIDE.md"):
        assert text.index("user-guide/INSTALL.md)") < 300


def test_what_smart_app_control_does_comes_before_anything_else() -> None:
    guide = text_of(GUIDE)
    assert guide.split("# ", 2)[1].count(SMART_APP_CONTROL) == 1
    assert guide.index(SMART_APP_CONTROL) < 100 and "Not yet checked on such a PC." in guide[:400]
    entry = text_of("docs/TROUBLESHOOTING.md").split("### T-53:", 1)[1].split("### T-54:", 1)[0]
    assert SMART_APP_CONTROL in entry


def test_everything_is_removed_in_an_order_that_loses_no_work() -> None:
    """The Linux disk can lie inside the settings folder, and the settings name its place. So: copy
    the work, note the place, uninstall, unregister, and only then delete folders."""
    part = text_of(GUIDE).split("## 7. Remove everything", 1)[1].split("## More help", 1)[0]
    order = ["Copy your projects", r"\\wsl.localhost\NanoMuck",
             "Find the folder of the Linux system", "installLocation", "Uninstall the app",
             "This cannot be undone", "wsl --list --verbose", "wsl --unregister NanoMuck",
             "Delete what is left", r"%LOCALAPPDATA%\dev.nanomuck.app"]
    places = [part.index(item) for item in order]
    assert places == sorted(places)
    assert '"dev.nanomuck.app"' in (ROOT / "src-tauri/tauri.conf.json").read_text("utf-8")


def test_whoever_deletes_the_application_data_is_told_that_the_learn_work_goes_with_it() -> None:
    """The course keeps its chips in the window's own storage, which that box deletes."""
    app = (ROOT / "app/src/App.tsx").read_text(encoding="utf-8")
    assert re.search(r"<LearningWorkbench [^\n]*return window\.localStorage", app)
    button = "Export my work"
    assert f">{button}<" in (ROOT / "app/src/components/LearningWorkbench.tsx").read_text("utf-8")
    box = "Delete the application data"
    uninstall, _, everything = text_of(GUIDE).split("## 6. ", 1)[1].partition("## 7. ")
    rollback = text_of("docs/ROLLBACK_AND_RECOVERY.md")
    for text in (uninstall, rollback, text_of("docs/TROUBLESHOOTING.md")):
        assert "your work in the Learn course" in text.split(box, 1)[1][:200]
    first = everything.split("2. Find the folder", 1)[0]
    assert button in first and "nanomuck-learning-<date>.json" in first
    assert "If you cannot find this file, leave out the folder `dev.nanomuck.app`" in first
    assert button in rollback.split("## 5. What to back up", 1)[1].split("## 6. ", 1)[0]


def test_the_guide_says_that_the_same_version_can_bring_other_tools() -> None:
    assert "with the same NanoMuck version can still get different versions of some tools" in (
        text_of(GUIDE).split("## 4. ", 1)[1].split("## 5. ", 1)[0])


def test_the_guide_warns_that_the_installer_recommends_an_uninstall() -> None:
    """The first choice of the installer's own page is the one that the guide advises against."""
    upgrade = text_of(GUIDE).split("## 5. ", 1)[1].split("## 6. ", 1)[0]
    entry = text_of("docs/TROUBLESHOOTING.md").split("### T-54:", 1)[1]
    for text in (upgrade, entry):
        assert text.index("recommends to uninstall") < text.index("Do not uninstall")
        assert "not needed" in text


def test_the_licensing_page_says_which_release_folder_is_not_checked() -> None:
    workflow = (ROOT / ".github/workflows/windows-installer.yml").read_text(encoding="utf-8")
    # A comment that names the release tool does not run it.
    workflow = re.sub(r"(?m)^\s*#.*$", "", workflow)
    unchecked = "does not use it yet" in text_of("docs/CERTIFICATION_AND_LICENSING.md")
    assert unchecked is not ("release_assets" in workflow or "make-release-assets" in workflow)


def test_an_upgrade_that_stopped_has_an_entry_and_the_way_back_names_it() -> None:
    hook = (ROOT / "src-tauri/windows/hooks.nsh").read_text(encoding="utf-8")
    entry = text_of("docs/TROUBLESHOOTING.md").split("### T-54: An upgrade did not finish", 1)[1]
    assert "The NanoMuck background service is still running." in entry[:600]
    assert "The NanoMuck background service is still running." in hook
    assert "Do not uninstall" in entry and "Do not unregister" in entry
    rollback = text_of("docs/ROLLBACK_AND_RECOVERY.md").split("### If an upgrade fails", 1)[1]
    assert "#t-54-an-upgrade-did-not-finish" in rollback[:800]
    guide = (ROOT / "docs/TROUBLESHOOTING.md").read_text(encoding="utf-8")
    entries = re.findall(r"^### T-\d\d:", guide, re.MULTILINE)
    assert f"| {len(entries)} messages the product shows" in text_of("docs/README.md")


@pytest.mark.parametrize("name", ["SECURITY.md", "CODE_OF_CONDUCT.md",
                                  ".github/ISSUE_TEMPLATE/config.yml"])
def test_the_contact_is_one_that_a_stranger_can_reach(name: str) -> None:
    text = text_of(name)
    assert PAGE in text
    if name.endswith(".md"):
        assert "Report a vulnerability" in text  # the private form of GitHub
    assert "person who gave you" not in text


def test_nobody_is_promised_a_reply_time_or_a_support_period() -> None:
    security = text_of("SECURITY.md")
    assert not re.search(r"\b\d+ (working )?days\b|embargo", security)
    assert "no reply time and no date for a fix is promised" in security
    policy = text_of("docs/MAINTENANCE_POLICY.md")
    assert "This is a proposal, not a commitment." in policy
    assert "No version has a support period today" in policy
    assert "promises no reply time today" in policy


def test_the_security_page_says_that_jobs_are_not_contained() -> None:
    text = text_of("SECURITY.md")
    assert "So jobs are not contained" in text
    assert "can read and change your Windows files" in text
    assert "your consent, not a sandbox" in text


@pytest.mark.parametrize("name", ["docs/SUPPORT_MATRIX.md", "docs/TROUBLESHOOTING.md", GUIDE])
def test_the_documents_say_that_the_installer_downloads_a_missing_webview2(name: str) -> None:
    text = text_of(name)
    assert not re.search(r"installer neither checks", text)
    assert re.search(r"(installer|it is missing,) downloads it from Microsoft", text)
    config = (ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8")
    mode = re.search(r'"webviewInstallMode"\s*:\s*\{[^}]*"type"\s*:\s*"(\w+)"', config)
    assert mode is None or mode[1] == "downloadBootstrapper"  # none: Tauri's default is the same


def installed_files() -> set[str]:
    """What the installer puts beside the program, by the name it has there."""
    config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    return {name.replace("/", "\\") for name in config["bundle"]["resources"].values()}


def test_the_guide_says_which_licences_there_are_and_where_the_source_is() -> None:
    guide = text_of(GUIDE)
    part = guide.split("## 8. Licences and source", 1)[1].split("## More help", 1)[0]
    assert "NanoMuck's own code is under the Apache License 2.0." in part
    assert "also contains KLayout (GPL-3.0-or-later) and other software" in part
    named = {"NOTICE.txt", "LICENSE.txt", r"THIRD_PARTY\licenses", r"THIRD_PARTY\SOURCE_OFFER.txt",
             r"THIRD_PARTY\third-party-licences.zip"}
    assert named <= installed_files() and all(f"`{name}`" in part for name in named)
    assert "published in the same place as the installer" in part
    # Two programs, two licences: the owner decided on 2026-12-19 to follow the GPL for the service.
    assert "the GPL-3.0, under which the service program as a whole is offered" in part
    assert not re.search(r"NanoMuck is (licensed|under)|combined", part)


def test_the_support_matrix_says_that_this_candidate_is_for_windows_only() -> None:
    assert "This candidate is for Windows only." in text_of("docs/SUPPORT_MATRIX.md")
