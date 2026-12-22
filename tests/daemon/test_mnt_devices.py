"""Tests of the device calculators (formulas, no simulation).

Expected numbers in the registered examples were computed by hand (see each example's reference).
"""

from __future__ import annotations

import math

import pytest
from nanomuckd.mnt import devices, registry

DEVICE_IDS = [
    "device-pn-junction",
    "device-diode-current",
    "device-schottky",
    "device-solar-cell",
    "device-mos-capacitor",
    "device-mosfet",
    "device-bjt",
    "device-finfet-width",
    "device-nanowire-depletion",
]

PN = {"na": 1e17, "nd": 1e15, "ni": 1e10, "eps_r": 11.7, "temperature": 300.0, "bias": 0.0}
DIODE = {
    "na": 1e18,
    "nd": 1e16,
    "ni": 1e10,
    "dn": 20.0,
    "dp": 10.0,
    "ln": 20.0,
    "lp": 10.0,
    "area": 1e4,
    "temperature": 300.0,
    "voltage": 0.6,
}
SCHOTTKY = {
    "semiconductor": "n-type",
    "work_function": 4.75,
    "electron_affinity": 4.05,
    "richardson": 100.0,
    "temperature": 300.0,
    "voltage": 0.2,
    "area": 1e4,
}
SOLAR = {"jsc": 35.0, "j0": 1e-12, "ideality": 1.0, "temperature": 300.0, "irradiance": 100.0}
MOSC = {
    "substrate": "p-type",
    "doping": 1e17,
    "ni": 1e10,
    "eps_r": 11.7,
    "eps_ox": 3.9,
    "tox": 10.0,
    "temperature": 300.0,
    "phi_ms": -1.0,
    "qox": 1e10,
}
MOSFET = {
    "mobility": 500.0,
    "eps_ox": 3.9,
    "tox": 10.0,
    "width": 10.0,
    "length": 1.0,
    "vth": 0.5,
    "vgs": 1.5,
    "vds": 2.0,
    "lambda_clm": 0.05,
}
BJT = {"d_e": 5.0, "d_b": 20.0, "n_e": 1e19, "n_b": 1e17, "w_b": 0.5, "l_e": 1.0, "l_b": 10.0}
FIN = {"fins": 3, "fin_height": 42.0, "fin_width": 8.0, "fin_pitch": 48.0, "gate": devices.TRI_GATE}
WIRE = {"radius": 50.0, "doping": 1e18, "eps_r": 11.7, "surface_potential": 0.5}


def outputs(calc_id: str, inputs: dict) -> dict:
    answer = registry.run(calc_id, inputs)
    return {item["key"]: item["value"] for item in answer["outputs"]}


@pytest.mark.parametrize("calc_id", DEVICE_IDS)
def test_examples_pass(calc_id):
    results = registry.check_examples(calc_id)
    assert results, "every calculator carries at least one known-answer example"
    for result in results:
        assert result["passed"], result


@pytest.mark.parametrize("calc_id", DEVICE_IDS)
def test_registration(calc_id):
    calc = registry.get(calc_id)
    assert calc.area == "device"
    assert calc.milestone == 7
    assert calc.limits and calc.sources and calc.formula
    answer = registry.run(calc_id, dict(calc.examples[0].inputs))
    assert answer["label"] == "formula"
    assert answer["fabricationApproved"] is False
    for series in answer["series"]:
        assert 0 < len(series["points"]) <= 400


@pytest.mark.parametrize("calc_id", DEVICE_IDS)
def test_missing_inputs_are_named(calc_id):
    calc = registry.get(calc_id)
    required = [spec.key for spec in calc.inputs if not spec.optional]
    with pytest.raises(registry.MissingInputs) as info:
        registry.run(calc_id, {})
    assert info.value.missing == required


def test_one_missing_input_is_named_alone():
    values = dict(PN)
    del values["ni"]
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("device-pn-junction", values)
    assert info.value.missing == ["ni"]


# --- pn junction ------------------------------------------------------------------------------
def test_pn_refuses_forward_bias_at_vbi():
    vbi = outputs("device-pn-junction", PN)["vbi"]
    with pytest.raises(registry.CalculatorError):
        registry.run("device-pn-junction", {**PN, "bias": vbi + 0.01})


