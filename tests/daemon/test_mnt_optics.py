"""Tests of the optics calculators (formulas, no simulation).

Expected numbers in the registered examples were computed by hand (see each example's reference);
the tests below compare the transfer-matrix code with closed forms computed independently here.
"""

from __future__ import annotations

import math

import pytest
from nanomuckd.mnt import optics, registry

OPTICS_IDS = [
    "optics-film-stack",
    "optics-quarter-wave",
    "optics-slab-waveguide",
    "optics-ring-resonator",
    "optics-grating-coupler",
    "optics-directional-coupler",
]

STACK = {
    "n_incident": 1.0,
    "n_substrate": 1.5,
    "k_substrate": 0.0,
    "layers": [],
    "wavelength_start": 400.0,
    "wavelength_stop": 800.0,
    "points": 41,
    "target_wavelength": 600.0,
}
RING = {
    "length": 100.0,
    "n_eff": 2.4,
    "n_group": 4.2,
    "loss": 3.0,
    "coupling": 0.05,
    "wavelength": 1550.0,
}
SLAB = {"n_core": 1.5, "n_substrate": 1.0, "thickness": 316.227766, "wavelength": 1000.0}
GRATING = {
    "solve_for": optics.SOLVE_ANGLE,
    "wavelength": 1550.0,
    "n_eff": 2.8,
    "n_clad": 1.0,
    "period": 630.0,
}
COUPLER = {"n_even": 2.45, "n_odd": 2.43, "wavelength": 1550.0, "length": 10.0}


def outputs(calc_id: str, inputs: dict) -> dict:
    answer = registry.run(calc_id, inputs)
    return {item["key"]: item["value"] for item in answer["outputs"]}


@pytest.mark.parametrize("calc_id", OPTICS_IDS)
def test_examples_pass(calc_id):
    results = registry.check_examples(calc_id)
    assert results
    for result in results:
        assert result["passed"], result


@pytest.mark.parametrize("calc_id", OPTICS_IDS)
def test_registration(calc_id):
    calc = registry.get(calc_id)
    assert calc.area == "optics"
    assert calc.milestone == 8
    assert calc.limits and calc.sources and calc.formula
    answer = registry.run(calc_id, dict(calc.examples[0].inputs))
    assert answer["label"] == "formula"
    for series in answer["series"]:
        assert 0 < len(series["points"]) <= 400


def test_the_curves_of_a_coating_can_be_compared_with_the_bare_substrate():
    answer = registry.run(
        "optics-quarter-wave",
        {"n_incident": 1.0, "n_substrate": 1.52, "design_wavelength": 532.0, "n_coating": 1.38},
    )
    bare = next(o["value"] for o in answer["outputs"] if o["key"] == "bare_reflectance")
    first, second = answer["series"]
    assert first["percent"] and second["percent"]
    assert first["lines"] == [{"y": bare, "name": "bare substrate"}]
    assert first["mark"] == {"x": 532.0, "name": "design wavelength"}
    # The points stay shares from 0 to 1; only the picture says percent.
    assert max(y for _, y in second["points"]) == pytest.approx(bare, rel=0.05)


def test_a_film_stack_shows_reflection_in_a_picture_of_its_own():
    values = {
        "layers": [[1.38, 0.0, 96.4]],
        "n_incident": 1.0,
        "n_substrate": 1.52,
        "k_substrate": 0.1,
        "wavelength_start": 400.0,
        "wavelength_stop": 700.0,
        "points": 101.0,
        "target_wavelength": 532.0,
    }
    series = {item["name"]: item for item in registry.run("optics-film-stack", values)["series"]}
    assert {name: item["panel"] for name, item in series.items()} == {
        "Reflectance": "R",
        "Transmittance": "T",
        "Absorptance": "T",
    }
    assert all(item["percent"] for item in series.values())
    nothing = registry.run("optics-film-stack", {**values, "layers": []})
    bare = next(o["value"] for o in nothing["outputs"] if o["key"] == "reflectance")
    assert series["Reflectance"]["lines"] == [{"y": bare, "name": "bare substrate"}]
    assert series["Reflectance"]["mark"] == {"x": 532.0, "name": "target wavelength"}
    assert "lines" not in nothing["series"][0]  # it is the bare substrate itself


