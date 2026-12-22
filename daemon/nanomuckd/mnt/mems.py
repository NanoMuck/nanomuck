"""Moving parts (MEMS): beams, plates, electrostatic actuation, gas damping and readout.

Milestone 5 of the MNT plan ("moving parts"). The calculators cover:

* bending of a cantilever under a force at its end or a uniform load, and its first three
  natural frequencies;
* a fixed-fixed bridge: centre deflection, stiffness, natural frequencies, Euler buckling stress;
* a small Euler-Bernoulli finite-element solver for both beams (Hermite cubic elements, consistent
  mass matrix, Cholesky factorisation and inverse iteration written in plain Python) with a mesh
  check: finer meshes change the result less and less;
* bending of a clamped square plate and a clamped circular plate under uniform pressure;
* pull-in (snap-down) of a parallel-plate electrostatic actuator;
* squeeze-film gas damping of a rectangular plate;
* comb-drive force and capacitance gradient;
* a piezoresistive full Wheatstone bridge on a membrane;
* parallel-plate capacitive readout;
* a spring-mass accelerometer with optional capacitive readout.

The numbers carry the label ``formula``, except those of the finite-element calculator: it is a
numerical method, so its numbers carry ``simulated``, and its answer shows the difference to the
closed form and the mesh check, so the person can see that it is plausible.

Material values are always inputs, never built in: Young's modulus, Poisson ratio, density,
piezoresistive coefficients, gas viscosity. The only built-in numbers are physical constants (the
electric constant from CODATA 2018 and standard gravity, which is exact by definition) and the
coefficients of the cited formulas. The beam eigenvalues (1.8751..., 4.7300...) are not typed in;
they are computed at import as roots of the characteristic equations cos(λ)cosh(λ) = -1
(clamped-free) and cos(λ)cosh(λ) = 1 (clamped-clamped).

Limits (each calculator lists its own and warns when the inputs approach them):

* beams: Euler-Bernoulli theory (slender beam, L/t above about 10), small deflection, ideal rigid
  clamp, no residual axial stress, isotropic material, vacuum;
* plates: Kirchhoff thin-plate theory, deflection small against the thickness, isotropic
  material, no residual (membrane) stress, ideal clamp;
* electrostatics: rigid parallel plates, fringing fields neglected, quasi-static;
* squeeze film: incompressible continuum gas film (squeeze number well below 1, gap well above the
  mean free path of the gas), rigid plate moving normal to the substrate, no holes.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any

from nanomuckd.mnt.registry import Calculator, CalculatorError, Example, Input, Output, register

AREA = "mems"
MILESTONE = 5

# Physical constants (not material values).
EPSILON_0 = 8.8541878128e-12  # F/m, electric constant, CODATA 2018 recommended value
STANDARD_GRAVITY = 9.80665  # m/s^2, standard acceleration of gravity, exact by definition

# Unit factors: SI inside, lab units at the edges.
UM = 1e-6  # µm -> m
UM2 = 1e-12  # µm² -> m²
GPA = 1e9  # GPa -> Pa
MPA = 1e6  # MPa -> Pa
KPA = 1e3  # kPa -> Pa
MBAR = 100.0  # mbar -> Pa
UN = 1e-6  # µN -> N
NG = 1e-12  # ng -> kg
UG = 1e-9  # µg -> kg
FF = 1e-15  # fF -> F
KHZ = 1e3  # kHz -> Hz
PI_UNIT = 1e-11  # piezoresistive coefficients are entered in 1e-11 /Pa

SERIES_POINTS = 101

# Choices.
LOAD_TIP = "force at the free end"
LOAD_UNIFORM = "uniform load along the beam (total force)"
CANTILEVER = "cantilever (force at the free end)"
FIXED_FIXED = "fixed-fixed bridge (force at the centre)"

# Finite elements.
FEM_MESHES = (2, 4, 8, 16, 32)
FEM_MAX_ELEMENTS = 100
EIGEN_TOLERANCE = 1e-10  # largest change of the normalised mode shape between two iterations
EIGEN_STALL_LIMIT = 1e-7  # below this change, a change that no longer halves is rounding noise
EIGEN_MAX_ITERATIONS = 500
RESIDUAL_LIMIT = 1e-6  # stated tolerance of the relative residual of the mode

# Gas in a narrow gap: mean free path of air at 1013.25 mbar near room temperature (published values
# lie between 64 and 68 nm; it grows as 1/pressure), and Veijola's effective viscosity
# µ/(1 + 9.638 Kn^1.159) with Kn = mean free path / gap, for 0 <= Kn <= 880.
AIR_MEAN_FREE_PATH = 0.067 * UM  # m at 1013.25 mbar
NORMAL_PRESSURE = 1013.25 * MBAR  # Pa
SLIP_FACTOR = 9.638
SLIP_EXPONENT = 1.159

# Clamped square plate, b/a = 1 (Timoshenko and Woinowsky-Krieger, table for a rectangular plate
# with all edges built in): w_max = 0.00126 p a^4 / D, moment at the middle of an edge
# -0.0513 p a^2. Solving the plate equation again (Ritz method) gives 0.0012653 and -0.05134.
SQUARE_DEFLECTION = 0.00126
SQUARE_EDGE_MOMENT = 0.0513


# ---------------------------------------------------------------------------------------------
# Sources
# ---------------------------------------------------------------------------------------------

SRC_ROARK = (
    "W. C. Young and R. G. Budynas, Roark's Formulas for Stress and Strain, 7th ed., "
    "McGraw-Hill, 2002: formulas for straight beams (cantilever and both-ends-fixed beam)"
)
SRC_BLEVINS = (
    "R. D. Blevins, Formulas for Natural Frequency and Mode Shape, Van Nostrand Reinhold, "
    "1979: natural frequencies of straight beams (clamped-free, clamped-clamped)"
)
SRC_ROOTS = (
    "λ values computed here as roots of the beam characteristic equations "
    "cos λ cosh λ = -1 (clamped-free) and cos λ cosh λ = 1 (clamped-clamped)"
)
SRC_COOK = (
    "R. D. Cook, D. S. Malkus, M. E. Plesha and R. J. Witt, Concepts and Applications of "
    "Finite Element Analysis, 4th ed., Wiley, 2002: beam element stiffness and consistent "
    "mass matrices"
)
SRC_PLATES = (
    "S. Timoshenko and S. Woinowsky-Krieger, Theory of Plates and Shells, 2nd ed., "
    "McGraw-Hill, 1959: clamped circular plate under uniform load; rectangular plate with "
    "all edges built in (b/a = 1: w_max = 0.00126 q a⁴/D, edge moment -0.0513 q a²)"
)
SRC_SENTURIA = "S. D. Senturia, Microsystem Design, Kluwer Academic Publishers, 2001"
SRC_BAO = "M. Bao, Analysis and Design Principles of MEMS Devices, Elsevier, 2005"
SRC_NATHANSON = (
    "H. C. Nathanson, W. E. Newell, R. A. Wickstrom and J. R. Davis, The resonant gate "
    "transistor, IEEE Transactions on Electron Devices 14 (1967) 117-133"
)
SRC_VEIJOLA = (
    "T. Veijola, H. Kuisma, J. Lahdenperä and T. Ryhänen, Equivalent-circuit model of the squeezed "
    "gas film in a silicon accelerometer, Sensors and Actuators A 48 (1995) 239-248: effective "
    "viscosity μ/(1 + 9.638 Kn^1.159), used here only for the warning about narrow gaps"
)
SRC_TORSION = (
    "S. P. Timoshenko and J. N. Goodier, Theory of Elasticity, 3rd ed., McGraw-Hill, 1970: "
    "torsion of a bar of rectangular cross-section (same series as the squeeze-film "
    "pressure, by the membrane analogy)"
)
SRC_TANG = (
    "W. C. Tang, T.-C. H. Nguyen and R. T. Howe, Laterally driven polysilicon resonant "
    "microstructures, Sensors and Actuators 20 (1989) 25-32"
)
SRC_SMITH = (
    "C. S. Smith, Piezoresistance effect in germanium and silicon, Physical Review 94 (1954) 42-49"
)
SRC_KANDA = (
    "Y. Kanda, A graphical representation of the piezoresistance coefficients in silicon, "
    "IEEE Transactions on Electron Devices 29 (1982) 64-70"
)
SRC_CODATA = "Electric constant ε0 = 8.8541878128e-12 F/m (CODATA 2018 recommended value)"
SRC_GRAVITY = (
    "Standard acceleration of gravity g_n = 9.80665 m/s² (3rd CGPM, 1901), exact by definition"
)


# ---------------------------------------------------------------------------------------------
# Beam eigenvalues (computed, not typed in)
# ---------------------------------------------------------------------------------------------


def _bisect(function: Callable[[float], float], low: float, high: float) -> float:
    """Root of ``function`` between ``low`` and ``high``; the signs at the two ends must differ."""
    f_low = function(low)
    f_high = function(high)
    if f_low == 0.0:
        return low
    if f_high == 0.0:
        return high
    if (f_low > 0.0) == (f_high > 0.0):
        raise ValueError("the interval does not bracket a root")
    for _ in range(200):
        middle = 0.5 * (low + high)
        if middle <= low or middle >= high:
            break
        f_middle = function(middle)
        if f_middle == 0.0:
            return middle
        if (f_middle > 0.0) == (f_low > 0.0):
            low, f_low = middle, f_middle
        else:
            high = middle
    return 0.5 * (low + high)


def _clamped_free_equation(value: float) -> float:
    # cos λ cosh λ + 1 = 0, divided by cosh λ so that it stays well scaled.
    return math.cos(value) + 1.0 / math.cosh(value)


def _clamped_clamped_equation(value: float) -> float:
    # cos λ cosh λ - 1 = 0, divided by cosh λ.
    return math.cos(value) - 1.0 / math.cosh(value)


CANTILEVER_ROOTS: tuple[float, float, float] = tuple(  # type: ignore[assignment]
    _bisect(_clamped_free_equation, low, high) for low, high in ((1.8, 1.9), (4.6, 4.8), (7.8, 7.9))
)
FIXED_FIXED_ROOTS: tuple[float, float, float] = tuple(  # type: ignore[assignment]
    _bisect(_clamped_clamped_equation, low, high)
    for low, high in ((4.7, 4.8), (7.8, 7.9), (10.9, 11.1))
)


# ---------------------------------------------------------------------------------------------
# Shared inputs and helpers
# ---------------------------------------------------------------------------------------------


def _positive(
    key: str, label: str, unit: str, help_text: str = "", optional: bool = False
) -> Input:
    return Input(
        key, label, unit, minimum=0.0, exclusive_minimum=True, optional=optional, help=help_text
    )


LENGTH = _positive(
    "length", "Length L", "µm", "Free length of the beam, from the clamp (anchor edge)."
)
BEAM_LENGTH_BRIDGE = _positive("length", "Length L", "µm", "Free length between the two clamps.")
WIDTH = _positive(
    "width",
    "Width w (across the bending direction)",
    "µm",
    "For out-of-plane bending this is the width seen from above. For in-plane "
    "(lateral) bending swap width and thickness.",
)
THICKNESS = _positive(
    "thickness",
    "Thickness t (in the bending direction)",
    "µm",
    "The dimension along which the beam bends.",
)
MODULUS = _positive(
    "youngs_modulus",
    "Young's modulus E",
    "GPa",
    "From your material data; it depends on the material, the crystal direction and "
    "the deposition. Nothing is filled in.",
)
DENSITY = _positive("density", "Density ρ", "kg/m³", "From your material data.")
POISSON = Input(
    "poisson_ratio",
    "Poisson ratio ν",
    "",
    minimum=-1.0,
    exclusive_minimum=True,
    maximum=0.5,
    help="How much a material gets narrower when it is stretched. From your material data.",
)
FORCE = _positive("force", "Force F", "µN", "")
PERMITTIVITY = Input(
    "relative_permittivity",
    "Relative permittivity εr of the gap",
    "",
    minimum=1.0,
    help="1 for vacuum; dry air at normal pressure is about 1.0006.",
)


def _beam(values: dict[str, Any]) -> tuple[float, float, float, float, float]:
    """Length, width, thickness (m), Young's modulus (Pa) and second moment of area (m^4)."""
    length = values["length"] * UM
    width = values["width"] * UM
    thickness = values["thickness"] * UM
    modulus = values["youngs_modulus"] * GPA
    inertia = width * thickness**3 / 12.0
    return length, width, thickness, modulus, inertia