def test_pn_refuses_doping_below_intrinsic():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-pn-junction", {**PN, "na": 1e4, "nd": 1e4})


def test_pn_width_scales_with_square_root_of_potential():
    base = outputs("device-pn-junction", PN)
    # Vbi − V four times larger -> W twice as large, C half as large
    reverse = outputs("device-pn-junction", {**PN, "bias": -3.0 * base["vbi"]})
    assert reverse["w"] == pytest.approx(2.0 * base["w"], rel=1e-9)
    assert reverse["cj"] == pytest.approx(0.5 * base["cj"], rel=1e-9)


def test_pn_identities():
    out = outputs("device-pn-junction", PN)
    eps = 11.7 * devices.EPS0
    w = out["w"] * 1e-6
    assert out["xn"] + out["xp"] == pytest.approx(out["w"], rel=1e-12)
    assert out["xn"] * 1e15 == pytest.approx(out["xp"] * 1e17, rel=1e-12)  # charge balance
    assert out["e_max"] * 1e5 * w == pytest.approx(2.0 * out["vbi"], rel=1e-12)
    assert out["cj"] / 1e5 * w == pytest.approx(eps, rel=1e-12)


def test_pn_one_sided_limit():
    out = outputs("device-pn-junction", {**PN, "na": 1e20})
    assert out["xn"] / out["w"] == pytest.approx(1.0, abs=1e-4)


# --- diode -----------------------------------------------------------------------------------
def test_diode_decade_per_kt_ln10():
    vt = devices.thermal_voltage(300.0)
    low = outputs("device-diode-current", DIODE)["current"]
    high = outputs("device-diode-current", {**DIODE, "voltage": 0.6 + vt * math.log(10.0)})[
        "current"
    ]
    # (exp(x + ln 10) − 1)/(exp(x) − 1) = 10 within 1e-9 for x = 23.2
    assert high / low == pytest.approx(10.0, rel=1e-8)


def test_diode_reverse_saturates_at_minus_i0():
    out = outputs("device-diode-current", {**DIODE, "voltage": -1.0})
    assert out["current"] == pytest.approx(-out["i0"], rel=1e-12, abs=0)


def test_diode_refuses_junction_without_doping():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-diode-current", {**DIODE, "na": 1e5, "nd": 1e5})


def test_diode_sweep_needs_both_limits():
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("device-diode-current", {**DIODE, "sweep_start": -0.5})
    assert info.value.missing == ["sweep_stop"]


# --- Schottky ---------------------------------------------------------------------------------
def test_schottky_refuses_negative_barrier():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-schottky", {**SCHOTTKY, "work_function": 4.0})


def test_schottky_p_type_needs_band_gap():
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("device-schottky", {**SCHOTTKY, "semiconductor": "p-type"})
    assert info.value.missing == ["bandgap"]


def test_schottky_p_type_barrier():
    out = outputs("device-schottky", {**SCHOTTKY, "semiconductor": "p-type", "bandgap": 1.2})
    assert out["barrier"] == pytest.approx(1.2 - 0.7, rel=1e-12)


def test_schottky_barrier_step_of_kt_ln10_is_one_decade():
    vt = devices.thermal_voltage(300.0)
    base = outputs("device-schottky", SCHOTTKY)["js"]
    higher = outputs("device-schottky", {**SCHOTTKY, "work_function": 4.75 + vt * math.log(10.0)})[
        "js"
    ]
    assert base / higher == pytest.approx(10.0, rel=1e-9)


# --- solar cell -------------------------------------------------------------------------------
def test_solar_refuses_efficiency_above_one():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-solar-cell", {**SOLAR, "irradiance": 1.0})


def test_solar_golden_section_converges_to_the_analytic_maximum():
    vt = devices.thermal_voltage(300.0)
    target = math.log1p(0.035 / 1e-12)
    v = 20.0
    for _ in range(60):  # contraction factor 1/(1 + v) ≈ 0.045 per step
        v = target - math.log1p(v)
    out = outputs("device-solar-cell", SOLAR)
    # P(V) is flat at its maximum: float noise limits V_mp to about 1e-8 V (relative 2e-8)
    assert out["vmp"] / vt == pytest.approx(v, rel=1e-6)
    residual = (1.0 + out["vmp"] / vt) * math.exp(out["vmp"] / vt) / math.exp(target) - 1.0
    assert abs(residual) < 1e-5


