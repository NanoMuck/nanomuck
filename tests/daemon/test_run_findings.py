import json
from pathlib import Path

from nanomuckd import run_findings
from nanomuckd.adapters import known_messages
from nanomuckd.models import BuildCheck, BuildEvidence, Job
from nanomuckd.run_findings import review_run


def test_review_preserves_passing_checks_warnings_metrics_and_nested_prechecks(tmp_path: Path):
    job = Job(
        id="asic-example",
        kind="asic_flow",
        projectRoot=str(tmp_path),
        projectName="Any design",
        status="succeeded",
        buildEvidence=BuildEvidence(
            accepted=True,
            policy="test",
            checks=[BuildCheck(id="drc", label="DRC", status="passed", value=0)],
        ),
    )
    step = (
        tmp_path
        / ".wafersmith/runs/asic-example/design/runs/asic-example/precheck/out/14-klayout-drc"
    )
    step.mkdir(parents=True)
    (step / "drc.log").write_text(
        "[WARNING DRC-001] A tool warning\n[WARNING DRC-001] A tool warning\n", encoding="utf-8"
    )
    (step / "state_out.json").write_text(
        json.dumps({"metrics": {"custom__violations": 2, "custom__area__um2": 20}})
    )
    (step / "drc.lyrdb").write_text(
        "<report-database><items><item><category>'Rule spacing'</category>"
        "<cell>my_cell</cell><values><value>box: (1,2;3,4)</value></values></item></items>"
        "</report-database>"
    )
    review = review_run(job)
    assert review["checks"][0]["status"] == "passed"
    assert review["events"][0]["occurrences"] == 2
    assert review["events"][0]["step"] == "14-klayout-drc"
    assert review["snapshots"][0]["metrics"]["custom__violations"] == 2
    assert review["markers"][0]["rule"] == "Rule spacing"
    assert review["reports"][0]["markerCount"] == 1
    assert not review["coverage"]["limitedFiles"]


def test_non_asic_history_and_missing_reports_do_not_claim_clean(tmp_path: Path):
    job = Job(
        id="analog-test",
        kind="analog_simulation",
        projectRoot=str(tmp_path),
        projectName="Analog",
        status="succeeded",
        logs=["Warning: convergence workaround"],
    )
    review = review_run(job)
    assert review["checks"] == []
    assert review["events"][0]["severity"] == "warning"
    assert review["coverage"]["logsScanned"] == 0


def test_scan_limits_and_invalid_reports_are_explicit(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(run_findings, "MAX_LOG_BYTES", 1_000_000)
    monkeypatch.setattr(run_findings, "MAX_SCAN_BYTES", 2_000_000)
    job = Job(
        id="asic-broken", kind="asic_flow", projectRoot=str(tmp_path), projectName="Bad reports"
    )
    step = tmp_path / ".wafersmith/runs/asic-broken/01-step"
    step.mkdir(parents=True)
    (step / "state_out.json").write_text("not json")
    (step / "report.lyrdb").write_text("<broken")
    (step / "tool.log").write_text("x" * 3_000_000)
    limited = review_run(job)["coverage"]["limitedFiles"]
    assert len(limited) == 3
    assert any(note.endswith("tool.log: the first 2 of 3 MB were read") for note in limited)


def flood(tmp_path: Path, lines: list[str]) -> dict:
    log = tmp_path / ".wafersmith/runs/asic-flood/40-repair/tool.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return review_run(
        Job(id="asic-flood", kind="asic_flow", projectRoot=str(tmp_path), projectName="Flood")
    )


def test_a_flood_of_one_kind_shares_one_record_and_keeps_its_total(tmp_path: Path):
    routes = [f"[WARNING EST-0026] Missing route to pin _{n}_/A in net n{n}." for n in range(6000)]
    last = "[ERROR DRT-0001] Something else"
    review = flood(tmp_path, [*routes, routes[0], last])
    assert [(event["message"], event["occurrences"]) for event in review["events"]] == [
        (routes[0], 6001),
        (last, 1),
    ]
    first = review["events"][0]
    assert first["alike"] and first["line"] == 1 and first["path"].endswith("tool.log")
    assert "alike" not in review["events"][1]
    assert not review["coverage"]["limitedFiles"]


