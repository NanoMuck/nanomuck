"""From mask to pattern: lithography, e-beam writing, nanoimprint and etching.

Calculators (registered when this module is imported):

* ``litho-contrast``: resist contrast γ = 1/log10(D100/D0), CMTF and the ideal contrast curve.
* ``litho-spin-curve``: power law t = k·ω^(−α) fitted to your own measured spin curve.
* ``litho-min-feature``: smallest half-pitch for contact and proximity (shadow) printing,
  b_min = 1.5·√(λ·(s + d/2)).
* ``ebeam-proximity``: self-consistent dose correction of a 1D line/space test pattern with the
  double-Gaussian point spread function.
* ``ebeam-write-time``: beam-on time = area·dose/current, plus settling time per shot.
* ``ebeam-dose-test``: doses of a dose test (geometric or linear steps).
* ``imprint-residual-layer``: residual layer from volume conservation, h_r = h0 − f_c·h.
* ``etch-plan``: etch time with over-etch for non-uniformity, mask loss and undercut.
* ``etch-koh-opening``: mask opening and bottom (membrane) width for KOH etching of (100) Si.

Every number returned carries the label ``formula``: it follows from the stated formula
inside the stated limits; it is neither a simulation nor a measurement. Main limits:
ideal (straight-line) contrast curve; power-law spin fit valid inside the measured speed range;
scalar Fresnel estimate for shadow printing with perfect flatness (not for projection printing);
1D long-line proximity model evaluated at line centres only, without a development model; write
time without stage moves and calibrations; incompressible resist, complete filling, no shrinkage;
constant etch rates and a fixed lateral/vertical ratio; ideal {111} sidewalls with zero {111} etch
rate and mask edges along <110>. Each calculator lists its own limits and warns when the inputs
come close to them. Missing inputs are named and never filled in.

Standard library only (``math``), so it runs in the packaged service.
"""

from __future__ import annotations

import math
from typing import Any

from nanomuckd.mnt.registry import Calculator, CalculatorError, Example, Input, Output, register

SQRT2 = math.sqrt(2.0)
# Angle between a {111} sidewall and the (100) surface: cos θ = 1/√3, so tan θ = √2 (54.7356°).
KOH_ANGLE = math.atan(SQRT2)
MAX_PROXIMITY_ITERATIONS = 200
MAX_PROXIMITY_LINES = 301
MAX_SERIES_POINTS = 400

_SUMPROD = getattr(math, "sumprod", None)  # Python 3.12+: the same sum, computed in C


def _dot(first: list[float], second: list[float]) -> float:
    if _SUMPROD is not None:
        return _SUMPROD(first, second)
    return sum(a * b for a, b in zip(first, second, strict=True))


def _series(
    name: str, x_label: str, x_unit: str, y_label: str, y_unit: str, points: list[list[float]]
) -> dict[str, Any]:
    return {
        "name": name,
        "xLabel": x_label,
        "xUnit": x_unit,
        "yLabel": y_label,
        "yUnit": y_unit,
        "points": [[float(x), float(y)] for x, y in points[:MAX_SERIES_POINTS]],
    }


def _whole(value: float, label: str, title: str) -> int:
    if not float(value).is_integer():
        raise CalculatorError(f"{title}: {label} must be a whole number, not {value:g}")
    return int(value)


# --------------------------------------------------------------------------------------------
# Optical lithography
# --------------------------------------------------------------------------------------------


def _contrast(values: dict[str, Any]) -> dict[str, Any]:
    tone = values["tone"]
    d0 = values["dose_low"]
    d100 = values["dose_high"]
    if d100 <= d0:
        raise CalculatorError(
            f"Resist contrast: the higher dose D100 ({d100:g}) must be larger than the lower dose "
            f"D0 ({d0:g}). Positive resist: D0 is where the film starts to thin, D100 where it "
            "clears. Negative resist: D0 is where film starts to remain, D100 where the full "
            "thickness remains."
        )
    ratio = d100 / d0
    log_ratio = math.log10(ratio)
    gamma = 1.0 / log_ratio
    cmtf = (d100 - d0) / (d100 + d0)
    warnings: list[str] = []
    if ratio < 1.1:
        warnings.append(
            f"D100 is only {100.0 * (ratio - 1.0):.3g} % above D0: γ = {gamma:.3g} reacts strongly "
            "to small dose or thickness errors; check the straight-line fit of your measured curve."
        )
    if gamma < 1.0:
        warnings.append(
            "γ is below 1 (low contrast): expect strongly sloped resist sidewalls and a "
            "narrow process window."
        )
    low = math.log10(d0)
    points = []
    for step in range(101):
        x = low - 0.5 * log_ratio + 2.0 * log_ratio * step / 100.0
        exposed = min(1.0, max(0.0, (x - low) / log_ratio))  # γ·log10(D/D0), clipped to 0..1
        points.append([x, 1.0 - exposed if tone == "positive" else exposed])
    return {
        "gamma": gamma,
        "log_ratio": log_ratio,
        "cmtf": cmtf,
        "warnings": warnings,
        "series": [
            _series(
                f"Ideal contrast curve ({tone} resist)",
                "log10 of dose",
                "log10(mJ/cm²)",
                "Remaining thickness / initial thickness",
                "",
                points,
            )
        ],
    }


register(
    Calculator(
        id="litho-contrast",
        title="Resist contrast from the contrast curve",
        area="litho",
        milestone=3,
        summary="How sharply your resist changes from staying to dissolving (contrast γ), from the "
        "two doses read off your measured contrast curve. Also the CMTF: the smallest contrast "
        "between light and dark in the image that this resist can still print. The chart shows the "
        "ideal straight-line curve.",
        formula="γ = 1 / log10(D100/D0); CMTF = (D100 − D0)/(D100 + D0) = (10^(1/γ) − 1)/(10^(1/γ) "
        "+ 1). Ideal curve between D0 and D100: positive resist t/t0 = 1 − γ·log10(D/D0) (1 below "
        "D0, 0 above D100); negative resist t/t0 = γ·log10(D/D0) (0 below D0, 1 above D100).",
        limits=(
            "D0 and D100 are where the straight part of a measured contrast curve (open-frame "
            "exposures on your own substrate, developer and times) meets the flat parts; real "
            "curves are rounded at both ends.",
            "γ belongs to the whole process (resist, bakes, developer, development time, substrate "
            "reflectivity), not to the resist alone.",
            "CMTF is a first check: the image of your mask in the resist should have more contrast "
            "than this. It does not promise a resolution.",
        ),
        sources=(
            "S. A. Campbell, Fabrication Engineering at the Micro- and Nanoscale, 3rd ed., Oxford "
            "University Press, 2008, chapter on photoresists: γ = [log10(D100/D0)]⁻¹ and "
            "CMTF = (D100 − D0)/(D100 + D0).",
            "J. D. Plummer, M. D. Deal, P. B. Griffin, Silicon VLSI Technology: Fundamentals, "
            "Practice and Modeling, Prentice Hall, 2000, chapter on lithography: resist contrast "
            "from the contrast curve.",
        ),
        inputs=(
            Input(
                "tone",
                "Resist tone",
                kind="choice",
                choices=("positive", "negative"),
                help="positive: exposed resist dissolves in the developer; negative: exposed "
                "resist stays.",
            ),
            Input(
                "dose_low",
                "Lower dose D0",
                "mJ/cm²",
                minimum=0.0,
                exclusive_minimum=True,
                help="From your own contrast curve (remaining thickness against log dose). "
                "Positive resist: the dose where the film starts to thin. Negative resist: the gel "
                "dose where film starts to remain. Any dose unit works if both doses use it (for "
                "example µC/cm² for e-beam resist).",
            ),
            Input(
                "dose_high",
                "Higher dose D100",
                "mJ/cm²",
                minimum=0.0,
                exclusive_minimum=True,
                help="Positive resist: the clearing dose, where the straight part reaches zero "
                "thickness. Negative resist: the dose where it reaches the full thickness.",
            ),
        ),
        outputs=(
            Output("gamma", "Contrast γ", "", "Slope of the straight part of the contrast curve."),
            Output("log_ratio", "log10(D100/D0)", ""),
            Output("cmtf", "Critical modulation transfer function (CMTF)", ""),
        ),
        compute=_contrast,
        examples=(
            Example(
                "Positive resist, one decade of dose",
                {"tone": "positive", "dose_low": 10.0, "dose_high": 100.0},
                {"gamma": 1.0, "log_ratio": 1.0, "cmtf": 0.8181818},
                1e-6,
                "Hand calculation: log10(100/10) = 1, γ = 1/1 = 1; CMTF = 90/110 = 0.8181818.",
            ),
            Example(
                "Negative resist, dose doubles across the curve",
                {"tone": "negative", "dose_low": 10.0, "dose_high": 20.0},
                {"gamma": 3.3219281, "log_ratio": 0.30103, "cmtf": 0.3333333},
                1e-5,
                "Hand calculation: log10(2) = 0.30103, γ = 1/0.30103 = 3.32193; "
                "CMTF = 10/30 = 1/3.",
            ),
        ),
    )
)


