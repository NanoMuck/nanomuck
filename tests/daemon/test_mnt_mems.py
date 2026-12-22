"""Tests of the MEMS calculators (MNT milestone 5).

Every expected number is a hand calculation; the arithmetic is written next to the assertion.
"""

from __future__ import annotations

import itertools
import math

import pytest
from nanomuckd.mnt import mems, registry

EPS0 = 8.8541878128e-12  # F/m, CODATA 2018
# Tabulated beam eigenvalues (Blevins 1979), used here independently of the module's bisection.
LAMBDA_CANTILEVER = 1.875104068712
LAMBDA_BRIDGE = 4.730040744863

FEM_BEAM = {
    "length": 200,
    "width": 10,
    "thickness": 2,
    "youngs_modulus": 120,
    "density": 2500,
    "force": 1,
}


def outputs(calculator_id: str, inputs: dict) -> tuple[dict, dict]:
    answer = registry.run(calculator_id, inputs)
    return {item["key"]: item["value"] for item in answer["outputs"]}, answer


def refused(calculator_id: str, inputs: dict) -> registry.CalculatorError:
    with pytest.raises(registry.CalculatorError) as info:
        registry.run(calculator_id, inputs)
    assert not isinstance(info.value, registry.MissingInputs)
    return info.value


# --------------------------------------------------------------------------------------------
# Registry level
# --------------------------------------------------------------------------------------------


def test_every_mems_calculator_is_listed():
    registry.catalogue()
    registered = {key for key, calc in registry.REGISTRY.items() if calc.area == "mems"}
    assert registered == set(mems.MEMS_CALCULATORS)
    assert len(mems.MEMS_CALCULATORS) == 12


@pytest.mark.parametrize("calculator_id", mems.MEMS_CALCULATORS)
def test_examples_pass(calculator_id):
    results = registry.check_examples(calculator_id)
    assert results, f"{calculator_id} has no known-answer example"
    for result in results:
        assert result["passed"], (calculator_id, result)
        assert result["reference"]


@pytest.mark.parametrize("calculator_id", mems.MEMS_CALCULATORS)
def test_calculator_states_formula_limits_sources_and_draws_valid_series(calculator_id):
    calc = registry.get(calculator_id)
    assert calc.area == "mems" and calc.milestone == 5
    assert calc.formula and calc.limits and calc.sources
    answer = registry.run(calculator_id, calc.examples[0].inputs)
    # Of the finite elements only the comparison values come from a formula.
    solved = calculator_id == "mems-beam-fem"
    assert answer["label"] == ("simulated" if solved else "formula")
    for item in answer["outputs"]:
        by_formula = not solved or item["key"].endswith("_closed_form")
        assert item["valueLabel"] == ("formula" if by_formula else "simulated"), item["key"]
    assert answer["fabricationApproved"] is False
    for series in answer["series"]:
        assert 2 <= len(series["points"]) <= 400
        assert all(
            len(point) == 2 and all(math.isfinite(v) for v in point) for point in series["points"]
        )


def test_missing_inputs_are_named():
    with pytest.raises(registry.MissingInputs) as info:
        registry.run(
            "mems-cantilever-static",
            {"load_case": mems.LOAD_TIP, "length": 100, "width": 10, "thickness": 1},
        )
    assert set(info.value.missing) == {"youngs_modulus", "force"}


@pytest.mark.parametrize(
    "calculator_id, inputs, missing",
    [
        (
            "mems-cantilever-resonance",
            {"length": 200, "width": 10, "thickness": 2, "youngs_modulus": 120},
            ["density"],
        ),
        (
            "mems-membrane-square",
            {"side": 1000, "thickness": 10, "youngs_modulus": 150, "pressure": 10},
            ["poisson_ratio"],
        ),
        ("mems-squeeze-film", {"length": 1000, "width": 100, "gap": 2}, ["viscosity"]),
        (
            "mems-piezoresistive-bridge",
            {"supply_voltage": 5, "stress_normal": 50, "stress_parallel": 15},
            ["pi_longitudinal", "pi_transverse"],
        ),
        (
            "mems-pull-in",
            {"spring_constant": 1, "gap": 2, "area": 10000},
            ["relative_permittivity"],
        ),
    ],
)
def test_material_values_are_never_filled_in(calculator_id, inputs, missing):
    with pytest.raises(registry.MissingInputs) as info:
        registry.run(calculator_id, inputs)
    assert info.value.missing == missing


