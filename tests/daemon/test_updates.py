"""App and daemon updates (checklist UPD-1, UPD-2 and UPD-3; docs/UPDATES.md).

What this file proves, and what it cannot:

* the release pair: the health answer carries the pair, the pair check says match, compatible,
  restart, repair or unknown, and it reuses the readiness report's own comparison of the builds;
* the person's update setting (notify, install when idle, off), kept beside the other per-user
  settings and never in a project, surviving a restart, and surviving a damaged or newer file;
* the activity answer the shell and the window ask before an update is applied: one test for every
  kind of reason, one for an unreadable source (which must never read as idle), and one for the
  real managers of the daemon, so a renamed attribute cannot silently turn a build into "idle";
* the manifest builder (scripts/make-update-manifest.py): the shape the Tauri updater reads, the
  platform keys, a signature file for every installer, and a refusal of every unsigned, mis-signed,
  tampered or placeholder input. Keys used here are generated inside the tests and are never real;
* source-level facts about the desktop shell (the plugin is pinned, the window has no updater
  permission, the shipped key and address are placeholders that fail closed).

What it cannot prove: that the real Tauri updater plugin verifies a signature, downloads or
installs (that needs a signed installer on a clean machine: evidence class C in docs/UPDATES.md),
and that "off" makes no request on the wire (the shell's refusal is tested in
src-tauri/src/updates.rs and the window's in app/src/ide/updates.test.ts; the daemon never
contacts an update server, which is the static test below).
"""

from __future__ import annotations

import ast
import asyncio
import base64
import hashlib
import importlib.util
import json
import os
import re
import sys
import threading
import typing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nanomuckd import __version__, build_info, design_suite, readiness
from nanomuckd import app as daemon_app
from nanomuckd.models import HealthResponse, Job, ProjectInfo, ToolLaunch
from nanomuckd.tests_run import Listed, ListManager
from nanomuckd.updates import activity as act
from nanomuckd.updates import compat, policy
from nanomuckd.updates.api import build_router
from nanomuckd.updates.policy import (
    CHANNELS,
    MODES,
    ApplyingRecord,
    CheckRecord,
    SettingsPatch,
    UpdateStore,
)
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "make-update-manifest.py"
EVIL = "https://evil.example"
LOOPBACK = "http://127.0.0.1:8765"
IDE_ORIGIN = "http://tauri.localhost"
T0 = datetime(2026, 11, 24, 9, 0, tzinfo=UTC)
SETTINGS = "/api/v1/updates/settings"
LAST_CHECK = "/api/v1/updates/last-check"
APPLYING = "/api/v1/updates/applying"
PAIR = "/api/v1/updates/pair"
ACTIVITY = "/api/v1/activity"


# ================================================================================== versions


SEMVER_ORDER = [  # Semantic Versioning 2.0.0, section 11: each is below the next
    "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2",
    "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0",
]


def test_version_precedence_follows_semver():
    for lower, higher in zip(SEMVER_ORDER, SEMVER_ORDER[1:], strict=False):
        assert compat.compare_versions(lower, higher) == -1, (lower, higher)
        assert compat.compare_versions(higher, lower) == 1, (higher, lower)
        assert compat.compare_versions(lower, lower) == 0
    compare = compat.compare_versions
    assert compare("0.4.0-alpha.5", "0.4.0-alpha.4") == 1
    assert compare("0.4.0-alpha.10", "0.4.0-alpha.9") == 1        # numbers, not text
    assert compare("0.4.0", "0.4.0-alpha.5") == 1                  # above its own pre-releases
    assert compare("0.4.1", "0.4.0") == 1
    assert compare("1.0.0+build.5", "1.0.0+build.9") == 0          # build metadata is ignored
    assert compare("0.10.0", "0.9.0") == 1


@pytest.mark.parametrize("text", [
    "", None, "1.2", "v1.2.3", "1.2.3.4", "01.2.3", "1.2.3-", "1.2.3-01", "latest",
    "1.2.3-alpha..1", "unknown", " ", "1.2.3 beta",
])
def test_a_text_that_is_not_a_version_is_not_compared(text):
    assert compat.Version.parse(text) is None
    assert compat.compare_versions(text, "1.2.3") is None
    assert compat.compare_versions("1.2.3", text) is None


def test_the_service_version_is_a_version_it_can_compare():
    assert compat.Version.parse(__version__) is not None


@pytest.mark.parametrize("version, policy_name, low, high", [
    ("0.4.0-alpha.5", "exact", "0.4.0-alpha.5", "0.4.0-alpha.5"),   # a pre-release: itself only
    ("0.4.0", "exact", "0.4.0", "0.4.0"),                           # so is every 0.x release
    ("1.2.3", "minor", "1.2.0", "1.2.*"),                           # from 1.0: the same minor line
    ("2.0.0-rc.1", "exact", "2.0.0-rc.1", "2.0.0-rc.1"),
    ("not-a-version", "exact", "not-a-version", "not-a-version"),
])
def test_the_compatible_shell_range(version, policy_name, low, high):
    found = compat.compatible_shell_range(version)
    assert (found.policy, found.min, found.max) == (policy_name, low, high)


def test_range_membership_is_exact_before_one_point_zero_and_by_minor_after():
    exact = compat.compatible_shell_range("0.4.0-alpha.5")
    assert exact.contains("0.4.0-alpha.5") is True
    assert exact.contains("0.4.0-alpha.4") is False
    assert exact.contains("0.4.0") is False
    assert exact.contains("garbage") is None
    minor = compat.compatible_shell_range("1.2.3")
    assert minor.contains("1.2.0") is True and minor.contains("1.2.9") is True
    assert minor.contains("1.3.0") is False and minor.contains("2.2.0") is False
    assert minor.contains(None) is None


# ====================================================================================== pair


def pair(**changes: Any) -> compat.PairReport:
    values: dict[str, Any] = dict(
        app_version="0.4.0-alpha.5", app_revision="abc1234", daemon_version="0.4.0-alpha.5",
        daemon_revision="abc1234", started_at=T0, now=T0 + timedelta(hours=1))
    values.update(changes)
    return compat.assess_pair(**values)


def test_the_same_build_is_a_match():
    report = pair()
    assert report.state == "match" and report.inRange is True
    assert report.nextStep == "Nothing to do."
    assert report.compatibleShell.policy == "exact"


def test_a_pair_with_different_releases_of_one_compatible_line_is_compatible():
    report = pair(app_version="1.2.0", daemon_version="1.2.3")
    assert report.state == "compatible" and report.inRange is True
    assert "different releases of one compatible line" in report.message
    assert "1.2.0 to 1.2.*" in report.message


def test_an_update_applied_after_the_service_started_says_restart():
    report = pair(app_version="0.4.0-alpha.6", app_revision="def5678",
                  applying=("0.4.0-alpha.6", T0 + timedelta(minutes=30)))
    assert report.state == "restart"
    assert report.title == "Restart to finish the update"
    assert "0.4.0-alpha.6" in report.message and "0.4.0-alpha.5" in report.message
    assert "Quit NanoMuck completely" in report.nextStep


@pytest.mark.parametrize("applying", [
    None,                                                     # nothing was applied
    ("0.4.0-alpha.7", T0 + timedelta(minutes=30)),            # an update to another release
    ("0.4.0-alpha.6", T0 - timedelta(hours=2)),               # applied before this service started
    ("not-a-version", T0 + timedelta(minutes=30)),
])
def test_a_mismatch_nothing_explains_says_repair(applying):
    report = pair(app_version="0.4.0-alpha.6", app_revision="def5678", applying=applying)
    assert report.state == "repair"
    assert report.title == "Repair the installation"
    assert "install the newest build again" in report.nextStep
    assert "projects, results and Linux runtime" in report.nextStep      # what repairing keeps


def test_the_same_version_from_another_build_is_a_repair_not_a_match():
    report = pair(app_revision="def5678")
    assert report.state == "repair"
    assert "abc1234" in report.message and "def5678" in report.message


def test_what_cannot_be_compared_stays_unknown():
    assert pair(app_version=None, app_revision=None).state == "unknown"
    missing = pair(daemon_revision="unknown")           # versions match, one build is unreadable
    assert missing.state == "unknown" and missing.inRange is True
    assert pair(app_version="  ", app_revision="").app.reported is False


def test_the_pair_verdict_is_the_readiness_comparison_not_a_second_one(monkeypatch):
    facts = readiness.Facts(
        daemon=readiness.DaemonInfo("0.4.0-alpha.5", "abc1234", 1, 0.0, "", ""),
        app_version="0.4.0-alpha.6", app_revision="def5678",
        runtime=readiness.Outcome(None, "was not read"),
        setup=readiness.Outcome(None, "was not read"),
        tools=None, pdk=None, pdk_id=readiness.DEFAULT_PDK)
    expected = readiness.app_component(facts)
    report = pair(app_version="0.4.0-alpha.6", app_revision="def5678")
    assert (report.readiness.state, report.readiness.summary, report.readiness.detail) == (
        expected.state, expected.summary, expected.detail)
    # And the verdict follows whatever readiness says: swap its judgement and the pair follows.
    monkeypatch.setattr(readiness, "app_component",
                        lambda facts: readiness._component("app", "ready", "SENTINEL"))
    swapped = pair(app_version="9.9.9")
    assert swapped.state == "match" and swapped.message == "SENTINEL"
    assert "same_commit" not in Path(compat.__file__).read_text(encoding="utf-8")


