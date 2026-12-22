"""Tests of the MNT measurement evaluation (from measured data to values).

Plan check: "every evaluation finds the right values in data made with known values, and refuses
damaged files". Every data set below is built from known values (no random numbers; any scatter is
a fixed sequence written here) and every expected number is worked out by hand in a comment. Where
scatter is added it is chosen orthogonal to the fitted model (it sums to zero and is uncorrelated
with x), so the fitted values come back exactly and the scatter statistics follow by hand.
"""

from __future__ import annotations

import math

import pytest
from nanomuckd.mnt import evaluation, registry

IDS = [
    "measure-four-point-probe",
    "measure-van-der-pauw",
    "measure-hall",
    "measure-tlm",
    "measure-step-height",
    "measure-roughness",
    "measure-line-width",
    "measure-film-thickness",
    "measure-peak-fit",
    "measure-mosfet",
    "measure-uncertainty-budget",
    "measure-control-chart",
    "measure-doe-full-factorial",
]


def run(calculator_id: str, inputs: dict) -> tuple[dict, dict]:
    answer = registry.run(calculator_id, inputs)
    return {item["key"]: item["value"] for item in answer["outputs"]}, answer


def close(value: float, expected: float, rel: float = 1e-9) -> bool:
    return math.isclose(value, expected, rel_tol=rel, abs_tol=rel if expected == 0 else 0.0)


# ------------------------------------------------------------------------------------------------
# Registration, examples and missing inputs (all calculators)
# ------------------------------------------------------------------------------------------------


def test_all_calculators_are_registered_with_formula_limits_and_sources():
    for calculator_id in IDS:
        calc = registry.get(calculator_id)
        assert calc.area == "measure"
        assert calc.milestone == 6
        assert calc.formula and calc.limits and calc.sources and calc.examples


@pytest.mark.parametrize("calculator_id", IDS)
def test_examples_pass(calculator_id):
    results = registry.check_examples(calculator_id)
    assert results
    failed = [result for result in results if not result["passed"]]
    assert not failed, failed


@pytest.mark.parametrize("calculator_id", IDS)
def test_missing_inputs_are_named(calculator_id):
    calc = registry.get(calculator_id)
    required = [spec.key for spec in calc.inputs if not spec.optional]
    with pytest.raises(registry.MissingInputs) as caught:
        registry.run(calculator_id, {})
    assert caught.value.missing == required


# ------------------------------------------------------------------------------------------------
# Damaged tables are refused with a plain message
# ------------------------------------------------------------------------------------------------

STEP_RANGES = {
    "reference_start": 0.0,
    "reference_end": 8.0,
    "level_start": 13.0,
    "level_end": 20.0,
    "levelling": "none",
}

# calculator id: (table key, columns, min_rows, good rows, other inputs)
GOOD = {
    "measure-four-point-probe": (
        "iv_points",
        ("current", "voltage"),
        1,
        [[-1.0, -2.0], [-0.5, -1.0], [0.5, 1.0], [1.0, 2.0]],
        {"correction_factor": 1.0},
    ),
    "measure-tlm": (
        "measurements",
        ("spacing", "resistance"),
        3,
        [[5.0, 6.5], [10.0, 9.0], [20.0, 14.0], [40.0, 24.0]],
        {"contact_width": 100.0},
    ),
    "measure-step-height": (
        "profile",
        ("x", "z"),
        4,
        evaluation.example_step_profile(),
        STEP_RANGES,
    ),
    "measure-roughness": ("profile", ("x", "z"), 8, evaluation.example_roughness_profile(), {}),
    "measure-line-width": (
        "profile",
        ("x", "z"),
        5,
        evaluation.example_line_profile(),
        {"threshold_fraction": 0.5, "feature": "raised line"},
    ),
    "measure-film-thickness": (
        "readings",
        ("thickness",),
        2,
        [[98.0], [102.0], [99.0], [101.0], [100.0]],
        {"coverage_factor": 2.0},
    ),
    "measure-peak-fit": (
        "spectrum",
        ("x", "y"),
        8,
        evaluation.example_gaussian_spectrum(),
        {"shape": "Gaussian"},
    ),
    "measure-mosfet": (
        "transfer_curve",
        ("V_GS", "I_D"),
        5,
        evaluation.example_transfer_curve(),
        {"drain_voltage": 0.1, "channel": "n-channel"},
    ),
    "measure-uncertainty-budget": (
        "contributions",
        ("c", "u"),
        1,
        [[1.0, 0.3], [2.0, 0.2]],
        {"coverage_factor": 2.0},
    ),
    "measure-control-chart": ("run_values", ("value",), 2, [[10.0], [11.0], [12.0], [11.0]], {}),
    "measure-doe-full-factorial": ("factors", ("low", "high"), 2, [[100.0, 200.0], [1.0, 3.0]], {}),
}


def csv_text(columns, rows) -> str:
    """CSV text with a header line, as pasted from an instrument export."""
    lines = [",".join(columns)] + [",".join(cell for cell in row) for row in rows]
    return "\n".join(lines)


def text_rows(rows):
    return [[repr(float(cell)) for cell in row] for row in rows]