@pytest.mark.parametrize("calc_id", OPTICS_IDS)
def test_missing_inputs_are_named(calc_id):
    calc = registry.get(calc_id)
    required = [spec.key for spec in calc.inputs if not spec.optional]
    with pytest.raises(registry.MissingInputs) as info:
        registry.run(calc_id, {})
    assert info.value.missing == required


# --- film stack -------------------------------------------------------------------------------
@pytest.mark.parametrize("n0, ns", [(1.0, 1.5), (1.0, 3.5), (1.33, 1.46), (2.0, 1.0)])
def test_bare_substrate_fresnel(n0, ns):
    r, t, a = optics.stack_response([], n0, ns, 0.0, 633.0)
    assert r == pytest.approx(((n0 - ns) / (n0 + ns)) ** 2, rel=1e-13)
    assert t == pytest.approx(1.0 - r, rel=1e-13)
    assert abs(a) < 1e-14


def test_absorbing_substrate():
    # N = 2 − 3i: R = ((1 − 2)² + 3²)/((1 + 2)² + 3²) = 10/18; T = 4·1·2/|1 + 2 − 3i|² = 8/18
    r, t, a = optics.stack_response([], 1.0, 2.0, 3.0, 500.0)
    assert r == pytest.approx(10.0 / 18.0, rel=1e-13)
    assert t == pytest.approx(8.0 / 18.0, rel=1e-13)
    assert abs(a) < 1e-14


def test_quarter_wave_layer_cancels_reflection():
    layer = [(1.5, 0.0, 100.0)]  # n1 = √(1·2.25), n1·d = 600/4
    r, t, _ = optics.stack_response(layer, 1.0, 2.25, 0.0, 600.0)
    assert r < 1e-20
    assert t == pytest.approx(1.0, rel=1e-12)


def test_half_wave_layer_is_absent():
    layer = [(2.0, 0.0, 150.0)]  # 2·150 = 600/2: an absentee layer at 600 nm
    bare = optics.stack_response([], 1.0, 1.5, 0.0, 600.0)
    r, t, _ = optics.stack_response(layer, 1.0, 1.5, 0.0, 600.0)
    assert r == pytest.approx(bare[0], rel=1e-12)
    assert t == pytest.approx(bare[1], rel=1e-12)


@pytest.mark.parametrize("wavelength", [400.0, 523.0, 690.0, 811.0, 1550.0])
def test_lossless_stack_conserves_energy(wavelength):
    layers = [(2.3, 0.0, 75.0), (1.38, 0.0, 125.0), (1.9, 0.0, 333.0), (1.46, 0.0, 12.0)]
    r, t, a = optics.stack_response(layers, 1.0, 1.52, 0.0, wavelength)
    assert r + t == pytest.approx(1.0, abs=1e-12)
    assert 0.0 <= r <= 1.0


@pytest.mark.parametrize("pairs", [1, 2, 4, 8])
def test_bragg_mirror_matches_analytic_peak(pairs):
    n0, ns, nh, nl, lam = 1.0, 1.52, 2.3, 1.38, 690.0
    layers = [(nh, 0.0, lam / (4 * nh)), (nl, 0.0, lam / (4 * nl))] * pairs
    r, _, _ = optics.stack_response(layers, n0, ns, 0.0, lam)
    # H next to the incident medium, L next to the substrate:
    # Y = (nH/nL)^(2N)·ns  ->  R = [(n0·nL^(2N) − ns·nH^(2N))/(n0·nL^(2N) + ns·nH^(2N))]²
    top, bottom = n0 * nl ** (2 * pairs), ns * nh ** (2 * pairs)
    assert r == pytest.approx(((top - bottom) / (top + bottom)) ** 2, rel=1e-12)


def test_absorbing_layer_attenuates_with_the_right_sign():
    # Index-matched absorber (n0 = n = ns): interface reflections are O((k/2n)²) ≈ 1e-7, so
    # T ≈ exp(−4π·k·d/λ). A wrong sign of k would give gain (T > 1).
    k, d, lam = 0.001, 1000.0, 500.0
    r, t, a = optics.stack_response([(1.5, k, d)], 1.5, 1.5, 0.0, lam)
    assert t == pytest.approx(math.exp(-4.0 * math.pi * k * d / lam), rel=1e-5)
    assert r + t < 1.0
    assert a > 0.0


