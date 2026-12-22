"""Semiconductor and nano devices: calculators that use textbook formulas (no simulation).

Every number carries the label ``formula``:

* abrupt pn junction (depletion approximation): built-in potential, depletion width, peak field,
  junction capacitance, W and C against reverse bias;
* ideal (Shockley) diode current from the long-base saturation current density;
* Schottky barrier from the Schottky-Mott rule and thermionic-emission current;
* solar cell (one ideal diode plus a photocurrent): Voc, maximum power point found numerically
  by golden-section search, fill factor and efficiency;
* MOS capacitor (uniform substrate, depletion approximation): Cox, flat-band and threshold
  voltage, maximum depletion width, high-frequency C-V curve;
* long-channel MOSFET (square law, optional channel-length modulation);
* bipolar transistor current gain (narrow base, low injection);
* FinFET effective width;
* surface depletion of a uniformly doped cylindrical nanowire (Poisson's equation in a cylinder,
  depletion approximation, solved for the conducting radius by bisection).

What this is NOT: a device simulation. There is no drift-diffusion or Poisson solver, there are no
quantum corrections, and no values are handed to a circuit simulator. The formulas give the first
estimate that a later simulation or measurement is compared with.

Limits common to all calculators (each states its own as well): non-degenerate (Boltzmann)
statistics, full ionisation, uniform doping, abrupt junctions, low-level injection, one-dimensional
geometry, no quantum confinement, no tunnelling, no traps unless entered. Material values (n_i,
relative permittivity, band gap, electron affinity, mobilities, diffusion coefficients and lengths)
are INPUTS; nothing is filled in for any material.

Constants: q and k_B are exact in the SI since 2019; eps_0 = 8.8541878128e-12 F/m is the CODATA
2018 value. (The newer CODATA 2022 value, 8.8541878188e-12 F/m, is larger by 7 parts in 10^10; that
does not matter for any result here.)

Pure Python standard library (math); no third-party dependency.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

from nanomuckd.mnt.calculators import USUAL_DOPING
from nanomuckd.mnt.registry import (
    Calculator,
    CalculatorError,
    Example,
    Input,
    MissingInputs,
    Output,
    register,
)

# ---------------------------------------------------------------------------------------------
# Constants and unit factors
# ---------------------------------------------------------------------------------------------
Q = 1.602176634e-19  # C, exact (SI 2019)
K_B = 1.380649e-23  # J/K, exact (SI 2019)
EPS0 = 8.8541878128e-12  # F/m, CODATA 2018

PER_CM3 = 1e6  # cm^-3 -> m^-3
PER_CM2 = 1e4  # cm^-2 -> m^-2
CM2 = 1e-4  # cm^2 -> m^2; also cm^2/s -> m^2/s and cm^2/(V s) -> m^2/(V s)
UM = 1e-6  # um -> m
NM = 1e-9  # nm -> m
F_M2_TO_NF_CM2 = 1e5  # F/m^2 -> nF/cm^2
V_M_TO_KV_CM = 1e-5  # V/m -> kV/cm
A_M2_TO_A_CM2 = 1e-4  # A/m^2 -> A/cm^2
C_M2_TO_UC_CM2 = 1e2  # C/m^2 -> uC/cm^2

SERIES_POINTS = 101
DEGENERACY_ADVISORY_CM3 = 1e19  # rule of thumb for the degeneracy warning, not a material value
MAX_EXPONENT = 700.0  # exp() of more than this overflows a float
SOLAR_TOLERANCE = 1e-12  # golden-section stop: bracket width relative to Voc
BISECTION_TOLERANCE = 1e-15  # nanowire: bracket width of the area ratio a

SOURCE_SZE = "S. M. Sze and K. K. Ng, Physics of Semiconductor Devices, 3rd ed., Wiley, 2007"
SOURCE_CONSTANTS = (
    "Constants: q and k_B exact (SI 2019); ε0 = 8.8541878128e-12 F/m, CODATA 2018 "
    "(E. Tiesinga et al., Rev. Mod. Phys. 93, 025010, 2021)"
)
NOT_A_SIMULATION = (
    "This is a formula, not a device simulation: no drift-diffusion calculation and no quantum "
    "corrections"
)


# ---------------------------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------------------------
def thermal_voltage(temperature: float) -> float:
    """kT/q in volts."""
    return K_B * temperature / Q


def _grid(start: float, stop: float, points: int = SERIES_POINTS) -> list[float]:
    if points < 2 or start == stop:
        return [start]
    step = (stop - start) / (points - 1)
    return [start + index * step for index in range(points)]


def _series(
    name: str,
    x_label: str,
    x_unit: str,
    y_label: str,
    y_unit: str,
    points: list[tuple[float, float]],
) -> dict[str, Any]:
    return {
        "name": name,
        "xLabel": x_label,
        "xUnit": x_unit,
        "yLabel": y_label,
        "yUnit": y_unit,
        "points": [[float(x), float(y)] for x, y in points],
    }


def _both_or_neither(
    title: str, values: dict[str, Any], first: tuple[str, str], second: tuple[str, str]
) -> bool:
    """Two optional inputs that only make sense together. Returns True when both are given;
    raises MissingInputs naming the absent one when only one is given."""
    a, b = values.get(first[0]), values.get(second[0])
    if a is None and b is None:
        return False
    if a is None:
        raise MissingInputs(title, [first[0]], [first[1]])
    if b is None:
        raise MissingInputs(title, [second[0]], [second[1]])
    return True


def _whole(title: str, label: str, value: float) -> int:
    if value != math.floor(value):
        raise CalculatorError(f"{title}: {label} must be a whole number, not {value:g}")
    return int(value)


def _degeneracy(warnings: list[str], label: str, doping_cm3: float) -> None:
    if doping_cm3 >= DEGENERACY_ADVISORY_CM3:
        warnings.append(
            f"{label} is {doping_cm3:.3g} cm⁻³. From about 1e19 cm⁻³ many semiconductors become "
            "degenerate: they have so many carriers that the simple (Boltzmann) formulas used here "
            "lose accuracy. Rule of thumb; compare with the effective density of states of your "
            "material."
        )


def _low_doping(warnings: list[str], label: str, doping: float, ni: float) -> None:
    """Both densities in the same unit."""
    if doping < 100.0 * ni:
        warnings.append(
            f"{label} is less than 100 × nᵢ: the formulas take the number of free carriers as "
            "equal to the doping, which is only rough here."
        )


def _built_in_potential(title: str, na: float, nd: float, ni: float, vt: float) -> float:
    """Vbi = (kT/q) ln(NA ND / ni^2), SI densities."""
    ratio = (na / ni) * (nd / ni)
    if ratio <= 1.0:
        raise CalculatorError(
            f"{title}: Nₐ·N_d must be larger than nᵢ². With these values the doping is not above "
            "the intrinsic density and there is no built-in potential."
        )
    return vt * math.log(ratio)


# Shared input definitions (frozen dataclasses, safe to share between calculators)
T_INPUT = Input(
    "temperature",
    "Temperature T",
    "K",
    minimum=0.0,
    exclusive_minimum=True,
    help="Device temperature. Material values such as nᵢ must be entered for this same "
    "temperature.",
)
NI_INPUT = Input(
    "ni",
    "Intrinsic carrier density nᵢ",
    "cm⁻³",
    minimum=0.0,
    exclusive_minimum=True,
    help="Intrinsic carrier density of your semiconductor at the temperature T, from your "
    "materials library or a cited table. It changes by orders of magnitude with "
    "temperature; nothing is filled in.",
)
EPS_S_INPUT = Input(
    "eps_r",
    "Relative permittivity of the semiconductor εr",
    "",
    minimum=1.0,
    help="Static relative permittivity of the semiconductor (dimensionless), with its source.",
)
NA_INPUT = Input(
    "na",
    "Acceptor density Nₐ (p side)",
    "cm⁻³",
    minimum=0.0,
    exclusive_minimum=True,
    help="Ionised acceptor density of the p side (uniform).",
    usual=USUAL_DOPING,
)
ND_INPUT = Input(
    "nd",
    "Donor density N_d (n side)",
    "cm⁻³",
    minimum=0.0,
    exclusive_minimum=True,
    help="Ionised donor density of the n side (uniform).",
    usual=USUAL_DOPING,
)
SWEEP_START = Input(
    "sweep_start",
    "Curve start voltage",
    "V",
    optional=True,
    help="Optional: first voltage of the I-V curve. If both curve limits are empty, the "
    "curve runs from 0 V to the voltage entered above.",
)
SWEEP_STOP = Input(
    "sweep_stop",
    "Curve stop voltage",
    "V",
    optional=True,
    help="Optional: last voltage of the I-V curve (enter together with the start).",
)


# ---------------------------------------------------------------------------------------------
# device-pn-junction
# ---------------------------------------------------------------------------------------------
def depletion_width(eps: float, potential: float, na: float, nd: float) -> float:
    """W = sqrt(2 eps (Vbi - V)/q · (NA + ND)/(NA ND)); SI units; potential = Vbi - V > 0."""
    return math.sqrt(2.0 * eps * potential / Q * (na + nd) / (na * nd))


def _pn_junction(values: dict[str, Any]) -> dict[str, Any]:
    title = "Abrupt pn junction"
    na_cm3, nd_cm3 = values["na"], values["nd"]
    na, nd, ni = na_cm3 * PER_CM3, nd_cm3 * PER_CM3, values["ni"] * PER_CM3
    eps = values["eps_r"] * EPS0
    vt = thermal_voltage(values["temperature"])
    bias = values["bias"]
    warnings: list[str] = []
    vbi = _built_in_potential(title, na, nd, ni, vt)
    if bias >= vbi:
        raise CalculatorError(
            f"{title}: the forward bias {bias:g} V reaches or exceeds the built-in potential "
            f"{vbi:.4g} V. The depletion approximation has no depletion region left; use a bias "
            "below Vbi."
        )
    w = depletion_width(eps, vbi - bias, na, nd)
    xn = w * na / (na + nd)
    xp = w * nd / (na + nd)
    e_max = 2.0 * (vbi - bias) / w  # = q ND xn / eps = q NA xp / eps
    cj = eps / w
    _low_doping(warnings, "The doping of one side", min(na, nd), ni)
    _degeneracy(warnings, "Nₐ", na_cm3)
    _degeneracy(warnings, "N_d", nd_cm3)
    if bias > 0.0:
        warnings.append(
            "Forward bias: the depletion approximation neglects the injected carriers "
            "and becomes rough as V approaches Vbi."
        )
    vr_max = values.get("reverse_bias_max")
    if vr_max is None:
        vr_max = 10.0 * vbi
    width_points, cap_points, inverse_points = [], [], []
    for vr in _grid(0.0, vr_max):
        width = depletion_width(eps, vbi + vr, na, nd)
        cap = eps / width * F_M2_TO_NF_CM2
        width_points.append((vr, width / UM))
        cap_points.append((vr, cap))
        inverse_points.append((vr, 1.0 / (cap * cap)))
    series = [
        _series("Depletion width", "Reverse bias", "V", "W", "µm", width_points),
        _series("Junction capacitance", "Reverse bias", "V", "C_j", "nF/cm²", cap_points),
        _series(
            "1/C² (doping profile check)", "Reverse bias", "V", "1/C_j²", "cm⁴/nF²", inverse_points
        ),
    ]
    return {
        "vbi": vbi,
        "w": w / UM,
        "xn": xn / UM,
        "xp": xp / UM,
        "e_max": e_max * V_M_TO_KV_CM,
        "cj": cj * F_M2_TO_NF_CM2,
        "thermal_voltage": vt,
        "warnings": warnings,
        "series": series,
    }


register(
    Calculator(
        id="device-pn-junction",
        title="Abrupt pn junction",
        area="device",
        milestone=7,
        summary="Built-in potential, width of the zone without free carriers (depletion width), "
        "peak electric field and capacitance of a pn junction with a sharp step between the two "
        "sides.",
        formula=(
            "Vbi = (kT/q)·ln(Nₐ·N_d/nᵢ²);  W = √(2εs(Vbi − V)/q · (Nₐ + N_d)/(Nₐ·N_d));  "
            "xn = W·Nₐ/(Nₐ + N_d), xp = W·N_d/(Nₐ + N_d);  E_max = q·N_d·xn/εs = 2(Vbi − V)/W;  "
            "C_j = εs/W (per area);  εs = εr·ε0"
        ),
        limits=(
            "Abrupt (step) junction with uniform doping on each side, fully ionised dopants",
            "Depletion approximation: no free carriers inside W, none of the space charge outside "
            "it. Detailed treatments (e.g. Sze) subtract about 2kT/q from Vbi − V for the "
            "majority-carrier tails; that correction is not applied here",
            "Non-degenerate doping (Boltzmann statistics)",
            "V < Vbi; in forward bias the result is rough. Avalanche breakdown is not modelled: "
            "compare E_max with the critical field of your material",
            NOT_A_SIMULATION,
        ),
        sources=(
            SOURCE_SZE + ", chapter 2 (p-n junctions)",
            "B. G. Streetman and S. K. Banerjee, Solid State Electronic Devices, 7th ed., Pearson, "
            "2015",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            NA_INPUT,
            ND_INPUT,
            NI_INPUT,
            EPS_S_INPUT,
            T_INPUT,
            Input(
                "bias",
                "Applied voltage V (forward positive)",
                "V",
                help="Voltage on the p side relative to the n side. Reverse bias is negative.",
            ),
            Input(
                "reverse_bias_max",
                "Largest reverse bias for the curves",
                "V",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional: the W and C curves run from 0 V to this reverse bias. If empty "
                "they run to 10 × Vbi (a plotting range only).",
            ),
        ),
        outputs=(
            Output("vbi", "Built-in potential Vbi", "V"),
            Output("w", "Depletion width W", "µm"),
            Output("xn", "Depletion width on the n side xn", "µm"),
            Output("xp", "Depletion width on the p side xp", "µm"),
            Output("e_max", "Peak electric field E_max", "kV/cm"),
            Output("cj", "Junction capacitance per area C_j", "nF/cm²"),
            Output("thermal_voltage", "Thermal voltage kT/q", "V"),
        ),
        compute=_pn_junction,
        examples=(
            Example(
                title="One-sided junction, Nₐ = 1e17, N_d = 1e15 cm⁻³, nᵢ = 1e10 cm⁻³, εr = 11.7, "
                "300 K, 0 V",
                inputs={
                    "na": 1e17,
                    "nd": 1e15,
                    "ni": 1e10,
                    "eps_r": 11.7,
                    "temperature": 300.0,
                    "bias": 0.0,
                },
                expected={
                    "vbi": 0.714317,
                    "w": 0.965903,
                    "xn": 0.956339,
                    "xp": 0.00956339,
                    "e_max": 14.7907,
                    "cj": 10.7251,
                    "thermal_voltage": 0.0258520,
                },
                tolerance=1e-4,
                reference=(
                    "Hand calculation of the formula: kT/q = 1.380649e-23·300/1.602176634e-19 = "
                    "0.02585200 V; ln(1e12) = 27.631021; Vbi = 0.714317 V; εs = 1.035940e-10 F/m; "
                    "W² = 2εs·Vbi/q·1.01e-21 m³ = 9.32968e-13 m², W = 0.965903 µm; xn = W/1.01; "
                    "xp = W/101; E_max = 2Vbi/W = 1.47907e6 V/m; C_j = εs/W = 1.072510e-4 F/m²"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-diode-current
# ---------------------------------------------------------------------------------------------
def saturation_current_density(
    ni: float, na: float, nd: float, dn: float, dp: float, ln: float, lp: float
) -> float:
    """Long-base Shockley diode: Js = q ni² (Dp/(Lp ND) + Dn/(Ln NA)), SI units -> A/m²."""
    return Q * ni * ni * (dp / (lp * nd) + dn / (ln * na))


def _diode(values: dict[str, Any]) -> dict[str, Any]:
    title = "Ideal diode current (Shockley)"
    na, nd, ni = values["na"] * PER_CM3, values["nd"] * PER_CM3, values["ni"] * PER_CM3
    dn, dp = values["dn"] * CM2, values["dp"] * CM2
    ln, lp = values["ln"] * UM, values["lp"] * UM
    area = values["area"] * UM * UM
    vt = thermal_voltage(values["temperature"])
    voltage = values["voltage"]
    warnings: list[str] = []
    _built_in_potential(title, na, nd, ni, vt)  # refuses NA·ND <= ni²
    js = saturation_current_density(ni, na, nd, dn, dp, ln, lp)
    i0 = js * area
    has_sweep = _both_or_neither(
        title, values, ("sweep_start", "Curve start voltage"), ("sweep_stop", "Curve stop voltage")
    )
    if has_sweep:
        start, stop = values["sweep_start"], values["sweep_stop"]
    else:
        start, stop = min(0.0, voltage), max(0.0, voltage)
    highest = max(abs(voltage), abs(start), abs(stop))
    if highest / vt > MAX_EXPONENT:
        raise CalculatorError(
            f"{title}: a voltage is more than {MAX_EXPONENT:g} times kT/q. The current would be "
            "too large to calculate, and the ideal diode formula does not hold there anyway."
        )
    factor = math.expm1(voltage / vt)
    j = js * factor
    injection = max((ni / nd) ** 2, (ni / na) ** 2) * factor
    _low_doping(warnings, "The doping of one side", min(na, nd), ni)
    _degeneracy(warnings, "Nₐ", values["na"])
    _degeneracy(warnings, "N_d", values["nd"])
    if injection > 0.1:
        warnings.append(
            f"High-level injection: the injected minority density reaches "
            f"{injection:.3g} × the doping. The ideal diode law needs this well below 1 "
            "(series resistance and high injection are not modelled)."
        )
    if voltage < 0.0:
        warnings.append(
            "Reverse bias: real diodes usually show a larger generation current from "
            "the depletion region; it is not included here."
        )
    current_points, log_points = [], []
    if start != stop:
        for v in _grid(start, stop, 201):
            current = i0 * math.expm1(v / vt)
            current_points.append((v, current))
            if current != 0.0:
                log_points.append((v, math.log10(abs(current))))
    series = []
    if current_points:
        series = [
            _series("Diode current", "Voltage", "V", "I", "A", current_points),
            _series("Diode current (log)", "Voltage", "V", "log10(|I| / 1 A)", "", log_points),
        ]
    return {
        "js": js * A_M2_TO_A_CM2,
        "i0": i0,
        "current_density": j * A_M2_TO_A_CM2,
        "current": j * area,
        "injection_level": injection,
        "thermal_voltage": vt,
        "warnings": warnings,
        "series": series,
    }


register(
    Calculator(
        id="device-diode-current",
        title="Ideal diode current (Shockley)",
        area="device",
        milestone=7,
        summary="Saturation current and current-voltage curve of an ideal pn diode whose two sides "
        "are much longer than the diffusion lengths (long-base diode).",
        formula=(
            "J = Js·(exp(qV/kT) − 1);  Js = q·nᵢ²·(D_p/(L_p·N_d) + D_n/(L_n·Nₐ));  I = J·A.  "
            "Injection level = (nᵢ/N)²·(exp(qV/kT) − 1), the larger of the two sides"
        ),
        limits=(
            "Ideal diode (ideality factor 1): diffusion current of the neutral regions only; no "
            "generation or recombination in the depletion region, no series resistance",
            "Long-base diode: both neutral regions much longer than the diffusion lengths L_n, L_p",
            "Low-level injection: the injected minority density stays well below the doping "
            "(a warning appears above 0.1)",
            "Abrupt junction, uniform doping, non-degenerate statistics",
            NOT_A_SIMULATION,
        ),
        sources=(
            "W. Shockley, The theory of p-n junctions in semiconductors and p-n junction "
            "transistors, Bell System Technical Journal 28, 435-489, 1949",
            SOURCE_SZE + ", chapter 2 (p-n junctions)",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            NA_INPUT,
            ND_INPUT,
            NI_INPUT,
            Input(
                "dn",
                "Electron diffusion coefficient D_n (in the p side)",
                "cm²/s",
                minimum=0.0,
                exclusive_minimum=True,
                help="Minority-electron diffusion coefficient in the p region (D = µ·kT/q), from "
                "your material data at this doping.",
            ),
            Input(
                "dp",
                "Hole diffusion coefficient D_p (in the n side)",
                "cm²/s",
                minimum=0.0,
                exclusive_minimum=True,
                help="Minority-hole diffusion coefficient in the n region, from your material "
                "data.",
            ),
            Input(
                "ln",
                "Electron diffusion length L_n (in the p side)",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="L_n = √(D_n·τ_n) with the minority lifetime τ_n.",
            ),
            Input(
                "lp",
                "Hole diffusion length L_p (in the n side)",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="L_p = √(D_p·τ_p) with the minority lifetime τ_p.",
            ),
            Input(
                "area",
                "Junction area A",
                "µm²",
                minimum=0.0,
                exclusive_minimum=True,
                help="Area of the junction (100 µm × 100 µm = 1e4 µm²).",
            ),
            T_INPUT,
            Input("voltage", "Applied voltage V (forward positive)", "V"),
            SWEEP_START,
            SWEEP_STOP,
        ),
        outputs=(
            Output("js", "Saturation current density Js", "A/cm²"),
            Output("i0", "Saturation current I0", "A"),
            Output("current_density", "Current density J at V", "A/cm²"),
            Output("current", "Current I at V", "A"),
            Output(
                "injection_level",
                "Injected minority density / doping",
                "",
                help="Excess minority density at the depletion edge divided by the doping of that "
                "side (larger side). Negative in reverse bias.",
            ),
            Output("thermal_voltage", "Thermal voltage kT/q", "V"),
        ),
        compute=_diode,
        examples=(
            Example(
                title="Nₐ = 1e18, N_d = 1e16 cm⁻³, nᵢ = 1e10 cm⁻³, D_n = 20, D_p = 10 cm²/s, L_n = "
                "20 µm, L_p = 10 µm, A = 1e4 µm², 300 K, 0.6 V",
                inputs={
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
                },
                expected={
                    "js": 1.6181984e-11,
                    "i0": 1.6181984e-15,
                    "current_density": 0.19435158,
                    "current": 1.9435158e-5,
                    "injection_level": 0.0120104,
                },
                tolerance=1e-4,
                reference=(
                    "Hand calculation: D_p/(L_p·N_d) = 10/(1e-3·1e16) = 1e-12 cm⁴/s, "
                    "D_n/(L_n·Nₐ) = 20/(2e-3·1e18) = 1e-14; Js = 1.602176634e-19·1e20·1.01e-12 = "
                    "1.6181984e-11 A/cm²; qV/kT = 0.6/0.02585200 = 23.209036, exp = 1.2010368e10; "
                    "J = 0.19435158 A/cm²; injection = (1e10/1e16)²·1.2010368e10 = 0.0120104"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-schottky
# ---------------------------------------------------------------------------------------------
def _schottky(values: dict[str, Any]) -> dict[str, Any]:
    title = "Schottky barrier (thermionic emission)"
    work_function = values["work_function"]
    affinity = values["electron_affinity"]
    bandgap = values.get("bandgap")
    n_type = values["semiconductor"] == "n-type"
    vt = thermal_voltage(values["temperature"])
    voltage = values["voltage"]
    area_cm2 = values["area"] * 1e-8  # µm² -> cm²
    warnings: list[str] = []
    if n_type:
        barrier = work_function - affinity
    else:
        if bandgap is None:
            raise MissingInputs(title, ["bandgap"], ["Band gap E_g"])
        barrier = bandgap - (work_function - affinity)
    if barrier <= 0.0:
        raise CalculatorError(
            f"{title}: the Schottky-Mott rule gives no barrier (φB = {barrier:.4g} eV ≤ 0). The "
            "contact would be ohmic in this model: the carriers have no barrier to cross, so this "
            "formula does not apply."
        )
    if bandgap is not None and barrier >= bandgap:
        warnings.append(
            f"φB = {barrier:.4g} eV is not below the band gap {bandgap:g} eV: the surface "
            "would be inverted and minority carriers, which are not modelled, take over."
        )
    has_sweep = _both_or_neither(
        title, values, ("sweep_start", "Curve start voltage"), ("sweep_stop", "Curve stop voltage")
    )
    if has_sweep:
        start, stop = values["sweep_start"], values["sweep_stop"]
    else:
        start, stop = min(0.0, voltage), max(0.0, voltage)
    if max(abs(voltage), abs(start), abs(stop)) / vt > MAX_EXPONENT:
        raise CalculatorError(
            f"{title}: a voltage is more than {MAX_EXPONENT:g} times kT/q. The current would be "
            "too large to calculate, and the formula does not hold there anyway."
        )
    if max(voltage, start, stop) >= barrier:
        warnings.append(
            f"The forward voltage reaches the barrier height ({barrier:.4g} V): no barrier is left "
            "and the formula gives currents far too large. In a real contact the series resistance "
            "limits the current long before this point."
        )
    if barrier / vt > MAX_EXPONENT:
        warnings.append(
            "The barrier is so high that the current is too small to calculate; it is shown as 0."
        )
    temperature = values["temperature"]
    js = values["richardson"] * temperature * temperature * math.exp(-barrier / vt)  # A/cm²
    j = js * math.expm1(voltage / vt)
    if voltage < 0.0:
        warnings.append(
            "Reverse bias: the electric field lowers the real barrier a little (image-force "
            "lowering, not included), so the real reverse current grows with voltage."
        )
    points = []
    if start != stop:
        points = [(v, js * area_cm2 * math.expm1(v / vt)) for v in _grid(start, stop, 201)]
    series = [_series("Schottky diode current", "Voltage", "V", "I", "A", points)] if points else []
    return {
        "barrier": barrier,
        "js": js,
        "current_density": j,
        "current": j * area_cm2,
        "saturation_current": js * area_cm2,
        "warnings": warnings,
        "series": series,
    }


register(
    Calculator(
        id="device-schottky",
        title="Schottky barrier (thermionic emission)",
        area="device",
        milestone=7,
        summary="Height of the energy barrier between a metal and a semiconductor (Schottky-Mott "
        "rule), and the current of the carriers that have enough thermal energy to cross it "
        "(thermionic emission).",
        formula=(
            "n-type: qφB = φm − χ;  p-type: qφB = E_g − (φm − χ)  (Schottky-Mott rule);  "
            "J = A**·T²·exp(−qφB/kT)·(exp(qV/kT) − 1);  I = J·A"
        ),
        limits=(
            "The Schottky-Mott rule IGNORES Fermi-level pinning by interface states. On many "
            "semiconductors (silicon, GaAs) measured barriers depend only weakly on the metal; use "
            "a measured barrier where you have one",
            "Pure thermionic emission with ideality factor 1: no image-force lowering, no "
            "tunnelling (thermionic-field emission matters at high doping), no recombination "
            "current, no series resistance",
            "A** (effective Richardson constant) is an input; it depends on the semiconductor and "
            "the crystal orientation",
            NOT_A_SIMULATION,
        ),
        sources=(
            SOURCE_SZE + ", chapter 3 (metal-semiconductor contacts)",
            "E. H. Rhoderick and R. H. Williams, Metal-Semiconductor Contacts, 2nd ed., Clarendon "
            "Press, Oxford, 1988",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            Input(
                "semiconductor",
                "Semiconductor type",
                kind="choice",
                choices=("n-type", "p-type"),
                help="Doping type of the semiconductor under the metal.",
            ),
            Input(
                "work_function",
                "Metal work function φm",
                "eV",
                minimum=0.0,
                exclusive_minimum=True,
                help="Work function of the metal as deposited (it depends on the crystal face and "
                "surface), with its source.",
            ),
            Input(
                "electron_affinity",
                "Electron affinity χ of the semiconductor",
                "eV",
                minimum=0.0,
                help="Electron affinity of the semiconductor, with its source.",
            ),
            Input(
                "bandgap",
                "Band gap E_g",
                "eV",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Needed for a p-type semiconductor (and used to check the n-type barrier). "
                "Band gap of your semiconductor at the temperature T.",
            ),
            Input(
                "richardson",
                "Effective Richardson constant A**",
                "A/(cm²·K²)",
                minimum=0.0,
                exclusive_minimum=True,
                help="Effective Richardson constant of the semiconductor for this carrier type, "
                "with its source.",
            ),
            T_INPUT,
            Input("voltage", "Applied voltage V (forward positive)", "V"),
            Input("area", "Contact area A", "µm²", minimum=0.0, exclusive_minimum=True),
            SWEEP_START,
            SWEEP_STOP,
        ),
        outputs=(
            Output("barrier", "Barrier height φB", "eV"),
            Output("js", "Saturation current density Js", "A/cm²"),
            Output("current_density", "Current density J at V", "A/cm²"),
            Output("current", "Current I at V", "A"),
            Output("saturation_current", "Saturation current Is", "A"),
        ),
        compute=_schottky,
        examples=(
            Example(
                title="n-type, φm = 4.75 eV, χ = 4.05 eV, A** = 100 A/(cm²K²), 300 K, 0.2 V, 1e4 "
                "µm²",
                inputs={
                    "semiconductor": "n-type",
                    "work_function": 4.75,
                    "electron_affinity": 4.05,
                    "richardson": 100.0,
                    "temperature": 300.0,
                    "voltage": 0.2,
                    "area": 1e4,
                },
                expected={
                    "barrier": 0.70,
                    "js": 1.565886e-5,
                    "current_density": 0.0358445,
                    "current": 3.58445e-6,
                    "saturation_current": 1.565886e-9,
                },
                tolerance=1e-4,
                reference=(
                    "Hand calculation: φB = 4.75 − 4.05 = 0.70 eV; φB/(kT/q) = 0.70/0.02585200 = "
                    "27.077209, exp(−27.077209) = 1.739873e-12; Js = 100·300²·1.739873e-12 = "
                    "1.565886e-5 A/cm²; qV/kT = 7.736345, exp = 2290.0876; J = Js·2289.0876 = "
                    "0.0358445 A/cm²; I = J·1e-4 cm²"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-solar-cell
# ---------------------------------------------------------------------------------------------
GOLDEN = (math.sqrt(5.0) - 1.0) / 2.0  # 0.618...


def golden_section_maximum(
    func: Callable[[float], float],
    low: float,
    high: float,
    tolerance: float,
    max_iterations: int = 500,
) -> tuple[float, float, int, float]:
    """Maximum of a unimodal function on [low, high] by golden-section search.

    Returns (x, f(x), iterations, final bracket width). Stops when the bracket is not wider than
    ``tolerance``."""
    a, b = low, high
    c = b - GOLDEN * (b - a)
    d = a + GOLDEN * (b - a)
    fc, fd = func(c), func(d)
    iterations = 0
    while b - a > tolerance and iterations < max_iterations:
        if fc > fd:  # the maximum lies in [a, d]
            b, d, fd = d, c, fc
            c = b - GOLDEN * (b - a)
            fc = func(c)
        else:  # the maximum lies in [c, b]
            a, c, fc = c, d, fd
            d = a + GOLDEN * (b - a)
            fd = func(d)
        iterations += 1
    x = 0.5 * (a + b)
    return x, func(x), iterations, b - a


def _solar(values: dict[str, Any]) -> dict[str, Any]:
    title = "Solar cell (ideal single diode)"
    jsc = values["jsc"] * 1e-3  # mA/cm² -> A/cm²
    j0 = values["j0"]  # A/cm²
    ideality = values["ideality"]
    nvt = ideality * thermal_voltage(values["temperature"])
    p_in = values["irradiance"] * 1e-3  # mW/cm² -> W/cm²
    warnings: list[str] = []
    voc = nvt * math.log1p(jsc / j0)

    def current(v: float) -> float:
        return jsc - j0 * math.expm1(v / nvt)

    def power(v: float) -> float:
        return v * current(v)

    vmp, pmax, iterations, bracket = golden_section_maximum(power, 0.0, voc, SOLAR_TOLERANCE * voc)
    jmp = current(vmp)
    ff = pmax / (voc * jsc)
    efficiency = pmax / p_in
    if efficiency >= 1.0:
        raise CalculatorError(
            f"{title}: the cell would deliver {pmax * 1e3:.4g} mW/cm², more than the irradiance "
            f"{values['irradiance']:g} mW/cm². Check Jsc and the irradiance."
        )
    if not 1.0 <= ideality <= 2.0:
        warnings.append(
            f"Ideality factor {ideality:g}: single-diode ideality factors usually lie "
            "between 1 and 2."
        )
    if jsc / j0 < 1e3:
        warnings.append("J0 is not much smaller than Jsc: Voc is only a few kT/q; check J0.")
    jv, pv = [], []
    for v in _grid(0.0, voc, 201):
        jv.append((v, current(v) * 1e3))
        pv.append((v, power(v) * 1e3))
    series = [
        _series("J-V curve", "Voltage", "V", "J", "mA/cm²", jv),
        _series("P-V curve", "Voltage", "V", "P", "mW/cm²", pv),
    ]
    table = {
        "columns": ["Quantity", "Value"],
        "rows": [["Golden-section iterations", iterations], ["Final bracket width (V)", bracket]],
    }
    return {
        "voc": voc,
        "vmp": vmp,
        "jmp": jmp * 1e3,
        "pmax": pmax * 1e3,
        "ff": ff,
        "efficiency": efficiency * 100.0,
        "warnings": warnings,
        "series": series,
        "table": table,
    }


register(
    Calculator(
        id="device-solar-cell",
        title="Solar cell (ideal single diode)",
        area="device",
        milestone=7,
        summary="Open-circuit voltage, maximum power point, fill factor and efficiency of a solar "
        "cell, described by one ideal diode and a current made by the light.",
        formula=(
            "J(V) = Jsc − J0·(exp(qV/(n·kT)) − 1);  Voc = (n·kT/q)·ln(Jsc/J0 + 1);  "
            "P(V) = V·J(V), maximum found by golden-section search on [0, Voc];  "
            "FF = Pmax/(Voc·Jsc);  η = Pmax/irradiance"
        ),
        limits=(
            "One diode with constant ideality factor n; no series or shunt resistance, no second "
            "(recombination) diode",
            "Jsc is independent of voltage (superposition); J0 and Jsc must be for the temperature "
            "T",
            "Irradiance is the power density on the cell area used for Jsc",
            "The maximum is found by a numerical search; P(V) has only one maximum on [0, Voc]. "
            "The curve is flat there, so V_mp and J_mp are good to about 8 digits, P_max to more",
            NOT_A_SIMULATION,
        ),
        sources=(
            "M. A. Green, Solar Cells: Operating Principles, Technology and System Applications, "
            "Prentice-Hall, 1982",
            SOURCE_SZE + ", chapter 13 (photodetectors and solar cells)",
            "Golden-section search: J. Kiefer, Sequential minimax search for a maximum, Proc. "
            "Amer. Math. Soc. 4, 502-506, 1953",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            Input(
                "jsc",
                "Short-circuit current density Jsc",
                "mA/cm²",
                minimum=0.0,
                exclusive_minimum=True,
                help="Measured or calculated photocurrent density at 0 V.",
            ),
            Input(
                "j0",
                "Dark saturation current density J0",
                "A/cm²",
                minimum=0.0,
                exclusive_minimum=True,
                help="Saturation current density of the diode (for example from a dark I-V fit), "
                "in A/cm²: 1e-12 A/cm² = 1 pA/cm².",
            ),
            Input(
                "ideality",
                "Ideality factor n",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Diode ideality factor from a fit; 1 for an ideal diffusion-limited diode.",
            ),
            T_INPUT,
            Input(
                "irradiance",
                "Irradiance on the cell",
                "mW/cm²",
                minimum=0.0,
                exclusive_minimum=True,
                help="Incident light power per area of the illumination used for Jsc.",
            ),
        ),
        outputs=(
            Output("voc", "Open-circuit voltage Voc", "V"),
            Output("vmp", "Voltage at maximum power V_mp", "V"),
            Output("jmp", "Current density at maximum power J_mp", "mA/cm²"),
            Output("pmax", "Maximum power density P_max", "mW/cm²"),
            Output("ff", "Fill factor FF", ""),
            Output("efficiency", "Efficiency η", "%"),
        ),
        compute=_solar,
        examples=(
            Example(
                title="Jsc = 35 mA/cm², J0 = 1e-12 A/cm², n = 1, 300 K, 100 mW/cm²",
                inputs={
                    "jsc": 35.0,
                    "j0": 1e-12,
                    "ideality": 1.0,
                    "temperature": 300.0,
                    "irradiance": 100.0,
                },
                expected={
                    "voc": 0.6276507,
                    "vmp": 0.5475311,
                    "jmp": 33.421963,
                    "pmax": 18.299563,
                    "ff": 0.8330185,
                    "efficiency": 18.299563,
                },
                tolerance=1e-5,
                reference=(
                    "Hand calculation, independent of the numerical search: the maximum of "
                    "V·J(V) satisfies (1 + v)·exp(v) = Jsc/J0 + 1 with v = qV/(n·kT). "
                    "v_oc = ln(3.5e10 + 1) = 24.2786139; fixed-point iteration "
                    "v ← 24.2786139 − ln(1 + v) gives v_mp = 21.1794478; Voc = 0.02585200·v_oc; "
                    "V_mp = 0.02585200·v_mp; J_mp = Jsc·v_mp/(1 + v_mp); "
                    "FF = v_mp²/((1 + v_mp)·v_oc) = 0.8330185"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-mos-capacitor
# ---------------------------------------------------------------------------------------------
def _mos_capacitor(values: dict[str, Any]) -> dict[str, Any]:
    title = "MOS capacitor"
    p_type = values["substrate"] == "p-type"
    doping_cm3 = values["doping"]
    n_sub = doping_cm3 * PER_CM3
    ni = values["ni"] * PER_CM3
    if n_sub <= ni:
        raise CalculatorError(
            f"{title}: the substrate doping must be larger than nᵢ; otherwise the "
            "substrate is intrinsic and the Fermi potential is not defined here."
        )
    eps_s = values["eps_r"] * EPS0
    tox = values["tox"] * NM
    cox = values["eps_ox"] * EPS0 / tox
    vt = thermal_voltage(values["temperature"])
    phi_b = vt * math.log(n_sub / ni)  # |φF|
    sign = 1.0 if p_type else -1.0
    phi_f = sign * phi_b
    q_ox = Q * values["qox"] * PER_CM2  # C/m²
    vfb = values["phi_ms"] - q_ox / cox
    q_dep = math.sqrt(2.0 * eps_s * Q * n_sub * 2.0 * phi_b)  # C/m², at the onset of inversion
    w_max = q_dep / (Q * n_sub)
    swing = 2.0 * phi_b + q_dep / cox  # |VT − VFB|
    threshold = vfb + sign * swing
    c_min = 1.0 / (1.0 / cox + w_max / eps_s)
    warnings: list[str] = []
    _low_doping(warnings, "The substrate doping", n_sub, ni)
    _degeneracy(warnings, "The substrate doping", doping_cm3)
    if values["tox"] < 2.0:
        warnings.append(
            "Insulator thinner than about 2 nm: carriers tunnel through it, and quantum "
            "effects and depletion of the gate change the capacitance. This is not included."
        )

    def capacitance(vg: float) -> float:
        drive = sign * (vg - vfb)  # > 0 drives the surface towards depletion and inversion
        if drive <= 0.0:
            return cox  # accumulation
        if drive >= swing:
            return c_min  # inversion, high frequency: depletion width stays at W_max
        return cox / math.sqrt(1.0 + 2.0 * cox * cox * drive / (Q * eps_s * n_sub))

    has_range = _both_or_neither(
        title, values, ("vg_start", "C-V start voltage"), ("vg_stop", "C-V stop voltage")
    )
    if has_range:
        lo, hi = values["vg_start"], values["vg_stop"]
    else:
        lo, hi = min(vfb, threshold) - swing, max(vfb, threshold) + swing
    cv = [(vg, capacitance(vg) * F_M2_TO_NF_CM2) for vg in _grid(lo, hi, 201)]
    series = [
        _series(
            "High-frequency C-V (depletion approximation)", "Gate voltage", "V", "C", "nF/cm²", cv
        )
    ]
    return {
        "cox": cox * F_M2_TO_NF_CM2,
        "phi_f": phi_f,
        "vfb": vfb,
        "threshold": threshold,
        "w_max": w_max / NM,
        "q_dep": q_dep * C_M2_TO_UC_CM2,
        "c_min": c_min * F_M2_TO_NF_CM2,
        "c_min_ratio": c_min / cox,
        "warnings": warnings,
        "series": series,
    }


register(
    Calculator(
        id="device-mos-capacitor",
        title="MOS capacitor",
        area="device",
        milestone=7,
        summary="Capacitance, flat-band and threshold voltage and largest depletion width of a "
        "metal-oxide-semiconductor (MOS) capacitor with even doping, and its high-frequency "
        "capacitance-voltage (C-V) curve.",
        formula=(
            "Cox = εox/tox;  φF = ±(kT/q)·ln(N/nᵢ) (+ p-type, − n-type);  VFB = φms − Qox/Cox;  "
            "p-type: VT = VFB + 2φF + √(2εs·q·Nₐ·2φF)/Cox;  n-type: VT = VFB − 2|φF| − "
            "√(2εs·q·N_d·2|φF|)/Cox;  W_max = √(2εs·2|φF|/(q·N));  C_min = 1/(1/Cox + W_max/εs);  "
            "depletion: C/Cox = 1/√(1 + 2·Cox²·|VG − VFB|/(q·εs·N)); accumulation: C = Cox; "
            "inversion (high frequency): C = C_min"
        ),
        limits=(
            "Depletion approximation with uniform substrate doping; the C-V curve is the "
            "high-frequency curve (the inversion charge does not follow the signal)",
            "Near flat band the depletion approximation overestimates C (the Debye-length term of "
            "the flat-band capacitance is not included); the steps at VFB and VT are smoothed in "
            "real curves",
            "Strong inversion is taken to start at a surface potential of 2|φF| (the usual "
            "convention)",
            "No interface traps, no gate (poly) depletion, no quantum effects in the inversion "
            "layer, no tunnelling; the fixed oxide charge Qox is taken at the oxide-semiconductor "
            "interface",
            "Non-degenerate substrate doping",
            NOT_A_SIMULATION,
        ),
        sources=(
            SOURCE_SZE + ", chapter 4 (metal-insulator-semiconductor capacitors)",
            "E. H. Nicollian and J. R. Brews, MOS (Metal Oxide Semiconductor) Physics and "
            "Technology, Wiley, 1982",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            Input(
                "substrate",
                "Substrate type",
                kind="choice",
                choices=("p-type", "n-type"),
                help="p-type substrate: inversion at positive gate voltage (n channel); n-type: "
                "the mirror image.",
            ),
            Input(
                "doping",
                "Substrate doping N",
                "cm⁻³",
                minimum=0.0,
                exclusive_minimum=True,
                help="Uniform ionised acceptor (p-type) or donor (n-type) density.",
                usual=USUAL_DOPING,
            ),
            NI_INPUT,
            EPS_S_INPUT,
            Input(
                "eps_ox",
                "Relative permittivity of the insulator εox",
                "",
                minimum=1.0,
                help="Relative permittivity of the gate insulator, with its source.",
            ),
            Input("tox", "Insulator thickness tox", "nm", minimum=0.0, exclusive_minimum=True),
            T_INPUT,
            Input(
                "phi_ms",
                "Work-function difference φms",
                "V",
                help="Gate work function minus semiconductor work function, in volts. It depends "
                "on the gate material and the substrate doping; enter it with its source.",
            ),
            Input(
                "qox",
                "Fixed oxide charge Qox/q",
                "cm⁻²",
                help="Fixed charge per area at the insulator-semiconductor interface divided by q; "
                "positive for positive charge. Enter 0 to leave it out.",
            ),
            Input(
                "vg_start",
                "C-V start voltage",
                "V",
                optional=True,
                help="Optional: first gate voltage of the C-V curve. If both are empty the curve "
                "spans VFB and VT with a margin of |VT − VFB| on each side (a plotting range "
                "only).",
            ),
            Input(
                "vg_stop",
                "C-V stop voltage",
                "V",
                optional=True,
                help="Optional: last gate voltage of the C-V curve.",
            ),
        ),
        outputs=(
            Output("cox", "Insulator capacitance per area Cox", "nF/cm²"),
            Output(
                "phi_f", "Fermi potential φF", "V", help="Positive for p-type, negative for n-type."
            ),
            Output("vfb", "Flat-band voltage VFB", "V"),
            Output("threshold", "Threshold voltage VT", "V"),
            Output("w_max", "Maximum depletion width W_max", "nm"),
            Output("q_dep", "Depletion charge at threshold |Q_d|", "µC/cm²"),
            Output("c_min", "Minimum (high-frequency) capacitance C_min", "nF/cm²"),
            Output("c_min_ratio", "C_min / Cox", ""),
        ),
        compute=_mos_capacitor,
        examples=(
            Example(
                title="p-type 1e17 cm⁻³, nᵢ = 1e10 cm⁻³, εr = 11.7, εox = 3.9, tox = 10 nm, 300 K, "
                "φms = −1.0 V, Qox/q = 1e10 cm⁻²",
                inputs={
                    "substrate": "p-type",
                    "doping": 1e17,
                    "ni": 1e10,
                    "eps_r": 11.7,
                    "eps_ox": 3.9,
                    "tox": 10.0,
                    "temperature": 300.0,
                    "phi_ms": -1.0,
                    "qox": 1e10,
                },
                expected={
                    "cox": 345.3133,
                    "phi_f": 0.416685,
                    "vfb": -1.0046398,
                    "threshold": 0.310393,
                    "w_max": 103.8116,
                    "q_dep": 0.1663246,
                    "c_min": 77.41778,
                    "c_min_ratio": 0.2241958,
                },
                tolerance=1e-4,
                reference=(
                    "Hand calculation: Cox = 3.9·8.8541878128e-12/1e-8 = 3.453133e-3 F/m²; φF = "
                    "0.02585200·ln(1e7) = 0.416685 V; Qox/Cox = 1.602177e-5/3.453133e-3 = "
                    "0.0046398 V; Qd = √(2·1.035940e-10·1.602177e-19·1e23·0.833370) = 1.663246e-3 "
                    "C/m², Qd/Cox = 0.481663 V; VT = −1.0046398 + 0.833370 + 0.481663; W_max = "
                    "Qd/(q·Nₐ) = 103.8116 nm; C_min = 1/(1/Cox + W_max/εs) = 7.741778e-4 F/m²"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-mosfet
# ---------------------------------------------------------------------------------------------
def square_law(k: float, vov: float, vds: float, lam: float) -> tuple[float, float, float, str]:
    """Long-channel drain current, gm and gds. k = µ·Cox·W/L (A/V²), vov = VGS − VT.

    (1 + λ·VDS) multiplies both regions so that the current is continuous at VDS = VGS − VT (the
    convention of the SPICE level-1 model). Returns (Id, gm, gds, region)."""
    if vov <= 0.0:
        return 0.0, 0.0, 0.0, "cut-off"
    clm = 1.0 + lam * vds
    if vds < vov:
        base = k * (vov * vds - 0.5 * vds * vds)
        return base * clm, k * vds * clm, k * (vov - vds) * clm + lam * base, "linear (triode)"
    base = 0.5 * k * vov * vov
    return base * clm, k * vov * clm, lam * base, "saturation"


def _mosfet(values: dict[str, Any]) -> dict[str, Any]:
    mobility = values["mobility"] * CM2
    cox = values["eps_ox"] * EPS0 / (values["tox"] * NM)
    k = mobility * cox * values["width"] / values["length"]  # W/L is a ratio, any equal units
    vth, vgs, vds = values["vth"], values["vgs"], values["vds"]
    lam = values.get("lambda_clm") or 0.0
    vov = vgs - vth
    current, gm, gds, region = square_law(k, vov, vds, lam)
    warnings: list[str] = []
    if region == "cut-off":
        warnings.append(
            "VGS ≤ VT: the square law gives zero current; the subthreshold current is not modelled."
        )
    elif vov < 0.1:
        warnings.append(
            f"VGS is only {vov * 1e3:.3g} mV above VT, close to the threshold: below about 100 mV "
            "the channel is not fully formed and the square law is rough (rule of thumb)."
        )
    if values["length"] < 1.0:
        warnings.append(
            "Channel shorter than about 1 µm: the carriers reach their top speed, and the "
            "threshold changes with the length and the drain voltage (short-channel "
            "effects). The square law is then no longer reliable (rule of thumb)."
        )
    series = []
    if vov > 0.0:
        vds_end = values.get("vds_max")
        if vds_end is None:
            vds_end = max(vds, 1.5 * vov)
        for step in range(1, 6):
            gate = vth + vov * step / 5.0
            points = [(v, square_law(k, gate - vth, v, lam)[0] * 1e3) for v in _grid(0.0, vds_end)]
            series.append(
                _series(f"I_D at VGS = {gate:.4g} V", "Drain voltage VDS", "V", "I_D", "mA", points)
            )
    table = {"columns": ["Quantity", "Value"], "rows": [["Operating region", region]]}
    return {
        "cox": cox * F_M2_TO_NF_CM2,
        "k": k * 1e3,
        "vdsat": max(vov, 0.0),
        "current": current * 1e3,
        "gm": gm * 1e3,
        "gds": gds * 1e3,
        "warnings": warnings,
        "series": series,
        "table": table,
    }


register(
    Calculator(
        id="device-mosfet",
        title="Long-channel MOSFET (square law)",
        area="device",
        milestone=7,
        summary="Drain current of a transistor with a long channel, how strongly the gate "
        "(transconductance gm) and the drain (output conductance gds) change it, and a family of "
        "output curves.",
        formula=(
            "k = µ·Cox·W/L, Cox = εox/tox, V_ov = VGS − VT;  cut-off (V_ov ≤ 0): I_D = 0;  "
            "linear (VDS < V_ov): I_D = k·(V_ov·VDS − VDS²/2)·(1 + λ·VDS);  "
            "saturation (VDS ≥ V_ov): I_D = (k/2)·V_ov²·(1 + λ·VDS);  "
            "gm = ∂I_D/∂VGS, gds = ∂I_D/∂VDS"
        ),
        limits=(
            "Long channel (gradual-channel approximation): constant mobility, no velocity "
            "saturation, no change of the threshold by the drain voltage (DIBL), no current below "
            "the threshold",
            "(1 + λ·VDS) multiplies both regions so the current is continuous at VDS,sat, as in "
            "the SPICE level-1 model; without λ the saturation current is flat",
            "The body effect is not included: VT is the threshold at the source-body voltage of "
            "use",
            "p-channel devices: enter magnitudes |VGS|, |VDS|, |VT| and the hole mobility",
            NOT_A_SIMULATION,
        ),
        sources=(
            SOURCE_SZE + ", chapter 6 (MOSFETs)",
            "H. Shichman and D. A. Hodges, Modeling and simulation of insulated-gate field-effect "
            "transistor switching circuits, IEEE J. Solid-State Circuits 3, 285-289, 1968",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            Input(
                "mobility",
                "Channel mobility µ",
                "cm²/(V·s)",
                minimum=0.0,
                exclusive_minimum=True,
                help="Effective carrier mobility in the inversion layer (lower than the bulk "
                "mobility), from a measurement or a cited value.",
            ),
            Input("eps_ox", "Relative permittivity of the gate insulator εox", "", minimum=1.0),
            Input("tox", "Gate insulator thickness tox", "nm", minimum=0.0, exclusive_minimum=True),
            Input("width", "Channel width W", "µm", minimum=0.0, exclusive_minimum=True),
            Input("length", "Channel length L", "µm", minimum=0.0, exclusive_minimum=True),
            Input(
                "vth",
                "Threshold voltage VT",
                "V",
                help="From the MOS capacitor calculator or a measurement.",
            ),
            Input("vgs", "Gate-source voltage VGS", "V"),
            Input("vds", "Drain-source voltage VDS", "V", minimum=0.0),
            Input(
                "lambda_clm",
                "Channel-length modulation λ",
                "1/V",
                minimum=0.0,
                optional=True,
                help="Optional: from the slope of measured output curves. Empty means no "
                "channel-length modulation.",
            ),
            Input(
                "vds_max",
                "Largest VDS of the output curves",
                "V",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional: plotting range of the output curves. If empty: the larger of VDS "
                "and 1.5·(VGS − VT).",
            ),
        ),
        outputs=(
            Output("cox", "Gate capacitance per area Cox", "nF/cm²"),
            Output("k", "Gain factor k = µ·Cox·W/L", "mA/V²"),
            Output("vdsat", "Saturation voltage VDS,sat = VGS − VT", "V"),
            Output("current", "Drain current I_D", "mA"),
            Output("gm", "Transconductance gm", "mS"),
            Output("gds", "Output conductance gds", "mS"),
        ),
        compute=_mosfet,
        examples=(
            Example(
                title="Saturation: µ = 500 cm²/Vs, εox = 3.9, tox = 10 nm, W/L = 10/1 µm, VT = 0.5 "
                "V, VGS = 1.5 V, VDS = 2 V, λ = 0.05 1/V",
                inputs={
                    "mobility": 500.0,
                    "eps_ox": 3.9,
                    "tox": 10.0,
                    "width": 10.0,
                    "length": 1.0,
                    "vth": 0.5,
                    "vgs": 1.5,
                    "vds": 2.0,
                    "lambda_clm": 0.05,
                },
                expected={
                    "cox": 345.3133,
                    "k": 1.7265666,
                    "vdsat": 1.0,
                    "current": 0.9496116,
                    "gm": 1.8992233,
                    "gds": 0.04316417,
                },
                tolerance=1e-5,
                reference=(
                    "Hand calculation: Cox = 3.453133e-3 F/m²; k = 0.05·3.453133e-3·10 = "
                    "1.7265666e-3 A/V²; I_D = (k/2)·1²·(1 + 0.1) = 0.9496116 mA; gm = k·1·1.1; "
                    "gds = λ·(k/2)·1² = 0.04316417 mS"
                ),
            ),
            Example(
                title="Linear region: same device, VDS = 0.5 V, no λ",
                inputs={
                    "mobility": 500.0,
                    "eps_ox": 3.9,
                    "tox": 10.0,
                    "width": 10.0,
                    "length": 1.0,
                    "vth": 0.5,
                    "vgs": 1.5,
                    "vds": 0.5,
                },
                expected={"current": 0.64746248, "gm": 0.86328331, "gds": 0.86328331},
                tolerance=1e-5,
                reference=(
                    "Hand calculation: I_D = k·(1·0.5 − 0.5²/2) = 1.7265666e-3·0.375 = 0.64746248 "
                    "mA; gm = k·VDS = 0.86328331 mS; gds = k·(V_ov − VDS) = 0.86328331 mS"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-bjt
# ---------------------------------------------------------------------------------------------
def _bjt(values: dict[str, Any]) -> dict[str, Any]:
    title = "Bipolar transistor current gain"
    d_e, d_b = values["d_e"], values["d_b"]
    n_e, n_b = values["n_e"], values["n_b"]
    w_b, l_e, l_b = values["w_b"], values["l_e"], values["l_b"]
    warnings: list[str] = []
    rho = (d_e * n_b * w_b) / (d_b * n_e * l_e)  # unit-free: same units cancel
    x = w_b / l_b
    if x > 50.0:  # 1/cosh(50) = 4e-22: not one electron in 1e21 arrives
        raise CalculatorError(
            f"{title}: the base is {x:.3g} times wider than the diffusion length L_B. The "
            "injected carriers recombine and never reach the collector, so this is not a "
            "transistor. Check the units: W_B and L_B are both in µm."
        )
    cosh_x = math.cosh(x)
    cosh_minus_one = 2.0 * math.sinh(0.5 * x) ** 2  # cosh(x) − 1 without cancellation
    gamma = 1.0 / (1.0 + rho)
    alpha_t = 1.0 / cosh_x
    alpha = gamma * alpha_t
    beta = 1.0 / (rho * cosh_x + cosh_minus_one)  # = α/(1 − α) without cancellation
    if x > 0.5:
        warnings.append(
            "W_B is more than half of L_B: the base is not narrow and recombination "
            "in the base dominates; the narrow-base injection formula is rough."
        )
    if n_e < 10.0 * n_b:
        warnings.append(
            "The emitter is less than 10 × more heavily doped than the base: "
            "the injection efficiency is poor."
        )
    if n_e >= DEGENERACY_ADVISORY_CM3:
        warnings.append(
            "Emitter doping ≥ 1e19 cm⁻³: such heavy doping narrows the band gap of the "
            "emitter. This is not included; the real β is lower, often several-fold."
        )
    return {
        "gamma": gamma,
        "alpha_t": alpha_t,
        "alpha": alpha,
        "beta": beta,
        "beta_emitter": 1.0 / rho,
        "beta_transport": 1.0 / cosh_minus_one,
        "warnings": warnings,
    }


register(
    Calculator(
        id="device-bjt",
        title="Bipolar transistor current gain",
        area="device",
        milestone=7,
        summary="Current gain β of a bipolar transistor with a thin base. It follows from how well "
        "the emitter injects carriers (γ) and from the share that crosses the base (α_T).",
        formula=(
            "γ = 1/(1 + (D_E·N_B·W_B)/(D_B·N_E·L_E));  α_T = 1/cosh(W_B/L_B);  α = γ·α_T;  "
            "β = α/(1 − α).  Emitter-limited gain β_γ = (D_B·N_E·L_E)/(D_E·N_B·W_B); "
            "transport-limited gain β_T = 1/(cosh(W_B/L_B) − 1) ≈ 2·L_B²/W_B²"
        ),
        limits=(
            "One-dimensional, low injection, uniform doping in emitter and base, the same nᵢ in "
            "emitter and base (no band-gap narrowing)",
            "Narrow base (W_B ≪ L_B) for the injection efficiency; long emitter (W_E ≫ L_E). For a "
            "short emitter enter its neutral width instead of L_E",
            "No recombination in the emitter-base depletion region (it lowers β at small "
            "currents), no Kirk effect or high injection (they lower β at large currents), no "
            "Early effect",
            "D_E is the minority diffusion coefficient in the emitter, D_B in the base",
            NOT_A_SIMULATION,
        ),
        sources=(
            SOURCE_SZE + ", chapter 5 (bipolar transistors)",
            "B. G. Streetman and S. K. Banerjee, Solid State Electronic Devices, 7th ed., Pearson, "
            "2015",
        ),
        inputs=(
            Input(
                "d_e",
                "Minority diffusion coefficient in the emitter D_E",
                "cm²/s",
                minimum=0.0,
                exclusive_minimum=True,
                help="Holes in the n⁺ emitter of an npn transistor, at the emitter doping.",
            ),
            Input(
                "d_b",
                "Minority diffusion coefficient in the base D_B",
                "cm²/s",
                minimum=0.0,
                exclusive_minimum=True,
                help="Electrons in the p base of an npn transistor, at the base doping.",
            ),
            Input(
                "n_e",
                "Emitter doping N_E",
                "cm⁻³",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_DOPING,
            ),
            Input(
                "n_b",
                "Base doping N_B",
                "cm⁻³",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_DOPING,
            ),
            Input("w_b", "Neutral base width W_B", "µm", minimum=0.0, exclusive_minimum=True),
            Input(
                "l_e",
                "Minority diffusion length in the emitter L_E",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="For a short (shallow) emitter enter its neutral width when it is shorter "
                "than the diffusion length.",
            ),
            Input(
                "l_b",
                "Minority diffusion length in the base L_B",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
            ),
        ),
        outputs=(
            Output("gamma", "Emitter injection efficiency γ", ""),
            Output("alpha_t", "Base transport factor α_T", ""),
            Output("alpha", "Common-base current gain α", ""),
            Output("beta", "Common-emitter current gain β", ""),
            Output("beta_emitter", "Emitter-limited gain β_γ", ""),
            Output("beta_transport", "Transport-limited gain β_T", ""),
        ),
        compute=_bjt,
        examples=(
            Example(
                title="D_E = 5, D_B = 20 cm²/s, N_E = 1e19, N_B = 1e17 cm⁻³, W_B = 0.5 µm, L_E = 1 "
                "µm, L_B = 10 µm",
                inputs={
                    "d_e": 5.0,
                    "d_b": 20.0,
                    "n_e": 1e19,
                    "n_b": 1e17,
                    "w_b": 0.5,
                    "l_e": 1.0,
                    "l_b": 10.0,
                },
                expected={
                    "gamma": 0.99875156,
                    "alpha_t": 0.99875130,
                    "alpha": 0.99750442,
                    "beta": 399.7085,
                    "beta_emitter": 800.0,
                    "beta_transport": 799.83335,
                },
                tolerance=1e-5,
                reference=(
                    "Hand calculation: ρ = 5·1e17·0.5/(20·1e19·1) = 1.25e-3, γ = 1/1.00125; "
                    "cosh(0.05) = 1.0012502604, α_T = 1/cosh; 1/α − 1 = 1.00125·1.0012502604 − 1 = "
                    "2.5018233e-3, β = 399.7085; β_T = 1/0.0012502604 = 799.83335"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-finfet-width
# ---------------------------------------------------------------------------------------------
TRI_GATE = "tri-gate (top conducts)"
DOUBLE_GATE = "double-gate (top masked)"


def _finfet(values: dict[str, Any]) -> dict[str, Any]:
    title = "FinFET effective width"
    fins = _whole(title, "Number of fins", values["fins"])
    height, width, pitch = values["fin_height"], values["fin_width"], values["fin_pitch"]
    if width >= pitch:
        raise CalculatorError(
            f"{title}: the fin width {width:g} nm is not smaller than the fin "
            f"pitch {pitch:g} nm; neighbouring fins would merge."
        )
    per_fin = 2.0 * height + (width if values["gate"] == TRI_GATE else 0.0)
    w_eff = fins * per_fin
    footprint = fins * pitch
    return {
        "w_eff": w_eff,
        "w_per_fin": per_fin,
        "footprint": footprint,
        "width_ratio": w_eff / footprint,
        "warnings": [],
    }


register(
    Calculator(
        id="device-finfet-width",
        title="FinFET effective width",
        area="device",
        milestone=7,
        summary="Gate width that a FinFET with several fins really has, and how much wider that is "
        "than a flat (planar) transistor on the same footprint.",
        formula=(
            "tri-gate: W_eff = n_fins·(2·H_fin + W_fin);  double-gate (top masked): "
            "W_eff = n_fins·2·H_fin;  footprint = n_fins·fin pitch;  width ratio = W_eff/footprint"
        ),
        limits=(
            "Geometry only: rectangular fins, the gate perimeter counts fully, corner rounding "
            "ignored",
            "The width ratio equals the drive gain per footprint only if the current per unit "
            "width is the same on side walls and top (mobility depends on the side-wall "
            "orientation)",
            "Nothing electrical is calculated: threshold, switching slope and corner effects need "
            "a device simulation",
        ),
        sources=(
            "D. Hisamoto et al., FinFET - a self-aligned double-gate MOSFET scalable to 20 nm, "
            "IEEE Trans. Electron Devices 47(12), 2320-2325, 2000",
            "J.-P. Colinge (ed.), FinFETs and Other Multi-Gate Transistors, Springer, 2008",
            "Gate perimeter geometry",
        ),
        inputs=(
            Input("fins", "Number of fins n_fins", "", minimum=1.0, help="A whole number."),
            Input("fin_height", "Fin height H_fin", "nm", minimum=0.0, exclusive_minimum=True),
            Input("fin_width", "Fin width W_fin", "nm", minimum=0.0, exclusive_minimum=True),
            Input(
                "fin_pitch",
                "Fin pitch",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                help="Centre-to-centre distance of neighbouring fins.",
            ),
            Input(
                "gate",
                "Gate type",
                kind="choice",
                choices=(TRI_GATE, DOUBLE_GATE),
                help="Tri-gate: the channel also forms on the fin top. Double-gate: a hard mask on "
                "the fin top keeps it off.",
            ),
        ),
        outputs=(
            Output("w_eff", "Effective width W_eff", "nm"),
            Output("w_per_fin", "Effective width per fin", "nm"),
            Output("footprint", "Footprint width n_fins·pitch", "nm"),
            Output("width_ratio", "W_eff / footprint", ""),
        ),
        compute=_finfet,
        examples=(
            Example(
                title="3 fins, H = 42 nm, W = 8 nm, pitch 48 nm, tri-gate",
                inputs={
                    "fins": 3,
                    "fin_height": 42.0,
                    "fin_width": 8.0,
                    "fin_pitch": 48.0,
                    "gate": TRI_GATE,
                },
                expected={
                    "w_eff": 276.0,
                    "w_per_fin": 92.0,
                    "footprint": 144.0,
                    "width_ratio": 1.9166667,
                },
                tolerance=1e-6,
                reference="Hand calculation: 3·(2·42 + 8) = 276 nm; 3·48 = 144 nm; 276/144 = "
                "1.9166667",
            ),
            Example(
                title="Same fins, double-gate",
                inputs={
                    "fins": 3,
                    "fin_height": 42.0,
                    "fin_width": 8.0,
                    "fin_pitch": 48.0,
                    "gate": DOUBLE_GATE,
                },
                expected={"w_eff": 252.0, "width_ratio": 1.75},
                tolerance=1e-6,
                reference="Hand calculation: 3·2·42 = 252 nm; 252/144 = 1.75",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# device-nanowire-depletion
# ---------------------------------------------------------------------------------------------
def depletion_function(area_ratio: float) -> float:
    """Φ(a) = 1 − a + a·ln a = φs/φ_pinch for a = (r_d/R)² in [0, 1].

    Decreasing from 1 (a = 0, fully depleted) to 0 (a = 1, no depletion); dΦ/da = ln a. Near
    a = 1 the series Σ_{k≥1} d^(k+1)/(k(k+1)), d = 1 − a, avoids cancellation."""
    a = float(area_ratio)
    if a <= 0.0:
        return 1.0
    if a >= 1.0:
        return 0.0
    delta = 1.0 - a
    if delta < 0.1:
        total = 0.0
        power = delta * delta
        for k in range(1, 80):
            term = power / (k * (k + 1))
            total += term
            power *= delta
            if term < 1e-18 * total:
                break
        return total
    return 1.0 - a + a * math.log(a)


def area_ratio_from_potential(
    potential_ratio: float, tolerance: float = BISECTION_TOLERANCE
) -> tuple[float, int]:
    """Solve Φ(a) = φs/φ_pinch for a by bisection. Returns (a, iterations); a = 0 when the wire
    is fully depleted (ratio ≥ 1)."""
    if potential_ratio >= 1.0:
        return 0.0, 0
    if potential_ratio <= 0.0:
        return 1.0, 0
    low, high = 0.0, 1.0  # Φ(low) = 1 > target > Φ(high) = 0, Φ decreasing
    iterations = 0
    while high - low > tolerance and iterations < 200:
        middle = 0.5 * (low + high)
        if depletion_function(middle) > potential_ratio:
            low = middle
        else:
            high = middle
        iterations += 1
    return 0.5 * (low + high), iterations


def pinch_off_potential(radius: float, doping: float, eps: float) -> float:
    """φ_pinch = q·N·R²/(4·εs): the surface potential that depletes the wire to its axis (SI)."""
    return Q * doping * radius * radius / (4.0 * eps)


def _nanowire(values: dict[str, Any]) -> dict[str, Any]:
    title = "Nanowire surface depletion"
    radius = values["radius"] * NM
    doping = values["doping"] * PER_CM3
    eps = values["eps_r"] * EPS0
    phi_s = values["surface_potential"]
    temperature = values.get("temperature")
    warnings: list[str] = []
    notes: dict[str, str] = {}
    pinch = pinch_off_potential(radius, doping, eps)
    ratio = phi_s / pinch
    a, iterations = area_ratio_from_potential(ratio)
    core = radius * math.sqrt(a)
    critical = math.sqrt(4.0 * eps * phi_s / (Q * doping))
    if a == 0.0:
        warnings.append(
            f"Fully depleted: φs ≥ φ_pinch = {pinch:.4g} V (radius below the critical "
            f"radius {critical / NM:.4g} nm). In the depletion approximation no "
            "conducting core is left; in reality a small carrier density remains."
        )
    if 2.0 * radius < 10.0 * NM:
        warnings.append(
            "Diameter below 10 nm: quantum effects (not included) change the number of carriers."
        )
    result: dict[str, Any] = {
        "pinch_off": pinch,
        "area_ratio": a,
        "core_radius": core / NM,
        "depletion_depth": (radius - core) / NM,
        "critical_radius": critical / NM,
        "conductance": None,
        "debye_length": None,
    }
    if temperature is not None:
        vt = thermal_voltage(temperature)
        debye = math.sqrt(eps * vt / (Q * doping))
        result["debye_length"] = debye / NM
        if phi_s < 3.0 * vt:
            warnings.append(
                "φs is less than 3 kT/q: the depletion edge is not sharp and the "
                "depletion approximation is rough."
            )
        if 0.0 < core < 3.0 * debye:
            warnings.append(
                "The conducting core is less than 3 Debye lengths wide: the depletion "
                "approximation is rough. A numerical (Poisson-Boltzmann) solution would be "
                "needed to know the error."
            )
    else:
        notes["debye_length"] = "enter the temperature to get the Debye length"
        warnings.append(
            "Temperature not entered: the kT/q and Debye-length checks of the "
            "depletion approximation were skipped."
        )
    if _both_or_neither(
        title, values, ("mobility", "Electron mobility µ"), ("length", "Wire length L")
    ):
        sigma = Q * values["mobility"] * CM2 * doping
        result["conductance"] = sigma * math.pi * core * core / (values["length"] * UM) * 1e6
    else:
        notes["conductance"] = "enter mobility and length to get the conductance"
    potential_points = []
    for phi in _grid(0.0, pinch):
        potential_points.append((phi, area_ratio_from_potential(phi / pinch)[0]))
    radius_points = []
    for r in _grid(0.0, 2.0 * radius):
        if r == 0.0:
            radius_points.append((0.0, 0.0))
            continue
        radius_points.append(
            (r / NM, area_ratio_from_potential(phi_s / pinch_off_potential(r, doping, eps))[0])
        )
    result["series"] = [
        _series(
            "Conducting fraction vs surface potential",
            "Surface potential φs",
            "V",
            "(r_d/R)²",
            "",
            potential_points,
        ),
        _series("Conducting fraction vs radius", "Radius R", "nm", "(r_d/R)²", "", radius_points),
    ]
    result["table"] = {
        "columns": ["Quantity", "Value"],
        "rows": [
            ["Bisection iterations", iterations],
            [
                "Residual |Φ(a) − φs/φ_pinch|",
                abs(depletion_function(a) - ratio) if a > 0.0 else 0.0,
            ],
        ],
    }
    result["warnings"] = warnings
    result["notes"] = notes
    return result


register(
    Calculator(
        id="device-nanowire-depletion",
        title="Nanowire surface depletion",
        area="device",
        milestone=7,
        summary="A charged surface pushes the carriers out of the outer shell of a doped round "
        "nanowire (depletion). Gives the depth of this shell, the conducting core that is left, "
        "and the remaining share of the conductance.",
        formula=(
            "Poisson in a cylinder, depleted shell r_d < r < R:  φs = q·N/(4εs)·(R² − r_d² + "
            "2·r_d²·ln(r_d/R)), i.e. φs/φ_pinch = 1 − a + a·ln a with a = (r_d/R)², φ_pinch = "
            "q·N·R²/(4εs);  solved for a by bisection;  conductance ratio G/G0 = a;  critical "
            "radius R_c = √(4εs·φs/(q·N)) (fully depleted for R ≤ R_c);  G = q·µ·N·π·r_d²/L"
        ),
        limits=(
            "Depletion approximation: a sharp edge between a fully depleted shell and a neutral "
            "core; needs φs well above kT/q and a core several Debye lengths wide",
            "Uniform doping, full ionisation, no minority carriers (no inversion at the surface), "
            "constant mobility in the core",
            "φs is an ASSUMED input: it depends on surface states and passivation, which are not "
            "modelled",
            "Diameter of at least about 10 nm: in thinner wires quantum effects change the number "
            "of carriers",
            NOT_A_SIMULATION,
        ),
        sources=(
            "Derived here from Poisson's equation in cylindrical coordinates with the depletion "
            "approximation (field zero at r_d)",
            "Bisection: bracket [0, 1], stopped at a width of 1e-15 in a",
            SOURCE_CONSTANTS,
        ),
        inputs=(
            Input("radius", "Wire radius R", "nm", minimum=0.0, exclusive_minimum=True),
            Input(
                "doping",
                "Doping N",
                "cm⁻³",
                minimum=0.0,
                exclusive_minimum=True,
                help="Uniform ionised doping of the wire.",
                usual=USUAL_DOPING,
            ),
            EPS_S_INPUT,
            Input(
                "surface_potential",
                "Surface potential barrier φs",
                "V",
                minimum=0.0,
                exclusive_minimum=True,
                help="Band bending at the surface (an assumed value: it depends on surface states "
                "and passivation). State where it comes from.",
            ),
            Input(
                "temperature",
                "Temperature T",
                "K",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional: used only for the Debye length and the kT/q validity checks.",
            ),
            Input(
                "mobility",
                "Electron mobility µ (in the core)",
                "cm²/(V·s)",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional, with the length: gives the conductance of the wire.",
            ),
            Input(
                "length",
                "Wire length L",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional, with the mobility: gives the conductance of the wire.",
            ),
        ),
        outputs=(
            Output("pinch_off", "Pinch-off potential φ_pinch = qNR²/(4εs)", "V"),
            Output("area_ratio", "Conductance ratio G/G0 = (r_d/R)²", ""),
            Output("core_radius", "Conducting core radius r_d", "nm"),
            Output("depletion_depth", "Depletion depth R − r_d", "nm"),
            Output("critical_radius", "Critical (fully depleted) radius R_c", "nm"),
            Output("conductance", "Conductance G", "µS"),
            Output("debye_length", "Debye length L_D", "nm"),
        ),
        compute=_nanowire,
        examples=(
            Example(
                title="R = 50 nm, N = 1e18 cm⁻³, εr = 11.7, φs = (1 − 2/e)·φ_pinch, µ = 100 "
                "cm²/Vs, L = 1 µm (exact answer a = 1/e)",
                inputs={
                    "radius": 50.0,
                    "doping": 1e18,
                    "eps_r": 11.7,
                    "surface_potential": 0.2554207742,
                    "temperature": 300.0,
                    "mobility": 100.0,
                    "length": 1.0,
                },
                expected={
                    "pinch_off": 0.96662009,
                    "area_ratio": 0.36787944,
                    "core_radius": 30.326533,
                    "depletion_depth": 19.673467,
                    "critical_radius": 25.702194,
                    "conductance": 4.6291984,
                    "debye_length": 4.0884545,
                },
                tolerance=1e-6,
                reference=(
                    "Hand calculation: φ_pinch = 1.602176634e-19·1e24·(50e-9)²/(4·11.7·"
                    "8.8541878128e-12) = 4.005442e-10/4.143760e-10 = 0.96662009 V; φs chosen as "
                    "(1 − 2/e)·φ_pinch = 0.2554207742 V, and Φ(1/e) = 1 − 2/e, so a = 1/e = "
                    "0.36787944; r_d = 50·e^(−1/2) = 30.326533 nm; R_c = 50·√(1 − 2/e) = "
                    "25.702194 nm; G = 1.602177e3 S/m·π·a·R²/1 µm = 4.6291984 µS; "
                    "L_D = √(εs·kT/q/(q·N)) = 4.0884545 nm at 300 K"
                ),
            ),
            Example(
                title="R = 50 nm, N = 1e18 cm⁻³, εr = 11.7, φs = 0.5 V",
                inputs={
                    "radius": 50.0,
                    "doping": 1e18,
                    "eps_r": 11.7,
                    "surface_potential": 0.5,
                    "temperature": 300.0,
                },
                expected={
                    "area_ratio": 0.1765611,
                    "core_radius": 21.00959,
                    "critical_radius": 35.96061,
                },
                tolerance=1e-5,
                reference=(
                    "Hand calculation: φs/φ_pinch = 0.5/0.96662009 = 0.5172663; Newton by hand on "
                    "1 − a + a·ln a = 0.5172663 from a = 0.175 (Φ = 0.5199804): a = 0.1765572, "
                    "then 0.1765611; r_d = 50·√a; R_c = 50·√0.5172663"
                ),
            ),
        ),
    )
)