@pytest.mark.parametrize("calculator_id", sorted(GOOD))
def test_good_tables_are_accepted_as_list_and_as_csv(calculator_id):
    key, columns, _, rows, others = GOOD[calculator_id]
    from_list, _ = run(calculator_id, {key: rows, **others})
    from_csv, _ = run(calculator_id, {key: csv_text(columns, text_rows(rows)), **others})
    assert from_list.keys() == from_csv.keys()
    for name, value in from_list.items():
        if value is None:
            assert from_csv[name] is None
        else:
            # repr() round-trips floats exactly, so both paths see the same numbers
            assert close(from_csv[name], value, 1e-12), name


@pytest.mark.parametrize("calculator_id", sorted(GOOD))
def test_cell_that_is_not_a_number_is_refused(calculator_id):
    key, columns, _, rows, others = GOOD[calculator_id]
    cells = text_rows(rows)
    cells[1][0] = "abc"  # second data row: a first line that is not numbers would be a header
    with pytest.raises(registry.CalculatorError, match="is not a number"):
        registry.run(calculator_id, {key: csv_text(columns, cells), **others})


@pytest.mark.parametrize("calculator_id", sorted(GOOD))
def test_nan_cell_is_refused(calculator_id):
    key, columns, _, rows, others = GOOD[calculator_id]
    cells = text_rows(rows)
    cells[1][-1] = "nan"
    with pytest.raises(registry.CalculatorError, match="is not finite"):
        registry.run(calculator_id, {key: csv_text(columns, cells), **others})


@pytest.mark.parametrize("calculator_id", sorted(c for c in GOOD if len(GOOD[c][1]) > 1))
def test_row_with_too_few_columns_is_refused(calculator_id):
    key, columns, _, rows, others = GOOD[calculator_id]
    cells = text_rows(rows)
    cells[1] = cells[1][:-1]
    with pytest.raises(registry.CalculatorError, match="values; expected"):
        registry.run(calculator_id, {key: csv_text(columns, cells), **others})


@pytest.mark.parametrize("calculator_id", sorted(GOOD))
def test_too_few_rows_are_refused(calculator_id):
    key, columns, min_rows, rows, others = GOOD[calculator_id]
    short = rows[: min_rows - 1]
    with pytest.raises(registry.CalculatorError, match="needs at least"):
        registry.run(calculator_id, {key: short, **others})
    with pytest.raises(registry.CalculatorError, match="needs at least"):
        registry.run(calculator_id, {key: csv_text(columns, text_rows(short)), **others})


ALL_EQUAL_X = {
    "measure-four-point-probe": [[1.0, 2.0], [1.0, 2.1], [1.0, 1.9]],
    "measure-tlm": [[10.0, 9.0], [10.0, 9.1], [10.0, 8.9]],
    "measure-step-height": [[5.0, float(i)] for i in range(10)],
    "measure-roughness": [[5.0, float(i)] for i in range(10)],
    "measure-line-width": [[5.0, float(i)] for i in range(10)],
    "measure-peak-fit": [[5.0, float(i)] for i in range(10)],
    "measure-mosfet": [[0.5, 1e-6 * (i + 1)] for i in range(10)],
}


@pytest.mark.parametrize("calculator_id", sorted(ALL_EQUAL_X))
def test_all_equal_x_is_refused(calculator_id):
    key, _, _, _, others = GOOD[calculator_id]
    with pytest.raises(registry.CalculatorError, match="are equal"):
        registry.run(calculator_id, {key: ALL_EQUAL_X[calculator_id], **others})


def test_repeated_x_in_a_profile_is_refused():
    rows = evaluation.example_roughness_profile()
    rows[5] = [rows[4][0], rows[5][1]]
    with pytest.raises(registry.CalculatorError, match="appears twice"):
        registry.run("measure-roughness", {"profile": rows})


# ------------------------------------------------------------------------------------------------
# Four-point probe
# ------------------------------------------------------------------------------------------------


def test_four_point_probe_scales_with_voltage_and_correction_factor():
    rows = [[-1.0, -2.0], [1.0, 2.0]]  # V/I = 2 Ω, no offset
    base, _ = run("measure-four-point-probe", {"iv_points": rows, "correction_factor": 1.0})
    # π/ln 2 · 2 = 4.532360141827194 · 2 = 9.064720283654388 Ω/sq
    assert close(base["sheet_resistance"], 9.064720283654388)
    doubled, _ = run(
        "measure-four-point-probe",
        {"iv_points": [[i, 2 * v] for i, v in rows], "correction_factor": 1.0},
    )
    assert close(doubled["sheet_resistance"], 2 * base["sheet_resistance"])
    corrected, _ = run("measure-four-point-probe", {"iv_points": rows, "correction_factor": 0.5})
    assert close(corrected["sheet_resistance"], 0.5 * base["sheet_resistance"])
    assert base["resistivity"] is None  # no thickness, no resistivity


def test_four_point_probe_refuses_falling_voltage():
    with pytest.raises(registry.CalculatorError, match="not positive"):
        registry.run(
            "measure-four-point-probe",
            {"iv_points": [[1.0, -1.0], [2.0, -2.0]], "correction_factor": 1.0},
        )


def test_four_point_probe_warns_for_thick_film():
    _, answer = run(
        "measure-four-point-probe",
        {
            "iv_points": [[1.0, 1.0], [2.0, 2.0]],
            "correction_factor": 1.0,
            "thickness": 1000.0,
            "probe_spacing": 1.0,
        },
    )  # t = 1 µm > s/2 = 0.5 µm
    assert any("half the probe spacing" in text for text in answer["warnings"])