def _spin_curve(values: dict[str, Any]) -> dict[str, Any]:
    title = "Spin curve"
    rows = values["measurements"]
    target = values["target_speed"]
    speeds: list[float] = []
    thicknesses: list[float] = []
    for index, row in enumerate(rows, start=1):
        speed, thickness = row[0], row[1]
        if speed <= 0:
            raise CalculatorError(
                f"{title}: row {index}: the spin speed must be greater than 0 rpm"
            )
        if thickness <= 0:
            raise CalculatorError(f"{title}: row {index}: the thickness must be greater than 0 nm")
        speeds.append(speed)
        thicknesses.append(thickness)
    distinct = len(set(speeds))
    if distinct < 3:
        raise CalculatorError(
            f"{title}: the fit needs at least 3 different spin speeds; the table "
            f"has {distinct}. Repeated rows at one speed are averaged by the fit "
            "but do not count as new speeds."
        )
    xs = [math.log(speed) for speed in speeds]
    ys = [math.log(thickness) for thickness in thicknesses]
    count = len(xs)
    mean_x = math.fsum(xs) / count
    mean_y = math.fsum(ys) / count
    sxx = math.fsum((x - mean_x) ** 2 for x in xs)
    sxy = math.fsum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys, strict=True))
    slope = sxy / sxx
    alpha = -slope
    ln_k = mean_y - slope * mean_x
    k = math.exp(ln_k)
    ss_tot = math.fsum((y - mean_y) ** 2 for y in ys)
    ss_res = math.fsum((y - (ln_k + slope * x)) ** 2 for x, y in zip(xs, ys, strict=True))
    notes: dict[str, str] = {}
    r_squared: float | None = None
    if ss_tot > 0:
        r_squared = 1.0 - ss_res / ss_tot
    else:
        notes["r_squared"] = "all thicknesses are equal, so R² is not defined"

    def fitted(speed: float) -> float:
        return math.exp(ln_k - alpha * math.log(speed))

    warnings: list[str] = []
    low, high = min(speeds), max(speeds)
    predicted: float | None = None
    if target is None:
        notes["predicted_thickness"] = "no target spin speed was given"
    else:
        predicted = fitted(target)
        if target < low or target > high:
            warnings.append(
                f"The target speed {target:g} rpm lies outside the measured range "
                f"{low:g} to {high:g} rpm: the thickness is extrapolated."
            )
    if alpha <= 0:
        warnings.append(
            "The thickness does not fall with spin speed in these data (α ≤ 0); check "
            "the columns and the measurements."
        )
    elif alpha < 0.3 or alpha > 1.0:
        warnings.append(
            f"α = {alpha:.3g} is unusual for spin coating (simple models give 1/2 to 2/3); check "
            "units and data before using the fit."
        )
    if r_squared is not None and r_squared < 0.95:
        warnings.append(f"R² = {r_squared:.3f}: the points scatter strongly about the power law.")
    if distinct == 3:
        warnings.append(
            "Only 3 different speeds: that is too few to see whether the power law fits; measure "
            "more speeds to judge it."
        )

    stride = max(1, math.ceil(count / MAX_SERIES_POINTS))
    measured_points = [[speeds[i], thicknesses[i]] for i in range(0, count, stride)]
    curve_low = min(low, target) if target is not None else low
    curve_high = max(high, target) if target is not None else high
    curve = []
    for step in range(101):
        speed = curve_low * (curve_high / curve_low) ** (step / 100.0)
        curve.append([speed, fitted(speed)])
    table_rows = []
    for speed, thickness in zip(speeds, thicknesses, strict=True):
        fit = fitted(speed)
        table_rows.append([speed, thickness, fit, 100.0 * (thickness - fit) / fit])
    return {
        "k": k,
        "alpha": alpha,
        "r_squared": r_squared,
        "predicted_thickness": predicted,
        "notes": notes,
        "warnings": warnings,
        "series": [
            _series("Measured", "Spin speed", "rpm", "Thickness", "nm", measured_points),
            _series("Fit t = k·ω^(−α)", "Spin speed", "rpm", "Thickness", "nm", curve),
        ],
        "table": {
            "columns": ["spin speed (rpm)", "measured (nm)", "fitted (nm)", "difference (%)"],
            "rows": table_rows,
        },
    }