# --------------------------------------------------------------------------------------------
# Beam eigenvalues
# --------------------------------------------------------------------------------------------


def test_beam_eigenvalues_solve_their_characteristic_equations():
    for root, rounded in zip(mems.CANTILEVER_ROOTS, (1.8751, 4.6941, 7.8548), strict=True):
        assert root == pytest.approx(rounded, abs=1e-4)
        # cos λ cosh λ = -1, divided by cosh λ to keep it well scaled.
        assert abs(math.cos(root) + 1.0 / math.cosh(root)) < 1e-12
    for root, rounded in zip(mems.FIXED_FIXED_ROOTS, (4.7300, 7.8532, 10.9956), strict=True):
        assert root == pytest.approx(rounded, abs=1e-4)
        assert abs(math.cos(root) - 1.0 / math.cosh(root)) < 1e-12
    assert mems.CANTILEVER_ROOTS[0] == pytest.approx(LAMBDA_CANTILEVER, abs=1e-11)
    assert mems.FIXED_FIXED_ROOTS[0] == pytest.approx(LAMBDA_BRIDGE, abs=1e-11)


# --------------------------------------------------------------------------------------------
# Cantilever and bridge closed forms
# --------------------------------------------------------------------------------------------

CANTILEVER = {
    "load_case": mems.LOAD_TIP,
    "length": 100,
    "width": 10,
    "thickness": 2,
    "youngs_modulus": 150,
    "force": 1,
}


def test_cantilever_by_hand():
    values, _ = outputs("mems-cantilever-static", CANTILEVER)
    # I = 10e-6·(2e-6)³/12 = 6.6667e-24 m⁴, EI = 150e9·6.6667e-24 = 1e-12 N m², L³ = 1e-12 m³.
    # δ = 1e-6·1e-12/(3·1e-12) = 3.3333e-7 m; k = 3·1e-12/1e-12 = 3 N/m;
    # σ = 6·1e-6·1e-4/(1e-5·4e-12) = 1.5e7 Pa.
    assert values["deflection"] == pytest.approx(0.33333333, rel=1e-7)
    assert values["spring_constant"] == pytest.approx(3.0, rel=1e-12)
    assert values["max_stress"] == pytest.approx(15.0, rel=1e-12)


def test_cantilever_doubling_length_multiplies_deflection_by_eight():
    short, _ = outputs("mems-cantilever-static", CANTILEVER)
    long, _ = outputs("mems-cantilever-static", {**CANTILEVER, "length": 200})
    assert long["deflection"] == pytest.approx(8.0 * short["deflection"], rel=1e-12)
    assert long["spring_constant"] == pytest.approx(short["spring_constant"] / 8.0, rel=1e-12)
    assert long["max_stress"] == pytest.approx(2.0 * short["max_stress"], rel=1e-12)
    thick, _ = outputs("mems-cantilever-static", {**CANTILEVER, "thickness": 4})
    assert thick["deflection"] == pytest.approx(short["deflection"] / 8.0, rel=1e-12)
    assert thick["max_stress"] == pytest.approx(short["max_stress"] / 4.0, rel=1e-12)


def test_cantilever_uniform_load_against_tip_force():
    tip, _ = outputs("mems-cantilever-static", CANTILEVER)
    uniform, answer = outputs(
        "mems-cantilever-static", {**CANTILEVER, "load_case": mems.LOAD_UNIFORM}
    )
    # F L³/(8EI) against F L³/(3EI) -> 3/8; stress 3FL/(wt²) against 6FL/(wt²) -> 1/2.
    assert uniform["deflection"] == pytest.approx(tip["deflection"] * 3.0 / 8.0, rel=1e-12)
    assert uniform["max_stress"] == pytest.approx(tip["max_stress"] / 2.0, rel=1e-12)
    shape = answer["series"][0]["points"]
    assert shape[0] == [0.0, 0.0]
    assert shape[-1][1] == pytest.approx(uniform["deflection"], rel=1e-12)


