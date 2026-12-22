# Pressure Sensor Lab: guide

**Path:** MEMS · Intermediate. **Goal:** Follow one sensor from the bare wafer to the
evaluated measurement, with the same numbers all the way.

## Before you start

- You need your own copy of this sample (File → Examples). Opening the masks in KLayout
  needs the Linux tools of NanoMuck; everything else works without them, also the program's own layout viewer.
- How it works: pressure bends a membrane of 1000 µm x 1000 µm x 20 µm. At the middle of its edges the
  silicon is stretched most. There sit four resistors of doped silicon. Stress changes their
  resistance: two go up, two go down. Connected as a bridge, they give a voltage.
- KOH (potassium hydroxide) etches silicon fast in one direction and almost not along the
  slanted crystal faces. So the hole from the back gets walls of 54.74°.
- Which numbers are real? The stiffness of silicon (169 GPa, Hopcroft 2010) and the stress
  coefficients of the resistors (71.8 and −66.3, Smith 1954) have a source. The doping, the film
  thicknesses, the KOH etch rate, the mask rules and the lab are **teaching values**. The measurements are
  **example data made for this lesson**.

## File map

- [mnt/process.json](mnt/process.json): the process, one entry for each step
- [mnt/masks.json](mnt/masks.json): five masks with the sensor, pads, wires and alignment marks
- [mnt/lab.json](mnt/lab.json): the machines of a made-up example lab
- [mnt/data/sheet-resistance.csv](mnt/data/sheet-resistance.csv): current and voltage of a four-point probe
- [mnt/data/aluminium-step.csv](mnt/data/aluminium-step.csv): height profile across a metal line
- [mnt/data/membrane-thickness-uncertainty.csv](mnt/data/membrane-thickness-uncertainty.csv): what makes the membrane thickness uncertain
- [README.md](README.md): what this sample is

## Step-by-step workflow

Search (Ctrl+Shift+P) for **Microfabrication process** and open the tab **04 · MNT workbench**.
All steps below happen there. Type the numbers as written. *Calculate* shows the results.

To use a file in a calculator: open it in the Explorer, select everything (Ctrl+A), copy it
(Ctrl+C), then paste it into the field. The heading line may stay. The Explorer is behind the
window, so copy first, then open the window and tab **04** again.

### 1. See the chip grow

Press **Process**. The picture shows the wafer cut through the left and the right resistor, after the
last step. Click *Bare wafer* in the list and go through the 39 steps with *Next step*. Stop at these:

- Step 10, boron diffusion: the red outline is doped silicon, the resistor. The text gives its
  depth: 0.482 µm. It also says that the formula holds only for light doping. Our 5e18 per cm³ is
  below the limit of 7e18 that it names.
- Step 29: the front is finished. Aluminium leads from the bond pad to the resistor.
- Step 37, KOH etch: set *Show* to *the whole wafer*. Now you see the hole from the back and the
  thin membrane. The text reminds you that KOH dissolves aluminium.

Steps 8, 15 and 21 etch 10 % longer than needed, so that nothing is left over. The text says how far
the etch reaches.

At the end the membrane has 19.2 µm of silicon: point at the silicon in the picture, then you see its heights. It is a little less than 20 µm, because the
first oxidation used up some silicon on the front and on the back, and the second one a little more on the front. No step shows a yellow warning.

### 2. Check the first oxide

**Design**, area *Thermal oxidation*, calculator *Thermal oxidation of silicon (Deal–Grove)*. This
oxide keeps the boron away from all places that are not a resistor.

| Field                    | Type or choose |
|--------------------------|----------------|
| Ambient                  | wet            |
| Wafer orientation        | 100            |
| Temperature (°C)         | 1100           |
| Time (min)               | 120            |
| Oxide already there (nm) | 0              |

| Result           | Value      |
|------------------|------------|
| Oxide thickness  | 941.864 nm |
| Silicon consumed | 414.42 nm  |

### 3. Find the window for the KOH etch

Area *Etching*, calculator *KOH etching of (100) Si: mask opening and membrane width*. The wafer is
525 µm thick and the etch goes 505 µm deep, so 20 µm are left.

| Field             | Type or choose |
|-------------------|----------------|
| Solve for         | mask opening   |
| Known width (µm)  | 1000           |
| Etch depth d (µm) | 505            |