register(
    Calculator(
        id="litho-spin-curve",
        title="Resist thickness from spin speed (your own spin curve)",
        area="litho",
        milestone=3,
        summary="Fits t = k·ω^(−α) (t: film thickness, ω: spin speed) to your own measured points "
        "and predicts the thickness at another speed.",
        formula="t = k·ω^(−α), fitted by least squares of ln t = ln k − α·ln ω over the measured "
        "rows; R² = 1 − Σ(ln t − fit)² / Σ(ln t − mean of ln t)².",
        limits=(
            "Empirical fit to your own points: valid for the same resist and dilution, dispense, "
            "spin time, acceleration, bake and substrate size as the measurements.",
            "Valid inside the measured speed range; a target outside it is an extrapolation "
            "(warning).",
            "The least squares are taken on logarithms, so relative errors are weighted equally; "
            "this differs from a least-squares fit in nm.",
        ),
        sources=(
            "D. Meyerhofer, 'Characteristics of resist films produced by spinning', J. Appl. Phys. "
            "49, 3993 (1978) (spin coating with an evaporating solvent)",
            "Why 1/2 to 2/3, derived here: the film stops thinning when the outflow, proportional "
            "to ω²·t³, has dropped to the evaporation rate e. This gives t ∝ ω^(−2/3) for a "
            "constant e and t ∝ ω^(−1/2) for e ∝ √ω",
            "Ordinary least-squares straight line (standard statistics), here on ln ω and ln t.",
        ),
        inputs=(
            Input(
                "measurements",
                "Measured spin curve",
                kind="table",
                columns=("spin speed", "thickness"),
                column_units=("rpm", "nm"),
                min_rows=3,
                help="Your own measurements, one row per wafer: final spin speed and measured "
                "thickness after the bake. At least 3 different speeds.",
            ),
            Input(
                "target_speed",
                "Target spin speed",
                "rpm",
                minimum=0.0,
                exclusive_minimum=True,
                optional=True,
                help="Optional: the speed at which you want the predicted thickness.",
            ),
        ),
        outputs=(
            Output("k", "Coefficient k", "nm·rpm^α"),
            Output("alpha", "Exponent α", ""),
            Output("r_squared", "R² of the log-log fit", ""),
            Output("predicted_thickness", "Thickness at the target speed", "nm"),
        ),
        compute=_spin_curve,
        examples=(
            Example(
                "Points that lie exactly on t = 48000·ω^(−0.5)",
                {
                    "measurements": [[1600, 1200], [2500, 960], [3600, 800], [6400, 600]],
                    "target_speed": 4900,
                },
                {"alpha": 0.5, "k": 48000.0, "r_squared": 1.0, "predicted_thickness": 685.7142857},
                1e-6,
                "Hand calculation: 48000/√1600 = 48000/40 = 1200, /50 = 960, /60 = 800, /80 = 600 "
                "nm, so the fit is exact (α = 0.5, k = 48000, R² = 1); at 4900 rpm 48000/70 = "
                "685.714 nm.",
            ),
            Example(
                "Three speeds with scatter",
                {
                    "measurements": [[1000, 1000.0], [2000, 707.107], [4000, 466.516]],
                    "target_speed": 3000,
                },
                {
                    "alpha": 0.55,
                    "k": 45187.38,
                    "r_squared": 0.9972527,
                    "predicted_thickness": 552.841,
                },
                1e-4,
                "Hand calculation of the least-squares line: thicknesses are 1000·2^(−e) with "
                "e = 0, 0.5, 1.1 at u = log2(ω/1000) = 0, 1, 2; slope = −(1.1 − 0)/2 → α = 0.55; "
                "ln k = 1.55·ln 1000 + (0.55 − 1.6/3)·ln 2 = 10.718573 → k = 45187.38; residuals "
                "(−1/60, 1/30, −1/60)·ln 2, so R² = 1 − 1.5/546 = 0.997253; "
                "t(3000) = exp(10.718573 − 0.55·ln 3000) = 552.841 nm.",
            ),
        ),
    )
)


def _min_feature(values: dict[str, Any]) -> dict[str, Any]:
    wavelength = values["wavelength"] / 1000.0  # nm -> µm
    gap = values["gap"]
    thickness = values["resist_thickness"]

    def half_pitch(spacing: float) -> float:
        return 1.5 * math.sqrt(wavelength * (spacing + thickness / 2.0))

    b_min = half_pitch(gap)
    contact = half_pitch(0.0)
    warnings: list[str] = []
    if gap == 0:
        warnings.append(
            "Hard contact is assumed over the whole field; a bent wafer, "
            "particles and the thicker resist at the rim (edge bead) leave gaps of "
            "micrometres in practice, so real contact prints are worse than this value."
        )
    elif gap < 10.0 * wavelength:
        warnings.append(
            "The gap is less than ten wavelengths: the Fresnel estimate is rough this "
            "close to the mask; treat the result as near-contact printing."
        )
    if b_min < wavelength:
        warnings.append(
            "The result is smaller than the wavelength: this estimate no longer "
            "holds there; do not expect to print it."
        )
    top = max(2.0 * gap, 20.0)
    points = [[top * step / 100.0, half_pitch(top * step / 100.0)] for step in range(101)]
    return {
        "half_pitch": b_min,
        "period": 2.0 * b_min,
        "contact_half_pitch": contact,
        "warnings": warnings,
        "series": [
            _series(
                "Smallest half-pitch against gap", "Gap s", "µm", "Half-pitch b_min", "µm", points
            )
        ],
    }


register(
    Calculator(
        id="litho-min-feature",
        title="Smallest feature for contact and proximity printing",
        area="litho",
        milestone=3,
        summary="Smallest line width that a mask aligner can print for your wavelength, gap and "
        "resist thickness. Light bends behind the mask edges (diffraction), so a gap blurs the "
        "pattern. Given as the half-pitch: the line width when lines and spaces are equally wide.",
        formula="b_min = (3/2)·√(λ·(s + d/2)) (half-pitch of equal lines and spaces); smallest "
        "period 2·b_min = 3·√(λ·(s + d/2)); s = gap between mask and resist (0 = hard contact), d "
        "= resist thickness.",
        limits=(
            "Standard Fresnel-diffraction estimate for shadow (contact and proximity) printing "
            "with a collimated source; not valid for projection steppers or scanners.",
            "The Fresnel picture needs a gap much larger than the wavelength; the hard-contact "
            "value assumes perfect contact over the whole field.",
            "Ignores resist contrast, mask and wafer flatness, source divergence and dose "
            "latitude; it is a best-case rule of thumb.",
        ),
        sources=(
            "M. J. Madou, Fundamentals of Microfabrication: The Science of Miniaturization, 2nd "
            "ed., CRC Press, 2002, lithography chapter: resolution of shadow printing, 2·b_min = "
            "3·√(λ·(s + z/2)) with z the resist thickness.",
        ),
        inputs=(
            Input(
                "wavelength",
                "Exposure wavelength λ",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
                help="The wavelength your aligner exposes with (for example the mercury i-line "
                "is 365 nm).",
            ),
            Input(
                "gap",
                "Gap between mask and resist s",
                "µm",
                minimum=0.0,
                help="0 for hard contact; otherwise the proximity gap set on the aligner.",
            ),
            Input(
                "resist_thickness", "Resist thickness d", "µm", minimum=0.0, exclusive_minimum=True
            ),
        ),
        outputs=(
            Output("half_pitch", "Smallest line width (half-pitch) b_min", "µm"),
            Output("period", "Smallest period 2·b_min", "µm"),
            Output("contact_half_pitch", "b_min in hard contact (s = 0)", "µm"),
        ),
        compute=_min_feature,
        examples=(
            Example(
                "i-line, 10 µm proximity gap, 1 µm resist",
                {"wavelength": 365.0, "gap": 10.0, "resist_thickness": 1.0},
                {"half_pitch": 2.9365158, "period": 5.8730316, "contact_half_pitch": 0.6408003},
                1e-6,
                "Hand calculation: 0.365 µm × (10 + 0.5) µm = 3.8325 µm², √ = 1.9576772, ×1.5 = "
                "2.9365158 µm; contact: 0.365 × 0.5 = 0.1825, √ = 0.4272002, ×1.5 = 0.6408003 µm.",
            ),
            Example(
                "g-line, hard contact, 1.5 µm resist",
                {"wavelength": 436.0, "gap": 0.0, "resist_thickness": 1.5},
                {"half_pitch": 0.8577587, "period": 1.7155174, "contact_half_pitch": 0.8577587},
                1e-6,
                "Hand calculation: 0.436 µm × 0.75 µm = 0.327 µm², √ = 0.5718391, ×1.5 = "
                "0.8577587 µm.",
            ),
        ),
    )
)


# --------------------------------------------------------------------------------------------
# Electron-beam lithography
# --------------------------------------------------------------------------------------------


def _line_spread(distance: float, width: float, alpha: float, beta: float, eta: float) -> float:
    """Energy at ``distance`` from the centre of a long line of ``width`` exposed at dose 1:
    the double-Gaussian PSF integrated along the line and across its width (erf form)."""
    half = width / 2.0
    forward = 0.5 * (math.erf((distance + half) / alpha) - math.erf((distance - half) / alpha))
    back = 0.5 * (math.erf((distance + half) / beta) - math.erf((distance - half) / beta))
    return (forward + eta * back) / (1.0 + eta)


