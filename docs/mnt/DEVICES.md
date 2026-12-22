# Semiconductor and nano device calculators

These calculators give a first estimate for diodes, transistors, solar cells, MOS capacitors and
nanowires. They use the formulas from device textbooks. Every number carries the label **formula**.

**What this is not:** a device simulation. The program does not solve the drift-diffusion or Poisson
equations on a grid, it adds no quantum corrections, and it does not pass device values into a circuit
simulation. A formula tells you roughly what to expect, so that you notice when a later simulation or
measurement is far off.

**Material values are inputs.** Nothing is filled in for any material. That covers nᵢ, relative
permittivity, band gap, electron affinity, mobilities, and diffusion coefficients and lengths.
Enter each value with its source. A missing input stops the calculation and is named.

**Constants:**

* q = 1.602176634e-19 C and k_B = 1.380649e-23 J/K, both exact in the SI since 2019.
* ε0 = 8.8541878128e-12 F/m, CODATA 2018.

The newer CODATA 2022 value, 8.8541878188e-12 F/m, is larger by 7 parts in 10¹⁰. That does not matter for
any result here.

**How it was checked.** Every known-answer example was calculated a second time by a separate script that
does not use the calculators, where possible in a different way: the transistor current by adding up the
charge along the channel, the solar cell from the condition for the maximum, the nanowire by integrating
the electric field. The unit tests are in `tests/daemon/test_mnt_devices.py`. None of this compares the
formulas with a real, measured device.

Common limits, unless a calculator says otherwise:

* non-degenerate (Boltzmann) statistics, full ionisation and uniform doping;
* abrupt junctions, low-level injection and one-dimensional geometry;
* no quantum confinement, no tunnelling, and no traps unless you enter them.

The pn junction, the diode and the MOS capacitor warn when the doping is below 100 × nᵢ (the carriers then no
longer come only from the doping) and from about 1e19 cm⁻³ (many semiconductors become *degenerate*: the simple
carrier statistics no longer fit).

| id | what it gives |
| --- | --- |
| `device-pn-junction` | Vbi, W, xn, xp, E_max, C_j; curves of W, C_j and 1/C² against reverse bias |
| `device-diode-current` | Js, I0, I(V) and the injection level; I–V curve, linear and log |
| `device-schottky` | φB from the Schottky–Mott rule, thermionic Js, J and I; I–V curve |
| `device-solar-cell` | Voc, maximum power point, FF and η; J–V and P–V curves |
| `device-mos-capacitor` | Cox, φF, VFB, VT, W_max, Q_d, C_min; high-frequency C–V curve |
| `device-mosfet` | Cox, k, VDS,sat, I_D, gm and gds; family of output curves |
| `device-bjt` | γ, α_T, α, β, and the gain limits β_γ and β_T |
| `device-finfet-width` | W_eff, the footprint, and W_eff per footprint |
| `device-nanowire-depletion` | depletion depth, core radius, G/G0 = (r_d/R)², critical radius, G |

## Abrupt pn junction (`device-pn-junction`)

**Formulas:**

* Vbi = (kT/q)·ln(Nₐ·N_d/nᵢ²)
* W = √(2εs(Vbi − V)/q · (Nₐ + N_d)/(Nₐ·N_d))
* xn = W·Nₐ/(Nₐ + N_d) and xp = W·N_d/(Nₐ + N_d)
* E_max = 2(Vbi − V)/W
* C_j = εs/W

**Limits:**

* The depletion approximation is used. Sze subtracts about 2kT/q from Vbi − V; that correction is
  **not** applied here.
* A forward bias at or above Vbi is refused.
* Breakdown is not modelled. Compare E_max with the critical field of your material.

**Sources:**

* S. M. Sze and K. K. Ng, *Physics of Semiconductor Devices*, 3rd ed., Wiley, 2007, chapter 2.
* B. G. Streetman and S. K. Banerjee, *Solid State Electronic Devices*, 7th ed., Pearson, 2015.

