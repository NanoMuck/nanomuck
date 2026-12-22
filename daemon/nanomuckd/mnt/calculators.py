"""Milestone 1 calculators: film resistance, oxide thickness, doping depth, film stress, vacuum.

Every result is labelled ``formula``. The functions at the top (``deal_grove``, ``diffusivity``,
``erfc_inv``, ``junction_depth_*``) are also used by the process cross-section (``process_sim``), so
a furnace step in the process and the oxidation calculator give the same number.

Constants and where they come from:

* Deal-Grove rate constants: B = C1·exp(-E1/kT), B/A = C2·exp(-E2/kT) for (111) silicon at 1 atm
  total pressure, dry O2 and pyrogenic H2O (640 torr), with C2 divided by 1.68 for (100) silicon.
  Values as tabulated from Deal and Grove (J. Appl. Phys. 36, 3770, 1965) in Plummer, Deal and
  Griffin, *Silicon VLSI Technology* (Prentice Hall, 2000), chapter 6.
  The steam values reproduce Deal's measured rates for H2O at 640 torr.
* Dopant diffusivities D = sum of D0_i·exp(-Ea_i/kT) over the charge states at n = p = ni, from
  Plummer, Deal and Griffin, chapter 7 (table of concentration-dependent diffusivities). The numbers
  were read from the authors' course slides (Stanford EE212, class handout 12, 1999), not from the
  book itself. The slides also give a one-term fit, which agrees within 10 % at 1000 °C.
* Dry oxidation of bare silicon: 23 nm is the starting oxide that the usual time offsets τ of this
  model for dry oxygen correspond to at 1000 °C (19 to 26 nm between 800 and 1200 °C). The offsets
  were read from lecture notes (City University of Hong Kong, AP6120, chapter 4, table 4.2).
* Silicon consumed by oxidation: 0.44 of the oxide thickness (same book, chapter 6).
"""

from __future__ import annotations

import math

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

K_B_EV = 8.617333262e-5  # Boltzmann constant, eV/K (CODATA 2018, exact by definition of k and e)
K_B = 1.380649e-23  # J/K (exact)
N_A = 6.02214076e23  # 1/mol (exact)
SILICON_CONSUMED = 0.44  # thickness of Si consumed per thickness of SiO2 grown
SILICON_ATOMS_CM3 = 5e22  # atoms per cm^3 of silicon: no dopant can be denser than this
# From the purest silicon to more than any dopant dissolves.
USUAL_DOPING = Usual(1e13, 1e21, "power")
DRY_START_NM = 23.0  # fast first growth in dry oxygen, see above

PDG = "Plummer, Deal and Griffin, Silicon VLSI Technology, Prentice Hall 2000"

# Deal-Grove constants for (111) Si, 1 atm: (C1 um^2/h, E1 eV, C2 um/h, E2 eV)
DEAL_GROVE = {
    "dry": (7.72e2, 1.23, 6.23e6, 2.00),
    "wet": (3.86e2, 0.78, 1.63e8, 2.05),
}
ORIENTATION_FACTOR = {"111": 1.0, "100": 1.0 / 1.68}

# Intrinsic diffusivity terms (D0 cm^2/s, Ea eV), one per charge state, summed at n = ni.
DOPANTS = {
    "boron": ((0.05, 3.5), (0.95, 3.5)),
    "phosphorus": ((3.85, 3.66), (4.44, 4.00), (44.2, 4.37)),
    "arsenic": ((0.011, 3.44), (31.0, 4.15)),
    "antimony": ((0.214, 3.65), (15.0, 4.08)),
}


def kelvin(celsius: float) -> float:
    return celsius + 273.15


def deal_grove_constants(
    ambient: str, orientation: str, temperature_c: float
) -> tuple[float, float]:
    """(B um^2/h, B/A um/h) at the temperature."""
    if ambient not in DEAL_GROVE:
        raise CalculatorError(f"Ambient must be dry or wet, not {ambient!r}")
    if orientation not in ORIENTATION_FACTOR:
        raise CalculatorError(f"Orientation must be 100 or 111, not {orientation!r}")
    c1, e1, c2, e2 = DEAL_GROVE[ambient]
    kt = K_B_EV * kelvin(temperature_c)
    b = c1 * math.exp(-e1 / kt)
    b_over_a = c2 * math.exp(-e2 / kt) * ORIENTATION_FACTOR[orientation]
    return b, b_over_a


def deal_grove(
    ambient: str, orientation: str, temperature_c: float, hours: float, initial_um: float = 0.0
) -> dict[str, float]:
    """Oxide thickness after ``hours`` starting from ``initial_um``: x^2 + A x = B (t + tau)."""
    b, b_over_a = deal_grove_constants(ambient, orientation, temperature_c)
    a = b / b_over_a
    tau = (initial_um**2 + a * initial_um) / b
    x = (a / 2.0) * (math.sqrt(1.0 + (hours + tau) / (a * a / (4.0 * b))) - 1.0)
    return {"B": b, "B_over_A": b_over_a, "A": a, "tau": tau, "thickness_um": x}


