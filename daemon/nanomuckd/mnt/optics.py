"""Light and thin-film optics: calculators that use formulas (no simulation).

Every number carries the label ``formula``:

* thin-film stack at normal incidence by the transfer-matrix (characteristic-matrix) method of
  Born & Wolf and Macleod: R, T and absorptance against wavelength;
* quarter-wave anti-reflection coating design;
* dielectric slab waveguide, TE modes, symmetric or asymmetric: dispersion equation solved per
  mode by bisection, number of modes, effective indices;
* all-pass ring resonator: FSR, finesse, Q, extinction, transmission around one resonance;
* grating coupler: first-order phase matching, solved for the angle or the period;
* directional coupler: coupling length and power transfer from the supermode indices.

Convention of the film stack (Macleod): complex index N = n − i·k (k ≥ 0 absorbs), time factor
exp(+iωt), characteristic matrix [[cos δ, i·sin δ/η], [i·η·sin δ, cos δ]] with δ = 2π·N·d/λ and
η = N (admittance in units of the free-space admittance, normal incidence). The first table row
is the layer next to the incident medium.

Not in this module: oblique incidence and s/p polarisation in the film stack, TM
modes and channel (2D) waveguides (need a mode solver), wavelength dispersion of the materials
(each calculation uses constant n and k), and photonic layout with foundry design rules.

Pure Python standard library (math, cmath); no third-party dependency.
"""

from __future__ import annotations

import cmath
import math
from typing import Any

from nanomuckd.mnt.registry import (
    Calculator,
    CalculatorError,
    Example,
    Input,
    MissingInputs,
    Output,
    Usual,
    register,
)

MAX_POINTS = 400
MAX_LAYERS = 1000  # film stack: 1000 layers on 400 points take about half a second
MAX_LAYER_ATTENUATION = 300.0  # 2π·k·d/λ of one layer; e^-300 transmission is "opaque"
MAX_TABLE_MODES = 100
SLAB_TOLERANCE = 1e-14  # bisection bracket width in n_eff
SERIES_THICKNESS_POINTS = 81
SERIES_MODE_LIMIT = 8
BARELY_GUIDED = 1e-11  # n_eff this close to the cladding index is lost in floating-point rounding
RING_WINDOW = 60.0  # the ring curve shows at most this many widths on each side of the dip
COUPLER_WINDOW = 20.0  # the coupler curve shows at most this many coupling lengths

SOURCE_MACLEOD = "H. A. Macleod, Thin-Film Optical Filters, 4th ed., CRC Press, 2010"
SOURCE_BORN_WOLF = (
    "M. Born and E. Wolf, Principles of Optics, 7th ed., Cambridge University Press, "
    "1999, section 1.6 (wave propagation in a stratified medium)"
)
SOURCE_OKAMOTO = "K. Okamoto, Fundamentals of Optical Waveguides, 2nd ed., Academic Press, 2006"
SOURCE_BOGAERTS = (
    "W. Bogaerts et al., Silicon microring resonators, Laser & Photonics Reviews 6(1), 47-73, 2012"
)
# Ultraviolet to far infrared; and nothing is thinner than an atom.
USUAL_WAVELENGTH = Usual(100.0, 20_000.0)
USUAL_THICKNESS = Usual(0.3)
NO_LAYOUT = "This is a formula: it draws no layout and checks no design rules of a foundry"


def _grid(start: float, stop: float, points: int) -> list[float]:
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
    **shown: Any,
) -> dict[str, Any]:
    """``shown`` is for the picture: ``percent`` (the shares 0 to 1 are shown as percent), ``panel``
    (another one is another picture), ``lines`` [{y, name}] to compare with, ``mark`` {x, name}."""
    return {
        **shown,
        "name": name,
        "xLabel": x_label,
        "xUnit": x_unit,
        "yLabel": y_label,
        "yUnit": y_unit,
        "points": [[float(x), float(y)] for x, y in points],
    }


# ---------------------------------------------------------------------------------------------
# optics-film-stack
# ---------------------------------------------------------------------------------------------
def stack_response(
    layers: list[tuple[float, float, float]],
    n_incident: float,
    n_substrate: float,
    k_substrate: float,
    wavelength_nm: float,
) -> tuple[float, float, float]:
    """Reflectance, transmittance (power into the substrate) and absorptance of a thin-film stack
    at normal incidence. ``layers`` are (n, k, thickness in nm), first row next to the incident
    medium. Characteristic-matrix method (Macleod, chapter 2; Born & Wolf, section 1.6):

        [B, C]ᵀ = M_1 · M_2 · … · M_q · [1, η_s]ᵀ,  r = (η0·B − C)/(η0·B + C),
        R = |r|²,  T = 4·η0·Re(η_s)/|η0·B + C|²,  A = 1 − R − T.

    A is the part lost inside the layers; it is exactly 0 when no layer absorbs (k = 0).
    [B, C] is rescaled after every layer (the scale is tracked as a logarithm) so that strongly
    absorbing stacks do not overflow."""
    eta0 = n_incident
    eta_s = complex(n_substrate, -k_substrate)
    b, c = 1.0 + 0.0j, eta_s
    log_scale = 0.0
    for n, k, thickness in reversed(layers):
        eta = complex(n, -k)
        delta = 2.0 * math.pi * eta * thickness / wavelength_nm
        if -delta.imag > MAX_LAYER_ATTENUATION:
            raise CalculatorError(
                f"Thin-film stack: the layer n = {n:g}, k = {k:g}, d = {thickness:g} nm absorbs "
                f"essentially everything at {wavelength_nm:g} nm (2π·k·d/λ > "
                f"{MAX_LAYER_ATTENUATION:g}); treat it as opaque or make it thinner."
            )
        cos_d, sin_d = cmath.cos(delta), cmath.sin(delta)
        b, c = cos_d * b + 1j * sin_d * c / eta, 1j * eta * sin_d * b + cos_d * c
        scale = max(abs(b), abs(c))
        b, c = b / scale, c / scale
        log_scale += math.log(scale)
    total = eta0 * b + c
    r = (eta0 * b - c) / total
    reflectance = abs(r) ** 2
    transmittance = math.exp(
        math.log(4.0 * eta0 * eta_s.real) - 2.0 * (math.log(abs(total)) + log_scale)
    )
    if all(k == 0.0 for _, k, _ in layers):
        return reflectance, transmittance, 0.0  # 1 − R − T would only show rounding noise
    return reflectance, transmittance, max(0.0, 1.0 - reflectance - transmittance)