def _proximity(values: dict[str, Any]) -> dict[str, Any]:
    title = "E-beam proximity correction"
    alpha = values["alpha"]
    beta = values["beta"]
    eta = values["eta"]
    width = values["line_width"]
    pitch = values["pitch"]
    count = _whole(values["lines"], "the number of lines", title)
    isolated = values["isolated_line"] == "yes"
    tolerance = values["tolerance"] / 100.0
    if pitch < width:
        raise CalculatorError(
            f"{title}: the pitch ({pitch:g} µm) is smaller than the line width "
            f"({width:g} µm), so the lines would overlap"
        )
    kernel = [_line_spread(n * pitch, width, alpha, beta, eta) for n in range(count)]
    matrix = [[kernel[abs(i - j)] for j in range(count)] for i in range(count)]
    doses = [1.0] * count
    before = [_dot(row, doses) for row in matrix]
    # Fixed target: an isolated line of the same width at dose 1, or the mean uncorrected energy.
    target = kernel[0] if isolated else math.fsum(before) / count

    def deviation(energies: list[float]) -> float:
        return max(abs(energy - target) for energy in energies) / target

    deviation_before = deviation(before)
    energies = before
    current = deviation_before
    steps = 0
    while current >= tolerance:
        if steps >= MAX_PROXIMITY_ITERATIONS:
            raise CalculatorError(
                f"{title}: the correction did not converge in {MAX_PROXIMITY_ITERATIONS} "
                f"iterations (deviation still {100.0 * current:.3g} %, tolerance "
                f"{values['tolerance']:g} %). "
                "Often no set of positive doses can even out the line centres this closely, "
                "because the forward-scattering range α is wide compared with the pitch. Widen the "
                "pitch, check α or loosen the tolerance."
            )
        doses = [dose * target / energy for dose, energy in zip(doses, energies, strict=True)]
        energies = [_dot(row, doses) for row in matrix]
        steps += 1
        current = deviation(energies)

    warnings: list[str] = []
    if alpha >= beta:
        warnings.append(
            "α is not smaller than β: the double-Gaussian model assumes a short forward "
            "range and a long backscatter range; check the two values."
        )
    if count > 1 and alpha > (pitch - width) / 2.0:
        warnings.append(
            "The forward-scattering range α exceeds half the space between lines: the "
            "spaces receive much energy and neighbouring lines may join; this model "
            "checks only the line centres."
        )
    positions = [(i - (count - 1) / 2.0) * pitch for i in range(count)]
    rows: list[list[Any]] = [
        [i + 1, positions[i], before[i] / target, doses[i], energies[i] / target]
        for i in range(count)
    ]
    if isolated:
        rows.append(["isolated", "far away", 1.0, 1.0, 1.0])
    return {
        "max_deviation_before": 100.0 * deviation_before,
        "max_deviation_after": 100.0 * current,
        "iterations": float(steps),
        "min_relative_dose": min(doses),
        "max_relative_dose": max(doses),
        "warnings": warnings,
        "series": [
            _series(
                "Energy at line centres before correction",
                "Line position",
                "µm",
                "Energy / target",
                "",
                [[positions[i], before[i] / target] for i in range(count)],
            ),
            _series(
                "Energy at line centres after correction",
                "Line position",
                "µm",
                "Energy / target",
                "",
                [[positions[i], energies[i] / target] for i in range(count)],
            ),
        ],
        "table": {
            "columns": [
                "line",
                "position (µm)",
                "energy before / target",
                "dose factor",
                "energy after / target",
            ],
            "rows": rows,
        },
    }


register(
    Calculator(
        id="ebeam-proximity",
        title="E-beam proximity correction of a line/space test pattern",
        area="ebeam",
        milestone=3,
        summary="Electrons scattered back from the substrate also expose the neighbouring lines, "
        "so lines in a dense array get too much energy (proximity effect). This gives a dose "
        "factor for every line, so that all line centres receive the same energy. It uses the "
        "double-Gaussian spread function (α, β, η) of your machine and resist.",
        formula="PSF f(r) = 1/(π(1+η))·[exp(−r²/α²)/α² + η·exp(−r²/β²)/β²] (exp(−r²/α²) "
        "convention). For long lines of width w at pitch p: E_i = Σ_j D_j·K(x_i − x_j), K(x) = "
        "[½(erf((x+w/2)/α) − erf((x−w/2)/α)) + η·½(erf((x+w/2)/β) − erf((x−w/2)/β))]/(1+η). Target "
        "E_t = K(0) (isolated line at dose 1) when the isolated reference line is in the pattern, "
        "otherwise the mean uncorrected energy (fixed). Iteration D_i ← D_i·E_t/E_i from D = 1 "
        "until max|E_i − E_t|/E_t < tolerance (at most 200 iterations).",
        limits=(
            "1D model: lines much longer than β; the energy is evaluated at line centres only, so "
            "line edges, spaces and corners are not corrected.",
            "The spread function (PSF) is the sum of two Gaussians with your α, β, η; real ones "
            "have further parts (for example at medium range) that this model does not have.",
            "No resist development model: equal absorbed energy at the centres is the correction "
            "goal, not a predicted line width.",
            "The isolated reference line is assumed far enough away (several β) not to interact.",
        ),
        sources=(
            "T. H. P. Chang, 'Proximity effect in electron-beam lithography', J. Vac. Sci. "
            "Technol. 12, 1271 (1975): the double-Gaussian point spread function.",
            "M. Parikh, 'Corrections to proximity effects in electron beam lithography. I. "
            "Theory', J. Appl. Phys. 50, 4371 (1979): self-consistent dose correction.",
        ),
        inputs=(
            Input(
                "alpha",
                "Forward-scattering range α",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="Range of the narrow Gaussian in the exp(−r²/α²) convention (not "
                "exp(−r²/2σ²)), for your resist, beam energy and substrate.",
            ),
            Input(
                "beta",
                "Backscattering range β",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="Range of the wide Gaussian, same convention.",
            ),
            Input(
                "eta",
                "Backscatter ratio η",
                "",
                minimum=0.0,
                help="Ratio of backscattered to forward-scattered energy.",
            ),
            Input("line_width", "Line width w", "µm", minimum=0.0, exclusive_minimum=True),
            Input(
                "pitch",
                "Pitch p",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="Centre-to-centre distance of neighbouring lines; at least the line width.",
            ),
            Input(
                "lines",
                "Number of lines",
                "",
                minimum=1.0,
                maximum=float(MAX_PROXIMITY_LINES),
                help=f"At most {MAX_PROXIMITY_LINES}. In a longer row the lines in the middle get "
                "the same dose.",
                # The middle line is 150 pitches from both ends: 3 β when the pitch is β / 50.
                over="In a longer row, all lines more than 3 β from both ends get the same dose. "
                f"Calculate {MAX_PROXIMITY_LINES} lines with an isolated reference line and take "
                "the dose of the middle line. For this the pitch must be at least β / 50.",
            ),
            Input(
                "isolated_line",
                "Isolated reference line in the pattern",
                kind="choice",
                choices=("yes", "no"),
                help="yes: the test pattern also has one line of the same width far from the "
                "array; its dose is the reference (factor 1) and the array lines are corrected to "
                "the energy it receives. no: the target is the mean centre energy of the "
                "uncorrected array, and factors are relative to the uncorrected dose.",
            ),
            Input(
                "tolerance",
                "Allowed deviation of the line-centre energy",
                "%",
                minimum=1e-6,
                maximum=50.0,
            ),
        ),
        outputs=(
            Output("max_deviation_before", "Largest energy deviation before correction", "%"),
            Output("max_deviation_after", "Largest energy deviation after correction", "%"),
            Output("iterations", "Iterations", ""),
            Output("min_relative_dose", "Smallest dose factor (array lines)", ""),
            Output("max_relative_dose", "Largest dose factor (array lines)", ""),
        ),
        compute=_proximity,
        examples=(
            Example(
                "Two lines and an isolated reference line",
                {
                    "alpha": 0.01,
                    "beta": 1.0,
                    "eta": 0.5,
                    "line_width": 0.1,
                    "pitch": 0.5,
                    "lines": 2,
                    "isolated_line": "yes",
                    "tolerance": 0.1,
                },
                {
                    "max_deviation_before": 2.13584,
                    "max_deviation_after": 0.0,
                    "iterations": 1.0,
                    "min_relative_dose": 0.979088,
                    "max_relative_dose": 0.979088,
                },
                1e-4,
                "Hand calculation: forward self term erf(0.05/0.01) = erf(5) = 1, forward "
                "neighbour ½(erf(55) − erf(45)) = 0; backscatter self erf(0.05) = 0.0563720 and "
                "neighbour ½(erf(0.55) − erf(0.45)) = ½(0.5633234 − 0.4754817) = 0.0439208 "
                "(Maclaurin series). K0 = (1 + 0.5·0.0563720)/1.5 = 0.6854573, K1 = "
                "0.5·0.0439208/1.5 = 0.0146403. Before: K1/K0 = 2.13584 %. By symmetry one step "
                "gives D = K0/(K0 + K1) = 0.979088 exactly.",
            ),
            Example(
                "Three lines, target = mean uncorrected energy",
                {
                    "alpha": 0.01,
                    "beta": 1.0,
                    "eta": 0.5,
                    "line_width": 0.1,
                    "pitch": 0.5,
                    "lines": 3,
                    "isolated_line": "no",
                    "tolerance": 0.0001,
                },
                {
                    "max_deviation_before": 0.724927,
                    "min_relative_dose": 0.992330,
                    "max_relative_dose": 1.003877,
                },
                1e-4,
                "Hand calculation with K0 = 0.6854573, K1 = 0.0146403 (as above) and "
                "K2 = 0.5·½(erf(1.05) − erf(0.95))/1.5 = 0.0069242 (Taylor series of erf about 1): "
                "E_edge = 0.7070218, E_centre = 0.7147379, E_t = 0.7095938, centre deviation "
                "0.724927 %; solving a(K0 + K2) + b·K1 = E_t, 2a·K1 + b·K0 = E_t gives edge "
                "a = 1.003877, centre b = 0.992330.",
            ),
        ),
    )
)


