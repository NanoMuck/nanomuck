"""The first failure of a simulation job (docs/WAVEFORM_V2.md INT-05, 5.11; milestone W7).

Every log under ``fixtures/sim-events/`` is synthetic (see its ``manifest.json``): the simulators'
output formats written by hand, because no recorded runs are available yet.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from dataclasses import asdict
from pathlib import Path

import nanomuckd.app as daemon
import pytest
from fastapi.testclient import TestClient
from nanomuckd.models import Job, JobArtifact
from nanomuckd.sim_events import CUT_NOTE, LOG_LINES_KEPT, first_failure

FIXTURES = Path(__file__).parent / "fixtures" / "sim-events"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
ENTRIES = {entry["file"]: entry for entry in MANIFEST["fixtures"]}
TIMED = sorted(name for name, entry in ENTRIES.items()
               if entry["expect"] and entry["expect"]["time"])
VIEWER_UNITS = {"s", "ms", "us", "ns", "ps", "fs"}  # app/src/wave/integration/failure.ts


def log(name: str) -> list[str]:
    return (FIXTURES / name).read_text(encoding="utf-8").splitlines()


def seen(lines: list[str]) -> dict | None:
    failure = first_failure(lines)
    if failure is None:
        return None
    return {"message": failure.message, "time": failure.time and asdict(failure.time),
            "aborted": failure.aborted, "location": list(failure.locations[0])}


# ---------------------------------------------------------------- W7-A1: the parser


def test_w7_a1_every_log_is_listed_and_labelled_synthetic() -> None:
    assert {path.name for path in FIXTURES.glob("*.txt")} == set(ENTRIES)
    assert "SYNTHETIC" in MANIFEST["note"]
    assert all(entry["synthetic"] is True for entry in ENTRIES.values())


def test_w7_a1_each_construct_has_logs_with_and_without_a_time() -> None:
    both = {"Icarus Verilog 12.0", "Verilator 5.020"}
    for word in ("assertion", "$error", "$fatal", "$stop"):
        cases = [entry for entry in ENTRIES.values() if word in entry["construct"]]
        assert {entry["simulator"] for entry in cases} == both, word
        assert {bool(entry["expect"]["time"]) for entry in cases} == {True, False}, word
    finish = [name for name, entry in ENTRIES.items() if entry["construct"].startswith("$finish")]
    assert {ENTRIES[name]["simulator"] for name in finish} == both
    assert {"called at" in "\n".join(log(name)) for name in finish} == {True, False}


@pytest.mark.parametrize("name", sorted(ENTRIES))
def test_w7_a1_fixture(name: str) -> None:
    assert seen(log(name)) == ENTRIES[name]["expect"]


def test_w7_a1_finish_and_the_word_fail_are_not_failures_even_beside_a_time() -> None:
    for name in ("icarus-finish.txt", "icarus-finish-silent.txt", "verilator-finish.txt",
                 "word-fail-only.txt", "icarus-compile-error.txt", "verilator-compile-error.txt"):
        assert first_failure(log(name)) is None, name


@pytest.mark.parametrize("name", TIMED)
def test_w7_a1_no_time_without_its_unit(name: str) -> None:
    text = "\n".join(log(name))
    unitless = re.sub(r"(?<=\d)( ?)(?:fs|ps|ns|us|ms)\b", r"\1", text)
    assert unitless != text
    failure = first_failure(unitless.splitlines())
    assert failure is not None and failure.time is None


def test_w7_a1_a_unit_mismatch_keeps_the_printed_unit() -> None:
    # The log counts 1230 in ps; the trace beside it counts in ns. Nothing here reads the trace.
    failure = first_failure(["$timescale 1ns $end", *log("icarus-stop.txt")])
    assert failure and failure.time and (failure.time.value, failure.time.unit) == ("1230", "ps")
    bare = first_failure(["ERROR: tb/counter_tb.sv:27: mismatch at 1230",
                          "       Time: 1230 Scope: counter_tb"])
    assert bare and bare.time is None  # which a ns trace would misread as 1230 ns


def test_w7_a1_the_time_of_another_event_is_not_borrowed() -> None:
    second = ["ERROR: tb/t.sv:3: first", "ERROR: tb/t.sv:4: second", "       Time: 5 ns  Scope: tb"]
    assert first_failure(second).time is None
    later = ["ERROR: tb/t.sv:3: first", "       Time: 100 Scope: tb", "still running",
             "tb/t.sv:9: $finish called at 100 (1ps)"]  # not directly behind the report
    assert first_failure(later).time is None
    stopped = ["ERROR: tb/t.sv:3: first", "       Time: 100 Scope: tb",
               "tb/t.sv:9: $stop called at 250 (1ps)"]  # a later instant: abort, but no time
    failure = first_failure(stopped)
    assert failure.time is None and failure.aborted and failure.message == "first"
    printed = ["%Error: tb/t.sv:3: Assertion failed in TOP.tb: first", "checking", "Time: 5 ns"]
    assert first_failure(printed).time is None  # a testbench's own line further down
    assert first_failure(["Aborting...", "Time: 5 ns"]).time is None


@pytest.mark.parametrize(("message", "expected"), [
    ("mismatch at 1230 ns", ("1230", "ns")),
    ("mismatch @1230ns", ("1230", "ns")),
    ("mismatch (t=1230 ns): got 3", ("1230", "ns")),
    ("1230 ns: mismatch", ("1230", "ns")),
    ("[1230 ns] mismatch", ("1230", "ns")),
    ("mismatch at time 12.5 us", ("12.5", "us")),
    ("mismatch at t=3 µs", ("3", "us")),
    ("simulation time 40 ps, got 3", ("40", "ps")),
    ("expected 5, got 4 at 200 ns", ("200", "ns")),
    ("pulse of 5 ns at 120 ns", ("120", "ns")),
    ("bad at 200 ns (still bad at 200 ns)", ("200", "ns")),
    # never a guess
    ("count mismatch at cycle 3", None),
    ("mismatch at 1230", None),
    ("value 1230 in ps", None),
    ("mismatch at 1,230 ns", None),
    ("mismatch at 1e3 ns", None),
    ("timeout after 100 ns", None),
    ("setup time: 2 ns violated", None),
    ("no ack at 5 ns after reset", None),
    ("expected ack at 100 ns", None),
    ("response should arrive at 100 ns", None),
    ("late at 100 ns, again at 120 ns", None),
    ("clock must run at 100 MHz", None),
    ("at least 10 ns of hold are needed", None),
    ("period is 10 ns", None),
    # a capital T is a period, and a time of something earlier is not the failure's
    # (review finding merge-1)
    ("Clock check failed (T=10 ns)", None),
    ("Period check failed, T = 10 ns", None),
    ("mismatch (last good sample at 40 ns)", None),
    ("previous edge at 40 ns", None),
    ("count did not clear, reset was released at 100 ns", None),
    ("burst started at 40 ns never ended", None),
    ("stuck since simulation time 40 ns", None),
    ("value changed earlier, at 40 ns", None),
    ("first mismatch at 40 ns", ("40", "ns")),
    ("got 3 at 200 ns; last write at 100 ns", ("200", "ns")),
    ("(time: 40 ns) mismatch", ("40", "ns")),
])
def test_w7_a1_a_message_time_needs_a_unit_and_must_name_the_event(message, expected) -> None:
    failure = first_failure([f"FATAL: tb/t.sv:3: {message}"])
    assert failure.message == message
    assert (failure.time and (failure.time.value, failure.time.unit)) == expected
    assert failure.time is None or failure.time.source == "message"


def test_w7_a1_escapes_control_characters_and_joined_lines_are_handled() -> None:
    entry = ("\x1b[31mFATAL: tb/t.sv:3: bad\x07 ‮flip\x1b[0m\r\n"
             "       Time: 5 ns  Scope: tb")
    failure = first_failure([entry])
    assert failure.message == "bad flip" and failure.time.value == "5" and failure.aborted


# ---------------------------------------------------------------- W7-A2: the route


@pytest.fixture()
def project(tmp_path: Path) -> Path:
    root = tmp_path / "project"
    (root / "tb").mkdir(parents=True)
    (root / "tb" / "counter_tb.sv").write_text("module counter_tb; endmodule\n", encoding="utf-8")
    return root.resolve()


@pytest.fixture()
def record(project: Path, monkeypatch: pytest.MonkeyPatch):
    """A finished job in one of the daemon's own managers, removed again after the test."""
    def make(logs, *, manager=None, kind="simulation", artifacts=(), inputs=("tb/counter_tb.sv",)):
        job = Job(id="sim-w7-events", kind=kind, projectRoot=str(project), projectName="W7",
                  status="failed", logs=list(logs),
                  artifacts=[JobArtifact(name=Path(path).name, path=path, mediaType="text/plain")
                             for path in artifacts],
                  inputFingerprint={"descriptor": "0", **dict.fromkeys(inputs, "0")})
        monkeypatch.setitem((manager or daemon.jobs)._jobs, job.id, job)  # noqa: SLF001
        return job
    return make