def test_cantilever_large_deflection_and_shape_warnings():
    _, answer = outputs("mems-cantilever-static", {**CANTILEVER, "force": 1000})
    # δ = 1000·0.33333 µm = 333 µm > 0.1·100 µm.
    assert any("10 %" in text for text in answer["warnings"])
    _, wide = outputs("mems-cantilever-static", {**CANTILEVER, "width": 20})
    assert any("w/t" in text for text in wide["warnings"])
    _, stubby = outputs("mems-cantilever-static", {**CANTILEVER, "length": 15})
    assert any("L/t" in text for text in stubby["warnings"])


def test_cantilever_resonance_scaling():
    base, _ = outputs(
        "mems-cantilever-resonance",
        {k: FEM_BEAM[k] for k in ("length", "width", "thickness", "youngs_modulus", "density")},
    )
    longer, _ = outputs(
        "mems-cantilever-resonance",
        {
            **{k: FEM_BEAM[k] for k in ("width", "thickness", "youngs_modulus", "density")},
            "length": 400,
        },
    )
    wider, _ = outputs(
        "mems-cantilever-resonance",
        {
            **{k: FEM_BEAM[k] for k in ("length", "thickness", "youngs_modulus", "density")},
            "width": 40,
        },
    )
    # f ∝ t/L², independent of the width.
    assert longer["f1"] == pytest.approx(base["f1"] / 4.0, rel=1e-12)
    assert wider["f1"] == pytest.approx(base["f1"], rel=1e-12)
    # f2/f1 = (λ2/λ1)² = 22.034492/3.5160153 = 6.266893.
    assert base["f2"] / base["f1"] == pytest.approx(6.266893, rel=1e-6)


def test_bridge_against_cantilever():
    beam = {k: FEM_BEAM[k] for k in ("length", "width", "thickness", "youngs_modulus", "density")}
    bridge, _ = outputs("mems-bridge", {**beam, "force": 1})
    cantilever, _ = outputs("mems-cantilever-resonance", beam)
    # k: 192EI/L³ against 3EI/L³ -> 64.
    assert bridge["spring_constant"] == pytest.approx(
        64.0 * cantilever["spring_constant"], rel=1e-12
    )
    # f1: (4.7300407/1.8751041)² = 22.373285/3.5160153 = 6.363250.
    assert bridge["f1"] / cantilever["f1"] == pytest.approx(6.36325, rel=1e-5)


def test_bridge_stretching_warning():
    beam = {k: FEM_BEAM[k] for k in ("length", "width", "thickness", "youngs_modulus", "density")}
    _, answer = outputs("mems-bridge", {**beam, "force": 50})
    # δ = 50e-6/19.2 = 2.6 µm > 0.2·2 µm.
    assert any("stretching" in text for text in answer["warnings"])


# --------------------------------------------------------------------------------------------
# Beam finite elements
# --------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "support, exact, meshes",
    [
        (mems.CANTILEVER, 1.0 / 3.0, (1, 2, 3, 5, 8)),
        (mems.FIXED_FIXED, 1.0 / 192.0, (2, 4, 6, 8)),
    ],
)
def test_fem_static_deflection_is_nodally_exact(support, exact, meshes):
    # Hermite cubics contain the exact (piecewise cubic) solution for a point force at a node.
    for elements in meshes:
        assert mems.beam_fe_solution(support, elements)["deflection"] == pytest.approx(
            exact, rel=1e-9
        )
    # Rounding grows with the mesh, so the finest mesh gets a looser bound.
    assert mems.beam_fe_solution(support, 32)["deflection"] == pytest.approx(exact, rel=1e-8)


def test_fem_static_deflection_in_physical_units():
    values, _ = outputs("mems-beam-fem", {"support": mems.CANTILEVER, "elements": 4, **FEM_BEAM})
    # EI = 120e9·6.6667e-24 = 8e-13 N m²; δ = 1e-6·8e-12/(3·8e-13) = 3.33333e-6 m.
    assert values["deflection"] == pytest.approx(3.3333333333, rel=1e-9)
    assert abs(values["deflection_difference"]) < 1e-7  # per cent, i.e. 1e-9 relative


