# Moving parts (MEMS) calculators

MEMS are small mechanical parts made with chip technology: beams, membranes and plates that bend,
vibrate or move when a voltage, a pressure or an acceleration acts on them. These calculators answer
first questions about them. How far does it bend? At which frequency does it vibrate? At which voltage
does it snap down? How much does the air brake it? Which signal comes out?

Each calculator shows its formula, the limits inside which the formula holds, and its sources. When your
numbers come near a limit, the answer carries a warning in plain words. A warning does not mean that you
made a mistake: it says in which direction the real part will differ from the number.

The numbers are labelled **formula**. Only the beam finite elements are labelled **simulated**, because a
numerical method computes them; the closed-form values they are compared with say **formula**. Neither label means that anything was measured.

Missing inputs stop the calculation and are named. Material values are never built in: you enter Young's
modulus, Poisson ratio, density, piezoresistive coefficients and gas viscosity from your own material
data. The only built-in numbers are physical constants and the coefficients of the cited formulas:

* electric constant ε0 = 8.8541878128e-12 F/m (CODATA 2018);
* standard gravity g_n = 9.80665 m/s² (exact by definition);
* beam eigenvalues λ, the numbers that belong to the vibration shapes. They are not typed in: they are
  computed as roots of cos λ cosh λ = -1 (cantilever: 1.8751, 4.6941, 7.8548) and cos λ cosh λ = 1
  (bridge: 4.7300, 7.8532, 10.9956);
* the mean free path of air at normal pressure, 0.067 µm, used only for a warning about narrow gaps.

**How it was checked.** Every known-answer example was calculated a second time by a separate script that
does not use the calculators, where possible in a different way (for example by integrating the bending
moment instead of using the finished formula). The same script compared the electrostatic, damping,
bridge and accelerometer calculators with it at random inputs. The unit tests are in
`tests/daemon/test_mnt_mems.py`. None of this compares the formulas with a real, measured device.

## Words used here

| Word | Meaning |
|---|---|
| Cantilever | A beam held at one end, like a diving board |
| Bridge | A beam held at both ends |
| Membrane | A thin plate held all around its edge |
| Young's modulus E | How stiff a material is: the stress needed to stretch it |
| Poisson ratio ν | How much a material gets narrower when it is stretched |
| Stress σ | Force per area inside the material; too much of it breaks the part |
| Spring constant k | Force needed per distance moved |
| Natural frequency | The frequency at which a part vibrates by itself after a push |
| Quality factor Q | How long it keeps vibrating: a high Q means little damping |
| Permittivity ε | How well the material in a gap stores electric field; εr = 1 for vacuum |

Units: lengths in µm, Young's modulus in GPa, stress in MPa, pressure in kPa (ambient pressure in mbar),
force in µN, mass in ng or µg, frequency in kHz, capacitance in fF.

## Beams

### Cantilever: bending under a load (`mems-cantilever-static`)

I = w t³/12, where t is the dimension in the bending direction (swap w and t for in-plane bending).

* Force F at the free end: δ = F L³/(3 E I), largest stress σ = 6 F L/(w t²) at the clamp.
* Uniform load of total force F: δ = F L³/(8 E I), σ = 3 F L/(w t²).
* Spring constant at the tip: k = 3 E I/L³.

Limits: slender beam (L/t above about 10), deflection below about 10 % of L, rigid clamp (anchors and
undercut make it softer), no residual stress. A beam wider than 5 t is stiffer by up to 1/(1 − ν²). The
app warns when the beam is too short, too wide or bends too far. It cannot know your anchors or your
residual stress, so it does not warn about those.

Sources: Young and Budynas, *Roark's Formulas for Stress and Strain*, 7th ed., McGraw-Hill, 2002;
Senturia, *Microsystem Design*, Kluwer, 2001.

### Cantilever: natural frequencies (`mems-cantilever-resonance`)