**Example:** Nₐ = 1e17 cm⁻³, N_d = 1e15 cm⁻³, nᵢ = 1e10 cm⁻³, εr = 11.7, 300 K, 0 V. The hand
calculation gives Vbi = 0.714317 V, W = 0.965903 µm, E_max = 14.7907 kV/cm and C_j = 10.7251 nF/cm².

## Ideal diode current (`device-diode-current`)

**Formulas:**

* J = Js·(exp(qV/kT) − 1)
* Js = q·nᵢ²·(D_p/(L_p·N_d) + D_n/(L_n·Nₐ))

**Limits:**

* Ideality factor 1, long-base diode and low-level injection. A warning appears when the injected
  minority density exceeds 0.1 × the doping.
* There is no generation or recombination current from the depletion region and no series
  resistance.

**Sources:**

* W. Shockley, *Bell System Technical Journal* 28, 435–489, 1949.
* Sze and Ng, chapter 2.

**Example:** checked by hand at 0.6 V. Js = 1.6181984e-11 A/cm² and J = 0.19435158 A/cm².

## Schottky barrier (`device-schottky`)

**Formulas:**

* n-type: qφB = φm − χ.
* p-type: qφB = E_g − (φm − χ). The band gap is then required.
* J = A**·T²·exp(−qφB/kT)·(exp(qV/kT) − 1)

**Limits:**

* **The Schottky–Mott rule ignores Fermi-level pinning.** Measured barriers on silicon, GaAs and
  similar semiconductors depend only weakly on the metal. Prefer a measured barrier where you have
  one.
* There is no image-force lowering, no tunnelling and no series resistance.
* A warning appears when the forward voltage reaches the barrier height. No barrier is left then, and the
  formula gives currents that no contact can carry.
* A barrier of 0 or below is refused; that contact is ohmic in this model.

**Sources:**

* Sze and Ng, chapter 3.
* E. H. Rhoderick and R. H. Williams, *Metal-Semiconductor Contacts*, 2nd ed., 1988.

## Solar cell (`device-solar-cell`)

**Formulas:**

* J(V) = Jsc − J0·(exp(qV/(n·kT)) − 1)
* Voc = (n·kT/q)·ln(Jsc/J0 + 1)

The maximum of P = V·J(V) is found by golden-section search on [0, Voc]. P is concave there, so the
search finds the only maximum. The curve is flat at the top, so V_mp and J_mp are good to about 8 digits
and P_max to more. The fill factor is
FF = Pmax/(Voc·Jsc) and the efficiency is η = Pmax/irradiance. A result above 100 % is refused.

**Example check:** this check does not use the search. At the maximum, (1 + v)·eᵛ = Jsc/J0 + 1 with
v = qV/(n·kT). Iterating that by hand for Jsc = 35 mA/cm², J0 = 1e-12 A/cm², n = 1 and 300 K gives:

* Voc = 0.62765 V
* V_mp = 0.54753 V
* FF = 0.83302
* η = 18.300 % at 100 mW/cm²

The tests also compare FF with Green's empirical expression.

**Limits:** one diode; no series or shunt resistance.

**Sources:**

* M. A. Green, *Solar Cells: Operating Principles, Technology and System Applications*, 1982.
* Sze and Ng, chapter 13.
* For golden-section search: J. Kiefer, *Proc. Amer. Math. Soc.* 4, 1953.

## MOS capacitor (`device-mos-capacitor`)

**Formulas:**

* Cox = εox/tox
* φF = ±(kT/q)·ln(N/nᵢ)
* VFB = φms − Qox/Cox
* p-type: VT = VFB + 2φF + √(2εs·q·Nₐ·2φF)/Cox. For n-type the signs are mirrored.
* W_max = √(2εs·2|φF|/(qN))
* C_min = 1/(1/Cox + W_max/εs)

**C–V curve (high frequency):** accumulation gives Cox. Depletion gives
C/Cox = 1/√(1 + 2Cox²·|VG − VFB|/(q·εs·N)). Inversion gives C_min.

**Limits:**

* The depletion approximation overestimates C near flat band: the Debye-length term is missing.
* There are no interface traps, no gate depletion, no quantum effects and no tunnelling.
* A warning appears for an insulator thinner than about 2 nm.

**Sources:**

