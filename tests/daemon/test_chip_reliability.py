import importlib.util
import json
from pathlib import Path

import pytest

repo = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location(
    "chip_reliability", repo / "scripts/review-chip-reliability.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def metrics():
    return json.loads(
        (repo / "examples/pwm-analog-chip/layout/digital/evidence/metrics.json").read_text()
    )


def test_native_timing_review_covers_nine_corners():
    result = module.review_timing(metrics())
    assert result["passed"]
    assert len(result["corners"]) == 9
    assert "not a top-level" in result["scope"]


def test_negative_hold_slack_cannot_pass():
    values = metrics()
    key = next(k for k in values if k.startswith("timing__hold__ws__corner:"))
    values[key] = -0.01
    assert not module.review_timing(values)["passed"]


def test_missing_timing_corner_is_not_accepted():
    values = metrics()
    del values[next(k for k in values if k.startswith("timing__setup__ws__corner:"))]
    with pytest.raises(ValueError, match="nine"):
        module.review_timing(values)