_AREA_TO_CM2 = {"µm²": 1e-8, "mm²": 1e-2}


def _write_time(values: dict[str, Any]) -> dict[str, Any]:
    title = "E-beam writing time"
    area_cm2 = values["area"] * _AREA_TO_CM2[values["area_unit"]]
    dose = values["dose"]  # µC/cm²
    current = values["current"]  # nA
    settling = values["settling_time"]  # µs per shot
    shots = values["shots"]
    if (settling is None) != (shots is None):
        raise CalculatorError(
            f"{title}: give both the settling time per shot and the number of shots, or neither"
        )
    charge = dose * area_cm2  # µC
    beam_time = charge * 1e-6 / (current * 1e-9)  # s
    notes: dict[str, str] = {}
    settling_total: float | None = None
    if settling is not None and shots is not None:
        settling_total = _whole(shots, "the number of shots", title) * settling * 1e-6
    else:
        notes["settling_total"] = "no settling time and shot count were given"
    total = beam_time + (settling_total or 0.0)
    warnings: list[str] = []
    if total > 24 * 3600.0:
        warnings.append(
            "The write takes more than a day: beam-current and stage drift over many "
            "hours are not modelled; split the job or re-measure the current during "
            "the write."
        )
    if settling_total is not None and total > 0 and settling_total > 0.5 * total:
        warnings.append(
            "Settling takes more than half of the time: fewer, larger shots or "
            "another way to split the pattern into shots would shorten the write."
        )
    return {
        "charge": charge,
        "beam_time": beam_time,
        "settling_total": settling_total,
        "total_time": total,
        "total_hours": total / 3600.0,
        "notes": notes,
        "warnings": warnings,
    }


register(
    Calculator(
        id="ebeam-write-time",
        title="E-beam writing time",
        area="ebeam",
        milestone=3,
        summary="Beam-on time from exposed area, dose and beam current, plus the settling time of "
        "every shot.",
        formula="t_beam = A·D/I (charge Q = A·D); t_total = t_beam + N_shots·t_settle. Units: D in "
        "µC/cm², A in µm² or mm² (1 µm² = 10⁻⁸ cm², 1 mm² = 10⁻² cm²), I in nA.",
        limits=(
            "Beam-on and settling time only: stage moves, field stitching, height measurement, "
            "calibrations and pumping are not included.",
            "Assumes a constant, calibrated beam current during the whole write.",
        ),
        sources=(
            "Definition of the exposure dose as charge per area, D = I·t/A (see M. A. McCord and "
            "M. J. Rooks, 'Electron beam lithography', in P. Rai-Choudhury (ed.), Handbook of "
            "Microlithography, Micromachining and Microfabrication, Vol. 1, SPIE Press, 1997).",
        ),
        inputs=(
            Input(
                "area",
                "Exposed area A",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Total area that the beam exposes, in the unit chosen below.",
            ),
            Input("area_unit", "Unit of the area", kind="choice", choices=("µm²", "mm²")),
            Input("dose", "Dose D", "µC/cm²", minimum=0.0, exclusive_minimum=True),
            Input(
                "current",
                "Beam current I",
                "nA",
                minimum=0.0,
                exclusive_minimum=True,
                help="Measured in the Faraday cup of your machine.",
            ),
            Input(
                "settling_time",
                "Settling time per shot",
                "µs",
                minimum=0.0,
                optional=True,
                help="Optional, together with the number of shots.",
            ),
            Input(
                "shots",
                "Number of shots",
                "",
                minimum=0.0,
                optional=True,
                help="Optional, together with the settling time per shot.",
            ),
        ),
        outputs=(
            Output("charge", "Charge Q", "µC"),
            Output("beam_time", "Beam-on time", "s"),
            Output("settling_total", "Settling time in total", "s"),
            Output("total_time", "Writing time", "s"),
            Output("total_hours", "Writing time in hours", "h"),
        ),
        compute=_write_time,
        examples=(
            Example(
                "1 mm² at 300 µC/cm² and 1 nA with 10⁶ shots of 1 µs settling",
                {
                    "area": 1.0,
                    "area_unit": "mm²",
                    "dose": 300.0,
                    "current": 1.0,
                    "settling_time": 1.0,
                    "shots": 1e6,
                },
                {
                    "charge": 3.0,
                    "beam_time": 3000.0,
                    "settling_total": 1.0,
                    "total_time": 3001.0,
                    "total_hours": 0.8336111,
                },
                1e-6,
                "Hand calculation: 1 mm² = 0.01 cm²; Q = 300 × 0.01 = 3 µC; t = 3e-6 C / 1e-9 A = "
                "3000 s; settling 10⁶ × 1 µs = 1 s; total 3001 s = 0.833611 h.",
            ),
            Example(
                "100 µm × 100 µm at 1000 µC/cm² and 0.1 nA",
                {"area": 10000.0, "area_unit": "µm²", "dose": 1000.0, "current": 0.1},
                {
                    "charge": 0.1,
                    "beam_time": 1000.0,
                    "total_time": 1000.0,
                    "total_hours": 0.2777778,
                },
                1e-6,
                "Hand calculation: 10⁴ µm² = 10⁻⁴ cm²; Q = 1000 × 10⁻⁴ = 0.1 µC; "
                "t = 1e-7 C / 1e-10 A = 1000 s = 0.277778 h.",
            ),
        ),
    )
)