def test_thick_metal_does_not_overflow():
    # 2π·k·d/λ = 2π·5·3000/600 ≈ 157 per layer, two layers: rescaling keeps the numbers finite
    layers = [(0.1, 5.0, 3000.0), (0.1, 5.0, 3000.0)]
    r, t, a = optics.stack_response(layers, 1.0, 1.5, 0.0, 600.0)
    assert 0.0 < r < 1.0
    assert 0.0 <= t < 1e-200
    assert a == pytest.approx(1.0 - r, abs=1e-12)


def test_film_stack_refusals():
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-film-stack", {**STACK, "layers": [[0.0, 0.0, 100.0]]})
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-film-stack", {**STACK, "layers": [[1.5, -0.1, 100.0]]})
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-film-stack", {**STACK, "wavelength_start": 900.0})
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-film-stack", {**STACK, "points": 10.5})
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-film-stack", {**STACK, "layers": [[1.0, 10.0, 1e5]]})


def test_film_stack_table_must_be_given():
    values = dict(STACK)
    del values["layers"]
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("optics-film-stack", values)
    assert info.value.missing == ["layers"]


# --- quarter-wave design ----------------------------------------------------------------------
def test_quarter_wave_with_the_ideal_material_has_no_residual():
    out = outputs(
        "optics-quarter-wave",
        {"n_incident": 1.0, "n_substrate": 2.25, "design_wavelength": 600.0, "n_coating": 1.5},
    )
    assert out["ideal_index"] == pytest.approx(1.5, rel=1e-15)
    assert out["ideal_thickness"] == pytest.approx(100.0, rel=1e-13)
    assert out["residual_reflectance"] == pytest.approx(0.0, abs=1e-20)


def test_quarter_wave_residual_matches_the_stack():
    out = outputs(
        "optics-quarter-wave",
        {"n_incident": 1.0, "n_substrate": 1.52, "design_wavelength": 550.0, "n_coating": 1.38},
    )
    r, _, _ = optics.stack_response([(1.38, 0.0, out["coating_thickness"])], 1.0, 1.52, 0.0, 550.0)
    assert r == pytest.approx(out["residual_reflectance"], rel=1e-10)


# --- slab waveguide ---------------------------------------------------------------------------
def test_slab_single_mode_cut_off_at_v_pi_over_2():
    # symmetric slab, V = (π d/λ)·NA: TE1 appears at V = π/2, i.e. d = λ/(2·NA)
    na = math.sqrt(1.5**2 - 1.0**2)
    cutoff = 1000.0 / (2.0 * na)
    assert optics.te_mode_count(1.5, 1.0, 1.0, cutoff * (1 - 1e-9), 1000.0) == 1
    assert optics.te_mode_count(1.5, 1.0, 1.0, cutoff * (1 + 1e-9), 1000.0) == 2
    below = outputs("optics-slab-waveguide", {**SLAB, "thickness": cutoff * 0.99})
    assert below["v_number"] < math.pi / 2 and below["mode_count"] == 1


def test_symmetric_slab_fundamental_mode_always_exists():
    for thickness in (0.5, 5.0, 50.0):
        out = outputs("optics-slab-waveguide", {**SLAB, "thickness": thickness})
        assert out["mode_count"] == 1
        assert 1.0 < out["neff_0"] < 1.5
        assert out["fundamental_cutoff_thickness"] == 0.0


def test_slab_mode_count_and_residuals_multimode():
    # V = 5 -> modes m with m·π/2 < 5: m = 0..3 -> 4 modes
    na = math.sqrt(1.5**2 - 1.0**2)
    thickness = 5.0 * 1000.0 / (math.pi * na)
    assert optics.te_mode_count(1.5, 1.0, 1.0, thickness, 1000.0) == 4
    previous = 1.5
    for order in range(4):
        n_eff, residual, iterations = optics.solve_te_mode(order, 1.5, 1.0, 1.0, thickness, 1000.0)
        assert abs(residual) < 1e-9
        assert iterations <= 200
        assert 1.0 < n_eff < previous  # higher orders have lower effective index
        previous = n_eff
    assert optics.solve_te_mode(4, 1.5, 1.0, 1.0, thickness, 1000.0) is None


def test_symmetric_slab_even_mode_equation():
    # TE0 of a symmetric slab satisfies u·tan u = w, u = κd/2, w = γd/2 (in k0 units)
    n_eff, _, _ = optics.solve_te_mode(0, 2.0, 1.45, 1.45, 400.0, 1550.0)
    k0h = math.pi * 400.0 / 1550.0
    u = k0h * math.sqrt(4.0 - n_eff**2)
    w = k0h * math.sqrt(n_eff**2 - 1.45**2)
    assert u * math.tan(u) == pytest.approx(w, rel=1e-9)