def events(job_id: str = "sim-w7-events"):
    return TestClient(daemon.app).get(f"/api/v1/jobs/{job_id}/sim-events")


def test_w7_a2_the_route_returns_time_message_and_source(record) -> None:
    record(log("verilator-fatal-timeformat.txt"))
    response = events()
    assert response.status_code == 200
    assert response.json() == {
        "time": {"value": "55.000", "unit": "ns", "source": "banner"},
        "message": "count mismatch", "aborted": True,
        "source": {"path": "tb/counter_tb.sv", "line": 22},
    }


@pytest.mark.parametrize("name", TIMED)
def test_w7_a2_every_time_has_the_form_the_viewer_accepts(record, name: str) -> None:
    record(log(name))
    time = events().json()["time"]
    assert re.fullmatch(r"\d{1,30}(\.\d{1,18})?", time["value"]) and time["unit"] in VIEWER_UNITS
    assert time["source"] in {"banner", "message"}


def test_w7_a2_without_a_time_or_a_failure_nothing_is_made_up(record) -> None:
    record(log("icarus-error.txt"))
    assert events().json() == {"time": None, "message": "disabled counter changed",
                               "source": {"path": "tb/counter_tb.sv", "line": 27}}
    record(log("verilator-stop.txt"))
    assert events().json()["time"] is None and events().json()["aborted"] is True
    for name in ("verilator-finish.txt", "word-fail-only.txt", "icarus-compile-error.txt"):
        record(log(name))
        assert events().json() == {"failure": None}, name
    record(log("icarus-fatal.txt"), kind="asic_flow")  # not a simulation job
    assert events().json() == {"failure": None}


