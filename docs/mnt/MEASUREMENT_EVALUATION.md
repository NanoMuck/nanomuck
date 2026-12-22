# Evaluating measurements

These calculators turn measured data into the values a micro- and nanotechnology lab reports. You paste
or load a table, such as an I–V sweep, a surface profile, a spectrum or a transfer curve, and get the
values with the formula, the limits and the sources.

Every number carries the label **formula**. It is an evaluation of your data by the stated formula. It is
not a simulation, and the lab has not confirmed it. Missing inputs stop the calculation and are named.
No input is ever filled in with a typical value. Where a choice matters (correction factor, coverage
factor, levelling, peak shape, channel type), you make it.

**How it was checked.** Every known-answer example was calculated a second time by a separate script that
does not use the calculators (the straight-line fits with exact fractions). The unit tests are in
`tests/daemon/test_mnt_evaluation.py`. Each test builds data from known values. No random numbers are used: any
scatter is a fixed sequence written in the test. Each test then checks that the
evaluation finds those values within a stated tolerance. Where scatter is added to a straight-line
fit, it sums to zero and is uncorrelated with x. The fitted values then come back exactly, and the
scatter statistics (R², standard errors, standard deviations) can be worked out by hand.

## Tables and damaged files

Tables can be entered as rows of numbers or as text, with a tab, a semicolon, a comma or blanks between the
columns. A first line without any number is taken as the heading. A line that begins with `#` is a remark and is
skipped. If your file writes decimals with a comma (1,5), separate the columns with semicolons. A number with exactly
three digits behind the comma (`96,377`) is refused even then, because it can also mean 96377; only behind a single 0
(`0,265`) is it read. Write such numbers with a point. For a whole file with semicolons or tabs between the columns,
replace every comma by a point in a text editor. A value may end in the unit of its column (`99.0 nm`). The following are refused with a plain message that names the row and the line:

* a cell that is not a number, or is infinite. This includes a first line that mixes numbers and text;
* a value in another unit than its column (`0.1 um` where nm are expected);
* a row with fewer values than the table has columns, or with more values than the table or its heading has;
* a row that uses the comma in two ways (`1,38, 96`), and more than one value in a line of a table with one column;
* fewer rows than the calculator needs;
* x values that are all equal, or (for profiles, spectra and curves) an x value that appears twice;
* data the formula cannot use: for example a resistance that falls with spacing, a feature that is
  not inside the profile, a peak at the edge of the data, or a fit that does not converge.

Extra columns to the right of the ones that are needed are left out when a heading line names them. Check that
your columns are in the order that the calculator shows. "How the table was read", below the result, shows the
heading, the number of rows and the first five rows: compare them with your file. Only there can you see that `4,5`
in a table with two columns was read as 4 and 5.

## The calculators

### Four-point probe sheet resistance (`measure-four-point-probe`)
* **Formula:** R_s = (π/ln 2)·(V/I)·F = 4.5324·(V/I)·F, and ρ = R_s·t. V/I is the slope of the
  least-squares line through the I–V points, so a constant extra voltage (an offset from temperature
  differences or from the amplifier) drops out. With a single point, V/I is taken directly and you are warned.
* **Inputs:** I–V table (mA, mV), the correction factor F (required), thickness (nm, optional, for ρ)
  and probe spacing (µm, optional, used only for the thin-film check).
* **Limits:** collinear, equally spaced probes. F = 1 holds only for a thin sheet (thinner than about
  half the probe spacing) that is much larger than the probe spacing. Otherwise enter the factor for
  your geometry, for example from Smits (1958). The film must be isolated from the substrate. A curved
  I–V line is warned about (R² < 0.999), not corrected.
* **Sources:** Schroder, *Semiconductor Material and Device Characterization*, 3rd ed., Wiley 2006.
  F. M. Smits, Bell System Technical Journal 37, 711 (1958). L. B. Valdes, Proc. IRE 42, 420 (1954).
* **Examples:** ±I sweep with offset (hand calculation 9.0647 Ω/sq). One point with F = 0.9.

### Van der Pauw sheet resistance (`measure-van-der-pauw`)
* **Formula:** exp(−π·R_A/R_s) + exp(−π·R_B/R_s) = 1 is solved for R_s by bisection to 1e-12
  (relative). The root always lies between π·min(R_A, R_B)/ln 2 and π·max(R_A, R_B)/ln 2. Also given:
  the factor f = R_s/(π/ln 2·(R_A + R_B)/2), the number of bisection steps and the remaining residual.
