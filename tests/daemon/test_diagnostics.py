"""The local, redacted diagnostics bundle (checklist INS-8).

Everything runs against fakes of the runtime, the setup record, the toolchain and this PC (the real
readiness service with the fakes of test_readiness), so nothing starts a tool, reads the real
machine's logs or talks to a network. What these tests protect, in order of importance:

* nothing a person must not share is in a bundle: no source file, waveform or layout, and no
  identifier or secret from the redaction corpus;
* a bundle is exactly what was previewed, and its manifest holds the SHA-256 of every file;
* it is written only where it is allowed to be written, and never over another file;
* nothing is sent anywhere: no socket is opened while a bundle is previewed and exported.
"""

from __future__ import annotations

import ast
import asyncio
import hashlib
import json
import os
import re
import socket
import subprocess
import zipfile
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import diagnostics
from nanomuckd.diagnostics import (
    ENTRY_IDS,
    TOP,
    DiagnosticsRefused,
    DiagnosticsService,
    ExportRequest,
    PreviewRequest,
    Redactor,
    build_router,
    check_destination,
    is_secret_name,
)
from nanomuckd.models import Job, JobArtifact
from nanomuckd.repair import RepairLogEntry
from test_readiness import (
    FakeHost,
    FakeRuntime,
    FakeSetup,
    FakeToolchain,
    make_service,
    setup_state,
    tool_status,
)

NOW = datetime(2026, 11, 24, 10, 0, 0, tzinfo=UTC)
IDE = {"Origin": "http://localhost:1420"}
SOURCE_MARKER = "SOURCE_MARKER_MUST_NEVER_BE_BUNDLED"
WAVE_MARKER = "WAVEFORM_MARKER_MUST_NEVER_BE_BUNDLED"
GDS_MARKER = "LAYOUT_MARKER_MUST_NEVER_BE_BUNDLED"

# The person and the PC of the corpus. Every one of these must be gone from a bundle.
HOME = "C:\\Users\\Ada"
USER = "Ada"
MACHINE = "DESKTOP-4F2A9"
WSL_LOCATION = "D:\\NanoMuck\\WSL"
EMAIL = "ada@example.org"
ADDRESS = "10.1.2.3"
# Built at run time so the repository holds no string a secret scanner would take for a real key.
TOKEN = "ghp_" + "0123456789abcdef" * 3
BEARER = "abcdefghijklmnop" + "0123456789"
PASSWORD = "hunter" + "2"
PLANTED = [USER, MACHINE, EMAIL, ADDRESS, TOKEN, BEARER, PASSWORD, WSL_LOCATION, "proxy.corp"]


def found(planted: str, text: str) -> bool:
    """Whether ``planted`` is in ``text`` as a word of its own (a name is not 'in' metadata)."""
    return re.search(rf"(?<![A-Za-z0-9]){re.escape(planted)}(?![A-Za-z0-9])", text,
                     re.IGNORECASE) is not None


def redactor(locations: list[str] | None = None) -> Redactor:
    return Redactor(home=HOME, users=[USER], machines=[MACHINE],
                    wsl_locations=locations or [WSL_LOCATION])


# --------------------------------------------------------------------------------- the redactor

