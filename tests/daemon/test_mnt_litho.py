"""Tests of the lithography, e-beam, imprint and etching calculators (``nanomuckd.mnt.litho``).

Every expected number is a hand calculation; the arithmetic is in the comment beside it.
"""

from __future__ import annotations

import math
from itertools import pairwise

import pytest
from nanomuckd.mnt import litho, registry

IDS = (
    "litho-contrast",
    "litho-spin-curve",
    "litho-min-feature",
    "ebeam-proximity",
    "ebeam-write-time",
    "ebeam-dose-test",
    "imprint-residual-layer",
    "etch-plan",
    "etch-koh-opening",
)


def _values(answer: dict) -> dict:
    return {item["key"]: item["value"] for item in answer["outputs"]}


# ------------------------------------------------------------------------------ all calculators


def test_calculators_are_registered_for_milestone_3():
    for calc_id in IDS:
        calc = registry.get(calc_id)
        assert calc.milestone == 3
        assert calc.area == calc_id.split("-")[0]
        assert calc.formula and calc.limits and calc.sources and calc.examples


@pytest.mark.parametrize("calc_id", IDS)
def test_examples_pass(calc_id):
    results = registry.check_examples(calc_id)
    assert results
    assert all(result["passed"] for result in results), results


@pytest.mark.parametrize("calc_id", IDS)
def test_missing_inputs_are_named(calc_id):
    calc = registry.get(calc_id)
    required = [spec.key for spec in calc.inputs if not spec.optional]
    assert required
    with pytest.raises(registry.MissingInputs) as info:
        registry.run(calc_id, {})
    assert info.value.missing == required


def test_a_single_missing_input_is_named_alone():
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("litho-contrast", {"tone": "positive", "dose_low": 10})
    assert info.value.missing == ["dose_high"]
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("etch-koh-opening", {"solve_for": "bottom width", "known_width": 100})
    assert info.value.missing == ["depth"]


# ------------------------------------------------------------------------------ litho-contrast


def test_contrast_refuses_doses_in_the_wrong_order():
    for low, high in ((20, 20), (20, 10)):
        with pytest.raises(registry.CalculatorError, match="larger than the lower dose"):
            registry.run("litho-contrast", {"tone": "positive", "dose_low": low, "dose_high": high})


def test_contrast_curve_shape_for_both_tones():
    # D0 = 10, D100 = 100: log10 D0 = 1, span 1, γ = 1. Points run from x = 0.5 to 2.5 in steps
    # of 0.02; point 50 is x = 1 − 0.5 + 2·0.5 = 1.5, where γ·(x − 1) = 0.5.
    positive = registry.run(
        "litho-contrast", {"tone": "positive", "dose_low": 10, "dose_high": 100}
    )
    points = positive["series"][0]["points"]
    assert points[0][1] == 1.0 and points[-1][1] == 0.0
    assert math.isclose(points[50][0], 1.5) and math.isclose(points[50][1], 0.5)
    negative = registry.run(
        "litho-contrast", {"tone": "negative", "dose_low": 10, "dose_high": 100}
    )
    points = negative["series"][0]["points"]
    assert points[0][1] == 0.0 and points[-1][1] == 1.0
    assert math.isclose(points[50][1], 0.5)


def test_contrast_halves_when_the_dose_ratio_is_squared():
    # 10 -> 100: log10 = 1, γ = 1. 10 -> 1000: log10 = 2, γ = 0.5 (below 1: low-contrast warning).
    one = _values(
        registry.run("litho-contrast", {"tone": "positive", "dose_low": 10, "dose_high": 100})
    )
    two = registry.run("litho-contrast", {"tone": "positive", "dose_low": 10, "dose_high": 1000})
    assert math.isclose(_values(two)["gamma"], one["gamma"] / 2)
    assert any("low contrast" in warning for warning in two["warnings"])


# ------------------------------------------------------------------------------ litho-spin-curve