def test_a_few_lines_of_one_kind_stay_apart(tmp_path: Path):
    routes = [f"[WARNING EST-0026] Missing route to pin _{n}_/A in net n{n}." for n in range(20)]
    other = [line.replace("EST-0026", "EST-0027") for line in routes]
    events = flood(tmp_path, [*routes, *other])["events"]
    assert [event["message"] for event in events] == [*routes, *other]
    assert not any("alike" in event for event in events)


def test_the_limit_of_the_list_says_how_many_lines_are_missing(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(run_findings, "MAX_EVENTS", 3)
    words = ["red", "green", "blue", "grey", "pink"]
    review = flood(tmp_path, [f"Warning: {word}" for word in [*words, "red", "pink"]])
    assert [event["message"][9:] for event in review["events"]] == words[:3]
    assert review["events"][0]["occurrences"] == 2
    assert any("3 more lines" in note for note in review["coverage"]["limitedFiles"])
    assert len(flood(tmp_path, ["Warning: red", "Warning: blue"])["events"]) == 2


def test_half_a_line_at_the_end_of_the_limit_is_no_message(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(run_findings, "MAX_LOG_BYTES", 30)
    monkeypatch.setattr(run_findings, "MAX_SCAN_BYTES", 40)
    review = flood(tmp_path, ["Warning: the first line", "Warning: the second line"])
    assert [event["message"] for event in review["events"]] == ["Warning: the first line"]
    assert len(review["coverage"]["limitedFiles"]) == 1


def test_a_long_log_is_read_to_its_end(tmp_path: Path, monkeypatch):
    """The timing logs of a whole chip have up to 41 MB, and their warnings are near the end."""
    quiet = [f"slack {number} ns met" for number in range(400)]
    lines = [*quiet, "Warning: one", *quiet, "[ERROR X-1] two", "Warning: one"]
    whole = flood(tmp_path, lines)
    for size in (100, 333, 5000):  # pieces of some lines, with other borders each time
        monkeypatch.setattr(run_findings, "MAX_LOG_BYTES", size)
        review = flood(tmp_path, lines)
        assert review["events"] == whole["events"]
        assert review["coverage"] == whole["coverage"] and not review["coverage"]["limitedFiles"]
    assert [(e["message"], e["line"], e["occurrences"]) for e in whole["events"]] == [
        ("Warning: one", 401, 2),
        ("[ERROR X-1] two", 802, 1),
    ]


def test_a_known_message_across_the_border_of_two_pieces_is_known(tmp_path: Path, monkeypatch):
    """The text of a known message has several lines, and a piece of a long log may end in it."""
    entry = next(e for e in known_messages.KNOWN if e.id == "sta-inputs-without-time")
    text = [f"slack {number} ns met" for number in range(50)]
    lines = [*text, entry.texts[0], *entry.after, *text]
    log = tmp_path / ".wafersmith/runs/asic-chip/55-openroad-stapostpnr/nom/sta.log"
    log.parent.mkdir(parents=True)
    log.write_text("\n".join(lines) + "\n", encoding="utf-8")
    job = Job(id="asic-chip", kind="asic_flow", projectRoot=str(tmp_path), projectName="Chip",
              toolVersions={"target": "wafer-space-x", "flow": entry.versions[0]})
    sizes = (10_000, *range(60, 1200, 37))
    for size in sizes:
        monkeypatch.setattr(run_findings, "MAX_LOG_BYTES", size)
        review = review_run(job)
        assert [known["id"] for known in review["knownMessages"]] == [entry.id], size
        assert review["knownMessages"][0]["line"] == 51 and not review["events"]