def _beam_warnings(length: float, width: float, thickness: float) -> list[str]:
    warnings = []
    if length < 10.0 * thickness:
        warnings.append(
            f"The beam is short: L/t = {length / thickness:.3g} is below 10. The simple beam "
            "theory used here (Euler-Bernoulli) fits long, thin beams; the real beam is softer "
            "and its frequencies are lower."
        )
    if width > 5.0 * thickness:
        warnings.append(
            f"The beam is wide: w/t = {width / thickness:.3g} is above 5. A wide beam bends "
            "partly like a plate and is stiffer, by up to the factor 1/(1 - ν²), which is 10 % "
            "for ν = 0.3. Enter E/(1 - ν²) in place of E to see that upper limit."
        )
    return warnings


def _whole(value: float, label: str) -> int:
    if value != math.floor(value):
        raise CalculatorError(f"{label} must be a whole number, not {value:g}")
    return int(value)


def _frequencies(
    roots: tuple[float, ...],
    length: float,
    modulus: float,
    inertia: float,
    density: float,
    section: float,
) -> list[float]:
    """f_n = λn² / (2π L²) · √(E I / (ρ A)), in Hz."""
    scale = math.sqrt(modulus * inertia / (density * section)) / (2.0 * math.pi * length**2)
    return [root**2 * scale for root in roots]


def _grid(end: float, count: int = SERIES_POINTS) -> list[float]:
    return [end * index / (count - 1) for index in range(count)]


# ---------------------------------------------------------------------------------------------
# mems-cantilever-static
# ---------------------------------------------------------------------------------------------


def _cantilever_static(values: dict[str, Any]) -> dict[str, Any]:
    length, width, thickness, modulus, inertia = _beam(values)
    force = values["force"] * UN
    rigidity = modulus * inertia
    tip_stiffness = 3.0 * rigidity / length**3
    if values["load_case"] == LOAD_TIP:
        deflection = force * length**3 / (3.0 * rigidity)
        stress = 6.0 * force * length / (width * thickness**2)

        def shape(x: float) -> float:
            return force * x * x * (3.0 * length - x) / (6.0 * rigidity)
    else:
        per_length = force / length
        deflection = force * length**3 / (8.0 * rigidity)
        stress = 3.0 * force * length / (width * thickness**2)

        def shape(x: float) -> float:
            return (
                per_length
                * x
                * x
                * (6.0 * length**2 - 4.0 * length * x + x * x)
                / (24.0 * rigidity)
            )

    warnings = _beam_warnings(length, width, thickness)
    if deflection > 0.1 * length:
        warnings.append(
            "The deflection is more than 10 % of the length: large-deflection effects "
            "matter and the linear formula is no longer accurate."
        )
    points = [[x / UM, shape(x) / UM] for x in _grid(length)]
    return {
        "deflection": deflection / UM,
        "spring_constant": tip_stiffness,
        "max_stress": stress / MPA,
        "second_moment": inertia / UM**4,
        "warnings": warnings,
        "series": [
            {
                "name": "Deflection along the beam",
                "xLabel": "Distance from the clamp",
                "xUnit": "µm",
                "yLabel": "Deflection",
                "yUnit": "µm",
                "points": points,
            }
        ],
    }