def _dose_test(values: dict[str, Any]) -> dict[str, Any]:
    title = "E-beam dose test"
    first = values["dose_first"]
    last = values["dose_last"]
    fields = _whole(values["fields"], "the number of fields", title)
    geometric = values["spacing"] == "geometric"
    if first == last:
        raise CalculatorError(
            f"{title}: the first and last doses are equal; there is nothing to test between them"
        )
    notes: dict[str, str] = {}
    step: float | None = None
    factor: float | None = None
    if geometric:
        factor = (last / first) ** (1.0 / (fields - 1))
        doses = [first * factor**k for k in range(fields)]
        notes["step"] = "geometric steps are not constant in µC/cm²; see the factor"
    else:
        step = (last - first) / (fields - 1)
        doses = [first + step * k for k in range(fields)]
        notes["factor"] = "linear steps have no constant factor; see the step"
    doses[-1] = last  # exact end point
    largest = max(abs(doses[k + 1] / doses[k] - 1.0) for k in range(fields - 1)) * 100.0
    warnings: list[str] = []
    if largest > 25.0:
        warnings.append(
            f"Neighbouring fields differ by up to {largest:.3g} %: the test brackets "
            "the right dose only coarsely; add fields or narrow the range."
        )
    rows = [[k + 1, doses[k], doses[k] / first] for k in range(fields)]
    return {
        "step": step,
        "factor": factor,
        "largest_step": largest,
        "notes": notes,
        "warnings": warnings,
        "series": [
            _series(
                "Dose per field",
                "Field",
                "",
                "Dose",
                "µC/cm²",
                [[k + 1, doses[k]] for k in range(fields)],
            )
        ],
        "table": {"columns": ["field", "dose (µC/cm²)", "dose / first dose"], "rows": rows},
    }


register(
    Calculator(
        id="ebeam-dose-test",
        title="E-beam dose test plan",
        area="ebeam",
        milestone=3,
        summary="Doses for the fields of a dose test between two doses, in geometric or linear "
        "steps.",
        formula="geometric: D_k = D_first·(D_last/D_first)^((k−1)/(N−1)); linear: "
        "D_k = D_first + (k−1)·(D_last − D_first)/(N−1); k = 1 … N.",
        limits=(
            "A plan of doses only: field size, placement and the pattern inside each field are "
            "yours to choose.",
            "The right dose depends on the pattern (proximity effect); test with the pattern you "
            "will write.",
        ),
        sources=(
            "Arithmetic and geometric sequences between the two given doses (plain arithmetic).",
        ),
        inputs=(
            Input("dose_first", "First dose", "µC/cm²", minimum=0.0, exclusive_minimum=True),
            Input("dose_last", "Last dose", "µC/cm²", minimum=0.0, exclusive_minimum=True),
            Input("fields", "Number of fields", "", minimum=2.0, maximum=float(MAX_SERIES_POINTS)),
            Input(
                "spacing",
                "Steps",
                kind="choice",
                choices=("geometric", "linear"),
                help="geometric: the same factor between neighbouring fields; linear: the same "
                "difference.",
            ),
        ),
        outputs=(
            Output("step", "Step between fields", "µC/cm²"),
            Output("factor", "Factor between fields", ""),
            Output("largest_step", "Largest relative step", "%"),
        ),
        compute=_dose_test,
        examples=(
            Example(
                "Geometric, 100 to 1600 µC/cm² in 5 fields",
                {"dose_first": 100.0, "dose_last": 1600.0, "fields": 5, "spacing": "geometric"},
                {"factor": 2.0, "largest_step": 100.0},
                1e-9,
                "Hand calculation: (1600/100)^(1/4) = 16^(1/4) = 2; doses 100, 200, 400, 800, "
                "1600; each step +100 %.",
            ),
            Example(
                "Linear, 200 to 300 µC/cm² in 11 fields",
                {"dose_first": 200.0, "dose_last": 300.0, "fields": 11, "spacing": "linear"},
                {"step": 10.0, "largest_step": 5.0},
                1e-9,
                "Hand calculation: (300 − 200)/10 = 10 µC/cm²; the largest relative step is the "
                "first, 10/200 = 5 %.",
            ),
        ),
    )
)


# --------------------------------------------------------------------------------------------
# Nanoimprint
# --------------------------------------------------------------------------------------------


def _residual_layer(values: dict[str, Any]) -> dict[str, Any]:
    title = "Nanoimprint residual layer"
    initial = values["initial_thickness"]
    depth = values["cavity_depth"]
    fraction = values["cavity_fraction"] / 100.0
    target = values["target_residual"]
    fill = fraction * depth  # resist volume per stamp area that the cavities take up
    if initial < fill and not math.isclose(initial, fill, rel_tol=1e-12):
        raise CalculatorError(
            f"{title}: incomplete filling. The cavities need resist equal to a {fill:.4g} nm film "
            f"(f_c·h), but the film is only {initial:g} nm thick; the cavities would not fill and "
            "the stamp would touch the substrate. Use a thicker film or a stamp with less cavity "
            "area or depth."
        )
    residual = max(0.0, initial - fill)
    notes: dict[str, str] = {}
    needed: float | None = None
    if target is None:
        notes["needed_initial"] = "no target residual layer was given"
    else:
        needed = target + fill
    warnings: list[str] = []
    if residual <= 1e-9 * max(initial, 1.0):
        warnings.append(
            "The residual layer is zero: the stamp touches the substrate, and any "
            "thickness or flatness variation leaves cavities unfilled."
        )
    elif residual > depth:
        warnings.append(
            "The residual layer is thicker than the imprinted pattern height: the etch "
            "that removes it (breakthrough etch) also thins the pattern strongly."
        )
    if fraction == 0:
        warnings.append("Cavity fraction 0: the stamp is flat and only presses the film.")
    elif fraction == 1:
        warnings.append(
            "Cavity fraction 100 %: the stamp has no raised parts, so it leaves no pattern."
        )
    return {
        "residual_layer": residual,
        "fill_thickness": fill,
        "needed_initial": needed,
        "notes": notes,
        "warnings": warnings,
    }