def test_health_and_pair_share_one_api_version():
    assert compat.API_VERSION == HealthResponse.model_fields["apiVersion"].default
    info = compat.release_info(version="0.4.0-alpha.5", revision="abc1234")
    assert info.appVersion == info.daemonVersion == "0.4.0-alpha.5"
    assert info.compatibleShell.model_dump() == {
        "min": "0.4.0-alpha.5", "max": "0.4.0-alpha.5", "policy": "exact"}


# =================================================================================== settings


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def store(tmp_path, clock) -> UpdateStore:
    return UpdateStore(tmp_path / "settings", now=clock)


def test_the_default_is_notify_with_automatic_checks_on(store):
    stored = store.read()
    assert stored.settings.mode == "notify"
    assert stored.settings.automaticChecks is True
    assert stored.settings.channel == "lts"
    assert stored.lastCheck is None and stored.applying is None and stored.problem is None
    assert stored.location.endswith("updates.json")
    assert not store.path.exists()                  # reading never creates the file


def test_every_mode_persists_and_a_new_store_reads_it(tmp_path, clock):
    first = UpdateStore(tmp_path, now=clock)
    for mode in MODES:
        saved = first.update_settings(SettingsPatch(mode=mode))
        assert saved.settings.mode == mode
        again = UpdateStore(tmp_path, now=clock).read()              # a restart
        assert again.settings.mode == mode
        assert again.settings.automaticChecks is (mode != "off")     # only off never checks


def test_the_channel_is_kept_for_display_and_changes_nothing_else(store):
    store.update_settings(SettingsPatch(mode="install_when_idle"))
    for channel in CHANNELS:
        stored = store.update_settings(SettingsPatch(channel=channel))
        assert (stored.settings.channel, stored.settings.mode) == (channel, "install_when_idle")
    with pytest.raises(ValidationError):
        SettingsPatch(channel="nightly")


def test_a_choice_that_is_not_a_mode_is_refused():
    for bad in ("always", "INSTALL_WHEN_IDLE", "", 7):
        with pytest.raises(ValidationError):
            SettingsPatch(mode=bad)                                   # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        SettingsPatch(mode="off", automaticChecks=True)               # type: ignore[call-arg]


def test_an_empty_patch_writes_nothing(store):
    store.update_settings(SettingsPatch())
    assert not store.path.exists()


def test_settings_live_beside_other_user_settings_and_never_in_a_project(tmp_path, monkeypatch):
    base = tmp_path / "user-settings"
    project = tmp_path / "project"
    project.mkdir()
    (project / "demo.sbproj").write_text("{}", encoding="utf-8")
    before = sorted(path.name for path in project.rglob("*"))
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(base))
    UpdateStore().update_settings(SettingsPatch(mode="off"))
    UpdateStore().record_check(CheckRecord(outcome="up_to_date"))
    assert (base / "updates.json").is_file()
    assert sorted(path.name for path in project.rglob("*")) == before    # the project is untouched
    assert not list(project.rglob("updates.json"))
    # The same folder rule as the private tool bindings, which are kept out of projects too.
    assert design_suite.binding_path(project).parent.parent == policy.settings_directory() == base
    monkeypatch.delenv("NANOMUCK_SETTINGS_DIR")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    assert policy.settings_directory() == tmp_path / "local" / "NanoMuck"
    assert design_suite.binding_path(project).parent.parent == policy.settings_directory()


def test_a_damaged_file_gives_defaults_says_so_and_is_set_aside_by_the_next_write(store):
    store.path.parent.mkdir(parents=True)
    store.path.write_text("{ this is not json", encoding="utf-8")
    stored = store.read()
    assert stored.settings.mode == "notify" and "not valid JSON" in (stored.problem or "")
    saved = store.update_settings(SettingsPatch(mode="off"))
    aside = store.path.with_name("updates.json.corrupt")
    assert aside.read_text(encoding="utf-8") == "{ this is not json"
    assert "set aside as updates.json.corrupt" in (saved.problem or "")
    assert UpdateStore(store.path.parent).read().settings.mode == "off"
    assert UpdateStore(store.path.parent).read().problem is None


@pytest.mark.parametrize("content, mode, mentions", [
    ({"settings": {"mode": "always_install"}}, "notify", "always_install"),
    ({"settings": {"mode": 7}}, "notify", "7"),
    ({"settings": {"mode": "off", "channel": "nightly"}}, "off", "nightly"),
    ({"settings": ["off"]}, "notify", None),
    ([], "notify", "expected shape"),
])
def test_a_value_this_version_does_not_know_is_not_trusted(store, content, mode, mentions):
    store.path.parent.mkdir(parents=True)
    store.path.write_text(json.dumps(content), encoding="utf-8")
    stored = store.read()
    assert stored.settings.mode == mode
    assert stored.settings.automaticChecks is (mode != "off")
    if mentions:
        assert mentions in (stored.problem or "")


def test_a_file_written_by_a_newer_version_keeps_what_this_one_does_not_know(store):
    store.path.parent.mkdir(parents=True)
    store.path.write_text(json.dumps({
        "schemaVersion": 7, "futureKey": {"a": 1},
        "settings": {"mode": "off", "extra": True}}), encoding="utf-8")
    store.update_settings(SettingsPatch(channel="preview"))
    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["futureKey"] == {"a": 1} and raw["settings"]["extra"] is True
    assert raw["settings"]["mode"] == "off" and raw["settings"]["channel"] == "preview"
    assert raw["schemaVersion"] == 7                       # not claimed as this version's own


def test_a_write_is_atomic_and_leaves_no_temporary_file(store, monkeypatch):
    store.update_settings(SettingsPatch(mode="off"))
    original = store.path.read_text(encoding="utf-8")

    def fail(source, target):
        raise OSError("disk full")
    monkeypatch.setattr(policy.os, "replace", fail)
    with pytest.raises(OSError, match="disk full"):
        store.update_settings(SettingsPatch(mode="install_when_idle"))
    monkeypatch.undo()
    assert store.path.read_text(encoding="utf-8") == original      # the old file is intact
    assert [path.name for path in store.path.parent.iterdir()] == ["updates.json"]


def test_a_file_held_by_a_scanner_is_retried(store, monkeypatch):
    real_replace, attempts = os.replace, []

    def flaky(source, target):
        attempts.append(1)
        if len(attempts) <= 2:
            raise PermissionError("the file is in use")
        return real_replace(source, target)
    monkeypatch.setattr(policy.os, "replace", flaky)
    monkeypatch.setattr(policy.time, "sleep", lambda seconds: None)
    assert store.update_settings(SettingsPatch(mode="off")).settings.mode == "off"
    assert len(attempts) == 3


def test_the_last_check_is_recorded_with_the_services_clock_and_survives_a_restart(store, clock):
    clock.now = T0 + timedelta(minutes=5)
    saved = store.record_check(CheckRecord(outcome="available", trigger="manual", version="0.4.1",
                                           message="Version 0.4.1 is available."))
    assert saved.lastCheck is not None and saved.lastCheck.at == clock.now
    again = UpdateStore(store.path.parent).read().lastCheck
    assert again is not None and again.outcome == "available" and again.version == "0.4.1"
    assert again.trigger == "manual" and again.at.tzinfo is not None
    with pytest.raises(ValidationError):
        CheckRecord(outcome="installed")                                # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckRecord(outcome="failed", message="x" * 601)
    with pytest.raises(ValidationError):
        CheckRecord(outcome="failed", at=T0)                            # type: ignore[call-arg]


def test_changing_the_mode_keeps_the_last_check_and_the_other_way_round(store):
    store.record_check(CheckRecord(outcome="up_to_date"))
    store.update_settings(SettingsPatch(mode="off"))
    stored = store.read()
    assert stored.lastCheck is not None and stored.settings.mode == "off"
    store.record_check(CheckRecord(outcome="skipped", message="Updates are off."))
    assert store.read().settings.mode == "off"


def test_the_applying_marker_is_set_and_cleared(store, clock):
    assert store.read().applying is None
    store.record_applying(ApplyingRecord(version="0.4.1"))
    marker = store.read().applying
    assert marker is not None and (marker.version, marker.at) == ("0.4.1", clock.now)
    store.clear_applying()
    assert store.read().applying is None
    store.clear_applying()                                              # clearing nothing is fine
    with pytest.raises(ValidationError):
        ApplyingRecord(version="")


