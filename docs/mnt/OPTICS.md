# Light and thin-film optics calculators

These calculators answer first questions about light in thin layers and small waveguides. How much does
a coated surface reflect? How many light patterns (modes) does a waveguide carry? At which wavelength
does a ring resonate? They use formulas or small numerical solutions written here, in plain Python.
Every number carries the label **formula**: it is not a simulation of the light field and not a
measurement.

**Material values are inputs.** That covers refractive indices n, extinction coefficients k (how
strongly a material absorbs), and the effective and group indices from a mode solver (a program that
calculates the light pattern in a waveguide). Nothing is filled in. Except in the ring calculator, each
index is taken as constant at the wavelength or range you enter.

**How it was checked.** Every known-answer example was calculated a second time by a separate script that
does not use the calculators, and in a different way: the film stack by adding up the reflections at
each surface, the slab by integrating the wave equation step by step, the ring by adding up the light
of every round trip. The unit tests are in `tests/daemon/test_mnt_optics.py`. None of this compares the
formulas with a real, measured sample.

**Not included:**

* light that falls onto a film stack at an angle;
* TM modes (magnetic field parallel to the layers);
* channel and rib waveguides, which need a mode solver;
* how much light a grating couples, which needs a field simulation;
* photonic layout and the design rules of a foundry.

| id | what it gives |
| --- | --- |
| `optics-film-stack` | R, T and A at a wavelength, plus the lowest and highest R in a sweep; curves of R, T and A against λ |
| `optics-quarter-wave` | ideal index and thickness, the residual R with an available material; R curves |
| `optics-slab-waveguide` | V, the number of TE modes, n_eff of TE0 and TE1, the single-mode thickness, a table of modes; n_eff against thickness |
| `optics-ring-resonator` | λ_res, FSR, FWHM, finesse, Q_L, Q_i, T_min and extinction; transmission around one resonance |
| `optics-grating-coupler` | emission angle or period, and the angle in air; angle against period |
| `optics-directional-coupler` | L_c, the 3 dB length, and the cross and bar powers; power against length |

## Thin-film stack (`optics-film-stack`)

The first row of *Layers* is the film that the light meets first. A process lists its films the other way round, the
first film on the wafer first. *Take my films* fills the table from the saved process of the project, turned the right
way: the films on the front of the wafer after the last step, in the middle of the cut. It fills in how thick they are.
The names stand below the buttons, and n and k stay empty for you, as they depend on the wavelength and on your film.
The table from before comes back with *Bring back my numbers*, also while you fill in n and k.

This is the characteristic-matrix method at normal incidence, following Born & Wolf, *Principles of
Optics*, 7th ed., 1999, section 1.6, and H. A. Macleod, *Thin-Film Optical Filters*, 4th ed., 2010,
chapter 2.

**Convention:**

* The complex index is N = n − i·k, with time factor exp(+iωt).
* δ = 2π·N·d/λ.
* M = [[cos δ, i·sin δ/N], [i·N·sin δ, cos δ]].
* The first table row is the layer next to the incident medium.

**Formulas:**

* [B, C]ᵀ = M_1⋯M_q·[1, N_s]ᵀ
* R = |(n0·B − C)/(n0·B + C)|²
* T = 4·n0·Re(N_s)/|n0·B + C|²
* A = 1 − R − T

[B, C] is rescaled after each layer, so thick metal layers do not overflow. A layer with
2π·k·d/λ > 300 is refused as opaque. When no layer absorbs (all k = 0), A is exactly 0. The table takes
at most 1000 layers.

**Limits:**

* The layers are flat and even, and all reflections interfere perfectly (full coherence). A warning
  appears for a layer above 10 µm: in real measurements its fringes often average out.
* Thick stacks have closely spaced fringes, about λ²/(2·Σn·d) apart. A warning appears when the sweep
  has fewer than two points per fringe, because the curve would then be wrong.
* The substrate is semi-infinite: there is no back-surface reflection, and T is the power that
  enters the substrate.