def test_fem_one_element_cantilever_by_hand():
    # h = 1, EI = ρA = 1. Free DOFs (w, θ) of the tip node:
    # K = [[12, -6], [-6, 4]], M = [[156, -22], [-22, 4]]/420.
    # det(K - 420μ·M) = (12 - 156μ)(4 - 4μ) - (22μ - 6)² = 140μ² - 408μ + 12 = 0
    # -> 35μ² - 102μ + 3 = 0, μ = (102 - √9984)/70, ω̂² = 420μ = 6(102 - √9984) = 12.48019.
    # Static: u = K⁻¹[1, 0] -> w = 4/(12·4 - 36) = 1/3.
    solution = mems.beam_fe_solution(mems.CANTILEVER, 1)
    assert solution["eigenvalue"] == pytest.approx(6.0 * (102.0 - math.sqrt(9984.0)), rel=1e-12)
    assert solution["deflection"] == pytest.approx(1.0 / 3.0, rel=1e-13)
    values, _ = outputs("mems-beam-fem", {"support": mems.CANTILEVER, "elements": 1, **FEM_BEAM})
    # √12.48019/λ1² = 3.532732/3.516015 = 1.0047543: the classic one-element value 3.533.
    expected = math.sqrt(6.0 * (102.0 - math.sqrt(9984.0))) / LAMBDA_CANTILEVER**2
    assert 1.0 + values["f1_difference"] / 100.0 == pytest.approx(expected, rel=1e-9)
    assert values["f1_difference"] == pytest.approx(0.47543, abs=2e-4)


def test_fem_two_element_bridge_by_hand():
    # h = 1/2. Free DOFs: w and θ of the centre node. K_ww = 2·12/h³ = 192, K_wθ = -6/h² + 6/h² = 0;
    # M_ww = 2·156·h/420 = 156/420, M_wθ = (-22h + 22h)·h/420 = 0. The w mode is alone:
    # ω̂² = 192·420/156 = 516.923. The θ mode: (8/h)/(8h³/420) = 6720, higher.
    # Centre deflection under a unit force: 1/192.
    solution = mems.beam_fe_solution(mems.FIXED_FIXED, 2)
    assert solution["eigenvalue"] == pytest.approx(192.0 * 420.0 / 156.0, rel=1e-12)
    assert solution["deflection"] == pytest.approx(1.0 / 192.0, rel=1e-13)
    values, _ = outputs("mems-beam-fem", {"support": mems.FIXED_FIXED, "elements": 2, **FEM_BEAM})
    # √516.923/λ1² = 22.73594/22.37329 = 1.016209 -> +1.621 %.
    expected = math.sqrt(192.0 * 420.0 / 156.0) / LAMBDA_BRIDGE**2
    assert 1.0 + values["f1_difference"] / 100.0 == pytest.approx(expected, rel=1e-9)
    assert values["f1_difference"] == pytest.approx(1.6209, abs=2e-3)


@pytest.mark.parametrize("support", [mems.CANTILEVER, mems.FIXED_FIXED])
def test_fem_mesh_check_converges(support):
    values, answer = outputs("mems-beam-fem", {"support": support, "elements": 32, **FEM_BEAM})
    points = answer["series"][0]["points"]
    assert [point[0] for point in points] == [2.0, 4.0, 8.0, 16.0, 32.0]
    errors = [point[1] for point in points]
    # Consistent mass + nested meshes: f1 is an upper bound and falls with every refinement.
    # At 32 elements the error (~5e-7 %) is only ~10x above the rounding of the dense Cholesky
    # solve, so positivity allows rounding and the strict fall is checked while the error is above
    # 1e-5 %.
    assert all(error > -1e-6 for error in errors)
    assert all(later < earlier for earlier, later in itertools.pairwise(errors) if earlier > 1e-5)
    assert errors[0] > 1e-5 and errors[1] > 1e-5  # the coarse meshes are always compared
    assert errors[-1] < 0.1  # per cent
    assert values["f1_difference"] == pytest.approx(errors[-1], rel=1e-9)
    assert len(answer["table"]["rows"]) == 5