def deal_grove_time(
    ambient: str, orientation: str, temperature_c: float, target_um: float, initial_um: float = 0.0
) -> float:
    """Hours to grow from ``initial_um`` to ``target_um``."""
    b, b_over_a = deal_grove_constants(ambient, orientation, temperature_c)
    a = b / b_over_a
    return (target_um**2 + a * target_um - initial_um**2 - a * initial_um) / b


def diffusivity(dopant: str, temperature_c: float) -> float:
    """Intrinsic diffusivity in cm^2/s."""
    terms = DOPANTS.get(dopant)
    if terms is None:
        raise CalculatorError(f"Unknown dopant {dopant!r}")
    kt = K_B_EV * kelvin(temperature_c)
    return sum(d0 * math.exp(-ea / kt) for d0, ea in terms)


def erfc_inv(y: float) -> float:
    """Inverse of the complementary error function for 0 < y < 2 (bisection). The upper end of the
    interval, 27, lies beyond erfc's smallest number, so every possible ratio is covered."""
    if not 0.0 < y < 2.0:
        raise CalculatorError("The background doping must be above 0 and below the surface doping")
    lo, hi = -6.0, 27.0
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        if math.erfc(mid) > y:
            lo = mid
        else:
            hi = mid
        if hi - lo < 1e-15:
            break
    return 0.5 * (lo + hi)


def junction_depth_erfc(d_cm2_s: float, seconds: float, surface: float, background: float) -> float:
    """Constant-source (predeposition) profile C = Cs·erfc(x / 2√(Dt)); returns x_j in cm."""
    if background >= surface:
        raise CalculatorError("The background doping must be lower than the surface concentration")
    return 2.0 * math.sqrt(d_cm2_s * seconds) * erfc_inv(background / surface)


def junction_depth_gaussian(
    d_cm2_s: float, seconds: float, dose: float, background: float
) -> float:
    """Limited-source (drive-in) profile C = Q/√(πDt)·exp(-x²/4Dt); returns x_j in cm."""
    peak = dose / math.sqrt(math.pi * d_cm2_s * seconds)
    if background >= peak:
        raise CalculatorError(
            "The surface concentration after drive-in is below the background "
            "doping: no junction forms"
        )
    return 2.0 * math.sqrt(d_cm2_s * seconds * math.log(peak / background))


# ---------------------------------------------------------------------------------------------
# Thin films and resistors


def _sheet(values: dict) -> dict:
    rho = values["resistivity_uohm_cm"] * 1e-8  # ohm*m
    t = values["thickness_nm"] * 1e-9
    rs = rho / t
    squares = values["length_um"] / values["width_um"]
    warnings = []
    if values["width_um"] * 1e3 < 10 * values["thickness_nm"]:
        warnings.append(
            "The track is less than ten film thicknesses wide: edge and sidewall "
            "effects make the sheet-resistance formula inaccurate."
        )
    if values["thickness_nm"] < 50:
        warnings.append(
            "Films thinner than about 50 nm are usually more resistive than the bulk "
            "value because of surface and grain-boundary scattering; measure Rs."
        )
    return {
        "sheet_resistance": rs,
        "squares": squares,
        "resistance": rs * squares,
        "warnings": warnings,
    }


register(
    Calculator(
        id="film-sheet-resistance",
        title="Film resistor: sheet resistance and resistance",
        area="film",
        milestone=1,
        summary="Resistance of a straight thin-film track. The sheet resistance Rs is the "
        "resistance of any square piece of the film; a track is a row of such squares.",
        formula="Rs = ρ / t;  R = Rs · L / W",
        limits=(
            "Straight track, uniform film, contacts and corners not counted.",
            "Bulk resistivity is a lower bound for thin films: measure the film.",
        ),
        sources=(
            "Definition of sheet resistance; see e.g. Sze and Ng, Physics of Semiconductor "
            "Devices, 3rd ed., Wiley 2007.",
        ),
        inputs=(
            Input("resistivity_uohm_cm", "Resistivity", "µΩ·cm", minimum=0, exclusive_minimum=True),
            Input("thickness_nm", "Film thickness", "nm", minimum=0, exclusive_minimum=True),
            Input("length_um", "Track length", "µm", minimum=0, exclusive_minimum=True),
            Input("width_um", "Track width", "µm", minimum=0, exclusive_minimum=True),
        ),
        outputs=(
            Output("sheet_resistance", "Sheet resistance", "Ω/sq"),
            Output("squares", "Number of squares", ""),
            Output("resistance", "Resistance", "Ω"),
        ),
        compute=_sheet,
        examples=(
            Example(
                "Aluminium 100 nm, 1000 µm × 10 µm",
                {
                    "resistivity_uohm_cm": 2.65,
                    "thickness_nm": 100,
                    "length_um": 1000,
                    "width_um": 10,
                },
                {"sheet_resistance": 0.265, "squares": 100, "resistance": 26.5},
                reference="Hand calculation: 2.65e-8 Ω·m / 1e-7 m = 0.265 Ω/sq; 100 squares.",
            ),
        ),
    )
)


def _design(values: dict) -> dict:
    squares = values["target_resistance"] / values["sheet_resistance"]
    length = squares * values["width_um"]
    warnings = []
    if squares < 1:
        warnings.append("Fewer than one square: the contacts will dominate the resistance.")
    return {"squares": squares, "length_um": length, "warnings": warnings}