* **Inputs:** the averaged resistances R_A and R_B (Ω). This calculator takes the two averages, not
  the eight raw readings. Number the contacts 1 to 4 around the edge. Then:
  * R_A is the mean of (V4 − V3)/I12, (V3 − V4)/I21, (V2 − V1)/I34 and (V1 − V2)/I43.
  * R_B is the mean of (V1 − V4)/I23, (V4 − V1)/I32, (V3 − V2)/I41 and (V2 − V3)/I14.
  * I12 is the current that enters at contact 1 and leaves at contact 2.

  Optional: thickness for ρ.
* **Limits:** small contacts on the edge of a uniform sample without holes. If R_A/R_B is above 2 or
  below 1/2, you are warned of a contact or geometry problem.
* **Sources:** L. J. van der Pauw, Philips Research Reports 13, 1 (1958). Schroder (2006).
* **Examples:** R_A = R_B = 10 Ω gives πR/ln 2 = 45.324 Ω/sq. A sample built from R_s = 100 Ω/sq with
  the two terms 1/4 and 3/4 (R_A = 100·ln 4/π, R_B = 100·ln(4/3)/π, ratio 4.82, which warns).

### Hall effect (`measure-hall`)
* **Formula:** R_H = V_H·t/(I·B). Hall density n = 1/(q·|R_H|), with q = 1.602176634e-19 C (exact
  in the SI). Sheet density n_s = n·t. The carrier type follows from the sign of R_H (positive: holes).
  Hall mobility μ_H = |R_H|/ρ, with ρ = R_s·t when you enter R_s.
* **Inputs:** V_H (mV, signed), I (mA), B (T), t (nm). Optional: ρ (Ω·cm) or R_s (Ω/sq), not both.
* **Limits:** one dominant carrier type. The Hall scattering factor is not applied: the outputs are
  the Hall density and the Hall mobility. Remove offsets with V_H = (V(+B) − V(−B))/2. Check the sign
  of your set-up with a sample of known type. n_s, and μ_H from R_s, do not depend on t.
* **Sources:** Schroder (2006). van der Pauw (1958). BIPM SI Brochure, 9th ed. (2019) for q.
* **Examples:** built from n = 1e18 cm⁻³ in a 500 nm layer at 1 mA and 0.5 T, giving
  V_H = −6.2415 mV and μ = 624.15 cm²/(V·s) at ρ = 0.01 Ω·cm. The p-type mirror image uses R_s.

### Transfer length method (`measure-tlm`)
* **Formula:** a least-squares line R_T = (R_s/W)·d + 2R_c. From it:
  * R_s = slope·W and R_c = intercept/2.
  * L_T = R_c·W/R_s; the line crosses R_T = 0 at d = −2·L_T.
  * ρ_c = R_c·L_T·W = R_s·L_T².
  * R², and the standard errors of slope and intercept from s² = SSE/(n − 2).
* **Inputs:** a table of spacing (µm) and resistance (Ω), with at least 3 rows; pad width W (µm); and
  optionally the contact length L (µm), used only for the check below.
* **Limits:**
  * The sheet resistance under the contacts must equal that between them.
  * The contact length L should be at least 1.5·L_T (warned when L is entered). At that length L_T
    comes out about 10 % and ρ_c about 20 % too large (coth(1.5) = 1.10). R_s and R_c are not affected. A
    longer contact is better.
  * Current must flow only in the strip of width W.
  * L_T and ρ_c are given without uncertainty, because slope and intercept are correlated.
  * If the intercept is not positive, R_c, L_T and ρ_c are not given and you are warned. You are also warned
    when R_c is smaller than twice its standard error: the scatter then hides it.
* **Sources:** H. H. Berger, Solid-State Electronics 15, 145 (1972). Schroder (2006). Draper and Smith,
  *Applied Regression Analysis*, 3rd ed., Wiley 1998.
* **Examples:** exact data with R_s = 50 Ω/sq, R_c = 2 Ω and W = 100 µm, giving L_T = 4 µm and
  ρ_c = 8e-6 Ω·cm². The same line with ±0.1 Ω scatter orthogonal to it: R² = 0.998722,
  se(slope) = √(0.02/125) and se(intercept) = √0.03, all by hand.

### Step height (`measure-step-height`)
* **Formula:** each height is levelled as z' = z − a·x, where a is chosen by the levelling setting:
  * **none:** a = 0;
  * **line through reference range:** a is the least-squares slope of the reference range;
  * **common line through both ranges:** a is one slope fitted to both ranges, each about its own
    mean.

  The step height is h = mean z' (level range) − mean z' (reference range). The sample standard
  deviation (n − 1) of z' is given for each range.