f_n = λn²/(2π L²) · √(E I/(ρ A)) = λn² t/(2π L²) · √(E/(12 ρ)), for the first three modes. The width
cancels out. Also gives k, the mass, and the effective mass m_eff = k/(2π f1)². This is the mass of the
spring–mass model that has the same k and f1. The chart shows the three mode shapes.

Limits: Euler–Bernoulli beam (higher modes need a more slender beam), rigid clamp, vacuum (air lowers
the frequencies a little and damps them), no residual stress.

Sources: Blevins, *Formulas for Natural Frequency and Mode Shape*, Van Nostrand Reinhold, 1979; Senturia
2001.

### Bridge, fixed at both ends (`mems-bridge`)

Force F at the centre: δ = F L³/(192 E I), k = 192 E I/L³, σ = 3 F L/(4 w t²). Natural frequencies use
λ = 4.7300, 7.8532 and 10.9956. Euler buckling stress σ_cr = π² E t²/(3 L²): a compressive residual stress
above this value buckles the bridge.

Limits: as for the cantilever. In addition, above a centre deflection of about 0.2 t the beam axis stretches
and the bridge becomes stiffer than the linear result. Residual stress is not included: tensile stress raises
the stiffness and the frequencies, and compressive stress lowers them.

Sources: Roark (2002), Blevins (1979).

### Beam finite elements and mesh check (`mems-beam-fem`)

This calculator solves the same cantilever or bridge numerically, in plain Python with no extra programs:

* the beam is cut into equal pieces (elements). Each piece bends as a cubic curve, and the pieces join
  without a step or a kink (Hermite elements with deflection and slope at every joint);
* the standard element stiffness matrix and the consistent mass matrix (Cook, Malkus, Plesha and Witt,
  *Concepts and Applications of Finite Element Analysis*, 4th ed., Wiley, 2002);
* static deflection from a Cholesky factorisation. The matrices are stored dense, and the loops skip
  entries outside the measured bandwidth;
* f1 from K φ = ω² M φ by inverse iteration with the Rayleigh quotient. The iteration stops when the
  normalised mode shape changes by less than 1e-10. The relative residual ‖Kφ − ω²Mφ‖/‖Kφ‖ is reported
  and is expected below 1e-6.

The problem is solved in dimensionless form (L = EI = ρA = 1) and then scaled. This keeps deflection and
slope entries on a similar scale in the matrix.

Output: the deflection and f1, the closed-form values, and the relative difference in per cent. The **mesh
check** repeats the calculation with 2, 4, 8, 16 and 32 elements and draws the f1 difference against the
number of elements. With the consistent mass matrix, f1 is never below the exact value and comes closer at
every refinement: each doubling of the number of elements makes the difference about 16 times smaller. An
answer that settles like this can be trusted as a solution of the equation. For a point force at a node,
Hermite elements give the exact deflection, so the deflection difference is only rounding.

Limits: up to 100 elements. A bridge needs an even number of elements so that a node sits at the centre.
The beam theory is the same as in the closed forms, so the finite elements check the arithmetic and the
method, not the beam theory itself.

How it was checked:

* static deflection equals the closed form to 1e-9 for meshes of 1 to 8 elements, and to 1e-8 at 32;
* a one-element cantilever by hand: 35μ² − 102μ + 3 = 0, so ω̂² = 6(102 − √9984) = 12.4802. This gives
  f1 0.475 % above the exact value (the classic 3.533 against 3.516);
* a two-element bridge by hand: ω̂² = 192·420/156 = 516.92, so f1 is 1.62 % above the exact value;
* the f1 difference falls strictly from 2 to 32 elements and is below 0.1 % at 32;
* the inverse iteration converges with a residual below 1e-6 up to 100 elements.

## Membranes (clamped plates)

D = E t³/(12(1 − ν²)) is the flexural rigidity.

### Square membrane (`mems-membrane-square`)

Side a, clamped on all four edges, uniform pressure p:

* centre deflection w0 = 0.00126 p a⁴/D;
* moment at the middle of each edge M = −0.0513 p a². The surface stress there, normal to the edge, is
  σ = 6·0.0513 p a²/t² = 0.3078 p a²/t². This is the largest stress in the plate;
* stress along the edge at the same point: ν σ, because the clamped edge cannot bend along itself.
  Piezoresistors usually sit at this point (see the bridge calculator below).

Source: Timoshenko and Woinowsky-Krieger, *Theory of Plates and Shells*, 2nd ed., McGraw-Hill, 1959
(rectangular plate with all edges built in, b/a = 1). The coefficients have three significant digits,
which is about 0.4 %. Solving the plate equation again for this check gave 0.0012653 and 0.05134.

### Circular membrane (`mems-membrane-circular`)

Radius a (half the diameter): w(r) = p (a² − r²)²/(64 D), so w0 = p a⁴/(64 D). Radial stress at the edge
σ = 3 p a²/(4 t²); stress at the centre σ = 3(1 + ν) p a²/(8 t²). Source: Timoshenko and
Woinowsky-Krieger (1959).

Limits for both: thin plate (side or diameter above about 10 t) and small deflection. Above w0 ≈ 0.3 t the
membrane stretches and linear theory underestimates the stiffness; the app warns. The formulas assume an
isotropic material, so for silicon use an effective E and ν for your orientation. They also assume no
residual stress: a tensile nitride membrane behaves like a stretched membrane, not a plate.

## Electrostatic actuation and readout

ε = εr ε0. Enter εr = 1 for vacuum. Dry air at normal pressure is about 1.0006.

### Pull-in (`mems-pull-in`)

A plate on a spring k at gap g0 over an electrode of area A. It is stable only up to x = g0/3. The
pull-in voltage is V_pi = √(8 k g0³/(27 ε A)). The capacitance at rest is C0 = ε A/g0 and rises to 1.5 C0
at pull-in. Below V_pi, the position at an applied voltage solves x (g0 − x)² = ε A V²/(2k), which the app
solves by bisection. The chart shows the stable position against voltage. Limits: rigid parallel plate,
linear spring, DC voltage, no fringing fields (the app warns when the plate is less than 10 gaps wide),
no dielectric charging. Sources: Nathanson et al., IEEE Trans. Electron Devices 14 (1967) 117–133;
Senturia (2001).

Example by hand: k = 1 N/m, g0 = 2 µm, A = 100 µm × 100 µm, vacuum gives V_pi = 5.174 V and
C0 = 44.27 fF.

### Comb drive (`mems-comb-drive`)

**Counting convention:** n is the number of overlapping finger *gaps*. A moving finger between two fixed
fingers forms 2 gaps. Each gap has C = ε t x/g, so dC/dx = n ε t/g and F = ½ V² dC/dx = n ε t V²/(2g).
For N moving fingers, each between two fixed fingers, n = 2N and F = N ε t V²/g. With an optional overlap
the app also gives the capacitance; with an optional spring constant it gives the displacement F/k.
Limits: fringing fields neglected (thickness and overlap several gaps; the app warns). The sideways
instability of the fingers is not checked. Sources: Tang, Nguyen and Howe, Sensors and Actuators 20 (1989)
25–32; Senturia (2001).

### Capacitive readout (`mems-capacitive-readout`)

C = ε A/g. For a gap-closing displacement x, the exact change is ΔC = ε A/(g − x) − ε A/g. The sensitivity
at rest is dC/dx = ε A/g², and the nonlinearity of a single gap (how far the true curve is from the straight
line) is x/(g − x). For a differential pair (one gap closes, one opens): C₊ − C₋ = 2 ε A x/(g² − x²). A
displacement as large as the gap is refused.

### Accelerometer (`mems-accelerometer`)

x = m a/k (a entered in g), f0 = √(k/m)/(2π). The optional capacitive readout (gap, area and εr, entered
together) gives the single-gap and differential ΔC. A displacement that reaches the gap is refused. The
electrostatic force of the readout voltage is not included.