# ------------------------------------------------------------------------------------------------
# Van der Pauw: the solver converges to the constructed answer
# ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("share", [0.05, 0.1, 0.25, 0.4, 0.5])
def test_van_der_pauw_solver_recovers_constructed_sheet_resistance(share):
    # exp(−πR_A/R_s) = share and exp(−πR_B/R_s) = 1 − share add up to 1 for R_s = 250 Ω/sq
    sheet = 250.0
    r_a = -sheet * math.log(share) / math.pi
    r_b = -sheet * math.log(1.0 - share) / math.pi
    solution = evaluation.solve_van_der_pauw(r_a, r_b)
    assert abs(solution["sheet_resistance"] / sheet - 1.0) < 1e-11
    assert abs(solution["residual"]) < 1e-12
    assert solution["iterations"] <= 400


def test_van_der_pauw_is_symmetric_and_scales_linearly():
    first = evaluation.solve_van_der_pauw(30.0, 7.0)["sheet_resistance"]
    swapped = evaluation.solve_van_der_pauw(7.0, 30.0)["sheet_resistance"]
    tripled = evaluation.solve_van_der_pauw(90.0, 21.0)["sheet_resistance"]
    assert close(first, swapped, 1e-12)
    assert close(tripled, 3.0 * first, 1e-11)
    # the root lies between πR_min/ln 2 and πR_max/ln 2
    assert evaluation.PI_OVER_LN2 * 7.0 < first < evaluation.PI_OVER_LN2 * 30.0


def test_van_der_pauw_factor_falls_with_asymmetry_and_warns_above_two():
    factors = []
    for share in (0.5, 0.4, 0.25, 0.05):  # ratios 1, 1.79, 4.82, 58.4
        r_a = -100.0 * math.log(share) / math.pi
        r_b = -100.0 * math.log(1.0 - share) / math.pi
        outputs, answer = run("measure-van-der-pauw", {"resistance_a": r_a, "resistance_b": r_b})
        factors.append(outputs["correction_factor"])
        ratio = r_a / r_b
        assert bool(answer["warnings"]) == (ratio > 2.0)
    assert close(factors[0], 1.0, 1e-12)
    assert factors[0] > factors[1] > factors[2] > factors[3] > 0.0


def test_van_der_pauw_refuses_zero_resistance():
    with pytest.raises(registry.CalculatorError, match="greater than 0"):
        registry.run("measure-van-der-pauw", {"resistance_a": 0.0, "resistance_b": 5.0})


# ------------------------------------------------------------------------------------------------
# Hall effect
# ------------------------------------------------------------------------------------------------

HALL = {"hall_voltage": -6.241509074, "current": 1.0, "magnetic_field": 0.5, "thickness": 500.0}


def test_hall_density_halves_when_hall_voltage_doubles():
    base, _ = run("measure-hall", HALL)
    doubled, _ = run("measure-hall", {**HALL, "hall_voltage": 2 * HALL["hall_voltage"]})
    # n = 1/(q|R_H|) with R_H ∝ V_H: 1e18 cm⁻³ becomes 5e17 cm⁻³
    assert close(base["carrier_density"], 1e18, 1e-8)
    assert close(doubled["carrier_density"], 5e17, 1e-8)
    assert base["carrier_sign"] == -1.0
    assert base["mobility"] is None  # neither ρ nor R_s entered


def test_hall_refuses_zero_voltage_and_double_resistivity():
    with pytest.raises(registry.CalculatorError, match="Hall voltage is zero"):
        registry.run("measure-hall", {**HALL, "hall_voltage": 0.0})
    with pytest.raises(registry.CalculatorError, match="not both"):
        registry.run("measure-hall", {**HALL, "resistivity": 0.01, "sheet_resistance": 200.0})
    with pytest.raises(registry.CalculatorError, match="greater than 0"):
        registry.run("measure-hall", {**HALL, "magnetic_field": -0.5})


def test_hall_table_names_the_carrier_type():
    _, answer = run("measure-hall", {**HALL, "hall_voltage": 1.0})
    assert answer["table"]["rows"][0][1] == "holes (p-type)"


# ------------------------------------------------------------------------------------------------
# Transfer length method
# ------------------------------------------------------------------------------------------------

TLM_ROWS = [[5.0, 6.5], [10.0, 9.0], [20.0, 14.0], [40.0, 24.0]]  # R = 0.5 Ω/µm·d + 4 Ω


def test_tlm_width_scales_sheet_resistance_but_not_transfer_length():
    narrow, _ = run("measure-tlm", {"measurements": TLM_ROWS, "contact_width": 100.0})
    wide, _ = run("measure-tlm", {"measurements": TLM_ROWS, "contact_width": 200.0})
    # R_s = 0.5·W: 50 → 100 Ω/sq; L_T = (b/2)·W/(a·W) = b/(2a) = 4 µm for both;
    # ρ_c = R_s·L_T²: 800 → 1600 Ω·µm² = 8e-6 → 1.6e-5 Ω·cm²
    assert close(narrow["sheet_resistance"], 50.0)
    assert close(wide["sheet_resistance"], 100.0)
    assert close(narrow["transfer_length"], 4.0) and close(wide["transfer_length"], 4.0)
    assert close(wide["specific_contact_resistivity"], 1.6e-5)
    # the line meets R = 0 at d = −2·L_T
    assert close(narrow["zero_resistance_spacing"], -2.0 * narrow["transfer_length"])