* The incident medium must be transparent.

**Checks:**

| Case | Check | Kind |
| --- | --- | --- |
| Bare substrate | R = ((n0 − ns)/(n0 + ns))² | Example and test |
| Absorbing substrate N = 2 − 3i | R = 10/18 and T = 8/18 | Test |
| Quarter-wave layer n1 = √(n0·ns) | R = 0 at the design wavelength | Example and test |
| Half-wave layer | It is absent: same R and T as the bare substrate | Test |
| Lossless stack | R + T = 1 | Test |
| Index-matched absorbing layer | T ≈ exp(−4πkd/λ) | Test |
| Bragg mirror (HL)^N | Analytic peak reflectance, below | Example and test |

The index-matched absorbing layer catches a wrong sign of k, which would give gain.

**Bragg mirror:** H is next to the incident medium and L is next to the substrate. Each layer is
λ0/4 thick.

1. A quarter-wave layer of index n turns an admittance Y into n²/Y.
2. Starting at the substrate, the stack therefore gives Y = (n_H/n_L)^(2N)·n_s.
3. So R = [(n0·n_L^(2N) − n_s·n_H^(2N))/(n0·n_L^(2N) + n_s·n_H^(2N))]².

For N = 4, n_H = 2.3, n_L = 1.38, n_s = 1.52 and λ0 = 690 nm, the result is R = 0.95676046.

## Quarter-wave AR coating (`optics-quarter-wave`)

**Formulas:**

* n_ideal = √(n0·n_s)
* d = λ0/(4n)
* With an available index n_c: R(λ0) = ((n0·n_s − n_c²)/(n0·n_s + n_c²))²

**Example:** glass with n_s = 1.52 at 550 nm and n_c = 1.38. Then n_ideal = 1.23288,
d = 99.638 nm and R = 1.260 %; the bare glass reflects 4.258 %.

A warning appears when the coating you have reflects more than the bare surface. A single layer helps
only if its index lies between n0 and n_s.

**Source:** Macleod (antireflection coatings).

## Slab waveguide, TE (`optics-slab-waveguide`)

**Dispersion equation:** k0·d·κ = m·π + atan(γ_s/κ) + atan(γ_c/κ), with κ = √(n_core² − n_eff²) and
γ = √(n_eff² − n_clad²).

The left side minus the right side falls strictly as n_eff rises, so each mode has exactly one solution
between the higher cladding index and n_core. It is found by halving the interval again and again
(bisection) down to a width of 1e-14 in n_eff. The error left in the equation is reported as the
residual. A warning appears when a mode is barely guided: n_eff is then so close to the cladding index
(within 1e-11) that the printed digits are only rounding noise.

**V number:** V = (π·d/λ)·√(n_core² − n_s²). This is the **half-thickness definition**, with n_s the
higher cladding index.

* Symmetric slab: mode m is guided for V > m·π/2. The slab is single mode for V < π/2. TE0 has no
  cut-off.
* Asymmetric slab: mode m is guided for 2V > m·π + atan(√a), with a = (n_s² − n_c²)/(n_core² − n_s²).
  So TE0 has a cut-off thickness.

**Example:** this example is exact by construction. Take n_core = 1.5, n_clad = 1.0, λ = 1000 nm and
d = λ/√10. Then V = π√2/4 and u = w = π/4. That gives b = 1/2 and
n_eff = √((1.5² + 1²)/2) = 1.2747549.

**Tests:**

* The cut-off at V = π/2.
* TE0 exists for thin symmetric slabs.
* A slab with V = 5 has four modes, each with a residual below 1e-9.
* The symmetric even-mode relation u·tan u = w holds.
* The asymmetric TE0 cut-off is at the stated thickness.

**Sources:**

* K. Okamoto, *Fundamentals of Optical Waveguides*, 2nd ed., 2006, chapter 2.
* H. Kogelnik in T. Tamir (ed.), *Integrated Optics*, Springer, 1975.