def test_threads_do_not_lose_each_others_writes(store):
    failures: list[BaseException] = []

    def work(index: int) -> None:
        try:
            for step in range(8):
                if (index + step) % 2:
                    store.update_settings(SettingsPatch(mode=MODES[(index + step) % 3]))
                else:
                    store.record_check(CheckRecord(outcome="up_to_date"))
        except BaseException as error:  # noqa: BLE001 - reported below
            failures.append(error)
    threads = [threading.Thread(target=work, args=(index,)) for index in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert not failures
    raw = json.loads(store.path.read_text(encoding="utf-8"))
    assert raw["settings"]["mode"] in MODES and raw["lastCheck"]["outcome"] == "up_to_date"
    assert not list(store.path.parent.glob("*.tmp"))


# ================================================================================== activity


class World:
    """Fake managers shaped like the daemon's (same attribute names), idle until told otherwise."""

    def __init__(self) -> None:
        self.jobs = SimpleNamespace(_jobs={})
        self.orfs = SimpleNamespace(_jobs={})
        self.install_jobs = SimpleNamespace(_jobs={})
        self.pipeline_ids: set[str] = set()
        self.pipelines = SimpleNamespace(
            live_ids=lambda: set(self.pipeline_ids),
            _manifests={"pl-1": {"projectRoot": "C:/work/Counter Lab", "phase": "synthesis",
                                 "descriptorPath": "C:/work/Counter Lab/counter.sbproj",
                                 "createdAt": "2026-11-24T08:30:00+00:00",
                                 "simulationJobId": None, "asicJobId": "asic-7"}})
        self.test_lists: ListManager | None = None
        self.live_experiments: set[str] = set()
        self.experiments = SimpleNamespace(
            _records={"exp-1": SimpleNamespace(
                id="exp-1", projectName="Counter Lab", name="Clock sweep",
                projectRoot="C:/work/Counter Lab", createdAt=T0,
                descriptorPath="C:/work/Counter Lab/counter.sbproj",
                candidates=[SimpleNamespace(jobId="sim-1"), SimpleNamespace(jobId=None)])},
            is_live=lambda ident: ident in self.live_experiments)
        self.sessions: list[dict[str, Any]] = []
        self.layout_starts: list[str] = []
        self.terminals = SimpleNamespace(list=lambda: list(self.sessions))
        self.interactive = SimpleNamespace(_launches={})
        self.embedded = SimpleNamespace(_launch=None)
        self.gate = asyncio.Lock()
        self.setup_record: dict[str, Any] = {}
        self.setup_running = False
        self.runtime_setup = SimpleNamespace(
            _is_running=lambda: self.setup_running,
            _read_record=lambda: (self.setup_record, None))

    def monitor(self) -> act.ActivityMonitor:
        return act.ActivityMonitor(act.manager_sources(
            job_managers=lambda: [self.jobs, self.install_jobs], install_jobs=self.install_jobs,
            extra_job_managers=(self.orfs,), pipelines=self.pipelines, test_lists=self.test_lists,
            experiments=self.experiments, terminals=self.terminals,
            interactive_tools=self.interactive, embedded_tools=self.embedded,
            installation_gate=self.gate, runtime_setup=self.runtime_setup,
            layout_starts=lambda: self.layout_starts), now=lambda: T0)


def job(ident: str = "job-1", kind: str = "asic_flow", status: str = "running",
        stage: str = "synthesis", project: str = "Counter Lab", **extra: Any) -> Job:
    return Job(id=ident, kind=kind, projectRoot="C:/work/" + project,  # type: ignore[arg-type]
               projectName=project, status=status, stage=stage, **extra)  # type: ignore[arg-type]


def launch(status: str = "running", tool: str = "klayout", ident: str = "tool-1",
           path: str | None = "top.gds") -> ToolLaunch:
    return ToolLaunch(id=ident, tool=tool, status=status, command=[tool],  # type: ignore[arg-type]
                      projectRoot="C:/work/Counter Lab", path=path)


def kinds(world: World) -> list[tuple[str, str]]:
    return [(reason.kind, reason.id) for reason in world.monitor().report().reasons]


def test_a_layout_that_is_being_started_holds_the_update() -> None:
    """Magic works for a minute then, and no job says so."""
    world = World()
    assert kinds(world) == []
    world.layout_starts = ["C:/work/Counter Lab"]
    (reason,) = world.monitor().report().reasons
    assert (reason.kind, reason.summary) == ("job", "start of the layout for Counter Lab")


def test_nothing_running_is_idle():
    report = World().monitor().report()
    assert report.idle is True and report.reasons == [] and report.checkedAt == T0


@pytest.mark.parametrize("status, busy", [
    ("queued", True), ("running", True), ("succeeded", False), ("failed", False),
    ("cancelled", False)])
def test_a_job_is_a_reason_while_it_is_queued_or_running(status, busy):
    world = World()
    world.jobs._jobs["job-1"] = job(status=status)
    assert (kinds(world) == [("job", "job-1")]) is busy


def test_a_job_names_its_project_what_it_is_and_where_it_is():
    world = World()
    world.jobs._jobs["a"] = job("a", kind="asic_flow", stage="detailed_routing")
    world.jobs._jobs["b"] = job("b", kind="simulation", status="queued", stage="queued")
    world.orfs._jobs["c"] = job("c", kind="asic_flow", stage="running", project="Other")
    summaries = {reason.id: reason.summary for reason in world.monitor().report().reasons}
    assert summaries["a"] == "Counter Lab: chip build (ASIC flow) is running (detailed routing)"
    assert summaries["b"] == "Counter Lab: RTL simulation is waiting to start"
    assert summaries["c"] == "Other: chip build (ASIC flow) is running"


def test_every_kind_of_job_has_a_plain_name():
    kinds_of_job = set(typing.get_args(Job.model_fields["kind"].annotation))
    assert kinds_of_job <= set(act.JOB_LABELS), kinds_of_job - set(act.JOB_LABELS)


def test_an_experiment_that_is_running_is_a_job_reason():
    world = World()
    assert kinds(world) == []
    world.live_experiments.add("exp-1")
    report = world.monitor().report()
    assert [(reason.kind, reason.id) for reason in report.reasons] == [("job", "exp-1")]
    assert report.reasons[0].summary == "Counter Lab: experiment 'Clock sweep' is running"


def test_a_pipeline_run_is_a_reason_and_names_its_project_and_phase():
    world = World()
    world.pipeline_ids.add("pl-1")
    reason = world.monitor().report().reasons[0]
    assert (reason.kind, reason.id) == ("pipeline", "pl-1")
    assert reason.summary == "RTL-to-GDS run for Counter Lab (synthesis)"
    world.pipeline_ids.add("pl-2")                        # a run being admitted has no manifest yet
    summaries = [item.summary for item in world.monitor().report().reasons]
    assert summaries[1] == "RTL-to-GDS run for a project"


def test_the_work_names_its_project_and_a_whole_names_its_parts():
    world = World()
    world.jobs._jobs["asic-7"] = job("asic-7", startedAt=T0)
    world.pipeline_ids.add("pl-1")
    world.live_experiments.add("exp-1")
    world.embedded._launch = launch(tool="magic", ident="tool-2", path="layout/top.mag")
    build, pipeline, experiment, tool = world.monitor().report().reasons
    assert (build.projectRoot, build.projectName, build.startedAt, build.jobKind) == (
        "C:/work/Counter Lab", "Counter Lab", T0, "asic_flow")
    assert (pipeline.projectName, pipeline.descriptorPath, pipeline.includes) == (
        "Counter Lab", "C:/work/Counter Lab/counter.sbproj", ["asic-7"])
    assert pipeline.startedAt == datetime(2026, 11, 24, 8, 30, tzinfo=UTC)
    assert (experiment.projectName, experiment.jobKind, experiment.includes) == (
        "Counter Lab", "experiment", ["sim-1"])
    assert (tool.tool, tool.path, tool.projectRoot, tool.projectName) == (
        "magic", "layout/top.mag", "C:/work/Counter Lab", "Counter Lab")


def whole(world: World) -> list[tuple[str, str]]:
    """What the window shows: nothing that is a part of something else (ide/runningWork.ts)."""
    reasons = world.monitor().report().reasons
    parts = {part for reason in reasons for part in reason.includes}
    return [(reason.id, reason.summary) for reason in reasons if reason.id not in parts]


@pytest.mark.parametrize("pipeline", [None, "pl-1"])
def test_a_list_is_one_line(pipeline):
    """The tests of a project, one after the other: from the question to the simulators to the
    last test, also between two of them and as a part of a pipeline run."""
    world, root = World(), "C:/work/Counter Lab"
    project = ProjectInfo(root=root, descriptorPath=f"{root}/counter.sbproj",
                          descriptor={"name": "Counter Lab"})
    world.jobs._starting, world.jobs.job_kind = {}, "simulation"
    world.test_lists = ListManager(world.jobs, None, None)
    listed = Listed("tl-1", project, asyncio.Event(), pipeline)
    world.test_lists._at_work[root] = listed
    line = [("tl-1", "The tests of Counter Lab are running")]
    if pipeline:
        world.pipeline_ids.add(pipeline)
        line = [("pl-1", "RTL-to-GDS run for Counter Lab (synthesis)")]
    assert whole(world) == line, "the simulators are being asked"
    listed.record = {"createdAt": "2026-11-24T08:30:00+00:00", "tests": [
        {"jobId": None, "state": "running"}, {"jobId": None, "state": "waiting"}]}
    world.jobs._starting["sim-1"] = project
    assert whole(world) == line, "the first one is being created"
    world.jobs._starting.clear()
    world.jobs._jobs["sim-1"] = job("sim-1", kind="simulation")
    assert whole(world) == line, "before the list has its id"
    listed.record["tests"][0]["jobId"] = "sim-1"
    assert whole(world) == line
    world.jobs._jobs["sim-1"].status = "succeeded"
    assert whole(world) == line, "between two tests"
    seen = next(item for item in world.monitor().report().reasons if item.id == "tl-1")
    assert (seen.kind, seen.jobKind, seen.projectRoot, seen.projectName, seen.descriptorPath) == (
        "job", "simulation", root, "Counter Lab", f"{root}/counter.sbproj")
    assert seen.startedAt == datetime(2026, 11, 24, 8, 30, tzinfo=UTC)
    world.jobs._jobs["sim-9"] = job("sim-9", kind="simulation", project="Other")
    assert len(whole(world)) == 2, "another project is a line of its own"


def test_a_tool_names_the_project_file_when_its_folder_holds_exactly_one(tmp_path):
    world = World()
    world.embedded._launch = launch(tool="magic").model_copy(update={"projectRoot": str(tmp_path)})
    assert world.monitor().report().reasons[0].descriptorPath is None
    (tmp_path / "chip.sbproj").write_text("{}", encoding="utf-8")
    assert world.monitor().report().reasons[0].descriptorPath == str(tmp_path / "chip.sbproj")
    (tmp_path / "other.sbproj").write_text("{}", encoding="utf-8")
    assert world.monitor().report().reasons[0].descriptorPath is None


def test_a_pipeline_with_a_broken_time_is_still_running():
    world = World()
    world.pipelines._manifests["pl-1"]["createdAt"] = "yesterday"
    world.pipeline_ids.add("pl-1")
    assert world.monitor().report().reasons[0].startedAt is None


def test_an_open_terminal_is_a_reason_a_closed_one_is_not():
    world = World()
    world.sessions.append(
        {"id": "t1", "title": "bash", "cwd": "C:/work/Counter Lab", "running": True})
    world.sessions.append({"id": "t2", "title": "old", "cwd": "C:/x", "running": False})
    report = world.monitor().report()
    assert [(item.kind, item.id) for item in report.reasons] == [("terminal", "t1")]
    assert report.reasons[0].summary == "Terminal 'bash' is open in C:/work/Counter Lab"


def test_a_terminal_in_the_project_folder_names_the_place_in_words():
    world = World()                           # the terminal service records the root as "."
    world.sessions.append({"id": "t1", "title": "Counter Snapshot", "cwd": ".", "running": True})
    summary = world.monitor().report().reasons[0].summary
    assert summary == "Terminal 'Counter Snapshot' is open in the project folder"


@pytest.mark.parametrize("status, busy", [
    ("starting", True), ("running", True), ("exited", False), ("failed", False),
    ("cancelled", False)])
def test_a_native_tool_session_is_a_reason_while_it_starts_or_runs(status, busy):
    world = World()
    world.interactive._launches["tool-1"] = launch(status)
    world.embedded._launch = launch(status, tool="magic", ident="tool-2", path=None)
    found = kinds(world)
    assert (found == [("native_tool", "tool-1"), ("native_tool", "tool-2")]) is busy
    if busy:
        summaries = [reason.summary for reason in world.monitor().report().reasons]
        assert summaries == ["klayout is open on top.gds", "magic is open"]


def test_a_tool_installation_is_a_reason_by_its_job_and_by_the_gate():
    world = World()
    world.install_jobs._jobs["i1"] = job("i1", kind="digital_verification", status="running")
    reason = world.monitor().report().reasons
    assert [(item.kind, item.id) for item in reason] == [("toolchain_install", "i1")]  # not a "job"
    assert reason[0].summary == "A tool installation is running in the Linux runtime (Counter Lab)"
    world.install_jobs._jobs["i1"].status = "queued"
    assert "waiting" in world.monitor().report().reasons[0].summary
    world.install_jobs._jobs.clear()
    asyncio.run(world.gate.acquire())              # the gate is held while an install is admitted
    assert kinds(world) == [("toolchain_install", "installation-gate")]
    world.gate.release()
    assert kinds(world) == []


def test_a_staged_toolchain_bundle_install_is_a_toolchain_install_not_a_job():
    world = World()
    world.jobs._jobs["toolchain-1"] = job(
        "toolchain-1", kind="toolchain_install", stage="downloading",
        project="NanoMuck toolchains", runName="Toolchain install · lts-2026.1")
    report = world.monitor().report()
    assert [(item.kind, item.id) for item in report.reasons] == [
        ("toolchain_install", "toolchain-1")]
    assert report.reasons[0].summary == "Toolchain install · lts-2026.1 is running (downloading)"


def test_runtime_setup_is_a_reason_while_it_runs_or_its_record_says_it_just_did():
    world = World()
    world.setup_record = {"status": "ready", "updatedAt": datetime.now(UTC).isoformat()}
    assert kinds(world) == []                                                   # finished
    world.setup_record = {"status": "installing_toolchain", "detail": "Installing LibreLane",
                          "updatedAt": datetime.now(UTC).isoformat()}
    report = world.monitor().report()
    assert [(item.kind, item.id) for item in report.reasons] == [("runtime_setup", "runtime-setup")]
    assert report.reasons[0].summary == (
        "The Linux runtime setup is installing the chip tools")
    # A record nobody touched for longer than the interrupted limit, with no run behind it, is
    # not running; the same record with a run of this very service behind it is.
    old = datetime.now(UTC) - timedelta(minutes=45)
    world.setup_record = {"status": "installing_wsl", "updatedAt": old.isoformat()}
    assert kinds(world) == []
    world.setup_running = True
    assert kinds(world) == [("runtime_setup", "runtime-setup")]
    world.setup_running = False
    world.setup_record = {"status": "verifying", "updatedAt": "not a time"}
    assert kinds(world) == []                                  # an unreadable time is not "recent"


def test_a_source_that_cannot_be_read_counts_as_busy_never_as_idle():
    world = World()

    def explode():
        raise RuntimeError("the manager is gone")
    world.pipelines.live_ids = explode
    report = world.monitor().report()
    assert report.idle is False
    assert [(item.kind, item.id) for item in report.reasons] == [("unknown", "pipelines")]
    assert "RuntimeError: the manager is gone" in report.reasons[0].summary


def test_every_kind_of_reason_is_reachable_and_each_one_alone_makes_the_service_busy():
    world = World()
    world.jobs._jobs["job-1"] = job()
    world.pipeline_ids.add("pl-1")
    world.sessions.append({"id": "t1", "title": "bash", "cwd": "C:/x", "running": True})
    world.interactive._launches["tool-1"] = launch()
    world.install_jobs._jobs["i1"] = job("i1", kind="digital_verification", status="queued")
    world.setup_running = True
    world.pipelines.live_ids = lambda: (_ for _ in ()).throw(RuntimeError("unreadable"))
    every_kind = set(typing.get_args(act.ReasonKind))
    assert every_kind == {"job", "pipeline", "terminal", "native_tool", "toolchain_install",
                          "runtime_setup", "unknown"}
    # With the pipeline source unreadable it is `unknown`; every other source names its own kind.
    assert {item.kind for item in world.monitor().report().reasons} == every_kind - {"pipeline"}
    world.pipelines.live_ids = lambda: {"pl-1"}
    assert {item.kind for item in world.monitor().report().reasons} == every_kind - {"unknown"}


def test_the_answer_is_read_from_the_managers_every_time():
    world = World()
    monitor = world.monitor()
    assert monitor.report().idle is True                                     # asked: idle
    world.jobs._jobs["job-1"] = job()                                         # then work starts
    assert monitor.report().idle is False                                    # the next ask sees it
    world.jobs._jobs["job-1"].status = "succeeded"
    assert monitor.report().idle is True


# ================================================================================ the real app


@pytest.fixture
def settings_dir(tmp_path, monkeypatch) -> Path:
    base = tmp_path / "settings"
    monkeypatch.setenv("NANOMUCK_SETTINGS_DIR", str(base))
    return base


@pytest.fixture
def client(settings_dir, monkeypatch) -> TestClient:
    monkeypatch.delenv("NANOMUCK_ALLOWED_HOSTS", raising=False)
    return TestClient(daemon_app.app, base_url=LOOPBACK)


def test_the_real_managers_are_all_readable_by_the_activity_sources():
    """A renamed attribute in any manager would turn its running work into an `unknown` reason
    (busy, but wrongly named) or, worse, into silence: read every real manager the way the
    update check does."""
    report = daemon_app.updates_api.monitor.report()
    assert not [reason for reason in report.reasons if reason.kind == "unknown"], report.reasons
    assert set(daemon_app.updates_api.monitor.sources) == {
        "jobs", "tool installations", "pipelines", "tests", "experiments", "terminals",
        "native tools", "layout starts",
        "runtime setup"}


def test_the_real_job_managers_report_their_running_work(monkeypatch):
    monitor = daemon_app.updates_api.monitor
    before = {item.id for item in monitor.report().reasons}
    monkeypatch.setitem(daemon_app.jobs._jobs, "job-update-test", job("job-update-test"))
    monkeypatch.setitem(daemon_app.flow_jobs._jobs, "flow-update-test",
                        job("flow-update-test", project="Chip"))
    monkeypatch.setitem(daemon_app.orfs_jobs._jobs, "orfs-update-test",
                        job("orfs-update-test", project="Chip"))
    found = {item.id: item.kind for item in monitor.report().reasons}
    for ident in ("job-update-test", "flow-update-test", "orfs-update-test"):
        assert found[ident] == "job" and ident not in before
    assert monitor.report().idle is False


def test_the_real_native_tool_and_gate_are_reported(monkeypatch):
    monkeypatch.setitem(daemon_app.interactive_tools._launches, "tool-update-test",
                        launch(ident="tool-update-test"))
    asyncio.run(daemon_app.installation_gate.acquire())
    try:
        found = {item.id: item.kind for item in daemon_app.updates_api.monitor.report().reasons}
    finally:
        daemon_app.installation_gate.release()
    assert found["tool-update-test"] == "native_tool"
    assert found["installation-gate"] == "toolchain_install"


def test_the_real_runtime_setup_is_reported_while_it_runs(monkeypatch):
    monkeypatch.setattr(daemon_app.runtime_setup, "_is_running", lambda: True)
    found = {item.id: item.kind for item in daemon_app.updates_api.monitor.report().reasons}
    assert found["runtime-setup"] == "runtime_setup"


def test_get_activity_answers_the_documented_shape(client, monkeypatch):
    body = client.get(ACTIVITY).json()
    assert set(body) == {"idle", "reasons", "checkedAt"}
    assert isinstance(body["idle"], bool) and isinstance(body["reasons"], list)
    monkeypatch.setitem(daemon_app.jobs._jobs, "job-api-test", job("job-api-test"))
    busy = client.get(ACTIVITY).json()
    assert busy["idle"] is False
    mine = [item for item in busy["reasons"] if item["id"] == "job-api-test"]
    assert mine == [{"kind": "job", "id": "job-api-test",
                     "summary": "Counter Lab: chip build (ASIC flow) is running (synthesis)",
                     "projectRoot": "C:/work/Counter Lab", "projectName": "Counter Lab",
                     "descriptorPath": None, "startedAt": None, "jobKind": "asic_flow",
                     "tool": None, "path": None, "includes": []}]


def test_the_answer_changes_between_two_asks_when_work_starts_in_between(client, monkeypatch):
    """The race the shell and the window defend against: idle when asked, busy a moment later."""
    def ids() -> set[str]:
        return {item["id"] for item in client.get(ACTIVITY).json()["reasons"]}
    assert "job-race-test" not in ids()
    monkeypatch.setitem(daemon_app.jobs._jobs, "job-race-test", job("job-race-test"))
    assert "job-race-test" in ids()
    daemon_app.jobs._jobs["job-race-test"].status = "succeeded"
    assert "job-race-test" not in ids()


def test_the_activity_route_is_served_once_and_by_the_event_loop():
    # Newer FastAPI wraps an included router in one object; older versions copy its routes in.
    direct = [route for route in daemon_app.app.routes if getattr(route, "path", "") == ACTIVITY]
    wrapped = [route for route in daemon_app.app.routes
               if getattr(route, "original_router", None) is daemon_app.updates_api]
    assert len(direct) + len(wrapped) == 1
    endpoints = [route.endpoint for route in daemon_app.updates_api.routes
                 if getattr(route, "path", "") == ACTIVITY]
    assert len(endpoints) == 1
    assert asyncio.iscoroutinefunction(endpoints[0])    # one consistent moment: not a worker thread
    assert list(daemon_app.app.openapi()["paths"][ACTIVITY]) == ["get"]


def test_health_carries_the_release_pair_and_keeps_its_old_shape(client):
    response = client.get("/api/v1/health")
    body = response.json()
    assert list(body)[:4] == ["status", "daemon", "version", "revision"]   # shell reads `version`
    assert response.text.index('"version"') < response.text.index('"release"')
    assert body["version"] == __version__
    assert body["release"] == {
        "appVersion": __version__, "daemonVersion": __version__, "revision": body["revision"],
        "apiVersion": body["apiVersion"],
        "compatibleShell": {"min": __version__, "max": __version__, "policy": "exact"}}
    assert body["apiVersion"] == compat.API_VERSION == 1
    assert HealthResponse.model_validate({k: v for k, v in body.items() if k != "release"})


def test_the_pair_route_says_match_repair_and_unknown_for_the_real_service(client):
    revision = build_info.revision()
    same = client.get(PAIR, params={"appVersion": __version__, "appRevision": revision})
    assert same.status_code == 200
    expected = "unknown" if revision == "unknown" else "match"   # no git, no build name
    assert same.json()["state"] == expected
    older = client.get(PAIR, params={"appVersion": "0.0.1", "appRevision": "abc1234"}).json()
    assert older["state"] == "repair" and older["inRange"] is False
    assert older["daemon"]["version"] == __version__ and older["daemon"]["apiVersion"] == 1
    assert older["compatibleShell"]["policy"] == "exact"
    silent = client.get(PAIR).json()
    assert silent["state"] == "unknown" and silent["app"]["reported"] is False
    assert client.get(PAIR, params={"appVersion": "x" * 65}).status_code == 422


def make_router_app(*, version: str = "0.4.0-alpha.5", store: UpdateStore | None = None,
                    world: World | None = None) -> TestClient:
    world = world or World()
    app = FastAPI()
    app.include_router(build_router(
        world.monitor(), store, version=version, revision=lambda: "abc1234", started_at=0.0,
        clock=lambda: 3600.0, now=lambda: T0 + timedelta(hours=1)))
    return TestClient(app)


def test_restart_is_said_after_an_update_was_recorded_and_repair_after_it_was_cleared(tmp_path):
    store = UpdateStore(tmp_path, now=lambda: T0 + timedelta(minutes=30))
    client = make_router_app(version="0.4.0-alpha.4", store=store)    # this service is the old one
    window = {"appVersion": "0.4.0-alpha.5", "appRevision": "abc1234"}
    assert client.get(PAIR, params=window).json()["state"] == "repair"
    assert client.post(APPLYING, json={"version": "0.4.0-alpha.5"}).status_code == 200
    restart = client.get(PAIR, params=window).json()
    assert restart["state"] == "restart" and restart["title"] == "Restart to finish the update"
    assert client.post(APPLYING + "/clear").json()["applying"] is None
    assert client.get(PAIR, params=window).json()["state"] == "repair"


def test_the_service_start_time_comes_from_its_own_clock(tmp_path):
    client = make_router_app(store=UpdateStore(tmp_path))
    started = client.get(PAIR).json()["daemon"]["startedAt"]
    assert datetime.fromisoformat(started) == T0       # now (T0 + 1 h) minus one hour of uptime


def test_settings_routes_read_change_and_persist(client, settings_dir):
    first = client.get(SETTINGS).json()
    assert list(first)[0] == "settings"                   # the shell reads `mode` from here by text
    assert first["settings"] == {"mode": "notify", "channel": "lts", "automaticChecks": True}
    assert first["location"] == str(settings_dir / "updates.json")
    for mode in MODES:
        saved = client.put(SETTINGS, json={"mode": mode}).json()
        assert saved["settings"]["mode"] == mode
        assert saved["settings"]["automaticChecks"] is (mode != "off")
        assert client.get(SETTINGS).json()["settings"]["mode"] == mode
    on_disk = json.loads((settings_dir / "updates.json").read_text(encoding="utf-8"))
    assert on_disk["settings"]["mode"] == "off"
    client.put(SETTINGS, json={"channel": "preview"})
    assert client.get(SETTINGS).json()["settings"] == {
        "mode": "off", "channel": "preview", "automaticChecks": False}


@pytest.mark.parametrize("body", [
    {"mode": "always"}, {"mode": "OFF"}, {"channel": "nightly"},
    {"mode": "off", "automaticChecks": False}, {"projectRoot": "C:/x"},
    {"mode": None, "extra": 1},
])
def test_a_setting_this_version_does_not_have_is_refused_and_changes_nothing(client, body):
    client.put(SETTINGS, json={"mode": "install_when_idle"})
    assert client.put(SETTINGS, json=body).status_code == 422
    assert client.get(SETTINGS).json()["settings"]["mode"] == "install_when_idle"


def test_last_check_and_applying_routes_validate_and_store(client):
    done = client.post(LAST_CHECK, json={
        "outcome": "failed", "trigger": "automatic", "message": "The server did not answer."})
    assert done.status_code == 200 and done.json()["lastCheck"]["outcome"] == "failed"
    stored = client.get(SETTINGS).json()["lastCheck"]
    assert stored["message"] == "The server did not answer."
    for bad in ({"outcome": "installed"}, {"outcome": "failed", "message": "x" * 601},
                {"outcome": "failed", "at": "2020-01-01T00:00:00Z"}):
        assert client.post(LAST_CHECK, json=bad).status_code == 422
    assert client.post(APPLYING, json={"version": ""}).status_code == 422
    marked = client.post(APPLYING, json={"version": "0.4.1"}).json()
    assert marked["applying"]["version"] == "0.4.1"
    assert client.post(APPLYING + "/clear").json()["applying"] is None


def test_update_settings_stay_changeable_while_an_installation_blocks_other_changes(client):
    """The install guard (app.py) must not lock the person out of their own update choice."""
    asyncio.run(daemon_app.installation_gate.acquire())
    try:
        assert client.put(SETTINGS, json={"mode": "off"}).status_code == 200
        assert client.post(LAST_CHECK, json={"outcome": "up_to_date"}).status_code == 200
        blocked = client.post("/api/v1/projects/open", json={})
        assert blocked.status_code == 409 and "installation is active" in blocked.json()["detail"]
        assert client.get(ACTIVITY).json()["idle"] is False      # and the update check sees why
    finally:
        daemon_app.installation_gate.release()


UPDATE_ROUTES = [
    ("GET", ACTIVITY, None), ("GET", PAIR, None), ("GET", SETTINGS, None),
    ("PUT", SETTINGS, {"mode": "off"}), ("POST", LAST_CHECK, {"outcome": "up_to_date"}),
    ("POST", APPLYING, {"version": "0.4.1"}), ("POST", APPLYING + "/clear", None),
]


@pytest.mark.parametrize("method, path, body", UPDATE_ROUTES)
def test_a_web_page_cannot_drive_the_update_routes(client, settings_dir, method, path, body):
    refused = client.request(method, path, json=body, headers={"Origin": EVIL})
    assert refused.status_code == 403
    rebound = client.request(method, path, json=body, headers={
        "Host": "evil.example:8765", "Origin": "http://evil.example:8765"})
    assert rebound.status_code == 403
    assert not (settings_dir / "updates.json").exists()      # a refused request reached no handler
    served = client.request(method, path, json=body, headers={"Origin": IDE_ORIGIN})
    assert served.status_code == 200


def test_the_ide_may_change_settings_across_origins(client):
    preflight = client.options(SETTINGS, headers={
        "Origin": IDE_ORIGIN, "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type"})
    assert preflight.status_code == 200
    assert "PUT" in preflight.headers["access-control-allow-methods"]
    answer = client.put(SETTINGS, json={"mode": "off"}, headers={"Origin": IDE_ORIGIN})
    assert answer.headers["access-control-allow-origin"] == IDE_ORIGIN


def test_the_daemon_never_contacts_an_update_server():
    """Off means no request: the service half of that is that it holds no way to make one."""
    forbidden = {"socket", "ssl", "http", "urllib", "requests", "httpx", "aiohttp", "websockets",
                 "ftplib", "smtplib", "xmlrpc", "asyncio.subprocess", "subprocess"}
    package = Path(compat.__file__).parent
    imported: set[str] = set()
    for source in package.glob("*.py"):
        for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                imported |= {alias.name for alias in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module)
    network = {name for name in imported if name.split(".")[0] in forbidden or name in forbidden}
    assert not network, f"nanomuck.updates imports {sorted(network)}"


# ========================================================================== manifest builder


def load_script():
    spec = importlib.util.spec_from_file_location("make_update_manifest", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def mum():
    return load_script()


# The two signatures the minisign tool itself made for the four bytes `test`, published as test
# vectors of the minisign-verify crate (the library the Tauri updater verifies with) under its
# public key. They show that the check below agrees with the real tool, not only with the signer
# written in this file.
VECTOR_PUBLIC_KEY = (
    "untrusted comment: minisign public key E7620F1842B4E81F\n"
    "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3\n")
VECTOR_LEGACY = (
    "untrusted comment: signature from minisign secret key\n"
    "RWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi"
    "+dP9eKL8OC351vwIasSSbXxwA=\n"
    "trusted comment: timestamp:1555779966\tfile:test\n"
    "QtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA==\n")
VECTOR_PREHASHED = (
    "untrusted comment: signature from minisign secret key\n"
    "RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/"
    "z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\n"
    "trusted comment: timestamp:1556193335\tfile:test\n"
    "y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==\n")


def b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


@pytest.mark.parametrize("vector", [VECTOR_LEGACY, VECTOR_PREHASHED])
def test_the_signature_check_agrees_with_signatures_the_real_minisign_tool_made(
        mum, tmp_path, vector):
    pytest.importorskip("cryptography")
    key = mum.parse_public_key(b64(VECTOR_PUBLIC_KEY))
    signature = mum.parse_signature(b64(vector))
    good = tmp_path / "test"
    good.write_bytes(b"test")
    mum.verify_signature(good, signature, key)                    # raises if it does not verify
    bad = tmp_path / "Test"
    bad.write_bytes(b"Test")
    with pytest.raises(mum.Refused, match="does not verify"):
        mum.verify_signature(bad, signature, key)
    assert signature.fields()["file"] == "test"
    assert signature.prehashed is (vector is VECTOR_PREHASHED)


def test_a_signature_is_not_accepted_for_a_key_with_another_id(mum):
    key = mum.parse_public_key(b64(VECTOR_PUBLIC_KEY))
    other = bytes([key.key_id[0] ^ 1]) + key.key_id[1:]
    forged = mum.PublicKey(key.algorithm, other, key.key)
    with pytest.raises(mum.Refused, match="different key"):
        mum.verify_signature(Path(SCRIPT), mum.parse_signature(b64(VECTOR_LEGACY)), forged)


class Keys:
    """A signing key made inside the test (never a real one) and the files a release would have."""

    def __init__(self) -> None:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
        self.private = Ed25519PrivateKey.generate()
        raw = self.private.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        self.key_id = os.urandom(8)
        text = (f"untrusted comment: minisign public key {self.key_id[::-1].hex().upper()}\n"
                + base64.b64encode(b"Ed" + self.key_id + raw).decode() + "\n")
        self.pubkey = b64(text)                             # what plugins.updater.pubkey holds

    def sign(self, data: bytes, *, name: str, version: str | None, prehashed: bool = True) -> str:
        trusted = f"timestamp:1700000000\tfile:{name}" + (f"\tversion:{version}" if version else "")
        message = hashlib.blake2b(data, digest_size=64).digest() if prehashed else data
        signature = self.private.sign(message)
        global_signature = self.private.sign(signature + trusted.encode("utf-8"))
        algorithm = b"ED" if prehashed else b"Ed"
        text = ("untrusted comment: signature from tauri secret key\n"
                + base64.b64encode(algorithm + self.key_id + signature).decode() + "\n"
                + f"trusted comment: {trusted}\n"
                + base64.b64encode(global_signature).decode() + "\n")
        return b64(text)


VERSION = "0.4.1"
INSTALLER = f"NanoMuck_{VERSION}_x64-setup.exe"
PREFIX = f"https://downloads.example.org/nanomuck/v{VERSION}/"
ENDPOINT = "https://updates.example.org/{{target}}-{{arch}}/latest.json"
PLATFORM = "windows-x86_64-nsis"


class Release:
    def __init__(self, tmp_path: Path, mum: Any, *, version_in_signature: str | None = VERSION):
        pytest.importorskip("cryptography")
        self.mum, self.dir, self.keys = mum, tmp_path, Keys()
        self.installer = tmp_path / INSTALLER
        self.installer.write_bytes(b"MZ" + os.urandom(2048))
        self.sig = Path(f"{self.installer}.sig")
        self.sign(version=version_in_signature)
        self.config = tmp_path / "tauri.conf.json"
        self.write_config()
        self.output = tmp_path / "out" / "latest.json"

    def sign(self, *, keys: Keys | None = None, name: str = INSTALLER,
             version: str | None = VERSION, prehashed: bool = True) -> None:
        signed = (keys or self.keys).sign(self.installer.read_bytes(), name=name, version=version,
                                          prehashed=prehashed)
        self.sig.write_text(signed, encoding="utf-8")

    def write_config(self, **changes: Any) -> None:
        values: dict[str, Any] = {
            "version": VERSION, "bundle": {"createUpdaterArtifacts": True},
            "plugins": {"updater": {"pubkey": self.keys.pubkey, "endpoints": [ENDPOINT]}}}
        values.update(changes)
        self.config.write_text(json.dumps(values), encoding="utf-8")

    def manifest(self) -> dict[str, Any]:
        return json.loads(self.output.read_text(encoding="utf-8"))

    def run(self, capsys, *extra: str, platform: str = PLATFORM, version: str = VERSION,
            prefix: str | None = PREFIX) -> tuple[int, str]:
        argv = ["--version", version, "--artifact", f"{platform}={self.installer}",
                "--config", str(self.config), "--output", str(self.output),
                "--pub-date", "2026-11-24T10:00:00Z", *extra]
        if prefix:
            argv += ["--url-prefix", prefix]
        code = self.mum.main(argv)
        captured = capsys.readouterr()
        return code, captured.out + captured.err


@pytest.fixture
def release(tmp_path, mum) -> Release:
    return Release(tmp_path, mum)


def test_a_signed_installer_becomes_a_manifest_in_the_shape_the_updater_reads(release, capsys):
    code, text = release.run(capsys, "--notes", "Fixes the build log.\r\nSecond line.",
                             "--channel", "lts")
    assert code == 0, text
    manifest = release.manifest()
    assert manifest["version"] == VERSION
    assert manifest["notes"] == "Fixes the build log.\nSecond line."
    assert manifest["pub_date"] == "2026-11-24T10:00:00Z"
    assert list(manifest["platforms"]) == [PLATFORM]
    entry = manifest["platforms"][PLATFORM]
    assert set(entry) == {"signature", "url"}                  # what the plugin deserializes
    assert entry["url"] == PREFIX + INSTALLER
    assert entry["signature"] == release.sig.read_text(encoding="utf-8").strip()   # as it is
    extra = manifest["nanomuck"]
    assert extra["manifestVersion"] == 1 and extra["channel"] == "lts"
    sha256 = hashlib.sha256(release.installer.read_bytes()).hexdigest()
    assert extra["artifacts"][PLATFORM] == {
        "file": INSTALLER, "sha256": sha256, "size": release.installer.stat().st_size}
    assert "signature verified with the public key of the configuration" in text
    assert "not signed" in text                                # the manifest's own limit, said
    config = release.mum.read_config(release.config)
    assert release.mum.validate_manifest(manifest, config=config) == []


def test_the_signature_file_is_required_and_nothing_is_written_without_it(release, capsys):
    release.sig.unlink()
    code, text = release.run(capsys)
    assert code == 2 and "REFUSED: no manifest was written" in text
    assert "UNSIGNED" in text and "never signs" in text
    assert not release.output.exists()


@pytest.mark.parametrize("content, expected", [
    ("", "the signature file is empty"),
    ("   \n", "the signature file is empty"),
    ("this is not base64 !!", "not valid base64"),
    (b64("just one line"), "not a minisign signature"),
    (b64("untrusted comment: x\nAAAA\ntrusted comment: y\nAAAA\n"), "bytes, expected"),
])
def test_a_signature_file_that_is_not_a_signature_is_refused(release, capsys, content, expected):
    release.sig.write_text(content, encoding="utf-8")
    code, text = release.run(capsys)
    assert code == 2 and expected in text
    assert not release.output.exists()


def test_an_installer_changed_after_it_was_signed_is_refused(release, capsys):
    release.installer.write_bytes(release.installer.read_bytes() + b"tampered")
    code, text = release.run(capsys)
    assert code == 2 and "does not verify with the public key" in text
    assert not release.output.exists()


def test_a_signature_made_by_another_key_is_refused(release, capsys):
    release.sign(keys=Keys())
    code, text = release.run(capsys)
    assert code == 2 and "different key than the public key in the Tauri configuration" in text


def test_a_signature_for_another_file_or_another_version_is_refused(release, capsys):
    release.sign(name="NanoMuck_0.4.0_x64-setup.exe")
    code, text = release.run(capsys)
    assert code == 2 and "was made for 'NanoMuck_0.4.0_x64-setup.exe'" in text
    release.sign(version="0.4.0")
    code, text = release.run(capsys)
    assert code == 2 and "made for version 0.4.0, not 0.4.1" in text


def test_a_signature_that_does_not_carry_its_version_is_refused(tmp_path, mum, capsys):
    release = Release(tmp_path, mum, version_in_signature=None)   # the app is set to require it
    code, text = release.run(capsys)
    assert code == 2 and "does not say which version it was made for" in text


def test_a_legacy_signature_is_accepted_when_it_is_for_this_file_and_version(release, capsys):
    release.sign(prehashed=False)
    assert release.run(capsys)[0] == 0


def test_the_placeholder_key_and_address_of_the_repository_are_refused(release, capsys):
    release.write_config(plugins={"updater": {
        "pubkey": "REPLACE_AT_RELEASE_TIME", "endpoints": ["https://updates.invalid/x/latest.json"]}})
    code, text = release.run(capsys)
    assert code == 2
    assert "plugins.updater.pubkey is not a public key yet" in text
    assert "placeholder or not https" in text
    assert not release.output.exists()


def test_the_configuration_must_belong_to_the_release(release, capsys):
    release.write_config(version="0.4.0", bundle={"createUpdaterArtifacts": False})
    code, text = release.run(capsys)
    assert code == 2
    assert "the Tauri configuration is for version 0.4.0, not 0.4.1" in text
    assert "createUpdaterArtifacts is not enabled" in text


def test_the_repository_configuration_is_refused_by_the_gate_while_it_holds_placeholders(mum):
    """The repository holds placeholders for the key and the address: no manifest can be built
    for the shipped configuration until the release infrastructure sets both (and then this
    gate passes)."""
    config = mum.read_config(ROOT / "src-tauri" / "tauri.conf.json")
    problems = mum.config_problems(config, __version__)
    try:
        mum.parse_public_key(config.pubkey or "")
        placeholder_key = False
    except mum.Refused:
        placeholder_key = True
    placeholder_address = any(".invalid/" in endpoint for endpoint in config.endpoints)
    assert any("pubkey is not a public key yet" in item for item in problems) is placeholder_key
    assert any("placeholder or not https" in item for item in problems) is placeholder_address
    assert not any("createUpdaterArtifacts" in item or "is for version" in item
                   for item in problems)


@pytest.mark.parametrize("platform, accepted", [
    ("windows-x86_64-nsis", True), ("windows-x86_64", True), ("linux-x86_64-appimage", True),
    ("darwin-aarch64", True), ("windows-x64", False), ("win32-x86_64", False),
    ("windows", False), ("windows-x86_64-exe", False), ("Windows-x86_64", False),
])
def test_only_platform_keys_the_updater_looks_up_are_accepted(release, capsys, platform, accepted):
    code, text = release.run(capsys, platform=platform)
    assert (code == 0) is accepted, text
    if accepted:
        assert list(release.manifest()["platforms"]) == [platform]
    else:
        assert "is not a platform key" in text


@pytest.mark.parametrize("prefix", [
    "http://downloads.example.org/x/", "ftp://downloads.example.org/x/"])
def test_an_address_must_be_https(release, capsys, prefix):
    code, text = release.run(capsys, prefix=prefix)
    assert code == 2 and "is not an https address" in text


def test_an_explicit_address_must_name_the_installer_and_be_https(release, capsys):
    other = "https://downloads.example.org/other.exe"
    code, text = release.run(capsys, "--url", f"{PLATFORM}={other}", prefix=None)
    assert code == 2 and "does not end in the artifact's file name" in text
    insecure = f"http://downloads.example.org/{INSTALLER}"
    code, text = release.run(capsys, "--url", f"{PLATFORM}={insecure}", prefix=None)
    assert code == 2 and "is not an https address" in text
    good = f"https://cdn.example.org/a/{INSTALLER}"
    code, text = release.run(capsys, "--url", f"{PLATFORM}={good}", prefix=None)
    assert code == 0, text
    assert release.manifest()["platforms"][PLATFORM]["url"] == good


def test_a_missing_empty_or_unlisted_input_is_refused(release, capsys):
    release.installer.write_bytes(b"")
    code, text = release.run(capsys)
    assert code == 2 and "is missing or empty" in text
    assert release.mum.main(["--version", VERSION]) == 2
    assert "no artifact was given" in capsys.readouterr().err
    assert release.mum.main([]) == 2
    assert "--version is required" in capsys.readouterr().err
    assert release.mum.main(["--version", "latest", "--artifact", "windows-x86_64=x"]) == 2
    assert "is not a version" in capsys.readouterr().err
    stray = release.mum.main([
        "--version", VERSION, "--artifact", f"windows-x86_64={release.installer}",
        "--signature", "linux-x86_64=other.sig", "--url-prefix", PREFIX,
        "--config", str(release.config)])
    assert stray == 2 and "without an --artifact for it" in capsys.readouterr().err


def test_the_release_notes_and_date_are_checked(release, capsys):
    code, text = release.run(capsys, "--notes", "bad \x07 bell")
    assert code == 2 and "control characters" in text
    code, text = release.run(capsys, "--notes", "x" * 20_001)
    assert code == 2 and "the limit is 20000" in text
    code, text = release.run(capsys, "--pub-date", "2026-11-24T10:00:00")
    assert code == 2 and "has no time zone" in text
    code, text = release.run(capsys, "--pub-date", "2026-11-24T12:00:00+02:00")
    assert code == 0
    assert release.manifest()["pub_date"] == "2026-11-24T10:00:00Z"


def test_a_release_without_notes_says_so(release, capsys):
    code, text = release.run(capsys)
    assert code == 0 and "release notes are empty" in text
    assert release.manifest()["notes"] == ""


def test_verify_always_refuses_when_the_signature_cannot_be_verified_here(release, capsys):
    code, text = release.run(capsys, "--verify", "always", "--no-config-check")
    assert code == 2
    assert "--verify always needs the cryptography package and a public key" in text


def test_the_manifest_check_finds_what_changed_after_it_was_built(release, capsys):
    assert release.run(capsys)[0] == 0
    out = release.output
    base = ["--check", str(out), "--config", str(release.config)]
    assert release.mum.main(base) == 0
    assert "valid (version 0.4.1" in capsys.readouterr().out
    assert release.mum.main([*base, "--artifact-dir", str(release.dir)]) == 0
    capsys.readouterr()
    manifest = release.manifest()
    entry = manifest["platforms"][PLATFORM]
    # An address changed to plain http, a signature removed, an installer swapped on the server.
    entry["url"] = entry["url"].replace("https://", "http://")
    out.write_text(json.dumps(manifest), encoding="utf-8")
    assert release.mum.main(base) == 2 and "is not an https address" in capsys.readouterr().out
    del entry["signature"]
    out.write_text(json.dumps(manifest), encoding="utf-8")
    assert release.mum.main(base) == 2 and "needs a url and a signature" in capsys.readouterr().out
    assert release.run(capsys)[0] == 0
    release.installer.write_bytes(release.installer.read_bytes() + b"x")
    assert release.mum.main([*base, "--artifact-dir", str(release.dir)]) == 2
    checked = capsys.readouterr().out
    assert "does not match the recorded SHA-256" in checked
    assert "does not have the recorded size" in checked
    assert "does not verify with the public key" in checked
    assert release.mum.main(["--check", str(release.dir / "missing.json")]) == 2
    assert "cannot read it" in capsys.readouterr().out


def test_a_manifest_without_platforms_or_with_a_bad_version_is_not_valid(mum):
    assert mum.validate_manifest([]) == ["the manifest is not a JSON object"]
    assert mum.validate_manifest({"version": "1.0.0"})[-1] == "platforms is missing or empty"
    problems = mum.validate_manifest({"version": "x", "platforms": {}})
    assert any("is not a version" in item for item in problems)
    bad = {"version": "1.0.0", "platforms": {"windows-x86_64": {"url": 1, "signature": "s"}}}
    assert any("needs a url and a signature" in item for item in mum.validate_manifest(bad))


def test_the_script_never_signs(mum):
    source = SCRIPT.read_text(encoding="utf-8")
    for handle_of_a_private_key in (
            "private_bytes", "Ed25519PrivateKey", "TAURI_SIGNING_PRIVATE_KEY=",
            "from_private_bytes", "load_pem_private_key", "minisign encrypted secret key"):
        assert handle_of_a_private_key not in source, handle_of_a_private_key
    assert not hasattr(mum, "sign")


# ================================================================================ the desktop shell


def conf() -> dict[str, Any]:
    return json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))