register(
    Calculator(
        id="film-resistor-design",
        title="Film resistor: length for a target resistance",
        area="film",
        milestone=1,
        summary="How long a straight track of a given width must be for a target resistance.",
        formula="N = R / Rs;  L = N · W",
        limits=(
            "Straight track; for a meander (a track folded back and forth), each right-angle "
            "corner adds less than one square.",
        ),
        sources=("Definition of sheet resistance.",),
        inputs=(
            Input("target_resistance", "Target resistance", "Ω", minimum=0, exclusive_minimum=True),
            Input(
                "sheet_resistance", "Sheet resistance", "Ω/sq", minimum=0, exclusive_minimum=True
            ),
            Input("width_um", "Track width", "µm", minimum=0, exclusive_minimum=True),
        ),
        outputs=(
            Output("squares", "Number of squares", ""),
            Output("length_um", "Track length", "µm"),
        ),
        compute=_design,
        examples=(
            Example(
                "1 kΩ at 2 Ω/sq, 5 µm wide",
                {"target_resistance": 1000, "sheet_resistance": 2, "width_um": 5},
                {"squares": 500, "length_um": 2500},
                reference="Hand calculation.",
            ),
        ),
    )
)


def _tcr(values: dict) -> dict:
    alpha = values["tcr_ppm_per_k"] * 1e-6
    r = values["r0_ohm"] * (1.0 + alpha * (values["temperature_c"] - values["t0_c"]))
    if r <= 0:
        raise CalculatorError(
            "Temperature coefficient: the straight line reaches a resistance of zero or below zero "
            "at this temperature, which no real resistor does. The temperature is too far from T0."
        )
    out = {"resistance": r, "warnings": []}
    distance = abs(values["temperature_c"] - values["t0_c"])
    if values.get("measured_ohm") is not None:
        if alpha == 0:
            raise CalculatorError("A temperature cannot be read from a resistor with zero TCR")
        out["temperature_from_r"] = (
            values["t0_c"] + (values["measured_ohm"] / values["r0_ohm"] - 1.0) / alpha
        )
        if out["temperature_from_r"] < -273.15:
            raise CalculatorError(
                "Temperature coefficient: the measured resistance would mean a temperature below "
                "absolute zero. Check R0, the measured resistance and the sign of α."
            )
        distance = max(distance, abs(out["temperature_from_r"] - values["t0_c"]))
    if distance > 100.001:  # a temperature computed from 100 K exactly may come out a hair above
        out["warnings"].append(
            f"The straight-line formula is used {distance:.0f} K away from the reference "
            "temperature. It is good over about 100 K; further away the real curve bends."
        )
    return out


register(
    Calculator(
        id="film-tcr",
        title="Temperature coefficient of resistance (linear)",
        area="film",
        milestone=1,
        summary="How much the resistance changes with temperature (TCR), and the temperature read "
        "back from a measured resistance.",
        formula="R(T) = R0 · (1 + α · (T − T0));  T = T0 + (R/R0 − 1) / α",
        limits=(
            "Linear in temperature: good over about ±100 K around T0 for metals.",
            "Thin-film α is usually lower than the bulk value; measure it.",
        ),
        sources=(
            "IEC 60751 gives α = 3.85e-3 /K for industrial platinum sensors between 0 and 100 °C.",
        ),
        inputs=(
            Input(
                "r0_ohm",
                "Resistance at the reference temperature",
                "Ω",
                minimum=0,
                exclusive_minimum=True,
            ),
            Input("t0_c", "Reference temperature", "°C", minimum=-273.15),
            Input("tcr_ppm_per_k", "Temperature coefficient α", "ppm/K"),
            Input("temperature_c", "Temperature", "°C", minimum=-273.15),
            Input(
                "measured_ohm",
                "Measured resistance (to read a temperature)",
                "Ω",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
            ),
        ),
        outputs=(
            Output("resistance", "Resistance at the temperature", "Ω"),
            Output("temperature_from_r", "Temperature from the measured resistance", "°C"),
        ),
        compute=_tcr,
        examples=(
            Example(
                "Pt100 at 100 °C, α = 3850 ppm/K",
                {
                    "r0_ohm": 100,
                    "t0_c": 0,
                    "tcr_ppm_per_k": 3850,
                    "temperature_c": 100,
                    "measured_ohm": 138.5,
                },
                {"resistance": 138.5, "temperature_from_r": 100.0},
                reference="Hand calculation; IEC 60751 nominal α = 0.00385 /K.",
            ),
        ),
    )
)


def _deposition_time(values: dict) -> dict:
    rate = values["rate_nm_s"] * values["tooling_factor"]
    return {"seconds": values["thickness_nm"] / rate, "warnings": []}