def test_asymmetric_slab_fundamental_cut_off():
    n_core, n_sub, n_cov, lam = 2.0, 1.45, 1.0, 1550.0
    na = math.sqrt(n_core**2 - n_sub**2)
    asym = math.atan(math.sqrt((n_sub**2 - n_cov**2) / (n_core**2 - n_sub**2)))
    cutoff = asym * lam / (2.0 * math.pi * na)
    assert optics.te_mode_count(n_core, n_sub, n_cov, cutoff * 0.999, lam) == 0
    assert optics.te_mode_count(n_core, n_sub, n_cov, cutoff * 1.001, lam) == 1
    out = outputs(
        "optics-slab-waveguide",
        {
            "n_core": n_core,
            "n_substrate": n_sub,
            "n_cover": n_cov,
            "thickness": 300.0,
            "wavelength": lam,
        },
    )
    assert out["fundamental_cutoff_thickness"] == pytest.approx(cutoff, rel=1e-12)
    assert out["max_residual"] < 1e-9
    # swapping cover and substrate does not change the modes
    swapped = outputs(
        "optics-slab-waveguide",
        {
            "n_core": n_core,
            "n_substrate": n_cov,
            "n_cover": n_sub,
            "thickness": 300.0,
            "wavelength": lam,
        },
    )
    assert swapped["neff_0"] == pytest.approx(out["neff_0"], rel=1e-12)


def test_slab_symmetric_equals_equal_cover():
    sym = outputs("optics-slab-waveguide", {**SLAB, "thickness": 2000.0})
    explicit = outputs("optics-slab-waveguide", {**SLAB, "thickness": 2000.0, "n_cover": 1.0})
    assert sym["neff_0"] == explicit["neff_0"]
    assert sym["mode_count"] == explicit["mode_count"]


def test_slab_refuses_core_not_above_cladding():
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-slab-waveguide", {**SLAB, "n_core": 1.0})


# --- ring resonator ---------------------------------------------------------------------------
def test_ring_critical_coupling_gives_zero_transmission():
    amplitude = 10.0 ** (-3.0 * 100.0 * 1e-4 / 20.0)
    out = outputs("optics-ring-resonator", {**RING, "coupling": 1.0 - amplitude**2})
    assert out["t_min"] == pytest.approx(0.0, abs=1e-12)
    assert out["extinction_db"] is None or out["extinction_db"] > 100.0


def test_ring_weak_coupling_loaded_q_tends_to_intrinsic_q():
    out = outputs("optics-ring-resonator", {**RING, "coupling": 1e-12})
    # Q_L/Q_i = x/(2·sinh(x/2)) with x = α·L/2 ≈ 3.5e-3: 1 − 5e-7
    assert out["q_loaded"] == pytest.approx(out["q_intrinsic"], rel=1e-5)


def test_ring_curve_minimum_is_at_resonance():
    answer = registry.run("optics-ring-resonator", RING)
    out = {item["key"]: item["value"] for item in answer["outputs"]}
    points = answer["series"][0]["points"]
    lowest = min(points, key=lambda point: point[1])
    assert lowest[0] == pytest.approx(out["resonance_wavelength"], rel=1e-12)
    assert lowest[1] == pytest.approx(out["t_min"], rel=1e-9)


def test_ring_fsr_scales_inversely_with_length():
    short = outputs("optics-ring-resonator", RING)
    long = outputs("optics-ring-resonator", {**RING, "length": 200.0})
    ratio = (short["resonance_wavelength"] / long["resonance_wavelength"]) ** 2
    assert long["fsr"] == pytest.approx(0.5 * short["fsr"] / ratio, rel=1e-12)


def test_ring_lossless_uncoupled_refused():
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-ring-resonator", {**RING, "loss": 0.0, "coupling": 0.0})


# --- grating coupler --------------------------------------------------------------------------
def test_grating_round_trip():
    angle = outputs("optics-grating-coupler", GRATING)["angle"]
    period = outputs(
        "optics-grating-coupler",
        {
            "solve_for": optics.SOLVE_PERIOD,
            "wavelength": 1550.0,
            "n_eff": 2.8,
            "n_clad": 1.0,
            "angle": angle,
        },
    )["period"]
    assert period == pytest.approx(630.0, rel=1e-12)