@pytest.mark.parametrize("support", [mems.CANTILEVER, mems.FIXED_FIXED])
def test_fem_inverse_iteration_converges_with_small_residual(support):
    for elements in (2, 8, 32, 100):
        solution = mems.beam_fe_solution(support, elements)
        assert solution["converged"]
        assert solution["iterations"] < 100
        assert solution["residual"] < mems.RESIDUAL_LIMIT


def test_fem_refuses_impossible_meshes():
    refused("mems-beam-fem", {"support": mems.FIXED_FIXED, "elements": 3, **FEM_BEAM})
    refused("mems-beam-fem", {"support": mems.CANTILEVER, "elements": 2.5, **FEM_BEAM})
    refused("mems-beam-fem", {"support": mems.CANTILEVER, "elements": 101, **FEM_BEAM})


# --------------------------------------------------------------------------------------------
# Membranes
# --------------------------------------------------------------------------------------------

SQUARE = {
    "side": 1000,
    "thickness": 10,
    "youngs_modulus": 150,
    "poisson_ratio": 0.25,
    "pressure": 10,
}
CIRCLE = {
    "radius": 500,
    "thickness": 10,
    "youngs_modulus": 150,
    "poisson_ratio": 0.25,
    "pressure": 10,
}


def test_square_membrane_scaling():
    base, _ = outputs("mems-membrane-square", SQUARE)
    bigger, _ = outputs("mems-membrane-square", {**SQUARE, "side": 2000})
    thicker, _ = outputs("mems-membrane-square", {**SQUARE, "thickness": 20})
    # w0 ∝ a⁴/t³, σ ∝ a²/t².
    assert bigger["deflection"] == pytest.approx(16.0 * base["deflection"], rel=1e-12)
    assert bigger["edge_stress"] == pytest.approx(4.0 * base["edge_stress"], rel=1e-12)
    assert thicker["deflection"] == pytest.approx(base["deflection"] / 8.0, rel=1e-12)
    assert thicker["edge_stress"] == pytest.approx(base["edge_stress"] / 4.0, rel=1e-12)


def test_square_membrane_large_deflection_warning():
    _, answer = outputs("mems-membrane-square", {**SQUARE, "pressure": 100})
    # w0 = 9.45 µm > 0.3·10 µm.
    assert any("stretches" in text for text in answer["warnings"])
    _, quiet = outputs("mems-membrane-square", SQUARE)  # w0/t = 0.0945
    assert not quiet["warnings"]


def test_circular_membrane_stress_ratio_and_profile():
    values, answer = outputs("mems-membrane-circular", CIRCLE)
    # σ_edge/σ_centre = (3/4)/(3(1 + ν)/8) = 2/(1 + ν) = 1.6 for ν = 0.25.
    assert values["edge_stress"] / values["centre_stress"] == pytest.approx(1.6, rel=1e-12)
    profile = answer["series"][0]["points"]
    assert profile[0][1] == pytest.approx(values["deflection"], rel=1e-12)
    assert profile[-1][1] == pytest.approx(0.0, abs=1e-15)


# --------------------------------------------------------------------------------------------
# Pull-in
# --------------------------------------------------------------------------------------------

PULL_IN = {"spring_constant": 1, "gap": 2, "area": 10000, "relative_permittivity": 1}


def test_pull_in_by_hand():
    values, _ = outputs("mems-pull-in", PULL_IN)
    # V² = 8kg³/(27 ε0 A) = 8·1·8e-18/(27·8.8541878128e-12·1e-8) = 6.4e-17/2.3906307e-18
    #    = 26.771178 V², V = 5.174087 V. Travel g/3 = 0.66667 µm.
    # C0 = 8.8541878128e-12·1e-8/2e-6 = 4.4270939e-14 F = 44.270939 fF.
    assert values["pull_in_voltage"] == pytest.approx(5.174087, rel=1e-6)
    assert values["pull_in_voltage"] == pytest.approx(
        math.sqrt(8.0 * 1.0 * (2e-6) ** 3 / (27.0 * EPS0 * 1e-8)), rel=1e-12
    )
    assert values["pull_in_travel"] == pytest.approx(2.0 / 3.0, rel=1e-12)
    assert values["capacitance_rest"] == pytest.approx(44.270939, rel=1e-7)
    assert values["displacement"] is None