def _check_layers(layers: list[tuple[float, ...]]) -> list[tuple[float, float, float]]:
    if len(layers) > MAX_LAYERS:
        raise CalculatorError(
            f"Thin-film stack: {len(layers)} layers entered; the calculation takes at most "
            f"{MAX_LAYERS} layers."
        )
    checked = []
    for index, row in enumerate(layers, start=1):
        n, k, thickness = row[0], row[1], row[2]
        if n <= 0.0:
            raise CalculatorError(
                f"Thin-film stack: layer {index} has n = {n:g}; n must be positive."
            )
        if k < 0.0:
            raise CalculatorError(
                f"Thin-film stack: layer {index} has k = {k:g}; k < 0 would be "
                "optical gain, which this passive model does not allow."
            )
        if thickness < 0.0:
            raise CalculatorError(f"Thin-film stack: layer {index} has a negative thickness.")
        checked.append((n, k, thickness))
    return checked


def _points(title: str, value: float) -> int:
    if value != math.floor(value):
        raise CalculatorError(f"{title}: the number of points must be a whole number")
    return int(value)


def _film_stack(values: dict[str, Any]) -> dict[str, Any]:
    title = "Thin-film stack"
    layers = _check_layers(values["layers"])
    n0, ns, ks = values["n_incident"], values["n_substrate"], values["k_substrate"]
    start, stop = values["wavelength_start"], values["wavelength_stop"]
    if start >= stop:
        raise CalculatorError(f"{title}: the start wavelength must be below the stop wavelength.")
    points = _points(title, values["points"])
    target = values["target_wavelength"]
    warnings: list[str] = []
    if not layers:
        warnings.append("No layers: the result is the bare substrate.")
    if any(thickness > 10_000.0 for _, _, thickness in layers):
        warnings.append(
            "A layer is thicker than 10 µm: in real measurements the light has "
            "a small range of wavelengths, and the fringes of such layers often average "
            "out; this model keeps them all (full coherence)."
        )
    optical_thickness = math.fsum(n * thickness for n, _, thickness in layers)
    # neighbouring fringes are about λ²/(2·Σn·d) apart; a curve needs two points per fringe
    if (stop - start) / (points - 1) * 4.0 * optical_thickness > start * start:
        warnings.append(
            "The sweep has too few points for this thick stack: its fringes are closer together "
            "than two points. Use more points or a shorter wavelength range; the lowest and "
            "highest R of the sweep may be missed."
        )
    r_t, t_t, a_t = stack_response(layers, n0, ns, ks, target)
    r_pts, t_pts, a_pts = [], [], []
    for wavelength in _grid(start, stop, points):
        r, t, a = stack_response(layers, n0, ns, ks, wavelength)
        r_pts.append((wavelength, r))
        t_pts.append((wavelength, t))
        a_pts.append((wavelength, a))
    best_min = min(r_pts, key=lambda item: item[1])
    best_max = max(r_pts, key=lambda item: item[1])
    axes = ("Wavelength", "nm", "Share of the light", "")
    mark = {"x": target, "name": "target wavelength"}
    # A few percent of reflection are a flat line beside 96 percent of transmission: two pictures.
    reflected = _series("Reflectance", *axes, r_pts, percent=True, panel="R", mark=mark)
    if layers:
        bare = stack_response([], n0, ns, ks, target)[0]  # the same at every wavelength
        reflected["lines"] = [{"y": bare, "name": "bare substrate"}]
    series = [
        reflected,
        _series("Transmittance", *axes, t_pts, percent=True, panel="T", mark=mark),
    ]
    if ks > 0.0 or any(k > 0.0 for _, k, _ in layers):
        series.append(_series("Absorptance", *axes, a_pts, percent=True, panel="T"))
    return {
        "reflectance": r_t,
        "transmittance": t_t,
        "absorptance": a_t,
        "r_min": best_min[1],
        "r_min_wavelength": best_min[0],
        "r_max": best_max[1],
        "r_max_wavelength": best_max[0],
        "warnings": warnings,
        "series": series,
    }


LAYERS_INPUT = Input(
    "layers",
    "Layers (first row next to the incident medium)",
    kind="table",
    columns=("n", "k", "thickness"),
    column_units=("", "", "nm"),
    column_usual=(None, None, USUAL_THICKNESS),
    min_rows=0,
    help="One row per layer: refractive index n, extinction coefficient k (0 for a transparent "
    "layer), physical thickness in nm. Values for the wavelength range of interest, with their "
    "source (n and k are taken as constant over the sweep). An empty table is the bare "
    "substrate. A process lists its films the other way round, the first film on the wafer first.",
)
N0_INPUT = Input(
    "n_incident",
    "Index of the incident medium n0",
    "",
    minimum=0.0,
    exclusive_minimum=True,
    help="Real refractive index of the (transparent) medium the light comes from, e.g. "
    "air or an immersion liquid.",
)
NS_INPUT = Input(
    "n_substrate",
    "Substrate index n_s",
    "",
    minimum=0.0,
    exclusive_minimum=True,
    help="Refractive index of the substrate (taken as semi-infinite).",
)

_BRAGG_ROWS = [[2.3, 0.0, 75.0], [1.38, 0.0, 125.0]] * 4