def test_the_grating_says_which_field_it_does_not_use_and_leaves_its_number_out():
    calc = registry.get("optics-grating-coupler")
    used = {item["key"]: item["usedWhen"] for item in calc.describe()["inputs"]}
    assert used.pop("period") == {"key": "solve_for", "value": optics.SOLVE_ANGLE}
    assert used.pop("angle") == {"key": "solve_for", "value": optics.SOLVE_PERIOD}
    assert set(used.values()) == {None}
    given = {**GRATING, "solve_for": optics.SOLVE_PERIOD, "angle": 10.0}
    alone = registry.run("optics-grating-coupler", {**given, "period": None})
    # neither a number nor a text that is none has a say when the field is not used
    for period in (999.0, "abc"):
        assert registry.run("optics-grating-coupler", {**given, "period": period}) == alone
    with pytest.raises(registry.MissingInputs, match="Grating period"):
        registry.run("optics-grating-coupler", {**GRATING, "period": None})


def test_grating_refusals():
    with pytest.raises(registry.CalculatorError):  # |sin θ| > 1
        registry.run("optics-grating-coupler", {**GRATING, "period": 300.0})
    with pytest.raises(registry.CalculatorError):  # not guided
        registry.run("optics-grating-coupler", {**GRATING, "n_clad": 3.0})
    with pytest.raises(registry.MissingInputs) as info:
        registry.run(
            "optics-grating-coupler",
            {key: value for key, value in GRATING.items() if key != "period"},
        )
    assert info.value.missing == ["period"]


# --- directional coupler ----------------------------------------------------------------------
def test_coupler_full_and_half_transfer():
    lc = outputs("optics-directional-coupler", COUPLER)["coupling_length"]
    assert outputs("optics-directional-coupler", {**COUPLER, "length": lc})[
        "cross"
    ] == pytest.approx(1.0, rel=1e-12)
    assert outputs("optics-directional-coupler", {**COUPLER, "length": lc / 2})[
        "cross"
    ] == pytest.approx(0.5, rel=1e-12)


def test_coupler_refuses_odd_above_even():
    with pytest.raises(registry.CalculatorError):
        registry.run("optics-directional-coupler", {**COUPLER, "n_even": 2.43, "n_odd": 2.45})


# --- review of 19 December --------------------------------------------------------------------
def test_ring_resonance_is_the_closest_one_when_n_eff_changes_with_wavelength():
    # n_g = n_eff − λ·dn_eff/dλ, so n_eff(λ) ≈ n_eff + (n_eff − n_g)·(λ − λ0)/λ0 near λ0, and the
    # resonance solves n_eff(λ)·L = m·λ. λ0 = 1550 nm, L = 1e5 nm, n_eff = 2.4, n_g = 4.2, m = 155:
    # λ·(155 + 1.8·1e5/1550) = 4.2e5, λ = 4.2e5/271.12903 = 1549.0779 nm (without dispersion it
    # would be 240000/155 = 1548.387 nm).
    out = outputs("optics-ring-resonator", RING)
    assert out["resonance_order"] == 155
    assert out["resonance_wavelength"] == pytest.approx(4.2e5 / (155 + 1.8e5 / 1550), rel=1e-12)
    # without dispersion (n_g = n_eff) the plain n_eff·L/m comes back
    plain = outputs("optics-ring-resonator", {**RING, "n_group": 2.4})
    assert plain["resonance_wavelength"] == pytest.approx(2.4e5 / 155, rel=1e-12)
    # resonances are one FSR apart, so the closest one is never further away than half an FSR
    for step in range(200):
        wavelength = 1500.0 + 0.5 * step
        out = outputs("optics-ring-resonator", {**RING, "wavelength": wavelength})
        assert abs(out["resonance_wavelength"] - wavelength) <= 0.505 * out["fsr"]


@pytest.mark.parametrize("change", [{"coupling": 1.0}, {"loss": 1e6}])
def test_ring_without_light_coming_back_is_refused_in_plain_words(change):
    with pytest.raises(registry.CalculatorError, match="no light is left after one round trip"):
        registry.run("optics-ring-resonator", {**RING, **change})