* Sze and Ng, chapter 4.
* E. H. Nicollian and J. R. Brews, *MOS Physics and Technology*, Wiley, 1982.

**Example:** p-type 1e17 cm⁻³, 10 nm, εox = 3.9, φms = −1.0 V, Qox/q = 1e10 cm⁻². The hand
calculation gives:

* Cox = 345.31 nF/cm²
* VFB = −1.00464 V
* VT = 0.31039 V
* W_max = 103.81 nm
* C_min = 77.418 nF/cm²

## Long-channel MOSFET (`device-mosfet`)

**Formula:** the square law, with (1 + λ·VDS) in both regions (as in SPICE level 1), so the current
is continuous at VDS,sat.

**Limits:**

* There is no velocity saturation, no current below the threshold, no body effect, and no change of the
  threshold by the drain voltage (DIBL).
* A warning appears below a channel length of 1 µm, and when VGS is less than 0.1 V above VT. Both are
  rules of thumb.
* p-channel devices are entered as magnitudes.

**Sources:**

* Sze and Ng, chapter 6.
* H. Shichman and D. A. Hodges, *IEEE J. Solid-State Circuits* 3, 1968.

## Bipolar transistor current gain (`device-bjt`)

**Formulas:**

* γ = 1/(1 + D_E·N_B·W_B/(D_B·N_E·L_E))
* α_T = 1/cosh(W_B/L_B)
* β = α/(1 − α)

This is the narrow-base, long-emitter form. For a short emitter, enter the emitter's neutral width
instead of L_E. A base more than 50 times wider than L_B is refused: no carrier would reach the
collector. Usually a width in nm was entered as µm.

**Limits:**

* There is no band-gap narrowing; a warning appears from an emitter doping of 1e19 cm⁻³.
* There is no recombination in the depletion region, no Kirk effect and no Early effect.

**Source:** Sze and Ng, chapter 5. **Example:** a hand calculation gives β = 399.71.

## FinFET width (`device-finfet-width`)

**Formulas:**

* tri-gate: W_eff = n_fins·(2·H_fin + W_fin)
* double-gate: W_eff = n_fins·2·H_fin

The calculator divides W_eff by the footprint n_fins·pitch. That ratio equals the drive per
footprint only if side walls and top carry the same current per unit width.

**Sources:**

* Hisamoto et al., *IEEE Trans. Electron Devices* 47, 2000.
* J.-P. Colinge (ed.), *FinFETs and Other Multi-Gate Transistors*, Springer, 2008.

## Nanowire surface depletion (`device-nanowire-depletion`)

**Derivation:** start from Poisson's equation in a cylinder. The shell r_d < r < R is depleted. The
field is zero at r_d.

1. (1/r)·d/dr(r·dφ/dr) = −qN/εs.
2. Integrating gives the band bending φs = qN/(4εs)·(R² − r_d² + 2r_d²·ln(r_d/R)).
3. With a = (r_d/R)², this becomes φs/φ_pinch = 1 − a + a·ln a, where φ_pinch = qNR²/(4εs).

**Solution:** bisection on a ∈ [0, 1] solves for a, stopping at a width of 1e-15. Then:

* the conductance ratio is G/G0 = a;
* the critical radius is R_c = √(4εs·φs/(qN)), and the wire is fully depleted for R ≤ R_c;
* the conductance is G = qµN·π·r_d²/L, if you enter the mobility and the length.

A test puts the calculated r_d back into Poisson's equation, integrates the field numerically from r_d to
R, and gets φs again.

**Limits:**

* φs is an assumed input, set by the surface states.
* The depletion approximation needs φs ≫ kT/q and a core several Debye lengths wide. Warnings appear
  if you enter T.
* The diameter should be at least about 10 nm; below that, quantum confinement is not included.

**Examples:**

* With φs = (1 − 2/e)·φ_pinch, the exact answer is a = 1/e.
* With φs = 0.5 V, a = 0.17656, solved by Newton's method by hand.

## What would make these numbers better

* A device simulation of the pn junction and the MOS capacitor, compared with these formulas.
* Measured devices, compared with these formulas.
* Quantum effects for very thin wires, fins and insulators.