register(
    Calculator(
        id="film-deposition-time",
        title="Deposition time",
        area="film",
        milestone=1,
        summary="Time to deposit a film at the rate that the thickness monitor shows. The tooling "
        "factor corrects for the monitor not sitting where the sample sits.",
        formula="t = d / (rate · tooling factor)",
        limits=(
            "Constant rate; the tooling factor relates the rate at the monitor to the rate at the "
            "sample and must be calibrated on your machine.",
        ),
        sources=("Definition.",),
        inputs=(
            Input("thickness_nm", "Target thickness", "nm", minimum=0, exclusive_minimum=True),
            Input("rate_nm_s", "Rate at the monitor", "nm/s", minimum=0, exclusive_minimum=True),
            Input(
                "tooling_factor",
                "Tooling factor (sample / monitor)",
                "",
                minimum=0,
                exclusive_minimum=True,
            ),
        ),
        outputs=(Output("seconds", "Deposition time", "s"),),
        compute=_deposition_time,
        examples=(
            Example(
                "100 nm at 0.5 nm/s, tooling 1",
                {"thickness_nm": 100, "rate_nm_s": 0.5, "tooling_factor": 1},
                {"seconds": 200},
                reference="Hand calculation.",
            ),
        ),
    )
)

# ---------------------------------------------------------------------------------------------
# Oxidation


def _oxidation(values: dict) -> dict:
    hours = values["time_min"] / 60.0
    initial_um = values["initial_nm"] / 1000.0
    result = deal_grove(
        values["ambient"], values["orientation"], values["temperature_c"], hours, initial_um
    )
    grown_um = result["thickness_um"] - initial_um
    out = {
        "B": result["B"],
        "B_over_A": result["B_over_A"],
        "A_um": result["A"],
        "tau_h": result["tau"],
        "thickness_nm": result["thickness_um"] * 1000.0,
        "silicon_consumed_nm": max(0.0, SILICON_CONSUMED * grown_um * 1000.0),
        "warnings": [],
    }
    if values.get("target_nm") is not None:
        target_um = values["target_nm"] / 1000.0
        if target_um < initial_um:
            raise CalculatorError("The target thickness is thinner than the oxide already there")
        out["time_to_target_min"] = 60.0 * deal_grove_time(
            values["ambient"], values["orientation"], values["temperature_c"], target_um, initial_um
        )
    if values["ambient"] == "dry" and result["thickness_um"] < 0.03:
        out["warnings"].append(
            "Dry oxides thinner than about 30 nm grow faster than the Deal-Grove "
            "model predicts (the thin-oxide regime): the real oxide is thicker than this result."
        )
    elif values["ambient"] == "dry" and values["initial_nm"] < DRY_START_NM - 4:
        started = deal_grove(
            "dry", values["orientation"], values["temperature_c"], hours, DRY_START_NM / 1000.0
        )
        out["warnings"].append(
            "In dry oxygen the first 20 nm or so grow faster than the model says, so this result "
            "is too thin. The usual correction is to enter a starting oxide of about "
            f"{DRY_START_NM:.0f} nm; that gives {started['thickness_um'] * 1000.0:.1f} nm here."
        )
    if not 700 <= values["temperature_c"] <= 1200:
        out["warnings"].append("The rate constants were fitted between about 700 and 1200 °C.")
    span = max(hours * 2.0, 0.1)
    out["series"] = [
        {
            "name": "Oxide thickness",
            "xLabel": "Time",
            "xUnit": "min",
            "yLabel": "Thickness",
            "yUnit": "nm",
            "points": [
                [
                    60.0 * span * i / 100,
                    1000.0
                    * deal_grove(
                        values["ambient"],
                        values["orientation"],
                        values["temperature_c"],
                        span * i / 100,
                        initial_um,
                    )["thickness_um"],
                ]
                for i in range(101)
            ],
        }
    ]
    return out


register(
    Calculator(
        id="oxidation-deal-grove",
        title="Thermal oxidation of silicon (Deal–Grove)",
        area="oxidation",
        milestone=1,
        summary="Oxide thickness after a furnace step, the silicon it consumes and the time to a "
        "target.",
        formula="x² + A·x = B·(t + τ);  τ = (x_i² + A·x_i)/B;  B = C1·e^(−E1/kT), B/A = "
        "C2·e^(−E2/kT)",
        limits=(
            "1 atm total pressure; wet = steam made by burning hydrogen in oxygen (pyrogenic "
            "steam) at 640 torr. A bubbler gives somewhat different rates.",
            "Dry oxides below about 30 nm grow faster than the model. The usual correction is a "
            "starting oxide of about 23 nm instead of 0.",
            "Heavily doped silicon oxidises faster; not modelled.",
            "(100) silicon: C2 divided by 1.68.",
        ),
        sources=("Deal and Grove, J. Appl. Phys. 36, 3770 (1965).", PDG + ", chapter 6."),
        inputs=(
            Input(
                "ambient",
                "Ambient",
                kind="choice",
                choices=("dry", "wet"),
                help="dry = pure oxygen (slow, dense oxide); wet = steam (fast, for thick oxides).",
            ),
            Input(
                "orientation",
                "Wafer orientation",
                kind="choice",
                choices=("100", "111"),
                help="The crystal plane at the wafer surface; it is printed on the wafer box.",
            ),
            Input("temperature_c", "Temperature", "°C", minimum=600, maximum=1300),
            Input("time_min", "Time", "min", minimum=0),
            Input(
                "initial_nm",
                "Oxide already there",
                "nm",
                minimum=0,
                help="Enter 0 for bare silicon (it carries about 1 to 2 nm of native oxide). For "
                "dry oxidation of bare silicon, 23 nm makes up for the fast first growth.",
            ),
            Input(
                "target_nm",
                "Target thickness (for the time)",
                "nm",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
            ),
        ),
        outputs=(
            Output("thickness_nm", "Oxide thickness", "nm"),
            Output("silicon_consumed_nm", "Silicon consumed", "nm"),
            Output("time_to_target_min", "Time to the target thickness", "min"),
            Output("B", "Parabolic rate constant B", "µm²/h"),
            Output("B_over_A", "Linear rate constant B/A", "µm/h"),
            Output("A_um", "A", "µm"),
            Output("tau_h", "τ", "h"),
        ),
        compute=_oxidation,
        examples=(
            Example(
                "Dry, (100), 1000 °C, 60 min, bare silicon",
                {
                    "ambient": "dry",
                    "orientation": "100",
                    "temperature_c": 1000,
                    "time_min": 60,
                    "initial_nm": 0,
                },
                {"thickness_nm": 38.52, "silicon_consumed_nm": 16.95},
                tolerance=0.005,
                reference="Hand calculation with the chapter-6 constants: kT = 0.109713 eV, "
                "B = 1.04404e-2 µm²/h, B/A = 4.49013e-2 µm/h, A = 0.232518 µm, x = 38.52 nm; "
                "0.44 × 38.52 = 16.95 nm.",
            ),
        ),
    )
)