def test_golden_section_on_a_parabola():
    x, fx, iterations, bracket = devices.golden_section_maximum(
        lambda t: -((t - 0.3) ** 2), 0.0, 1.0, 1e-10
    )
    assert bracket <= 1e-10
    assert iterations < 100
    assert x == pytest.approx(0.3, abs=1e-7)
    assert fx == pytest.approx(0.0, abs=1e-14)


def test_solar_fill_factor_against_greens_expression():
    # Green's empirical FF = (v − ln(v + 0.72))/(v + 1), v = Voc/(n kT/q), accurate to about 1e-4
    out = outputs("device-solar-cell", SOLAR)
    v = out["voc"] / devices.thermal_voltage(300.0)
    assert out["ff"] == pytest.approx((v - math.log(v + 0.72)) / (v + 1.0), abs=3e-4)


def test_solar_voc_rises_by_kt_ln10_per_decade_of_jsc():
    vt = devices.thermal_voltage(300.0)
    low = outputs("device-solar-cell", SOLAR)["voc"]
    high = outputs("device-solar-cell", {**SOLAR, "jsc": 350.0, "irradiance": 1000.0})["voc"]
    assert high - low == pytest.approx(vt * math.log(10.0), rel=1e-6)


# --- MOS capacitor ----------------------------------------------------------------------------
def test_mos_doubling_oxide_halves_cox():
    thin = outputs("device-mos-capacitor", MOSC)
    thick = outputs("device-mos-capacitor", {**MOSC, "tox": 20.0})
    assert thick["cox"] == pytest.approx(0.5 * thin["cox"], rel=1e-12)


def test_mos_refuses_doping_not_above_ni():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-mos-capacitor", {**MOSC, "doping": 1e10})


def test_mos_cv_curve_runs_from_cox_to_cmin_and_is_continuous_at_vt():
    answer = registry.run("device-mos-capacitor", MOSC)
    out = {item["key"]: item["value"] for item in answer["outputs"]}
    caps = [point[1] for point in answer["series"][0]["points"]]
    assert max(caps) == pytest.approx(out["cox"], rel=1e-12)
    assert min(caps) == pytest.approx(out["c_min"], rel=1e-12)
    # the depletion branch evaluated at VT equals C_min (continuity)
    cox = out["cox"] / 1e5
    drive = out["threshold"] - out["vfb"]
    eps_s = 11.7 * devices.EPS0
    at_vt = cox / math.sqrt(1.0 + 2.0 * cox * cox * drive / (devices.Q * eps_s * 1e23))
    assert at_vt * 1e5 == pytest.approx(out["c_min"], rel=1e-9)
    # accumulation on the left (p-type), inversion on the right
    assert caps[0] == pytest.approx(out["cox"], rel=1e-12)
    assert caps[-1] == pytest.approx(out["c_min"], rel=1e-12)


def test_mos_n_type_is_the_mirror_image():
    neutral = {**MOSC, "phi_ms": 0.0, "qox": 0.0}
    p_out = outputs("device-mos-capacitor", neutral)
    n_out = outputs("device-mos-capacitor", {**neutral, "substrate": "n-type"})
    assert n_out["threshold"] == pytest.approx(-p_out["threshold"], rel=1e-12)
    assert n_out["phi_f"] == pytest.approx(-p_out["phi_f"], rel=1e-12)
    assert n_out["c_min"] == pytest.approx(p_out["c_min"], rel=1e-12)


# --- MOSFET -----------------------------------------------------------------------------------
def test_mosfet_continuous_at_saturation_edge():
    k, vov, lam = 1.7e-3, 1.0, 0.05
    below = devices.square_law(k, vov, vov * (1 - 1e-9), lam)[0]
    at = devices.square_law(k, vov, vov, lam)[0]
    assert below == pytest.approx(at, rel=1e-8)