def test_tlm_refuses_falling_resistance_and_bad_spacing():
    falling = [[5.0, 24.0], [10.0, 14.0], [20.0, 9.0]]
    with pytest.raises(registry.CalculatorError, match="does not rise"):
        registry.run("measure-tlm", {"measurements": falling, "contact_width": 100.0})
    with pytest.raises(registry.CalculatorError, match="spacing must be positive"):
        registry.run(
            "measure-tlm", {"measurements": [[-5.0, 2.0], *TLM_ROWS], "contact_width": 100.0}
        )


def test_tlm_negative_intercept_gives_no_contact_values():
    rows = [[5.0, 2.0], [10.0, 4.5], [20.0, 9.5]]  # R = 0.5·d − 0.5: intercept −0.5 Ω
    outputs, answer = run("measure-tlm", {"measurements": rows, "contact_width": 100.0})
    assert close(outputs["sheet_resistance"], 50.0)
    assert outputs["contact_resistance"] is None and outputs["transfer_length"] is None
    assert any("not positive" in text for text in answer["warnings"])


def test_tlm_warns_for_short_contacts():
    # L_T = 4 µm; L = 5 µm < 1.5·4 = 6 µm
    _, answer = run(
        "measure-tlm", {"measurements": TLM_ROWS, "contact_width": 100.0, "contact_length": 5.0}
    )
    assert any("1.5 L_T" in text for text in answer["warnings"])


# ------------------------------------------------------------------------------------------------
# Step height
# ------------------------------------------------------------------------------------------------

LOWER_SCATTER = [2.0, -2.0, -2.0, 2.0, 2.0, -2.0, -2.0, 2.0, 0.0]  # x = 0 … 8
UPPER_SCATTER = [2.0, -2.0, -2.0, 2.0, 2.0, -2.0, -2.0, 2.0]  # x = 13 … 20


def step_profile(tilt: float, scatter: bool) -> list[list[float]]:
    rows = []
    for x in range(21):
        z = tilt * x + (100.0 if x >= 11 else 0.0)
        if scatter:
            if x <= 8:
                z += LOWER_SCATTER[x]
            elif x >= 13:
                z += UPPER_SCATTER[x - 13]
            else:
                z += 7.0  # edge region, outside both ranges
        rows.append([float(x), z])
    return rows


@pytest.mark.parametrize("tilt", [0.0, 0.5, -3.0])
def test_step_height_common_line_ignores_tilt_and_orthogonal_scatter(tilt):
    # The scatter sums to zero in each range and Σ(x − x̄)·e = 0 in each range
    # (lower: −8 + 6 + 4 − 2 + 0 − 2 − 4 + 6 + 0 = 0; upper: −7 + 5 + 3 − 1 + 1 − 3 − 5 + 7 = 0),
    # so the common slope is the tilt and h = 100 nm exactly. Scatter: lower Σe² = 32, n − 1 = 8,
    # s = 2; upper Σe² = 32, n − 1 = 7, s = √(32/7) = 2.138089935.
    outputs, _ = run(
        "measure-step-height",
        {
            "profile": step_profile(tilt, True),
            **STEP_RANGES,
            "levelling": "common line through both ranges",
        },
    )
    assert abs(outputs["step_height"] - 100.0) < 1e-9
    assert abs(outputs["tilt"] - tilt) < 1e-12
    assert close(outputs["reference_std"], 2.0, 1e-9)
    assert close(outputs["level_std"], 2.138089935, 1e-9)


def test_step_height_refuses_overlapping_or_empty_ranges():
    profile = evaluation.example_step_profile()
    with pytest.raises(registry.CalculatorError, match="overlap"):
        registry.run("measure-step-height", {"profile": profile, **STEP_RANGES, "level_start": 5.0})
    with pytest.raises(registry.CalculatorError, match="needs at least two"):
        registry.run(
            "measure-step-height",
            {"profile": profile, **STEP_RANGES, "level_start": 30.0, "level_end": 40.0},
        )
    with pytest.raises(registry.CalculatorError, match="start below its end"):
        registry.run(
            "measure-step-height",
            {"profile": profile, **STEP_RANGES, "reference_start": 8.0, "reference_end": 0.0},
        )


# ------------------------------------------------------------------------------------------------
# Roughness
# ------------------------------------------------------------------------------------------------


def test_roughness_square_pattern():
    # (1, −1, −1, 1)·4 nm on a line: residuals ±4 nm, so Ra = Rq = 4, Rz = 8, Rsk = 0, Rku = 1
    pattern = (1.0, -1.0, -1.0, 1.0)
    rows = [[0.25 * i, 3.0 - 1.2 * (0.25 * i) + 4.0 * pattern[i % 4]] for i in range(40)]
    outputs, _ = run("measure-roughness", {"profile": rows})
    assert close(outputs["ra"], 4.0) and close(outputs["rq"], 4.0)
    assert close(outputs["rz"], 8.0)
    assert abs(outputs["skewness"]) < 1e-9
    assert close(outputs["kurtosis"], 1.0)
    assert close(outputs["removed_slope"], -1.2)


