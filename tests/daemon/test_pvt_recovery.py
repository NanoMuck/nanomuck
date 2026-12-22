import pytest
from nanomuckd.pvt_recovery import export_retry_cases, preserve_waveform


def test_only_export_failure_selected():
    cases = [{"id": name} for name in ("ok", "export", "electrical")]
    matrix = {
        "status": "failed",
        "sourceSha256": "hash",
        "cases": {
            "ok": {"status": "passed"},
            "export": {"status": "failed"},
            "electrical": {"status": "failed"},
        },
    }
    log = "PPerror: syntax error\nngspice completed without producing waveform data"
    assert export_retry_cases(
        matrix, "hash", cases, lambda name: log if name == "export" else "settling failed"
    ) == [{"id": "export"}]
    assert matrix["cases"]["ok"]["status"] == "passed"


def test_cached_copy_failure_selected_without_rerunning_other_cases():
    cases = [{"id": "cached"}, {"id": "passed"}]
    matrix = {
        "status": "failed",
        "sourceSha256": "hash",
        "cases": {
            "cached": {"status": "failed", "error": "source and target are the same file"},
            "passed": {"status": "passed"},
        },
    }
    assert export_retry_cases(matrix, "hash", cases, lambda _: "") == [{"id": "cached"}]


def test_preserve_waveform_accepts_existing_canonical_file(tmp_path):
    source = tmp_path / "wave.csv"
    source.write_text("time,result\n0,1\n")
    preserve_waveform(source, source)
    assert source.read_text() == "time,result\n0,1\n"
    target = tmp_path / "copy.csv"
    preserve_waveform(source, target)
    assert target.read_bytes() == source.read_bytes()


@pytest.mark.parametrize("mutation", ["source", "running", "incomplete"])
def test_recovery_refuses_unknown_or_changed_batch(mutation):
    matrix = {"status": "failed", "sourceSha256": "hash", "cases": {"one": {"status": "failed"}}}
    if mutation == "source":
        matrix["sourceSha256"] = "changed"
    elif mutation == "running":
        matrix["status"] = "running"
    else:
        matrix["cases"] = {}
    with pytest.raises(ValueError):
        export_retry_cases(matrix, "hash", [{"id": "one"}], lambda _: "")