def rust(name: str) -> str:
    return (ROOT / "src-tauri" / "src" / name).read_text(encoding="utf-8")


def test_the_updater_is_configured_to_fail_closed_until_the_release_values_are_set(mum):
    config = conf()
    assert config["bundle"]["createUpdaterArtifacts"] is True
    updater = config["plugins"]["updater"]
    assert updater["requireSignedVersion"] is True      # a signature must name its version
    assert updater["windows"]["installMode"] == "passive"
    assert "allowDowngrades" not in updater             # the plugin's default: never an older one
    assert not any(key.startswith("dangerous") for key in updater)    # no insecure transport
    try:
        mum.parse_public_key(updater["pubkey"])
        is_key = True
    except mum.Refused:
        is_key = False
    hosts = [re.sub(r"^https://([^/:]+).*$", r"\1", endpoint) for endpoint in updater["endpoints"]]
    assert all(endpoint.startswith("https://") for endpoint in updater["endpoints"])
    if is_key:                                          # released: a real key needs a real address
        assert not any(host.endswith(".invalid") for host in hosts)
    else:                                               # not released: both are placeholders
        assert updater["pubkey"].startswith("REPLACE_AT_RELEASE_TIME")
        assert all(host.endswith(".invalid") for host in hosts)


def test_a_build_without_the_release_key_is_an_unsigned_build_without_updater_artifacts():
    """Measured with the Tauri CLI 2.11.5 (docs/UPDATES.md): updater artifacts on and a public key
    configured end in exit code 1 unless TAURI_SIGNING_PRIVATE_KEY is set, which would stop every
    unsigned installer build. The build script therefore turns the artifacts off, loudly, when the
    release infrastructure has not provided the key; the key itself is never in the repository."""
    script = (ROOT / "scripts" / "build-windows.ps1").read_text(encoding="utf-8")
    compact = script.replace(" ", "")
    assert "-not$env:TAURI_SIGNING_PRIVATE_KEY" in compact
    assert '{"bundle":{"createUpdaterArtifacts":false}}' in compact
    assert script.index("TAURI_SIGNING_PRIVATE_KEY") < script.index("npm run tauri -- @TauriBuild")
    assert "WITHOUT updater artifacts" in script
    assert conf()["bundle"]["createUpdaterArtifacts"] is True      # the release build keeps them on