def test_spin_fit_recovers_a_known_power_law():
    # Data generated from t = 1e5·ω^(−0.6); the log-log least squares must return α = 0.6, k = 1e5.
    rows = [[speed, 1e5 * speed**-0.6] for speed in (1000, 2000, 3000, 4000, 5000, 6000)]
    answer = registry.run("litho-spin-curve", {"measurements": rows, "target_speed": 2500})
    values = _values(answer)
    assert math.isclose(values["alpha"], 0.6, rel_tol=1e-9)
    assert math.isclose(values["k"], 1e5, rel_tol=1e-9)
    assert math.isclose(values["r_squared"], 1.0, rel_tol=1e-9)
    assert math.isclose(values["predicted_thickness"], 1e5 * 2500**-0.6, rel_tol=1e-9)
    assert answer["warnings"] == []  # inside the range, α in 0.3..1, R² = 1, six speeds


def test_spin_fit_accepts_csv_text_and_warns_on_extrapolation():
    text = "rpm,nm\n1600,1200\n2500,960\n3600,800\n6400,600"
    answer = registry.run("litho-spin-curve", {"measurements": text, "target_speed": 9000})
    # 48000/√9000 = 48000/94.86833 = 505.964 nm
    assert math.isclose(_values(answer)["predicted_thickness"], 505.964, rel_tol=1e-5)
    assert any("extrapolated" in warning for warning in answer["warnings"])


def test_spin_fit_without_target_leaves_the_prediction_empty():
    answer = registry.run(
        "litho-spin-curve", {"measurements": [[1600, 1200], [2500, 960], [3600, 800]]}
    )
    item = next(o for o in answer["outputs"] if o["key"] == "predicted_thickness")
    assert item["value"] is None and "target" in item["note"]
    assert math.isclose(_values(answer)["alpha"], 0.5, rel_tol=1e-9)
    assert any("Only 3 different speeds" in warning for warning in answer["warnings"])


def test_spin_fit_refuses_fewer_than_three_speeds_and_bad_rows():
    with pytest.raises(registry.CalculatorError, match="at least 3 different spin speeds"):
        registry.run(
            "litho-spin-curve",
            {"measurements": [[1000, 900], [1000, 880], [2000, 650], [2000, 640]]},
        )
    with pytest.raises(registry.CalculatorError, match="row 2"):
        registry.run("litho-spin-curve", {"measurements": [[1000, 900], [2000, 0], [3000, 500]]})
    with pytest.raises(registry.CalculatorError):  # the registry needs 3 rows
        registry.run("litho-spin-curve", {"measurements": [[1000, 900], [2000, 650]]})


# ------------------------------------------------------------------------------ litho-min-feature


def test_min_feature_scales_with_the_square_root():
    base = _values(
        registry.run("litho-min-feature", {"wavelength": 365, "gap": 10, "resist_thickness": 1})
    )
    # s + d/2: 10 + 0.5 = 10.5; 41.5 + 0.5 = 42 = 4 × 10.5, so b_min doubles.
    wide = _values(
        registry.run("litho-min-feature", {"wavelength": 365, "gap": 41.5, "resist_thickness": 1})
    )
    assert math.isclose(wide["half_pitch"], 2 * base["half_pitch"], rel_tol=1e-12)
    # 4 × λ doubles b_min as well; the contact value does not depend on the gap.
    long = _values(
        registry.run("litho-min-feature", {"wavelength": 1460, "gap": 10, "resist_thickness": 1})
    )
    assert math.isclose(long["half_pitch"], 2 * base["half_pitch"], rel_tol=1e-12)
    assert math.isclose(wide["contact_half_pitch"], base["contact_half_pitch"], rel_tol=1e-12)
    assert math.isclose(base["period"], 2 * base["half_pitch"], rel_tol=1e-12)


def test_min_feature_warns_for_contact_and_sub_wavelength_results():
    # 1.5·√(0.365 × 0.05) = 1.5 × 0.13509 = 0.2026 µm < 0.365 µm.
    answer = registry.run(
        "litho-min-feature", {"wavelength": 365, "gap": 0, "resist_thickness": 0.1}
    )
    assert any("Hard contact" in warning for warning in answer["warnings"])
    assert any("smaller than the wavelength" in warning for warning in answer["warnings"])


# ------------------------------------------------------------------------------ ebeam-proximity