CORPUS: list[tuple[str, str]] = [
    # the user's home, in every spelling logs use
    ("C:\\Users\\Ada\\Documents\\chips\\counter.sbproj", "~\\Documents\\chips\\counter.sbproj"),
    ("c:/users/ada/documents/x", "~/documents/x"),
    ("C:\\\\Users\\\\Ada\\\\Documents", "~\\\\Documents"),
    ("/mnt/c/Users/Ada/proj", "~/proj"),
    ("\\\\?\\C:\\Users\\Ada\\x", "~\\x"),
    ("C:\\Users\\Ada\\OneDrive - Acme Ltd\\chips", "~\\OneDrive - <org>\\chips"),
    # other people's names in paths, and what is not a person
    ("C:\\Users\\Grace\\Documents", "C:\\Users\\<user>\\Documents"),
    ("/home/grace/.cache", "/home/<user>/.cache"),
    ("C:\\Users\\AdaLovelace\\x", "C:\\Users\\<user>\\x"),     # not the home: a longer name
    # a name of several words, when the path goes on or is in quotes
    ("C:\\Users\\Grace Hopper\\x", "C:\\Users\\<user>\\x"),
    ("C:\\\\Users\\\\Grace Hopper\\\\x", "C:\\\\Users\\\\<user>\\\\x"),
    ("/mnt/c/Users/Grace B. Hopper/x", "/mnt/c/Users/<user>/x"),
    ("open C:\\Users\\Jürgen Öztürk\\x now", "open C:\\Users\\<user>\\x now"),
    ('{"root": "C:/Users/Grace Hopper"}', '{"root": "C:/Users/<user>"}'),
    ("C:\\Users\\Grace was copied to E:\\x", "C:\\Users\\<user> was copied to E:\\x"),
    ("/home/grace wrote src/x", "/home/<user> wrote src/x"),
    ("C:\\Users\\Default User\\x", "C:\\Users\\Default User\\x"),
    # a name with an apostrophe or brackets, which Windows allows; the text around a path stays
    ("C:\\Users\\Grace O'Brien\\x", "C:\\Users\\<user>\\x"),
    ("C:\\Users\\O'Brien\\x", "C:\\Users\\<user>\\x"),
    ('{"root": "C:\\\\Users\\\\Grace O\'Brien"}', '{"root": "C:\\\\Users\\\\<user>"}'),
    ("C:\\Users\\Grace (Work)\\x", "C:\\Users\\<user>\\x"),
    ("/mnt/c/Users/Grace {at work}/x", "/mnt/c/Users/<user>/x"),
    ("'C:\\Users\\Grace' and 'D:\\x'", "'C:\\Users\\<user>' and 'D:\\x'"),
    ("['/mnt/c/Users/Grace','src/x']", "['/mnt/c/Users/<user>','src/x']"),
    ("(C:\\Users\\Grace) src/x", "(C:\\Users\\<user>) src/x"),
    ("C:\\Users\\Grace (see src/x)", "C:\\Users\\<user> (see src/x)"),
    ("C:\\Users\\Grace;D:\\tools", "C:\\Users\\<user>;D:\\tools"),
    ("/home/siliconbench/.cache", "/home/siliconbench/.cache"),
    ("C:\\Users\\Public\\Documents", "C:\\Users\\Public\\Documents"),
    ("/opt/home/foo", "/opt/home/foo"),
    # the names on their own
    ("Logged in as Ada on DESKTOP-4F2A9", "Logged in as <user> on <machine>"),
    ("Canada and adagio", "Canada and adagio"),                  # inside other words: untouched
    # the Linux disk's folder
    ("D:\\NanoMuck\\WSL\\ext4.vhdx", "<wsl-location>\\ext4.vhdx"),
    ("d:/nanomuck/wsl/", "<wsl-location>/"),
    ("/mnt/d/NanoMuck/WSL/ext4.vhdx", "<wsl-location>/ext4.vhdx"),
    # e-mail and addresses
    ("contact ada@example.org, bob.smith+tag@sub.corp.co.uk", "contact <email>, <email>"),
    ("connect to 10.1.2.3:8080 and 192.168.0.12", "connect to <ip>:8080 and <ip>"),
    ("127.0.0.1:8765 and 0.0.0.0 and 127.1.2.3", "127.0.0.1:8765 and 0.0.0.0 and 127.1.2.3"),
    ("WSL version: 2.3.26.0, Kernel version: 6.6.87.2-1, v1.2.3.4",
     "WSL version: 2.3.26.0, Kernel version: 6.6.87.2-1, v1.2.3.4"),
    ("1.2.3.4.5 and 999.1.1.1 and 300.2.3.4", "1.2.3.4.5 and 999.1.1.1 and 300.2.3.4"),
    ("fe80::1ff:fe23:4567:890a via 2001:db8::8a2e:370:7334", "<ip> via <ip>"),
    ("::1 and [::1]:8765 and ::", "::1 and [::1]:8765 and ::"),
    ("::ffff:192.168.1.1", "<ip>"),
    ("Time 12:30:45 and 10:30", "Time 12:30:45 and 10:30"),
    ("hardware aa:bb:cc:dd:ee:ff", "hardware <mac>"),
    ("S-1-5-21-1111111111-2222222222-3333333333-1001", "<sid>"),
    # secrets
    ("Authorization: Bearer abcdefghijklmnop123456", "Authorization: <secret>"),
    ('curl -H "Authorization: Bearer abc.def.ghi-123456" x',
     'curl -H "Authorization: Bearer <secret>" x'),
    ("Bearer abcdefghijklmnop123456", "Bearer <secret>"),
    ("GITHUB_TOKEN=" + TOKEN, "GITHUB_TOKEN=<secret>"),
    ('{"api_key": "0123456789abcdef0123456789abcdef", "user": "x"}',
     '{"api_key": "<secret>", "user": "x"}'),
    ("password=hunter2 --password hunter3 --api-key=abc123",
     "password=<secret> --password <secret> --api-key=<secret>"),
    ("secret: 'abc'", "secret: '<secret>'"),
    ("https://ada:pa55w0rd@git.example.org/x.git", "https://<credentials>@git.example.org/x.git"),
    ("x -----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY----- y",
     "x <private-key> y"),
    ("sk-" + "a1B2c3D4" * 5, "<secret>"),
    ("AKIA" + "ABCDEFGH12345678", "<secret>"),
    ("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJlMTIzNDU2", "<secret>"),
    ("HTTPS_PROXY=http://proxy.corp.example:8080, NO_PROXY=localhost",
     "HTTPS_PROXY=<proxy>, NO_PROXY=<proxy>"),
    # what must stay: digests, revisions, versions, plain words that merely contain a trigger
    ("sha256 " + "a3b1" * 16, "sha256 " + "a3b1" * 16),
    ("rev f24e0ea5db22 and LibreLane v3.0.14", "rev f24e0ea5db22 and LibreLane v3.0.14"),
    ("Yosys 0.62 (git sha1 7326bb7d6641, gcc 13.2.0-23ubuntu4)",
     "Yosys 0.62 (git sha1 7326bb7d6641, gcc 13.2.0-23ubuntu4)"),
    ('INFO: 127.0.0.1:51234 - "GET /api/v1/health HTTP/1.1" 200 OK',
     'INFO: 127.0.0.1:51234 - "GET /api/v1/health HTTP/1.1" 200 OK'),
    ("key: 3 and keyCount: 3 and NOPASSWD:ALL and ssh-keygen and tokenizer=fast",
     "key: 3 and keyCount: 3 and NOPASSWD:ALL and ssh-keygen and tokenizer=fast"),
    ("Basic checks passed; Bearer of news", "Basic checks passed; Bearer of news"),
    ("2026-11-24T10:00:00Z /opt/siliconbench/pdks/sky130A",
     "2026-11-24T10:00:00Z /opt/siliconbench/pdks/sky130A"),
]


@pytest.mark.parametrize(("text", "expected"), CORPUS)
def test_the_redaction_corpus(text: str, expected: str) -> None:
    assert redactor().scrub_text(text) == expected


@pytest.mark.parametrize(("text", "expected"), CORPUS)
def test_redacting_twice_changes_nothing_more(text: str, expected: str) -> None:
    once = redactor().scrub_text(text)
    assert redactor().scrub_text(once) == once