# ---------------------------------------------------------------------------------------------
# Diffusion


def _diffusion(values: dict) -> dict:
    if values["dopant"] == "custom":
        own = {"d0_cm2_s": "Pre-exponential factor D0", "ea_ev": "Activation energy Ea"}
        missing = [key for key in own if values.get(key) is None]
        if missing:
            raise MissingInputs("Doping depth", missing, [own[key] for key in missing])
        d = values["d0_cm2_s"] * math.exp(
            -values["ea_ev"] / (K_B_EV * kelvin(values["temperature_c"]))
        )
    else:
        d = diffusivity(values["dopant"], values["temperature_c"])
    seconds = values["time_min"] * 60.0
    background = values["background_cm3"]
    if values["profile"] == "constant-source":
        if values.get("surface_cm3") is None:
            raise MissingInputs("Doping depth", ["surface_cm3"], ["Surface concentration"])
        xj = junction_depth_erfc(d, seconds, values["surface_cm3"], background)
        conc = lambda x: values["surface_cm3"] * math.erfc(x / (2 * math.sqrt(d * seconds)))  # noqa: E731
    else:
        if values.get("dose_cm2") is None:
            raise MissingInputs("Doping depth", ["dose_cm2"], ["Dose"])
        peak = values["dose_cm2"] / math.sqrt(math.pi * d * seconds)
        if peak > SILICON_ATOMS_CM3:
            raise CalculatorError(
                f"Doping depth: this dose would put {peak:.2g} dopant atoms per cm³ at the "
                f"surface, more than there are silicon atoms ({SILICON_ATOMS_CM3:.0e}). Check the "
                "dose, or use a longer time or a higher temperature."
            )
        xj = junction_depth_gaussian(d, seconds, values["dose_cm2"], background)
        conc = lambda x: peak * math.exp(-x * x / (4 * d * seconds))  # noqa: E731
    depth = 2 * xj
    points = [[1e4 * depth * i / 120, max(conc(depth * i / 120), 1e-30)] for i in range(121)]
    warnings = []
    if values["dopant"] != "custom":
        warnings.append(
            "The diffusivity is the one for light doping (below the intrinsic carrier density at "
            "the furnace temperature). Heavily doped layers diffuse faster, so they end up "
            "deeper."
        )
    return {
        "diffusivity_cm2_s": d,
        "diffusion_length_um": 1e4 * math.sqrt(d * seconds),
        "junction_depth_um": 1e4 * xj,
        "warnings": warnings,
        "series": [
            {
                "name": "Dopant concentration",
                "xLabel": "Depth",
                "xUnit": "µm",
                "yLabel": "Concentration",
                "yUnit": "cm⁻³",
                "points": points,
            },
            {
                "name": "Background",
                "xLabel": "Depth",
                "xUnit": "µm",
                "yLabel": "Concentration",
                "yUnit": "cm⁻³",
                "points": [[0, background], [1e4 * depth, background]],
            },
        ],
    }