def test_the_shell_recognises_a_real_key_the_way_the_python_check_does(mum):
    prefix = re.search(r'const KEY_PREFIX: &str = "([^"]+)"', rust("updates.rs"))
    expected = base64.b64encode(b"untrusted comment: minisign public k").decode()
    assert prefix and prefix.group(1) == expected
    published = b64(VECTOR_PUBLIC_KEY)
    assert published.startswith(prefix.group(1))
    key_id = mum.parse_public_key(published).key_id.hex().upper()
    assert key_id == "1FE8B442180F62E7"                 # E7620F1842B4E81F, as minisign stores it


def test_the_updater_plugin_is_pinned_to_one_exact_version():
    manifest = (ROOT / "src-tauri" / "Cargo.toml").read_text(encoding="utf-8")
    pinned = re.search(r'^tauri-plugin-updater\s*=\s*"=([0-9]+\.[0-9]+\.[0-9]+)"', manifest, re.M)
    assert pinned, "tauri-plugin-updater must be pinned with an exact version (=x.y.z)"
    lock = (ROOT / "src-tauri" / "Cargo.lock").read_text(encoding="utf-8")
    locked = re.search(r'name = "tauri-plugin-updater"\r?\nversion = "([^"]+)"', lock)
    assert locked and locked.group(1) == pinned.group(1)
    assert lock.count('name = "tauri-plugin-updater"') == 1