def test_pull_in_scaling():
    base, _ = outputs("mems-pull-in", PULL_IN)
    wider_gap, _ = outputs("mems-pull-in", {**PULL_IN, "gap": 4})
    stiffer, _ = outputs("mems-pull-in", {**PULL_IN, "spring_constant": 4})
    # V ∝ g^1.5 -> ×2√2; V ∝ √k -> ×2.
    assert wider_gap["pull_in_voltage"] == pytest.approx(
        2.0 * math.sqrt(2.0) * base["pull_in_voltage"], rel=1e-12
    )
    assert stiffer["pull_in_voltage"] == pytest.approx(2.0 * base["pull_in_voltage"], rel=1e-12)


def test_pull_in_position_balances_the_forces():
    values, _ = outputs("mems-pull-in", {**PULL_IN, "voltage": 3})
    x = values["displacement"] * 1e-6
    # k x = ε0 A V²/(2 (g - x)²) with k = 1 N/m; hand iteration gave x = 0.111748 µm.
    spring = 1.0 * x
    electric = EPS0 * 1e-8 * 9.0 / (2.0 * (2e-6 - x) ** 2)
    assert spring == pytest.approx(electric, rel=1e-9)
    assert values["displacement"] == pytest.approx(0.111748, rel=1e-5)


def test_pull_in_above_the_pull_in_voltage():
    values, answer = outputs("mems-pull-in", {**PULL_IN, "voltage": 6})
    assert values["displacement"] is None
    assert any("snaps down" in text for text in answer["warnings"])


# --------------------------------------------------------------------------------------------
# Squeeze film
# --------------------------------------------------------------------------------------------


def test_squeeze_film_beta_limits():
    # Square: Σ tanh(nπ/2)/n⁵ = 0.91715234 + 0.99983861/243 + 0.00040854 = 0.92167543;
    # β = 1 - (192/π⁵)·0.92167543 = 1 - 0.62741062·0.92167543 = 0.4217310
    # (3 × the torsion constant 0.1406 of a square bar).
    assert mems.squeeze_film_beta(1.0) == pytest.approx(0.4217310, rel=1e-6)
    # Long plate, w/L = 0.001: tanh -> 1, Σ 1/n⁵ (odd n) = (31/32)ζ(5) = 1.00452376;
    # β = 1 - 0.62741062e-3·1.00452376 = 0.99936975.
    assert mems.squeeze_film_beta(0.001) == pytest.approx(0.99936975, rel=1e-8)
    assert mems.squeeze_film_beta(0.1) > mems.squeeze_film_beta(0.5) > mems.squeeze_film_beta(1.0)


def test_squeeze_film_gap_scaling_and_swap():
    base = {"length": 1000, "width": 100, "gap": 2, "viscosity": 18}
    near, _ = outputs("mems-squeeze-film", base)
    far, _ = outputs("mems-squeeze-film", {**base, "gap": 4})
    assert far["damping_coefficient"] == pytest.approx(near["damping_coefficient"] / 8.0, rel=1e-12)
    swapped, answer = outputs("mems-squeeze-film", {**base, "length": 100, "width": 1000})
    assert swapped["damping_coefficient"] == pytest.approx(near["damping_coefficient"], rel=1e-12)
    assert any("swapped" in text for text in answer["warnings"])
    # Q needs both k and m.
    partial, _ = outputs("mems-squeeze-film", {**base, "spring_constant": 100})
    assert partial["quality_factor"] is None