register(
    Calculator(
        id="imprint-residual-layer",
        title="Nanoimprint residual layer",
        area="imprint",
        milestone=3,
        summary="Thickness of the resist that stays under the stamped pattern (residual layer), "
        "and the film to spin for the residual layer you want. The stamp only moves the resist; "
        "its volume stays the same.",
        formula="h_r = h0 − f_c·h (f_c = cavity area fraction of the stamp, h = cavity depth, h0 = "
        "initial film thickness); film needed for a target residual layer: h0 = h_r + f_c·h. "
        "Refused when h0 < f_c·h (incomplete filling).",
        limits=(
            "Incompressible resist, cavities completely filled, no shrinkage on curing or cooling, "
            "no resist squeezed out at the stamp edge.",
            "f_c is the local cavity fraction: dense and sparse regions of one stamp give "
            "different residual layers; compute each region separately.",
            "Assumes a rigid, flat stamp and uniform pressure.",
        ),
        sources=(
            "Volume conservation, derived here: the film h0 fills the cavities (f_c·h) and leaves "
            "the residual layer h_r, so h0 = h_r + f_c·h.",
            "S. Y. Chou, P. R. Krauss, P. J. Renstrom, 'Imprint lithography with 25-nanometer "
            "resolution', Science 272, 85 (1996): the nanoimprint process and its residual layer.",
        ),
        inputs=(
            Input(
                "initial_thickness",
                "Initial film thickness h0",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
            ),
            Input(
                "cavity_depth",
                "Cavity depth of the stamp h",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
            ),
            Input(
                "cavity_fraction",
                "Cavity area fraction f_c",
                "%",
                minimum=0.0,
                maximum=100.0,
                help="Share of the stamp area that is recessed (filled by resist), in the region "
                "you look at.",
            ),
            Input(
                "target_residual",
                "Target residual layer",
                "nm",
                minimum=0.0,
                optional=True,
                help="Optional: gives the film thickness to spin for this residual layer.",
            ),
        ),
        outputs=(
            Output("residual_layer", "Residual layer h_r", "nm"),
            Output(
                "fill_thickness", "Resist taken up by the cavities (as film thickness f_c·h)", "nm"
            ),
            Output("needed_initial", "Film thickness needed for the target residual layer", "nm"),
        ),
        compute=_residual_layer,
        examples=(
            Example(
                "Half the stamp area recessed 100 nm, 200 nm film",
                {
                    "initial_thickness": 200.0,
                    "cavity_depth": 100.0,
                    "cavity_fraction": 50.0,
                    "target_residual": 20.0,
                },
                {"residual_layer": 150.0, "fill_thickness": 50.0, "needed_initial": 70.0},
                1e-9,
                "Hand calculation: f_c·h = 0.5 × 100 = 50 nm; h_r = 200 − 50 = 150 nm; for 20 nm: "
                "20 + 50 = 70 nm.",
            ),
            Example(
                "60 % recessed 150 nm, 120 nm film",
                {
                    "initial_thickness": 120.0,
                    "cavity_depth": 150.0,
                    "cavity_fraction": 60.0,
                    "target_residual": 10.0,
                },
                {"residual_layer": 30.0, "fill_thickness": 90.0, "needed_initial": 100.0},
                1e-9,
                "Hand calculation: f_c·h = 0.6 × 150 = 90 nm; h_r = 120 − 90 = 30 nm; for 10 nm: "
                "10 + 90 = 100 nm.",
            ),
        ),
    )
)


# --------------------------------------------------------------------------------------------
# Etching
# --------------------------------------------------------------------------------------------


def _etch_plan(values: dict[str, Any]) -> dict[str, Any]:
    title = "Etch plan"
    thickness = values["film_thickness"]
    rate = values["etch_rate"]
    thickness_spread = values["thickness_nonuniformity"] / 100.0
    rate_spread = values["rate_nonuniformity"] / 100.0
    margin = values["extra_overetch"] / 100.0
    mask = values["mask_thickness"]
    selectivity = values["selectivity"]
    lateral = values["lateral_ratio"]
    nominal = thickness / rate
    clear = thickness * (1.0 + thickness_spread) / (rate * (1.0 - rate_spread))
    total = clear * (1.0 + margin)
    over_etch = (total / nominal - 1.0) * 100.0
    fastest = rate * (1.0 + rate_spread)
    mask_used = fastest * total / selectivity
    remaining = mask - mask_used
    if remaining <= 0:
        raise CalculatorError(
            f"{title}: the mask is used up before the etch ends: it needs {mask_used:.4g} nm of "
            f"mask at the fastest point but has {mask:g} nm. Use a thicker mask, a more selective "
            "etch or less over-etch."
        )
    undercut = lateral * fastest * total
    warnings: list[str] = []
    if remaining < 0.2 * mask:
        warnings.append(
            f"Only {remaining:.4g} nm of mask ({100.0 * remaining / mask:.3g} %) "
            "remains at the fastest point: the edges of a mask wear away before "
            "its flat part is gone; this plan does not model that."
        )
    if lateral > 1.0:
        warnings.append("Lateral/vertical ratio above 1 is unusual; check the value.")
    if over_etch > 100.0:
        warnings.append(
            "The over-etch is more than the main etch: the layer below is exposed for "
            "a long time; check its etch rate and selectivity."
        )
    return {
        "nominal_time": nominal,
        "total_time": total,
        "total_time_s": total * 60.0,
        "over_etch": over_etch,
        "mask_used": mask_used,
        "mask_remaining": remaining,
        "undercut": undercut,
        "warnings": warnings,
    }


register(
    Calculator(
        id="etch-plan",
        title="Etch plan: time, over-etch, mask loss, undercut",
        area="etch",
        milestone=3,
        summary="Etch time that clears even the thickest film at the slowest rate, how much this "
        "over-etches the rest, how much of the mask is used up, and how far the etch creeps under "
        "the mask (undercut).",
        formula="t_nom = t/R; t_total = t·(1+u)/(R·(1−r))·(1+m) (thickest film at the slowest "
        "rate, plus margin m); over-etch = (t_total/t_nom − 1)·100 %; at the fastest point R_max = "
        "R·(1+r): mask used = R_max·t_total/S, remaining mask = mask − mask used, undercut per "
        "side = (lateral/vertical ratio)·R_max·t_total. Mask loss and undercut run through the "
        "whole time, over-etch included.",
        limits=(
            "Constant etch rates in time and depth (no loading, aspect-ratio or temperature "
            "drift); the non-uniformities are ± ranges across the wafer.",
            "The mask is assumed to vary across the wafer like the film; mask faceting and edge "
            "recession are not modelled.",
            "Undercut = ratio × vertical-equivalent etch; 1 for isotropic wet etching, near 0 for "
            "a directional plasma etch. Crystal-orientation-dependent etches need their own model.",
            "Stops at the film; the loss of the layer underneath during over-etch is not computed.",
        ),
        sources=(
            "S. A. Campbell, Fabrication Engineering at the Micro- and Nanoscale, 3rd ed., Oxford "
            "University Press, 2008, chapter on etching: etch rate, selectivity, anisotropy, "
            "over-etch.",
            "J. D. Plummer, M. D. Deal, P. B. Griffin, Silicon VLSI Technology, Prentice Hall, "
            "2000, chapter on etching: selectivity and anisotropy.",
        ),
        inputs=(
            Input(
                "film_thickness",
                "Film thickness to etch t",
                "nm",
                minimum=0.0,
                exclusive_minimum=True,
            ),
            Input(
                "etch_rate",
                "Etch rate of the film R",
                "nm/min",
                minimum=0.0,
                exclusive_minimum=True,
                help="Measured on your machine with your recipe.",
            ),
            Input(
                "thickness_nonuniformity",
                "Film thickness non-uniformity u",
                "± %",
                minimum=0.0,
                maximum=90.0,
            ),
            Input(
                "rate_nonuniformity", "Etch rate non-uniformity r", "± %", minimum=0.0, maximum=90.0
            ),
            Input(
                "extra_overetch",
                "Extra over-etch margin m",
                "%",
                minimum=0.0,
                help="Added on top of the time that clears the worst point (endpoint uncertainty, "
                "residues). 0 for none.",
            ),
            Input("mask_thickness", "Mask thickness", "nm", minimum=0.0, exclusive_minimum=True),
            Input(
                "selectivity",
                "Selectivity film:mask S",
                "",
                minimum=0.0,
                exclusive_minimum=True,
                help="Etch rate of the film divided by the etch rate of the mask.",
            ),
            Input(
                "lateral_ratio",
                "Lateral/vertical etch ratio",
                "",
                minimum=0.0,
                help="1 for isotropic wet etching, near 0 for a directional plasma etch.",
            ),
        ),
        outputs=(
            Output("nominal_time", "Etch time without over-etch", "min"),
            Output("total_time", "Total etch time", "min"),
            Output("total_time_s", "Total etch time", "s"),
            Output("over_etch", "Over-etch", "%"),
            Output("mask_used", "Mask thickness used", "nm"),
            Output("mask_remaining", "Mask remaining", "nm"),
            Output("undercut", "Undercut per side", "nm"),
        ),
        compute=_etch_plan,
        examples=(
            Example(
                "Isotropic wet etch of 500 nm with ±5 % spreads and 10 % margin",
                {
                    "film_thickness": 500.0,
                    "etch_rate": 100.0,
                    "thickness_nonuniformity": 5.0,
                    "rate_nonuniformity": 5.0,
                    "extra_overetch": 10.0,
                    "mask_thickness": 1000.0,
                    "selectivity": 5.0,
                    "lateral_ratio": 1.0,
                },
                {
                    "nominal_time": 5.0,
                    "total_time": 6.0789474,
                    "total_time_s": 364.73684,
                    "over_etch": 21.578947,
                    "mask_used": 127.65789,
                    "mask_remaining": 872.34211,
                    "undercut": 638.28947,
                },
                1e-6,
                "Hand calculation: 500/100 = 5 min; 500 × 1.05/(100 × 0.95) = 5.526316 min, × 1.1 "
                "= 6.078947 min = 364.737 s; over-etch 6.078947/5 − 1 = 21.5789 %; R_max = 105 "
                "nm/min, 105 × 6.078947 = 638.2895 nm; mask 638.2895/5 = 127.6579 nm, remaining "
                "872.3421 nm; undercut 1 × 638.2895 nm.",
            ),
            Example(
                "Directional etch of 2 µm, uniform, no margin",
                {
                    "film_thickness": 2000.0,
                    "etch_rate": 250.0,
                    "thickness_nonuniformity": 0.0,
                    "rate_nonuniformity": 0.0,
                    "extra_overetch": 0.0,
                    "mask_thickness": 400.0,
                    "selectivity": 10.0,
                    "lateral_ratio": 0.1,
                },
                {
                    "nominal_time": 8.0,
                    "total_time": 8.0,
                    "over_etch": 0.0,
                    "mask_used": 200.0,
                    "mask_remaining": 200.0,
                    "undercut": 200.0,
                },
                1e-9,
                "Hand calculation: 2000/250 = 8 min; mask 2000/10 = 200 nm, 400 − 200 = 200 nm "
                "left; undercut 0.1 × 2000 = 200 nm.",
            ),
        ),
    )
)


