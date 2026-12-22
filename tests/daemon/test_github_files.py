"""The files in .github are read and run by GitHub, for everybody once the repository is public.

A workflow may read the repository and nothing more. None makes a release: a release is a whole
folder that scripts/make-release-assets.ps1 writes and checks on the PC of a maintainer.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
import yaml  # comes with uvicorn[standard], which the service needs

ROOT = Path(__file__).resolve().parents[2]
GITHUB = ROOT / ".github"
WORKFLOWS = sorted((GITHUB / "workflows").glob("*.y*ml"))
INSTALLER = GITHUB / "workflows" / "windows-installer.yml"


def load(path: Path) -> dict[str, Any]:
    content = yaml.safe_load(path.read_text(encoding="utf-8"))
    if True in content:  # YAML 1.1 reads the word "on" as "true"
        content["on"] = content.pop(True)
    return content


def starts_on(workflow: dict[str, Any]) -> set[str]:
    given = workflow["on"]
    return {given} if isinstance(given, str) else set(given)


def commands(path: Path) -> str:
    """The text without the comments."""
    return re.sub(r"(?m)^\s*#.*$", "", path.read_text(encoding="utf-8"))


def test_the_workflows_are_found() -> None:
    assert INSTALLER in WORKFLOWS and len(WORKFLOWS) >= 3


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda path: path.name)
def test_a_workflow_may_only_read(path: Path) -> None:
    workflow = load(path)
    # These two run with the rights of the repository on what a stranger sent.
    assert not starts_on(workflow) & {"pull_request_target", "workflow_run", "issue_comment"}
    assert workflow["permissions"] == {"contents": "read"}
    assert all("permissions" not in job for job in workflow["jobs"].values())
    text = commands(path)
    assert "secrets." not in text and "github.token" not in text and "GITHUB_TOKEN" not in text
    # A title, a branch name or a text of a stranger inside a command would be run as a command.
    assert not re.search(r"\$\{\{\s*github\.(event|head_ref)", text)


def test_the_installer_workflow_starts_by_hand_and_releases_nothing() -> None:
    workflow, text = load(INSTALLER), commands(INSTALLER)
    assert starts_on(workflow) == {"workflow_dispatch"}
    assert not re.search(r"gh release|action-gh-release|create-release|git push|git tag", text)
    assert "alpha" not in text.lower().replace("alpha-readiness.py", "")


def test_its_result_says_that_it_is_an_unsigned_test_build() -> None:
    steps = load(INSTALLER)["jobs"]["installer"]["steps"]
    uploads = [step for step in steps if "upload-artifact" in step.get("uses", "")]
    assert len(uploads) == 1 and steps[-1] is uploads[0]
    assert uploads[0]["with"]["name"] == "unsigned-test-build-not-a-release"
    assert "if" not in uploads[0]                     # only what has passed the steps before it
    assert load(INSTALLER)["name"].endswith("(unsigned test build, not a release)")
    written = "\n".join(step.get("run", "") for step in steps)
    assert "UNSIGNED TEST BUILD, NOT A RELEASE" in written
    # It still installs, starts, checks and removes what it built.
    for part in ("build-windows.ps1 -Release", "smoke-installed.ps1", "uninstall.exe",
                 "alpha-readiness.py", "SHA256SUMS.txt"):
        assert part in written, part
    comment = " ".join(re.findall(r"(?m)^# ?(.*)$", INSTALLER.read_text(encoding="utf-8")))
    assert "A release is made with scripts/make-release-assets.ps1" in comment
    assert "published as a whole, never the installer alone" in comment
    assert (ROOT / "scripts/make-release-assets.ps1").is_file()


def test_what_it_writes_does_not_make_the_source_tree_dirty() -> None:
    """alpha-readiness.py, its last check, wants a tree without files that Git does not know."""
    folder = load(INSTALLER)["jobs"]["installer"]["steps"][-1]["with"]["path"].rstrip("/")
    text = commands(INSTALLER)
    assert folder.replace("/", "\\") + "\\SHA256SUMS.txt" in text and "dist-release" not in text
    ignored = (ROOT / ".gitignore").read_text(encoding="utf-8").split()
    assert folder.split("/")[0] + "/" in ignored


def test_a_bug_report_warns_that_everybody_can_read_it() -> None:
    body = load(GITHUB / "ISSUE_TEMPLATE" / "bug_report.yml")["body"]
    first = " ".join(body[0]["attributes"]["value"].split())
    assert body[0]["type"] == "markdown" and first.startswith("Everybody can read this report.")
    assert "Do not describe a security problem here: `SECURITY.md`" in first
    assert (ROOT / "SECURITY.md").is_file()
    # No version that goes out of date, and the place where the program shows its own.
    assert "0.4.0" not in (GITHUB / "ISSUE_TEMPLATE/bug_report.yml").read_text(encoding="utf-8")
    menu = (ROOT / "app/src/ide/commands.ts").read_text(encoding="utf-8")
    assert "About NanoMuck & tool versions" in body[1]["attributes"]["description"]
    assert '"About NanoMuck & tool versions"' in menu
