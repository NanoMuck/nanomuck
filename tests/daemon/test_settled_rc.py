import importlib.util
from pathlib import Path

import pytest

path = Path(__file__).resolve().parents[2] / "scripts/review-settled-rc.py"
spec = importlib.util.spec_from_file_location("settled_rc", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_period_uses_time_weighted_mean():
    rows = [
        {"time": t, "v(PADOUT)": t / 1.6e-6, "i(VDD)": -2e-5} for t in (0, 0.1e-6, 0.7e-6, 1.6e-6)
    ]
    result = module.period_measurements(rows, 1.6e-6)
    assert result["outputMeanV"] == pytest.approx(0.5)
    assert result["supplyMeanA"] == pytest.approx(2e-5)


def test_incomplete_period_is_rejected():
    with pytest.raises(ValueError, match="Incomplete"):
        module.period_measurements([], 1.6e-6)


def test_period_interpolates_exact_boundaries():
    rows = [
        {"time": t, "v(PADOUT)": t / 1.6e-6, "i(VDD)": -1e-5}
        for t in (-0.1e-6, 0.3e-6, 1.1e-6, 1.7e-6)
    ]
    result = module.period_measurements(rows, 1.6e-6)
    assert result["outputMeanV"] == pytest.approx(0.5)
    assert result["outputMinV"] == pytest.approx(0)
    assert result["outputMaxV"] == pytest.approx(1)


def stress_fixture():
    devices = [
        {
            "instance": f"X{i}",
            "model": "sky130_fd_pr__nfet_01v8",
            "terminals": {k: f"{k}{i}" for k in "dgsb"},
        }
        for i in range(6)
    ]
    row = {
        f"v(xchip.{node})": (1.8 if k in "dg" else 0)
        for device in devices
        for k, node in device["terminals"].items()
    }
    row.update({"v(VOUT)": 1, "v(PADOUT)": 0.99, "v(FILTER)": 1, "v(PADMON)": 0.99})
    return row, {"analogDevices": devices, "instrumentationVersion": 2}


def test_stress_pass_is_scoped_to_measured_devices():
    row, report = stress_fixture()
    result = module.electrical_review([row], report)
    assert result["passed"]
    assert result["analogPadCurrents"]["ua0PeakA"] == pytest.approx(2e-5)
    assert "Electromigration/current-density signoff" in result["excluded"]


def test_voltage_stress_violation_is_not_waived():
    row, report = stress_fixture()
    row["v(xchip.g2)"] = 2
    result = module.electrical_review([row], report)
    assert not result["passed"]
    assert not result["analogDevices"][2]["passed"]


def test_unmonitored_evidence_cannot_pass_stress():
    assert not module.electrical_review([], {})["passed"]


def test_pmos_forward_body_limit_is_not_the_nmos_limit():
    row, report = stress_fixture()
    report["analogDevices"][0]["model"] = "sky130_fd_pr__pfet_01v8"
    row.update({"v(xchip.d0)": 0.9, "v(xchip.g0)": 0, "v(xchip.s0)": 1.8, "v(xchip.b0)": 1.6})
    result = module.electrical_review([row], report)
    assert not result["passed"]
    assert result["analogDevices"][0]["normalizedBodyMaximumAllowedV"] == 0.1