def test_roughness_scales_with_height_and_keeps_shape_values():
    rows = evaluation.example_roughness_profile()
    base, _ = run("measure-roughness", {"profile": rows})
    doubled, _ = run("measure-roughness", {"profile": [[x, 2.0 * z] for x, z in rows]})
    for key in ("ra", "rq", "rz", "rp", "rv"):
        assert close(doubled[key], 2.0 * base[key]), key
    assert close(doubled["skewness"], base["skewness"])
    assert close(doubled["kurtosis"], base["kurtosis"])


def test_long_profile_series_is_thinned_to_400_points():
    pattern = (0.0, 1.0, -2.0, 1.0)
    rows = [[0.01 * i, pattern[i % 4]] for i in range(1000)]
    outputs, answer = run("measure-roughness", {"profile": rows})
    assert close(outputs["ra"], 1.0)  # (0 + 1 + 2 + 1)/4
    assert all(len(series["points"]) <= 400 for series in answer["series"])


# ------------------------------------------------------------------------------------------------
# Line width
# ------------------------------------------------------------------------------------------------


def test_line_width_falls_as_threshold_rises():
    # trapezoid: 30 % → 6.8 µm, 50 % → 6.0 µm, 90 % → 50·(x − 2) = 90 at 3.8, 500 − 50x = 90 at 8.2
    widths = []
    for fraction in (0.3, 0.5, 0.9):
        outputs, _ = run(
            "measure-line-width",
            {
                "profile": evaluation.example_line_profile(),
                "threshold_fraction": fraction,
                "feature": "raised line",
            },
        )
        widths.append(outputs["width"])
    assert close(widths[0], 6.8) and close(widths[1], 6.0) and close(widths[2], 4.4)


def test_line_width_ignores_offset_and_measures_a_trench():
    shifted, _ = run(
        "measure-line-width",
        {
            "profile": evaluation.example_line_profile(20.0),
            "threshold_fraction": 0.5,
            "feature": "raised line",
        },
    )
    assert close(shifted["width"], 6.0) and close(shifted["background_level"], 20.0)
    trench = [[x, -z] for x, z in evaluation.example_line_profile()]
    outputs, _ = run(
        "measure-line-width", {"profile": trench, "threshold_fraction": 0.5, "feature": "trench"}
    )
    assert close(outputs["width"], 6.0)
    assert close(outputs["feature_level"], -100.0)


def test_line_width_refuses_feature_at_edge_and_threshold_one():
    cut = evaluation.example_line_profile()[6:]  # starts at x = 3 µm, z = 50 nm (on the edge)
    with pytest.raises(registry.CalculatorError, match="left of the feature"):
        registry.run(
            "measure-line-width",
            {"profile": cut, "threshold_fraction": 0.5, "feature": "raised line"},
        )
    with pytest.raises(registry.CalculatorError, match="below 1"):
        registry.run(
            "measure-line-width",
            {
                "profile": evaluation.example_line_profile(),
                "threshold_fraction": 1.0,
                "feature": "raised line",
            },
        )


# ------------------------------------------------------------------------------------------------
# Film thickness
# ------------------------------------------------------------------------------------------------


def test_film_thickness_expanded_uncertainty_scales_with_k():
    readings = [[98.0], [102.0], [99.0], [101.0], [100.0]]
    one, _ = run("measure-film-thickness", {"readings": readings, "coverage_factor": 1.0})
    three, _ = run("measure-film-thickness", {"readings": readings, "coverage_factor": 3.0})
    assert close(one["expanded_uncertainty"], math.sqrt(0.5))  # u = √(2.5/5)
    assert close(three["expanded_uncertainty"], 3.0 * math.sqrt(0.5))


def test_film_thickness_refuses_negative_reading():
    with pytest.raises(registry.CalculatorError, match="must be positive"):
        registry.run(
            "measure-film-thickness",
            {"readings": [[100.0], [-3.0], [99.0]], "coverage_factor": 2.0},
        )


# ------------------------------------------------------------------------------------------------
# Peak fit
# ------------------------------------------------------------------------------------------------


def test_peak_fit_with_fixed_scatter_finds_known_values():
    # Scatter: 5·((7i mod 13) − 6)/6, at most ±5 counts on a 1000-count peak (0.5 %). The
    # tolerances (centre ±0.05, FWHM and height ±5 %, background ±5 counts) are about ten times
    # a worst-case estimate for this amplitude (centre: 10·Σ|∂y/∂x0| / Σ(∂y/∂x0)² ≈ 0.034 at
    # ±10 counts, so ≈ 0.017 at ±5).
    rows = [
        [x, y + 5.0 * ((7 * i) % 13 - 6) / 6.0]
        for i, (x, y) in enumerate(evaluation.example_gaussian_spectrum())
    ]
    outputs, _ = run("measure-peak-fit", {"spectrum": rows, "shape": "Gaussian"})
    assert abs(outputs["centre"] - 10.3) < 0.05
    assert abs(outputs["fwhm"] / 3.532230067546424 - 1.0) < 0.05
    assert abs(outputs["height"] / 1000.0 - 1.0) < 0.05
    assert abs(outputs["background"] - 50.0) < 5.0
    assert 0.999 < outputs["r_squared"] < 1.0
    assert outputs["iterations"] < evaluation.PEAK_MAX_ITERATIONS