def test_ring_with_overlapping_resonances_gives_no_width():
    # The dip reaches half its depth only if (1 − ra)/(2·√(ra)) ≤ 1, that is finesse ≥ π/2.
    # r = √0.02 = 0.1414, a ≈ 0.9966: ra = 0.141, finesse = π·0.3754/0.859 = 1.37 < 1.571.
    answer = registry.run("optics-ring-resonator", {**RING, "coupling": 0.98})
    items = {item["key"]: item for item in answer["outputs"]}
    assert items["finesse"]["value"] < math.pi / 2
    assert items["fwhm"]["value"] is None and "half" in items["fwhm"]["note"]
    assert items["q_loaded"]["value"] is None
    assert items["fsr"]["value"] > 0.0


def test_ring_curve_shows_the_width_of_a_sharp_resonance():
    # κ² = 1e-4 and 0.01 dB/cm: finesse ≈ 5.5e4, so one FSR on 399 points would miss the dip.
    answer = registry.run("optics-ring-resonator", {**RING, "coupling": 1e-4, "loss": 0.01})
    out = {item["key"]: item["value"] for item in answer["outputs"]}
    points = answer["series"][0]["points"]
    assert len(points) <= 400
    half = 0.5 * (1.0 + out["t_min"])
    below = [x for x, y in points if y < half]
    assert len(below) >= 3
    assert below[-1] - below[0] == pytest.approx(out["fwhm"], rel=0.5)


def test_film_stack_limits_the_number_of_layers():
    layers = [[1.5, 0.0, 100.0]] * (optics.MAX_LAYERS + 1)
    with pytest.raises(registry.CalculatorError, match="at most 1000 layers"):
        registry.run("optics-film-stack", {**STACK, "layers": layers})


def test_film_stack_warns_when_the_sweep_skips_fringes():
    # 20 µm of n = 1.5: fringes at 2·n·d/λ = 75 (800 nm) … 150 (400 nm), so 75 fringes in the
    # sweep; 41 points cannot show them, 400 points give 5 per fringe.
    thick = {**STACK, "n_substrate": 3.5, "layers": [[1.5, 0.0, 9999.0], [1.5, 0.0, 9999.0]]}
    few = registry.run("optics-film-stack", thick)
    assert any("too few points" in text for text in few["warnings"])
    many = registry.run("optics-film-stack", {**thick, "points": 400})
    assert not any("too few points" in text for text in many["warnings"])
    assert (
        registry.run("optics-film-stack", {**STACK, "layers": [[2.0, 0.0, 150.0]]})["warnings"]
        == []
    )


def test_film_stack_of_transparent_layers_absorbs_exactly_nothing():
    layers = [[2.3, 0.0, 75.0], [1.38, 0.0, 125.0]] * 4
    out = outputs("optics-film-stack", {**STACK, "layers": layers, "target_wavelength": 611.0})
    assert out["absorptance"] == 0.0


@pytest.mark.parametrize("n_coating, worse", [(1.38, False), (2.0, True), (0.9, True)])
def test_quarter_wave_warns_when_the_coating_reflects_more_than_bare_glass(n_coating, worse):
    # glass 1.52: bare R = 4.26 %; n_c = 2.0 gives ((1.52 − 4)/(1.52 + 4))² = 20.2 %.
    answer = registry.run(
        "optics-quarter-wave",
        {
            "n_incident": 1.0,
            "n_substrate": 1.52,
            "design_wavelength": 550.0,
            "n_coating": n_coating,
        },
    )
    assert any("more than the bare" in text for text in answer["warnings"]) == worse


def test_slab_warns_when_the_mode_is_barely_guided():
    # V = 3.45e-6, b ≈ V² = 1.2e-11: n_eff differs from the cladding index by 1e-21, far below
    # what a floating-point number resolves, so the printed b would be noise.
    thin = {"n_core": 1.4500000001, "n_substrate": 1.45, "thickness": 100.0, "wavelength": 1550.0}
    answer = registry.run("optics-slab-waveguide", thin)
    assert any("barely guided" in text for text in answer["warnings"])
    assert registry.run("optics-slab-waveguide", SLAB)["warnings"] == []


def test_directional_coupler_curve_is_not_under_sampled():
    # L = 10 mm is 258 coupling lengths; 201 points over it would draw a wrong, slow wave.
    answer = registry.run("optics-directional-coupler", {**COUPLER, "length": 10_000.0})
    points = answer["series"][0]["points"]
    step = points[1][0] - points[0][0]
    assert step <= 38.75 / 5.0
    assert any("coupling lengths" in text for text in answer["warnings"])
    short = registry.run("optics-directional-coupler", COUPLER)
    assert short["warnings"] == []