register(
    Calculator(
        id="diffusion-junction-depth",
        title="Doping depth after diffusion",
        area="diffusion",
        milestone=1,
        summary="How deep a dopant moves into silicon in a furnace step. The junction depth is "
        "where the dopant has fallen to the doping that the wafer already had.",
        formula="D = Σ D0·e^(−Ea/kT);  erfc: C = Cs·erfc(x/2√(Dt));  Gaussian: C = "
        "Q/√(πDt)·e^(−x²/4Dt); x_j where C(x_j) = N_B",
        limits=(
            "Intrinsic diffusion (low concentration), constant temperature, no oxidation-enhanced "
            "diffusion, semi-infinite substrate.",
            "The limited-source profile takes the whole dose to start at the surface: the drive-in "
            "must move the dopant much further than it already was.",
            "Published diffusivities of the same dopant differ; here the book's table and its "
            "one-term fit differ by up to about 10 % at 1000 °C.",
        ),
        sources=(
            PDG + ", chapter 7 (table of concentration-dependent diffusivities, taken at n = ni).",
        ),
        inputs=(
            Input(
                "dopant",
                "Dopant",
                kind="choice",
                choices=("boron", "phosphorus", "arsenic", "antimony", "custom"),
            ),
            Input(
                "profile",
                "Profile",
                kind="choice",
                choices=("constant-source", "limited-source"),
                help="constant-source = the surface is kept supplied with dopant (predeposition); "
                "limited-source = a fixed dose spreads out (drive-in).",
            ),
            Input("temperature_c", "Temperature", "°C", minimum=700, maximum=1300),
            Input("time_min", "Time", "min", minimum=0, exclusive_minimum=True),
            Input(
                "background_cm3",
                "Background doping N_B",
                "cm⁻³",
                minimum=0,
                exclusive_minimum=True,
                usual=USUAL_DOPING,
            ),
            Input(
                "surface_cm3",
                "Surface concentration Cs (constant source)",
                "cm⁻³",
                minimum=0,
                maximum=SILICON_ATOMS_CM3,
                exclusive_minimum=True,
                optional=True,
                help="At most 5e22, the number of silicon atoms per cm³. What really dissolves is "
                "less: look up the solid solubility of your dopant at this temperature.",
                usual=Usual(USUAL_DOPING.low, SILICON_ATOMS_CM3, "power"),
                used_when=("profile", "constant-source"),
            ),
            Input(
                "dose_cm2",
                "Dose Q (limited source)",
                "cm⁻²",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
                used_when=("profile", "limited-source"),
            ),
            Input(
                "d0_cm2_s",
                "D0 (custom dopant)",
                "cm²/s",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
                used_when=("dopant", "custom"),
            ),
            Input(
                "ea_ev",
                "Ea (custom dopant)",
                "eV",
                minimum=0,
                optional=True,
                used_when=("dopant", "custom"),
            ),
        ),
        outputs=(
            Output("diffusivity_cm2_s", "Diffusivity D", "cm²/s"),
            Output("diffusion_length_um", "Diffusion length √(Dt)", "µm"),
            Output("junction_depth_um", "Junction depth x_j", "µm"),
        ),
        compute=_diffusion,
        examples=(
            Example(
                "Constant source, D = 1e-13 cm²/s, 60 min, Cs = 1e20, N_B = 1e16",
                {
                    "dopant": "custom",
                    "profile": "constant-source",
                    "temperature_c": 1000,
                    "time_min": 60,
                    "background_cm3": 1e16,
                    "surface_cm3": 1e20,
                    "d0_cm2_s": 1e-13,
                    "ea_ev": 0,
                },
                {"junction_depth_um": 1.043953, "diffusion_length_um": 0.1897367},
                tolerance=1e-4,
                reference="Hand calculation: 2√(3.6e-10 cm²) = 0.3794733 µm, erfc⁻¹(1e-4) = "
                "2.751064.",
            ),
            Example(
                "Limited source, D = 1e-13 cm²/s, 60 min, Q = 1e14, N_B = 1e16",
                {
                    "dopant": "custom",
                    "profile": "limited-source",
                    "temperature_c": 1000,
                    "time_min": 60,
                    "background_cm3": 1e16,
                    "dose_cm2": 1e14,
                    "d0_cm2_s": 1e-13,
                    "ea_ev": 0,
                },
                {"junction_depth_um": 0.905576},
                tolerance=1e-4,
                reference="Hand calculation: √(πDt) = 3.362994e-5 cm, ln(297.354) = 5.69492, "
                "0.3794733 µm × √5.69492 = 0.905576 µm.",
            ),
        ),
    )
)

# ---------------------------------------------------------------------------------------------
# Film stress


def _stoney(values: dict) -> dict:
    if values["radius_after_m"] == 0 or values.get("radius_before_m") == 0:
        raise CalculatorError(
            "Film stress: a radius of curvature cannot be 0 m. For a flat wafer enter a very large "
            "radius, for example 1e9 m."
        )
    curvature_after = 1.0 / values["radius_after_m"]
    curvature_before = (
        0.0 if values.get("radius_before_m") is None else 1.0 / values["radius_before_m"]
    )
    hs = values["substrate_um"] * 1e-6
    hf = values["film_nm"] * 1e-9
    stress = (
        values["biaxial_modulus_gpa"]
        * 1e9
        * hs
        * hs
        / (6.0 * hf)
        * (curvature_after - curvature_before)
    )
    warnings = []
    if hf > 0.01 * hs:
        warnings.append(
            "The film is thicker than 1 % of the substrate. Stoney's formula is made for much "
            "thinner films, so this stress is only approximate."
        )
    return {"stress_mpa": stress / 1e6, "warnings": warnings}