def _koh_opening(values: dict[str, Any]) -> dict[str, Any]:
    title = "KOH etching of (100) silicon"
    solve_for = values["solve_for"]
    known = values["known_width"]
    depth = values["depth"]
    tan_angle = math.tan(KOH_ANGLE)  # = √2
    offset = depth / tan_angle  # lateral offset of each {111} sidewall at this depth
    if solve_for == "bottom width":
        opening = known
        bottom = opening - 2.0 * offset
    else:
        bottom = known
        opening = bottom + 2.0 * offset
    v_depth = opening * tan_angle / 2.0
    if bottom < -1e-9 * max(opening, 1.0):
        raise CalculatorError(
            f"{title}: a {opening:g} µm opening closes into a V-groove at a depth of "
            f"{v_depth:.4g} µm, before reaching {depth:g} µm; the pit stops there. An opening of "
            f"at least {2.0 * offset:.4g} µm is needed to reach {depth:g} µm."
        )
    bottom = max(0.0, bottom)
    warnings: list[str] = []
    if bottom <= 1e-9 * max(opening, 1.0):
        warnings.append(
            "The pit closes into a V-groove exactly at this depth: there is no flat "
            "bottom or membrane."
        )
    elif bottom < 0.05 * opening:
        warnings.append(
            "The bottom is less than 5 % of the opening: small errors in depth, "
            "opening or alignment close the pit."
        )
    return {
        "mask_opening": opening,
        "bottom_width": bottom,
        "lateral_offset": offset,
        "v_groove_depth": v_depth,
        "sidewall_angle": math.degrees(KOH_ANGLE),
        "warnings": warnings,
    }


register(
    Calculator(
        id="etch-koh-opening",
        title="KOH etching of (100) Si: mask opening and membrane width",
        area="etch",
        milestone=3,
        summary="KOH etches pits with sloped walls into (100) silicon. Gives the bottom (membrane) "
        "width from the mask opening and the etch depth, or the mask opening for the membrane you "
        "want, and the depth where the walls meet and the etch stops by itself.",
        formula="W_bottom = W_mask − 2·d/tan θ = W_mask − √2·d, with θ = arctan(√2) = 54.74° the "
        "angle between the {111} sidewalls and the (100) surface; inverse W_mask = W_bottom + "
        "√2·d; self-termination (V-groove) depth d_V = W_mask·tan θ/2 = W_mask/√2.",
        limits=(
            "Ideal {111} sidewalls with zero {111} etch rate; real anisotropic etchants etch {111} "
            "slowly, which widens the pit a little.",
            "Mask edges aligned with the <110> directions (the primary flat); misalignment widens "
            "the opening. Convex corners are undercut and need compensation structures.",
            "Mask undercut and mask erosion are not included.",
        ),
        sources=(
            "Crystal geometry of silicon: the angle between (100) and (111) planes has cos θ = "
            "1/√3, so tan θ = √2 and θ = 54.7356°.",
            "K. E. Petersen, 'Silicon as a mechanical material', Proc. IEEE 70, 420 (1982): "
            "anisotropic etching of (100) silicon bounded by {111} planes.",
            "H. Seidel, L. Csepregi, A. Heuberger, H. Baumgärtel, 'Anisotropic etching of "
            "crystalline silicon in alkaline solutions I', J. Electrochem. Soc. 137, 3612 (1990).",
        ),
        inputs=(
            Input(
                "solve_for",
                "Solve for",
                kind="choice",
                choices=("bottom width", "mask opening"),
                help="bottom width: the known width is the mask opening. mask opening: the known "
                "width is the bottom (membrane) width you want.",
            ),
            Input(
                "known_width",
                "Known width",
                "µm",
                minimum=0.0,
                help="The mask opening, or the wanted bottom width, depending on 'Solve for'.",
            ),
            Input(
                "depth",
                "Etch depth d",
                "µm",
                minimum=0.0,
                exclusive_minimum=True,
                help="For a membrane: wafer thickness minus membrane thickness.",
            ),
        ),
        outputs=(
            Output("mask_opening", "Mask opening", "µm"),
            Output("bottom_width", "Bottom (membrane) width", "µm"),
            Output("lateral_offset", "Sidewall offset per side d/tan θ", "µm"),
            Output("v_groove_depth", "Self-termination (V-groove) depth", "µm"),
            Output("sidewall_angle", "Sidewall angle θ", "°"),
        ),
        compute=_koh_opening,
        examples=(
            Example(
                "1000 µm opening etched 380 µm deep",
                {"solve_for": "bottom width", "known_width": 1000.0, "depth": 380.0},
                {
                    "bottom_width": 462.59885,
                    "lateral_offset": 268.70058,
                    "v_groove_depth": 707.10678,
                    "sidewall_angle": 54.735610,
                },
                1e-6,
                "Hand calculation: √2 × 380 = 537.40115 µm, 1000 − 537.40115 = 462.59885 µm; "
                "380/√2 = 268.70058 µm; 1000/√2 = 707.10678 µm; arctan(√2) = 54.735610°.",
            ),
            Example(
                "Opening for a 200 µm membrane at 300 µm depth",
                {"solve_for": "mask opening", "known_width": 200.0, "depth": 300.0},
                {
                    "mask_opening": 624.26407,
                    "lateral_offset": 212.13203,
                    "v_groove_depth": 441.42136,
                },
                1e-6,
                "Hand calculation: √2 × 300 = 424.26407 µm, 200 + 424.26407 = 624.26407 µm; "
                "300/√2 = 212.13203 µm; 624.26407/√2 = 441.42136 µm (= 300 + 200/√2).",
            ),
        ),
    )
)
