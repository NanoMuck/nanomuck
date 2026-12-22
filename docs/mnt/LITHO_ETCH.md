# From mask to pattern: lithography, e-beam, nanoimprint and etching calculators

These calculators help you to plan how a pattern gets from a mask or a beam into a resist and from there
into a film. You find them in the calculator screen under *Optical lithography*, *Electron-beam
lithography*, *Nanoimprint* and *Etching*. The code is in `daemon/nanomuckd/mnt/litho.py`.

Every result carries the label **formula**: it follows from the formula and limits below. It is not
a simulation, not a measurement and not a fabrication approval. A missing input stops the
calculation and is named; nothing is filled in with a typical value. Machine and process data
(doses, rates, PSF parameters, beam current, selectivity) are always your own inputs, and every
answer echoes them with their units, so a result always says which machine data it used.

**How it was checked.** Every worked example below was calculated a second time by a separate script that
does not use the calculators, for example by integrating the electron-beam spread function numerically.
The unit tests are in `tests/daemon/test_mnt_litho.py`. None of this compares the formulas with a real
wafer.

---

## Resist contrast (`litho-contrast`)

From your measured contrast curve (remaining thickness against log dose, open-frame exposures),
read the two doses where its straight part meets the flat parts. The contrast γ says how sharply the
resist changes between these doses. CMTF (critical modulation transfer function) is the smallest contrast
between light and dark in the image that the resist can still print:

| | D0 (lower dose) | D100 (higher dose) |
| --- | --- | --- |
| positive resist | film starts to thin | film clears |
| negative resist | gel dose: film starts to remain | full thickness remains |

- **Formula:** γ = 1 / log10(D100/D0); CMTF = (D100 − D0)/(D100 + D0) = (10^(1/γ) − 1)/(10^(1/γ) + 1).
  The chart shows the ideal curve: positive t/t0 = 1 − γ·log10(D/D0), negative t/t0 = γ·log10(D/D0),
  clipped to 0…1.
- **Limits:** the real curve is rounded at both ends; γ belongs to the whole process (bakes,
  developer, time, substrate), not to the resist alone; CMTF is a first check only. Refused when
  D100 ≤ D0. Warnings for D100/D0 < 1.1 (very sensitive) and γ < 1 (low contrast).
- **Sources:** S. A. Campbell, *Fabrication Engineering at the Micro- and Nanoscale*, 3rd ed., Oxford
  University Press, 2008 (photoresists chapter); J. D. Plummer, M. D. Deal, P. B. Griffin, *Silicon
  VLSI Technology*, Prentice Hall, 2000 (lithography chapter).
- **Worked examples (hand calculation):** D0 = 10, D100 = 100 → γ = 1, CMTF = 90/110 = 0.81818.
  D0 = 10, D100 = 20 → γ = 1/log10 2 = 3.32193, CMTF = 1/3.

## Resist thickness from spin speed (`litho-spin-curve`)

Enter your own table of spin speed (rpm) and measured thickness (nm), at least three different
speeds. Optional: a target speed.

- **Formula:** t = k·ω^(−α), least squares of ln t = ln k − α·ln ω; R² of the log-log fit.
- **Limits:** an empirical fit for the same resist, dilution, spin time, acceleration, bake and
  substrate as the measurements; valid inside the measured speed range (warning when the target is
  outside); log-space least squares weight relative errors equally. Refused with fewer than three
  different speeds or a speed/thickness ≤ 0. Warnings for α ≤ 0, α outside 0.3…1.0, R² < 0.95 and
  only three speeds.
- **Why α is usually between 1/2 and 2/3:** while the wafer spins, resist flows outwards at a rate
  proportional to ω²·t³, and solvent evaporates at a rate e. The film stops thinning about when the two
  are equal, so t³ ∝ e/ω². A constant e gives t ∝ ω^(−2/3). If the faster air flow makes e grow like √ω,
  the result is t ∝ ω^(−1/2).
- **Sources:** D. Meyerhofer, "Characteristics of resist films produced by spinning", *J. Appl.
  Phys.* 49, 3993 (1978) (spin coating with an evaporating solvent); ordinary least squares.