def test_squeeze_film_warns_when_the_gas_no_longer_behaves_like_a_fluid():
    plate = {"length": 1000, "width": 100, "gap": 2, "viscosity": 18}
    # Air at 1013.25 mbar: mean free path 0.067 µm, Kn = 0.067/2 = 0.0335.
    # 1 + 9.638·0.0335^1.159 = 1.188 -> the real damping is 1/1.188 = 84 % of the result,
    # effective viscosity 18/1.188 = 15.1 µPa·s.
    air = {"frequency": 10, "ambient_pressure": 1013.25}
    _, normal = outputs("mems-squeeze-film", {**plate, **air})
    assert any("84 %" in text and "15.1 µPa·s" in text for text in normal["warnings"])
    # At 1 mbar the path is 0.067·1013.25 = 67.9 µm, 34 gaps: 1 + 9.638·33.94^1.159 = 574.
    # The squeeze number at 10 Hz is below 1, so this must not depend on the frequency warning.
    values, thin = outputs("mems-squeeze-film", {**plate, "frequency": 0.01, "ambient_pressure": 1})
    assert values["squeeze_number"] < 1.0
    assert any("mean free path" in text for text in thin["warnings"])
    # A wide gap: Kn = 0.067/50 -> 1 + 9.638·0.00134^1.159 = 1.0045, no warning.
    large = {"length": 5000, "width": 1000, "gap": 50, "viscosity": 18}
    _, wide = outputs("mems-squeeze-film", large)
    assert wide["warnings"] == []


def test_squeeze_film_long_plate_by_hand():
    values, _ = outputs(
        "mems-squeeze-film", {"length": 1000, "width": 100, "gap": 2, "viscosity": 18}
    )
    # b∞ = μ L w³/g³ = 18e-6·1e-3·(1e-4)³/(2e-6)³ = 1.8e-20/8e-18 = 2.25e-3 N s/m.
    assert values["damping_long_plate"] == pytest.approx(2.25e-3, rel=1e-12)


# --------------------------------------------------------------------------------------------
# Comb drive
# --------------------------------------------------------------------------------------------

COMB = {"gaps": 100, "thickness": 20, "gap": 2, "voltage": 10, "relative_permittivity": 1}


def test_comb_force_is_half_v_squared_times_capacitance_gradient():
    values, _ = outputs("mems-comb-drive", COMB)
    # dC/dx in fF/µm -> F/m: × 1e-15/1e-6 = × 1e-9. F = ½ V² dC/dx, in µN: / 1e-6.
    force = 0.5 * 10.0**2 * values["capacitance_gradient"] * 1e-9 / 1e-6
    assert values["force"] == pytest.approx(force, rel=1e-12)
    # By hand: 100·8.8541878128e-12·20e-6·100/(2·2e-6) = 4.4270939e-7 N.
    assert values["force"] == pytest.approx(0.44270939, rel=1e-7)
    assert values["capacitance"] is None and values["displacement"] is None


def test_comb_force_scaling():
    base, _ = outputs("mems-comb-drive", COMB)
    double_v, _ = outputs("mems-comb-drive", {**COMB, "voltage": 20})
    double_gap, _ = outputs("mems-comb-drive", {**COMB, "gap": 4})
    assert double_v["force"] == pytest.approx(4.0 * base["force"], rel=1e-12)
    assert double_gap["force"] == pytest.approx(base["force"] / 2.0, rel=1e-12)
    refused("mems-comb-drive", {**COMB, "gaps": 10.5})


# --------------------------------------------------------------------------------------------
# Piezoresistive bridge
# --------------------------------------------------------------------------------------------


def test_piezoresistive_symmetric_bridge_by_hand():
    values, _ = outputs(
        "mems-piezoresistive-bridge",
        {
            "supply_voltage": 2,
            "pi_longitudinal": 50,
            "pi_transverse": -50,
            "stress_normal": 10,
            "stress_parallel": 0,
        },
    )
    # a = 50e-11·10e6 = 5e-3, b = -50e-11·10e6 = -5e-3; Vout/Vs = (a - b)/(2 + a + b) = 0.01/2
    # = 5 mV/V; Vout = 2 V·5 mV/V = 10 mV.
    assert values["relative_change_a"] == pytest.approx(0.5, rel=1e-12)
    assert values["relative_change_b"] == pytest.approx(-0.5, rel=1e-12)
    assert values["output_ratio"] == pytest.approx(5.0, rel=1e-12)
    assert values["output_voltage"] == pytest.approx(10.0, rel=1e-12)
    assert values["sensitivity"] is None