def test_the_window_has_no_updater_permission_and_no_updater_package():
    for capability in (ROOT / "src-tauri" / "capabilities").glob("*.json"):
        permissions = json.loads(capability.read_text(encoding="utf-8"))["permissions"]
        identifiers = [item if isinstance(item, str) else str(item.get("identifier", ""))
                       for item in permissions]
        assert not [item for item in identifiers if item.startswith("updater")], capability.name
    package = json.loads((ROOT / "app" / "package.json").read_text(encoding="utf-8"))
    everything = {**package.get("dependencies", {}), **package.get("devDependencies", {})}
    assert "@tauri-apps/plugin-updater" not in everything
    for source in (ROOT / "app" / "src").rglob("*.ts*"):
        assert "plugin-updater" not in source.read_text(encoding="utf-8"), source.name


def test_the_four_update_commands_are_the_only_way_in_and_are_registered():
    lib, updates = rust("lib.rs"), rust("updates.rs")
    commands = re.findall(r"#\[tauri::command\]\s*pub async fn (\w+)", updates)
    assert commands == ["update_support", "update_check", "update_download", "update_install"]
    for name in commands:
        assert f"updates::{name}" in lib, name
    assert "tauri_plugin_updater::Builder::new().build()" in lib
    assert "mod updates;" in lib and ".manage(updates::UpdateState::default())" in lib