- **Worked examples (hand calculation):** points on t = 48000·ω^(−0.5) (1600/1200, 2500/960,
  3600/800, 6400/600) give α = 0.5, k = 48000, R² = 1 and 685.714 nm at 4900 rpm. Points
  1000/1000, 2000/707.107, 4000/466.516 (thickness 1000·2^(−e), e = 0, 0.5, 1.1) give α = 0.55,
  k = 45187.4 nm·rpm^α, R² = 1 − 1.5/546 = 0.997253 and 552.841 nm at 3000 rpm.

## Smallest feature for contact and proximity printing (`litho-min-feature`)

- **Formula:** b_min = (3/2)·√(λ·(s + d/2)), the half-pitch of equal lines and spaces (smallest
  period 2·b_min = 3·√(λ·(s + d/2))); s = gap between mask and resist (0 = hard contact), d = resist
  thickness. Also gives the hard-contact value for the same resist.
- **Limits:** the standard Fresnel-diffraction estimate for shadow printing with a collimated
  source; not for projection steppers; needs a gap much larger than the wavelength (warning below
  ten wavelengths); hard contact over the whole field is an ideal (warning at s = 0); ignores resist
  contrast, flatness, source divergence and dose latitude. Warning when the result is below the
  wavelength.
- **Source:** M. J. Madou, *Fundamentals of Microfabrication: The Science of Miniaturization*, 2nd
  ed., CRC Press, 2002 (lithography chapter, shadow printing: 2·b_min = 3·√(λ(s + z/2)), z = resist
  thickness).
- **Worked examples (hand calculation):** 365 nm, s = 10 µm, d = 1 µm → 1.5·√(0.365 × 10.5) =
  2.93652 µm (hard contact 0.64080 µm). 436 nm, contact, d = 1.5 µm → 1.5·√(0.436 × 0.75) =
  0.85776 µm.

## E-beam proximity correction (`ebeam-proximity`)

Electrons that scatter back from the substrate also expose the neighbouring lines. Lines in a dense array
therefore get more energy than a single line at the same dose (proximity effect). This calculator finds a
dose factor for each line that evens this out.

A 1D line/space test pattern: N long lines of width w at pitch p, optionally with an isolated
reference line of the same width far away. Inputs α, β, η are your machine/resist/substrate values
in the **exp(−r²/α²)** convention (not exp(−r²/2σ²)).

- **Formula:** point spread function f(r) = 1/(π(1+η))·[exp(−r²/α²)/α² + η·exp(−r²/β²)/β²].
  Integrated along a long line and across its width:
  K(x) = [½(erf((x+w/2)/α) − erf((x−w/2)/α)) + η·½(erf((x+w/2)/β) − erf((x−w/2)/β))]/(1+η),
  and the energy at the centre of line i is E_i = Σ_j D_j·K(x_i − x_j).
  Target E_t (fixed): K(0), the isolated line at dose 1, when the isolated reference line is in the
  pattern; otherwise the mean centre energy of the uncorrected array.
  Self-consistent iteration from D = 1: D_i ← D_i·E_t/E_i until max|E_i − E_t|/E_t < tolerance,
  at most 200 iterations (otherwise refused with a plain message).
- **Outputs:** largest deviation before and after, iterations, smallest and largest dose factor of
  the array lines; a table of every line (position, energy before, dose factor, energy after) and
  charts of the energy before and after.
- **Limits:** lines much longer than β; energy at line centres only (edges, spaces and corners are
  not corrected); double-Gaussian PSF only; no development model; the isolated line does not
  interact. Refused when the pitch is smaller than the line width, when the line count is not a
  whole number, and when the iteration does not converge (for example a forward range α wide
  compared with the pitch, where no set of positive doses evens out the centres). Warnings when
  α ≥ β and when α exceeds half the space between lines (bridging risk).
- **A row of more than 301 lines:** all lines more than 3 β from both ends get the same dose. Calculate
  301 lines with an isolated reference line and take the dose of the middle line, number 151. This holds when
  the pitch is at least β / 50. Without the reference line the target is the mean of the whole row, so the
  dose factors change with its length.