def test_w7_a2_the_job_lookup_is_the_artifact_routes(record) -> None:
    client = TestClient(daemon.app)
    unknown = client.get("/api/v1/jobs/sim-w7-unknown/sim-events")
    artifact = client.get("/api/v1/jobs/sim-w7-unknown/artifacts/wave.vcd")
    assert unknown.status_code == artifact.status_code == 404
    assert unknown.json() == artifact.json() == {"detail": "Job not found"}
    # A job that only another manager holds is found as well.
    record(log("icarus-fatal.txt"), manager=daemon.digital_jobs["formal"],
           kind="digital_verification")
    assert events().json()["message"] == "count mismatch at cycle 3: got 2"


def test_w7_a2_the_unit_is_passed_on_beside_a_ns_trace(record, project: Path) -> None:
    run = project / ".wafersmith" / "runs" / "sim-w7-events"
    run.mkdir(parents=True)
    (run / "wave.vcd").write_text("$timescale 1ns $end\n$enddefinitions $end\n#0\n#2000\n")
    record(log("icarus-stop.txt"), artifacts=[".wafersmith/runs/sim-w7-events/wave.vcd"])
    assert events().json()["time"] == {"value": "1230", "unit": "ps", "source": "banner"}


def _link_directory(link: Path, target: Path) -> None:
    if sys.platform == "win32":
        made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                              capture_output=True, check=False)
        if made.returncode != 0:
            pytest.skip("a directory junction cannot be created here")
    else:
        try:
            os.symlink(target, link, target_is_directory=True)
        except OSError:
            pytest.skip("a symbolic link cannot be created here")


def test_w7_a2_log_artifacts_pass_the_project_path_checks(record, project: Path,
                                                          tmp_path: Path) -> None:
    outside = tmp_path / "outside.log"
    outside.write_text("FATAL: tb/counter_tb.sv:1: secret\n", encoding="utf-8")
    link = project / "escape"
    _link_directory(link, tmp_path)
    try:
        assert (link / "outside.log").is_file()  # the link works, so the refusal below is real
        refused = ["../outside.log", "escape/outside.log", str(outside), "missing.log"]
        record([], artifacts=refused)
        response = events()
        assert response.json() == {"failure": None} and "secret" not in response.text
        inside = ".wafersmith/runs/sim-w7-events/native.log"
        (project / inside).parent.mkdir(parents=True)
        (project / inside).write_text("ERROR: tb/counter_tb.sv:9: from the log file\n")
        record([], artifacts=[*refused, inside], kind="digital_verification")
        assert events().json()["message"] == "from the log file"
    finally:
        if sys.platform == "win32":
            os.rmdir(link)  # removes the junction only, never what it points to
        else:
            link.unlink()


def test_w7_a2_the_source_only_names_a_file_inside_the_project(record, project: Path,
                                                               tmp_path: Path) -> None:
    outside = tmp_path / "outside.sv"
    outside.write_text("module outside; endmodule\n", encoding="utf-8")
    for printed in ("../outside.sv", outside.as_posix(), "/outside.sv", "tb/missing.sv"):
        record([f"FATAL: {printed}:3: bad"])
        answer = events().json()
        assert answer["message"] == "bad" and "source" not in answer, printed
    # Verilator's report names the file only: the one input of the run with that name.
    named = ["[5] %Fatal: counter_tb.sv:22: Assertion failed in TOP.counter_tb: bad"]
    record(named)
    assert events().json()["source"] == {"path": "tb/counter_tb.sv", "line": 22}
    (project / "other").mkdir()
    (project / "other" / "counter_tb.sv").write_text("// a namesake\n", encoding="utf-8")
    record(named, inputs=("tb/counter_tb.sv", "other/counter_tb.sv"))
    assert "source" not in events().json()  # two files of that name: not chosen by guess


def test_w7_a2_a_log_that_lost_its_start_says_so(record, project: Path) -> None:
    late = ["working"] * (LOG_LINES_KEPT - 1) + ["FATAL: tb/counter_tb.sv:22: late failure"]
    record(late)
    answer = events().json()
    assert answer["truncated"] is True and answer["message"] == "late failure" + CUT_NOTE
    complete = ".wafersmith/runs/sim-w7-events/native.log"
    (project / complete).parent.mkdir(parents=True)
    (project / complete).write_text("ERROR: tb/counter_tb.sv:9: early failure\n" + "\n".join(late))
    record(late, artifacts=[complete])
    answer = events().json()
    assert answer["message"] == "early failure" and "truncated" not in answer