def _kernel(distance, width, alpha, beta, eta):
    """Independent re-implementation of the line-spread kernel, for the residual check."""
    half = width / 2
    forward = (math.erf((distance + half) / alpha) - math.erf((distance - half) / alpha)) / 2
    back = (math.erf((distance + half) / beta) - math.erf((distance - half) / beta)) / 2
    return (forward + eta * back) / (1 + eta)


DENSE = {
    "alpha": 0.05,
    "beta": 10.0,
    "eta": 0.7,
    "line_width": 0.2,
    "pitch": 0.4,
    "lines": 51,
    "isolated_line": "yes",
    "tolerance": 0.1,
}


def test_proximity_correction_evens_out_a_line_space_pattern_within_the_tolerance():
    # The planned check: the correction evens out a standard test pattern in the model
    # to within the stated limit. Rough hand estimate of the uncorrected pattern: target
    # K0 = (erf(2) + 0.7·erf(0.01))/1.7 = (0.99532 + 0.00790)/1.7 = 0.5901; each neighbour adds
    # 0.7/1.7 × 0.2/(√π·10) × exp(−(0.04 n)²) = 0.004646·exp(−0.0016 n²); the centre line has
    # 2 × Σ(n=1..25) ≈ 2 × 18.35 → +0.1705, i.e. about 29 % too much energy before correction.
    answer = registry.run("ebeam-proximity", DENSE)
    values = _values(answer)
    assert 25 < values["max_deviation_before"] < 33
    assert values["max_deviation_after"] <= 0.1
    assert 1 <= values["iterations"] < litho.MAX_PROXIMITY_ITERATIONS
    rows = [row for row in answer["table"]["rows"] if isinstance(row[0], int)]
    assert len(rows) == 51
    assert answer["table"]["rows"][-1][0] == "isolated"
    doses = [row[3] for row in rows]
    # dense centre needs less dose than the edges; every array line less than the isolated line
    assert doses[25] < doses[0] and doses[25] < doses[-1]
    assert doses[25] <= min(doses) * (1 + 1e-3)
    assert max(doses) < 1.0
    assert values["min_relative_dose"] == min(doses) and values["max_relative_dose"] == max(doses)
    for i in range(51):  # symmetric pattern, symmetric doses
        assert math.isclose(doses[i], doses[50 - i], rel_tol=1e-9)
    # Independent residual: recompute every line-centre energy from the returned doses.
    width, pitch = DENSE["line_width"], DENSE["pitch"]
    args = (width, DENSE["alpha"], DENSE["beta"], DENSE["eta"])
    target = _kernel(0.0, *args)
    for i in range(51):
        energy = sum(doses[j] * _kernel(abs(i - j) * pitch, *args) for j in range(51))
        assert abs(energy / target - 1) <= 0.001 + 1e-9


def test_proximity_correction_with_the_mean_as_target_also_converges():
    answer = registry.run("ebeam-proximity", {**DENSE, "isolated_line": "no", "tolerance": 0.01})
    values = _values(answer)
    assert values["max_deviation_after"] <= 0.01
    doses = [row[3] for row in answer["table"]["rows"]]
    assert len(doses) == 51  # no isolated row
    assert doses[25] < doses[0]
    assert values["min_relative_dose"] < 1.0 < values["max_relative_dose"]


def test_a_longer_row_is_refused_with_the_way_to_its_dose():
    field = next(i for i in registry.get("ebeam-proximity").inputs if i.key == "lines")
    with pytest.raises(registry.CalculatorError) as refused:
        registry.run("ebeam-proximity", {**DENSE, "lines": 1000})
    assert "Number of lines must be at most 301. In a longer row," in str(refused.value)
    assert "take the dose of the middle line" in str(refused.value)
    assert field.help == "At most 301. In a longer row the lines in the middle get the same dose."


