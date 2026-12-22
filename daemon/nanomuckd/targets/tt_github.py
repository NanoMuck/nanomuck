"""Read back the official GitHub workflow results of a pushed Tiny Tapeout export.

The export is checked locally (tt_repo_checks), but the official ``gds``, ``docs`` and
``test`` workflows on GitHub are authoritative. Given the public repository the user
pushed to, this:

1. finds the newest commit on the default branch and the latest run of each workflow for
   that commit (GitHub REST API, no token needed for public repositories);
2. confirms that the repository at that commit holds *this* export: every exported file
   (info.yaml, sources, tests, docs) is fetched and compared with the export's SHA-256.

A green run on a different version of the files does not count. NanoMuck never pushes
or submits anything; it only reads.
"""

from __future__ import annotations

import hashlib
import json
import re
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"
WORKFLOWS = ("gds", "docs", "test")
REPOSITORY = re.compile(r"^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$")
# Exported files whose content proves which export the repository holds.
COMPARED = re.compile(r"^(info\.yaml|src/.+|test/(test\.py|tb\.v|Makefile)|docs/info\.md)$")

Fetch = Callable[[str], bytes]


class GitHubError(ValueError):
    pass


def http_get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json", "User-Agent": "NanoMuck"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:  # noqa: S310 (fixed hosts)
            return response.read()
    except urllib.error.HTTPError as error:
        raise GitHubError(f"GitHub returned {error.code} for {url}") from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise GitHubError(f"Cannot reach GitHub: {error}") from error


def parse_repository(text: str) -> str:
    text = text.strip().removesuffix(".git").removesuffix("/")
    text = re.sub(r"^(https?://)?(www\.)?github\.com/", "", text)
    if not REPOSITORY.match(text):
        raise GitHubError("Enter the repository as owner/name or its github.com URL")
    return text


def fetch_results(repository: str, export_files: dict[str, str],
                  fetch: Fetch = http_get) -> dict[str, Any]:
    repo = json.loads(fetch(f"{API}/repos/{repository}"))
    if repo.get("private"):
        raise GitHubError("The repository is private; Tiny Tapeout needs a public repository")
    branch = repo.get("default_branch", "main")
    head = json.loads(fetch(f"{API}/repos/{repository}/commits/{branch}"))["sha"]
    runs = json.loads(fetch(f"{API}/repos/{repository}/actions/runs?head_sha={head}"
                            "&per_page=50")).get("workflow_runs", [])
    workflows: dict[str, dict[str, Any]] = {}
    for run in sorted(runs, key=lambda item: item.get("created_at", ""), reverse=True):
        name = (run.get("name") or "").lower()
        if name in WORKFLOWS and name not in workflows:
            workflows[name] = {"status": run.get("status"), "conclusion": run.get("conclusion"),
                               "url": run.get("html_url")}
    mismatched = []
    compared = sorted(name for name in export_files if COMPARED.match(name))
    for name in compared:
        try:
            content = fetch(f"{RAW}/{repository}/{head}/{name}")
        except GitHubError:
            mismatched.append(f"{name} (missing)")
            continue
        if hashlib.sha256(content).hexdigest() != export_files[name]:
            mismatched.append(name)
    return {"repository": repository, "commit": head, "branch": branch,
            "checkedAt": datetime.now(UTC).isoformat(), "workflows": workflows,
            "compared": len(compared), "mismatched": mismatched}


def verdict(github: dict[str, Any]) -> tuple[bool, str]:
    """(verified, detail) for the guide."""
    short = github["commit"][:7]
    if github["mismatched"]:
        return False, (f"GitHub {github['repository']}@{short} does not hold this export "
                       f"({', '.join(github['mismatched'][:3])} differ); push the export again.")
    states = []
    ok = True
    for name in WORKFLOWS:
        run = github["workflows"].get(name)
        if run is None:
            ok = False
            states.append(f"{name}: not run")
        elif run["status"] != "completed":
            ok = False
            states.append(f"{name}: {run['status']}")
        else:
            ok = ok and run["conclusion"] == "success"
            states.append(f"{name}: {run['conclusion']}")
    return ok, f"GitHub {github['repository']}@{short} holds this export; " + ", ".join(states)