def test_mosfet_scaling():
    base = outputs("device-mosfet", MOSFET)
    wide = outputs("device-mosfet", {**MOSFET, "width": 20.0})
    assert wide["current"] == pytest.approx(2.0 * base["current"], rel=1e-12)
    overdrive = outputs("device-mosfet", {**MOSFET, "vgs": 2.5, "vds": 3.0})
    # saturation: I ∝ V_ov²·(1 + λ·VDS): (2² · 1.15)/(1² · 1.1)
    assert overdrive["current"] / base["current"] == pytest.approx(4.0 * 1.15 / 1.1, rel=1e-12)


def test_mosfet_cut_off_and_negative_vds_refused():
    assert outputs("device-mosfet", {**MOSFET, "vgs": 0.2})["current"] == 0.0
    with pytest.raises(registry.CalculatorError):
        registry.run("device-mosfet", {**MOSFET, "vds": -1.0})


# --- BJT ---------------------------------------------------------------------------------------
def test_bjt_long_base_diffusion_length_gives_emitter_limit():
    out = outputs("device-bjt", {**BJT, "l_b": 1e6})
    assert out["beta"] == pytest.approx(out["beta_emitter"], rel=1e-6)


def test_bjt_transport_gain_small_argument():
    out = outputs("device-bjt", BJT)
    # 1/(cosh x − 1) = (2/x²)·(1 − x²/12 + ...): x = 0.05 gives 799.8334 vs 800 (2.1e-4 apart)
    assert out["beta_transport"] == pytest.approx(2.0 * 10.0**2 / 0.5**2, rel=3e-4)
    assert 1.0 / out["beta"] == pytest.approx(
        1.0 / out["beta_emitter"] + 1.0 / out["beta_transport"], rel=1e-3
    )


def test_bjt_zero_base_width_refused():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-bjt", {**BJT, "w_b": 0.0})


# --- FinFET -----------------------------------------------------------------------------------
def test_finfet_refusals_and_linearity():
    with pytest.raises(registry.CalculatorError):
        registry.run("device-finfet-width", {**FIN, "fin_width": 48.0})
    with pytest.raises(registry.CalculatorError):
        registry.run("device-finfet-width", {**FIN, "fins": 2.5})
    assert outputs("device-finfet-width", {**FIN, "fins": 6})["w_eff"] == pytest.approx(552.0)


# --- nanowire ---------------------------------------------------------------------------------
def test_nanowire_bisection_residual_and_iterations():
    for target in (1e-6, 0.01, 0.2642411177, 0.5, 0.9, 0.999999):
        a, iterations = devices.area_ratio_from_potential(target)
        assert iterations <= 60
        assert abs(devices.depletion_function(a) - target) < 1e-12


def test_nanowire_depletion_function_known_values():
    assert devices.depletion_function(1.0 / math.e) == pytest.approx(1.0 - 2.0 / math.e, rel=1e-14)
    # series branch (a > 0.9) agrees with the closed form
    a = 0.95
    assert devices.depletion_function(a) == pytest.approx(1.0 - a + a * math.log(a), rel=1e-10)


def test_nanowire_fully_depleted_below_critical_radius():
    out = outputs("device-nanowire-depletion", WIRE)
    thin = outputs("device-nanowire-depletion", {**WIRE, "radius": 0.9 * out["critical_radius"]})
    assert thin["area_ratio"] == 0.0
    assert thin["core_radius"] == 0.0


def test_nanowire_more_surface_potential_less_core():
    low = outputs("device-nanowire-depletion", {**WIRE, "surface_potential": 0.3})
    high = outputs("device-nanowire-depletion", {**WIRE, "surface_potential": 0.6})
    assert high["area_ratio"] < low["area_ratio"]


def test_nanowire_conductance_needs_both_inputs():
    with pytest.raises(registry.MissingInputs) as info:
        registry.run("device-nanowire-depletion", {**WIRE, "mobility": 100.0})
    assert info.value.missing == ["length"]