## Ring resonator, all-pass (`optics-ring-resonator`)

**Formulas:**

* The round-trip amplitude is a = 10^(−α_dB·L/20) and r = √(1 − κ²).
* T = (a² − 2ra·cos φ + r²)/(1 − 2ar·cos φ + (ra)²)
* The order of the resonance, the number of wavelengths in one round trip, is m = n_eff·L/λ0, rounded.
* λ_res = n_g·L/(m + (n_g − n_eff)·L/λ0)
* FSR = λ²/(n_g·L)
* FWHM = (1 − ra)·λ²/(π·n_g·L·√(ra))
* F = π√(ra)/(1 − ra)
* Q_L = λ/FWHM
* Q_i = 2π·n_g/(λ·α)
* T_min = (r − a)²/(1 − ra)²

**Why n_g appears in λ_res:** n_eff changes with the wavelength, and n_g = n_eff − λ·dn_eff/dλ describes
this change. Close to λ0 that gives n_eff(λ) = n_g + (n_eff − n_g)·λ/λ0. Putting it into the resonance
condition n_eff(λ)·L = m·λ gives the formula above. The short form λ_res = n_eff·L/m is right only when
n_g = n_eff; with it, the "closest" resonance could be the wrong one.

**Example:** L = 100 µm, n_eff = 2.4, n_g = 4.2 and λ0 = 1550 nm give m = 155 and λ_res = 1549.078 nm, with
FSR = 5.713 nm.

The curve uses φ(λ) ≈ 2πm − 2π·n_g·L·(λ − λ_res)/λ_res². Its period therefore equals the FSR given. It
shows one FSR around the dip. For a very sharp resonance it shows only 60 widths (FWHM) on each side;
otherwise the dip would fall between two points.

**Limits:**

* The resonance position is sensitive. An error of 0.001 in n_eff moves it by about 0.4 nm at 1550 nm
  (n_g = 4). Real rings are measured and then tuned.
* The width formulas are the high-finesse approximation. A warning appears below a finesse of 10. Below
  π/2 the dip never rises to half its depth, so no width and no Q_L are given.
* A ring in which no light comes back after one round trip (κ² = 1, or an extreme loss) is refused.
* There is no back-scattering.

**Tests:**

* The resonance given is never further than half an FSR from the wavelength entered.
* Critical coupling (r = a) gives T_min = 0.
* For weak coupling, Q_L tends to Q_i.

**Sources:**

* W. Bogaerts et al., *Laser & Photonics Reviews* 6(1), 47–73, 2012.
* A. Yariv, *Electronics Letters* 36(4), 2000.

## Grating coupler (`optics-grating-coupler`)

**Formulas:**

* The first-order grating equation is n_clad·sin θ = n_eff − λ/Λ. θ is measured from the normal and
  is positive in the direction of the guided wave.
* Solved for the period: Λ = λ/(n_eff − n_clad·sin θ).

*Solve for* decides which of the two fields counts, period or angle. The other one is switched off, and its number
stays for later.

The calculator warns:

* when the second order also radiates;
* when the beam is within 3° of vertical. There, second-order back-reflection is strong.

Only phase matching is computed. Coupling strength and fibre overlap need a simulation.

**Source:** D. Taillaert et al., *Japanese Journal of Applied Physics* 45(8A), 6071–6077, 2006.

## Directional coupler (`optics-directional-coupler`)

**Formulas:**

* L_c = λ/(2·(n_even − n_odd)), the length for full transfer
* P_cross = sin²(π·L/(2·L_c))
* The 3 dB length is L_c/2.

**Limits:**

* The guides are identical and lossless.
* The coupling in the bends is not included.
* Above 20 coupling lengths a warning appears: the light crosses many times, so a tiny error in
  n_even − n_odd changes the result completely. The curve then shows the first 20 coupling lengths.

**Sources:**

* Okamoto.
* A. Yariv and P. Yeh, *Photonics*, 6th ed., 2007.