def test_peak_fit_names_the_units_of_the_data_in_words_and_invents_none():
    outputs = registry.get("measure-peak-fit").outputs
    assert {item.key: item.unit for item in outputs} == dict.fromkeys(
        (item.key for item in outputs), "")
    assert [item.label for item in outputs[:5]] == [
        "Centre x0, in the unit of x", "Full width at half maximum, in the unit of x",
        "Height above background A, in the unit of y", "Area, unit of x times unit of y",
        "Background c, in the unit of y"]


def test_peak_fit_converges_on_exact_data():
    rows = evaluation.example_lorentzian_spectrum()
    xs = [row[0] for row in rows]
    ys = [row[1] for row in rows]
    result = evaluation.fit_peak(xs, ys, "Lorentzian")
    assert result["converged"] is True
    assert result["iterations"] < evaluation.PEAK_MAX_ITERATIONS
    assert abs(result["r_squared"] - 1.0) < 1e-9
    assert abs(result["centre"] - 5.2) < 1e-7


def test_peak_fit_refuses_when_not_converged(monkeypatch):
    rows = evaluation.example_lorentzian_spectrum()
    xs = [row[0] for row in rows]
    ys = [row[1] for row in rows]
    # two iterations from start values that are several % off cannot meet the 1e-10 step test
    assert evaluation.fit_peak(xs, ys, "Lorentzian", max_iterations=2)["converged"] is False
    monkeypatch.setattr(evaluation, "PEAK_MAX_ITERATIONS", 2)
    with pytest.raises(registry.CalculatorError, match="did not converge"):
        registry.run("measure-peak-fit", {"spectrum": rows, "shape": "Lorentzian"})


def test_peak_fit_refuses_peak_at_edge_and_flat_data():
    half = [row for row in evaluation.example_gaussian_spectrum() if row[0] <= 10.0]
    with pytest.raises(registry.CalculatorError, match="edge"):
        registry.run("measure-peak-fit", {"spectrum": half, "shape": "Gaussian"})
    flat = [[float(i), 7.0] for i in range(10)]
    with pytest.raises(registry.CalculatorError, match="no peak"):
        registry.run("measure-peak-fit", {"spectrum": flat, "shape": "Gaussian"})


# ------------------------------------------------------------------------------------------------
# MOSFET
# ------------------------------------------------------------------------------------------------

MOSFET = {"drain_voltage": 0.1, "channel": "n-channel"}


def test_mosfet_current_scale_changes_only_transconductance():
    rows = [[v, 10.0 * i] for v, i in evaluation.example_transfer_curve()]
    outputs, _ = run("measure-mosfet", {"transfer_curve": rows, **MOSFET})
    assert close(outputs["threshold_voltage"], 0.5, 1e-9)
    assert close(outputs["max_transconductance"], 1000.0, 1e-9)  # 10 × 100 µS
    assert close(outputs["subthreshold_swing"], 100.0, 1e-9)
    assert close(outputs["on_off_ratio"], 1.348145526e7, 1e-6)


def test_mosfet_noise_floor_does_not_change_steepest_decade():
    # floor 1e-10 A: windows starting on the floor give ΔV/Δlog > 100 mV/decade (from 0.12 V to
    # 0.24 V: 0.12 V / 1.077 decades = 111 mV/decade), the steepest decade stays 100 mV/decade;
    # on/off = 6.41e-5 / 1e-10 = 6.41e5
    rows = [[v, max(i, 1e-10)] for v, i in evaluation.example_transfer_curve()]
    outputs, _ = run("measure-mosfet", {"transfer_curve": rows, **MOSFET})
    assert close(outputs["subthreshold_swing"], 100.0, 1e-9)
    assert close(outputs["on_off_ratio"], 6.41e5, 1e-9)
    assert close(outputs["threshold_voltage"], 0.5, 1e-9)


def test_mosfet_without_subthreshold_data_gives_no_swing():
    rows = evaluation.example_transfer_curve()[30:]  # 0.6 … 1.2 V, all above V_T = 0.5 V
    outputs, _ = run("measure-mosfet", {"transfer_curve": rows, **MOSFET})
    assert close(outputs["threshold_voltage"], 0.5, 1e-9)
    assert outputs["subthreshold_swing"] is None


def test_mosfet_refuses_wrong_channel_type():
    with pytest.raises(registry.CalculatorError, match="channel type"):
        registry.run(
            "measure-mosfet", {"transfer_curve": evaluation.example_transfer_curve(-1.0), **MOSFET}
        )


# ------------------------------------------------------------------------------------------------
# Uncertainty budget
# ------------------------------------------------------------------------------------------------


def test_uncertainty_budget_shares_and_coverage():
    outputs, answer = run(
        "measure-uncertainty-budget",
        {"contributions": [[1.0, 0.3], [2.0, 0.2], [-0.5, 0.0]], "coverage_factor": 3.0},
    )
    assert close(outputs["combined_uncertainty"], 0.5)  # √(0.09 + 0.16)
    assert close(outputs["expanded_uncertainty"], 1.5)
    shares = [row[4] for row in answer["table"]["rows"]]
    assert close(shares[0], 36.0) and close(shares[1], 64.0) and shares[2] == 0.0
    assert outputs["relative_expanded_uncertainty"] is None