register(
    Calculator(
        id="mems-cantilever-static",
        title="Cantilever: bending under a load",
        area=AREA,
        milestone=MILESTONE,
        summary="A cantilever is a beam held at one end only. How far it bends under a load, how "
        "stiff it is, and the largest stress in it.",
        formula=(
            "I = w t³/12. Force F at the free end: δ = F L³/(3 E I), σ_max = 6 F L/(w t²). "
            "Uniform load of total force F: δ = F L³/(8 E I), σ_max = 3 F L/(w t²). "
            "Spring constant at the tip k = 3 E I/L³. The stress is the surface bending stress at "
            "the clamp."
        ),
        limits=(
            "Euler-Bernoulli beam: slender (L/t above about 10), small deflection (below about "
            "10 % of L).",
            "Ideal rigid clamp; a real anchor and any undercut below it make the beam softer.",
            "No residual stress or stress gradient in the beam; isotropic material.",
            "A beam much wider than thick (w > 5 t) is stiffer by up to 1/(1 - ν²).",
        ),
        sources=(SRC_ROARK, SRC_SENTURIA),
        inputs=(
            Input(
                "load_case",
                "Load",
                kind="choice",
                choices=(LOAD_TIP, LOAD_UNIFORM),
                help="A uniform load is entered as its total force (load per length × L).",
            ),
            LENGTH,
            WIDTH,
            THICKNESS,
            MODULUS,
            _positive("force", "Force F (total force for the uniform load)", "µN"),
        ),
        outputs=(
            Output("deflection", "Tip deflection δ", "µm"),
            Output("spring_constant", "Spring constant at the tip k = 3EI/L³", "N/m"),
            Output("max_stress", "Largest bending stress σ_max (at the clamp)", "MPa"),
            Output("second_moment", "Second moment of area I", "µm⁴"),
        ),
        compute=_cantilever_static,
        examples=(
            Example(
                "Force at the tip, L = 200 µm, w = 10 µm, t = 2 µm, E = 150 GPa, F = 1 µN",
                {
                    "load_case": LOAD_TIP,
                    "length": 200,
                    "width": 10,
                    "thickness": 2,
                    "youngs_modulus": 150,
                    "force": 1,
                },
                {
                    "deflection": 2.6666666667,
                    "spring_constant": 0.375,
                    "max_stress": 30.0,
                    "second_moment": 6.6666666667,
                },
                1e-6,
                "Hand calculation: I = 10·2³/12 = 6.6667 µm⁴, EI = 150e9·6.6667e-24 = 1e-12 N m²; "
                "δ = 1e-6·(2e-4)³/(3·1e-12) = 2.6667 µm; k = 3e-12/8e-12 = 0.375 N/m; "
                "σ = 6·1e-6·2e-4/(1e-5·4e-12) = 30 MPa.",
            ),
            Example(
                "Uniform load, same beam, total force 1 µN",
                {
                    "load_case": LOAD_UNIFORM,
                    "length": 200,
                    "width": 10,
                    "thickness": 2,
                    "youngs_modulus": 150,
                    "force": 1,
                },
                {"deflection": 1.0, "spring_constant": 0.375, "max_stress": 15.0},
                1e-6,
                "Hand calculation: δ = 1e-6·8e-12/(8·1e-12) = 1 µm; "
                "σ = 3·1e-6·2e-4/(1e-5·4e-12) = 15 MPa.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-cantilever-resonance
# ---------------------------------------------------------------------------------------------


def _cantilever_mode(root: float, position: float) -> float:
    """Mode shape of a clamped-free beam at x/L = ``position`` (not normalised)."""
    ratio = (math.cosh(root) + math.cos(root)) / (math.sinh(root) + math.sin(root))
    value = root * position
    return math.cosh(value) - math.cos(value) - ratio * (math.sinh(value) - math.sin(value))


def _cantilever_resonance(values: dict[str, Any]) -> dict[str, Any]:
    length, width, thickness, modulus, inertia = _beam(values)
    density = values["density"]
    section = width * thickness
    f1, f2, f3 = _frequencies(CANTILEVER_ROOTS, length, modulus, inertia, density, section)
    stiffness = 3.0 * modulus * inertia / length**3
    mass = density * section * length
    effective_mass = stiffness / (2.0 * math.pi * f1) ** 2
    warnings = _beam_warnings(length, width, thickness)
    series = []
    for number, root in enumerate(CANTILEVER_ROOTS, start=1):
        tip = _cantilever_mode(root, 1.0)
        points = [
            [position * length / UM, _cantilever_mode(root, position) / tip]
            for position in _grid(1.0)
        ]
        series.append(
            {
                "name": f"Mode {number} shape",
                "xLabel": "Distance from the clamp",
                "xUnit": "µm",
                "yLabel": "Deflection (tip = 1)",
                "yUnit": "",
                "points": points,
            }
        )
    return {
        "f1": f1 / KHZ,
        "f2": f2 / KHZ,
        "f3": f3 / KHZ,
        "spring_constant": stiffness,
        "mass": mass / NG,
        "effective_mass": effective_mass / NG,
        "warnings": warnings,
        "series": series,
    }


register(
    Calculator(
        id="mems-cantilever-resonance",
        title="Cantilever: natural frequencies",
        area=AREA,
        milestone=MILESTONE,
        summary="The first three frequencies at which a beam held at one end vibrates by itself, "
        "in vacuum.",
        formula=(
            "f_n = λn²/(2π L²) · √(E I/(ρ A)), A = w t, I = w t³/12, so f_n = λn² t/(2π L²) · "
            "√(E/(12 ρ)). λ1 = 1.8751, λ2 = 4.6941, λ3 = 7.8548 (roots of cos λ cosh λ = -1). k "
            "= 3 E I/L³; effective mass m_eff = k/(2π f1)² (the spring-mass model with the same "
            "k and f1)."
        ),
        limits=(
            "Euler-Bernoulli beam: slender (L/t above about 10; higher modes need a larger L/t).",
            "Ideal rigid clamp; real anchors and undercut lower the frequencies.",
            "In vacuum: air lowers the frequencies slightly and damps them.",
            "No residual axial stress, no added mass at the tip, small amplitude.",
        ),
        sources=(SRC_BLEVINS, SRC_ROOTS, SRC_SENTURIA),
        inputs=(LENGTH, WIDTH, THICKNESS, MODULUS, DENSITY),
        outputs=(
            Output("f1", "First natural frequency f1", "kHz"),
            Output("f2", "Second natural frequency f2", "kHz"),
            Output("f3", "Third natural frequency f3", "kHz"),
            Output("spring_constant", "Spring constant at the tip k", "N/m"),
            Output("mass", "Mass of the beam", "ng"),
            Output("effective_mass", "Effective mass at the tip m_eff = k/(2π f1)²", "ng"),
        ),
        compute=_cantilever_resonance,
        examples=(
            Example(
                "L = 200 µm, w = 10 µm, t = 2 µm, E = 120 GPa, ρ = 2500 kg/m³",
                {
                    "length": 200,
                    "width": 10,
                    "thickness": 2,
                    "youngs_modulus": 120,
                    "density": 2500,
                },
                {
                    "f1": 55.959121,
                    "f2": 350.68983,
                    "f3": 981.94166,
                    "spring_constant": 0.3,
                    "mass": 10.0,
                    "effective_mass": 2.4267204,
                },
                1e-5,
                "Hand calculation: √(E/(12ρ)) = √(120e9/30000) = 2000 m/s, t/L² = 50 /m, so "
                "f_n = λn²·1e5/(2π) Hz with λ1² = 3.5160153, λ2² = 22.034492, λ3² = 61.697214 "
                "(Blevins' λ = 1.87510407, 4.69409113, 7.85475744); k = 3·120e9·6.6667e-24/8e-12 "
                "= 0.3 N/m; m = 2500·10e-6·2e-6·200e-6 = 10 ng; m_eff = 3 m/λ1⁴ = 30/12.362363 ng.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-bridge
# ---------------------------------------------------------------------------------------------


def _bridge(values: dict[str, Any]) -> dict[str, Any]:
    length, width, thickness, modulus, inertia = _beam(values)
    density = values["density"]
    force = values["force"] * UN
    rigidity = modulus * inertia
    stiffness = 192.0 * rigidity / length**3
    deflection = force / stiffness
    stress = 0.75 * force * length / (width * thickness**2)
    section = width * thickness
    f1, f2, f3 = _frequencies(FIXED_FIXED_ROOTS, length, modulus, inertia, density, section)
    buckling = math.pi**2 * modulus * thickness**2 / (3.0 * length**2)
    mass = density * section * length
    effective_mass = stiffness / (2.0 * math.pi * f1) ** 2
    warnings = _beam_warnings(length, width, thickness)
    if deflection > 0.2 * thickness:
        warnings.append(
            "The centre deflection is more than 0.2 of the thickness: stretching of "
            "the beam axis stiffens a bridge, so the real deflection is smaller than "
            "this linear result."
        )

    def shape(x: float) -> float:
        side = min(x, length - x)
        return force * side * side * (3.0 * length - 4.0 * side) / (48.0 * rigidity)

    points = [[x / UM, shape(x) / UM] for x in _grid(length)]
    return {
        "deflection": deflection / UM,
        "spring_constant": stiffness,
        "max_stress": stress / MPA,
        "f1": f1 / KHZ,
        "f2": f2 / KHZ,
        "f3": f3 / KHZ,
        "buckling_stress": buckling / MPA,
        "mass": mass / NG,
        "effective_mass": effective_mass / NG,
        "warnings": warnings,
        "series": [
            {
                "name": "Deflection along the bridge",
                "xLabel": "Distance from one clamp",
                "xUnit": "µm",
                "yLabel": "Deflection",
                "yUnit": "µm",
                "points": points,
            }
        ],
    }


register(
    Calculator(
        id="mems-bridge",
        title="Bridge (fixed-fixed beam): bending and natural frequencies",
        area=AREA,
        milestone=MILESTONE,
        summary="A beam held at both ends: how far its centre bends, how stiff it is, how it "
        "vibrates, and the compressive stress at which it buckles.",
        formula=(
            "I = w t³/12. Force F at the centre: δ = F L³/(192 E I), k = 192 E I/L³, σ_max = 3 F "
            "L/(4 w t²) (at the clamps and the centre). f_n = λn²/(2π L²) · √(E I/(ρ w t)) with "
            "λ1 = 4.7300, λ2 = 7.8532, λ3 = 10.9956 (roots of cos λ cosh λ = 1). Euler buckling "
            "stress σ_cr = π² E t²/(3 L²) (compressive axial stress)."
        ),
        limits=(
            "Euler-Bernoulli beam: slender (L/t above about 10), ideal rigid clamps at both ends.",
            "Small deflection: above about 0.2 t the stretching of the axis stiffens the bridge.",
            "No residual axial stress: tensile stress raises stiffness and frequencies, "
            "compressive stress lowers them and buckles the bridge at σ_cr.",
            "In vacuum, isotropic material.",
        ),
        sources=(SRC_ROARK, SRC_BLEVINS, SRC_ROOTS),
        inputs=(
            BEAM_LENGTH_BRIDGE,
            WIDTH,
            THICKNESS,
            MODULUS,
            DENSITY,
            _positive("force", "Force F at the centre", "µN"),
        ),
        outputs=(
            Output("deflection", "Centre deflection δ", "µm"),
            Output("spring_constant", "Spring constant at the centre k", "N/m"),
            Output("max_stress", "Largest bending stress σ_max", "MPa"),
            Output("f1", "First natural frequency f1", "kHz"),
            Output("f2", "Second natural frequency f2", "kHz"),
            Output("f3", "Third natural frequency f3", "kHz"),
            Output("buckling_stress", "Euler buckling stress σ_cr (compressive)", "MPa"),
            Output("mass", "Mass of the beam", "ng"),
            Output("effective_mass", "Effective mass at the centre m_eff = k/(2π f1)²", "ng"),
        ),
        compute=_bridge,
        examples=(
            Example(
                "L = 200 µm, w = 10 µm, t = 2 µm, E = 120 GPa, ρ = 2500 kg/m³, F = 5 µN",
                {
                    "length": 200,
                    "width": 10,
                    "thickness": 2,
                    "youngs_modulus": 120,
                    "density": 2500,
                    "force": 5,
                },
                {
                    "deflection": 0.26041667,
                    "spring_constant": 19.2,
                    "max_stress": 18.75,
                    "f1": 356.08190,
                    "buckling_stress": 39.478418,
                    "mass": 10.0,
                    "effective_mass": 3.8356741,
                },
                1e-5,
                "Hand calculation: EI = 120e9·6.6667e-24 = 8e-13 N m², k = 192·8e-13/8e-12 = "
                "19.2 N/m, δ = 5e-6/19.2 = 0.26042 µm, σ = 0.75·5e-6·2e-4/(1e-5·4e-12) = 18.75 "
                "MPa; f1 = λ1²·1e5/(2π) with λ1 = 4.73004074 (Blevins), λ1² = 22.373285 -> "
                "356.0819 kHz; σ_cr = π²·120e9·1e-4/3 = 39.478 MPa; m_eff = 192·10 ng/λ1⁴ = "
                "1920/500.56390.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-beam-fem: Euler-Bernoulli finite elements
# ---------------------------------------------------------------------------------------------


def _element_matrices(h: float) -> tuple[list[list[float]], list[list[float]]]:
    """Hermite cubic beam element (DOFs w1, θ1, w2, θ2) for EI = 1 and ρA = 1."""
    k_scale = 1.0 / h**3
    m_scale = h / 420.0
    stiffness = [
        [12.0, 6.0 * h, -12.0, 6.0 * h],
        [6.0 * h, 4.0 * h * h, -6.0 * h, 2.0 * h * h],
        [-12.0, -6.0 * h, 12.0, -6.0 * h],
        [6.0 * h, 2.0 * h * h, -6.0 * h, 4.0 * h * h],
    ]
    mass = [
        [156.0, 22.0 * h, 54.0, -13.0 * h],
        [22.0 * h, 4.0 * h * h, 13.0 * h, -3.0 * h * h],
        [54.0, 13.0 * h, 156.0, -22.0 * h],
        [-13.0 * h, -3.0 * h * h, -22.0 * h, 4.0 * h * h],
    ]
    return (
        [[item * k_scale for item in row] for row in stiffness],
        [[item * m_scale for item in row] for row in mass],
    )


def _bandwidth(matrix: list[list[float]]) -> int:
    width = 0
    for row_index, row in enumerate(matrix):
        for column in range(row_index):
            if row[column] != 0.0 and row_index - column > width:
                width = row_index - column
    return width


def _matvec(matrix: list[list[float]], bandwidth: int, vector: list[float]) -> list[float]:
    size = len(matrix)
    result = []
    for row_index in range(size):
        row = matrix[row_index]
        total = 0.0
        for column in range(max(0, row_index - bandwidth), min(size, row_index + bandwidth + 1)):
            total += row[column] * vector[column]
        result.append(total)
    return result


def _dot(first: list[float], second: list[float]) -> float:
    return sum(a * b for a, b in zip(first, second, strict=True))


def _cholesky(matrix: list[list[float]], bandwidth: int) -> list[list[float]]:
    """Dense Cholesky factor L (matrix = L Lᵀ). The loops skip entries outside the measured
    bandwidth, which stay zero in L; with bandwidth = size - 1 this is the plain dense method."""
    size = len(matrix)
    lower = [[0.0] * size for _ in range(size)]
    for row in range(size):
        start = max(0, row - bandwidth)
        for column in range(start, row + 1):
            total = matrix[row][column]
            for inner in range(start, column):
                total -= lower[row][inner] * lower[column][inner]
            if row == column:
                if total <= 0.0:
                    raise CalculatorError(
                        "The stiffness matrix is not positive definite; the "
                        "supports do not hold the beam."
                    )
                lower[row][row] = math.sqrt(total)
            else:
                lower[row][column] = total / lower[column][column]
    return lower


def _cholesky_solve(lower: list[list[float]], bandwidth: int, rhs: list[float]) -> list[float]:
    size = len(lower)
    forward = [0.0] * size
    for row in range(size):
        total = rhs[row]
        for column in range(max(0, row - bandwidth), row):
            total -= lower[row][column] * forward[column]
        forward[row] = total / lower[row][row]
    solution = [0.0] * size
    for row in range(size - 1, -1, -1):
        total = forward[row]
        for below in range(row + 1, min(size, row + bandwidth + 1)):
            total -= lower[below][row] * solution[below]
        solution[row] = total / lower[row][row]
    return solution


def _lowest_mode(
    stiffness: list[list[float]], mass: list[list[float]], lower: list[list[float]], bandwidth: int
) -> tuple[float, float, int, bool]:
    """Smallest eigenvalue of K φ = ω² M φ by inverse iteration with the Rayleigh quotient.

    Returns (ω², relative residual ‖Kφ - ω²Mφ‖/‖Kφ‖, iterations, converged). Stops when the
    M-normalised mode shape changes by less than EIGEN_TOLERANCE (relative to its largest entry),
    or when the change is below EIGEN_STALL_LIMIT and no longer halves (rounding noise)."""
    size = len(stiffness)
    vector = [1.0] * size
    eigenvalue = 0.0
    previous_change = math.inf
    converged = False
    iterations = 0
    while iterations < EIGEN_MAX_ITERATIONS:
        iterations += 1
        load = _matvec(mass, bandwidth, vector)
        new = _cholesky_solve(lower, bandwidth, load)
        mass_new = _matvec(mass, bandwidth, new)
        norm_squared = _dot(new, mass_new)
        # Rayleigh quotient: newᵀ K new / newᵀ M new, and K new = load.
        eigenvalue = _dot(new, load) / norm_squared
        scale = 1.0 / math.sqrt(norm_squared)
        new = [item * scale for item in new]
        peak = max(abs(item) for item in new)
        change = max(abs(a - b) for a, b in zip(new, vector, strict=True)) / peak
        vector = new
        if change <= EIGEN_TOLERANCE or (
            change <= EIGEN_STALL_LIMIT and change >= 0.5 * previous_change
        ):
            converged = True
            break
        previous_change = change
    k_vector = _matvec(stiffness, bandwidth, vector)
    m_vector = _matvec(mass, bandwidth, vector)
    residual = math.sqrt(
        sum((a - eigenvalue * b) ** 2 for a, b in zip(k_vector, m_vector, strict=True))
    )
    residual /= math.sqrt(_dot(k_vector, k_vector))
    return eigenvalue, residual, iterations, converged


def beam_fe_solution(support: str, elements: int) -> dict[str, Any]:
    """Dimensionless beam (L = 1, EI = 1, ρA = 1, F = 1) with ``elements`` equal Hermite elements.

    Returns the deflection under the unit force (tip of a cantilever, centre of a fixed-fixed
    bridge), the lowest eigenvalue ω̂² of K φ = ω̂² M φ, the relative residual of that mode, the
    number of inverse iterations and whether they converged. Physical values follow from
    δ = δ̂ · F L³/(E I) and ω² = ω̂² · E I/(ρ A L⁴)."""
    if support not in (CANTILEVER, FIXED_FIXED):
        raise CalculatorError(f"Unknown support {support!r}")
    if elements < 1 or elements > FEM_MAX_ELEMENTS:
        raise CalculatorError(f"The number of elements must be between 1 and {FEM_MAX_ELEMENTS}")
    if support == FIXED_FIXED and elements % 2:
        raise CalculatorError(
            "A fixed-fixed bridge needs an even number of elements, so that a "
            "node sits at the centre where the force acts."
        )
    h = 1.0 / elements
    size = 2 * (elements + 1)
    k_full = [[0.0] * size for _ in range(size)]
    m_full = [[0.0] * size for _ in range(size)]
    k_element, m_element = _element_matrices(h)
    for element in range(elements):
        base = 2 * element
        for a in range(4):
            for b in range(4):
                k_full[base + a][base + b] += k_element[a][b]
                m_full[base + a][base + b] += m_element[a][b]
    if support == CANTILEVER:
        fixed = {0, 1}
        load_dof = 2 * elements  # deflection of the last node
    else:
        fixed = {0, 1, size - 2, size - 1}
        load_dof = elements  # deflection of the centre node, number elements/2
    keep = [dof for dof in range(size) if dof not in fixed]
    stiffness = [[k_full[i][j] for j in keep] for i in keep]
    mass = [[m_full[i][j] for j in keep] for i in keep]
    bandwidth = max(_bandwidth(stiffness), _bandwidth(mass))
    lower = _cholesky(stiffness, bandwidth)
    load_index = keep.index(load_dof)
    force = [0.0] * len(keep)
    force[load_index] = 1.0
    displacement = _cholesky_solve(lower, bandwidth, force)
    eigenvalue, residual, iterations, converged = _lowest_mode(stiffness, mass, lower, bandwidth)
    return {
        "deflection": displacement[load_index],
        "eigenvalue": eigenvalue,
        "residual": residual,
        "iterations": iterations,
        "converged": converged,
        "dofs": len(keep),
    }


def _beam_fem(values: dict[str, Any]) -> dict[str, Any]:
    support = values["support"]
    elements = _whole(values["elements"], "The number of elements")
    length, width, thickness, modulus, inertia = _beam(values)
    density = values["density"]
    force = values["force"] * UN
    rigidity = modulus * inertia
    per_length = density * width * thickness
    deflection_scale = force * length**3 / rigidity
    frequency_scale = math.sqrt(rigidity / (per_length * length**4)) / (2.0 * math.pi)
    if support == CANTILEVER:
        exact_deflection, root = 1.0 / 3.0, CANTILEVER_ROOTS[0]
    else:
        exact_deflection, root = 1.0 / 192.0, FIXED_FIXED_ROOTS[0]
    solution = beam_fe_solution(support, elements)
    deflection = solution["deflection"] * deflection_scale
    f1 = math.sqrt(solution["eigenvalue"]) * frequency_scale
    f1_exact = root**2 * frequency_scale
    warnings = _beam_warnings(length, width, thickness)
    if not solution["converged"]:
        warnings.append(
            f"The search for f1 stopped after {solution['iterations']} rounds without settling; f1 "
            "may be inaccurate."
        )
    if solution["residual"] > RESIDUAL_LIMIT:
        warnings.append(
            f"The vibration shape fulfils its equation only to {solution['residual']:.2g} (it "
            f"should be below {RESIDUAL_LIMIT:g}); f1 may be inaccurate."
        )
    points = []
    rows = []
    for mesh in FEM_MESHES:
        if support == FIXED_FIXED and mesh % 2:
            continue
        check = beam_fe_solution(support, mesh)
        deflection_error = (check["deflection"] / exact_deflection - 1.0) * 100.0
        frequency_error = (math.sqrt(check["eigenvalue"]) / root**2 - 1.0) * 100.0
        points.append([float(mesh), frequency_error])
        rows.append(
            [
                mesh,
                check["deflection"] * deflection_scale / UM,
                deflection_error,
                math.sqrt(check["eigenvalue"]) * frequency_scale / KHZ,
                frequency_error,
            ]
        )
    return {
        "deflection": deflection / UM,
        "deflection_closed_form": exact_deflection * deflection_scale / UM,
        "deflection_difference": (solution["deflection"] / exact_deflection - 1.0) * 100.0,
        "f1": f1 / KHZ,
        "f1_closed_form": f1_exact / KHZ,
        "f1_difference": (math.sqrt(solution["eigenvalue"]) / root**2 - 1.0) * 100.0,
        "iterations": float(solution["iterations"]),
        "residual": solution["residual"],
        "warnings": warnings,
        "series": [
            {
                "name": "Mesh check: f1 difference to the closed form",
                "xLabel": "Number of elements",
                "xUnit": "",
                "yLabel": "f1 difference",
                "yUnit": "%",
                "points": points,
            }
        ],
        "table": {
            "columns": [
                "Elements",
                "Deflection (µm)",
                "Deflection difference (%)",
                "f1 (kHz)",
                "f1 difference (%)",
            ],
            "rows": rows,
        },
    }


register(
    Calculator(
        id="mems-beam-fem",
        title="Beam finite elements: deflection, f1 and mesh check",
        area=AREA,
        label="simulated",
        milestone=MILESTONE,
        summary="The same beams, cut into short pieces (finite elements) and solved numerically. "
        "The mesh check repeats this with 2 to 32 pieces: the answer must settle.",
        formula=(
            "Hermite cubic elements, 2 DOFs per node (deflection w, slope θ). Element stiffness "
            "(EI/h³)[[12, 6h, -12, 6h], [6h, 4h², -6h, 2h²], [-12, -6h, 12, -6h], "
            "[6h, 2h², -6h, 4h²]]; consistent mass (ρA h/420)[[156, 22h, 54, -13h], "
            "[22h, 4h², 13h, -3h²], [54, 13h, 156, -22h], [-13h, -3h², -22h, 4h²]]. "
            "Static: K u = F (Cholesky). f1 from K φ = ω² M φ by inverse iteration with the "
            "Rayleigh quotient; f1 = ω/(2π). Closed forms: δ = F L³/(3EI) or F L³/(192EI), "
            "f1 = λ1²/(2π L²) √(EI/(ρA)) with λ1 = 1.8751 or 4.7300."
        ),
        limits=(
            "Same beam theory as the closed forms: Euler-Bernoulli, slender, small deflection, "
            "ideal clamps, no residual stress, in vacuum.",
            "Up to 100 elements; a fixed-fixed bridge needs an even number (node at the centre).",
            "For a point force at a node, Hermite elements give the exact nodal deflection, so the "
            "deflection difference is only rounding.",
            "With the consistent mass matrix f1 is never below the exact value and comes closer "
            "with every refinement; the relative residual of the mode is reported and should be "
            "below 1e-6.",
        ),
        sources=(SRC_COOK, SRC_ROARK, SRC_BLEVINS, SRC_ROOTS),
        inputs=(
            Input("support", "Supports and load", kind="choice", choices=(CANTILEVER, FIXED_FIXED)),
            Input(
                "elements",
                "Number of elements",
                "",
                minimum=1,
                maximum=FEM_MAX_ELEMENTS,
                help="A whole number; even for a fixed-fixed bridge.",
            ),
            LENGTH,
            WIDTH,
            THICKNESS,
            MODULUS,
            DENSITY,
            FORCE,
        ),
        outputs=(
            Output("deflection", "Deflection under the force (finite elements)", "µm"),
            Output("deflection_closed_form", "Deflection, closed form", "µm", origin="formula"),
            Output("deflection_difference", "Deflection difference to the closed form", "%"),
            Output("f1", "First natural frequency f1 (finite elements)", "kHz"),
            Output(
                "f1_closed_form", "First natural frequency, closed form", "kHz", origin="formula"
            ),
            Output("f1_difference", "f1 difference to the closed form", "%"),
            Output("iterations", "Inverse iterations", ""),
            Output("residual", "Relative residual of the mode ‖Kφ - ω²Mφ‖/‖Kφ‖", ""),
        ),
        compute=_beam_fem,
        examples=(
            Example(
                "Cantilever, 16 elements, L = 200 µm, w = 10 µm, t = 2 µm, E = 120 GPa, "
                "ρ = 2500 kg/m³, F = 1 µN",
                {
                    "support": CANTILEVER,
                    "elements": 16,
                    "length": 200,
                    "width": 10,
                    "thickness": 2,
                    "youngs_modulus": 120,
                    "density": 2500,
                    "force": 1,
                },
                {
                    "deflection": 3.3333333,
                    "deflection_closed_form": 3.3333333,
                    "f1": 55.959121,
                    "f1_closed_form": 55.959121,
                },
                1e-5,
                "Hand calculation of the closed forms: EI = 8e-13 N m², δ = 1e-6·8e-12/(3·8e-13) "
                "= 3.33333 µm; f1 = 55.959121 kHz as in mems-cantilever-resonance. The "
                "finite-element deflection is nodally exact; its f1 lies within 1e-5 at 16 "
                "elements.",
            ),
            Example(
                "Bridge, 16 elements, same beam, F = 5 µN",
                {
                    "support": FIXED_FIXED,
                    "elements": 16,
                    "length": 200,
                    "width": 10,
                    "thickness": 2,
                    "youngs_modulus": 120,
                    "density": 2500,
                    "force": 5,
                },
                {
                    "deflection": 0.26041667,
                    "deflection_closed_form": 0.26041667,
                    "f1": 356.08190,
                    "f1_closed_form": 356.08190,
                },
                1e-4,
                "Hand calculation of the closed forms as in mems-bridge: δ = 5e-6/19.2 = "
                "0.260417 µm, f1 = 356.0819 kHz. The finite-element f1 lies within 1e-4 at 16 "
                "elements.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# Plates (membranes)
# ---------------------------------------------------------------------------------------------


def _plate(values: dict[str, Any]) -> tuple[float, float, float, float]:
    thickness = values["thickness"] * UM
    modulus = values["youngs_modulus"] * GPA
    poisson = values["poisson_ratio"]
    rigidity = modulus * thickness**3 / (12.0 * (1.0 - poisson**2))
    return thickness, modulus, poisson, rigidity


def _plate_warnings(span: float, thickness: float, deflection: float, span_name: str) -> list[str]:
    warnings = []
    if span < 10.0 * thickness:
        warnings.append(
            f"The {span_name} is less than 10 times the thickness. This is a thick plate: it bends "
            "further than the thin-plate formula says."
        )
    if deflection > 0.3 * thickness:
        warnings.append(
            f"The centre deflection is {deflection / thickness:.2g} times the thickness "
            "(more than about 0.3): the membrane also stretches and becomes stiffer, so the real "
            "deflection is smaller than this result."
        )
    return warnings


MEMBRANE_PRESSURE = _positive(
    "pressure", "Pressure difference p", "kPa", "Uniform pressure difference across the membrane."
)
PLATE_THICKNESS = _positive("thickness", "Membrane thickness t", "µm")


def _membrane_square(values: dict[str, Any]) -> dict[str, Any]:
    side = values["side"] * UM
    thickness, _modulus, poisson, rigidity = _plate(values)
    pressure = values["pressure"] * KPA
    deflection = SQUARE_DEFLECTION * pressure * side**4 / rigidity
    edge_stress = 6.0 * SQUARE_EDGE_MOMENT * pressure * side**2 / thickness**2
    warnings = _plate_warnings(side, thickness, deflection, "side")
    return {
        "deflection": deflection / UM,
        "edge_stress": edge_stress / MPA,
        "edge_stress_parallel": poisson * edge_stress / MPA,
        "flexural_rigidity": rigidity,
        "deflection_ratio": deflection / thickness,
        "warnings": warnings,
    }


register(
    Calculator(
        id="mems-membrane-square",
        title="Square membrane (clamped plate) under pressure",
        area=AREA,
        milestone=MILESTONE,
        summary="How far a square membrane, held on all four edges, bends under pressure, and the "
        "largest stress, which is at the middle of each edge.",
        formula=(
            "D = E t³/(12(1 - ν²)). Centre deflection w0 = 0.00126 p a⁴/D (a = side). Moment at "
            "the middle of each edge M = -0.0513 p a², so the surface stress there, normal to "
            "the edge, is σ = 6·0.0513 p a²/t² = 0.3078 p a²/t² (the largest stress in the "
            "plate). Along the edge σ_par = ν σ, because the clamped edge cannot bend along "
            "itself."
        ),
        limits=(
            "Kirchhoff thin plate: side above about 10 t.",
            "Small deflection: w0 below about 0.3 t; above it the membrane stretches and linear "
            "theory underestimates the stiffness.",
            "Isotropic material (silicon is anisotropic: use an effective E and ν for your "
            "orientation), no residual stress (a tensile nitride membrane needs membrane theory), "
            "ideal clamped edges.",
            "The table coefficients have three significant digits (about 0.4 %).",
        ),
        sources=(SRC_PLATES,),
        inputs=(
            _positive("side", "Side length a", "µm", "Full side of the square, clamp to clamp."),
            PLATE_THICKNESS,
            MODULUS,
            POISSON,
            MEMBRANE_PRESSURE,
        ),
        outputs=(
            Output("deflection", "Centre deflection w0", "µm"),
            Output("edge_stress", "Stress at the middle of an edge, normal to the edge", "MPa"),
            Output(
                "edge_stress_parallel", "Stress at the middle of an edge, along the edge", "MPa"
            ),
            Output("flexural_rigidity", "Flexural rigidity D", "N·m"),
            Output("deflection_ratio", "w0/t", ""),
        ),
        compute=_membrane_square,
        examples=(
            Example(
                "a = 1000 µm, t = 10 µm, E = 150 GPa, ν = 0.25, p = 10 kPa",
                {
                    "side": 1000,
                    "thickness": 10,
                    "youngs_modulus": 150,
                    "poisson_ratio": 0.25,
                    "pressure": 10,
                },
                {
                    "deflection": 0.945,
                    "edge_stress": 30.78,
                    "edge_stress_parallel": 7.695,
                    "flexural_rigidity": 1.3333333e-5,
                    "deflection_ratio": 0.0945,
                },
                1e-6,
                "Hand calculation: D = 150e9·1e-15/(12·0.9375) = 1.33333e-5 N m; "
                "w0 = 0.00126·1e4·1e-12/1.33333e-5 = 0.945 µm; σ = 0.3078·1e4·(1e-3/1e-5)² = "
                "30.78 MPa; σ_par = 0.25·30.78 = 7.695 MPa.",
            ),
        ),
    )
)


def _membrane_circular(values: dict[str, Any]) -> dict[str, Any]:
    radius = values["radius"] * UM
    thickness, _modulus, poisson, rigidity = _plate(values)
    pressure = values["pressure"] * KPA
    deflection = pressure * radius**4 / (64.0 * rigidity)
    edge_stress = 0.75 * pressure * radius**2 / thickness**2
    centre_stress = 3.0 * (1.0 + poisson) * pressure * radius**2 / (8.0 * thickness**2)
    warnings = _plate_warnings(2.0 * radius, thickness, deflection, "diameter")
    points = [
        [r / UM, pressure * (radius**2 - r * r) ** 2 / (64.0 * rigidity) / UM]
        for r in _grid(radius)
    ]
    return {
        "deflection": deflection / UM,
        "edge_stress": edge_stress / MPA,
        "centre_stress": centre_stress / MPA,
        "flexural_rigidity": rigidity,
        "deflection_ratio": deflection / thickness,
        "warnings": warnings,
        "series": [
            {
                "name": "Deflection profile",
                "xLabel": "Distance from the centre",
                "xUnit": "µm",
                "yLabel": "Deflection",
                "yUnit": "µm",
                "points": points,
            }
        ],
    }


register(
    Calculator(
        id="mems-membrane-circular",
        title="Circular membrane (clamped plate) under pressure",
        area=AREA,
        milestone=MILESTONE,
        summary="How far a round membrane, held all around its edge, bends under pressure, and the "
        "stress at the edge and at the centre.",
        formula=(
            "D = E t³/(12(1 - ν²)). w(r) = p (a² - r²)²/(64 D) with a = radius, so the centre "
            "deflection is w0 = p a⁴/(64 D). Radial surface stress at the edge σ = 3 p a²/(4 t²) "
            "(the largest); at the centre σ = 3(1 + ν) p a²/(8 t²)."
        ),
        limits=(
            "Kirchhoff thin plate: diameter above about 10 t.",
            "Small deflection: w0 below about 0.3 t; above it the membrane stretches and linear "
            "theory underestimates the stiffness.",
            "Isotropic material, no residual stress, ideal clamped edge.",
        ),
        sources=(SRC_PLATES,),
        inputs=(
            _positive("radius", "Radius a (half the diameter)", "µm"),
            PLATE_THICKNESS,
            MODULUS,
            POISSON,
            MEMBRANE_PRESSURE,
        ),
        outputs=(
            Output("deflection", "Centre deflection w0", "µm"),
            Output("edge_stress", "Radial stress at the edge", "MPa"),
            Output("centre_stress", "Stress at the centre", "MPa"),
            Output("flexural_rigidity", "Flexural rigidity D", "N·m"),
            Output("deflection_ratio", "w0/t", ""),
        ),
        compute=_membrane_circular,
        examples=(
            Example(
                "a = 500 µm, t = 10 µm, E = 150 GPa, ν = 0.25, p = 10 kPa",
                {
                    "radius": 500,
                    "thickness": 10,
                    "youngs_modulus": 150,
                    "poisson_ratio": 0.25,
                    "pressure": 10,
                },
                {
                    "deflection": 0.732421875,
                    "edge_stress": 18.75,
                    "centre_stress": 11.71875,
                    "flexural_rigidity": 1.3333333e-5,
                },
                1e-6,
                "Hand calculation: D = 1.33333e-5 N m; w0 = 1e4·(5e-4)⁴/(64·1.33333e-5) = "
                "6.25e-10/8.53333e-4 = 0.7324219 µm; σ_edge = 0.75·1e4·2500 = 18.75 MPa; "
                "σ_centre = 3·1.25·1e4·2500/8 = 11.71875 MPa.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-pull-in
# ---------------------------------------------------------------------------------------------


def _gap_closing(target: float) -> float:
    """Smallest root ξ in [0, 1/3] of ξ (1 - ξ)² = target, for 0 <= target < 4/27 (bisection;
    the left side rises monotonically on [0, 1/3])."""
    if target <= 0.0:
        return 0.0
    low, high = 0.0, 1.0 / 3.0
    for _ in range(200):
        middle = 0.5 * (low + high)
        if middle <= low or middle >= high:
            break
        if middle * (1.0 - middle) ** 2 < target:
            low = middle
        else:
            high = middle
    return 0.5 * (low + high)


def _pull_in(values: dict[str, Any]) -> dict[str, Any]:
    stiffness = values["spring_constant"]
    gap = values["gap"] * UM
    area = values["area"] * UM2
    permittivity = EPSILON_0 * values["relative_permittivity"]
    pull_in = math.sqrt(8.0 * stiffness * gap**3 / (27.0 * permittivity * area))
    rest = permittivity * area / gap
    warnings = []
    if math.sqrt(area) < 10.0 * gap:
        warnings.append(
            "The plate is less than 10 gaps wide: fringing fields add force, so the "
            "real pull-in voltage is lower than this."
        )
    result: dict[str, Any] = {
        "pull_in_voltage": pull_in,
        "pull_in_travel": gap / 3.0 / UM,
        "capacitance_rest": rest / FF,
        "capacitance_pull_in": 1.5 * rest / FF,
        "notes": {},
    }
    voltage = values.get("voltage")
    if voltage is None:
        result["displacement"] = None
        result["notes"]["displacement"] = "enter an applied voltage to get the displacement"
    elif voltage >= pull_in:
        result["displacement"] = None
        result["notes"]["displacement"] = (
            "at or above the pull-in voltage there is no stable position"
        )
        warnings.append(
            f"{voltage:g} V is at or above the pull-in voltage ({pull_in:.4g} V): the "
            "plate snaps down onto the electrode."
        )
    else:
        ratio = _gap_closing(permittivity * area * voltage**2 / (2.0 * stiffness * gap**3))
        result["displacement"] = ratio * gap / UM
    points = []
    for ratio in _grid(1.0 / 3.0, 200):
        volts = math.sqrt(
            2.0 * stiffness * gap**3 * ratio * (1.0 - ratio) ** 2 / (permittivity * area)
        )
        points.append([volts, ratio * gap / UM])
    result["warnings"] = warnings
    result["series"] = [
        {
            "name": "Stable position against voltage",
            "xLabel": "Voltage",
            "xUnit": "V",
            "yLabel": "Displacement",
            "yUnit": "µm",
            "points": points,
        }
    ]
    return result


register(
    Calculator(
        id="mems-pull-in",
        title="Pull-in (snap-down) of a parallel-plate actuator",
        area=AREA,
        milestone=MILESTONE,
        summary="A voltage pulls a spring-held plate towards an electrode. Above the pull-in "
        "voltage the spring loses and the plate snaps down.",
        formula=(
            "Force balance k x = ε A V²/(2 (g0 - x)²), ε = εr ε0. Stable only for x < g0/3; "
            "pull-in at x = g0/3 and V_pi = √(8 k g0³/(27 ε A)). C0 = ε A/g0; at pull-in C = 1.5 "
            "C0. Below V_pi the position solves x (g0 - x)² = ε A V²/(2k)."
        ),
        limits=(
            "Rigid plate that stays parallel, linear spring, quasi-static (DC) voltage.",
            "Fringing fields neglected: valid for plates much wider than the gap.",
            "No dielectric layer on the electrodes, no charging; for a bending beam use an "
            "effective k and area, which is approximate.",
        ),
        sources=(SRC_NATHANSON, SRC_SENTURIA, SRC_CODATA),
        inputs=(
            _positive("spring_constant", "Spring constant k", "N/m"),
            _positive("gap", "Gap g0 at rest", "µm"),
            _positive("area", "Electrode overlap area A", "µm²", "1 mm² = 1 000 000 µm²."),
            PERMITTIVITY,
            Input(
                "voltage",
                "Applied voltage V (optional)",
                "V",
                minimum=0.0,
                optional=True,
                help="Leave empty if you only want the pull-in values.",
            ),
        ),
        outputs=(
            Output("pull_in_voltage", "Pull-in voltage V_pi", "V"),
            Output("pull_in_travel", "Travel at pull-in (g0/3)", "µm"),
            Output("capacitance_rest", "Capacitance at rest C0", "fF"),
            Output("capacitance_pull_in", "Capacitance at pull-in", "fF"),
            Output("displacement", "Displacement at the applied voltage", "µm"),
        ),
        compute=_pull_in,
        examples=(
            Example(
                "k = 1 N/m, g0 = 2 µm, A = 100 µm × 100 µm, vacuum, V = 3 V",
                {
                    "spring_constant": 1,
                    "gap": 2,
                    "area": 10000,
                    "relative_permittivity": 1,
                    "voltage": 3,
                },
                {
                    "pull_in_voltage": 5.1740872,
                    "pull_in_travel": 0.66666667,
                    "capacitance_rest": 44.270939,
                    "capacitance_pull_in": 66.406409,
                    "displacement": 0.1117485,
                },
                1e-5,
                "Hand calculation: V_pi² = 8·1·8e-18/(27·8.8541878e-12·1e-8) = "
                "6.4e-17/2.3906307e-18 = 26.771178, V_pi = 5.17409 V; C0 = "
                "8.8541878e-12·1e-8/2e-6 = 44.2709 fF; at 3 V: x(2 - x)² = 0.39843846 µm³, "
                "solved by hand iteration: x = 0.111748 µm.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-squeeze-film
# ---------------------------------------------------------------------------------------------


def squeeze_film_beta(aspect: float) -> float:
    """β(η) = 1 - (192/π⁵) η Σ_{n odd} tanh(nπ/(2η))/n⁵ for η = width/length <= 1.

    This is the finite-length factor of the incompressible squeeze film of a rectangle: the
    pressure obeys the same equation as Prandtl's torsion stress function, so β is the
    rectangle's torsion series (Timoshenko and Goodier). β -> 1 for a long plate, β(1) = 0.4217."""
    if not 0.0 < aspect <= 1.0:
        raise CalculatorError("The width/length ratio must be above 0 and at most 1")
    total = 0.0
    for n in range(1, 4001, 2):
        total += math.tanh(n * math.pi / (2.0 * aspect)) / n**5
    return 1.0 - 192.0 / math.pi**5 * aspect * total


def _slip_warning(gap: float, viscosity: float, ambient: float | None) -> str | None:
    """A sentence when the gas slips so much along the walls that the damping is over 10 % off."""
    path = AIR_MEAN_FREE_PATH * NORMAL_PRESSURE / (ambient or NORMAL_PRESSURE)
    slip = 1.0 + SLIP_FACTOR * (path / gap) ** SLIP_EXPONENT
    if slip <= 1.1:
        return None
    where = "at this pressure" if ambient else "at normal pressure"
    return (
        f"Narrow gap: in air {where} a molecule flies about {path / UM:.2g} µm before it hits "
        f"another one (the mean free path), that is {path / gap:.2g} times the gap. The gas then "
        f"slips along the walls and the real damping is only about {100.0 / slip:.2g} % of this "
        f"result. To include this, enter the effective viscosity {viscosity / slip * 1e6:.3g} "
        "µPa·s; if your viscosity is already an effective one, ignore this message."
    )


def _squeeze_film(values: dict[str, Any]) -> dict[str, Any]:
    length = values["length"] * UM
    width = values["width"] * UM
    gap = values["gap"] * UM
    viscosity = values["viscosity"] * 1e-6
    warnings = []
    if width > length:
        length, width = width, length
        warnings.append("Width and length were swapped so that the width is the shorter side.")
    beta = squeeze_film_beta(width / length)
    long_plate = viscosity * length * width**3 / gap**3
    damping = long_plate * beta
    if gap > 0.1 * width:
        warnings.append(
            "The gap is more than a tenth of the plate width: the formula is made for thin gas "
            "films, and the flow around the edges adds damping that it leaves out."
        )
    notes: dict[str, str] = {}
    result: dict[str, Any] = {
        "damping_coefficient": damping,
        "damping_long_plate": long_plate,
        "beta": beta,
        "notes": notes,
    }
    frequency = values.get("frequency")
    ambient = values.get("ambient_pressure")
    if frequency is not None and ambient is not None:
        omega = 2.0 * math.pi * frequency * KHZ
        squeeze = 12.0 * viscosity * omega * width**2 / (ambient * MBAR * gap**2)
        result["squeeze_number"] = squeeze
        if squeeze > 1.0:
            warnings.append(
                f"The squeeze number is {squeeze:.3g} (above 1): the plate moves so fast that the "
                "gas is compressed instead of pushed out. It then also acts as a spring, and the "
                "real damping is lower than this result."
            )
    else:
        result["squeeze_number"] = None
        notes["squeeze_number"] = "enter the frequency and the ambient pressure to check it"
    slip = _slip_warning(gap, viscosity, None if ambient is None else ambient * MBAR)
    if slip is not None:
        warnings.append(slip)
    stiffness = values.get("spring_constant")
    mass = values.get("mass")
    if stiffness is not None and mass is not None:
        critical = math.sqrt(stiffness * mass * UG)
        result["quality_factor"] = critical / damping
        result["damping_ratio"] = damping / (2.0 * critical)
    else:
        result["quality_factor"] = None
        result["damping_ratio"] = None
        notes["quality_factor"] = notes["damping_ratio"] = "enter spring constant and mass"
    points = [
        [gap * factor / UM, damping / factor**3]
        for factor in [0.5 + 1.5 * index / (SERIES_POINTS - 1) for index in range(SERIES_POINTS)]
    ]
    result["warnings"] = warnings
    result["series"] = [
        {
            "name": "Damping coefficient against gap",
            "xLabel": "Gap",
            "xUnit": "µm",
            "yLabel": "Damping coefficient",
            "yUnit": "N·s/m",
            "points": points,
        }
    ]
    return result


register(
    Calculator(
        id="mems-squeeze-film",
        title="Squeeze-film damping of a rectangular plate",
        area=AREA,
        milestone=MILESTONE,
        summary="A plate that moves towards a surface must push the gas out of the gap. How much "
        "this brakes it (damping b), and how long it keeps vibrating (quality factor Q).",
        formula=(
            "b = μ L w³/g³ · β(w/L), w = shorter side, L = longer side. Long plate (L >> w): β = "
            "1, from p(y) = 6 μ v (w²/4 - y²)/g³. Finite plate: β(η) = 1 - (192/π⁵) η Σ_{n odd} "
            "tanh(nπ/(2η))/n⁵ (square: β = 0.4217). Squeeze number σ = 12 μ ω w²/(p_a g²). Q = "
            "√(k m)/b, damping ratio ζ = b/(2√(k m))."
        ),
        limits=(
            "Incompressible gas film: squeeze number well below 1 (low frequency); at higher "
            "frequency the gas also acts as a spring.",
            "Continuum flow: gap much larger than the mean free path of the gas (about 0.07 µm "
            "in air at atmospheric pressure). At low pressure or in small gaps the damping is "
            "lower; a warning gives an effective viscosity for air.",
            "Rigid plate moving normal to the substrate, gap much smaller than the plate, pressure "
            "equal to ambient at the edges, no holes in the plate.",
        ),
        sources=(SRC_BAO, SRC_SENTURIA, SRC_TORSION, SRC_VEIJOLA),
        inputs=(
            _positive("length", "Plate length L (longer side)", "µm"),
            _positive("width", "Plate width w (shorter side)", "µm"),
            _positive("gap", "Gap g", "µm"),
            _positive(
                "viscosity",
                "Gas viscosity μ",
                "µPa·s",
                "Dynamic viscosity of the gas at your temperature, from your data (air near "
                "room temperature is about 18 µPa·s).",
            ),
            _positive("frequency", "Frequency of the motion (optional)", "kHz", optional=True),
            _positive("ambient_pressure", "Ambient pressure p_a (optional)", "mbar", optional=True),
            _positive("spring_constant", "Spring constant k (optional)", "N/m", optional=True),
            _positive("mass", "Moving mass m (optional)", "µg", optional=True),
        ),
        outputs=(
            Output("damping_coefficient", "Damping coefficient b", "N·s/m"),
            Output("damping_long_plate", "Damping coefficient, long-plate limit (β = 1)", "N·s/m"),
            Output("beta", "Finite-length factor β(w/L)", ""),
            Output("squeeze_number", "Squeeze number σ", ""),
            Output("quality_factor", "Quality factor Q", ""),
            Output("damping_ratio", "Damping ratio ζ", ""),
        ),
        compute=_squeeze_film,
        examples=(
            Example(
                "L = 1000 µm, w = 100 µm, g = 2 µm, μ = 18 µPa·s, 10 kHz, 1013.25 mbar, "
                "k = 100 N/m, m = 10 µg",
                {
                    "length": 1000,
                    "width": 100,
                    "gap": 2,
                    "viscosity": 18,
                    "frequency": 10,
                    "ambient_pressure": 1013.25,
                    "spring_constant": 100,
                    "mass": 10,
                },
                {
                    "damping_coefficient": 2.1081940e-3,
                    "damping_long_plate": 2.25e-3,
                    "beta": 0.93697511,
                    "squeeze_number": 0.33485518,
                    "quality_factor": 0.47433965,
                    "damping_ratio": 1.0540970,
                },
                1e-5,
                "Hand calculation: b∞ = 18e-6·1e-3·1e-12/8e-18 = 2.25e-3 N s/m; "
                "β = 1 - 0.62741062·0.1·1.00452376 = 0.93697511 (Σ 1/n⁵ over odd n = (31/32)ζ(5)); "
                "σ = 12·18e-6·62831.85·1e-8/(101325·4e-12) = 0.334855; Q = √(100·1e-8)/b = "
                "1e-3/2.108194e-3 = 0.47434.",
            ),
            Example(
                "Square plate 100 µm × 100 µm, g = 2 µm, μ = 18 µPa·s",
                {"length": 100, "width": 100, "gap": 2, "viscosity": 18},
                {
                    "beta": 0.42173104,
                    "damping_coefficient": 9.4889485e-5,
                    "damping_long_plate": 2.25e-4,
                },
                1e-5,
                "Hand calculation: Σ tanh(nπ/2)/n⁵ = 0.91715234 + 0.99983861/243 + 0.00040854 = "
                "0.92167543; β = 1 - 0.62741062·0.92167543 = 0.4217310, i.e. 3 × the torsion "
                "constant 0.1406 a⁴ of a square bar (Timoshenko and Goodier).",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-comb-drive
# ---------------------------------------------------------------------------------------------


def _comb_drive(values: dict[str, Any]) -> dict[str, Any]:
    gaps = _whole(values["gaps"], "The number of gaps")
    thickness = values["thickness"] * UM
    gap = values["gap"] * UM
    voltage = values["voltage"]
    permittivity = EPSILON_0 * values["relative_permittivity"]
    gradient = gaps * permittivity * thickness / gap  # dC/dx, F/m
    force = 0.5 * voltage**2 * gradient
    warnings = []
    if thickness < 2.0 * gap:
        warnings.append(
            "The structure is less than twice as thick as the gap: fringing fields "
            "add a noticeable part of the force, which this formula leaves out."
        )
    notes: dict[str, str] = {}
    result: dict[str, Any] = {
        "force": force / UN,
        "capacitance_gradient": gradient * UM / FF,
        "notes": notes,
    }
    overlap = values.get("overlap")
    if overlap is None:
        result["capacitance"] = None
        notes["capacitance"] = "enter the overlap to get the capacitance"
    else:
        result["capacitance"] = gradient * overlap * UM / FF
        if overlap * UM < 2.0 * gap:
            warnings.append(
                "The overlap is shorter than two gaps: fringing at the finger tips "
                "matters and the force is not yet independent of the position."
            )
    stiffness = values.get("spring_constant")
    if stiffness is None:
        result["displacement"] = None
        notes["displacement"] = "enter the spring constant to get the displacement"
    else:
        result["displacement"] = force / stiffness / UM
    result["warnings"] = warnings
    return result


register(
    Calculator(
        id="mems-comb-drive",
        title="Comb drive: force and capacitance",
        area=AREA,
        milestone=MILESTONE,
        summary="Two combs with fingers between each other: a voltage pulls them together with a "
        "force that does not depend on the position.",
        formula=(
            "Counting convention: n = number of finger gaps that overlap (a moving finger between "
            "two fixed fingers forms 2 gaps). Each gap has C = ε t x/g, ε = εr ε0, x = overlap, so "
            "dC/dx = n ε t/g and F = ½ V² dC/dx = n ε t V²/(2g). For N moving fingers each between "
            "two fixed fingers, n = 2N and F = N ε t V²/g. Displacement x = F/k."
        ),
        limits=(
            "Parallel-plate fields between the finger sides; fringing fields neglected (structure "
            "thickness and overlap several gaps).",
            "Force along the fingers only; the sideways (lateral) instability of the fingers is "
            "not checked.",
            "Linear spring, quasi-static voltage.",
        ),
        sources=(SRC_TANG, SRC_SENTURIA, SRC_CODATA),
        inputs=(
            Input(
                "gaps",
                "Number of overlapping finger gaps n",
                "",
                minimum=1,
                help="Count the gaps, not the fingers: one moving finger between two fixed "
                "fingers gives 2 gaps.",
            ),
            _positive("thickness", "Structure thickness t (finger height)", "µm"),
            _positive("gap", "Gap between neighbouring fingers g", "µm"),
            Input("voltage", "Voltage V", "V", minimum=0.0),
            PERMITTIVITY,
            _positive("overlap", "Finger overlap x0 (optional)", "µm", optional=True),
            _positive(
                "spring_constant",
                "Spring constant along the fingers k (optional)",
                "N/m",
                optional=True,
            ),
        ),
        outputs=(
            Output("force", "Force F", "µN"),
            Output(
                "capacitance_gradient", "Capacitance change per µm of engagement dC/dx", "fF/µm"
            ),
            Output("capacitance", "Capacitance at the overlap", "fF"),
            Output("displacement", "Displacement x = F/k", "µm"),
        ),
        compute=_comb_drive,
        examples=(
            Example(
                "100 gaps (50 moving fingers), t = 20 µm, g = 2 µm, 10 V, vacuum, overlap 10 µm, "
                "k = 1 N/m",
                {
                    "gaps": 100,
                    "thickness": 20,
                    "gap": 2,
                    "voltage": 10,
                    "relative_permittivity": 1,
                    "overlap": 10,
                    "spring_constant": 1,
                },
                {
                    "force": 0.44270939,
                    "capacitance_gradient": 8.8541878,
                    "capacitance": 88.541878,
                    "displacement": 0.44270939,
                },
                1e-6,
                "Hand calculation: dC/dx = 100·8.8541878e-12·20e-6/2e-6 = 8.8541878e-9 F/m = "
                "8.854 fF/µm; F = ½·100·8.8541878e-9 = 4.4271e-7 N; C = 8.854·10 = 88.54 fF; "
                "x = 4.4271e-7/1 m = 0.4427 µm.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-piezoresistive-bridge
# ---------------------------------------------------------------------------------------------


def _piezoresistive_bridge(values: dict[str, Any]) -> dict[str, Any]:
    supply = values["supply_voltage"]
    longitudinal = values["pi_longitudinal"] * PI_UNIT
    transverse = values["pi_transverse"] * PI_UNIT
    normal = values["stress_normal"] * MPA
    parallel = values["stress_parallel"] * MPA
    change_a = longitudinal * normal + transverse * parallel
    change_b = longitudinal * parallel + transverse * normal
    if change_a <= -1.0 or change_b <= -1.0:
        raise CalculatorError(
            "A resistance would fall to zero or below: the stress or the π "
            "values are far outside the linear piezoresistive range."
        )
    ratio = (change_a - change_b) / (2.0 + change_a + change_b)
    warnings = []
    if max(abs(change_a), abs(change_b)) > 0.05:
        warnings.append(
            "A resistance changes by more than 5 %. The formula takes the coefficients π as "
            "constant, which is only true for small changes."
        )
    result: dict[str, Any] = {
        "relative_change_a": change_a * 100.0,
        "relative_change_b": change_b * 100.0,
        "output_ratio": ratio * 1e3,
        "output_voltage": ratio * supply * 1e3,
        "notes": {},
    }
    pressure = values.get("pressure")
    if pressure is None:
        result["sensitivity"] = None
        result["notes"]["sensitivity"] = "enter the pressure at which the stresses occur"
    else:
        result["sensitivity"] = ratio * 1e3 / pressure
    result["warnings"] = warnings
    return result


register(
    Calculator(
        id="mems-piezoresistive-bridge",
        title="Piezoresistive full bridge on a membrane",
        area=AREA,
        milestone=MILESTONE,
        summary="Piezoresistors change their resistance when they are stretched. Four of them at "
        "the edges of a membrane, wired as a bridge, turn pressure into a voltage.",
        formula=(
            "ΔR/R = π_l σ_l + π_t σ_t (σ_l along the current, σ_t across it). Resistor pair A "
            "(current normal to its edge): a = π_l σ_n + π_t σ_par; pair B (current along its "
            "edge): b = π_l σ_par + π_t σ_n. A and B sit in alternate arms of the bridge, all "
            "four with the same resistance at rest: Vout/Vs = (a - b)/(2 + a + b) (exact for "
            "this bridge; about (a - b)/2 for small changes). Sensitivity = (Vout/Vs)/p."
        ),
        limits=(
            "Linear piezoresistance: constant π for small changes; π falls with higher doping and "
            "temperature.",
            "Each resistor small compared with the stress gradient (the stress is taken as uniform "
            "over the resistor), equal resistances at rest, equal temperature, no offset.",
            "The sensitivity assumes the stresses grow in proportion to the pressure (linear "
            "plate).",
        ),
        sources=(SRC_SMITH, SRC_KANDA, SRC_BAO),
        inputs=(
            _positive("supply_voltage", "Bridge supply voltage Vs", "V"),
            Input(
                "pi_longitudinal",
                "Longitudinal coefficient π_l",
                "1e-11 /Pa",
                help="From your material data. For lightly doped p-type silicon (7.8 Ω·cm), "
                "current along <110> on a (100) wafer, Smith (1954) gives π11 = 6.6, "
                "π12 = -1.1, π44 = 138.1, so π_l = (π11 + π12 + π44)/2 = 71.8 (in 1e-11 /Pa).",
            ),
            Input(
                "pi_transverse",
                "Transverse coefficient π_t",
                "1e-11 /Pa",
                help="From your material data. Same case: π_t = (π11 + π12 - π44)/2 = -66.3 "
                "(in 1e-11 /Pa).",
            ),
            Input(
                "stress_normal",
                "Stress normal to the membrane edge σ_n at the resistors",
                "MPa",
                help="Tensile is positive. For a clamped square membrane see "
                "mems-membrane-square (σ_n = 0.3078 p a²/t² at the middle of an edge).",
            ),
            Input(
                "stress_parallel",
                "Stress along the membrane edge σ_par at the resistors",
                "MPa",
                help="At the middle of a clamped edge σ_par = ν σ_n.",
            ),
            _positive(
                "pressure",
                "Pressure at which these stresses occur (optional)",
                "kPa",
                optional=True,
            ),
        ),
        outputs=(
            Output("relative_change_a", "ΔR/R of pair A (current normal to the edge)", "%"),
            Output("relative_change_b", "ΔR/R of pair B (current along the edge)", "%"),
            Output("output_ratio", "Bridge output Vout/Vs", "mV/V"),
            Output("output_voltage", "Bridge output Vout", "mV"),
            Output("sensitivity", "Sensitivity", "mV/V/kPa"),
        ),
        compute=_piezoresistive_bridge,
        examples=(
            Example(
                "Vs = 5 V, π_l = 71.8, π_t = -66.3 (1e-11 /Pa), σ_n = 50 MPa, σ_par = 15 MPa at "
                "100 kPa",
                {
                    "supply_voltage": 5,
                    "pi_longitudinal": 71.8,
                    "pi_transverse": -66.3,
                    "stress_normal": 50,
                    "stress_parallel": 15,
                    "pressure": 100,
                },
                {
                    "relative_change_a": 2.5955,
                    "relative_change_b": -2.238,
                    "output_ratio": 24.124377,
                    "output_voltage": 120.62189,
                    "sensitivity": 0.24124377,
                },
                1e-6,
                "Hand calculation: a = 71.8e-11·50e6 - 66.3e-11·15e6 = 0.0359 - 0.009945 = "
                "0.025955; b = 71.8e-11·15e6 - 66.3e-11·50e6 = 0.01077 - 0.03315 = -0.02238; "
                "Vout/Vs = 0.048335/2.003575 = 24.12438 mV/V; ×5 V = 120.6219 mV; /100 kPa.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-capacitive-readout
# ---------------------------------------------------------------------------------------------


def _capacitive_readout(values: dict[str, Any]) -> dict[str, Any]:
    area = values["area"] * UM2
    gap = values["gap"] * UM
    permittivity = EPSILON_0 * values["relative_permittivity"]
    displacement = values["displacement"] * UM
    if abs(displacement) >= gap:
        raise CalculatorError(
            "The displacement is as large as the gap or larger: the plates would touch."
        )
    rest = permittivity * area / gap
    moved = permittivity * area / (gap - displacement)
    sensitivity = permittivity * area / gap**2
    linear = sensitivity * displacement
    change = linear * gap / (gap - displacement)  # moved - rest, without subtracting like numbers
    differential = 2.0 * permittivity * area * displacement / (gap**2 - displacement**2)
    warnings = []
    if math.sqrt(area) < 10.0 * gap:
        warnings.append(
            "The plate is less than 10 gaps wide: fringing fields add capacitance "
            "that this formula leaves out."
        )
    result: dict[str, Any] = {
        "capacitance_rest": rest / FF,
        "capacitance_displaced": moved / FF,
        "capacitance_change": change / FF,
        "sensitivity": sensitivity * UM / FF,
        "linear_change": linear / FF,
        "differential_change": differential / FF,
        "notes": {},
    }
    if displacement == 0.0:
        result["nonlinearity"] = None
        result["notes"]["nonlinearity"] = "not defined for zero displacement"
    else:
        result["nonlinearity"] = displacement / (gap - displacement) * 100.0
    points_exact = []
    points_linear = []
    for x in _grid(0.5 * gap):
        points_exact.append([x / UM, sensitivity * x * gap / (gap - x) / FF])
        points_linear.append([x / UM, sensitivity * x / FF])
    result["warnings"] = warnings
    result["series"] = [
        {
            "name": "Capacitance change (gap closing)",
            "xLabel": "Displacement",
            "xUnit": "µm",
            "yLabel": "ΔC",
            "yUnit": "fF",
            "points": points_exact,
        },
        {
            "name": "Linear approximation dC/dx · x",
            "xLabel": "Displacement",
            "xUnit": "µm",
            "yLabel": "ΔC",
            "yUnit": "fF",
            "points": points_linear,
        },
    ]
    return result


register(
    Calculator(
        id="mems-capacitive-readout",
        title="Capacitive readout (parallel plates)",
        area=AREA,
        milestone=MILESTONE,
        summary="Two plates and the gap between them form a capacitor. How much its capacitance "
        "changes when one plate moves, which is how small movements are measured.",
        formula=(
            "C = ε A/g, ε = εr ε0. Gap closing by x: ΔC = ε A/(g - x) - ε A/g (exact). Sensitivity "
            "at rest dC/dx = ε A/g²; linear estimate ΔC ≈ dC/dx · x; nonlinearity "
            "ΔC/(dC/dx · x) - 1 = x/(g - x). Differential pair (one gap closes, one opens by x): "
            "C₊ - C₋ = 2 ε A x/(g² - x²)."
        ),
        limits=(
            "Rigid parallel plates, fringing fields neglected (plates much wider than the gap).",
            "The displacement must stay below the gap. If the readout voltage also pulls the "
            "plate, check pull-in (mems-pull-in).",
            "Parasitic capacitances of wiring and pads are not included.",
        ),
        sources=(SRC_SENTURIA, SRC_BAO, SRC_CODATA),
        inputs=(
            _positive("area", "Electrode overlap area A", "µm²", "1 mm² = 1 000 000 µm²."),
            _positive("gap", "Gap g at rest", "µm"),
            PERMITTIVITY,
            Input("displacement", "Displacement x (positive closes the gap)", "µm"),
        ),
        outputs=(
            Output("capacitance_rest", "Capacitance at rest C0", "fF"),
            Output("capacitance_displaced", "Capacitance after the displacement", "fF"),
            Output("capacitance_change", "Capacitance change ΔC (exact)", "fF"),
            Output("sensitivity", "Sensitivity at rest dC/dx", "fF/µm"),
            Output("linear_change", "Linear estimate dC/dx · x", "fF"),
            Output("nonlinearity", "Nonlinearity of the single gap", "%"),
            Output("differential_change", "Differential pair C₊ - C₋", "fF"),
        ),
        compute=_capacitive_readout,
        examples=(
            Example(
                "A = 1 mm², g = 2 µm, vacuum, x = 0.2 µm",
                {"area": 1000000, "gap": 2, "relative_permittivity": 1, "displacement": 0.2},
                {
                    "capacitance_rest": 4427.0939,
                    "capacitance_displaced": 4918.9932,
                    "capacitance_change": 491.89932,
                    "sensitivity": 2213.5469,
                    "linear_change": 442.70939,
                    "nonlinearity": 11.111111,
                    "differential_change": 894.36241,
                },
                1e-6,
                "Hand calculation: C0 = 8.8541878e-12·1e-6/2e-6 = 4.4271 pF; C(1.8 µm) = C0/0.9 = "
                "4.9190 pF; ΔC = C0/9 = 491.90 fF; dC/dx = C0/g = 2213.5 fF/µm; nonlinearity "
                "0.2/1.8 = 11.11 %; differential 2·8.8541878e-18·2e-7/3.96e-12 = 894.36 fF.",
            ),
        ),
    )
)


# ---------------------------------------------------------------------------------------------
# mems-accelerometer
# ---------------------------------------------------------------------------------------------


def _accelerometer(values: dict[str, Any]) -> dict[str, Any]:
    mass = values["mass"] * UG
    stiffness = values["spring_constant"]
    acceleration = values["acceleration"] * STANDARD_GRAVITY
    displacement = mass * acceleration / stiffness
    resonance = math.sqrt(stiffness / mass) / (2.0 * math.pi)
    result: dict[str, Any] = {
        "displacement": displacement * 1e9,
        "resonance": resonance / KHZ,
        "sensitivity": mass * STANDARD_GRAVITY / stiffness * 1e9,
        "notes": {},
    }
    warnings = []
    readout = [values.get("gap"), values.get("area"), values.get("relative_permittivity")]
    if all(item is None for item in readout):
        result["capacitance_change"] = None
        result["differential_change"] = None
        result["notes"]["capacitance_change"] = "enter gap, electrode area and permittivity"
        result["notes"]["differential_change"] = "enter gap, electrode area and permittivity"
    elif any(item is None for item in readout):
        raise CalculatorError(
            "For the capacitive readout enter the gap, the electrode area and the "
            "relative permittivity together (or none of them)."
        )
    else:
        gap = values["gap"] * UM
        permittivity = EPSILON_0 * values["relative_permittivity"]
        area = values["area"] * UM2
        if abs(displacement) >= gap:
            raise CalculatorError(
                "At this acceleration the proof mass travels at least the whole "
                "gap: it would hit the electrode."
            )
        if abs(displacement) > 0.1 * gap:
            warnings.append(
                "The displacement is more than a tenth of the gap: the capacitance "
                "change is clearly nonlinear, and the readout voltage may pull the "
                "mass (check mems-pull-in)."
            )
        result["capacitance_change"] = (
            permittivity * area * displacement / (gap * (gap - displacement)) / FF
        )
        result["differential_change"] = (
            2.0 * permittivity * area * displacement / (gap**2 - displacement**2)
        ) / FF
    result["warnings"] = warnings
    return result


register(
    Calculator(
        id="mems-accelerometer",
        title="Accelerometer (spring and proof mass)",
        area=AREA,
        milestone=MILESTONE,
        summary="A mass on a spring lags behind when the chip is accelerated. How far it moves, "
        "its own frequency, and the change of capacitance that measures the movement.",
        formula=(
            "x = m a/k (a in g, 1 g = 9.80665 m/s²), f0 = √(k/m)/(2π), sensitivity x/a = m g_n/k. "
            "Optional readout: single gap ΔC = ε A/(g - x) - ε A/g; differential pair "
            "C₊ - C₋ = 2 ε A x/(g² - x²), ε = εr ε0."
        ),
        limits=(
            "Static or slow acceleration: well below f0 the displacement follows m a/k.",
            "Linear spring; the electrostatic force of the readout voltage (spring softening, "
            "pull-in) is not included.",
            "Rigid proof mass moving parallel to the electrodes' normal; fringing fields "
            "neglected.",
        ),
        sources=(SRC_SENTURIA, SRC_BAO, SRC_GRAVITY, SRC_CODATA),
        inputs=(
            _positive("mass", "Proof mass m", "µg"),
            _positive("spring_constant", "Spring constant k", "N/m"),
            Input(
                "acceleration",
                "Acceleration a",
                "g",
                help="In units of standard gravity "
                "(1 g = 9.80665 m/s²); the sign gives the direction.",
            ),
            _positive("gap", "Readout gap g (optional)", "µm", optional=True),
            _positive("area", "Readout electrode area A (optional)", "µm²", optional=True),
            Input(
                "relative_permittivity",
                "Relative permittivity εr of the gap (optional)",
                "",
                minimum=1.0,
                optional=True,
                help="1 for vacuum; dry air is about 1.0006.",
            ),
        ),
        outputs=(
            Output("displacement", "Displacement x", "nm"),
            Output("resonance", "Resonance frequency f0", "kHz"),
            Output("sensitivity", "Mechanical sensitivity x/a", "nm/g"),
            Output("capacitance_change", "Capacitance change, single gap", "fF"),
            Output("differential_change", "Capacitance change, differential pair", "fF"),
        ),
        compute=_accelerometer,
        examples=(
            Example(
                "m = 1 µg, k = 1 N/m, 1 g; readout g = 2 µm, A = 100 000 µm², vacuum",
                {
                    "mass": 1,
                    "spring_constant": 1,
                    "acceleration": 1,
                    "gap": 2,
                    "area": 100000,
                    "relative_permittivity": 1,
                },
                {
                    "displacement": 9.80665,
                    "resonance": 5.0329212,
                    "sensitivity": 9.80665,
                    "capacitance_change": 2.1814444,
                    "differential_change": 4.3416004,
                },
                1e-5,
                "Hand calculation: x = 1e-9·9.80665/1 = 9.80665 nm; f0 = √(1e9)/(2π) = 5032.92 Hz; "
                "ΔC = εA x/(g(g - x)) = 8.6829921e-27/(2e-6·1.9901934e-6) = 2.18144 fF; "
                "differential = 2·8.6829921e-27/(4e-12 - 9.617e-17) = 4.34160 fF.",
            ),
        ),
    )
)


MEMS_CALCULATORS = (
    "mems-cantilever-static",
    "mems-cantilever-resonance",
    "mems-bridge",
    "mems-beam-fem",
    "mems-membrane-square",
    "mems-membrane-circular",
    "mems-pull-in",
    "mems-squeeze-film",
    "mems-comb-drive",
    "mems-piezoresistive-bridge",
    "mems-capacitive-readout",
    "mems-accelerometer",
)