def test_a_planted_identifier_never_survives_in_any_spelling() -> None:
    text = "\n".join([
        f"user {USER} on {MACHINE} home {HOME}\\proj", f"mail {EMAIL} ip {ADDRESS}",
        f"token={TOKEN}", f"Authorization: Bearer {BEARER}", f"password={PASSWORD}",
        f"disk {WSL_LOCATION}\\ext4.vhdx", "proxy HTTPS_PROXY=http://proxy.corp.example:3128"])
    result = redactor().scrub_text(text)
    for planted in PLANTED:
        assert not found(planted, result), planted


def test_what_was_redacted_is_counted_by_rule() -> None:
    counts: Counter[str] = Counter()
    redactor().scrub_text(f"{HOME}\\x {EMAIL} {ADDRESS} token=abc C:\\Users\\Grace\\y", counts)
    assert counts == {"home": 1, "email": 1, "ip": 1, "secret": 1, "user-path": 1}


def test_data_is_redacted_by_value_by_key_and_by_the_name_of_the_field() -> None:
    counts: Counter[str] = Counter()
    data = {"token": "abc", "nested": [{"password": 12345, "path": f"{HOME}\\x"}], "ok": True,
            "tokenCount": 3, "secret": None, "key": 3, "apiKey": "zzz", "proxy": "http://p:1",
            f"{HOME}\\key": "v", "empty": "", "note": f"mail {EMAIL}"}
    result = redactor().scrub_data(data, counts)
    assert result == {
        "token": "<secret>", "nested": [{"password": "<secret>", "path": "~\\x"}], "ok": True,
        "tokenCount": 3, "secret": None, "key": 3, "apiKey": "<secret>", "proxy": "<proxy>",
        "~\\key": "v", "empty": "", "note": "mail <email>"}
    assert counts["secret"] == 3 and counts["proxy"] == 1


def test_the_value_of_a_secret_flag_in_a_command_is_masked_across_arguments() -> None:
    counts: Counter[str] = Counter()
    command = ["tool", "--password", "hunter3", "--out", "x", "-token", "abc", "--api-key=zzz",
               "API_KEY=qqq", "--token", "--verbose", "--secret", "<secret>"]
    assert redactor().scrub_data({"commands": [command]}, counts) == {"commands": [[
        "tool", "--password", "<secret>", "--out", "x", "-token", "<secret>",
        "--api-key=<secret>", "API_KEY=<secret>", "--token", "--verbose", "--secret",
        "<secret>"]]}
    assert counts["secret"] == 4


@pytest.mark.parametrize(("name", "secret"), [
    ("token", True), ("access_token", True), ("API_KEY", True), ("apiKey", True),
    ("x-api-key", True), ("clientSecret", True), ("password", True), ("PASSWD", True),
    ("pwd", True), ("passphrase", True), ("Authorization", True), ("cookie", True),
    ("key", True), ("ssh_key", True), ("sessionId", True),
    ("tokenCount", False), ("tokens", False), ("keyboard", False), ("pdk", False),
    ("name", False), ("NOPASSWD", False), ("", False)])
def test_which_field_names_say_secret(name: str, secret: bool) -> None:
    assert is_secret_name(name) is secret


def test_this_machines_own_names_come_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("USERNAME", "Katherine")
    monkeypatch.setenv("COMPUTERNAME", "LAB-PC-07")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: Path("C:/Users/Katherine")))
    monkeypatch.setattr("platform.node", lambda: "LAB-PC-07")
    result = Redactor.for_this_machine(["E:\\wsl"]).scrub_text(
        "C:\\Users\\Katherine\\chips by Katherine on LAB-PC-07 at E:\\wsl\\ext4.vhdx")
    assert result == "~\\chips by <user> on <machine> at <wsl-location>\\ext4.vhdx"


def test_names_shorter_than_three_characters_are_not_replaced_on_their_own() -> None:
    assert Redactor(users=["al"], machines=["pc"]).scrub_text("al went to the pc") \
        == "al went to the pc"


# ---------------------------------------------------------------------------------- the fixtures


def job_record(root: Path, number: int, *, logs: int = 3, status: str = "failed") -> Job:
    return Job(
        id=f"asic-{number:03d}", kind="asic_flow", projectRoot=str(root),
        projectName="Counter Lab", status=status, stage="complete",  # type: ignore[arg-type]
        createdAt=NOW - timedelta(hours=number), startedAt=NOW - timedelta(hours=number),
        commands=[["librelane", "--flow", "Classic", "--password", PASSWORD,
                   f"{HOME}\\chips\\config.json"]],
        toolVersions={"librelane": "3.0.14"}, inputFingerprint={"src/top.v": "a1", "src/b.v": "b2"},
        settingsDigest="d1g35t", error=f"Step 7 failed for {EMAIL}",
        logs=[f"line {index} token={TOKEN} from {ADDRESS} in {HOME}\\chips"
              for index in range(logs)],
        artifacts=[JobArtifact(name="top.gds", path="runs/x/top.gds",
                               mediaType="application/octet-stream")])


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "Counter Lab"
    (root / "src").mkdir(parents=True)
    (root / "counter.sbproj").write_text('{"name": "Counter Lab"}', encoding="utf-8")
    (root / "src" / "top.v").write_text(f"// {SOURCE_MARKER}\nmodule top; endmodule\n",
                                        encoding="utf-8")
    run = root / ".wafersmith" / "runs" / "asic-900"
    (run / "design").mkdir(parents=True)
    (run / "design" / "waves.vcd").write_text(WAVE_MARKER, encoding="utf-8")
    (run / "design" / "top.gds").write_text(GDS_MARKER, encoding="utf-8")
    on_disk = job_record(root, 9, logs=2).model_dump(mode="json")
    on_disk["id"] = "asic-900"
    (run / "job.json").write_text(json.dumps(on_disk), encoding="utf-8")
    pipeline = root / ".wafersmith" / "pipelines" / "pl-aaaaaaaaaaaa"
    pipeline.mkdir(parents=True)
    (pipeline / "pipeline.json").write_text(json.dumps({
        "schemaVersion": 1, "id": "pl-aaaaaaaaaaaa", "projectRoot": str(root),
        "createdAt": "2026-11-23T09:00:00+00:00", "completedAt": None, "status": "running",
        "phase": "build", "options": {"simulate": True, "toStep": None},
        "simulationJobId": "sim-1", "asicJobId": "asic-900", "error": None}), encoding="utf-8")
    (pipeline / "environment.json").write_text(json.dumps({
        "state": "unpinned", "source": "default", "runnable": True,
        "summary": f"unpinned: default bundle X for {EMAIL}", "verified": False,
        "bundle": {"id": "lts-test"}, "tools": {}, "problems": [], "resolvedAt": "2026-11-23",
        "lock": {"huge": "x" * 50}}), encoding="utf-8")
    return root