@pytest.mark.parametrize(("line_width", "eta"), [(0.05, 0.5), (0.1, 0.7), (0.16, 1.0)])
def test_the_middle_of_301_lines_is_the_dose_inside_a_longer_row(line_width, eta):
    # The smallest pitch for which the sentence above promises it: 150 pitches are 3 beta.
    row = {**DENSE, "pitch": 0.2, "alpha": 0.01, "line_width": line_width, "eta": eta,
           "tolerance": 0.01}
    longer = litho._proximity({**row, "lines": 451})["table"]["rows"]
    middle = litho._proximity({**row, "lines": 301})["table"]["rows"][150][3]
    assert all(math.isclose(line[3], middle, rel_tol=1e-3) for line in longer[150:301])


def test_a_single_line_needs_no_correction():
    answer = registry.run("ebeam-proximity", {**DENSE, "lines": 1})
    values = _values(answer)
    assert values["iterations"] == 0
    assert values["max_deviation_before"] == 0.0
    assert values["min_relative_dose"] == 1.0 == values["max_relative_dose"]


def test_proximity_refuses_overlapping_lines_and_fractional_line_counts():
    with pytest.raises(registry.CalculatorError, match="overlap"):
        registry.run("ebeam-proximity", {**DENSE, "pitch": 0.1})
    with pytest.raises(registry.CalculatorError, match="whole number"):
        registry.run("ebeam-proximity", {**DENSE, "lines": 2.5})


def test_proximity_reports_non_convergence_when_no_positive_doses_exist():
    # Three lines, η = 0 (forward only), α = 5 µm ≫ pitch 0.2 µm, w = 0.1 µm: the kernel is a
    # wide bell, K_n ≈ c·exp(−n²ε) with ε = (0.2/5)² = 0.0016. For any positive edge dose a and
    # centre dose b, E_centre/E_edge = (2a·K1 + b·K0)/(a·(K0 + K2) + b·K1) is a monotone function
    # of b/a with end values 2K1/(K0 + K2) = 2e^−ε/(1 + e^−4ε) = 1.996803/1.993620 = 1.0016 and
    # K0/K1 = e^ε = 1.0016; so the centre always gets ≥ 0.16 % more energy than the edges and both
    # cannot be within 0.01 % of the target. (The linear solution has b/a ≈ −2, a negative dose.)
    inputs = {
        "alpha": 5.0,
        "beta": 1.0,
        "eta": 0.0,
        "line_width": 0.1,
        "pitch": 0.2,
        "lines": 3,
        "isolated_line": "no",
        "tolerance": 0.01,
    }
    with pytest.raises(registry.CalculatorError, match="did not converge in 200 iterations"):
        registry.run("ebeam-proximity", inputs)


# ------------------------------------------------------------------------------ ebeam-write-time


def test_write_time_scales_with_dose_and_current_and_converts_units():
    base = {"area": 1.0, "area_unit": "mm²", "dose": 300.0, "current": 1.0}
    one = _values(registry.run("ebeam-write-time", base))
    assert math.isclose(one["beam_time"], 3000.0)  # 300 µC/cm² × 0.01 cm² / 1 nA = 3000 s
    double_current = _values(registry.run("ebeam-write-time", {**base, "current": 2.0}))
    assert math.isclose(double_current["beam_time"], one["beam_time"] / 2)
    double_dose = _values(registry.run("ebeam-write-time", {**base, "dose": 600.0}))
    assert math.isclose(double_dose["beam_time"], one["beam_time"] * 2)
    micro = _values(registry.run("ebeam-write-time", {**base, "area": 1e6, "area_unit": "µm²"}))
    assert math.isclose(micro["beam_time"], one["beam_time"])  # 1 mm² = 10⁶ µm²
    assert one["settling_total"] is None


def test_write_time_needs_settling_time_and_shots_together():
    base = {"area": 1.0, "area_unit": "mm²", "dose": 300.0, "current": 1.0}
    with pytest.raises(registry.CalculatorError, match="or neither"):
        registry.run("ebeam-write-time", {**base, "settling_time": 1.0})
    with pytest.raises(registry.CalculatorError, match="whole number"):
        registry.run("ebeam-write-time", {**base, "settling_time": 1.0, "shots": 10.5})