| Result           | Value      |
|------------------|------------|
| Mask opening     | 1714.18 µm |
| Sidewall angle θ | 54.7356 °  |

By hand: 1000 + 1.4142 · 505 = 1714.2 µm. The mask *Membrane window* has exactly this size.

### 4. Bend the membrane

Area *Moving parts (MEMS)*, calculator *Square membrane (clamped plate) under pressure*. The
Poisson ratio is not listed under **Materials**, but it follows from two values that are: 1 − 169 / 180.5 = 0.064.

| Field                       | Type or choose |
|-----------------------------|----------------|
| Side length a (µm)          | 1000           |
| Membrane thickness t (µm)   | 20             |
| Young's modulus E (GPa)     | 169            |
| Poisson ratio ν             | 0.064          |
| Pressure difference p (kPa) | 50             |

| Result                                              | Value       |
|-----------------------------------------------------|-------------|
| Centre deflection w0                                | 0.556881 µm |
| Stress at the middle of an edge, normal to the edge | 38.475 MPa  |
| Stress at the middle of an edge, along the edge     | 2.4624 MPa  |
| w0/t                                                | 0.0278441   |

By hand: 0.3078 · 0.05 MPa · (1000/20)² = 38.5 MPa.

### 5. Calculate the signal

Same area, calculator *Piezoresistive full bridge on a membrane*. The two stresses are the results of step 4.

| Field                                                         | Type or choose |
|---------------------------------------------------------------|----------------|
| Bridge supply voltage Vs (V)                                  | 5              |
| Longitudinal coefficient π_l (1e-11 /Pa)                      | 71.8           |
| Transverse coefficient π_t (1e-11 /Pa)                        | -66.3          |
| Stress normal to the membrane edge σ_n at the resistors (MPa) | 38.475         |
| Stress along the membrane edge σ_par at the resistors (MPa)   | 2.4624         |
| Pressure at which these stresses occur (optional) (kPa)       | 50             |

| Result                                      | Value             |
|---------------------------------------------|-------------------|
| ΔR/R of pair A (current normal to the edge) | 2.59925 %         |
| ΔR/R of pair B (current along the edge)     | -2.37409 %        |
| Bridge output Vout                          | 124.194 mV        |
| Sensitivity                                 | 0.496775 mV/V/kPa |

The resistors left and right (pair A) go up by 2.6 %, those at the top and bottom (pair B) go down by
2.4 %. With 5 V the sensor gives 124 mV at 50 kPa, half of the normal air pressure.

### 6. Look at the masks

Press **Masks**. You see the membrane window (large square), the four resistors at the middle of the
edges of the membrane, the wires, four bond pads and the alignment marks.

Before you read the table: all nine rules say **to review**, with 0 findings. That is the right answer.
The distances were checked and are large enough, but the limits are teaching values that no lab has
confirmed. The check only says *passed* for a limit that your lab confirmed.

Below the table: 336 whole chips fit on the wafer.

Press **Export GDS and read back**. The file `maskset.gds` is written, read again and compared.
The window shows where the file is. Open `maskset.gds` in the Results library to see
it in the layout viewer. **Open in KLayout** shows it in KLayout; that needs the Linux tools.

### 7. Make a run card

If the window closed, open it again and go to tab **04**. Press **Make**. Title *First run*, samples *W1, W2*, then
**New run card from the process**. You get a table with 39 rows, one for each step, with machine and
planned values. No row has a yellow warning, because no planned value is above a limit of the example
lab. Fill in the first row and set it to *done*. **Print** makes the paper version.

### 8. Evaluate the sheet resistance

**Design**, area *Measurement evaluation*, calculator *Four-point probe sheet resistance*. Copy
`sheet-resistance.csv` first. It was "measured" on a test wafer that got the same boron.

| Field                         | Type or choose                     |
|-------------------------------|------------------------------------|
| I–V points                    | the text of `sheet-resistance.csv` |
| Geometric correction factor F | 1                                  |

| Result                                     | Value        |
|--------------------------------------------|--------------|
| Sheet resistance R_s                       | 1101.21 Ω/sq |
| Offset voltage (intercept of the I–V line) | 0.0626 mV    |
| R² of the I–V line                         | 1            |

The straight part of a resistor is 60 µm long and 10 µm wide: 6 squares. So it has about
6 · 1101 Ω = 6.6 kΩ.