class FakeResolver:
    def __init__(self, fail: bool = False) -> None:
        self.fail, self.calls = fail, 0

    async def toolchains(self, refresh: bool = False) -> dict[str, Any]:
        if self.fail:
            raise OSError("no runtime")
        return {"manifests": [{"id": "lts-test", "status": "candidate"}],
                "installed": {"available": True, "tools": {"yosys": {"version": "0.62"}}},
                "match": {"bundleId": "lts-test", "exact": True}, "invalid": []}

    async def lock_status(self, project: Any) -> dict[str, Any]:
        self.calls += 1
        return {"state": "unpinned", "summary": "Not pinned.", "bundle": None, "lockSha256": None,
                "comparison": [{"kind": "tool", "id": "yosys", "result": "match", "pinned": None,
                                "installed": "0.62", "extra": "dropped"}],
                "problems": [], "installed": {"available": True}, "descriptorChanged": False,
                "options": ["not included"]}


class FakeProjects:
    def __init__(self, root: Path) -> None:
        self.root = root

    def open(self, path: str) -> Any:
        return SimpleNamespace(root=str(self.root), descriptorPath=path, descriptor={})


def make_bundle(tmp_path: Path, project: Path, *, readiness: Any = None, resolver: Any = "default",
                logs: bool = True, **options: Any) -> DiagnosticsService:
    setup = FakeSetup(setup_state(
        installLocation=WSL_LOCATION, status="failed", error=f"failed for {EMAIL}",
        distributionInstalled=True,
        logs=[f"Downloading for {USER} to {WSL_LOCATION}", f"Authorization: Bearer {BEARER}",
              f"mail {EMAIL} from {ADDRESS}", f"{HOME}\\AppData\\Local\\x on {MACHINE}"]))
    host = FakeHost(env={"HTTPS_PROXY": f"http://{USER}:{PASSWORD}@proxy.corp.example:3128"})
    ready = readiness or make_service(setup=setup, host=host)
    daemon_log = tmp_path / "state" / "logs" / "nanomuckd.log"
    daemon_log.parent.mkdir(parents=True, exist_ok=True)
    daemon_log.write_text("\n".join(f"INFO {index} {EMAIL} {ADDRESS} {HOME}\\x"
                                    for index in range(2000)) + "\n", encoding="utf-8")
    entries = [RepairLogEntry(
        id="r1", actionId="state-folder", title="Recreate", startedAt=NOW, finishedAt=NOW,
        outcome="done", message=f"Created {HOME}\\NanoMuck", details=[])]
    return DiagnosticsService(
        FakeRuntime(), setup, ready,
        resolver=FakeResolver() if resolver == "default" else resolver,
        projects=FakeProjects(project), jobs=lambda: [job_record(project, 1, logs=200),
                                                      job_record(project, 2, logs=4)],
        pipelines=SimpleNamespace(live_ids=lambda: set()), repair_log=lambda: entries,
        daemon_log=daemon_log if logs else None, state_root=tmp_path / "state",
        forbidden=[tmp_path / "install"], redactor=redactor, version="0.4.0-test",
        now=options.pop("now", lambda: NOW), **options)


def all_text(snapshot_entries: list[Any]) -> str:
    return "\n".join(entry.text for entry in snapshot_entries)


def of_project(project: Path, **options: Any) -> PreviewRequest:
    """The request the IDE sends while ``project`` is open."""
    return PreviewRequest(descriptorPath=str(project / "counter.sbproj"), **options)


# --------------------------------------------------------------------------------------- preview