def test_nanowire_agrees_with_the_nanowire_study():
    nano = pytest.importorskip("nanomuckd.microfab_nano")
    for radius_nm, phi in ((50.0, 0.5), (40.0, 0.3), (100.0, 0.7)):
        ours = outputs(
            "device-nanowire-depletion", {**WIRE, "radius": radius_nm, "surface_potential": phi}
        )["core_radius"]
        theirs = nano.conducting_radius(radius_nm * 1e-9, 1e24, phi, 11.7) * 1e9
        # the only difference is ε0 (CODATA 2018 here, 2022 there): 7e-10 relative
        assert ours == pytest.approx(theirs, rel=1e-6)


# --- review of 19 December --------------------------------------------------------------------
def test_schottky_warns_when_the_voltage_reaches_the_barrier():
    # 1 V on a 0.7 V barrier: the formula gives 1e12 A/cm², which no contact carries.
    high = registry.run("device-schottky", {**SCHOTTKY, "voltage": 1.0})
    assert any("no barrier is left" in text for text in high["warnings"])
    sweep = registry.run("device-schottky", {**SCHOTTKY, "sweep_start": 0.0, "sweep_stop": 0.9})
    assert any("no barrier is left" in text for text in sweep["warnings"])
    assert registry.run("device-schottky", SCHOTTKY)["warnings"] == []


def test_bjt_refuses_a_base_much_wider_than_the_diffusion_length():
    # typical slip: W_B = 500 (meant in nm) entered in µm, L_B = 0.5 µm -> W_B/L_B = 1000
    with pytest.raises(registry.CalculatorError, match="never reach the collector"):
        registry.run("device-bjt", {**BJT, "w_b": 500.0, "l_b": 0.5})


def test_low_doping_is_flagged_where_the_formula_needs_doping_far_above_ni():
    mos = registry.run("device-mos-capacitor", {**MOSC, "doping": 2e10})
    assert any("100 × nᵢ" in text for text in mos["warnings"])
    diode = registry.run("device-diode-current", {**DIODE, "nd": 5e11, "voltage": 0.1})
    assert any("100 × nᵢ" in text for text in diode["warnings"])
    for calc_id, values in (("device-mos-capacitor", MOSC), ("device-diode-current", DIODE)):
        assert registry.run(calc_id, values)["warnings"] == []


def test_diode_flags_degenerate_doping():
    answer = registry.run("device-diode-current", {**DIODE, "na": 1e20})
    assert any("degenerate" in text for text in answer["warnings"])


def test_mosfet_warns_close_to_threshold():
    near = registry.run("device-mosfet", {**MOSFET, "vgs": 0.55})
    assert any("close to the threshold" in text for text in near["warnings"])
    assert registry.run("device-mosfet", MOSFET)["warnings"] == []


def test_finfet_has_no_warning_for_a_plain_result():
    # the point about side-wall mobility is a limit of the formula, stated in its limits
    assert registry.run("device-finfet-width", FIN)["warnings"] == []
    assert any("side walls" in text for text in registry.get("device-finfet-width").limits)


@pytest.mark.parametrize("radius_nm, phi", [(50.0, 0.5), (40.0, 0.3), (100.0, 0.7)])
def test_nanowire_core_satisfies_poissons_equation_integrated_numerically(radius_nm, phi):
    # field zero at r_d, so E(r) = qN·(r² − r_d²)/(2·ε·r); its integral from r_d to R is φs
    values = {**WIRE, "radius": radius_nm, "surface_potential": phi}
    core = outputs("device-nanowire-depletion", values)["core_radius"] * 1e-9
    radius, eps, steps = radius_nm * 1e-9, 11.7 * devices.EPS0, 2000

    def field(r):
        return devices.Q * 1e24 * (r * r - core * core) / (2.0 * eps * r)

    width = (radius - core) / steps
    total = field(core) + field(radius)
    total += sum((4 if k % 2 else 2) * field(core + k * width) for k in range(1, steps))
    assert total * width / 3.0 == pytest.approx(phi, rel=1e-9)


def test_texts_name_no_file_that_is_not_in_the_program():
    for calc_id in DEVICE_IDS:
        calc = registry.get(calc_id)
        shown = " ".join((*calc.limits, *calc.sources, calc.summary))
        for item in registry.run(calc_id, dict(calc.examples[0].inputs))["warnings"]:
            shown += item
        assert "NANOWIRE_STUDY" not in shown and "microfab_nano" not in shown
        assert "nanowire study" not in shown