register(
    Calculator(
        id="stress-stoney",
        title="Film stress from wafer bow (Stoney)",
        area="stress",
        milestone=1,
        summary="A stressed film bends its wafer. The change of the bow, given as the radius of "
        "curvature before and after the deposition, tells the average stress in the film.",
        formula="σ_f = [E_s/(1−ν_s)] · h_s² / (6·h_f) · (1/R_after − 1/R_before)",
        limits=(
            "Film much thinner than the substrate, small deflection, uniform stress.",
            "Sign: a radius is positive when the film side becomes concave; positive stress is "
            "tensile.",
        ),
        sources=(
            "G. G. Stoney, Proc. R. Soc. Lond. A 82, 172 (1909).",
            "Elastic properties of silicon: Hopcroft, Nix and Kenny, J. Microelectromech. Syst. "
            "19, 229 (2010).",
            "Check of the modulus: the elastic constants c11 = 165.7 and c12 = 63.9 GPa (Mason, "
            "1958) give E/(1−ν) = c11 + c12 − 2·c12²/c11 = 180.3 GPa in the (100) plane.",
        ),
        inputs=(
            Input(
                "biaxial_modulus_gpa",
                "Substrate biaxial modulus E/(1−ν)",
                "GPa",
                minimum=0,
                exclusive_minimum=True,
                help="For a (100) silicon wafer: 180 to 181 GPa, see the sources.",
            ),
            Input("substrate_um", "Substrate thickness", "µm", minimum=0, exclusive_minimum=True),
            Input("film_nm", "Film thickness", "nm", minimum=0, exclusive_minimum=True),
            Input(
                "radius_after_m",
                "Radius after deposition",
                "m",
                help="Flat after the deposition: enter a very large radius, for example 1e9.",
            ),
            Input("radius_before_m", "Radius before deposition (empty = flat)", "m", optional=True),
        ),
        outputs=(Output("stress_mpa", "Film stress", "MPa"),),
        compute=_stoney,
        examples=(
            Example(
                "500 nm film on 525 µm (100) Si, flat → R = 50 m",
                {
                    "biaxial_modulus_gpa": 180.5,
                    "substrate_um": 525,
                    "film_nm": 500,
                    "radius_after_m": 50,
                },
                {"stress_mpa": 331.669},
                tolerance=1e-4,
                reference="Hand calculation: 180.5e9 × 2.75625e-7 / 3e-6 × 0.02 = 3.31669e8 Pa.",
            ),
        ),
    )
)


def _thermal_stress(values: dict) -> dict:
    delta_t = values["deposition_c"] - values["use_c"]
    stress = (
        values["film_biaxial_modulus_gpa"]
        * 1e9
        * (values["film_cte_ppm"] - values["substrate_cte_ppm"])
        * 1e-6
        * delta_t
    )
    return {
        "stress_mpa": stress / 1e6,
        "warnings": [],
    }


register(
    Calculator(
        id="stress-thermal-mismatch",
        title="Thermal mismatch stress",
        area="stress",
        milestone=1,
        summary="Film and wafer shrink by different amounts when they cool down after the "
        "deposition. This gives the stress that stays in the film.",
        formula="σ = [E_f/(1−ν_f)] · (α_f − α_s) · (T_dep − T_use)",
        limits=(
            "Linear elastic, constant expansion coefficients over the temperature range.",
            "Only the stress from cooling down: plastic flow, creep and the intrinsic (growth) "
            "stress of the film are not included.",
        ),
        sources=(
            "Standard thin-film result; see e.g. L. B. Freund and S. Suresh, Thin Film "
            "Materials, Cambridge University Press 2003.",
        ),
        inputs=(
            Input(
                "film_biaxial_modulus_gpa",
                "Film biaxial modulus E/(1−ν)",
                "GPa",
                minimum=0,
                exclusive_minimum=True,
            ),
            Input("film_cte_ppm", "Film expansion coefficient", "ppm/K"),
            Input("substrate_cte_ppm", "Substrate expansion coefficient", "ppm/K"),
            Input("deposition_c", "Deposition temperature", "°C", minimum=-273.15),
            Input("use_c", "Use temperature", "°C", minimum=-273.15),
        ),
        outputs=(Output("stress_mpa", "Thermal stress (tensile positive)", "MPa"),),
        compute=_thermal_stress,
        examples=(
            Example(
                "E/(1−ν) = 100 GPa, Δα = 20 ppm/K, 300 → 20 °C",
                {
                    "film_biaxial_modulus_gpa": 100,
                    "film_cte_ppm": 22.6,
                    "substrate_cte_ppm": 2.6,
                    "deposition_c": 300,
                    "use_c": 20,
                },
                {"stress_mpa": 560.0},
                reference="Hand calculation: 1e11 × 20e-6 × 280 = 5.6e8 Pa.",
            ),
        ),
    )
)

# ---------------------------------------------------------------------------------------------
# Vacuum


def _mean_free_path(values: dict) -> dict:
    t = values["temperature_k"]
    p = values["pressure_mbar"] * 100.0
    d = values["diameter_nm"] * 1e-9
    mfp = K_B * t / (math.sqrt(2.0) * math.pi * d * d * p)
    out: dict = {
        "mean_free_path_m": mfp,
        "warnings": [],
        "notes": {
            "impingement_cm2_s": "enter the molar mass of the gas",
            "monolayer_s": "enter the molar mass and the number of surface sites",
            "knudsen": "enter the size of the chamber or channel",
        },
    }
    if values.get("molar_mass_g") is not None:
        mass = values["molar_mass_g"] / 1000.0 / N_A
        flux = p / math.sqrt(2.0 * math.pi * mass * K_B * t)  # 1/(m^2 s)
        out["impingement_cm2_s"] = flux / 1e4
        if values.get("sites_cm2") is not None:
            out["monolayer_s"] = values["sites_cm2"] / out["impingement_cm2_s"]
    if values.get("dimension_mm") is not None:
        out["knudsen"] = mfp / (values["dimension_mm"] / 1000.0)
    return out


