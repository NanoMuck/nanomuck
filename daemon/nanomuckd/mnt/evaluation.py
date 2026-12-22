"""Measurement evaluation: from measured data to the values a lab reports.

What it covers
--------------
Thirteen calculators that turn measured data (mostly tables pasted or exported from an instrument)
into the values a micro- and nanotechnology lab reports:

* sheet resistance from a collinear four-point probe and from a van der Pauw sample,
* Hall coefficient, carrier density, carrier type and Hall mobility,
* sheet and contact resistance from the transfer length method (TLM),
* step height, roughness and line width from a surface profile,
* film thickness from repeated readings, with its uncertainty,
* one Gaussian or Lorentzian peak on a constant background (Levenberg-Marquardt, written here),
* threshold voltage, transconductance, subthreshold swing and on/off ratio of a MOSFET,
* an uncertainty budget (GUM, uncorrelated inputs only), an individuals control chart and a
  two-level full factorial experiment plan.

Label
-----
Every number returned carries the label "formula" (the registry adds it): it is an evaluation of the
entered data by the stated formula, not a simulation and not a confirmation by the lab.

Limits
------
Each calculator states its formula, its limits and its sources in its registration below, and its
compute function adds a warning when the data approach or leave those limits. Damaged tables are
refused with a plain message: the registry refuses cells that are not numbers, NaN or infinite
values, rows with too few values and tables with too few rows; this module refuses repeated or
all-equal x values, empty fit ranges and data the formula cannot use. Note: more columns than the
declared ones are accepted only under a heading line that names them. Data are taken as given: no
outlier removal, no smoothing and no filtering. Pure Python (math only), no numpy.
"""

from __future__ import annotations

import math
import sys
from collections.abc import Callable, Sequence
from itertools import pairwise
from typing import Any

from nanomuckd.mnt.registry import Calculator, CalculatorError, Example, Input, Output, register

ELEMENTARY_CHARGE = 1.602176634e-19  # C, exact in the SI since 2019
PI_OVER_LN2 = math.pi / math.log(2.0)  # 4.532360141827...
GAUSS_FWHM_PER_SIGMA = 2.0 * math.sqrt(2.0 * math.log(2.0))  # 2.354820045...
CHART_LIMIT_FACTOR = 2.66  # 3/d2 for moving ranges of two points (d2 = 1.128)
CHART_D2 = 1.128
CHART_D4 = 3.267  # upper limit factor of the moving-range chart for ranges of two points
VDP_RELATIVE_TOLERANCE = 1e-12
PEAK_MAX_ITERATIONS = 200
PEAK_MAX_POINTS = 20_000  # every fit step visits every point; more points would take too long
PEAK_STEP_TOLERANCE = 1e-10
MAX_SERIES_POINTS = 400
FACTORIAL_MAX_FACTORS = 6
THERMAL_SWING_300K = 59.5  # mV/decade, ln(10)·kT/q at 300 K (k T/q = 25.85 mV)

LEVELLING = ("none", "line through reference range", "common line through both ranges")
FEATURES = ("raised line", "trench")
PEAK_SHAPES = ("Gaussian", "Lorentzian")
PEAK_OR_DIP = ("peak", "dip")
OR_A_DIP = ' If your curve has a dip, choose dip in "Peak or dip".'
CHANNELS = ("n-channel", "p-channel")

SCHRODER = (
    "D. K. Schroder, Semiconductor Material and Device Characterization, 3rd ed., Wiley, 2006"
)
DRAPER_SMITH = "N. R. Draper and H. Smith, Applied Regression Analysis, 3rd ed., Wiley, 1998"
GUM = (
    "JCGM 100:2008, Evaluation of measurement data - Guide to the expression of uncertainty "
    "in measurement (GUM)"
)


# ---------------------------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------------------------


def _mean(values: Sequence[float]) -> float:
    return math.fsum(values) / len(values)


def _sample_std(values: Sequence[float]) -> float:
    """Sample standard deviation (n - 1 in the denominator); needs at least two values."""
    centre = _mean(values)
    return math.sqrt(math.fsum((v - centre) ** 2 for v in values) / (len(values) - 1))


def _profile(
    title: str, rows: Sequence[Sequence[float]], what: str
) -> tuple[list[float], list[float]]:
    """Sort (x, y) rows by x. Refuse tables whose x values are all equal or repeat."""
    points = sorted((float(row[0]), float(row[1])) for row in rows)
    if len(points) < 2:
        raise CalculatorError(f"{title}: the {what} needs at least two points")
    if points[0][0] == points[-1][0]:
        raise CalculatorError(
            f"{title}: all x values of the {what} are equal ({points[0][0]:g}); "
            "the evaluation needs points at different x"
        )
    for (x1, _), (x2, _) in pairwise(points):
        if x1 == x2:
            raise CalculatorError(
                f"{title}: the x value {x1:g} appears twice in the {what}; enter "
                "one reading per x (remove or average the repeats)"
            )
    return [p[0] for p in points], [p[1] for p in points]


def _line_fit(
    title: str, xs: Sequence[float], ys: Sequence[float], what: str, x_name: str = "x values"
) -> dict[str, Any]:
    """Least-squares straight line y = slope·x + intercept, with R² and standard errors.

    Standard errors (n > 2): s² = SSE/(n − 2), se(slope) = √(s²/Sxx),
    se(intercept) = √(s²·(1/n + x̄²/Sxx)) (Draper and Smith, chapter 1)."""
    n = len(xs)
    if n < 2:
        raise CalculatorError(
            f"{title}: a straight line through the {what} needs at least two points"
        )
    if min(xs) == max(xs):
        raise CalculatorError(
            f"{title}: all {x_name} of the {what} are equal ({xs[0]:g}); a straight "
            "line needs at least two different values"
        )
    mean_x, mean_y = _mean(xs), _mean(ys)
    sxx = math.fsum((x - mean_x) ** 2 for x in xs)
    sxy = math.fsum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys, strict=True))
    syy = math.fsum((y - mean_y) ** 2 for y in ys)
    slope = sxy / sxx
    intercept = mean_y - slope * mean_x
    sse = math.fsum((y - intercept - slope * x) ** 2 for x, y in zip(xs, ys, strict=True))
    r_squared = 1.0 - sse / syy if syy > 0.0 else None
    se_slope = se_intercept = None
    if n > 2:
        variance = sse / (n - 2)
        se_slope = math.sqrt(variance / sxx)
        se_intercept = math.sqrt(variance * (1.0 / n + mean_x * mean_x / sxx))
    return {
        "slope": slope,
        "intercept": intercept,
        "r_squared": r_squared,
        "sse": sse,
        "se_slope": se_slope,
        "se_intercept": se_intercept,
        "n": n,
    }


def _points(xs: Sequence[float], ys: Sequence[float]) -> list[list[float]]:
    """Chart points, thinned to at most MAX_SERIES_POINTS by taking every k-th point."""
    step = max(1, math.ceil(len(xs) / MAX_SERIES_POINTS))
    return [[x, y] for x, y in zip(list(xs)[::step], list(ys)[::step], strict=True)]


def _series(
    name: str,
    x_label: str,
    x_unit: str,
    y_label: str,
    y_unit: str,
    xs: Sequence[float],
    ys: Sequence[float],
) -> dict[str, Any]:
    return {
        "name": name,
        "xLabel": x_label,
        "xUnit": x_unit,
        "yLabel": y_label,
        "yUnit": y_unit,
        "points": _points(xs, ys),
    }


def _crossing(xa: float, ya: float, xb: float, yb: float, level: float) -> float:
    """x where the straight line through (xa, ya) and (xb, yb) reaches ``level`` (ya != yb)."""
    return xa + (level - ya) * (xb - xa) / (yb - ya)


# ---------------------------------------------------------------------------------------------
# Four-point probe
# ---------------------------------------------------------------------------------------------