* **Inputs:** profile (x µm, z nm), the two x ranges, and the levelling.
* **Limits:** both ranges on flat parts, away from the edge; they must not overlap. Only a straight
  tilt is removed (no bow). This is not the ISO 5436-1 evaluation with its fixed region widths. No
  uncertainty of h is given. h is negative for a trench. Without levelling you are warned when the
  reference range is tilted.
* **Sources:** Draper and Smith (1998) for the least-squares line.
* **Examples:** a 100 nm step on a sample tilted by 0.5 nm/µm. With the common line or the reference
  line the result is 100 nm. Without levelling it is 106.25 nm (the tilt adds 0.5·12.5 nm).

### Roughness (`measure-roughness`)
* **Formula:** a least-squares line is removed, leaving residuals r. Then:
  * Ra = mean|r| and Rq = √mean(r²);
  * Rp = max r, Rv = −min r and Rz = Rp + Rv;
  * Rsk = mean(r³)/Rq³ and Rku = mean(r⁴)/Rq⁴.
* **Limits:**
  * These are profile (2D) parameters of one line, not areal (ISO 25178) parameters.
  * **No ISO 16610-21 Gaussian filter and no cut-off λc are applied.** Only a straight line is
    removed, so waviness is included.
  * Rz here is the highest peak plus the deepest valley over the whole profile (equal to Rt). It is
    not the ISO mean over five sampling lengths.
  * Points must be equally spaced (warned otherwise). Tip shape and noise are not removed.
  * For an exactly straight line all values are zero, and Rsk and Rku are not given.
* **Sources:** ISO 4287:1997 (definitions). This standard has been replaced by ISO 21920-2:2021.
* **Examples:** the pattern 10 nm·(0, 1, −2, 1) on a tilted line. It gives Ra = 10, Rq = 12.247,
  Rz = 30 nm, Rsk = −0.8165 and Rku = 2.

### Line width (`measure-line-width`)
* **Formula:** threshold = base + f·(top − base), where base and top are the lowest and highest
  points (signs reversed for a trench). The edges are the threshold crossings next to the extreme
  point, found by linear interpolation. Width = right edge − left edge.
* **Inputs:** profile, threshold fraction f (0 < f < 1; 0.5 gives the width at half height), and the
  feature type (raised line or trench).
* **Limits:** noise raises the top and lowers the base. One feature must lie inside the profile
  (warned when the profile crosses the threshold more than twice). Tip convolution is not removed.
* **Sources:** the definition is stated in the formula; no external standard is followed.
* **Examples:** a trapezoid line gives 6.0 µm at 50 % and 6.8 µm at 30 %. Interpolation is exact on
  straight edges.

### Film thickness from repeated readings (`measure-film-thickness`)
* **Formula:** mean, sample standard deviation s, standard uncertainty of the mean u = s/√n, and
  expanded uncertainty U = k·u.
* **Limits:** scatter only (Type A). Calibration and resolution must be added in an uncertainty
  budget. With fewer than 10 readings you are warned to use the Student t factor (GUM annex G)
  instead of k = 2.
* **Sources:** JCGM 100:2008 (GUM), sections 4.2 and 6.
* **Examples:** 98, 102, 99, 101 and 100 nm give s = √2.5, u = √0.5 and U(k = 2) = 1.414 nm.

### Peak fit (`measure-peak-fit`)
* **Formula:** one of two shapes, each on a constant background c:
  * **Gaussian:** c + A·exp(−(x − x0)²/(2σ²)), FWHM = 2√(2 ln 2)·σ, area = A·σ·√(2π);
  * **Lorentzian:** c + A/(1 + ((x − x0)/γ)²), FWHM = 2γ, area = π·A·γ.
* **Method:** Levenberg–Marquardt, written here:
  * four parameters with an analytic Jacobian;
  * start values from the highest point, the lowest point and the half-height crossings;
  * each step solves (JᵀJ + λ·diag JᵀJ)·δ = Jᵀr;
  * the fit has converged when every step is below 1e-10 of the parameter scale. If it does not
    converge within 200 iterations (or no step lowers the sum of squares), the calculation is
    refused.
* **Outputs:** centre, FWHM, height, area, background, R² and iterations.
* **Limits:**
  * One peak on a flat background. Overlapping peaks, a sloped background and Voigt shapes are not
    modelled (warned when R² < 0.95).
  * The area is that of the fitted function.
  * No parameter uncertainties are given. Instrument broadening is not removed.
  * At most 20,000 points. A best fit with its peak outside the measured range is refused.