def test_uncertainty_budget_refuses_negative_or_all_zero():
    with pytest.raises(registry.CalculatorError, match="cannot be negative"):
        registry.run(
            "measure-uncertainty-budget", {"contributions": [[1.0, -0.3]], "coverage_factor": 2.0}
        )
    with pytest.raises(registry.CalculatorError, match="nothing to combine"):
        registry.run(
            "measure-uncertainty-budget",
            {"contributions": [[0.0, 0.3], [2.0, 0.0]], "coverage_factor": 2.0},
        )


# ------------------------------------------------------------------------------------------------
# Control chart
# ------------------------------------------------------------------------------------------------


def test_control_chart_lists_the_outlier():
    values = [[10.0], [11.0], [10.0], [11.0], [10.0], [11.0], [10.0], [11.0], [10.0], [20.0]]
    outputs, answer = run("measure-control-chart", {"run_values": values})
    # UCL = 11.4 + 2.66·2 = 16.72; only run 10 (20) is above
    assert answer["table"]["rows"] == [[10, 20.0, "above the upper limit"]]
    assert len(answer["series"]) == 4


def test_control_chart_stable_series_has_no_points_outside():
    values = [[10.0], [12.0], [11.0], [13.0], [12.0]]
    # mean 58/5 = 11.6; MR 2, 1, 2, 1 → MR̄ = 1.5; limits 11.6 ± 3.99 = 7.61 … 15.59
    outputs, answer = run("measure-control-chart", {"run_values": values})
    assert close(outputs["mean"], 11.6) and close(outputs["mean_moving_range"], 1.5)
    assert close(outputs["upper_limit"], 15.59) and close(outputs["lower_limit"], 7.61)
    assert outputs["points_outside"] == 0.0
    assert answer["table"]["rows"] == []


# ------------------------------------------------------------------------------------------------
# Two-level full factorial
# ------------------------------------------------------------------------------------------------

THREE_FACTORS = [[1.0, 2.0], [10.0, 20.0], [0.0, 5.0]]


def test_factorial_table_is_in_standard_order_with_centre_runs_last():
    _, answer = run("measure-doe-full-factorial", {"factors": THREE_FACTORS, "centre_points": 2.0})
    rows = answer["table"]["rows"]
    assert len(rows) == 10
    assert rows[0] == [1, -1, -1, -1, 1.0, 10.0, 0.0]
    assert rows[1] == [2, 1, -1, -1, 2.0, 10.0, 0.0]
    assert rows[2] == [3, -1, 1, -1, 1.0, 20.0, 0.0]
    assert rows[7] == [8, 1, 1, 1, 2.0, 20.0, 5.0]
    assert rows[8] == [9, 0, 0, 0, 1.5, 15.0, 2.5]


def test_factorial_main_effects_and_curvature():
    # y = 50 + A + 2B − 3C (coded) in standard order: 50, 52, 54, 56, 44, 46, 48, 50;
    # centre runs 53, 53. Effects = 2·coefficient: A 51 − 49 = 2, B 52 − 48 = 4, C 47 − 53 = −6;
    # curvature = 53 − 400/8 = 3.
    responses = [[50.0], [52.0], [54.0], [56.0], [44.0], [46.0], [48.0], [50.0], [53.0], [53.0]]
    outputs, _ = run(
        "measure-doe-full-factorial",
        {"factors": THREE_FACTORS, "centre_points": 2.0, "responses": responses},
    )
    assert close(outputs["main_effect_1"], 2.0)
    assert close(outputs["main_effect_2"], 4.0)
    assert close(outputs["main_effect_3"], -6.0)
    assert close(outputs["curvature"], 3.0)
    assert outputs["main_effect_4"] is None


def test_factorial_refuses_impossible_plans():
    seven = [[0.0, 1.0]] * 7
    with pytest.raises(registry.CalculatorError, match="2 to 6 factors"):
        registry.run("measure-doe-full-factorial", {"factors": seven})
    with pytest.raises(registry.CalculatorError, match="same low and high"):
        registry.run("measure-doe-full-factorial", {"factors": [[1.0, 1.0], [0.0, 2.0]]})
    with pytest.raises(registry.CalculatorError, match="whole number"):
        registry.run("measure-doe-full-factorial", {"factors": THREE_FACTORS, "centre_points": 1.5})
    with pytest.raises(registry.CalculatorError, match="responses were entered"):
        registry.run(
            "measure-doe-full-factorial", {"factors": THREE_FACTORS, "responses": [[1.0], [2.0]]}
        )


# ------------------------------------------------------------------------------------------------
# Review of 19 December
# ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("share", [1e-3, 1e-5, 1e-8, 1e-10])
def test_van_der_pauw_stays_accurate_for_very_different_resistances(share):
    # R_A = −R_s·ln(share)/π, R_B = −R_s·ln(1 − share)/π (log1p keeps the digits of 1 − share)
    r_a = -250.0 * math.log(share) / math.pi
    r_b = -250.0 * math.log1p(-share) / math.pi
    solution = evaluation.solve_van_der_pauw(r_a, r_b)
    assert abs(solution["sheet_resistance"] / 250.0 - 1.0) < 2e-12