def _four_point_probe(values: dict[str, Any]) -> dict[str, Any]:
    title = "Four-point probe"
    rows = values["iv_points"]
    currents = [row[0] for row in rows]
    voltages = [row[1] for row in rows]
    warnings: list[str] = []
    notes: dict[str, str] = {}
    offset = r_squared = None
    if len(rows) == 1:
        if currents[0] == 0.0:
            raise CalculatorError(f"{title}: the current is zero, so V/I cannot be formed")
        resistance = voltages[0] / currents[0]
        notes["offset_voltage"] = "needs at least two I–V points"
        notes["r_squared"] = "needs at least two I–V points"
        warnings.append(
            "Only one I–V point: a constant extra voltage (an offset from temperature "
            "differences or from the amplifier) is not removed. Measure at +I and −I and "
            "enter both rows."
        )
    else:
        fit = _line_fit(title, currents, voltages, "I–V points", "currents")
        resistance, offset, r_squared = fit["slope"], fit["intercept"], fit["r_squared"]
        if len(rows) >= 3 and r_squared is not None and r_squared < 0.999:
            warnings.append(
                f"The I–V points are not on a straight line (R² = {r_squared:.5f}): "
                "heating, non-ohmic probe contacts or a current that is too high."
            )
        largest = max(abs(v) for v in voltages)
        if largest > 0.0 and abs(offset) > 0.05 * largest:
            warnings.append(
                f"The offset voltage ({offset:.4g} mV) is more than 5 % of the largest "
                "voltage: check thermal voltages and the voltmeter zero."
            )
    if not resistance > 0.0:
        raise CalculatorError(
            f"{title}: V/I = {resistance:.4g} Ω is not positive; the inner-probe "
            "voltage must rise with the current (check wiring and signs)"
        )
    sheet = PI_OVER_LN2 * resistance * values["correction_factor"]
    thickness = values["thickness"]
    spacing = values["probe_spacing"]
    resistivity = None
    if thickness is None:
        notes["resistivity"] = "enter the film thickness to get the resistivity"
    else:
        resistivity = sheet * thickness * 1e-7  # Ω × cm (1 nm = 1e-7 cm)
        if spacing is not None and thickness * 1e-3 > 0.5 * spacing:
            warnings.append(
                "The film is thicker than half the probe spacing: the thin-sheet formula "
                "does not hold; use the thickness correction for your geometry."
            )
    low, high = min(currents), max(currents)
    intercept = offset if offset is not None else 0.0
    series = [
        _series("measured", "current", "mA", "voltage", "mV", currents, voltages),
        _series(
            "fitted line",
            "current",
            "mA",
            "voltage",
            "mV",
            [low, high],
            [intercept + resistance * low, intercept + resistance * high],
        ),
    ]
    return {
        "sheet_resistance": sheet,
        "resistivity": resistivity,
        "resistance": resistance,
        "offset_voltage": offset,
        "r_squared": r_squared,
        "warnings": warnings,
        "notes": notes,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Van der Pauw
# ---------------------------------------------------------------------------------------------


def solve_van_der_pauw(resistance_a: float, resistance_b: float) -> dict[str, float]:
    """Sheet resistance R_s from van der Pauw's equation exp(−πR_A/R_s) + exp(−πR_B/R_s) = 1.

    The left side rises monotonically with R_s, and the root lies in
    [π·min(R_A, R_B)/ln 2, π·max(R_A, R_B)/ln 2] (at the lower end one term is ½ and the other at
    most ½, at the upper end one is ½ and the other at least ½). Bisection on that bracket ends when
    the bracket is narrower than 0.1·1e-12 of R_s, so the midpoint is within 1e-12 (relative)."""
    if not (resistance_a > 0.0 and resistance_b > 0.0):
        raise CalculatorError("Van der Pauw: R_A and R_B must both be positive")

    larger, smaller = max(resistance_a, resistance_b), min(resistance_a, resistance_b)

    def residual(sheet: float) -> float:
        # expm1 keeps the digits that "exp(...) − 1" loses when the two resistances differ a lot
        return math.exp(-math.pi * larger / sheet) + math.expm1(-math.pi * smaller / sheet)

    low = PI_OVER_LN2 * smaller
    high = PI_OVER_LN2 * larger
    iterations = 0
    while high - low > 0.1 * VDP_RELATIVE_TOLERANCE * low:
        middle = 0.5 * (low + high)
        if not low < middle < high:  # floating-point resolution reached
            break
        iterations += 1
        if iterations > 400:
            raise CalculatorError("Van der Pauw: the solution did not converge")
        if residual(middle) < 0.0:
            low = middle
        else:
            high = middle
    sheet = 0.5 * (low + high)
    return {"sheet_resistance": sheet, "iterations": iterations, "residual": residual(sheet)}


def _van_der_pauw(values: dict[str, Any]) -> dict[str, Any]:
    r_a, r_b = values["resistance_a"], values["resistance_b"]
    solution = solve_van_der_pauw(r_a, r_b)
    sheet = solution["sheet_resistance"]
    ratio = r_a / r_b
    warnings: list[str] = []
    notes: dict[str, str] = {}
    if max(ratio, 1.0 / ratio) > 2.0:
        warnings.append(
            f"R_A/R_B = {ratio:.3g}: the two resistances differ by more than a factor of "
            "2. This points to a contact problem (large, misplaced or non-ohmic contacts) "
            "or a strongly non-symmetric sample; check the contacts before using R_s."
        )
    thickness = values["thickness"]
    resistivity = None
    if thickness is None:
        notes["resistivity"] = "enter the film thickness to get the resistivity"
    else:
        resistivity = sheet * thickness * 1e-7  # Ω × cm
    return {
        "sheet_resistance": sheet,
        "resistance_ratio": ratio,
        "correction_factor": sheet / (PI_OVER_LN2 * 0.5 * (r_a + r_b)),
        "resistivity": resistivity,
        "iterations": float(solution["iterations"]),
        "residual": solution["residual"],
        "warnings": warnings,
        "notes": notes,
    }


# ---------------------------------------------------------------------------------------------
# Hall effect
# ---------------------------------------------------------------------------------------------


def _hall(values: dict[str, Any]) -> dict[str, Any]:
    title = "Hall effect"
    hall_voltage = values["hall_voltage"]  # mV, signed
    current = values["current"]  # mA
    field = values["magnetic_field"]  # T
    thickness = values["thickness"]  # nm
    resistivity = values["resistivity"]
    sheet = values["sheet_resistance"]
    if hall_voltage == 0.0:
        raise CalculatorError(
            f"{title}: the Hall voltage is zero, so no carrier density follows; "
            "check the field, the current and the offset subtraction"
        )
    if resistivity is not None and sheet is not None:
        raise CalculatorError(
            f"{title}: enter either the resistivity or the sheet resistance, not both"
        )
    coefficient_si = hall_voltage / current * thickness * 1e-9 / field  # Ω·m/T = m³/C
    coefficient = coefficient_si * 1e6  # cm³/C
    density = 1e-6 / (ELEMENTARY_CHARGE * abs(coefficient_si))  # m⁻³ → cm⁻³
    sheet_density = density * thickness * 1e-7  # cm⁻²
    sign = 1.0 if coefficient > 0.0 else -1.0
    notes: dict[str, str] = {}
    if sheet is not None:
        resistivity = sheet * thickness * 1e-7  # Ω·cm
    mobility = None
    if resistivity is None:
        notes["mobility"] = "enter the resistivity or the sheet resistance to get the mobility"
    else:
        mobility = abs(coefficient) / resistivity  # cm³/C / (Ω·cm) = cm²/(V·s)
    kind = "holes (p-type)" if sign > 0 else "electrons (n-type)"
    table = {
        "columns": ["quantity", "value"],
        "rows": [
            ["carrier type (from the sign of R_H)", kind],
            ["Hall coefficient R_H (cm³/C)", coefficient],
            ["Hall density (cm⁻³)", density],
            ["Hall sheet density (cm⁻²)", sheet_density],
        ],
    }
    return {
        "hall_coefficient": coefficient,
        "carrier_density": density,
        "sheet_density": sheet_density,
        "carrier_sign": sign,
        "mobility": mobility,
        "warnings": [],
        "notes": notes,
        "table": table,
    }


# ---------------------------------------------------------------------------------------------
# Transfer length method
# ---------------------------------------------------------------------------------------------


def _tlm(values: dict[str, Any]) -> dict[str, Any]:
    title = "Transfer length method"
    rows = values["measurements"]
    width = values["contact_width"]
    spacings = [row[0] for row in rows]
    resistances = [row[1] for row in rows]
    for index, (spacing, resistance) in enumerate(zip(spacings, resistances, strict=True), start=1):
        if spacing <= 0.0:
            raise CalculatorError(
                f"{title}: row {index}: the contact spacing must be positive, not {spacing:g} µm"
            )
        if resistance <= 0.0:
            raise CalculatorError(
                f"{title}: row {index}: the resistance must be positive, not {resistance:g} Ω"
            )
    fit = _line_fit(title, spacings, resistances, "TLM data", "contact spacings")
    slope, intercept = fit["slope"], fit["intercept"]
    if slope <= 0.0:
        raise CalculatorError(
            f"{title}: the resistance does not rise with the spacing "
            f"(slope {slope:.4g} Ω/µm); check that each resistance belongs to "
            "its spacing"
        )
    sheet = slope * width  # Ω/µm × µm = Ω/sq
    warnings: list[str] = []
    notes: dict[str, str] = {}
    contact = transfer = resistivity = None
    if intercept > 0.0:
        contact = 0.5 * intercept
        transfer = contact * width / sheet  # µm
        resistivity = sheet * transfer * transfer * 1e-8  # Ω·µm² → Ω·cm²
    else:
        text = (
            "the fitted intercept 2R_c is not positive, so the contact resistance is below "
            "what these data resolve"
        )
        for key in ("contact_resistance", "transfer_length", "specific_contact_resistivity"):
            notes[key] = text
        warnings.append(
            f"The intercept 2R_c = {intercept:.4g} Ω is not positive: the contact "
            "resistance is below the scatter of the data. Use smaller spacings or more "
            "pads."
        )
    if contact is not None and fit["se_intercept"] and intercept < 2.0 * fit["se_intercept"]:
        warnings.append(
            f"R_c = {contact:.3g} Ω is smaller than twice its standard error "
            f"({0.5 * fit['se_intercept']:.3g} Ω): the scatter of the data hides the contact "
            "resistance, so L_T and ρ_c are not reliable either. Use smaller spacings or more pads."
        )
    if len(set(spacings)) < 3:
        warnings.append("Fewer than three different spacings: the straight line cannot be checked.")
    r_squared = fit["r_squared"]
    if r_squared is not None and r_squared < 0.99:
        warnings.append(
            f"R² = {r_squared:.4f}: the points scatter about the line; check probe "
            "contact and the spacings."
        )
    length = values["contact_length"]
    if transfer is not None and length is not None and length < 1.5 * transfer:
        warnings.append(
            f"The contact length ({length:g} µm) is below 1.5 L_T ({1.5 * transfer:.3g} "
            "µm): the contact is too short for this formula, so L_T and ρ_c come out too "
            "large (exact: R_c = R_s·L_T/W·coth(L/L_T)). R_s and R_c are not affected."
        )
    se_slope, se_intercept = fit["se_slope"], fit["se_intercept"]
    zero_spacing = -intercept / slope
    start = min(0.0, zero_spacing)
    end = max(spacings)
    series = [
        _series("measured", "contact spacing", "µm", "resistance", "Ω", spacings, resistances),
        _series(
            "fitted line",
            "contact spacing",
            "µm",
            "resistance",
            "Ω",
            [start, end],
            [intercept + slope * start, intercept + slope * end],
        ),
    ]
    return {
        "sheet_resistance": sheet,
        "contact_resistance": contact,
        "transfer_length": transfer,
        "specific_contact_resistivity": resistivity,
        "zero_resistance_spacing": zero_spacing,
        "r_squared": r_squared,
        "slope_standard_error": se_slope,
        "intercept_standard_error": se_intercept,
        "sheet_resistance_standard_error": None if se_slope is None else se_slope * width,
        "contact_resistance_standard_error": None if se_intercept is None else 0.5 * se_intercept,
        "warnings": warnings,
        "notes": notes,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Step height
# ---------------------------------------------------------------------------------------------


def _step_height(values: dict[str, Any]) -> dict[str, Any]:
    title = "Step height"
    xs, zs = _profile(title, values["profile"], "profile")
    reference = (values["reference_start"], values["reference_end"])
    level = (values["level_start"], values["level_end"])
    for name, (start, end) in (("reference", reference), ("measured level", level)):
        if start >= end:
            raise CalculatorError(
                f"{title}: the {name} range must start below its end ({start:g} to {end:g} µm)"
            )
    if reference[0] <= level[1] and level[0] <= reference[1]:
        raise CalculatorError(
            f"{title}: the reference range and the measured-level range overlap; "
            "they must cover different parts of the profile"
        )
    ref_x = [x for x in xs if reference[0] <= x <= reference[1]]
    ref_z = [z for x, z in zip(xs, zs, strict=True) if reference[0] <= x <= reference[1]]
    lev_x = [x for x in xs if level[0] <= x <= level[1]]
    lev_z = [z for x, z in zip(xs, zs, strict=True) if level[0] <= x <= level[1]]
    for name, points in (("reference", ref_x), ("measured level", lev_x)):
        if len(points) < 2:
            raise CalculatorError(
                f"{title}: the {name} range holds {len(points)} profile point(s); "
                "it needs at least two"
            )
    mode = values["levelling"]
    warnings: list[str] = []
    if mode == LEVELLING[0]:
        tilt = 0.0
        ref_slope = _line_fit(title, ref_x, ref_z, "reference range", "x positions")["slope"]
        shift = abs(ref_slope * (_mean(lev_x) - _mean(ref_x)))
        mean_gap = abs(_mean(lev_z) - _mean(ref_z))
        if mean_gap > 0.0 and shift > 0.02 * mean_gap:
            warnings.append(
                f"The reference range is tilted ({ref_slope:.3g} nm/µm); over the distance "
                f"between the ranges this is {shift:.3g} nm. Choose a levelling."
            )
    elif mode == LEVELLING[1]:
        tilt = _line_fit(title, ref_x, ref_z, "reference range", "x positions")["slope"]
    else:
        mrx, mrz, mlx, mlz = _mean(ref_x), _mean(ref_z), _mean(lev_x), _mean(lev_z)
        sxx = math.fsum((x - mrx) ** 2 for x in ref_x) + math.fsum((x - mlx) ** 2 for x in lev_x)
        sxz = math.fsum((x - mrx) * (z - mrz) for x, z in zip(ref_x, ref_z, strict=True))
        sxz += math.fsum((x - mlx) * (z - mlz) for x, z in zip(lev_x, lev_z, strict=True))
        tilt = sxz / sxx
    ref_levelled = [z - tilt * x for x, z in zip(ref_x, ref_z, strict=True)]
    lev_levelled = [z - tilt * x for x, z in zip(lev_x, lev_z, strict=True)]
    ref_mean, lev_mean = _mean(ref_levelled), _mean(lev_levelled)
    height = lev_mean - ref_mean
    ref_std, lev_std = _sample_std(ref_levelled), _sample_std(lev_levelled)
    if abs(height) < 3.0 * max(ref_std, lev_std):
        warnings.append(
            "The step is smaller than three times the scatter of a level: the result is "
            "dominated by noise."
        )
    levelled = [z - tilt * x - ref_mean for x, z in zip(xs, zs, strict=True)]
    series = [
        _series("profile", "position", "µm", "height", "nm", xs, zs),
        _series("levelled profile", "position", "µm", "height", "nm", xs, levelled),
    ]
    return {
        "step_height": height,
        "reference_std": ref_std,
        "level_std": lev_std,
        "tilt": tilt,
        "reference_points": float(len(ref_x)),
        "level_points": float(len(lev_x)),
        "warnings": warnings,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Roughness
# ---------------------------------------------------------------------------------------------


def _roughness(values: dict[str, Any]) -> dict[str, Any]:
    title = "Roughness"
    xs, zs = _profile(title, values["profile"], "profile")
    fit = _line_fit(title, xs, zs, "profile", "x positions")
    residuals = [z - fit["intercept"] - fit["slope"] * x for x, z in zip(xs, zs, strict=True)]
    largest = max(abs(fit["intercept"]), *(abs(v) for v in (*zs, fit["slope"] * xs[0])))
    largest = max(largest, abs(fit["slope"] * xs[-1]))
    if max(abs(r) for r in residuals) <= 16.0 * sys.float_info.epsilon * largest:
        residuals = [0.0] * len(xs)  # what is left is only rounding in the last digits
    ra = _mean([abs(r) for r in residuals])
    rq = math.sqrt(_mean([r * r for r in residuals]))
    rp = max(residuals)
    rv = abs(min(residuals))
    warnings: list[str] = []
    notes: dict[str, str] = {}
    rsk = rku = None
    if rq > 0.0:
        rsk = _mean([r**3 for r in residuals]) / rq**3
        rku = _mean([r**4 for r in residuals]) / rq**4
    else:
        notes["skewness"] = notes["kurtosis"] = "the profile is a straight line (Rq = 0)"
        warnings.append("The profile is a perfect straight line: all roughness values are zero.")
    steps = [b - a for a, b in pairwise(xs)]
    if max(steps) > 1.01 * min(steps):
        warnings.append(
            "The points are not equally spaced (spacing varies by more than 1 %): "
            "the averages weight every point equally, as for an equally spaced profile."
        )
    if len(xs) < 50:
        warnings.append(f"Only {len(xs)} points: the roughness values are rough estimates.")
    series = [_series("profile minus fitted line", "position", "µm", "height", "nm", xs, residuals)]
    return {
        "ra": ra,
        "rq": rq,
        "rz": rp + rv,
        "rp": rp,
        "rv": rv,
        "skewness": rsk,
        "kurtosis": rku,
        "evaluation_length": xs[-1] - xs[0],
        "removed_slope": fit["slope"],
        "warnings": warnings,
        "notes": notes,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Line width
# ---------------------------------------------------------------------------------------------


def _line_width(values: dict[str, Any]) -> dict[str, Any]:
    title = "Line width"
    xs, zs = _profile(title, values["profile"], "profile")
    fraction = values["threshold_fraction"]
    if fraction >= 1.0:
        raise CalculatorError(
            f"{title}: the threshold fraction must be below 1 (the top itself has no width)"
        )
    sign = 1.0 if values["feature"] == FEATURES[0] else -1.0
    heights = [sign * z for z in zs]
    base, top = min(heights), max(heights)
    if top == base:
        raise CalculatorError(f"{title}: the profile is flat, there is no line to measure")
    level = base + fraction * (top - base)
    peak = heights.index(top)
    n = len(xs)
    i = peak
    while i > 0 and heights[i - 1] >= level:
        i -= 1
    if i == 0:
        raise CalculatorError(
            f"{title}: left of the feature the profile does not fall below the "
            "threshold; the feature must lie completely inside the profile"
        )
    j = peak
    while j < n - 1 and heights[j + 1] >= level:
        j += 1
    if j == n - 1:
        raise CalculatorError(
            f"{title}: right of the feature the profile does not fall below the "
            "threshold; the feature must lie completely inside the profile"
        )
    left = _crossing(xs[i - 1], heights[i - 1], xs[i], heights[i], level)
    right = _crossing(xs[j], heights[j], xs[j + 1], heights[j + 1], level)
    warnings: list[str] = []
    above = [h >= level for h in heights]
    changes = sum(1 for a, b in pairwise(above) if a != b)
    if changes > 2:
        warnings.append(
            "The profile crosses the threshold more than twice: there is more than one "
            "feature or strong noise. The feature around the extreme point was measured."
        )
    if min(i, n - 1 - j) < 3:  # points below the threshold on the left / right side
        warnings.append(
            "Fewer than three background points on one side: the background level "
            "may not be reached."
        )
    series = [
        _series("profile", "position", "µm", "height", "nm", xs, zs),
        _series(
            "threshold",
            "position",
            "µm",
            "height",
            "nm",
            [xs[0], xs[-1]],
            [sign * level, sign * level],
        ),
    ]
    return {
        "width": right - left,
        "left_edge": left,
        "right_edge": right,
        "background_level": sign * base,
        "feature_level": sign * top,
        "threshold_height": sign * level,
        "warnings": warnings,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Film thickness from repeated readings
# ---------------------------------------------------------------------------------------------


def _film_thickness(values: dict[str, Any]) -> dict[str, Any]:
    title = "Film thickness"
    readings = [row[0] for row in values["readings"]]
    for index, value in enumerate(readings, start=1):
        if value <= 0.0:
            raise CalculatorError(
                f"{title}: reading {index} is {value:g} nm; a film thickness must be positive"
            )
    k = values["coverage_factor"]
    n = len(readings)
    mean = _mean(readings)
    std = _sample_std(readings)
    standard = std / math.sqrt(n)
    expanded = k * standard
    warnings: list[str] = []
    if std == 0.0:
        warnings.append(
            "All readings are equal: the scatter is below the instrument resolution, "
            "so the resolution (not this zero) limits the uncertainty."
        )
    if n < 10:
        warnings.append(
            f"Only {n} readings ({n - 1} degrees of freedom): k = 2 is then too small for "
            "about 95 % coverage. Use the Student t factor for these degrees of freedom "
            "(table in GUM annex G)."
        )
    series = [
        _series(
            "readings",
            "reading",
            "",
            "thickness",
            "nm",
            [float(i) for i in range(1, n + 1)],
            readings,
        )
    ]
    return {
        "mean": mean,
        "std_dev": std,
        "standard_uncertainty": standard,
        "expanded_uncertainty": expanded,
        "relative_expanded_uncertainty": 100.0 * expanded / mean,
        "count": float(n),
        "warnings": warnings,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Peak fit (Levenberg-Marquardt)
# ---------------------------------------------------------------------------------------------


def _gaussian(params: Sequence[float], x: float) -> tuple[float, tuple[float, float, float, float]]:
    """y = c + A·exp(−u²/2), u = (x − x0)/σ; returns y and ∂y/∂(x0, σ, A, c)."""
    centre, width, height, background = params
    u = (x - centre) / width
    g = math.exp(-0.5 * u * u)
    return (background + height * g, (height * g * u / width, height * g * u * u / width, g, 1.0))


def _lorentzian(
    params: Sequence[float], x: float
) -> tuple[float, tuple[float, float, float, float]]:
    """y = c + A/(1 + u²), u = (x − x0)/γ (γ = half width at half maximum); returns y and
    ∂y/∂(x0, γ, A, c)."""
    centre, width, height, background = params
    u = (x - centre) / width
    shape = 1.0 / (1.0 + u * u)
    return (
        background + height * shape,
        (
            2.0 * height * u * shape * shape / width,
            2.0 * height * u * u * shape * shape / width,
            shape,
            1.0,
        ),
    )


Model = Callable[[Sequence[float], float], tuple[float, tuple[float, float, float, float]]]


def _sum_squares(
    model: Model, params: Sequence[float], xs: Sequence[float], ys: Sequence[float]
) -> float:
    return math.fsum((y - model(params, x)[0]) ** 2 for x, y in zip(xs, ys, strict=True))


def _solve(matrix: list[list[float]], vector: list[float]) -> list[float] | None:
    """Gaussian elimination with partial pivoting; None when the matrix is singular."""
    size = len(vector)
    rows = [list(matrix[r]) + [vector[r]] for r in range(size)]
    for row in rows:
        if not all(math.isfinite(value) for value in row):
            return None
    for col in range(size):
        pivot = max(range(col, size), key=lambda r: abs(rows[r][col]))
        if rows[pivot][col] == 0.0:
            return None
        rows[col], rows[pivot] = rows[pivot], rows[col]
        for r in range(col + 1, size):
            factor = rows[r][col] / rows[col][col]
            for c in range(col, size + 1):
                rows[r][c] -= factor * rows[col][c]
    solution = [0.0] * size
    for r in range(size - 1, -1, -1):
        total = rows[r][size] - math.fsum(rows[r][c] * solution[c] for c in range(r + 1, size))
        solution[r] = total / rows[r][r]
    if not all(math.isfinite(value) for value in solution):
        return None
    return solution


def fit_peak(
    xs: Sequence[float],
    ys: Sequence[float],
    shape: str,
    max_iterations: int | None = None,
    dip: bool = False,
) -> dict[str, Any]:
    """Fit one Gaussian or Lorentzian peak plus a constant background by Levenberg-Marquardt.

    ``xs`` must be sorted and without repeats. Parameters (x0, width, A, c), width = σ (Gaussian) or
    γ = HWHM (Lorentzian). Start: x0 and A + c from the highest point, c from the lowest point, the
    width from the half-height crossings (linear interpolation). Each iteration solves
    (JᵀJ + λ·diag(JᵀJ))·δ = Jᵀr with the analytic Jacobian J; a step is kept when the sum of
    squares does not grow (then λ/10), otherwise λ×10. Converged when every step component is at
    most 1e-10·(|parameter| + scale), scale = x range for x0 and width, y range for A and c.
    Returns the parameters, FWHM, area, R², iterations and ``converged`` (False when the iteration
    cap is reached or no step lowers the sum of squares).

    A ``dip`` is fitted as the peak of −y; its height, area, background and curve are turned back,
    so height and area are negative."""
    title = "Peak fit"
    if dip:
        ys = [-y for y in ys]
    kind, end = ("dip", "lowest") if dip else ("peak", "highest")
    hint = "" if dip else OR_A_DIP
    if max_iterations is None:
        max_iterations = PEAK_MAX_ITERATIONS
    gaussian = shape == PEAK_SHAPES[0]
    model: Model = _gaussian if gaussian else _lorentzian
    n = len(xs)
    top = max(range(n), key=lambda index: ys[index])
    background = min(ys)
    height = ys[top] - background
    if height <= 0.0:
        raise CalculatorError(f"{title}: all y values are equal; there is no {kind} to fit")
    if top == 0 or top == n - 1:
        raise CalculatorError(
            f"{title}: the {end} point is at the edge of the data; the fit needs "
            f"the {kind} inside the data with both flanks.{hint}"
        )
    half = background + 0.5 * height
    left = right = None
    i = top
    while i > 0 and ys[i - 1] >= half:
        i -= 1
    if i > 0:
        left = _crossing(xs[i - 1], ys[i - 1], xs[i], ys[i], half)
    j = top
    while j < n - 1 and ys[j + 1] >= half:
        j += 1
    if j < n - 1:
        right = _crossing(xs[j], ys[j], xs[j + 1], ys[j + 1], half)
    if left is None and right is None:
        raise CalculatorError(
            f"{title}: the data do not reach half the height of the {kind} on either side; "
            f"measure a wider range around the {kind}"
        )
    if left is None:
        fwhm_start = 2.0 * (right - xs[top])
    elif right is None:
        fwhm_start = 2.0 * (xs[top] - left)
    else:
        fwhm_start = right - left
    width = fwhm_start / GAUSS_FWHM_PER_SIGMA if gaussian else 0.5 * fwhm_start
    params = [xs[top], width, height, background]
    span_x = xs[-1] - xs[0]
    scale = (span_x, span_x, height, height)
    sse = _sum_squares(model, params, xs, ys)
    damping = 1e-3
    converged = False
    iterations = 0
    for _ in range(max_iterations):
        iterations += 1
        jtj = [[0.0] * 4 for _ in range(4)]
        jtr = [0.0] * 4
        for x, y in zip(xs, ys, strict=True):
            value, jac = model(params, x)
            resid = y - value
            for r in range(4):
                jtr[r] += jac[r] * resid
                for c in range(4):
                    jtj[r][c] += jac[r] * jac[c]
        accepted = small = False
        trial, trial_sse = params, sse
        while damping < 1e16:
            damped = [
                [jtj[r][c] * (1.0 + damping) if r == c else jtj[r][c] for c in range(4)]
                for r in range(4)
            ]
            step = _solve(damped, jtr)
            if step is not None:
                small = all(
                    abs(s) <= PEAK_STEP_TOLERANCE * (abs(p) + sc)
                    for s, p, sc in zip(step, params, scale, strict=True)
                )
                candidate = [p + s for p, s in zip(params, step, strict=True)]
                if candidate[1] > 0.0:
                    candidate_sse = _sum_squares(model, candidate, xs, ys)
                    if math.isfinite(candidate_sse) and candidate_sse <= sse:
                        trial, trial_sse, accepted = candidate, candidate_sse, True
                        break
                if small:
                    break
            damping *= 10.0
        if accepted:
            params, sse = trial, trial_sse
            damping = max(damping / 10.0, 1e-12)
        if small:
            converged = True
            break
        if not accepted:
            break
    centre, width, height, background = params
    if gaussian:
        fwhm = GAUSS_FWHM_PER_SIGMA * width
        area = height * width * math.sqrt(2.0 * math.pi)
    else:
        fwhm = 2.0 * width
        area = math.pi * height * width
    mean_y = _mean(ys)
    total = math.fsum((y - mean_y) ** 2 for y in ys)
    sign = -1.0 if dip else 1.0
    return {
        "centre": centre,
        "fwhm": fwhm,
        "height": sign * height,
        "area": sign * area,
        "background": sign * background,
        "r_squared": 1.0 - sse / total,
        "iterations": iterations,
        "converged": converged,
        "fitted": [sign * model(params, x)[0] for x in xs],
    }


def _peak_fit(values: dict[str, Any]) -> dict[str, Any]:
    title = "Peak fit"
    if len(values["spectrum"]) > PEAK_MAX_POINTS:
        raise CalculatorError(
            f"{title}: {len(values['spectrum'])} points entered; the fit takes at most "
            f"{PEAK_MAX_POINTS} points. Cut out the range around the peak."
        )
    xs, ys = _profile(title, values["spectrum"], "spectrum")
    dip = values["direction"] == "dip"
    kind, hint = ("dip", "") if dip else ("peak", OR_A_DIP)
    result = fit_peak(xs, ys, values["shape"], dip=dip)
    if not result["converged"]:
        raise CalculatorError(
            f"{title}: the fit did not converge (stopped after "
            f"{result['iterations']} iterations); check that the data hold one "
            f"clear {kind} on a flat background, or try the other peak shape.{hint}"
        )
    warnings: list[str] = []
    if not xs[0] <= result["centre"] <= xs[-1]:
        raise CalculatorError(
            f"{title}: the best fit puts the {kind} outside the measured range, so its values "
            f"mean nothing. Check that the data hold one clear {kind} on a flat background.{hint}"
        )
    if result["fwhm"] > 0.5 * (xs[-1] - xs[0]):
        warnings.append(
            f"The {kind} is wide compared with the data range: background and height are "
            "hard to separate; measure a wider range."
        )
    spacing = min(b - a for a, b in pairwise(xs))
    if result["fwhm"] < 3.0 * spacing:
        warnings.append(
            f"Fewer than about three points across the width (FWHM) of the {kind}: measure with "
            "smaller steps."
        )
    if (result["height"] < 0.0) != dip:
        warnings.append(f"The fit found a {'peak' if dip else 'dip'}, not a {kind}.")
    if result["r_squared"] < 0.95:
        warnings.append(
            f"R² = {result['r_squared']:.3f}: one {kind} of this shape does not describe "
            "the data well (overlapping peaks, sloped background or the other shape)."
        )
    series = [
        _series("measured", "x", "", "y", "", xs, ys),
        _series("fit", "x", "", "y", "", xs, result["fitted"]),
    ]
    return {
        "centre": result["centre"],
        "fwhm": result["fwhm"],
        "height": result["height"],
        "area": result["area"],
        "background": result["background"],
        "r_squared": result["r_squared"],
        "iterations": float(result["iterations"]),
        "warnings": warnings,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# MOSFET transfer curve
# ---------------------------------------------------------------------------------------------


def _steepest_decade(points: Sequence[tuple[float, float]]) -> tuple[float, float, float] | None:
    """Smallest ΔV/Δlog10(I) over windows that start at a point and end at the first later point
    whose current is at least one decade higher. ``points`` are (V, log10 I) in rising V. Returns
    (V per decade, V start, V end) or None. The first later point with a value ≥ target is found
    by binary search in the stack of forward maxima, so the search is O(n log n)."""
    best = None
    stack: list[int] = []  # indices > a that are new maxima seen from a; values fall toward the end
    for a in range(len(points) - 1, -1, -1):
        if a + 1 < len(points):
            nxt = a + 1
            while stack and points[stack[-1]][1] <= points[nxt][1]:
                stack.pop()
            stack.append(nxt)
        target = points[a][1] + 1.0 - 1e-9
        low, high = 0, len(stack)  # first position whose value is below the target
        while low < high:
            middle = (low + high) // 2
            if points[stack[middle]][1] >= target:
                low = middle + 1
            else:
                high = middle
        if low > 0:
            b = stack[low - 1]
            swing = (points[b][0] - points[a][0]) / (points[b][1] - points[a][1])
            if best is None or swing < best[0]:
                best = (swing, points[a][0], points[b][0])
    return best


def _mosfet(values: dict[str, Any]) -> dict[str, Any]:
    title = "MOSFET transfer curve"
    sign = 1.0 if values["channel"] == CHANNELS[0] else -1.0
    flipped = [(sign * row[0], sign * row[1]) for row in values["transfer_curve"]]
    gate, drain = _profile(title, flipped, "transfer curve")
    vds = values["drain_voltage"]
    n = len(gate)
    if max(drain) <= 0.0:
        raise CalculatorError(
            f"{title}: the drain current never has the sign of an "
            f"{values['channel']} device; check the channel type and the signs"
        )
    gm = []
    for k in range(n):
        lo, hi = max(k - 1, 0), min(k + 1, n - 1)
        gm.append((drain[hi] - drain[lo]) / (gate[hi] - gate[lo]))
    peak = max(range(n), key=lambda index: gm[index])
    gm_max = gm[peak]
    if gm_max <= 0.0:
        raise CalculatorError(f"{title}: the drain current never rises with the gate voltage")
    intercept = gate[peak] - drain[peak] / gm_max
    threshold = intercept - 0.5 * vds
    warnings: list[str] = []
    notes: dict[str, str] = {}
    if peak == n - 1:
        warnings.append(
            "The transconductance is highest at the last point: it may still rise; "
            "extend the gate sweep before trusting V_T."
        )
    if vds > 0.2 * (gate[-1] - threshold):
        warnings.append(
            "|V_DS| is not small compared with V_GS − V_T at the end of the sweep: the "
            "linear-region extrapolation assumes V_DS ≪ V_GS − V_T."
        )
    below = [
        (v, math.log10(i)) for v, i in zip(gate, drain, strict=True) if i > 0.0 and v <= threshold
    ]
    decade = _steepest_decade(below)
    swing = None
    if decade is None:
        notes["subthreshold_swing"] = "the data hold no full decade of current below V_T"
    else:
        swing = 1000.0 * decade[0]
        if swing < THERMAL_SWING_300K:
            warnings.append(
                f"Subthreshold swing {swing:.1f} mV/decade is below the 59.5 mV/decade "
                "limit of a conventional MOSFET at 300 K: check noise, sampling and "
                "the device type."
            )
    if min(drain) < 0.0:
        warnings.append(
            "Some currents have the opposite sign (noise, leakage or an offset of the "
            "instrument): the smallest current, and with it the on/off ratio, is then not a "
            "property of the transistor."
        )
    magnitudes = [abs(i) for i in drain]
    smallest = min(magnitudes)
    ratio = None
    if smallest == 0.0:
        notes["on_off_ratio"] = "the smallest current is zero (below the instrument range)"
    else:
        ratio = max(magnitudes) / smallest
    tangent_x = [intercept, gate[-1]]
    tangent_y = [0.0, gm_max * (gate[-1] - intercept)]
    series = [
        _series(
            "drain current",
            "V_GS",
            "V",
            "I_D",
            "A",
            [sign * v for v in gate],
            [sign * i for i in drain],
        ),
        _series(
            "tangent at maximum g_m",
            "V_GS",
            "V",
            "I_D",
            "A",
            [sign * v for v in tangent_x],
            [sign * i for i in tangent_y],
        ),
        _series(
            "transconductance",
            "V_GS",
            "V",
            "g_m",
            "µS",
            [sign * v for v in gate],
            [1e6 * g for g in gm],
        ),
    ]
    logs = [(sign * v, math.log10(abs(i))) for v, i in zip(gate, drain, strict=True) if i != 0.0]
    if logs:
        series.append(
            _series(
                "log10 |I_D|",
                "V_GS",
                "V",
                "log10 |I_D|",
                "log10(A)",
                [p[0] for p in logs],
                [p[1] for p in logs],
            )
        )
    return {
        "threshold_voltage": sign * threshold,
        "max_transconductance": 1e6 * gm_max,
        "gate_voltage_at_max_gm": sign * gate[peak],
        "subthreshold_swing": swing,
        "on_off_ratio": ratio,
        "warnings": warnings,
        "notes": notes,
        "series": series,
    }


# ---------------------------------------------------------------------------------------------
# Uncertainty budget
# ---------------------------------------------------------------------------------------------


def _uncertainty_budget(values: dict[str, Any]) -> dict[str, Any]:
    title = "Uncertainty budget"
    rows = values["contributions"]
    for index, (_, u) in enumerate(rows, start=1):
        if u < 0.0:
            raise CalculatorError(
                f"{title}: row {index}: a standard uncertainty cannot be negative ({u:g})"
            )
    terms = [c * u for c, u in rows]
    variance = math.fsum(t * t for t in terms)
    if variance == 0.0:
        raise CalculatorError(
            f"{title}: every contribution c_i·u_i is zero; there is nothing to combine"
        )
    combined = math.sqrt(variance)
    expanded = values["coverage_factor"] * combined
    shares = [100.0 * t * t / variance for t in terms]
    notes: dict[str, str] = {}
    result_value = values["result_value"]
    relative = None
    if result_value is None:
        notes["relative_expanded_uncertainty"] = "enter the result value to get the relative value"
    elif result_value == 0.0:
        notes["relative_expanded_uncertainty"] = "not defined for a result value of zero"
    else:
        relative = 100.0 * expanded / abs(result_value)
    table = {
        "columns": ["contribution", "c_i", "u_i", "c_i·u_i", "share of u_c² (%)"],
        "rows": [
            [index, c, u, t, s]
            for index, ((c, u), t, s) in enumerate(zip(rows, terms, shares, strict=True), start=1)
        ],
    }
    return {
        "combined_uncertainty": combined,
        "expanded_uncertainty": expanded,
        "largest_share": max(shares),
        "relative_expanded_uncertainty": relative,
        "warnings": [],
        "notes": notes,
        "table": table,
    }


# ---------------------------------------------------------------------------------------------
# Individuals control chart
# ---------------------------------------------------------------------------------------------


def _control_chart(values: dict[str, Any]) -> dict[str, Any]:
    data = [row[0] for row in values["run_values"]]
    n = len(data)
    centre = _mean(data)
    ranges = [abs(b - a) for a, b in pairwise(data)]
    mr_bar = _mean(ranges)
    upper = centre + CHART_LIMIT_FACTOR * mr_bar
    lower = centre - CHART_LIMIT_FACTOR * mr_bar
    outside = []
    for run, value in enumerate(data, start=1):
        if value > upper:
            outside.append([run, value, "above the upper limit"])
        elif value < lower:
            outside.append([run, value, "below the lower limit"])
    warnings: list[str] = []
    if n < 20:
        warnings.append(
            f"Only {n} runs: limits from fewer than about 20 runs are rough; recompute "
            "them when more runs are in."
        )
    if mr_bar == 0.0:
        warnings.append(
            "All values are equal: the limits have zero width (check the instrument resolution)."
        )
    runs = [float(r) for r in range(1, n + 1)]
    ends = [1.0, float(n)]
    series = [
        _series("values", "run", "", "value", "", runs, data),
        _series("centre line", "run", "", "value", "", ends, [centre, centre]),
        _series("upper control limit", "run", "", "value", "", ends, [upper, upper]),
        _series("lower control limit", "run", "", "value", "", ends, [lower, lower]),
    ]
    return {
        "mean": centre,
        "mean_moving_range": mr_bar,
        "upper_limit": upper,
        "lower_limit": lower,
        "sigma_estimate": mr_bar / CHART_D2,
        "moving_range_upper_limit": CHART_D4 * mr_bar,
        "points_outside": float(len(outside)),
        "warnings": warnings,
        "series": series,
        "table": {"columns": ["run", "value", "position"], "rows": outside},
    }


# ---------------------------------------------------------------------------------------------
# Two-level full factorial plan
# ---------------------------------------------------------------------------------------------


def _factorial(values: dict[str, Any]) -> dict[str, Any]:
    title = "Two-level full factorial plan"
    factors = values["factors"]
    k = len(factors)
    if k > FACTORIAL_MAX_FACTORS:
        raise CalculatorError(
            f"{title}: {k} factors would need 2^{k} runs; this plan takes 2 to "
            f"{FACTORIAL_MAX_FACTORS} factors (use a fractional plan for more)"
        )
    warnings: list[str] = []
    for index, (low, high) in enumerate(factors, start=1):
        if low == high:
            raise CalculatorError(
                f"{title}: factor {index} has the same low and high level "
                f"({low:g}); it would not be varied"
            )
        if low > high:
            warnings.append(
                f"Factor {index}: the low level is above the high level; the coded −1 "
                "level is the larger value."
            )
    centre = values["centre_points"]
    centre_count = 0
    if centre is not None:
        if centre != int(centre):
            raise CalculatorError(
                f"{title}: the number of centre points must be a whole number, not {centre:g}"
            )
        centre_count = int(centre)
    factorial_runs = 2**k
    coded = [[1 if (run >> j) & 1 else -1 for j in range(k)] for run in range(factorial_runs)]
    coded += [[0] * k for _ in range(centre_count)]
    total = len(coded)

    def level(j: int, code: int) -> float:
        low, high = factors[j]
        if code < 0:
            return low
        if code > 0:
            return high
        return 0.5 * (low + high)

    responses = values["responses"]
    y = None
    if responses is not None:
        if len(responses) != total:
            raise CalculatorError(
                f"{title}: the plan has {total} runs but {len(responses)} "
                "responses were entered; enter one response per run in standard "
                "order (centre runs last)"
            )
        y = [row[0] for row in responses]
    letters = "ABCDEF"
    columns = (
        ["run"]
        + [f"{letters[j]} (coded)" for j in range(k)]
        + [f"{letters[j]} (level)" for j in range(k)]
    )
    if y is not None:
        columns.append("response")
    rows = []
    for run, codes in enumerate(coded, start=1):
        row: list[Any] = [run] + list(codes) + [level(j, c) for j, c in enumerate(codes)]
        if y is not None:
            row.append(y[run - 1])
        rows.append(row)
    result: dict[str, Any] = {
        "run_count": float(total),
        "factorial_runs": float(factorial_runs),
        "factor_count": float(k),
    }
    notes: dict[str, str] = {}
    for j in range(FACTORIAL_MAX_FACTORS):
        key = f"main_effect_{j + 1}"
        if j >= k:
            result[key] = None
            notes[key] = f"the plan has {k} factors"
        elif y is None:
            result[key] = None
            notes[key] = "enter the responses (one per run, standard order) to get main effects"
        else:
            high_mean = _mean([y[r] for r in range(factorial_runs) if coded[r][j] > 0])
            low_mean = _mean([y[r] for r in range(factorial_runs) if coded[r][j] < 0])
            result[key] = high_mean - low_mean
    if y is not None and centre_count > 0:
        result["curvature"] = _mean(y[factorial_runs:]) - _mean(y[:factorial_runs])
    else:
        result["curvature"] = None
        notes["curvature"] = "needs centre points and their responses"
    result.update(
        {"warnings": warnings, "notes": notes, "table": {"columns": columns, "rows": rows}}
    )
    return result


# ---------------------------------------------------------------------------------------------
# Example data, made from known values (used by the registered examples and the tests)
# ---------------------------------------------------------------------------------------------


def example_step_profile() -> list[list[float]]:
    """x = 0 … 20 µm in 1 µm steps; z = 0.5 nm/µm·x (tilted sample) plus 100 nm from x = 11 µm."""
    return [[float(x), 0.5 * x + (100.0 if x >= 11 else 0.0)] for x in range(21)]


def example_roughness_profile() -> list[list[float]]:
    """40 points, 0.5 µm apart: z = 5 nm + 0.3 nm/µm·x + 10 nm·(0, 1, −2, 1) repeated. The pattern
    sums to zero and is orthogonal to x in every block of four, so the fitted line is the added
    line and the residuals are exactly the pattern."""
    pattern = (0.0, 1.0, -2.0, 1.0)
    return [[0.5 * i, 5.0 + 0.3 * (0.5 * i) + 10.0 * pattern[i % 4]] for i in range(40)]


def example_line_profile(offset: float = 0.0) -> list[list[float]]:
    """A trapezoid line 100 nm high: flat 0 to 2 µm, rising to 4 µm, top to 8 µm, falling to 10 µm,
    flat to 12 µm; 25 points 0.5 µm apart; plus a constant offset."""
    rows = []
    for i in range(25):
        x = 0.5 * i
        if x <= 2.0:
            z = 0.0
        elif x <= 4.0:
            z = 50.0 * (x - 2.0)
        elif x <= 8.0:
            z = 100.0
        elif x <= 10.0:
            z = 100.0 - 50.0 * (x - 8.0)
        else:
            z = 0.0
        rows.append([x, z + offset])
    return rows


def example_gaussian_spectrum() -> list[list[float]]:
    """81 points, x = 0 … 20 in steps of 0.25: y = 50 + 1000·exp(−(x − 10.3)²/(2·1.5²))."""
    return [
        [0.25 * i, 50.0 + 1000.0 * math.exp(-((0.25 * i - 10.3) ** 2) / (2.0 * 1.5**2))]
        for i in range(81)
    ]


def example_lorentzian_spectrum() -> list[list[float]]:
    """101 points, x = 0 … 10 in steps of 0.1: y = 10 + 200/(1 + ((x − 5.2)/0.8)²)."""
    return [[0.1 * i, 10.0 + 200.0 / (1.0 + ((0.1 * i - 5.2) / 0.8) ** 2)] for i in range(101)]


def example_transfer_curve(sign: float = 1.0) -> list[list[float]]:
    """V_GS = 0 … 1.2 V in 20 mV steps, V_DS = 0.1 V, V_T = 0.5 V. Below 0.58 V: 100 mV/decade
    exponential reaching 3 µA at 0.58 V; 0.58 to 0.9 V: I_D = 100 µS·(V_GS − 0.55 V) (straight
    line with V_T + V_DS/2 = 0.55 V); above 0.9 V the slope falls (−10 µA/V²·(V_GS − 0.9 V)²).
    ``sign`` = −1 gives the p-channel mirror image."""
    rows = []
    for i in range(61):
        v = i / 50
        if i <= 29:
            current = 3e-6 * 10.0 ** ((v - 0.58) / 0.1)
        elif i <= 45:
            current = 1e-4 * (v - 0.55)
        else:
            current = 1e-4 * (v - 0.55) - 1e-5 * (v - 0.9) ** 2
        rows.append([sign * v, sign * current])
    return rows


# ---------------------------------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------------------------------

register(
    Calculator(
        id="measure-four-point-probe",
        title="Four-point probe sheet resistance",
        area="measure",
        milestone=6,
        summary="Sheet resistance (and resistivity) of a film, measured with four probes in a row "
        "at equal distances.",
        formula=(
            "R_s = (π/ln 2)·(V/I)·F = 4.5324·(V/I)·F;  V/I = slope of the least-squares line "
            "through the I–V points (one point: V/I);  ρ = R_s·t"
        ),
        limits=(
            "Collinear, equally spaced probes; current through the outer, voltage at the inner "
            "probes.",
            "F = 1 only for a thin sheet (thickness below about half the probe spacing) that is "
            "much larger than the probe spacing and far from its edges; otherwise enter the "
            "geometric factor for the sample, e.g. from Smits (1958).",
            "The film must be uniform and isolated from the substrate (e.g. by a junction or an "
            "insulator); ohmic, small probe contacts.",
            "A curved I–V line (heating, non-ohmic contacts) is warned about, not corrected.",
        ),
        sources=(
            SCHRODER + " (four-point probe, resistivity chapter)",
            "F. M. Smits, Measurement of sheet resistivities with the four-point probe, Bell "
            "System Technical Journal 37, 711 (1958)",
            "L. B. Valdes, Resistivity measurements on germanium for transistors, Proc. IRE 42, "
            "420 (1954)",
            DRAPER_SMITH,
        ),
        inputs=(
            Input(
                "iv_points",
                "I–V points",
                kind="table",
                columns=("current", "voltage"),
                column_units=("mA", "mV"),
                min_rows=1,
                help="Current through the outer probes and voltage between the inner probes. Enter "
                "+I and −I (or a sweep): V/I is the slope of the fitted line, so an offset "
                "voltage drops out. One row gives V/I directly.",
            ),
            Input(
                "correction_factor",
                "Geometric correction factor F",
                minimum=0.0,
                exclusive_minimum=True,
                help="1 for an infinitely large thin sheet (film much thinner than the probe "
                "spacing, sample much larger than it). For small or thick samples enter the factor "
                "for your geometry, e.g. from Smits (1958). No value is assumed.",
            ),
            Input(
                "thickness",
                "Film thickness t",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Only needed for the resistivity.",
            ),
            Input(
                "probe_spacing",
                "Probe spacing s",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Only used to check that the film is thinner than s/2.",
            ),
        ),
        outputs=(
            Output("sheet_resistance", "Sheet resistance R_s", "Ω/sq"),
            Output("resistivity", "Resistivity ρ", "Ω·cm"),
            Output("resistance", "V/I (slope of the I–V line)", "Ω"),
            Output("offset_voltage", "Offset voltage (intercept of the I–V line)", "mV"),
            Output("r_squared", "R² of the I–V line"),
        ),
        compute=_four_point_probe,
        examples=(
            Example(
                "±I sweep with a 0.01 mV offset, F = 1, 200 nm film",
                {
                    "iv_points": [[-1.0, -1.99], [-0.5, -0.99], [0.5, 1.01], [1.0, 2.01]],
                    "correction_factor": 1.0,
                    "thickness": 200.0,
                },
                {
                    "sheet_resistance": 9.064720283654388,
                    "resistivity": 1.8129440567308776e-4,
                    "resistance": 2.0,
                    "offset_voltage": 0.01,
                    "r_squared": 1.0,
                },
                tolerance=1e-9,
                reference="Hand calculation: data V = 2 Ω·I + 0.01 mV, so the slope is 2 Ω "
                "(x̄ = 0, Sxy = 5.0, Sxx = 2.5) and the intercept 0.01 mV; "
                "R_s = (π/ln 2)·2 Ω = 4.532360141827·2 = 9.064720283654 Ω/sq; "
                "ρ = 9.064720283654 Ω × 200e-7 cm = 1.81294405673e-4 Ω·cm.",
            ),
            Example(
                "One point, 1 mV at 1 mA, F = 0.9",
                {"iv_points": [[1.0, 1.0]], "correction_factor": 0.9},
                {"sheet_resistance": 4.079124127644471, "resistance": 1.0},
                tolerance=1e-9,
                reference="Hand calculation: R_s = 4.532360141827194 × 1 Ω × 0.9 = 4.079124127644 "
                "Ω/sq.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-van-der-pauw",
        title="Van der Pauw sheet resistance",
        area="measure",
        milestone=6,
        summary="Sheet resistance of a flat sample of any shape, from two resistances measured "
        "with four contacts on its edge.",
        formula=(
            "exp(−π·R_A/R_s) + exp(−π·R_B/R_s) = 1, solved for R_s by bisection to 1e-12 "
            "(relative);  f = R_s / (π/ln 2 · (R_A + R_B)/2);  ρ = R_s·t"
        ),
        limits=(
            "Contacts small compared with the sample and on its edge; sample of uniform thickness "
            "without holes (simply connected).",
            "R_A and R_B are each the average of four readings (both current directions and the "
            "reciprocal configuration); this calculator takes the two averages, not the eight raw "
            "readings.",
            "R_A/R_B above 2 (or below 1/2) is warned about: contact or geometry problem.",
        ),
        sources=(
            "L. J. van der Pauw, A method of measuring specific resistivity and Hall effect of "
            "discs of arbitrary shape, Philips Research Reports 13, 1 (1958)",
            SCHRODER + " (van der Pauw method, resistivity chapter)",
        ),
        inputs=(
            Input(
                "resistance_a",
                "R_A (current 1→2, voltage V4 − V3)",
                "Ω",
                minimum=0.0,
                exclusive_minimum=True,
                help="Contacts 1, 2, 3, 4 in order around the edge. R_A is the average of "
                "(V4 − V3)/I12, (V3 − V4)/I21, (V2 − V1)/I34 and (V1 − V2)/I43, where I12 enters "
                "at 1 and leaves at 2.",
            ),
            Input(
                "resistance_b",
                "R_B (current 2→3, voltage V1 − V4)",
                "Ω",
                minimum=0.0,
                exclusive_minimum=True,
                help="R_B is the average of (V1 − V4)/I23, (V4 − V1)/I32, (V3 − V2)/I41 and "
                "(V2 − V3)/I14.",
            ),
            Input(
                "thickness",
                "Film thickness t",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Only needed for the resistivity.",
            ),
        ),
        outputs=(
            Output("sheet_resistance", "Sheet resistance R_s", "Ω/sq"),
            Output("resistance_ratio", "Ratio R_A/R_B"),
            Output("correction_factor", "Van der Pauw factor f"),
            Output("resistivity", "Resistivity ρ", "Ω·cm"),
            Output("iterations", "Bisection steps"),
            Output("residual", "Residual of the equation"),
        ),
        compute=_van_der_pauw,
        examples=(
            Example(
                "Symmetric sample, R_A = R_B = 10 Ω",
                {"resistance_a": 10.0, "resistance_b": 10.0, "thickness": 100.0},
                {
                    "sheet_resistance": 45.32360141827194,
                    "resistance_ratio": 1.0,
                    "correction_factor": 1.0,
                    "resistivity": 4.532360141827194e-4,
                },
                tolerance=1e-9,
                reference="Hand calculation: for R_A = R_B = R, 2·exp(−πR/R_s) = 1 gives "
                "R_s = πR/ln 2 = 4.532360141827·10 = 45.32360141827 Ω/sq; "
                "ρ = 45.3236 Ω × 100e-7 cm = 4.532360e-4 Ω·cm.",
            ),
            Example(
                "Asymmetric sample built from R_s = 100 Ω/sq",
                {"resistance_a": 44.12712003, "resistance_b": 9.157204774},
                {"sheet_resistance": 100.0, "resistance_ratio": 4.8188416793},
                tolerance=1e-8,
                reference="Built from known values: with exp(−πR_A/R_s) = 1/4 and "
                "exp(−πR_B/R_s) = 3/4 (sum 1), R_A = 100·ln 4/π = 44.1271200305 Ω and "
                "R_B = 100·ln(4/3)/π = 9.1572047739 Ω; ratio = ln 4/ln(4/3) = 4.8188416793.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-hall",
        title="Hall effect: carrier density, type and mobility",
        area="measure",
        milestone=6,
        summary="Type (electrons or holes), density and mobility of the carriers in a layer, from "
        "the small sideways voltage that appears in a magnetic field (Hall voltage).",
        formula=(
            "R_H = V_H·t/(I·B);  n = 1/(q·|R_H|), q = 1.602176634e-19 C;  n_s = n·t;  type from "
            "the sign of R_H (positive: holes);  μ_H = |R_H|/ρ (ρ = R_s·t when R_s is entered)"
        ),
        limits=(
            "One carrier type dominates; with electrons and holes both present R_H mixes them.",
            "The Hall scattering factor r_H is not applied: n is the Hall density (true density "
            "= r_H·n) and μ_H the Hall mobility (drift mobility = μ_H/r_H).",
            "Uniform layer of thickness t; the sheet density n_s and μ_H from R_s do not depend "
            "on t.",
            "V_H must be free of offsets: V_H = (V(+B) − V(−B))/2. Sign convention: positive V_H "
            "gives R_H > 0 (holes); check the sign of the set-up with a sample of known type.",
        ),
        sources=(
            SCHRODER + " (Hall effect, mobility chapter)",
            "L. J. van der Pauw, A method of measuring specific resistivity and Hall effect of "
            "discs of arbitrary shape, Philips Research Reports 13, 1 (1958)",
            "BIPM, The International System of Units (SI), 9th ed., 2019 (q = 1.602176634e-19 C, "
            "exact)",
        ),
        inputs=(
            Input(
                "hall_voltage",
                "Hall voltage V_H",
                "mV",
                help="Signed. Positive means holes in the convention R_H = V_H·t/(I·B). Remove the "
                "offset with V_H = (V(+B) − V(−B))/2.",
            ),
            Input("current", "Current I", "mA", minimum=0.0, exclusive_minimum=True),
            Input(
                "magnetic_field",
                "Magnetic flux density B",
                "T",
                minimum=0.0,
                exclusive_minimum=True,
            ),
            Input("thickness", "Layer thickness t", "nm", minimum=0.0, exclusive_minimum=True),
            Input(
                "resistivity",
                "Resistivity ρ",
                "Ω·cm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="For the mobility. Enter ρ or R_s, not both.",
            ),
            Input(
                "sheet_resistance",
                "Sheet resistance R_s",
                "Ω/sq",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="For the mobility (ρ = R_s·t). Enter ρ or R_s, not both.",
            ),
        ),
        outputs=(
            Output("hall_coefficient", "Hall coefficient R_H", "cm³/C"),
            Output("carrier_density", "Hall carrier density n", "cm⁻³"),
            Output("sheet_density", "Hall sheet density n_s", "cm⁻²"),
            Output("carrier_sign", "Carrier sign (+1 holes, −1 electrons)"),
            Output("mobility", "Hall mobility μ_H", "cm²/(V·s)"),
        ),
        compute=_hall,
        examples=(
            Example(
                "n-type layer, n = 1e18 cm⁻³, 500 nm, 1 mA, 0.5 T, ρ = 0.01 Ω·cm",
                {
                    "hall_voltage": -6.241509074,
                    "current": 1.0,
                    "magnetic_field": 0.5,
                    "thickness": 500.0,
                    "resistivity": 0.01,
                },
                {
                    "hall_coefficient": -6.241509074,
                    "carrier_density": 1e18,
                    "sheet_density": 5e13,
                    "carrier_sign": -1.0,
                    "mobility": 624.1509074,
                },
                tolerance=1e-8,
                reference="Built from known values: R_H = −1/(q·1e24 m⁻³) = −6.241509074e-6 m³/C "
                "= −6.241509074 cm³/C; V_H = R_H·I·B/t = −6.241509074e-6·1e-3·0.5/5e-7 V "
                "= −6.241509074 mV; n_s = 1e18·5e-5 cm = 5e13 cm⁻²; "
                "μ = 6.241509074/0.01 = 624.1509074 cm²/(V·s).",
            ),
            Example(
                "p-type layer, same magnitude, R_s = 200 Ω/sq",
                {
                    "hall_voltage": 6.241509074,
                    "current": 1.0,
                    "magnetic_field": 0.5,
                    "thickness": 500.0,
                    "sheet_resistance": 200.0,
                },
                {
                    "hall_coefficient": 6.241509074,
                    "carrier_density": 1e18,
                    "carrier_sign": 1.0,
                    "mobility": 624.1509074,
                },
                tolerance=1e-8,
                reference="Hand calculation: ρ = 200 Ω × 500e-7 cm = 0.01 Ω·cm, so the values of "
                "the first example with the sign reversed.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-tlm",
        title="Transfer length method (contact and sheet resistance)",
        area="measure",
        milestone=6,
        summary="Sheet resistance of a layer and resistance of its metal contacts, from pads at "
        "different distances (TLM). Also the transfer length: the distance under the pad edge "
        "within which most of the current enters the metal.",
        formula=(
            "Least squares R_T = (R_s/W)·d + 2R_c;  R_s = slope·W;  R_c = intercept/2;  "
            "L_T = R_c·W/R_s (the line crosses R_T = 0 at d = −2L_T);  "
            "ρ_c = R_c·L_T·W = R_s·L_T²;  standard errors from s² = SSE/(n − 2)"
        ),
        limits=(
            "The sheet resistance under the contacts equals that between them (otherwise L_T and "
            "ρ_c are those of an equivalent contact).",
            "The contact length L should be at least 1.5 L_T. At that length L_T comes out about "
            "10 % and ρ_c about 20 % too large (coth(1.5) = 1.10); R_s and R_c are not affected. A "
            "longer contact is better (warned when L is entered).",
            "Current flows only in the strip of width W (pads as wide as a mesa-isolated strip); "
            "spacing d measured edge to edge.",
            "Standard errors of slope and intercept assume independent, equal scatter; L_T and ρ_c "
            "are given without uncertainty (slope and intercept are correlated).",
        ),
        sources=(
            "H. H. Berger, Models for contacts to planar devices, Solid-State Electronics 15, 145 "
            "(1972)",
            SCHRODER + " (contact resistance chapter, transfer length method)",
            DRAPER_SMITH,
        ),
        inputs=(
            Input(
                "measurements",
                "TLM resistances",
                kind="table",
                columns=("spacing", "resistance"),
                column_units=("µm", "Ω"),
                min_rows=3,
                help="Total resistance between neighbouring pads against their gap (edge to edge). "
                "Repeated spacings are allowed.",
            ),
            Input(
                "contact_width",
                "Contact width W",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="Width of the pads across the current path, equal to the strip width.",
            ),
            Input(
                "contact_length",
                "Contact length L",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Only used to check L ≥ 1.5 L_T.",
            ),
        ),
        outputs=(
            Output("sheet_resistance", "Sheet resistance R_s", "Ω/sq"),
            Output("contact_resistance", "Contact resistance R_c", "Ω"),
            Output("transfer_length", "Transfer length L_T", "µm"),
            Output("specific_contact_resistivity", "Specific contact resistivity ρ_c", "Ω·cm²"),
            Output("zero_resistance_spacing", "Spacing where the line reaches R = 0 (−2L_T)", "µm"),
            Output("r_squared", "R² of the line"),
            Output("slope_standard_error", "Standard error of the slope", "Ω/µm"),
            Output("intercept_standard_error", "Standard error of the intercept", "Ω"),
            Output("sheet_resistance_standard_error", "Standard error of R_s", "Ω/sq"),
            Output("contact_resistance_standard_error", "Standard error of R_c", "Ω"),
        ),
        compute=_tlm,
        examples=(
            Example(
                "Exact data: R_s = 50 Ω/sq, R_c = 2 Ω, W = 100 µm",
                {
                    "measurements": [[5.0, 6.5], [10.0, 9.0], [20.0, 14.0], [40.0, 24.0]],
                    "contact_width": 100.0,
                },
                {
                    "sheet_resistance": 50.0,
                    "contact_resistance": 2.0,
                    "transfer_length": 4.0,
                    "specific_contact_resistivity": 8e-6,
                    "zero_resistance_spacing": -8.0,
                    "r_squared": 1.0,
                    "slope_standard_error": 0.0,
                    "intercept_standard_error": 0.0,
                },
                tolerance=1e-9,
                reference="Built from known values: R = 0.5 Ω/µm·d + 4 Ω; R_s = 0.5·100 = 50 Ω/sq; "
                "R_c = 2 Ω; L_T = 2·100/50 = 4 µm; ρ_c = 50·16 µm² = 800 Ω·µm² = 8e-6 "
                "Ω·cm²; −b/a = −8 µm = −2L_T.",
            ),
            Example(
                "Data with ±0.1 Ω scatter orthogonal to the line",
                {
                    "measurements": [[5.0, 6.6], [10.0, 8.9], [15.0, 11.4], [20.0, 14.1]],
                    "contact_width": 100.0,
                },
                {
                    "sheet_resistance": 50.0,
                    "contact_resistance": 2.0,
                    "transfer_length": 4.0,
                    "r_squared": 0.99872163631,
                    "slope_standard_error": 0.0126491106,
                    "intercept_standard_error": 0.1732050808,
                    "sheet_resistance_standard_error": 1.26491106,
                    "contact_resistance_standard_error": 0.0866025404,
                },
                tolerance=1e-8,
                reference="Hand calculation: scatter (+0.1, −0.1, −0.1, +0.1) sums to 0 and "
                "Σd·e = 0, so slope 0.5 and intercept 4 are exact; SSE = 0.04, s² = 0.02, "
                "Sxx = 125, SST = 31.29: R² = 1 − 0.04/31.29 = 0.99872163631, "
                "se(a) = √(0.02/125) = 0.0126491106, se(b) = √(0.02·(1/4 + 12.5²/125)) "
                "= √0.03 = 0.1732050808.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-step-height",
        title="Step height from a surface profile",
        area="measure",
        milestone=6,
        summary="Height of a step, for example a film edge: the mean height of one range of a "
        "measured profile minus that of a reference range.",
        formula=(
            "Levelled height z' = z − a·x;  a = 0 (none), the least-squares slope of the "
            "reference range, or the common slope of both ranges "
            "(a = Σ(x − x̄_i)(z − z̄_i) / Σ(x − x̄_i)², sums over both ranges, each about its own "
            "mean);  h = mean(z' in level range) − mean(z' in reference range);  s = sample "
            "standard deviation (n − 1) of z' in each range"
        ),
        limits=(
            "The two ranges must lie on flat parts of the profile, away from the edge and its "
            "rounding; they must not overlap.",
            "Tilt is removed as a straight line; bowed samples or scanner bow are not corrected.",
            "Not the ISO 5436-1 evaluation with its fixed region widths; no uncertainty of h is "
            "given (the standard deviations describe the scatter of each level).",
            "h is positive when the level range lies above the reference (film on substrate) and "
            "negative for a trench.",
        ),
        sources=(DRAPER_SMITH + " (least-squares line)",),
        inputs=(
            Input(
                "profile",
                "Surface profile",
                kind="table",
                columns=("x", "z"),
                column_units=("µm", "nm"),
                min_rows=4,
            ),
            Input("reference_start", "Reference range from", "µm"),
            Input("reference_end", "Reference range to", "µm"),
            Input("level_start", "Measured level from", "µm"),
            Input("level_end", "Measured level to", "µm"),
            Input(
                "levelling",
                "Levelling",
                kind="choice",
                choices=LEVELLING,
                help="Common line: one slope fitted to both ranges together (corrects sample tilt "
                "using both levels).",
            ),
        ),
        outputs=(
            Output("step_height", "Step height h", "nm"),
            Output("reference_std", "Standard deviation of the reference level", "nm"),
            Output("level_std", "Standard deviation of the measured level", "nm"),
            Output("tilt", "Removed tilt", "nm/µm"),
            Output("reference_points", "Points in the reference range"),
            Output("level_points", "Points in the level range"),
        ),
        compute=_step_height,
        examples=(
            Example(
                "100 nm step on a tilted sample, common line",
                {
                    "profile": example_step_profile(),
                    "reference_start": 0.0,
                    "reference_end": 8.0,
                    "level_start": 13.0,
                    "level_end": 20.0,
                    "levelling": "common line through both ranges",
                },
                {
                    "step_height": 100.0,
                    "tilt": 0.5,
                    "reference_std": 0.0,
                    "level_std": 0.0,
                    "reference_points": 9.0,
                    "level_points": 8.0,
                },
                tolerance=1e-9,
                reference="Built from known values: z = 0.5 nm/µm·x + 100 nm for x ≥ 11 µm; the "
                "common slope is Σ = (30 + 21)/(60 + 42) = 0.5 and h = 100 nm.",
            ),
            Example(
                "Same profile without levelling",
                {
                    "profile": example_step_profile(),
                    "reference_start": 0.0,
                    "reference_end": 8.0,
                    "level_start": 13.0,
                    "level_end": 20.0,
                    "levelling": "none",
                },
                {"step_height": 106.25, "reference_std": 1.3693063938, "level_std": 1.2247448714},
                tolerance=1e-9,
                reference="Hand calculation: mean z over x = 13…20 is 0.5·16.5 + 100 = 108.25 nm, "
                "over x = 0…8 it is 0.5·4 = 2 nm: h = 106.25 nm (the tilt adds "
                "0.5·12.5 nm); s = 0.5·√7.5 = 1.3693063938 and 0.5·√6 = 1.2247448714 nm.",
            ),
            Example(
                "Same profile, line through the reference range",
                {
                    "profile": example_step_profile(),
                    "reference_start": 0.0,
                    "reference_end": 8.0,
                    "level_start": 13.0,
                    "level_end": 20.0,
                    "levelling": "line through reference range",
                },
                {"step_height": 100.0, "tilt": 0.5},
                tolerance=1e-9,
                reference="Hand calculation: the reference range alone has slope 0.5 nm/µm, so "
                "h = 108.25 − 2 − 0.5·(16.5 − 4) = 100 nm.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-roughness",
        title="Profile roughness (Ra, Rq, Rz, Rsk, Rku)",
        area="measure",
        milestone=6,
        summary="Roughness values of one measured profile (mean, root-mean-square, peak-to-valley "
        "and others) after a straight line has been removed.",
        formula=(
            "r_i = z_i − (a·x_i + b) (least-squares line);  Ra = mean|r|;  Rq = √mean(r²);  "
            "Rp = max r;  Rv = −min r;  Rz = Rp + Rv;  Rsk = mean(r³)/Rq³;  Rku = mean(r⁴)/Rq⁴"
        ),
        limits=(
            "Profile (2D) parameters of one line, not areal (3D, ISO 25178) parameters.",
            "No ISO 16610-21 Gaussian filter and no cut-off λc: only a straight line is removed, "
            "so waviness is included in the values (ISO 4287 parameters are defined on the "
            "filtered profile).",
            "Rz here is the highest peak plus the deepest valley over the whole profile (one "
            "evaluation length, equal to Rt), not the ISO mean over five sampling lengths.",
            "Equally spaced points assumed (warned when the spacing varies); probe tip size and "
            "instrument noise are not removed.",
        ),
        sources=(
            "ISO 4287:1997, Geometrical Product Specifications (GPS) - Surface texture: Profile "
            "method - Terms, definitions and surface texture parameters (withdrawn; replaced by "
            "ISO 21920-2:2021)",
        ),
        inputs=(
            Input(
                "profile",
                "Surface profile",
                kind="table",
                columns=("x", "z"),
                column_units=("µm", "nm"),
                min_rows=8,
                help="Equally spaced points along one line (profilometer or one AFM line).",
            ),
        ),
        outputs=(
            Output("ra", "Ra (arithmetic mean deviation)", "nm"),
            Output("rq", "Rq (root mean square)", "nm"),
            Output("rz", "Rz = Rp + Rv over the profile", "nm"),
            Output("rp", "Rp (highest peak)", "nm"),
            Output("rv", "Rv (deepest valley)", "nm"),
            Output("skewness", "Rsk (skewness)"),
            Output("kurtosis", "Rku (kurtosis)"),
            Output("evaluation_length", "Evaluation length", "µm"),
            Output("removed_slope", "Removed slope", "nm/µm"),
        ),
        compute=_roughness,
        examples=(
            Example(
                "Pattern (0, 1, −2, 1)·10 nm on a tilted line",
                {"profile": example_roughness_profile()},
                {
                    "ra": 10.0,
                    "rq": 12.247448714,
                    "rz": 30.0,
                    "rp": 10.0,
                    "rv": 20.0,
                    "skewness": -0.8164965809,
                    "kurtosis": 2.0,
                    "evaluation_length": 19.5,
                    "removed_slope": 0.3,
                },
                tolerance=1e-8,
                reference="Built from known values: residuals are the pattern 10·(0, 1, −2, 1): "
                "Ra = (0 + 1 + 2 + 1)/4·10 = 10; Rq = √(6/4)·10 = 12.247448714; "
                "Rz = 10 + 20; Rsk = (−6/4)/1.5^1.5 = −1/√1.5 = −0.8164965809; "
                "Rku = (18/4)/1.5² = 2.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-line-width",
        title="Line width from a profile",
        area="measure",
        milestone=6,
        summary="Width of a raised line or a trench at a chosen fraction of its height.",
        formula=(
            "Level = base + f·(top − base) (base = lowest, top = highest point; trench: sign "
            "reversed);  edges = the threshold crossings next to the extreme point, by linear "
            "interpolation between neighbouring points;  width = right edge − left edge"
        ),
        limits=(
            "Base and top are the extreme points of the profile, so noise raises the top and "
            "lowers the base; smooth noisy data first or check the levels shown.",
            "One feature inside the profile with background on both sides (warned when the "
            "profile crosses the threshold more than twice).",
            "The width of a stylus or AFM profile includes the tip shape (tip convolution is not "
            "removed); for SEM line scans the threshold is in signal, not height.",
        ),
        sources=(
            "Definition stated in the formula: width at a fraction f of the height (f = 0.5: "
            "full width at half maximum), crossings by linear interpolation; no external "
            "standard is followed",
        ),
        inputs=(
            Input(
                "profile",
                "Profile across the line",
                kind="table",
                columns=("x", "z"),
                column_units=("µm", "nm"),
                min_rows=5,
            ),
            Input(
                "threshold_fraction",
                "Threshold (fraction of the height)",
                minimum=0.0,
                maximum=1.0,
                exclusive_minimum=True,
                help="0.5 gives the width at half height; below 1.",
            ),
            Input("feature", "Feature", kind="choice", choices=FEATURES),
        ),
        outputs=(
            Output("width", "Width", "µm"),
            Output("left_edge", "Left edge", "µm"),
            Output("right_edge", "Right edge", "µm"),
            Output("background_level", "Background level", "nm"),
            Output("feature_level", "Feature level (top or bottom)", "nm"),
            Output("threshold_height", "Threshold height", "nm"),
        ),
        compute=_line_width,
        examples=(
            Example(
                "Trapezoid line, 50 % threshold",
                {
                    "profile": example_line_profile(),
                    "threshold_fraction": 0.5,
                    "feature": "raised line",
                },
                {
                    "width": 6.0,
                    "left_edge": 3.0,
                    "right_edge": 9.0,
                    "threshold_height": 50.0,
                    "feature_level": 100.0,
                },
                tolerance=1e-9,
                reference="Built from known values: edges z = 50·(x − 2) and z = 500 − 50·x reach "
                "50 nm at x = 3 and 9 µm.",
            ),
            Example(
                "Trapezoid line, 30 % threshold",
                {
                    "profile": example_line_profile(),
                    "threshold_fraction": 0.3,
                    "feature": "raised line",
                },
                {"width": 6.8, "left_edge": 2.6, "right_edge": 9.4},
                tolerance=1e-9,
                reference="Hand calculation: 50·(x − 2) = 30 at x = 2.6; 500 − 50·x = 30 at x = "
                "9.4; both inside one linear segment, so interpolation is exact.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-film-thickness",
        title="Film thickness from repeated readings",
        area="measure",
        milestone=6,
        summary="Mean thickness from repeated readings, with the uncertainty that follows from "
        "their scatter (called a Type A evaluation).",
        formula=("t̄ = Σt_i/n;  s = √(Σ(t_i − t̄)²/(n − 1));  u = s/√n;  U = k·u"),
        limits=(
            "Only the scatter of the readings (Type A) is included; instrument calibration, "
            "resolution and tip or edge effects must be added in an uncertainty budget.",
            "k = 2 gives about 95 % coverage only for many readings; with few readings use the "
            "Student t factor (GUM annex G).",
            "Readings must be independent repeats of the same quantity.",
        ),
        sources=(GUM + ", section 4.2 (Type A evaluation) and section 6 (expanded uncertainty)",),
        inputs=(
            Input(
                "readings",
                "Repeated thickness readings",
                kind="table",
                columns=("thickness",),
                column_units=("nm",),
                min_rows=2,
                help="For example step heights measured at several places or repeated scans.",
            ),
            Input(
                "coverage_factor",
                "Coverage factor k",
                minimum=0.0,
                exclusive_minimum=True,
                help="For example 2 for about 95 % with many readings; no value is assumed.",
            ),
        ),
        outputs=(
            Output("mean", "Mean thickness", "nm"),
            Output("std_dev", "Sample standard deviation s", "nm"),
            Output("standard_uncertainty", "Standard uncertainty of the mean u", "nm"),
            Output("expanded_uncertainty", "Expanded uncertainty U", "nm"),
            Output("relative_expanded_uncertainty", "Relative expanded uncertainty", "%"),
            Output("count", "Number of readings"),
        ),
        compute=_film_thickness,
        examples=(
            Example(
                "Five readings around 100 nm, k = 2",
                {"readings": [[98.0], [102.0], [99.0], [101.0], [100.0]], "coverage_factor": 2.0},
                {
                    "mean": 100.0,
                    "std_dev": 1.5811388301,
                    "standard_uncertainty": 0.7071067812,
                    "expanded_uncertainty": 1.4142135624,
                    "relative_expanded_uncertainty": 1.4142135624,
                    "count": 5.0,
                },
                tolerance=1e-9,
                reference="Hand calculation: deviations −2, 2, −1, 1, 0; Σ = 10; s = √(10/4) = "
                "1.5811388301; u = √(2.5/5) = √0.5 = 0.7071067812; U = 2u = 1.4142135624.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-peak-fit",
        title="Peak fit (Gaussian or Lorentzian)",
        area="measure",
        milestone=6,
        summary="Centre, width, height and area of one peak or dip on a flat background, for "
        "example from "
        "X-ray diffraction (XRD), Raman or photoluminescence (PL).",
        formula=(
            "Gaussian: y = c + A·exp(−(x − x0)²/(2σ²)), FWHM = 2√(2 ln 2)·σ, area = A·σ·√(2π);  "
            "Lorentzian: y = c + A/(1 + ((x − x0)/γ)²), FWHM = 2γ, area = π·A·γ;  "
            "Levenberg-Marquardt least squares with the analytic Jacobian, "
            "(JᵀJ + λ·diag JᵀJ)·δ = Jᵀr;  R² = 1 − SSE/SST"
        ),
        limits=(
            "One peak on a constant background; overlapping peaks, a sloped background or a Voigt "
            "shape are not modelled (a low R² is warned about).",
            "The area is that of the fitted function (integral from −∞ to +∞), not of the data.",
            "Converged when every step is below 1e-10 of the parameter scale; otherwise the "
            "calculation is refused. Start values come from the highest point and the "
            "half-height crossings.",
            "No parameter uncertainties are given; instrument broadening is not removed.",
        ),
        sources=(
            "K. Levenberg, A method for the solution of certain non-linear problems in least "
            "squares, Quarterly of Applied Mathematics 2, 164 (1944)",
            "D. W. Marquardt, An algorithm for least-squares estimation of nonlinear parameters, "
            "Journal of the Society for Industrial and Applied Mathematics 11, 431 (1963)",
        ),
        inputs=(
            Input(
                "spectrum",
                "Spectrum or diffractogram",
                kind="table",
                columns=("x", "y"),
                column_units=("as measured", "as measured"),
                min_rows=8,
                help="For example 2θ and counts, or Raman shift and intensity.",
            ),
            Input("shape", "Peak shape", kind="choice", choices=PEAK_SHAPES),
            Input(
                "direction",
                "Peak or dip",
                kind="choice",
                choices=PEAK_OR_DIP,
                optional=True,
                help="Choose dip when the curve goes down, for example the reflection of a "
                "coating. Without a choice a peak is fitted.",
            ),
        ),
        outputs=(
            Output("centre", "Centre x0, in the unit of x"),
            Output("fwhm", "Full width at half maximum, in the unit of x"),
            Output(
                "height",
                "Height above background A, in the unit of y",
                help="Below zero for a dip: how deep it is.",
            ),
            Output(
                "area", "Area, unit of x times unit of y", help="Below zero for a dip."
            ),
            Output("background", "Background c, in the unit of y"),
            Output("r_squared", "R²"),
            Output("iterations", "Iterations"),
        ),
        compute=_peak_fit,
        examples=(
            Example(
                "Gaussian x0 = 10.3, σ = 1.5, A = 1000, c = 50",
                {"spectrum": example_gaussian_spectrum(), "shape": "Gaussian"},
                {
                    "centre": 10.3,
                    "fwhm": 3.532230067546424,
                    "height": 1000.0,
                    "area": 3759.9424119465,
                    "background": 50.0,
                    "r_squared": 1.0,
                },
                tolerance=1e-6,
                reference="Built from known values: FWHM = 2.354820045031·1.5 = 3.532230067546; "
                "area = 1000·1.5·√(2π) = 1500·2.506628274631 = 3759.942411947.",
            ),
            Example(
                "Lorentzian x0 = 5.2, γ = 0.8, A = 200, c = 10",
                {"spectrum": example_lorentzian_spectrum(), "shape": "Lorentzian"},
                {
                    "centre": 5.2,
                    "fwhm": 1.6,
                    "height": 200.0,
                    "area": 502.6548245743669,
                    "background": 10.0,
                    "r_squared": 1.0,
                },
                tolerance=1e-6,
                reference="Built from known values: FWHM = 2γ = 1.6; area = π·200·0.8 = "
                "502.654824574.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-mosfet",
        title="MOSFET values from a transfer curve",
        area="measure",
        milestone=6,
        summary="Threshold voltage, largest transconductance (how strongly the gate controls the "
        "current), subthreshold swing (gate voltage for ten times more current) and on/off ratio, "
        "from a gate sweep at a small drain voltage.",
        formula=(
            "g_m = dI_D/dV_GS by central differences (one-sided at the ends);  tangent at the "
            "maximum g_m crosses I_D = 0 at V_GSi = V_GS,max − I_D/g_m,max;  "
            "V_T = V_GSi − V_DS/2 (maximum-transconductance linear extrapolation, linear "
            "region);  SS = min over one-decade windows below V_T of ΔV_GS/Δlog10 I_D;  "
            "on/off = max|I_D| / min|I_D|"
        ),
        limits=(
            "Linear region only (V_DS ≪ V_GS − V_T); a saturation curve needs the √I_D "
            "extrapolation, which is not done here.",
            "Series resistance and mobility degradation lower g_m,max and shift V_T; the method "
            "assumes the curve is straight near the maximum of g_m.",
            "SS needs a full decade of current below V_T; a noise floor gives larger values that "
            "are ignored because the steepest decade is taken. SS below 59.5 mV/decade (300 K "
            "limit) is warned about.",
            "On/off uses the extreme currents of the sweep, so it depends on the sweep range.",
        ),
        sources=(
            SCHRODER + " (threshold voltage chapter, linear extrapolation)",
            "A. Ortiz-Conde et al., A review of recent MOSFET threshold voltage extraction "
            "methods, Microelectronics Reliability 42, 583 (2002)",
            "S. M. Sze and K. K. Ng, Physics of Semiconductor Devices, 3rd ed., Wiley, 2007 "
            "(subthreshold swing)",
        ),
        inputs=(
            Input(
                "transfer_curve",
                "Transfer curve",
                kind="table",
                columns=("V_GS", "I_D"),
                column_units=("V", "A"),
                min_rows=5,
                help="Gate voltage and drain current as measured (p-channel: negative values).",
            ),
            Input(
                "drain_voltage",
                "Drain–source voltage |V_DS|",
                "V",
                minimum=0.0,
                exclusive_minimum=True,
                help="Magnitude of the small drain voltage of the sweep.",
            ),
            Input("channel", "Channel type", kind="choice", choices=CHANNELS),
        ),
        outputs=(
            Output("threshold_voltage", "Threshold voltage V_T", "V"),
            Output("max_transconductance", "Maximum transconductance g_m", "µS"),
            Output("gate_voltage_at_max_gm", "V_GS at maximum g_m", "V"),
            Output("subthreshold_swing", "Subthreshold swing SS", "mV/decade"),
            Output("on_off_ratio", "On/off current ratio"),
        ),
        compute=_mosfet,
        examples=(
            Example(
                "Synthetic n-channel curve, V_T = 0.5 V, V_DS = 0.1 V",
                {
                    "transfer_curve": example_transfer_curve(),
                    "drain_voltage": 0.1,
                    "channel": "n-channel",
                },
                {
                    "threshold_voltage": 0.5,
                    "max_transconductance": 100.0,
                    "subthreshold_swing": 100.0,
                    "on_off_ratio": 1.348145526e7,
                },
                tolerance=1e-6,
                reference="Built from known values: straight part I_D = 1e-4 S·(V_GS − 0.55 V), so "
                "V_GSi = 0.55 V and V_T = 0.55 − 0.05 = 0.5 V, g_m = 100 µS; below 0.58 V "
                "100 mV/decade; on/off = (6.5e-5 − 9e-7)/(3e-6·10^−5.8) = 6.41e-5/"
                "4.754679577e-12 = 1.348145526e7.",
            ),
            Example(
                "The same curve mirrored as a p-channel device",
                {
                    "transfer_curve": example_transfer_curve(-1.0),
                    "drain_voltage": 0.1,
                    "channel": "p-channel",
                },
                {
                    "threshold_voltage": -0.5,
                    "max_transconductance": 100.0,
                    "subthreshold_swing": 100.0,
                    "on_off_ratio": 1.348145526e7,
                },
                tolerance=1e-6,
                reference="Hand calculation: all voltages and currents negated, so V_T = −0.5 V "
                "and the magnitudes are unchanged.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-uncertainty-budget",
        title="Uncertainty budget (GUM)",
        area="measure",
        milestone=6,
        summary="Combines the uncertainties of all inputs into one for the result, and shows which "
        "input contributes most. The sensitivity c_i says by how much the result changes when "
        "input i changes by one unit.",
        formula=("u_c = √Σ(c_i·u_i)²;  U = k·u_c;  share_i = (c_i·u_i)²/u_c² × 100 %"),
        limits=(
            "Uncorrelated input quantities only (no covariance terms).",
            "First-order (linear) propagation: the sensitivity coefficients c_i = ∂f/∂x_i must be "
            "evaluated at the estimates; strongly non-linear models need higher-order terms or a "
            "Monte Carlo evaluation.",
            "k is entered; it gives a coverage probability only together with the effective "
            "degrees of freedom (GUM annex G).",
        ),
        sources=(
            GUM + ", section 5.1 (combined standard uncertainty, uncorrelated inputs) and "
            "section 6 (expanded uncertainty)",
        ),
        inputs=(
            Input(
                "contributions",
                "Contributions",
                kind="table",
                columns=("sensitivity coefficient", "standard uncertainty"),
                column_units=("result unit per input unit", "input unit"),
                min_rows=1,
                help="One row per input quantity: c_i = ∂f/∂x_i and its standard uncertainty u_i.",
            ),
            Input("coverage_factor", "Coverage factor k", minimum=0.0, exclusive_minimum=True),
            Input(
                "result_value",
                "Result value y",
                "result unit",
                optional=True,
                help="Only for the relative uncertainty.",
            ),
        ),
        outputs=(
            Output("combined_uncertainty", "Combined standard uncertainty u_c", "result unit"),
            Output("expanded_uncertainty", "Expanded uncertainty U", "result unit"),
            Output("largest_share", "Largest share of u_c²", "%"),
            Output("relative_expanded_uncertainty", "Relative expanded uncertainty U/|y|", "%"),
        ),
        compute=_uncertainty_budget,
        examples=(
            Example(
                "Three contributions, k = 2",
                {
                    "contributions": [[1.0, 0.3], [2.0, 0.2], [-0.5, 0.0]],
                    "coverage_factor": 2.0,
                    "result_value": 10.0,
                },
                {
                    "combined_uncertainty": 0.5,
                    "expanded_uncertainty": 1.0,
                    "largest_share": 64.0,
                    "relative_expanded_uncertainty": 10.0,
                },
                tolerance=1e-9,
                reference="Hand calculation: c·u = 0.3, 0.4, 0; u_c = √(0.09 + 0.16) = 0.5; U = "
                "1.0; shares 36 %, 64 %, 0 %; U/y = 10 %.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-control-chart",
        title="Control chart for individual runs",
        area="measure",
        milestone=6,
        summary="Shows whether a process stays steady: one value per run, a centre line, an upper "
        "and a lower limit, and the runs outside them. The limits come from the change from run to "
        "run (moving range).",
        formula=(
            "x̄ = mean;  MR_i = |x_i − x_(i−1)|;  MR̄ = mean MR;  UCL/LCL = x̄ ± 2.66·MR̄ "
            "(2.66 = 3/d2, d2 = 1.128);  σ̂ = MR̄/1.128;  moving-range chart UCL = 3.267·MR̄"
        ),
        limits=(
            "Values must be in run order and independent; trends, drifts or autocorrelation make "
            "the limits too narrow or too wide.",
            "Limits from fewer than about 20 runs are rough (warned).",
            "Only points outside the limits are flagged; run rules (e.g. several points on one "
            "side) are not applied.",
            "Limits computed from the same data include any outliers; recompute after removing "
            "runs with known causes.",
        ),
        sources=(
            "D. C. Montgomery, Introduction to Statistical Quality Control, 6th ed., Wiley, 2009 "
            "(control charts for individual measurements)",
            "NIST/SEMATECH e-Handbook of Statistical Methods (individuals control charts)",
        ),
        inputs=(
            Input(
                "run_values",
                "Values of successive runs",
                kind="table",
                columns=("value",),
                column_units=("as measured",),
                min_rows=2,
            ),
        ),
        outputs=(
            Output("mean", "Centre line x̄"),
            Output("mean_moving_range", "Mean moving range MR̄"),
            Output("upper_limit", "Upper control limit"),
            Output("lower_limit", "Lower control limit"),
            Output("sigma_estimate", "Estimated standard deviation MR̄/1.128"),
            Output("moving_range_upper_limit", "Moving-range chart upper limit"),
            Output("points_outside", "Points outside the limits"),
        ),
        compute=_control_chart,
        examples=(
            Example(
                "Ten runs with one outlier",
                {
                    "run_values": [
                        [10.0],
                        [11.0],
                        [10.0],
                        [11.0],
                        [10.0],
                        [11.0],
                        [10.0],
                        [11.0],
                        [10.0],
                        [20.0],
                    ]
                },
                {
                    "mean": 11.4,
                    "mean_moving_range": 2.0,
                    "upper_limit": 16.72,
                    "lower_limit": 6.08,
                    "sigma_estimate": 1.7730496454,
                    "moving_range_upper_limit": 6.534,
                    "points_outside": 1.0,
                },
                tolerance=1e-9,
                reference="Hand calculation: mean = 114/10 = 11.4; moving ranges eight times 1 and "
                "once 10, MR̄ = 18/9 = 2; limits 11.4 ± 5.32; σ̂ = 2/1.128 = "
                "1.7730496454; 3.267·2 = 6.534; only run 10 (20) is outside.",
            ),
        ),
    )
)

register(
    Calculator(
        id="measure-doe-full-factorial",
        title="Two-level full factorial experiment plan",
        area="measure",
        milestone=6,
        summary="Plan that tries every combination of a low and a high level of 2 to 6 factors, "
        "with optional centre points. Once the results are in, it gives the main effect of each "
        "factor: how much the result changes from low to high.",
        formula=(
            "Runs in standard (Yates) order: in run r (from 0) factor j is high when bit j of r is "
            "1;  centre runs at (low + high)/2 last;  main effect_j = mean(y | j high) − "
            "mean(y | j low) over the 2^k factorial runs;  curvature = mean(y centre) − "
            "mean(y factorial)"
        ),
        limits=(
            "Two levels per factor: main effects assume a linear effect between low and high; "
            "centre points only show whether curvature exists.",
            "Interactions are not reported; no significance test (no replicate error estimate).",
            "The table is in standard order. Run the experiments in a random order, so that slow "
            "drifts of the machines do not look like an effect of a factor.",
            "2 to 6 factors (up to 64 runs); more factors need a fractional plan.",
        ),
        sources=(
            "G. E. P. Box, J. S. Hunter and W. G. Hunter, Statistics for Experimenters, 2nd ed., "
            "Wiley, 2005 (two-level factorial designs)",
        ),
        inputs=(
            Input(
                "factors",
                "Factors (one row per factor)",
                kind="table",
                columns=("low", "high"),
                column_units=("factor unit", "factor unit"),
                min_rows=2,
                help="Low and high level of each factor, e.g. temperature 300 and 400 °C.",
            ),
            Input(
                "centre_points",
                "Centre points",
                minimum=0.0,
                maximum=20.0,
                optional=True,
                help="Number of extra runs at the middle of every factor range.",
            ),
            Input(
                "responses",
                "Responses in standard order",
                kind="table",
                columns=("response",),
                column_units=("response unit",),
                min_rows=1,
                optional=True,
                help="One measured response per run of the table, centre runs last.",
            ),
        ),
        outputs=(
            Output("run_count", "Runs"),
            Output("factorial_runs", "Factorial runs 2^k"),
            Output("factor_count", "Factors k"),
            Output("main_effect_1", "Main effect of factor A", "response unit"),
            Output("main_effect_2", "Main effect of factor B", "response unit"),
            Output("main_effect_3", "Main effect of factor C", "response unit"),
            Output("main_effect_4", "Main effect of factor D", "response unit"),
            Output("main_effect_5", "Main effect of factor E", "response unit"),
            Output("main_effect_6", "Main effect of factor F", "response unit"),
            Output("curvature", "Curvature (centre − factorial mean)", "response unit"),
        ),
        compute=_factorial,
        examples=(
            Example(
                "Two factors with responses",
                {
                    "factors": [[100.0, 200.0], [1.0, 3.0]],
                    "responses": [[6.0], [8.0], [10.0], [16.0]],
                },
                {
                    "run_count": 4.0,
                    "factorial_runs": 4.0,
                    "factor_count": 2.0,
                    "main_effect_1": 4.0,
                    "main_effect_2": 6.0,
                },
                tolerance=1e-12,
                reference="Built from known values: y = 10 + 2·A + 3·B + A·B (coded) gives 6, 8, "
                "10, 16 in standard order; effect A = (8 + 16)/2 − (6 + 10)/2 = 4, "
                "effect B = (10 + 16)/2 − (6 + 8)/2 = 6.",
            ),
            Example(
                "Three factors and two centre points",
                {"factors": [[1.0, 2.0], [10.0, 20.0], [0.0, 5.0]], "centre_points": 2.0},
                {"run_count": 10.0, "factorial_runs": 8.0, "factor_count": 3.0},
                tolerance=1e-12,
                reference="Hand calculation: 2³ = 8 factorial runs plus 2 centre runs.",
            ),
        ),
    )
)