* **A dip**, for example the reflection of a coating: choose *dip* in *Peak or dip*. The curve is then fitted
  upside down and turned back, so height and area are below zero. Without a choice a peak is fitted, and a
  curve that has its highest point at the edge is refused with this hint.
* **Sources:** K. Levenberg, Quarterly of Applied Mathematics 2, 164 (1944). D. W. Marquardt, J. SIAM
  11, 431 (1963).
* **Examples:** an exact Gaussian (x0 = 10.3, σ = 1.5, A = 1000, c = 50) and an exact Lorentzian
  (x0 = 5.2, γ = 0.8, A = 200, c = 10). A test adds a fixed ±5-count scatter and checks the values
  within stated tolerances (centre ±0.05, FWHM and height ±5 %).

### MOSFET values from a transfer curve (`measure-mosfet`)
* **Formula:**
  * g_m = dI_D/dV_GS by central differences (one-sided at the ends).
  * **Maximum-transconductance linear extrapolation:** the tangent at the maximum g_m crosses
    I_D = 0 at V_GSi = V_GS − I_D/g_m, and V_T = V_GSi − V_DS/2.
  * Subthreshold swing: the smallest ΔV_GS per decade over windows below V_T, each window ending at
    the first point one decade higher (the steepest decade).
  * On/off = max|I_D|/min|I_D|.
* **Inputs:** transfer curve (V, A) as measured, |V_DS| (V), channel type. For p-channel devices the
  signs are reversed internally.
* **Limits:**
  * Linear region only (V_DS ≪ V_GS − V_T). Saturation curves need the √I_D method, which is not
    done here.
  * Series resistance shifts V_T.
  * SS needs a full decade below V_T. Values below 59.5 mV/decade (the 300 K limit) are warned about.
  * On/off depends on the sweep range. You are warned when some currents have the opposite sign (noise or
    an offset of the instrument), because the smallest current is then not a property of the transistor.
* **Sources:** Schroder (2006). A. Ortiz-Conde et al., Microelectronics Reliability 42, 583 (2002).
  Sze and Ng, *Physics of Semiconductor Devices*, 3rd ed., Wiley 2007.
* **Examples:** a synthetic curve with a straight part I_D = 100 µS·(V_GS − 0.55 V) at V_DS = 0.1 V,
  so V_T = 0.5 V, with 100 mV/decade below and on/off 1.348e7. Also its p-channel mirror image.

### Uncertainty budget (`measure-uncertainty-budget`)
* **Formula:** u_c = √Σ(c_i·u_i)², U = k·u_c, and the share of each contribution
  (c_i·u_i)²/u_c².
* **Limits:**
  * **Uncorrelated inputs only** (no covariance terms).
  * First-order propagation.
  * k gives a coverage probability only together with the effective degrees of freedom.
* **Sources:** JCGM 100:2008 (GUM), sections 5.1 and 6.
* **Examples:** contributions 0.3 and 0.4 give u_c = 0.5 and U(k = 2) = 1.0, with shares of 36 % and
  64 %.

### Control chart for individual runs (`measure-control-chart`)
* **Formula:** x̄ ± 2.66·MR̄, where 2.66 = 3/d2 and d2 = 1.128. Also σ̂ = MR̄/1.128 and the
  moving-range limit 3.267·MR̄. The points outside the limits are listed in the table.
* **Limits:**
  * Values must be independent and in run order.
  * Limits from fewer than about 20 runs are rough (warned).
  * No run rules are applied.
  * Outliers are included in the limits.
* **Sources:** D. C. Montgomery, *Introduction to Statistical Quality Control*, 6th ed., Wiley 2009.
  NIST/SEMATECH e-Handbook of Statistical Methods.
* **Examples:** ten runs with one outlier give limits of 11.4 ± 5.32; run 10 is flagged.

### Two-level full factorial plan (`measure-doe-full-factorial`)
* **What it gives:**
  * The runs for 2 to 6 factors in standard (Yates) order: in run r (counting from 0), factor j is
    high when bit j of r is 1.
  * Optional centre points, placed last.
  * Once the responses are entered: the main effects (mean at high minus mean at low) and the
    curvature (centre mean minus factorial mean).
* **Limits:** linear effects between the two levels; no interactions or significance tests. Run the
  experiments in a random order.
* **Sources:** Box, Hunter and Hunter, *Statistics for Experimenters*, 2nd ed., Wiley 2005.
* **Examples:** y = 10 + 2A + 3B + AB gives main effects 4 and 6. Three factors with two centre points
  give 10 runs.