- **Sources:** T. H. P. Chang, "Proximity effect in electron-beam lithography", *J. Vac. Sci.
  Technol.* 12, 1271 (1975) (double-Gaussian PSF); M. Parikh, "Corrections to proximity effects in
  electron beam lithography. I. Theory", *J. Appl. Phys.* 50, 4371 (1979) (self-consistent
  correction).
- **Worked examples (hand calculation):** α = 0.01 µm, β = 1 µm, η = 0.5, w = 0.1 µm, p = 0.5 µm.
  The forward terms are erf(5) = 1 on the line and 0 on its neighbours; the backscatter terms are
  erf(0.05) = 0.0563720, ½(erf(0.55) − erf(0.45)) = 0.0439208 and ½(erf(1.05) − erf(0.95)) =
  0.0207726 (series expansions), so K0 = 0.6854573, K1 = 0.0146403, K2 = 0.0069242.
  - Two lines with the isolated reference: deviation before K1/K0 = 2.13584 %; by symmetry one
    iteration gives D = K0/(K0 + K1) = 0.979088 for both lines.
  - Three lines, mean target: E_edge = 0.7070218, E_centre = 0.7147379, E_t = 0.7095938, deviation
    before 0.724927 %; the 2×2 system a(K0 + K2) + b·K1 = E_t, 2a·K1 + b·K0 = E_t gives edge
    a = 1.003877 and centre b = 0.992330.
- **Larger check:** the tests correct 51 lines (w = 0.2 µm, p = 0.4 µm, α = 0.05 µm, β = 10 µm,
  η = 0.7, about 29 % too much energy at the centre before correction) to within 0.1 %, recompute
  every line-centre energy independently from the returned doses, and check that the dense centre
  gets a lower dose than the edge lines.

## E-beam writing time (`ebeam-write-time`)

- **Formula:** t_beam = A·D/I (charge Q = A·D); total = t_beam + N_shots·t_settle. D in µC/cm², A in
  µm² or mm² (chosen), I in nA, settling in µs per shot.
- **Limits:** beam-on and settling only (no stage moves, stitching, height sensing, calibration);
  constant calibrated current. Settling time and shot count must be given together. Warnings for
  writes over one day and when settling dominates.
- **Source:** definition of the dose as charge per area, D = I·t/A (M. A. McCord, M. J. Rooks,
  "Electron beam lithography", in P. Rai-Choudhury (ed.), *Handbook of Microlithography,
  Micromachining and Microfabrication*, Vol. 1, SPIE Press, 1997).
- **Worked examples (hand calculation):** 1 mm² (0.01 cm²) at 300 µC/cm² and 1 nA: Q = 3 µC,
  3000 s, plus 10⁶ shots × 1 µs = 1 s, total 3001 s = 0.8336 h. 10⁴ µm² at 1000 µC/cm² and 0.1 nA:
  0.1 µC, 1000 s.

## E-beam dose test plan (`ebeam-dose-test`)

- **Formula:** geometric D_k = D_first·(D_last/D_first)^((k−1)/(N−1)); linear
  D_k = D_first + (k−1)·(D_last − D_first)/(N−1).
- **Limits:** a list of doses only; the right dose depends on the pattern (proximity effect). Refused
  when the two doses are equal or the field count is not whole. Warning when neighbouring fields
  differ by more than 25 %.
- **Source:** arithmetic and geometric sequences.
- **Worked examples (hand calculation):** 100 → 1600 µC/cm² in 5 geometric fields: factor 2. 200 →
  300 µC/cm² in 11 linear fields: step 10 µC/cm², largest relative step 5 %.

## Nanoimprint residual layer (`imprint-residual-layer`)

- **Derivation (volume conservation):** per unit stamp area the film holds h0 of resist. After
  imprinting, the cavities (area fraction f_c, depth h) hold f_c·h and a uniform residual layer h_r
  lies underneath, so h0 = h_r + f_c·h.