## Gas damping

### Squeeze film (`mems-squeeze-film`)

A rigid rectangular plate (shorter side w, longer side L) moves towards a fixed surface at gap g through a
gas of viscosity μ:

* long plate (L ≫ w): b = μ L w³/g³, from the pressure profile p(y) = 6 μ v (w²/4 − y²)/g³;
* finite plate: b = μ L w³/g³ · β(w/L) with β(η) = 1 − (192/π⁵) η Σ_{n odd} tanh(nπ/(2η))/n⁵.

The pressure obeys the same equation as Prandtl's torsion stress function, so β is the torsion series of a
rectangular bar (Timoshenko and Goodier, *Theory of Elasticity*, 3rd ed., 1970). β → 1 for a long plate,
and β = 0.4217 for a square, which is 3 × the torsion constant 0.1406 of a square bar.

Optional inputs: the frequency and ambient pressure give the squeeze number σ = 12 μ ω w²/(p_a g²); the
spring constant and mass give Q = √(k m)/b and the damping ratio ζ = b/(2√(k m)).

Limits: the gas must have time to flow out, so the squeeze number must be well below 1. Above 1 the gas is
compressed and also acts as a spring; the app warns. Plates with holes are not covered.

**Narrow gaps and low pressure.** The formula treats the gas as a fluid. That fails when the gap is not much
larger than the mean free path, the distance a molecule flies before it hits another one: about 0.067 µm in
air at normal pressure, and longer at lower pressure. The gas then slips along the walls and brakes less.
The app warns when this changes the damping by more than 10 %. It estimates the effect for air with Veijola's
effective viscosity μ/(1 + 9.638 Kn^1.159), where Kn is the mean free path divided by the gap, and names the
viscosity to enter instead. Example: a 2 µm gap in air at normal pressure has Kn = 0.034, and the real
damping is about 84 % of the simple result. At 1 mbar it is below 1 %.

Sources: Bao, *Analysis and Design Principles of MEMS Devices*, Elsevier, 2005; Senturia (2001); Veijola,
Kuisma, Lahdenperä and Ryhänen, Sensors and Actuators A 48 (1995) 239–248 (effective viscosity).

## Piezoresistive pressure sensor

### Full bridge (`mems-piezoresistive-bridge`)

ΔR/R = π_l σ_l + π_t σ_t. The four resistors sit at the middles of the membrane edges:

* pair A, current normal to its edge: a = π_l σ_n + π_t σ_par;
* pair B, current along its edge: b = π_l σ_par + π_t σ_n.

A and B sit in alternate arms of the bridge, and all four have the same resistance at rest. The output is
Vout/Vs = (a − b)/(2 + a + b), exact for this bridge and about (a − b)/2 for small changes. If you enter
the pressure at which the stresses occur, the app gives the sensitivity in mV/V per kPa. For a clamped
square membrane the stresses come from `mems-membrane-square`: σ_n = 0.3078 p a²/t² and σ_par = ν σ_n.

The π coefficients are inputs. For lightly doped p-type silicon (7.8 Ω·cm) with current along <110> on a
(100) wafer, Smith (Phys. Rev. 94 (1954) 42–49) gives π11 = 6.6, π12 = −1.1 and π44 = 138.1 (in 1e-11 /Pa).
Then π_l = (π11 + π12 + π44)/2 = 71.8 and π_t = (π11 + π12 − π44)/2 = −66.3. The coefficients fall with
doping and temperature (Kanda, IEEE Trans. Electron Devices 29 (1982) 64–70), so take them from your own
material data.

Limits: constant π (small changes; the app warns above 5 %), resistors small compared with the stress
gradient, equal resistances and temperatures, no offset.

## What is not covered yet

* Residual stress in beams and membranes is only mentioned as a limit, not calculated.
* Snap-down of a bending beam, plates with holes, and the sideways instability of comb fingers.
* A comparison of these formulas with a full 3D simulation or with a measured part.