def test_the_shell_asks_the_service_before_it_contacts_a_server_and_before_it_installs():
    updates = rust("updates.rs")
    check = updates[updates.index("pub async fn update_check"):]
    install = updates[updates.index("pub async fn update_install"):]
    assert check.index("permit(&app)") < check.index(".check()")        # the setting comes first
    assert install.index("permit(&app)") < install.index("read_activity")
    assert install.index("read_activity") < install.index("update.install(")
    assert '"/api/v1/updates/settings"' in updates and '"/api/v1/activity"' in updates
    assert "Some(true) => Gate::Idle" in updates       # only an explicit "idle": true is idle
    assert "Gate::Unknown" in updates                  # an answer that cannot be read is not idle


def test_the_update_ends_the_service_before_the_program():
    """The plugin ends this process as soon as the installer has started; the end of the program
    that tells the service never comes. The hook travels from the check to the install inside
    the update that was found."""
    updates, service = rust("updates.rs"), rust("service.rs")
    check = updates[updates.index("pub async fn update_check"):
                    updates.index("pub async fn update_download")]
    hook = check[check.index(".on_before_exit("):check.index(".check()")]
    # The plugin's own hook does only the second: it must not be lost.
    assert hook.index("service::end_before_update()") < hook.index("cleanup_before_exit()")
    assert "app.updater()" not in updates
    install = updates[updates.index("update.install("):updates.index("mod tests")]
    failed = install[install.index("Err(error) =>"):]
    assert failed.index("service::start_again(&app)") < failed.index("Err(failure(")
    again = service[service.index("pub fn start_again("):]
    again = again[:again.index("\n}\n")]
    assert again.index("CLOSING.store(false") < again.index("start_service(")
    # The installer can fail before the hook has ended anything: that service is left alone.
    running = again.index("if super::daemon_is_running() {")
    assert running < again.index("return;") < again.index("match launch_trust::own_token()")
    # With the access token on, the new service gets the token of this window and has to prove it
    # before it is used, as at the start of the program; the other way knows of no token.
    guarded = again[again.index("match launch_trust::own_token()"):]
    assert "Some(token) => launch_trust::start_again(handle, token)," in guarded
    assert "None => launch_trust::report_start(handle, super::start_service(handle))," in guarded
    trust = rust("launch_trust.rs")
    for start in ("fn launch(", "pub fn start_again("):
        body = trust[trust.index(start):]
        assert "bring_up(" in body[:body.index("\n}\n")], start
    body = trust[trust.index("fn bring_up("):]
    body = body[:body.index("\n}\n")]
    assert body.index("decide(") < body.index("spawn_service(") < body.index("wait_until_ours(")