- **Formula:** h_r = h0 − f_c·h; film needed for a target residual layer h0 = h_r,target + f_c·h.
- **Limits:** incompressible resist, complete filling, no shrinkage, no resist lost at the stamp
  edge, rigid flat stamp and uniform pressure; f_c is the local cavity fraction, so compute dense
  and sparse regions separately. Refused when h0 < f_c·h (incomplete filling). Warnings for a zero
  residual layer, a residual layer thicker than the pattern height, and a stamp without a pattern
  (0 % or 100 % cavities).
- **Sources:** volume conservation (above); S. Y. Chou, P. R. Krauss, P. J. Renstrom, "Imprint
  lithography with 25-nanometer resolution", *Science* 272, 85 (1996) (the process).
- **Worked examples (hand calculation):** h0 = 200 nm, h = 100 nm, f_c = 50 % → h_r = 150 nm; 70 nm of
  film for a 20 nm residual layer. h0 = 120 nm, h = 150 nm, f_c = 60 % → h_r = 30 nm; 100 nm for
  10 nm.

## Etch plan (`etch-plan`)

- **Formula:** t_nom = t/R; the worst point (thickest film, slowest rate) clears after
  t·(1+u)/(R·(1−r)); total time t_total = that × (1 + m) with your extra margin m; over-etch =
  (t_total/t_nom − 1)·100 %. At the fastest point R_max = R·(1+r): mask used = R_max·t_total/S,
  remaining mask = mask − mask used, undercut per side = (lateral/vertical ratio)·R_max·t_total.
  Mask loss and undercut run through the whole time, over-etch included.
- **Limits:** constant rates (no loading, aspect-ratio or temperature effects); u and r are ± ranges
  across the wafer; the mask varies like the film; faceting and edge recession of the mask, and
  the loss of the layer underneath, are not computed; orientation-dependent etches need their own
  model. Refused when the mask is used up. Warnings when less than 20 % of the mask remains, for a
  lateral ratio above 1 and an over-etch above 100 %.
- **Sources:** Campbell, *Fabrication Engineering at the Micro- and Nanoscale*, 3rd ed., 2008
  (etching chapter); Plummer, Deal, Griffin, *Silicon VLSI Technology*, 2000 (etching chapter).
- **Worked examples (hand calculation):** 500 nm at 100 nm/min, ±5 % / ±5 %, margin 10 %, 1000 nm
  mask, S = 5, isotropic: 5 min nominal, 6.07895 min total (21.58 % over-etch), 127.658 nm of mask
  used, 872.342 nm left, 638.289 nm undercut. 2000 nm at 250 nm/min, uniform, no margin, 400 nm
  mask, S = 10, ratio 0.1: 8 min, 200 nm mask used, 200 nm left, 200 nm undercut.

## KOH etching of (100) silicon (`etch-koh-opening`)

- **Formula:** the {111} sidewalls meet the (100) surface at θ = arctan(√2) = 54.74° (cos θ = 1/√3),
  so W_bottom = W_mask − 2·d/tan θ = W_mask − √2·d, and the mask opening for a wanted bottom
  (membrane) width is W_mask = W_bottom + √2·d. The pit closes into a V-groove at
  d_V = W_mask·tan θ/2 = W_mask/√2.
- **Limits:** ideal {111} walls with zero {111} etch rate; mask edges along <110> (the primary
  flat); convex corners are undercut; mask undercut and erosion not included. Refused when the pit
  self-terminates before the wanted depth (the message gives the V-groove depth and the opening
  needed). Warnings at an exact V-groove and when the bottom is below 5 % of the opening.
- **Sources:** silicon crystal geometry; K. E. Petersen, "Silicon as a mechanical material", *Proc.
  IEEE* 70, 420 (1982); H. Seidel, L. Csepregi, A. Heuberger, H. Baumgärtel, "Anisotropic etching of
  crystalline silicon in alkaline solutions I", *J. Electrochem. Soc.* 137, 3612 (1990).
- **Worked examples (hand calculation):** 1000 µm opening, 380 µm deep → bottom 1000 − 537.401 =
  462.599 µm, V-groove depth 707.107 µm. A 200 µm membrane at 300 µm depth needs a
  200 + 424.264 = 624.264 µm opening.