def test_long_writes_are_flagged():
    # 1 cm² = 100 mm² at 1000 µC/cm² and 1 nA: 1000e-6 C / 1e-9 A = 1e6 s > 1 day.
    answer = registry.run(
        "ebeam-write-time", {"area": 100.0, "area_unit": "mm²", "dose": 1000.0, "current": 1.0}
    )
    assert math.isclose(_values(answer)["total_time"], 1e6)
    assert any("more than a day" in warning for warning in answer["warnings"])


# ------------------------------------------------------------------------------ ebeam-dose-test


def test_dose_test_table_has_constant_ratio_or_step():
    geometric = registry.run(
        "ebeam-dose-test",
        {"dose_first": 100, "dose_last": 1600, "fields": 5, "spacing": "geometric"},
    )
    doses = [row[1] for row in geometric["table"]["rows"]]
    assert len(doses) == 5 and doses[0] == 100 and doses[-1] == 1600
    for first, second in pairwise(doses):
        assert math.isclose(second / first, 2.0)  # 16^(1/4) = 2
    linear = registry.run(
        "ebeam-dose-test", {"dose_first": 300, "dose_last": 200, "fields": 11, "spacing": "linear"}
    )
    doses = [row[1] for row in linear["table"]["rows"]]
    assert math.isclose(_values(linear)["step"], -10.0)  # (200 − 300)/10, descending works
    assert doses[-1] == 200
    # largest relative step is the last one: 200/210 − 1 = −4.7619 % in magnitude
    assert math.isclose(_values(linear)["largest_step"], 100 * (1 - 200 / 210), rel_tol=1e-9)


def test_dose_test_refuses_equal_doses_and_fractional_fields():
    with pytest.raises(registry.CalculatorError, match="equal"):
        registry.run(
            "ebeam-dose-test",
            {"dose_first": 300, "dose_last": 300, "fields": 5, "spacing": "linear"},
        )
    with pytest.raises(registry.CalculatorError, match="whole number"):
        registry.run(
            "ebeam-dose-test",
            {"dose_first": 100, "dose_last": 300, "fields": 4.5, "spacing": "linear"},
        )


# --------------------------------------------------------------------------- imprint-residual-layer


def test_residual_layer_refuses_incomplete_filling():
    # f_c·h = 0.5 × 100 = 50 nm of resist needed, only 40 nm present.
    with pytest.raises(registry.CalculatorError, match="incomplete filling"):
        registry.run(
            "imprint-residual-layer",
            {"initial_thickness": 40, "cavity_depth": 100, "cavity_fraction": 50},
        )


def test_residual_layer_falls_linearly_with_cavity_fraction_and_reaches_zero():
    flat = _values(
        registry.run(
            "imprint-residual-layer",
            {"initial_thickness": 50, "cavity_depth": 100, "cavity_fraction": 0},
        )
    )
    assert flat["residual_layer"] == 50  # flat stamp: h_r = h0
    quarter = _values(
        registry.run(
            "imprint-residual-layer",
            {"initial_thickness": 50, "cavity_depth": 100, "cavity_fraction": 25},
        )
    )
    assert math.isclose(quarter["residual_layer"], 25)  # 50 − 0.25 × 100
    full = registry.run(
        "imprint-residual-layer",
        {"initial_thickness": 50, "cavity_depth": 100, "cavity_fraction": 50},
    )
    assert abs(_values(full)["residual_layer"]) < 1e-9  # 50 − 0.5 × 100 = 0
    assert any("zero" in warning for warning in full["warnings"])
    item = next(o for o in full["outputs"] if o["key"] == "needed_initial")
    assert item["value"] is None and "target" in item["note"]


# ------------------------------------------------------------------------------ etch-plan

ETCH = {
    "film_thickness": 1000.0,
    "etch_rate": 100.0,
    "thickness_nonuniformity": 0.0,
    "rate_nonuniformity": 0.0,
    "extra_overetch": 0.0,
    "mask_thickness": 500.0,
    "selectivity": 5.0,
    "lateral_ratio": 0.0,
}


def test_etch_plan_refuses_a_consumed_mask():
    # 1000 nm at selectivity 5 uses 200 nm of mask; only 100 nm present.
    with pytest.raises(registry.CalculatorError, match="mask is used up"):
        registry.run("etch-plan", {**ETCH, "mask_thickness": 100.0})