async def test_the_preview_lists_every_entry_with_its_name_size_digest_and_redacted_preview(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    preview = await service.preview(PreviewRequest(descriptorPath=str(project / "counter.sbproj")))
    assert [entry.id for entry in preview.entries] == list(ENTRY_IDS)
    by_id = {entry.id: entry for entry in preview.entries}
    for entry in preview.entries:
        assert entry.name and entry.title and entry.source and entry.kind in {"facts", "record",
                                                                              "log"}
        if entry.available:
            assert entry.bytes > 0 and entry.preview and entry.included
            assert entry.sha256 and len(entry.sha256) == 64
            assert len(entry.preview) <= diagnostics.PREVIEW_CHARS + 2
    assert by_id["jobs"].name == "jobs.json" and by_id["setup-log"].name == "setup-log.txt"
    assert preview.totalBytes == sum(entry.bytes for entry in preview.entries if entry.available)
    assert {item["name"] for item in preview.alwaysIncluded} == {"README.txt", "manifest.json"}
    assert preview.network.startswith("Nothing is sent anywhere")
    assert "source files" in " ".join(preview.never)
    assert "not a guarantee" in preview.redaction["notice"]
    assert {rule["id"] for rule in preview.redaction["rules"]} >= {"home", "email", "secret"}


async def test_nothing_a_person_must_not_share_is_in_any_entry(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(of_project(project))
    text = all_text(snapshot.entries)
    for marker in (SOURCE_MARKER, WAVE_MARKER, GDS_MARKER, "top.gds", "waves.vcd", "module top"):
        assert marker not in text, marker
    for planted in PLANTED:
        assert not found(planted, text), planted
    for shown in ("<user>", "~", "<email>", "<secret>", "<ip>", "<wsl-location>", "<proxy>"):
        assert shown in text, shown


async def test_each_entry_says_what_was_redacted_in_it(tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    preview = await service.preview(PreviewRequest(descriptorPath=str(project / "counter.sbproj")))
    by_id = {entry.id: entry for entry in preview.entries}
    assert by_id["daemon-log"].redactions["email"] == 300      # the tail, not the whole log
    assert by_id["setup-log"].redactions.keys() >= {"secret", "email", "ip", "wsl-location"}
    assert by_id["jobs"].redactions["secret"] >= 3
    assert by_id["versions"].redactions == {}


async def test_an_entry_that_cannot_be_made_says_why_and_the_rest_are_still_made(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project, resolver=FakeResolver(fail=True), logs=False)
    preview = await service.preview(PreviewRequest())
    by_id = {entry.id: entry for entry in preview.entries}
    assert not by_id["toolchains"].available
    assert "Could not be collected: no runtime" in by_id["toolchains"].reason
    assert not by_id["daemon-log"].available and "console" in by_id["daemon-log"].reason
    assert by_id["toolchains"].included is False and by_id["toolchains"].sha256 is None
    assert by_id["versions"].available and by_id["readiness"].available


async def test_a_failing_readiness_check_leaves_an_entry_that_says_so(
        tmp_path: Path, project: Path) -> None:
    class Broken:
        async def report(self, **_: Any) -> Any:
            raise RuntimeError("the readiness check blew up")

        async def preflight(self, _: Any) -> Any:
            raise RuntimeError("no preflight")

    service = make_bundle(tmp_path, project, readiness=Broken())
    preview = await service.preview(PreviewRequest())
    by_id = {entry.id: entry for entry in preview.entries}
    assert "the readiness check blew up" in by_id["readiness"].reason
    assert "no preflight" in by_id["platform"].reason
    assert by_id["setup-record"].available


async def test_the_service_log_is_a_tail_and_says_how_much_was_left_out(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(PreviewRequest())
    log = next(entry for entry in snapshot.entries if entry.id == "daemon-log")
    lines = log.text.splitlines()
    assert lines[0] == "[1700 earlier lines are not included]"
    assert len(lines) == 301 and lines[-1].startswith("INFO 1999 <email> <ip> ~")


async def test_job_records_keep_metadata_and_the_last_lines_and_nothing_else(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(PreviewRequest(jobLimit=5, logLines=5))
    jobs = json.loads(next(e for e in snapshot.entries if e.id == "jobs").text)["jobs"]
    newest = jobs[0]
    assert newest["id"] == "asic-001" and newest["kind"] == "asic_flow"
    assert len(newest["logTail"]) == 5 and newest["logLinesTotal"] == 200
    assert newest["logTail"][-1].startswith("line 199 token=<secret> from <ip> in ~")
    assert newest["inputFileCount"] == 2 and newest["artifactCount"] == 1
    assert newest["commands"][0][:3] == ["librelane", "--flow", "Classic"]
    assert PASSWORD not in json.dumps(newest) and "<secret>" in newest["commands"][0]
    assert newest["project"]["root"].startswith("~") or "<user>" in newest["project"]["root"] \
        or "Counter Lab" in newest["project"]["root"]
    for left_out in ("artifacts", "metrics", "inputFingerprint"):
        assert left_out not in newest
    assert newest["settingsDigest"] == "d1g35t"


async def test_job_records_of_the_open_project_are_read_from_disk_and_limited(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(
        PreviewRequest(descriptorPath=str(project / "counter.sbproj"), jobLimit=10))
    ids = [job["id"] for job in json.loads(
        next(e for e in snapshot.entries if e.id == "jobs").text)["jobs"]]
    assert ids == ["asic-001", "asic-002", "asic-900"]           # memory first, then the disk
    limited = await service.snapshot(PreviewRequest(jobLimit=1))
    assert len(json.loads(next(e for e in limited.entries if e.id == "jobs").text)["jobs"]) == 1
    none = await service.snapshot(PreviewRequest(jobLimit=0))
    assert not next(e for e in none.entries if e.id == "jobs").available


async def test_pipeline_records_carry_their_environment_summary_not_the_whole_lock(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(of_project(project))
    entry = next(e for e in snapshot.entries if e.id == "pipelines")
    run = json.loads(entry.text)["pipelines"][0]
    assert run["id"] == "pl-aaaaaaaaaaaa" and run["status"] == "interrupted"   # no live task
    assert run["environment"]["state"] == "unpinned"
    assert "lock" not in run["environment"] and "<email>" in run["environment"]["summary"]


async def test_lock_states_come_from_the_resolver_without_project_sources(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(of_project(project))
    locks = json.loads(next(e for e in snapshot.entries if e.id == "locks").text)["projects"]
    assert locks[0]["state"] == "unpinned"
    assert locks[0]["comparison"] == [{"kind": "tool", "id": "yosys", "result": "match",
                                       "pinned": None, "installed": "0.62"}]
    assert "options" not in locks[0] and SOURCE_MARKER not in json.dumps(locks)


async def test_a_record_too_large_to_include_is_dropped_with_a_reason_not_cut_into_bad_json(
        tmp_path: Path, project: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(diagnostics, "MAX_ENTRY_BYTES", 600)
    service = make_bundle(tmp_path, project)
    snapshot = await service.snapshot(of_project(project))
    by_id = {entry.id: entry for entry in snapshot.entries}
    assert not by_id["readiness"].available and "Too large" in by_id["readiness"].reason
    assert by_id["readiness"].text == ""
    assert by_id["daemon-log"].available and by_id["daemon-log"].text.startswith(
        "[earlier lines are not included]")
    assert len(by_id["daemon-log"].data) <= 600 + 80


# ---------------------------------------------------------------------------------------- export


def unzip(path: Path) -> dict[str, bytes]:
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        return {name: archive.read(name) for name in archive.namelist()}


async def export_to(service: DiagnosticsService, folder: Path, include: list[str] | None = None,
                    **options: Any) -> Any:
    folder.mkdir(parents=True, exist_ok=True)
    return await service.export(ExportRequest(
        destination=str(folder), include=include or list(ENTRY_IDS), **options))


async def test_the_preview_shows_the_whole_text_of_a_long_entry(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    preview = await service.preview(of_project(project))
    snapshot = service._previews[preview.previewId]  # noqa: SLF001
    log = next(entry for entry in preview.entries if entry.id == "daemon-log")
    assert log.bytes > 5_000
    for entry, held in zip(preview.entries, snapshot.entries, strict=True):
        assert entry.preview == held.text and not entry.previewTruncated


async def test_the_zip_holds_the_chosen_files_a_readme_and_a_manifest_with_every_digest(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    result = await export_to(service, tmp_path / "out")
    saved = Path(result.path)
    assert saved.parent == (tmp_path / "out").resolve() and saved.name == result.fileName
    assert result.fileName == "nanomuck-diagnostics-20261124T100000Z.zip"
    assert result.bytes == saved.stat().st_size
    assert result.sha256 == hashlib.sha256(saved.read_bytes()).hexdigest()
    assert "Attach this file to your bug report" in result.nextStep
    members = unzip(saved)
    names = sorted(members)
    assert all(name.startswith(f"{TOP}/") for name in names)
    assert f"{TOP}/README.txt" in names and f"{TOP}/manifest.json" in names
    manifest = json.loads(members[f"{TOP}/manifest.json"])
    assert hashlib.sha256(members[f"{TOP}/manifest.json"]).hexdigest() == result.manifestSha256
    listed = {item["name"]: item for item in manifest["entries"]}
    assert set(listed) == {name for name in names if not name.endswith("manifest.json")}
    for name, item in listed.items():
        assert item["sha256"] == hashlib.sha256(members[name]).hexdigest()
        assert item["bytes"] == len(members[name])
    assert [entry.name for entry in result.entries] == sorted(listed)
    assert manifest["network"].startswith("Nothing is sent anywhere")
    assert manifest["createdAt"] == "2026-11-24T10:00:00Z"
    assert manifest["redactions"]["email"] > 0 and manifest["leftOut"] == []


async def test_what_is_saved_is_exactly_what_was_previewed(tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    preview = await service.preview(PreviewRequest(descriptorPath=str(project / "counter.sbproj")))
    result = await export_to(service, tmp_path / "out", previewId=preview.previewId)
    assert result.fromPreview is True
    saved = {entry.name: entry.sha256 for entry in result.entries}
    for entry in preview.entries:
        if entry.available:
            assert saved[f"{TOP}/{entry.name}"] == entry.sha256
    stale = await export_to(service, tmp_path / "out2", previewId="0" * 32)
    assert stale.fromPreview is False                     # unknown id: made again, said so


async def test_a_preview_expires(tmp_path: Path, project: Path) -> None:
    clock = [1000.0]
    service = make_bundle(tmp_path, project, clock=lambda: clock[0])
    preview = await service.preview(PreviewRequest())
    clock[0] += diagnostics.SNAPSHOT_SECONDS + 1
    result = await export_to(service, tmp_path / "out", previewId=preview.previewId)
    assert result.fromPreview is False


async def test_only_two_previews_are_kept(tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    first = await service.preview(PreviewRequest())
    await service.preview(PreviewRequest())
    await service.preview(PreviewRequest())
    assert first.previewId not in service._previews and len(service._previews) == 2


async def test_the_export_is_deterministic_apart_from_its_timestamp_field(
        tmp_path: Path, project: Path) -> None:
    moment = [NOW]
    service = make_bundle(tmp_path, project, now=lambda: moment[0])
    preview_moment = await service.preview(PreviewRequest())
    first_export = await export_to(service, tmp_path / "a", previewId=preview_moment.previewId)
    moment[0] = NOW + timedelta(days=3, minutes=7)
    second_export = await export_to(service, tmp_path / "b", previewId=preview_moment.previewId)
    first, second = unzip(Path(first_export.path)), unzip(Path(second_export.path))
    assert first.keys() == second.keys()
    differing = [name for name in first if first[name] != second[name]]
    assert differing == [f"{TOP}/manifest.json"]
    one, two = (json.loads(item[f"{TOP}/manifest.json"]) for item in (first, second))
    assert one["createdAt"] != two["createdAt"]
    one.pop("createdAt"), two.pop("createdAt")
    assert one == two
    with zipfile.ZipFile(first_export.path) as archive:
        assert {info.date_time for info in archive.infolist()} == {diagnostics.ZIP_STAMP}
        assert [info.filename for info in archive.infolist()] == sorted(first)


async def test_the_person_can_leave_entries_out(tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    result = await export_to(service, tmp_path / "out", include=["versions", "setup-log"])
    names = sorted(unzip(Path(result.path)))
    assert names == [f"{TOP}/README.txt", f"{TOP}/manifest.json", f"{TOP}/setup-log.txt",
                     f"{TOP}/versions.json"]


async def test_an_unavailable_entry_that_was_asked_for_is_listed_as_left_out(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project, logs=False)
    result = await export_to(service, tmp_path / "out", include=["versions", "daemon-log"])
    assert [item["id"] for item in result.skipped] == ["daemon-log"]
    manifest = json.loads(unzip(Path(result.path))[f"{TOP}/manifest.json"])
    assert manifest["leftOut"][0]["id"] == "daemon-log"
    with pytest.raises(DiagnosticsRefused, match="None of the chosen items"):
        await export_to(service, tmp_path / "out", include=["daemon-log"])


async def test_an_unknown_item_is_refused_before_anything_is_written(
        tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    with pytest.raises(DiagnosticsRefused, match="Unknown bundle item: passwords"):
        await export_to(service, tmp_path / "out", include=["versions", "passwords"])
    assert not list((tmp_path / "out").glob("*"))


async def test_a_bundle_never_overwrites_another_file(tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    first = await export_to(service, tmp_path / "out", include=["versions"])
    second = await export_to(service, tmp_path / "out", include=["versions"])
    assert first.fileName == "nanomuck-diagnostics-20261124T100000Z.zip"
    assert second.fileName == "nanomuck-diagnostics-20261124T100000Z-2.zip"
    assert Path(first.path).read_bytes() != b"" and Path(first.path) != Path(second.path)


async def test_a_bundle_that_cannot_be_finished_leaves_no_broken_file(
        tmp_path: Path, project: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    service = make_bundle(tmp_path, project)

    def failing(_: int) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(os, "fsync", failing)
    with pytest.raises(DiagnosticsRefused, match="could not be written: disk full") as refused:
        await export_to(service, tmp_path / "out", include=["versions"])
    assert refused.value.status == 500
    assert not list((tmp_path / "out").glob("*.zip"))


# ----------------------------------------------------------------------------- where it may write


def refusal(raw: str, forbidden: list[Path]) -> str:
    with pytest.raises(DiagnosticsRefused) as refused:
        check_destination(raw, forbidden)
    return str(refused.value)


def test_a_destination_must_be_a_real_existing_folder(tmp_path: Path) -> None:
    assert check_destination(str(tmp_path), []) == tmp_path.resolve()
    assert "Choose a folder" in refusal("", [])
    assert "full folder path" in refusal("relative\\folder", [])
    assert "cannot be used" in refusal(str(tmp_path / "missing"), [])
    file = tmp_path / "a.txt"
    file.write_text("x", encoding="utf-8")
    assert "not a folder" in refusal(str(file), [])
    assert "Choose a folder" in refusal("C:\\x\x00y", [])


def test_a_destination_inside_a_projects_run_records_is_refused(tmp_path: Path) -> None:
    for sub in (".wafersmith", ".wafersmith/runs/asic-1", ".Wafersmith/pipelines"):
        folder = tmp_path / "proj" / sub
        folder.mkdir(parents=True)
        assert ".wafersmith folder" in refusal(str(folder), [])
    sibling = tmp_path / "proj" / "reports"
    sibling.mkdir()
    assert check_destination(str(sibling), []) == sibling.resolve()   # the project itself is fine


def test_a_destination_inside_the_installation_or_its_settings_is_refused(tmp_path: Path) -> None:
    install, state = tmp_path / "Programs" / "NanoMuck", tmp_path / "state"
    (install / "resources").mkdir(parents=True)
    (state / "logs").mkdir(parents=True)
    for folder in (install, install / "resources", state, state / "logs"):
        assert "installation or its settings" in refusal(str(folder), [install, state])
    other = tmp_path / "Programs" / "NanoMuckNotes"
    other.mkdir()
    assert check_destination(str(other), [install, state]) == other.resolve()  # a longer name


def make_link(link: Path, target: Path) -> str:
    """A folder link to ``target``: a symbolic link where the account may make one, and on Windows a
    junction (which needs no privilege) where it may not. Skips the test if neither can be made."""
    try:
        link.symlink_to(target, target_is_directory=True)
        return "symbolic link"
    except (OSError, NotImplementedError):
        pass
    if os.name == "nt":
        made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                              capture_output=True, check=False)
        if made.returncode == 0 and link.exists():
            return "junction"
    pytest.skip("this account can make neither a symbolic link nor a junction")


def test_a_link_into_a_protected_folder_does_not_get_around_the_rule(tmp_path: Path) -> None:
    protected = tmp_path / "proj" / ".wafersmith"
    protected.mkdir(parents=True)
    link = tmp_path / "innocent"
    kind = make_link(link, protected)
    assert ".wafersmith folder" in refusal(str(link), []), kind


def test_a_link_into_the_installation_does_not_get_around_the_rule_either(tmp_path: Path) -> None:
    install = tmp_path / "Programs" / "NanoMuck"
    install.mkdir(parents=True)
    link = tmp_path / "shortcut"
    kind = make_link(link, install)
    assert "installation or its settings" in refusal(str(link), [install]), kind


def test_the_services_own_folders_are_always_protected(tmp_path: Path) -> None:
    roots = diagnostics.install_roots(tmp_path / "state")
    assert tmp_path / "state" in roots and Path(diagnostics.__file__).resolve().parent in roots


# --------------------------------------------------------------------------------- the routes


def api(tmp_path: Path, project: Path, **options: Any) -> TestClient:
    """The two routes around a bundle service built from fakes; only an IDE origin may export."""
    service = make_bundle(tmp_path, project, **options)
    router = build_router(None, None, None, service=service,
                          origin_allowed=lambda origin, host: origin == "http://localhost:1420")
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def test_the_routes_return_the_documented_shapes(tmp_path: Path, project: Path) -> None:
    client = api(tmp_path, project)
    with client:
        preview = client.post("/api/v1/diagnostics/preview", json={})
    assert preview.status_code == 200
    body = preview.json()
    assert set(body) == {"previewId", "generatedAt", "expiresInSeconds", "entries", "totalBytes",
                         "alwaysIncluded", "redaction", "never", "network"}
    assert set(body["entries"][0]) == {"id", "name", "title", "source", "kind", "available",
                                       "reason", "included", "bytes", "lines", "sha256",
                                       "preview", "previewTruncated", "redactions"}


def test_preview_needs_no_ide_origin_but_export_does(tmp_path: Path, project: Path) -> None:
    out = tmp_path / "out"
    out.mkdir()
    body = {"destination": str(out), "include": ["versions"]}
    with api(tmp_path, project) as client:
        assert client.post("/api/v1/diagnostics/preview", json={}).status_code == 200
        refused = client.post("/api/v1/diagnostics/export", json=body)
        assert refused.status_code == 403
        assert refused.json()["detail"] == "Use this action from the NanoMuck IDE"
        foreign = client.post("/api/v1/diagnostics/export", json=body,
                              headers={"Origin": "https://evil.example"})
        assert foreign.status_code == 403
        assert not list(out.glob("*"))
        saved = client.post("/api/v1/diagnostics/export", json=body, headers=IDE)
        assert saved.status_code == 200
        assert set(saved.json()) == {"path", "fileName", "bytes", "sha256", "manifestSha256",
                                     "createdAt", "entries", "skipped", "fromPreview", "nextStep"}
        assert Path(saved.json()["path"]).is_file()
        bad = client.post("/api/v1/diagnostics/export", headers=IDE,
                          json={"destination": str(tmp_path / "nope"), "include": ["versions"]})
        assert bad.status_code == 400 and "cannot be used" in bad.json()["detail"]
        empty = client.post("/api/v1/diagnostics/export", headers=IDE,
                            json={"destination": str(out), "include": []})
        assert empty.status_code == 422
        extra = client.post("/api/v1/diagnostics/preview", json={"destination": "x"})
        assert extra.status_code == 422


# ---------------------------------------------------------------------- nothing is sent anywhere


class NetworkTouched(AssertionError):
    pass


async def test_no_network_call_is_made_while_a_bundle_is_previewed_and_exported(
        tmp_path: Path, project: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import http.client
    import urllib.request

    service = make_bundle(tmp_path, project)
    calls: list[str] = []

    def refuse(name: str) -> Any:
        def inner(*_: Any, **__: Any) -> Any:
            calls.append(name)
            raise NetworkTouched(name)
        return inner

    for owner, attribute in ((socket.socket, "connect"), (socket.socket, "connect_ex"),
                             (socket, "create_connection"), (socket, "getaddrinfo"),
                             (socket, "gethostbyname"), (http.client.HTTPConnection, "connect"),
                             (urllib.request, "urlopen")):
        monkeypatch.setattr(owner, attribute, refuse(f"{owner.__name__}.{attribute}"))
    preview = await service.preview(PreviewRequest(descriptorPath=str(project / "counter.sbproj")))
    await export_to(service, tmp_path / "out", previewId=preview.previewId)
    await export_to(service, tmp_path / "out", include=["jobs", "readiness"])
    assert calls == []


@pytest.mark.parametrize("module", ["diagnostics.py", "repair.py"])
def test_the_modules_import_no_network_library(module: str) -> None:
    source = (Path(diagnostics.__file__).parent / module).read_text(encoding="utf-8")
    forbidden = {"socket", "ssl", "http", "urllib", "urllib3", "requests", "httpx", "aiohttp",
                 "websockets", "smtplib", "ftplib", "telnetlib", "xmlrpc", "webbrowser"}
    imported: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module.split(".")[0])
    assert imported & forbidden == set(), imported & forbidden


# ----------------------------------------------------------------- the real app, wired together


def test_the_real_app_serves_the_bundle_routes_even_while_an_installation_blocks_changes(
        monkeypatch: pytest.MonkeyPatch) -> None:
    from nanomuckd import app as daemon

    async def fake_preview(options: PreviewRequest) -> Any:
        return diagnostics.DiagnosticsPreview(
            previewId="f" * 32, generatedAt=NOW, expiresInSeconds=1, entries=[], totalBytes=0,
            redaction={}, never=[], network="x")

    monkeypatch.setattr(daemon.diagnostics_api.service, "preview", fake_preview)
    monkeypatch.setattr(daemon.installation_gate, "locked", lambda: True)
    with TestClient(daemon.app) as client:
        assert client.post("/api/v1/diagnostics/preview", json={}).status_code == 200
        blocked = client.post("/api/v1/projects/open", json={"descriptorPath": "x"})
        assert blocked.status_code == 409 and "installation is active" in blocked.json()["detail"]
        repair = client.post("/api/v1/repair/run", headers=IDE,
                             json={"actionIds": ["state-folder"], "acknowledged": True})
        assert repair.status_code == 409 and "installation is active" in repair.json()["detail"]


def test_the_real_apps_export_route_refuses_a_caller_without_an_ide_origin(
        tmp_path: Path) -> None:
    from nanomuckd import app as daemon

    with TestClient(daemon.app) as client:
        body = {"destination": str(tmp_path), "include": ["versions"]}
        refused = client.post("/api/v1/diagnostics/export", json=body)
        assert refused.status_code == 403
        assert refused.json()["detail"] == "Use this action from the NanoMuck IDE"
        inside = client.post("/api/v1/diagnostics/export", headers=IDE, json={
            "destination": str(Path(diagnostics.__file__).parent), "include": ["versions"]})
        assert inside.status_code == 400
        assert "installation or its settings" in inside.json()["detail"]


async def test_two_exports_at_once_make_two_different_files(tmp_path: Path, project: Path) -> None:
    service = make_bundle(tmp_path, project)
    (tmp_path / "out").mkdir()
    one, two = await asyncio.gather(
        export_to(service, tmp_path / "out", include=["versions"]),
        export_to(service, tmp_path / "out", include=["versions"]))
    assert one.path != two.path and len(list((tmp_path / "out").glob("*.zip"))) == 2


async def test_the_tool_status_of_the_doctor_is_in_the_bundle(
        tmp_path: Path, project: Path) -> None:
    setup = FakeSetup(setup_state())
    ready = make_service(setup=setup, toolchain=FakeToolchain(tool_status(("cace",))))
    service = make_bundle(tmp_path, project, readiness=ready)
    snapshot = await service.snapshot(PreviewRequest())
    doctor = json.loads(next(e for e in snapshot.entries if e.id == "doctor").text)
    assert [tool["id"] for tool in doctor["tools"] if not tool["available"]] == ["cace"]
    assert {check["id"] for check in doctor["checks"]} == {"oom_policy", "swap"}