def test_no_signing_key_is_anywhere_in_the_files_of_this_feature():
    # Key material itself: the header of an encrypted minisign key, its base64 prefix, a PEM block.
    markers = ("minisign encrypted secret key", "RWRTY0Iy", "-----BEGIN")
    files = [ROOT / "src-tauri" / "tauri.conf.json", ROOT / "src-tauri" / "Cargo.toml", SCRIPT,
             ROOT / "src-tauri" / "src" / "updates.rs", ROOT / "src-tauri" / "src" / "lib.rs",
             ROOT / "scripts" / "build-windows.ps1", ROOT / "docs" / "UPDATES.md",
             *Path(compat.__file__).parent.glob("*.py"), *(ROOT / "app" / "src").rglob("*pdate*"),
             *(ROOT / ".github").rglob("*.yml")]
    # A document or a workflow may NAME the variable (`TAURI_SIGNING_PRIVATE_KEY=<the key>`,
    # `${{ secrets.X }}`); it never gives it a value.
    equals = re.compile(r"TAURI_SIGNING_PRIVATE_KEY\w*\s*=\s*(?![<$\{%])[^\s#]+")
    yaml = re.compile(r"TAURI_SIGNING_PRIVATE_KEY\w*\s*:\s*(?![<$\{%])[^\s#]+")
    scanned = 0
    for path in files:
        if path.is_file():
            scanned += 1
            text = path.read_text(encoding="utf-8", errors="replace")
            for marker in markers:
                assert marker not in text, f"{path.relative_to(ROOT)} contains {marker!r}"
            assignment = yaml if path.suffix == ".yml" else equals
            assert not assignment.search(text), f"{path.relative_to(ROOT)} gives the key a value"
    assert scanned >= 12