def test_piezoresistive_refuses_negative_resistance():
    # a = 1000e-11·(-2000e6) = -20: a resistance below zero.
    refused(
        "mems-piezoresistive-bridge",
        {
            "supply_voltage": 5,
            "pi_longitudinal": 1000,
            "pi_transverse": 0,
            "stress_normal": -2000,
            "stress_parallel": 0,
        },
    )


# --------------------------------------------------------------------------------------------
# Capacitive readout and accelerometer
# --------------------------------------------------------------------------------------------

READOUT = {"area": 1000000, "gap": 2, "relative_permittivity": 1}


def test_capacitive_readout_nonlinearity():
    values, _ = outputs("mems-capacitive-readout", {**READOUT, "displacement": 0.5})
    # ΔC/(dC/dx · x) - 1 = x/(g - x) = 0.5/1.5 = 33.33 %.
    assert values["nonlinearity"] == pytest.approx(100.0 / 3.0, rel=1e-9)
    still, _ = outputs("mems-capacitive-readout", {**READOUT, "displacement": 0})
    assert still["capacitance_change"] == 0.0
    assert still["nonlinearity"] is None


def test_capacitance_changes_stay_exact_for_very_small_movements():
    # Subtracting two almost equal capacitances would lose digits: x/g = 5e-13 here.
    values, _ = outputs("mems-capacitive-readout", {**READOUT, "displacement": 1e-12})
    assert values["nonlinearity"] == pytest.approx(5e-11, rel=1e-9, abs=0)  # 100·x/(g - x) per cent
    # x = 1e-9 kg·1e-9·9.80665/1 = 9.80665e-18 m; ΔC = ε0 A x/g² = 8.8541878e-12·1e-7·9.80665e-18
    # /4e-12 = 2.170748e-24 F = 2.170748e-9 fF, and the differential pair gives twice that.
    small, _ = outputs(
        "mems-accelerometer",
        {
            "mass": 1,
            "spring_constant": 1,
            "acceleration": 1e-9,
            "gap": 2,
            "area": 100000,
            "relative_permittivity": 1,
        },
    )
    assert small["capacitance_change"] == pytest.approx(2.170748e-9, rel=1e-6, abs=0)
    assert small["differential_change"] == pytest.approx(4.341496e-9, rel=1e-6, abs=0)


def test_capacitive_readout_refuses_touching_plates():
    refused("mems-capacitive-readout", {**READOUT, "displacement": 2})
    refused("mems-capacitive-readout", {**READOUT, "displacement": -2.5})


ACCEL = {"mass": 1, "spring_constant": 1, "acceleration": 1}


def test_accelerometer_scaling():
    base, _ = outputs("mems-accelerometer", ACCEL)
    heavy, _ = outputs("mems-accelerometer", {**ACCEL, "mass": 4})
    # x = m a/k -> ×4; f0 = √(k/m)/(2π) -> /2.
    assert heavy["displacement"] == pytest.approx(4.0 * base["displacement"], rel=1e-12)
    assert heavy["resonance"] == pytest.approx(base["resonance"] / 2.0, rel=1e-12)
    # By hand: x = 1e-9 kg·9.80665 m/s²/(1 N/m) = 9.80665 nm.
    assert base["displacement"] == pytest.approx(9.80665, rel=1e-12)
    assert base["capacitance_change"] is None


def test_accelerometer_refuses_impossible_readout():
    # Only part of the readout given.
    refused("mems-accelerometer", {**ACCEL, "gap": 2})
    # x = 1e-9·9.80665/1e-3 = 9.8 µm, more than the 2 µm gap: the mass would hit the electrode.
    refused(
        "mems-accelerometer",
        {**ACCEL, "spring_constant": 0.001, "gap": 2, "area": 100000, "relative_permittivity": 1},
    )
