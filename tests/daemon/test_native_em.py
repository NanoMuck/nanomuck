import hashlib
import importlib.util
from pathlib import Path

import pytest

repo = Path(__file__).resolve().parents[2]


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, repo / "scripts" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


audit = load("em_audit", "audit-pdk-reliability.py")
review = load("em_review", "review-native-core-em.py")
reliability = load("em_reliability", "review-chip-reliability.py")


def test_em_replay_input_changes_are_rejected(tmp_path):
    from nanomuckd.projects import ProjectService

    root = tmp_path / "examples" / "chip"
    output = root / "layout" / "combined"
    output.mkdir(parents=True)
    log = output / "core-em-native.log"
    log.write_text("native result")
    source = tmp_path / "input.odb"
    source.write_text("original")
    evidence = {
        "nets": {},
        "inputs": {"database": {
            "path": "input.odb",
            "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        }},
        "nativeLogSha256": hashlib.sha256(log.read_bytes()).hexdigest(),
    }
    reliability.verify_em_evidence(evidence, root, ProjectService())
    source.write_text("changed")
    with pytest.raises(ValueError, match="replay input is stale"):
        reliability.verify_em_evidence(evidence, root, ProjectService())


def rules():
    return audit.current_density_rules("""LAYER met1
  TYPE ROUTING ;
  WIDTH 0.14 ;
  DCCURRENTDENSITY AVERAGE 2.8 ; # mA/um at Tj = 90oC
  ACCURRENTDENSITY RMS 6.1 ;
END met1
LAYER via
  TYPE CUT ;
  DCCURRENTDENSITY AVERAGE 0.29 ; # mA per cut
END via
""")


def row(current, first="met1", second="met1"):
    return {"Node0 Layer": first, "Node1 Layer": second, "Current": str(current)}


def test_native_units_are_retained():
    values = rules()
    assert values["met1"]["units"] == "mA/um"
    assert values["via"]["units"] == "mA/cut"
    assert "90oC" in values["met1"]["limits"]["DC_AVERAGE"]["comment"]


def test_current_is_compared_in_amperes():
    assert review.screen([row(0.0001)], rules())[0]["passed"]
    assert not review.screen([row(0.001)], rules())[0]["passed"]


def test_unknown_wire_limit_cannot_pass():
    assert not review.screen([row(0, "li1", "li1")], rules())[0]["passed"]


def test_via_screen_uses_weakest_single_cut_limit():
    result = review.screen([row(0.0003, "met1", "met2")], rules())[0]
    assert result["dcLimitA"] == pytest.approx(0.00029)
    assert not result["passed"]


def test_nonfinite_current_is_rejected():
    with pytest.raises(ValueError, match="Nonfinite"):
        review.screen([row(float("nan"))], rules())