### 9. Evaluate the metal thickness

Same area, calculator *Step height from a surface profile*. Copy `aluminium-step.csv` first. The metal line
is between 20 and 40 µm. The sample was tilted, so both ranges get one common line.

| Field                     | Type or choose                   |
|---------------------------|----------------------------------|
| Surface profile           | the text of `aluminium-step.csv` |
| Reference range from (µm) | 0                                |
| Reference range to (µm)   | 18                               |
| Measured level from (µm)  | 23                               |
| Measured level to (µm)    | 37                               |
| Levelling                 | common line through both ranges  |

| Result        | Value          |
|---------------|----------------|
| Step height h | 1004.7 nm      |
| Removed tilt  | 0.363529 nm/µm |

Planned were 1000 nm. The highest step in the oxide below is 0.84 µm, and a thinner film would break there:
the lead would be cut. The note of this step in the run card says it too.

### 10. Ask how sure the membrane thickness is

Same area, calculator *Uncertainty budget (GUM)*. Membrane = wafer thickness minus etch depth. The wafer
thickness is uncertain by 1 µm and the depth by 2 µm. The file `membrane-thickness-uncertainty.csv` holds both.

| Field                        | Type or choose                                   |
|------------------------------|--------------------------------------------------|
| Contributions                | the text of `membrane-thickness-uncertainty.csv` |
| Coverage factor k            | 2                                                |
| Result value y (result unit) | 20                                               |

| Result                                | Value               |
|---------------------------------------|---------------------|
| Combined standard uncertainty u_c     | 2.23607 result unit |
| Expanded uncertainty U                | 4.47214 result unit |
| Largest share of u_c²                 | 80 %                |
| Relative expanded uncertainty U/\|y\| | 22.3607 %           |

This is the weak point of the sensor. The stress grows with 1/t², so 22 % in the thickness make about
45 % in the signal. Every sensor of this kind is calibrated after it is made.

## Expected observations

- The process, the calculators and the evaluations above show no yellow box.
- All mask rules say *to review* with 0 findings. Nothing says *passed*, and nothing is approved.
- The window on the back is 714 µm wider than the membrane.
- **Problems & run history** shows 0 errors and 0 warnings.

## Parameters and safe experiments

- **More pressure:** use 100 kPa in step 4 and the new stresses in step 5. The resistances now change by more
  than 5 % and the calculator warns: the formula takes the stress coefficients as constant.
- **Stop the etch early:** 500 µm instead of 505 µm leave 25 µm. The stress falls from 38.475 to 24.624 MPa.
- **Doping depth:** the calculator *Doping depth after diffusion* gives the same 0.482 µm as the picture, for
  boron, constant source, 1050 °C, 30 min, 1e15 and 5e18 per cm³. It always shows a note about heavy doping.
  Here the note does not change the result: 5e18 is still light doping at 1050 °C.
- **A mask mistake:** in **Masks**, open the text and change `resistorWidthUm` from 10 to 4. *Draw and check
  without saving* shows *failed* and marks the places. *Discard changes* brings the good masks back.

Predict the change before you calculate. Change only your own copy.

## Troubleshooting

- **The tabs 02 and 03 are grey:** right for this sample. They need a process profile, which this
  lesson does not use. Do not press *Create exploratory profile*.
- **The other tabs are locked:** the process or the mask set has changes that are not saved. Save or discard them.
- **"... must be a number":** use a point, not a comma: 2.4624.
- **The run card says that the process changed:** you saved a new process. Make a new card for the next run.

## Completion checklist and limits

- [ ] I can explain why the window on the back is wider than the membrane.
- [ ] I know which two resistors go up and which two go down.
- [ ] I know why the mask rules say *to review*.
- [ ] I can say which step decides how exact the sensor is.

The picture knows no stress, no sideways doping and no undercut of the crystal faces. The bridge formula takes
the stress as even over each resistor and forgets temperature. Smith measured lightly doped silicon. Our resistors
are doped more than a thousand times higher, which makes the coefficients smaller, so a real sensor gives less than 124 mV. Contact resistance and wires are not included.

This is a lesson, **not tapeout-ready certification**, and not a recipe. Your lab decides about
processes, masks and people in the cleanroom. KOH and hydrofluoric acid are dangerous: trained people only.