register(
    Calculator(
        id="vacuum-mean-free-path",
        title="Mean free path, impingement rate and Knudsen number",
        area="vacuum",
        milestone=1,
        summary="How far a gas molecule flies between collisions, how often molecules hit a "
        "surface and whether the flow is molecular.",
        formula="λ = k_B·T / (√2·π·d²·p);  Z = p / √(2π·m·k_B·T);  Kn = λ / L;  t_ML = N_s / Z",
        limits=(
            "Ideal gas of hard spheres of diameter d; the effective diameter depends on the gas.",
            "Monolayer time assumes every molecule sticks (sticking coefficient 1).",
            "Reading the Knudsen number: above about 1 the molecules hit the walls more often than "
            "each other (molecular flow); below about 0.01 the gas flows like a normal fluid.",
        ),
        sources=(
            "Kinetic theory of gases; see e.g. J. M. Lafferty (ed.), Foundations of Vacuum "
            "Science and Technology, Wiley 1998.",
        ),
        inputs=(
            Input("temperature_k", "Gas temperature", "K", minimum=0, exclusive_minimum=True),
            Input("pressure_mbar", "Pressure", "mbar", minimum=0, exclusive_minimum=True),
            Input(
                "diameter_nm",
                "Molecular diameter",
                "nm",
                minimum=0,
                exclusive_minimum=True,
                help="Effective collision diameter of the gas; take it from your gas data.",
            ),
            Input(
                "molar_mass_g",
                "Molar mass (for the impingement rate)",
                "g/mol",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
            ),
            Input(
                "sites_cm2",
                "Surface sites (for the monolayer time)",
                "cm⁻²",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
            ),
            Input(
                "dimension_mm",
                "Chamber or channel size (for Kn)",
                "mm",
                minimum=0,
                exclusive_minimum=True,
                optional=True,
            ),
        ),
        outputs=(
            Output("mean_free_path_m", "Mean free path", "m"),
            Output("impingement_cm2_s", "Impingement rate", "cm⁻²·s⁻¹"),
            Output("monolayer_s", "Monolayer formation time", "s"),
            Output("knudsen", "Knudsen number", ""),
        ),
        compute=_mean_free_path,
        examples=(
            Example(
                "d = 0.37 nm, 293.15 K, 1013.25 mbar",
                {"temperature_k": 293.15, "pressure_mbar": 1013.25, "diameter_nm": 0.37},
                {"mean_free_path_m": 6.56731e-8},
                tolerance=1e-4,
                reference="Hand calculation: 4.047368e-21 J / (√2·π·1.369e-19 m²·101325 Pa).",
            ),
        ),
    )
)


def _pump_down(values: dict) -> dict:
    if values["end_mbar"] >= values["start_mbar"]:
        raise CalculatorError("The end pressure must be lower than the start pressure")
    seconds = (
        values["volume_l"]
        / values["speed_l_s"]
        * math.log(values["start_mbar"] / values["end_mbar"])
    )
    warnings = []
    if values["end_mbar"] < 1e-3:
        warnings.append(
            "Below about 1e-3 mbar most of the gas comes off the chamber walls (outgassing). The "
            "formula does not know about it, so the real time is longer, often much longer."
        )
    return {"seconds": seconds, "warnings": warnings}


register(
    Calculator(
        id="vacuum-pump-down",
        title="Pump-down time",
        area="vacuum",
        milestone=1,
        summary="Time to pump a chamber from one pressure to another at a constant pumping speed.",
        formula="t = (V/S) · ln(p0/p1)",
        limits=(
            "Constant effective pumping speed at the chamber, no outgassing, no leaks, no loss "
            "in the pumping line: real times are longer.",
        ),
        sources=(
            "Standard result; see e.g. Lafferty (ed.), Foundations of Vacuum Science and "
            "Technology, Wiley 1998.",
        ),
        inputs=(
            Input("volume_l", "Chamber volume", "L", minimum=0, exclusive_minimum=True),
            Input("speed_l_s", "Effective pumping speed", "L/s", minimum=0, exclusive_minimum=True),
            Input("start_mbar", "Start pressure", "mbar", minimum=0, exclusive_minimum=True),
            Input("end_mbar", "End pressure", "mbar", minimum=0, exclusive_minimum=True),
        ),
        outputs=(Output("seconds", "Pump-down time", "s"),),
        compute=_pump_down,
        examples=(
            Example(
                "100 L at 10 L/s, 1000 → 0.1 mbar",
                {"volume_l": 100, "speed_l_s": 10, "start_mbar": 1000, "end_mbar": 0.1},
                {"seconds": 92.1034},
                tolerance=1e-5,
                reference="Hand calculation: 10 s × ln(1e4) = 92.1034 s.",
            ),
        ),
    )
)