register(
    Calculator(
        id="optics-film-stack",
        title="Thin-film stack (transfer matrix)",
        area="optics",
        milestone=8,
        summary="How much light a stack of thin films on a substrate reflects (R), lets through "
        "(T) and absorbs (A) at each wavelength, for light that falls straight onto the surface.",
        formula=(
            "N = n − i·k;  δ_j = 2π·N_j·d_j/λ;  M_j = [[cos δ_j, i·sin δ_j/N_j], [i·N_j·sin δ_j, "
            "cos δ_j]];  [B, C]ᵀ = M_1·…·M_q·[1, N_s]ᵀ;  r = (n0·B − C)/(n0·B + C);  R = |r|²;  T "
            "= 4·n0·Re(N_s)/|n0·B + C|²;  A = 1 − R − T"
        ),
        limits=(
            "Normal incidence only: the light falls straight onto the surface. Tilted light is not "
            "calculated",
            "Flat, parallel and even layers; the reflections of all layers interfere perfectly "
            "(full coherence); no roughness, no mixing between the layers",
            "Semi-infinite substrate: the reflection from its back surface is not included; T is "
            "the power that enters the substrate",
            "n and k constant over the sweep (enter values for your wavelength range); the "
            "incident medium is transparent",
            NO_LAYOUT,
        ),
        sources=(SOURCE_MACLEOD + ", chapter 2 (basic theory)", SOURCE_BORN_WOLF),
        inputs=(
            N0_INPUT,
            NS_INPUT,
            Input(
                "k_substrate",
                "Substrate extinction coefficient k_s",
                "",
                minimum=0.0,
                help="0 for a transparent substrate.",
            ),
            LAYERS_INPUT,
            Input(
                "wavelength_start",
                "Sweep start wavelength",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
            Input(
                "wavelength_stop",
                "Sweep stop wavelength",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
            Input(
                "points",
                "Points in the sweep",
                "",
                minimum=2.0,
                maximum=float(MAX_POINTS),
                help="A whole number from 2 to 400.",
            ),
            Input(
                "target_wavelength",
                "Wavelength for the single values",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
        ),
        outputs=(
            Output("reflectance", "Reflectance R at the target wavelength", ""),
            Output("transmittance", "Transmittance T at the target wavelength", ""),
            Output("absorptance", "Absorptance A at the target wavelength", ""),
            Output("r_min", "Lowest R in the sweep", ""),
            Output("r_min_wavelength", "Wavelength of the lowest R", "nm"),
            Output("r_max", "Highest R in the sweep", ""),
            Output("r_max_wavelength", "Wavelength of the highest R", "nm"),
        ),
        compute=_film_stack,
        examples=(
            Example(
                title="Bare substrate n_s = 1.5 in air",
                inputs={
                    "n_incident": 1.0,
                    "n_substrate": 1.5,
                    "k_substrate": 0.0,
                    "layers": [],
                    "wavelength_start": 400.0,
                    "wavelength_stop": 800.0,
                    "points": 5,
                    "target_wavelength": 600.0,
                },
                expected={"reflectance": 0.04, "transmittance": 0.96, "absorptance": 0.0},
                tolerance=1e-9,
                reference="Fresnel at normal incidence: R = ((1 − 1.5)/(1 + 1.5))² = 0.04, T = 1 − "
                "R",
            ),
            Example(
                title="Quarter-wave AR layer n = 1.5, 100 nm on n_s = 2.25, at 600 nm",
                inputs={
                    "n_incident": 1.0,
                    "n_substrate": 2.25,
                    "k_substrate": 0.0,
                    "layers": [[1.5, 0.0, 100.0]],
                    "wavelength_start": 400.0,
                    "wavelength_stop": 800.0,
                    "points": 201,
                    "target_wavelength": 600.0,
                },
                expected={"reflectance": 0.0, "transmittance": 1.0},
                tolerance=1e-9,
                reference=(
                    "Quarter-wave condition: n1 = √(1·2.25) = 1.5 and n1·d = 150 nm = 600/4, so "
                    "Y = n1²/n_s = 1 = n0 and R = 0 (Macleod, antireflection coatings)"
                ),
            ),
            Example(
                title="Bragg mirror (HL)⁴, n_H = 2.3 (75 nm), n_L = 1.38 (125 nm), on 1.52, at 690 "
                "nm",
                inputs={
                    "n_incident": 1.0,
                    "n_substrate": 1.52,
                    "k_substrate": 0.0,
                    "layers": _BRAGG_ROWS,
                    "wavelength_start": 500.0,
                    "wavelength_stop": 1000.0,
                    "points": 400,
                    "target_wavelength": 690.0,
                },
                expected={"reflectance": 0.95676046, "transmittance": 0.04323954},
                tolerance=1e-7,
                reference=(
                    "Hand calculation: each layer is λ/4 at 690 nm (2.3·75 = 1.38·125 = 172.5 nm); "
                    "with H next to the incident medium and L next to the substrate, "
                    "Y = (n_H/n_L)^(2N)·n_s = (5/3)⁸·1.52 = 90.496875; "
                    "R = ((n0·n_L^(2N) − n_s·n_H^(2N))/(n0·n_L^(2N) + n_s·n_H^(2N)))² = "
                    "((1 − Y)/(1 + Y))² = 0.95676046"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# optics-quarter-wave
# ---------------------------------------------------------------------------------------------
def _quarter_wave(values: dict[str, Any]) -> dict[str, Any]:
    n0, ns = values["n_incident"], values["n_substrate"]
    wavelength = values["design_wavelength"]
    nc = values.get("n_coating")
    ideal = math.sqrt(n0 * ns)
    result: dict[str, Any] = {
        "ideal_index": ideal,
        "ideal_thickness": wavelength / (4.0 * ideal),
        "bare_reflectance": ((n0 - ns) / (n0 + ns)) ** 2,
        "coating_thickness": None,
        "residual_reflectance": None,
        "warnings": [],
        "notes": {},
    }
    curves = [("ideal coating", ideal)]
    if nc is None:
        note = "enter the index of an available coating material"
        result["notes"] = {"coating_thickness": note, "residual_reflectance": note}
    else:
        result["coating_thickness"] = wavelength / (4.0 * nc)
        result["residual_reflectance"] = ((n0 * ns - nc * nc) / (n0 * ns + nc * nc)) ** 2
        curves.append(("available coating", nc))
    if abs(ns - n0) < 1e-12:
        result["warnings"].append(
            "The substrate index equals the incident index: there is no reflection to remove."
        )
    elif nc is not None and result["residual_reflectance"] > result["bare_reflectance"]:
        result["warnings"].append(
            f"This coating makes it worse: at λ0 it reflects more than the bare substrate. An "
            f"anti-reflection layer needs an index between {min(n0, ns):g} and {max(n0, ns):g}, "
            f"best close to {ideal:.3g}."
        )
    series = []
    for name, index in curves:
        layer = [(index, 0.0, wavelength / (4.0 * index))]
        pts = [
            (lam, stack_response(layer, n0, ns, 0.0, lam)[0])
            for lam in _grid(0.5 * wavelength, 2.0 * wavelength, 301)
        ]
        series.append(_series(name, "Wavelength", "nm", "Reflectance", "", pts, percent=True))
    series[0]["lines"] = [{"y": result["bare_reflectance"], "name": "bare substrate"}]
    series[0]["mark"] = {"x": wavelength, "name": "design wavelength"}
    result["series"] = series
    return result


register(
    Calculator(
        id="optics-quarter-wave",
        title="Quarter-wave anti-reflection coating",
        area="optics",
        milestone=8,
        summary="Best index and thickness of a single layer that cancels the reflection of a "
        "surface, and the reflection that is left with a material you can really deposit.",
        formula=(
            "n_ideal = √(n0·n_s);  d = λ0/(4·n_c);  at λ0: R = ((n0·n_s − n_c²)/(n0·n_s + "
            "n_c²))²;  bare substrate: R = ((n0 − n_s)/(n0 + n_s))²"
        ),
        limits=(
            "Normal incidence, transparent media, one homogeneous layer; zero reflectance only at "
            "the design wavelength (the curves show the bandwidth)",
            "Odd multiples of λ0/4 give the same R at λ0 but a narrower band",
            "Material dispersion is not included: n_c is taken at λ0",
            NO_LAYOUT,
        ),
        sources=(SOURCE_MACLEOD + " (antireflection coatings)", SOURCE_BORN_WOLF),
        inputs=(
            N0_INPUT,
            NS_INPUT,
            Input(
                "design_wavelength",
                "Design wavelength λ0",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
            Input(
                "n_coating",
                "Index of an available coating material n_c",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional: the index of a material you can deposit, at λ0, with its source.",
            ),
        ),
        outputs=(
            Output("ideal_index", "Ideal coating index √(n0·n_s)", ""),
            Output("ideal_thickness", "Ideal coating thickness λ0/(4·n_ideal)", "nm"),
            Output("bare_reflectance", "Reflectance of the bare substrate", ""),
            Output("coating_thickness", "Thickness of the available coating λ0/(4·n_c)", "nm"),
            Output("residual_reflectance", "Reflectance at λ0 with the available coating", ""),
        ),
        compute=_quarter_wave,
        examples=(
            Example(
                title="Glass n_s = 1.52 in air at 550 nm, coating n_c = 1.38",
                inputs={
                    "n_incident": 1.0,
                    "n_substrate": 1.52,
                    "design_wavelength": 550.0,
                    "n_coating": 1.38,
                },
                expected={
                    "ideal_index": 1.2328828,
                    "ideal_thickness": 111.52723,
                    "bare_reflectance": 0.042579994,
                    "coating_thickness": 99.637681,
                    "residual_reflectance": 0.01260079,
                },
                tolerance=1e-6,
                reference=(
                    "Hand calculation: √1.52 = 1.2328828; 550/(4·1.2328828) = 111.52723 nm; "
                    "(0.52/2.52)² = 0.042579994; 550/5.52 = 99.637681 nm; "
                    "((1.52 − 1.9044)/(1.52 + 1.9044))² = (0.3844/3.4244)² = 0.01260079"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# optics-slab-waveguide
# ---------------------------------------------------------------------------------------------
def te_dispersion_residual(
    n_eff: float,
    order: int,
    n_core: float,
    n_sub: float,
    n_cover: float,
    thickness: float,
    wavelength: float,
) -> float:
    """f(n_eff) = k0·d·κ − m·π − atan(γ_s/κ) − atan(γ_c/κ) for TE modes; κ = √(n_core² − n_eff²),
    γ = √(n_eff² − n_clad²) (in units of k0 = 2π/λ). f = 0 is the TE dispersion equation; f falls
    strictly as n_eff rises, so each mode has one root. atan2 handles κ = 0."""
    kappa = math.sqrt(max(n_core * n_core - n_eff * n_eff, 0.0))
    gamma_s = math.sqrt(max(n_eff * n_eff - n_sub * n_sub, 0.0))
    gamma_c = math.sqrt(max(n_eff * n_eff - n_cover * n_cover, 0.0))
    k0d = 2.0 * math.pi * thickness / wavelength
    return k0d * kappa - order * math.pi - math.atan2(gamma_s, kappa) - math.atan2(gamma_c, kappa)


def te_mode_count(
    n_core: float, n_sub: float, n_cover: float, thickness: float, wavelength: float
) -> int:
    """Number of guided TE modes: mode m is guided when k0·d·NA > m·π + atan(√a), with
    NA = √(n_core² − n_s²), a = (n_s² − n_c²)/(n_core² − n_s²), n_s ≥ n_c the two claddings."""
    high, low = max(n_sub, n_cover), min(n_sub, n_cover)
    na = math.sqrt(n_core * n_core - high * high)
    asym = math.atan(math.sqrt((high * high - low * low) / (n_core * n_core - high * high)))
    excess = 2.0 * math.pi * thickness / wavelength * na - asym
    return 0 if excess <= 0.0 else math.ceil(excess / math.pi)


def solve_te_mode(
    order: int,
    n_core: float,
    n_sub: float,
    n_cover: float,
    thickness: float,
    wavelength: float,
    tolerance: float = SLAB_TOLERANCE,
) -> tuple[float, float, int] | None:
    """Effective index of TE mode ``order`` by bisection on (max cladding index, n_core).
    Returns (n_eff, residual f(n_eff) in rad, iterations), or None when the mode is cut off."""
    low, high = max(n_sub, n_cover), n_core
    if te_dispersion_residual(low, order, n_core, n_sub, n_cover, thickness, wavelength) <= 0.0:
        return None
    iterations = 0
    while high - low > tolerance and iterations < 200:
        middle = 0.5 * (low + high)
        if (
            te_dispersion_residual(middle, order, n_core, n_sub, n_cover, thickness, wavelength)
            > 0.0
        ):
            low = middle
        else:
            high = middle
        iterations += 1
    n_eff = 0.5 * (low + high)
    residual = te_dispersion_residual(n_eff, order, n_core, n_sub, n_cover, thickness, wavelength)
    return n_eff, residual, iterations


def _slab(values: dict[str, Any]) -> dict[str, Any]:
    title = "Slab waveguide (TE modes)"
    n_core, n_sub = values["n_core"], values["n_substrate"]
    n_cover = values.get("n_cover")
    symmetric = n_cover is None
    if symmetric:
        n_cover = n_sub
    thickness, wavelength = values["thickness"], values["wavelength"]
    high, low = max(n_sub, n_cover), min(n_sub, n_cover)
    if n_core <= high:
        raise CalculatorError(
            f"{title}: the core index {n_core:g} must be larger than both cladding "
            f"indices (here {high:g}); otherwise nothing is guided."
        )
    warnings: list[str] = []
    notes: dict[str, str] = {}
    na = math.sqrt(n_core * n_core - high * high)
    asym = math.atan(math.sqrt((high * high - low * low) / (n_core * n_core - high * high)))
    v_half = math.pi * thickness / wavelength * na
    count = te_mode_count(n_core, n_sub, n_cover, thickness, wavelength)
    rows, neffs, worst = [], [], 0.0
    for order in range(min(count, MAX_TABLE_MODES)):
        solution = solve_te_mode(order, n_core, n_sub, n_cover, thickness, wavelength)
        if solution is None:  # rounding exactly at a cut-off
            continue
        n_eff, residual, iterations = solution
        worst = max(worst, abs(residual))
        b = (n_eff * n_eff - high * high) / (n_core * n_core - high * high)
        neffs.append(n_eff)
        rows.append([order, n_eff, b, iterations])
    if any(n_eff - high < BARELY_GUIDED for n_eff in neffs):
        warnings.append(
            "A mode is barely guided: its effective index is so close to the cladding index that "
            "n_eff, b and the residual are only rounding noise. Nearly all of the light runs in "
            "the cladding; use a thicker core or a larger index step."
        )
    if count > MAX_TABLE_MODES:
        warnings.append(f"{count} guided TE modes; the table lists the first {MAX_TABLE_MODES}.")
    if count == 0:
        warnings.append(
            "No guided TE mode: this asymmetric slab is too thin to guide even its first "
            "mode (the fundamental mode)."
        )
    result: dict[str, Any] = {
        "v_number": v_half,
        "mode_count": count,
        "neff_0": neffs[0] if neffs else None,
        "neff_1": neffs[1] if len(neffs) > 1 else None,
        "b_0": rows[0][2] if rows else None,
        "single_mode_max_thickness": (math.pi + asym) * wavelength / (2.0 * math.pi * na),
        "fundamental_cutoff_thickness": asym * wavelength / (2.0 * math.pi * na),
        "max_residual": worst,
    }
    if not neffs:
        notes["neff_0"] = "no guided mode"
        notes["b_0"] = "no guided mode"
    if len(neffs) < 2:
        notes["neff_1"] = "the first-order mode is not guided (single-mode or cut off)"
    series = []
    thicknesses = _grid(
        2.0 * thickness / SERIES_THICKNESS_POINTS, 2.0 * thickness, SERIES_THICKNESS_POINTS
    )
    top = min(te_mode_count(n_core, n_sub, n_cover, 2.0 * thickness, wavelength), SERIES_MODE_LIMIT)
    for order in range(top):
        pts = []
        for t in thicknesses:
            solution = solve_te_mode(order, n_core, n_sub, n_cover, t, wavelength)
            if solution is not None:
                pts.append((t, solution[0]))
        if pts:
            series.append(_series(f"TE{order}", "Core thickness", "nm", "n_eff", "", pts))
    result.update(
        warnings=warnings,
        notes=notes,
        series=series,
        table={"columns": ["Mode m", "n_eff", "b", "Bisection iterations"], "rows": rows},
    )
    return result


register(
    Calculator(
        id="optics-slab-waveguide",
        title="Slab waveguide (TE modes)",
        area="optics",
        milestone=8,
        summary="A flat core layer between two claddings can guide light in certain patterns "
        "(modes). Gives the number of TE modes (electric field parallel to the layers), their "
        "effective indices and the largest thickness that guides only one mode.",
        formula=(
            "TE dispersion equation: k0·d·κ = m·π + atan(γ_s/κ) + atan(γ_c/κ), κ = √(n_core² − "
            "n_eff²), γ_s,c = √(n_eff² − n_s,c²), k0 = 2π/λ; solved for n_eff by bisection per "
            "mode m;  V = (π·d/λ)·√(n_core² − n_s²) (half-thickness definition, n_s the higher "
            "cladding);  symmetric slab: mode m guided for V > m·π/2, single mode for V < π/2, TE0 "
            "always guided;  asymmetric: mode m guided for 2V > m·π + atan(√a), a = (n_s² − "
            "n_c²)/(n_core² − n_s²);  b = (n_eff² − n_s²)/(n_core² − n_s²)"
        ),
        limits=(
            "TE modes only (electric field parallel to the layers); TM modes are not calculated. "
            "The slab is infinitely wide in one direction: channel and rib waveguides need a "
            "numerical mode solver",
            "Step-index, lossless, isotropic layers; claddings semi-infinite (thin claddings leak "
            "into a substrate, which is not modelled)",
            "Indices constant at the wavelength entered (no material dispersion)",
            "n_eff is found by halving an interval down to a width of 1e-14; the error left in the "
            "equation is reported as the residual",
            NO_LAYOUT,
        ),
        sources=(
            SOURCE_OKAMOTO + ", chapter 2 (planar optical waveguides)",
            "H. Kogelnik, Theory of dielectric waveguides, in T. Tamir (ed.), Integrated Optics, "
            "Springer, 1975",
        ),
        inputs=(
            Input("n_core", "Core index n_core", "", minimum=0.0, exclusive_minimum=True),
            Input(
                "n_substrate",
                "Cladding (substrate) index n_s",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Index of the cladding below the core; for a symmetric slab, of both "
                "claddings.",
            ),
            Input(
                "n_cover",
                "Cover index n_c (asymmetric slab)",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional: index above the core. Leave empty for a symmetric slab.",
            ),
            Input(
                "thickness",
                "Core thickness d",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_THICKNESS,
            ),
            Input(
                "wavelength",
                "Free-space wavelength λ",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
        ),
        outputs=(
            Output("v_number", "V number (half-thickness definition)", ""),
            Output("mode_count", "Number of guided TE modes", ""),
            Output("neff_0", "Effective index of TE0", ""),
            Output("neff_1", "Effective index of TE1", ""),
            Output("b_0", "Normalised index b of TE0", ""),
            Output("single_mode_max_thickness", "Largest single-mode thickness", "nm"),
            Output(
                "fundamental_cutoff_thickness",
                "Cut-off thickness of TE0",
                "nm",
                help="0 for a symmetric slab: its fundamental mode has no cut-off.",
            ),
            Output("max_residual", "Largest residual of the dispersion equation", "rad"),
        ),
        compute=_slab,
        examples=(
            Example(
                title="Symmetric slab n_core = 1.5, n_clad = 1.0, λ = 1000 nm, d = λ/√10 = "
                "316.227766 nm",
                inputs={
                    "n_core": 1.5,
                    "n_substrate": 1.0,
                    "thickness": 316.227766,
                    "wavelength": 1000.0,
                },
                expected={
                    "v_number": 1.1107207,
                    "mode_count": 1.0,
                    "neff_0": 1.2747549,
                    "b_0": 0.5,
                    "single_mode_max_thickness": 447.21360,
                    "fundamental_cutoff_thickness": 0.0,
                },
                tolerance=1e-6,
                reference=(
                    "Exact by construction: NA = √(2.25 − 1) = 1.1180340, V = "
                    "π·0.3162278·1.1180340 = π√2/4 = 1.1107207; u = w = π/4 solves u·tan u = w, u² "
                    "+ w² = V², so b = w²/V² = 1/2 and n_eff = √((1.5² + 1²)/2) = √1.625 = "
                    "1.2747549; single mode up to V = π/2: d = λ/(2·NA) = 447.21360 nm"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# optics-ring-resonator
# ---------------------------------------------------------------------------------------------
def all_pass_transmission(phase: float, self_coupling: float, amplitude: float) -> float:
    """T = (a² − 2·r·a·cos φ + r²)/(1 − 2·a·r·cos φ + (r·a)²) (Bogaerts et al. 2012)."""
    r, a = self_coupling, amplitude
    cos_phi = math.cos(phase)
    return (a * a - 2.0 * r * a * cos_phi + r * r) / (1.0 - 2.0 * a * r * cos_phi + (r * a) ** 2)


def _ring(values: dict[str, Any]) -> dict[str, Any]:
    title = "Ring resonator (all-pass)"
    length_nm = values["length"] * 1e3
    n_eff, n_g = values["n_eff"], values["n_group"]
    loss_db_cm = values["loss"]
    kappa2 = values["coupling"]
    wavelength = values["wavelength"]
    warnings: list[str] = []
    notes: dict[str, str] = {}
    amplitude = 10.0 ** (-loss_db_cm * values["length"] * 1e-4 / 20.0)  # length µm -> cm
    r = math.sqrt(1.0 - kappa2)
    ra = r * amplitude
    if ra >= 1.0:
        raise CalculatorError(
            f"{title}: a lossless ring without coupling (loss 0 and κ² = 0) has no "
            "defined resonance width or dip; enter a loss or a coupling."
        )
    if ra < 1e-12:
        raise CalculatorError(
            f"{title}: no light is left after one round trip (full coupling κ² = 1 or an extreme "
            "loss), so there is no resonance. Use a smaller κ² or a smaller loss."
        )
    round_trips = n_eff * length_nm / wavelength  # wavelengths that fit into one round trip
    if round_trips > 1e12:
        raise CalculatorError(
            f"{title}: the ring is {round_trips:.3g} wavelengths long; check the units of the "
            "length (µm) and of the wavelength (nm)."
        )
    order = round(round_trips)
    if order < 1:
        raise CalculatorError(
            f"{title}: the ring is shorter than one wavelength in the guide "
            "(n_eff·L < λ/2); no resonance order exists."
        )
    # n_eff changes with the wavelength: n_g = n_eff − λ·dn_eff/dλ gives, close to λ0,
    # n_eff(λ) = n_g + (n_eff − n_g)·λ/λ0. The resonance solves n_eff(λ)·L = m·λ.
    divisor = order + (n_g - n_eff) * length_nm / wavelength
    if divisor <= 0.0:
        raise CalculatorError(
            f"{title}: with this small group index there is no resonance near {wavelength:g} nm; "
            "check n_g (for most waveguides it is larger than n_eff)."
        )
    resonance = n_g * length_nm / divisor
    fsr = resonance * resonance / (n_g * length_nm)
    finesse = math.pi * math.sqrt(ra) / (1.0 - ra)
    fwhm: float | None = fsr / finesse
    if finesse < 0.5 * math.pi:  # sin(φ/2) = (1 − ra)/(2·√(ra)) has no solution
        fwhm = None
        notes["fwhm"] = "the resonances overlap: the dip never rises to half its depth"
        notes["q_loaded"] = notes["fwhm"]
    t_min = ((r - amplitude) / (1.0 - ra)) ** 2
    result: dict[str, Any] = {
        "resonance_wavelength": resonance,
        "resonance_order": order,
        "fsr": fsr,
        "fwhm": fwhm,
        "finesse": finesse,
        "q_loaded": None if fwhm is None else resonance / fwhm,
        "q_intrinsic": None,
        "t_min": t_min,
        "extinction_db": None,
        "amplitude": amplitude,
        "self_coupling": r,
    }
    if loss_db_cm > 0.0:
        alpha_per_nm = loss_db_cm * math.log(10.0) / 10.0 * 1e-7  # dB/cm -> 1/cm -> 1/nm (power)
        result["q_intrinsic"] = 2.0 * math.pi * n_g / (resonance * alpha_per_nm)
    else:
        notes["q_intrinsic"] = "no propagation loss: the intrinsic Q is infinite"
    if t_min > 1e-15:
        result["extinction_db"] = -10.0 * math.log10(t_min)
    else:
        notes["extinction_db"] = "critical coupling: the dip reaches zero (infinite extinction)"
    if abs(r - amplitude) <= 1e-9:
        regime = "critically coupled (r = a)"
    elif r < amplitude:
        regime = "over-coupled (r < a: coupling exceeds the round-trip loss)"
    else:
        regime = "under-coupled (r > a: round-trip loss exceeds the coupling)"
    if finesse < 10.0:
        warnings.append(
            "Finesse below 10: the formula for the width is only approximate; read the "
            "width from the transmission curve."
        )
    pts = []
    span = min(0.5, RING_WINDOW / finesse) * fsr  # a sharp dip would fall between the points
    for lam in _grid(resonance - span, resonance + span, MAX_POINTS - 1):
        phase = 2.0 * math.pi * order - 2.0 * math.pi * n_g * length_nm * (lam - resonance) / (
            resonance * resonance
        )
        pts.append((lam, all_pass_transmission(phase, r, amplitude)))
    result.update(
        warnings=warnings,
        notes=notes,
        series=[_series("Through-port transmission", "Wavelength", "nm", "T", "", pts)],
        table={"columns": ["Quantity", "Value"], "rows": [["Coupling regime", regime]]},
    )
    return result


register(
    Calculator(
        id="optics-ring-resonator",
        title="Ring resonator (all-pass)",
        area="optics",
        milestone=8,
        summary="A ring next to one straight waveguide takes light out at its resonance "
        "wavelengths. Gives the resonance closest to your wavelength, the distance to the next one "
        "(free spectral range, FSR), the width (FWHM) and depth (extinction) of the dip, and the "
        "quality factor Q.",
        formula=(
            "a = 10^(−α_dB·L/20) (round-trip amplitude), r = √(1 − κ²);  φ = 2π·n_eff·L/λ, "
            "resonance at φ = 2π·m, m = n_eff·L/λ0 rounded;  λ_res = n_g·L/(m + (n_g − "
            "n_eff)·L/λ0);  T = (a² − 2ra·cos φ + r²)/(1 − 2ar·cos φ + (ra)²);  FSR = λ²/(n_g·L);  "
            "FWHM = (1 − ra)·λ²/(π·n_g·L·√(ra));  F = FSR/FWHM = π√(ra)/(1 − ra);  Q_L = λ/FWHM;  "
            "Q_i = 2π·n_g/(λ·α), α the power loss in 1/m;  T_min = (r − a)²/(1 − ra)²;  curve: "
            "φ(λ) ≈ 2π·m − 2π·n_g·L·(λ − λ_res)/λ_res²"
        ),
        limits=(
            "One ring, one bus (all-pass), single mode, lossless coupler; no back-scattering "
            "(split resonances are not modelled)",
            "n_eff and n_g are the values at the wavelength entered (λ0); between λ0 and the "
            "resonance n_eff is taken as a straight line with the slope that n_g stands for "
            "(n_g = n_eff − λ·dn_eff/dλ)",
            "The resonance position is very sensitive: an error of 0.001 in n_eff moves it by "
            "about 0.4 nm at 1550 nm (n_g = 4). Real rings are measured, then tuned",
            "a, r and n_g are taken as constant over the plotted range",
            "The FWHM and finesse formulas are the high-finesse (Lorentzian) approximations",
            NO_LAYOUT,
        ),
        sources=(
            SOURCE_BOGAERTS,
            "A. Yariv, Universal relations for coupling of optical power between microresonators "
            "and dielectric waveguides, Electronics Letters 36(4), 321-322, 2000",
        ),
        inputs=(
            Input(
                "length",
                "Round-trip length L",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="Circumference of the ring (2πR for a circle, plus straight sections for a "
                "racetrack).",
            ),
            Input(
                "n_eff",
                "Effective index n_eff",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Effective index of the ring mode at the wavelength (from a mode solver).",
            ),
            Input(
                "n_group",
                "Group index n_g",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Group index of the ring mode (from a mode solver or a measured FSR).",
            ),
            Input(
                "loss",
                "Propagation loss",
                "dB/cm",
                minimum=0.0,
                help="Power loss of the ring waveguide including bend loss.",
            ),
            Input(
                "coupling",
                "Power coupling to the bus κ²",
                "",
                minimum=0.0,
                maximum=1.0,
                help="Fraction of the power coupled across per pass (0 to 1).",
            ),
            Input(
                "wavelength",
                "Wavelength of interest λ",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                help="The resonance closest to this wavelength is analysed.",
                usual=USUAL_WAVELENGTH,
            ),
        ),
        outputs=(
            Output("resonance_wavelength", "Resonance wavelength λ_res", "nm"),
            Output("resonance_order", "Resonance order m", ""),
            Output("fsr", "Free spectral range FSR", "nm"),
            Output("fwhm", "Resonance width FWHM", "nm"),
            Output("finesse", "Finesse F", ""),
            Output("q_loaded", "Loaded Q", ""),
            Output("q_intrinsic", "Intrinsic Q", ""),
            Output("t_min", "Transmission on resonance T_min", ""),
            Output("extinction_db", "Extinction ratio", "dB"),
            Output("amplitude", "Round-trip amplitude transmission a", ""),
            Output("self_coupling", "Self-coupling r", ""),
        ),
        compute=_ring,
        examples=(
            Example(
                title="L = 100 µm, n_eff = 2.4, n_g = 4.2, 3 dB/cm, κ² = 0.05, near 1550 nm",
                inputs={
                    "length": 100.0,
                    "n_eff": 2.4,
                    "n_group": 4.2,
                    "loss": 3.0,
                    "coupling": 0.05,
                    "wavelength": 1550.0,
                },
                expected={
                    "resonance_wavelength": 1549.0779,
                    "resonance_order": 155.0,
                    "fsr": 5.7134344,
                    "finesse": 107.95275,
                    "fwhm": 0.052925323,
                    "q_loaded": 29269.13,
                    "q_intrinsic": 246614.7,
                    "t_min": 0.5815787,
                    "extinction_db": 2.353915,
                    "amplitude": 0.99655208,
                    "self_coupling": 0.97467943,
                },
                tolerance=1e-5,
                reference=(
                    "Hand calculation: a = 10^(−0.0015) = 0.99655208, r = √0.95 = 0.97467943, "
                    "ra = 0.97131882; m = round(240000/1550) = 155, "
                    "λ_res = 420000/(155 + 1.8·100000/1550) = 1549.0779 nm; "
                    "FSR = 1549.0779²/(4.2·1e5) = 5.7134344 nm; F = π·√0.97131882/0.02868118 = "
                    "107.95275; FWHM = FSR/F; Q_L = λ_res/FWHM = 29269.13; α = 69.077553 /m, "
                    "Q_i = 2π·4.2/(1.5490779e-6·69.077553) = 246614.7; "
                    "T_min = (0.02187265/0.02868118)² = 0.5815787, 2.353915 dB"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# optics-grating-coupler
# ---------------------------------------------------------------------------------------------
SOLVE_ANGLE = "angle (period given)"
SOLVE_PERIOD = "period (angle given)"


def _grating(values: dict[str, Any]) -> dict[str, Any]:
    title = "Grating coupler (first order)"
    wavelength, n_eff, n_clad = values["wavelength"], values["n_eff"], values["n_clad"]
    if n_eff <= n_clad:
        raise CalculatorError(
            f"{title}: n_eff = {n_eff:g} must be larger than the cladding index "
            f"{n_clad:g}; otherwise the mode is not guided."
        )
    warnings: list[str] = []
    notes: dict[str, str] = {}
    if values["solve_for"] == SOLVE_ANGLE:
        period = values.get("period")
        if period is None:
            raise MissingInputs(title, ["period"], ["Grating period Λ"])
        sine = (n_eff - wavelength / period) / n_clad
        if abs(sine) > 1.0:
            raise CalculatorError(
                f"{title}: no first-order beam leaves into the cladding with this "
                f"period: sin θ would be {sine:.4g}. The period must lie between "
                f"{wavelength / (n_eff + n_clad):.4g} and "
                f"{wavelength / (n_eff - n_clad):.4g} nm."
            )
        angle = math.degrees(math.asin(sine))
    else:
        angle = values.get("angle")
        if angle is None:
            raise MissingInputs(title, ["angle"], ["Emission angle θ"])
        sine = math.sin(math.radians(angle))
        period = wavelength / (n_eff - n_clad * sine)
    result: dict[str, Any] = {"angle": angle, "period": period, "angle_outside": None}
    outside = n_clad * sine
    if abs(outside) <= 1.0:
        result["angle_outside"] = math.degrees(math.asin(outside))
    else:
        notes["angle_outside"] = "total internal reflection at a planar cladding-air surface"
    second = (n_eff - 2.0 * wavelength / period) / n_clad
    if abs(second) < 1.0:
        warnings.append(
            f"The grating also sends out a second beam (second diffraction order, at "
            f"{math.degrees(math.asin(second)):.3g}°): part of the power is lost to it."
        )
    if abs(angle) < 3.0:
        warnings.append(
            "The beam leaves within 3° of straight up: the grating then also reflects much "
            "light back into the waveguide (second-order Bragg reflection). Designs "
            "usually tilt the beam by about 10° (rule of thumb)."
        )
    low_period, high_period = wavelength / (n_eff + n_clad), wavelength / (n_eff - n_clad)
    pts = []
    for lam_period in _grid(low_period, high_period, 201):
        s = max(-1.0, min(1.0, (n_eff - wavelength / lam_period) / n_clad))
        pts.append((lam_period, math.degrees(math.asin(s))))
    result.update(
        warnings=warnings,
        notes=notes,
        series=[_series("Emission angle vs period", "Period Λ", "nm", "θ", "°", pts)],
    )
    return result


register(
    Calculator(
        id="optics-grating-coupler",
        title="Grating coupler (first order)",
        area="optics",
        milestone=8,
        summary="A grating on a waveguide sends the light up, for example into a fibre. Gives the "
        "angle for a grating period, or the period for an angle.",
        formula=(
            "First-order grating equation: n_clad·sin θ = n_eff − λ/Λ  (θ from the surface normal, "
            "positive in the direction of the guided wave);  Λ = λ/(n_eff − n_clad·sin θ);  "
            "angle in air above a planar cladding: sin θ_air = n_clad·sin θ;  "
            "second order radiates when |n_eff − 2λ/Λ| < n_clad"
        ),
        limits=(
            "Angle and period only: how much light the grating sends out, up or down, and into the "
            "fibre needs a field simulation (for example FDTD)",
            "n_eff is the average effective index of the grating section at λ; no dispersion of "
            "n_eff is included",
            "Uniform grating; the angle is that of the centre of the beam",
            NO_LAYOUT,
        ),
        sources=(
            "D. Taillaert et al., Grating couplers for coupling between optical fibers and "
            "nanophotonic waveguides, Japanese Journal of Applied Physics 45(8A), 6071-6077, 2006",
        ),
        inputs=(
            Input("solve_for", "Solve for", kind="choice", choices=(SOLVE_ANGLE, SOLVE_PERIOD)),
            Input(
                "wavelength",
                "Free-space wavelength λ",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
            Input(
                "n_eff",
                "Effective index of the grating section n_eff",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="From a mode solver, averaged over teeth and gaps.",
            ),
            Input(
                "n_clad",
                "Index of the medium the beam leaves into n_clad",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Top cladding (oxide) or air.",
            ),
            Input(
                "period",
                "Grating period Λ",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Needed when solving for the angle.",
                used_when=("solve_for", SOLVE_ANGLE),
            ),
            Input(
                "angle",
                "Emission angle θ (in the cladding)",
                "°",
                minimum=-89.0,
                maximum=89.0,
                optional=True,
                help="Needed when solving for the period.",
                used_when=("solve_for", SOLVE_PERIOD),
            ),
        ),
        outputs=(
            Output("angle", "Emission angle θ in the cladding", "°"),
            Output("period", "Grating period Λ", "nm"),
            Output("angle_outside", "Angle in air above a planar cladding", "°"),
        ),
        compute=_grating,
        examples=(
            Example(
                title="Angle: λ = 1550 nm, n_eff = 2.8, air above, Λ = 630 nm",
                inputs={
                    "solve_for": SOLVE_ANGLE,
                    "wavelength": 1550.0,
                    "n_eff": 2.8,
                    "n_clad": 1.0,
                    "period": 630.0,
                },
                expected={"angle": 19.857534, "period": 630.0, "angle_outside": 19.857534},
                tolerance=1e-6,
                reference=(
                    "Hand calculation: sin θ = 2.8 − 1550/630 = 0.33968254; asin by a Taylor "
                    "step from 20° (sin 20° = 0.34202014): θ = 0.34657936 rad = 19.857534°"
                ),
            ),
            Example(
                title="Period: λ = 1550 nm, n_eff = 2.8, oxide n_clad = 1.44, θ = 10°",
                inputs={
                    "solve_for": SOLVE_PERIOD,
                    "wavelength": 1550.0,
                    "n_eff": 2.8,
                    "n_clad": 1.44,
                    "angle": 10.0,
                },
                expected={"period": 607.85586, "angle": 10.0, "angle_outside": 14.480671},
                tolerance=1e-6,
                reference=(
                    "Hand calculation: 1.44·sin 10° = 1.44·0.17364818 = 0.25005338; "
                    "Λ = 1550/(2.8 − 0.25005338) = 607.85586 nm; θ_air = asin(0.25005338) = "
                    "14.477512° + 0.003159° = 14.480671°"
                ),
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# optics-directional-coupler
# ---------------------------------------------------------------------------------------------
def _directional(values: dict[str, Any]) -> dict[str, Any]:
    title = "Directional coupler"
    n_even, n_odd = values["n_even"], values["n_odd"]
    if n_even <= n_odd:
        raise CalculatorError(
            f"{title}: n_even must be larger than n_odd (the even supermode of two "
            "identical guides has the higher index); equal indices mean no "
            "coupling."
        )
    wavelength_um = values["wavelength"] * 1e-3
    length = values["length"]
    coupling_length = wavelength_um / (2.0 * (n_even - n_odd))  # µm, full transfer
    cross = math.sin(math.pi * length / (2.0 * coupling_length)) ** 2
    lengths = length / coupling_length
    warnings: list[str] = []
    if lengths > COUPLER_WINDOW:
        warnings.append(
            f"The coupler is {lengths:.3g} coupling lengths long: the light crosses over and back "
            "many times, so a tiny error in n_even − n_odd changes the result completely. The "
            f"curve shows only the first {COUPLER_WINDOW:g} coupling lengths."
        )
    end = min(max(2.0 * coupling_length, length), COUPLER_WINDOW * coupling_length)
    cross_pts, bar_pts = [], []
    for z in _grid(0.0, end, 201):
        c = math.sin(math.pi * z / (2.0 * coupling_length)) ** 2
        cross_pts.append((z, c))
        bar_pts.append((z, 1.0 - c))
    return {
        "coupling_length": coupling_length,
        "half_length": 0.5 * coupling_length,
        "cross": cross,
        "bar": 1.0 - cross,
        "warnings": warnings,
        "series": [
            _series("Cross port", "Coupler length", "µm", "Share of the power", "", cross_pts),
            _series("Bar port", "Coupler length", "µm", "Share of the power", "", bar_pts),
        ],
    }


register(
    Calculator(
        id="optics-directional-coupler",
        title="Directional coupler",
        area="optics",
        milestone=8,
        summary="Two equal waveguides close together pass light back and forth. Gives the length "
        "for a full transfer (coupling length) and how the power splits at your length, from the "
        "effective indices of the two shared modes (even and odd supermode).",
        formula=(
            "L_c = λ/(2·(n_even − n_odd)) (full transfer);  P_cross/P_in = sin²(π·L/(2·L_c));  "
            "P_bar/P_in = cos²(π·L/(2·L_c));  3 dB length = L_c/2"
        ),
        limits=(
            "Two identical (phase-matched), lossless, single-mode guides; two-supermode picture",
            "The coupling in the bends before and after the straight section is not included (it "
            "adds an effective length)",
            "n_even and n_odd at the wavelength entered (from a mode solver); no wavelength "
            "dependence in the curves",
            NO_LAYOUT,
        ),
        sources=(
            SOURCE_OKAMOTO + " (coupled-mode theory)",
            "A. Yariv and P. Yeh, Photonics: Optical Electronics in Modern Communications, 6th "
            "ed., Oxford University Press, 2007",
        ),
        inputs=(
            Input(
                "n_even",
                "Effective index of the even supermode n_even",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="From a mode solver of the coupled pair.",
            ),
            Input(
                "n_odd",
                "Effective index of the odd supermode n_odd",
                "",
                minimum=0.0,
                exclusive_minimum=True,
            ),
            Input(
                "wavelength",
                "Free-space wavelength λ",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                usual=USUAL_WAVELENGTH,
            ),
            Input("length", "Coupler length L", "µm", minimum=0.0),
        ),
        outputs=(
            Output("coupling_length", "Coupling length L_c (full transfer)", "µm"),
            Output("half_length", "3 dB length L_c/2", "µm"),
            Output("cross", "Power in the cross port", ""),
            Output("bar", "Power in the bar port", ""),
        ),
        compute=_directional,
        examples=(
            Example(
                title="n_even = 2.45, n_odd = 2.43, λ = 1550 nm, L = 10 µm",
                inputs={"n_even": 2.45, "n_odd": 2.43, "wavelength": 1550.0, "length": 10.0},
                expected={
                    "coupling_length": 38.75,
                    "half_length": 19.375,
                    "cross": 0.15551654,
                    "bar": 0.84448346,
                },
                tolerance=1e-6,
                reference=(
                    "Hand calculation: L_c = 1.55 µm/(2·0.02) = 38.75 µm; π·10/77.5 = 0.40536679 "
                    "rad, sin = 0.39435585 (Taylor series), sin² = 0.15551654"
                ),
            ),
        ),
    )
)