def test_etch_plan_over_etch_and_undercut_behaviour():
    plain = _values(registry.run("etch-plan", ETCH))
    assert plain["total_time"] == plain["nominal_time"] == 10.0  # 1000/100
    assert plain["undercut"] == 0.0  # lateral ratio 0
    assert math.isclose(plain["mask_used"], 200.0)  # 1000/5
    # +10 % thickness spread alone: 1000 × 1.1/100 = 11 min, over-etch 10 %.
    thick = _values(registry.run("etch-plan", {**ETCH, "thickness_nonuniformity": 10.0}))
    assert math.isclose(thick["total_time"], 11.0) and math.isclose(thick["over_etch"], 10.0)
    # isotropic: undercut = 1 × 100 nm/min × 11 min = 1100 nm (over-etch included)
    iso = _values(
        registry.run("etch-plan", {**ETCH, "thickness_nonuniformity": 10.0, "lateral_ratio": 1.0})
    )
    assert math.isclose(iso["undercut"], 1100.0)


def test_etch_plan_warns_when_little_mask_remains():
    # 1000/5 = 200 nm used of 220 nm: 20 nm (9 %) left.
    answer = registry.run("etch-plan", {**ETCH, "mask_thickness": 220.0})
    assert math.isclose(_values(answer)["mask_remaining"], 20.0)
    assert any("remains at the fastest point" in warning for warning in answer["warnings"])


# ------------------------------------------------------------------------------ etch-koh-opening


def test_koh_angle_is_arctan_sqrt2():
    assert math.isclose(math.degrees(litho.KOH_ANGLE), 54.7356103, rel_tol=1e-8)
    assert math.isclose(math.tan(litho.KOH_ANGLE), math.sqrt(2), rel_tol=1e-12)


def test_koh_round_trip_and_depth_dependence():
    forward = _values(
        registry.run(
            "etch-koh-opening", {"solve_for": "bottom width", "known_width": 1000, "depth": 380}
        )
    )
    back = _values(
        registry.run(
            "etch-koh-opening",
            {"solve_for": "mask opening", "known_width": forward["bottom_width"], "depth": 380},
        )
    )
    assert math.isclose(back["mask_opening"], 1000, rel_tol=1e-12)
    deeper = _values(
        registry.run(
            "etch-koh-opening", {"solve_for": "bottom width", "known_width": 1000, "depth": 381}
        )
    )
    # one more µm of depth narrows the bottom by 2/tan θ = √2 µm
    assert math.isclose(
        forward["bottom_width"] - deeper["bottom_width"], math.sqrt(2), rel_tol=1e-9
    )


def test_koh_refuses_a_pit_that_self_terminates():
    # 100 µm opening: V-groove depth 100/√2 = 70.71 µm < 100 µm wanted.
    with pytest.raises(registry.CalculatorError, match="70.71"):
        registry.run(
            "etch-koh-opening", {"solve_for": "bottom width", "known_width": 100, "depth": 100}
        )


def test_koh_exact_v_groove_gives_zero_bottom_and_a_warning():
    answer = registry.run(
        "etch-koh-opening",
        {"solve_for": "bottom width", "known_width": 100 * math.sqrt(2), "depth": 100},
    )
    assert abs(_values(answer)["bottom_width"]) < 1e-9
    assert any("V-groove" in warning for warning in answer["warnings"])


# ------------------------------------------------------------------------------ review, December


def test_spin_fit_with_repeats_at_three_speeds_does_not_claim_one_degree_of_freedom():
    # 9 rows and 2 fitted numbers leave 7 degrees of freedom, not 1; the warning is about the
    # number of different speeds.
    rows = [[s, 48000 * s**-0.5 * f] for s in (1000, 2000, 4000) for f in (0.99, 1.0, 1.01)]
    answer = registry.run("litho-spin-curve", {"measurements": rows})
    three = [text for text in answer["warnings"] if "Only 3 different speeds" in text]
    assert len(three) == 1
    assert "degree of freedom" not in three[0]
