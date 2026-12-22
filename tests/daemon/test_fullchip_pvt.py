import importlib.util
from pathlib import Path

path = Path(__file__).resolve().parents[2] / "scripts/verify-fullchip-pvt.py"
spec = importlib.util.spec_from_file_location("fullchip_pvt", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_pvt_matrix_is_complete_and_unique():
    cases = module.cases()
    assert len(cases) == len({c["id"] for c in cases}) == 27
    assert {c["voltage"] for c in cases} == {1.6, 1.8, 1.95}
    assert {c["temperature"] for c in cases} == {-40, 27, 125}


def test_cache_requires_completed_current_settled_measured_evidence():
    case = module.cases()[0]
    report = {
        "status": "completed",
        "sourceSha256": "current",
        "pdkRevision": module.PDK,
        "corner": case["corner"],
        "temperatureC": case["temperature"],
        "voltageV": case["voltage"],
        "settlingReview": {"passed": True},
        "casePassed": True,
        "instrumentationVersion": 2,
        "waveformSha256": "wave",
    }
    assert module.reusable(report, case, "current")
    assert not module.reusable(report, case, "stale")
    assert not module.reusable({**report, "status": "running"}, case, "current")
    assert not module.reusable({**report, "casePassed": False}, case, "current")
    assert not module.reusable({**report, "instrumentationVersion": 1}, case, "current")