@pytest.mark.parametrize("slope", [0.3, 1.0 / 3.0, 1e-3, 0.0])
def test_roughness_of_a_straight_line_gives_no_shape_values(slope):
    # rounding leaves residuals of about 1e-15 nm; skewness and kurtosis of that are noise
    rows = [[0.1 * i, 7.0 + slope * 0.1 * i] for i in range(60)]
    outputs, answer = run("measure-roughness", {"profile": rows})
    assert outputs["rq"] < 1e-12
    assert outputs["skewness"] is None and outputs["kurtosis"] is None
    assert any("straight line" in text for text in answer["warnings"])


def test_tlm_warns_when_the_contact_resistance_is_lost_in_the_scatter():
    # least squares: 2R_c = 0.552 Ω with a standard error of 0.668 Ω
    rows = [[5.0, 3.2], [10.0, 4.6], [20.0, 10.9], [40.0, 19.6]]
    _, answer = run("measure-tlm", {"measurements": rows, "contact_width": 100.0})
    assert any("twice its standard error" in text for text in answer["warnings"])
    _, good = run("measure-tlm", {"measurements": TLM_ROWS, "contact_width": 100.0})
    assert good["warnings"] == []


def test_mosfet_warns_about_currents_of_the_wrong_sign():
    rows = [
        [v, i if i > 1e-11 else (3e-13 if k % 2 else -2e-15)]
        for k, (v, i) in enumerate(evaluation.example_transfer_curve())
    ]
    _, answer = run("measure-mosfet", {"transfer_curve": rows, **MOSFET})
    assert any("opposite sign" in text for text in answer["warnings"])
    _, clean = run(
        "measure-mosfet", {"transfer_curve": evaluation.example_transfer_curve(), **MOSFET}
    )
    assert clean["warnings"] == []


def test_peak_fit_refuses_a_peak_outside_the_data():
    # a dip on a high background: the search runs away (centre 5e11, R² = 0)
    rows = [
        [0.1 * i, 1000.0 - 500.0 * math.exp(-(((i - 50) / 8.0) ** 2)) + (i * 7) % 5]
        for i in range(101)
    ]
    with pytest.raises(registry.CalculatorError, match="outside the measured range"):
        registry.run("measure-peak-fit", {"spectrum": rows, "shape": "Gaussian"})


def test_a_dip_is_fitted_when_it_is_said_and_the_refusal_names_that_choice():
    # The minimum of a coating: reflectance 0.04 with a dip of 0.03 at 550 nm, FWHM 2.3548 x 40 nm.
    rows = [[400.0 + 5 * i, 0.04 - 0.03 * math.exp(-((400.0 + 5 * i - 550) ** 2) / (2 * 40**2))]
            for i in range(61)]
    for shape in evaluation.PEAK_SHAPES:
        with pytest.raises(registry.CalculatorError, match="highest point is at the edge") as up:
            registry.run("measure-peak-fit", {"spectrum": rows, "shape": shape})
        assert str(up.value).endswith('If your curve has a dip, choose dip in "Peak or dip".')
    answer = registry.run(
        "measure-peak-fit", {"spectrum": rows, "shape": "Gaussian", "direction": "dip"})
    got = {item["key"]: item["value"] for item in answer["outputs"]}
    assert abs(got["centre"] - 550) < 1e-6 and abs(got["fwhm"] - 94.192801) < 1e-4
    assert math.isclose(got["height"], -0.03, rel_tol=1e-6)  # the depth, below zero
    assert math.isclose(got["area"], -0.03 * 40 * math.sqrt(2 * math.pi), rel_tol=1e-6)
    assert math.isclose(got["background"], 0.04, rel_tol=1e-6)
    assert not any("negative" in text for text in answer["warnings"])
    fit = next(curve for curve in answer["series"] if curve["name"] == "fit")
    assert all(abs(y - row[1]) < 1e-9 for (_, y), row in zip(fit["points"], rows, strict=True))
    turned = [[x, -y] for x, y in rows]
    with pytest.raises(registry.CalculatorError, match="lowest point is at the edge") as down:
        registry.run("measure-peak-fit",
                     {"spectrum": turned, "shape": "Gaussian", "direction": "dip"})
    assert "choose dip" not in str(down.value)
    # Without the choice a peak is fitted, as in a calculation from before.
    peak = {"spectrum": turned, "shape": "Gaussian"}
    assert registry.run("measure-peak-fit", peak)["outputs"] == registry.run(
        "measure-peak-fit", {**peak, "direction": "peak"})["outputs"]


def test_peak_fit_limits_the_number_of_points():
    rows = [[float(i), 1.0] for i in range(evaluation.PEAK_MAX_POINTS + 1)]
    with pytest.raises(registry.CalculatorError, match="at most 20000 points"):
        registry.run("measure-peak-fit", {"spectrum": rows, "shape": "Gaussian"})


def test_factorial_refuses_a_very_long_factor_table_in_plain_words():
    # 2^20000 has 6021 digits; it must not be written into the message
    with pytest.raises(registry.CalculatorError, match="takes 2 to 6 factors") as caught:
        registry.run("measure-doe-full-factorial", {"factors": [[0.0, 1.0]] * 20000})
    assert len(str(caught.value)) < 300


def test_factorial_plan_has_no_warning_for_a_plain_result():
    _, answer = run("measure-doe-full-factorial", {"factors": THREE_FACTORS})
    assert answer["warnings"] == []
    assert any("random order" in text for text in registry.get("measure-doe-full-factorial").limits)
