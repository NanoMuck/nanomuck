# Nanowire Sensor Lab: guide

**Path:** Nano · Intermediate. **Goal:** Plan, draw and evaluate a wire that is a thousand times thinner than
a hair.

## Before you start

- You need your own copy of this sample (File → Examples). Opening the masks in KLayout needs the
  Linux tools of NanoMuck; everything else works without them, also the program's own layout viewer.
- Light cannot draw a line of 100 nm with a simple mask aligner. An electron beam can. It writes the pattern point by
  point into a resist (PMMA).
- The surface of silicon holds charges. They push the electrons away from the edge of the wire, so only the
  core conducts. When something lands on the wire and changes the surface, the current changes: a sensor.
- Which numbers are real? The permittivity 11.9 of silicon (Sze) and the resistivity of gold (2.214 µΩ·cm, CRC
  Handbook) have a source. The beam values, the dose, the doping, the mobility, the surface potential, the mask rules and
  the lab are **teaching values**. The measurements are **example data made for this lesson**.

## File map

- [mnt/process.json](mnt/process.json): the process, one entry for each step
- [mnt/masks.json](mnt/masks.json): two masks with the wire, its contacts, test lines and alignment marks
- [mnt/lab.json](mnt/lab.json): the machines of a made-up example lab
- [mnt/data/wire-profile.csv](mnt/data/wire-profile.csv): height profile across the wire
- [mnt/data/wire-width-uncertainty.csv](mnt/data/wire-width-uncertainty.csv): what makes the width uncertain
- [mnt/data/transfer-curve.csv](mnt/data/transfer-curve.csv): current of the wire against the gate voltage
- [README.md](README.md): what this sample is

## Step-by-step workflow

Search (Ctrl+Shift+P) for **Microfabrication process** and open the tab **04 · MNT workbench**.
All steps below happen there. Type the numbers as written. *Calculate* shows the results.

To use a file in a calculator: open it in the Explorer, select everything (Ctrl+A), copy it
(Ctrl+C), then paste it into the field. The heading line may stay. The Explorer is behind the
window, so copy first, then open the window and tab **04** again.

### 1. See the wire grow

Press **Process**. The cut runs along the wire, so you see its length, not its width. The picture opens
after the last step. Click *Bare wafer* in the list and go through the 18 steps with *Next step*. After step 9 only the wire is left of the silicon film, under its chromium cover.
After step 17 the gold climbs over both ends of the wire. No step shows a yellow warning.

### 2. Correct the dose of close lines

**Design**, area *Electron-beam lithography*, calculator *E-beam proximity correction of a line/space test pattern*.
Electrons fly back out of the wafer and expose the neighbours too. The masks hold five test lines with a
pitch of 0.5 µm and one line that stands alone.

| Field                                           | Type or choose |
|-------------------------------------------------|----------------|
| Forward-scattering range α (µm)                 | 0.02           |
| Backscattering range β (µm)                     | 4              |
| Backscatter ratio η                             | 0.7            |
| Line width w (µm)                               | 0.1            |
| Pitch p (µm)                                    | 0.5            |
| Number of lines                                 | 5              |
| Isolated reference line in the pattern          | yes            |
| Allowed deviation of the line-centre energy (%) | 0.1            |

| Result                                     | Value        |
|--------------------------------------------|--------------|
| Largest energy deviation before correction | 3.76327 %    |
| Largest energy deviation after correction  | 0.00585907 % |
| Smallest dose factor (array lines)         | 0.963732     |
| Largest dose factor (array lines)          | 0.966248     |

The five lines get up to 3.8 % too much energy from each other. With 96 to 97 % of the dose they get the same as the single line.

### 3. Plan a dose test

Same area, calculator *E-beam dose test plan*. Nobody knows the right dose before the first try.

| Field               | Type or choose |
|---------------------|----------------|
| First dose (µC/cm²) | 200            |
| Last dose (µC/cm²)  | 400            |
| Number of fields    | 21             |
| Steps               | linear         |

| Result                | Value     |
|-----------------------|-----------|
| Step between fields   | 10 µC/cm² |
| Largest relative step | 5 %       |

### 4. Calculate the writing time

Same area, calculator *E-beam writing time*. The mask *Nanowire* has an area of 941 µm². Almost all of it are the two
alignment crosses. The wire itself is 10 µm · 0.1 µm = 1 µm².

| Field               | Type or choose |
|---------------------|----------------|
| Exposed area A      | 941            |
| Unit of the area    | µm²            |
| Dose D (µC/cm²)     | 300            |
| Beam current I (nA) | 0.1            |

| Result       | Value       |
|--------------|-------------|
| Charge Q     | 0.002823 µC |
| Writing time | 28.23 s     |

By hand: 941e-8 cm² · 300 µC/cm² = 0.0028 µC, and 2.823 nC / 0.1 nA = 28 s.

### 5. See how much of the wire conducts

Area *Semiconductor devices*, calculator *Nanowire surface depletion*. Our wire is 100 nm wide and 100 nm high. The
formula is for a round wire, so take a radius of 50 nm.

| Field                                         | Type or choose |
|-----------------------------------------------|----------------|
| Wire radius R (nm)                            | 50             |
| Doping N (cm⁻³)                               | 1e18           |
| Relative permittivity of the semiconductor εr | 11.9           |
| Surface potential barrier φs (V)              | 0.5            |
| Temperature T (K)                             | 300            |
| Electron mobility µ (in the core) (cm²/(V·s)) | 30             |
| Wire length L (µm)                            | 5              |

| Result                               | Value       |
|--------------------------------------|-------------|
| Conducting core radius r_d           | 20.7065 nm  |
| Depletion depth R − r_d              | 29.2935 nm  |
| Critical (fully depleted) radius R_c | 36.2667 nm  |
| Conductance G                        | 0.129487 µS |

Only a core with a radius of 21 nm conducts. A wire with less than 36 nm radius would not conduct at all. Now something lands on the
surface and raises the surface potential a little, from 0.5 to 0.55 V:

| Field                                         | Type or choose |
|-----------------------------------------------|----------------|
| Wire radius R (nm)                            | 50             |
| Doping N (cm⁻³)                               | 1e18           |
| Relative permittivity of the semiconductor εr | 11.9           |
| Surface potential barrier φs (V)              | 0.55           |
| Temperature T (K)                             | 300            |
| Electron mobility µ (in the core) (cm²/(V·s)) | 30             |
| Wire length L (µm)                            | 5              |

| Result        | Value       |
|---------------|-------------|
| Conductance G | 0.108028 µS |

The current falls by 17 %. This is the signal of the sensor.

### 6. Check the contacts

Area *Thin films and resistors*, calculator *Film resistor: sheet resistance and resistance*. One gold pad is 100 µm x 100 µm.

| Field               | Type or choose |
|---------------------|----------------|
| Resistivity (µΩ·cm) | 2.214          |
| Film thickness (nm) | 150            |
| Track length (µm)   | 100            |
| Track width (µm)    | 100            |

| Result            | Value    |
|-------------------|----------|
| Number of squares | 1        |
| Resistance        | 0.1476 Ω |

The wire has 1 / 0.129 µS = 7.7 MΩ. The gold does not matter. The place where gold and silicon touch can matter a lot; this
calculator does not know it.

### 7. Look at the masks

Press **Masks**. You see two gold pads and two alignment crosses. The two small marks at the right are the
test lines: five side by side, and one alone. The wire between the pads is too thin for this picture.

Before you read the table: all four rules say **to review**, with 0 findings. That is the right answer. The
distances were checked and are large enough, but the limits are teaching values that no lab has confirmed.

Each pad covers the wire by 2.5 µm. Light can place the pads only to about 1 µm, so the contact still holds when the
mask sits a little off. Below the table: 1342 whole chips fit on the wafer.

Press **Export GDS and read back**. The file `maskset.gds` is written, read again and compared. The window shows where
the file is. Open `maskset.gds` in the Results library and zoom in on the middle to find the wire.
**Open in KLayout** shows the file in KLayout; that needs the Linux tools.

### 8. Make a run card

If the window closed, open it again and go to tab **04**. Press **Make**. Title *First run*, samples *W1*, then **New run card from the process**. You
get 18 rows with machine and planned values, and no yellow warning.

### 9. Evaluate the width

**Design**, area *Measurement evaluation*, calculator *Line width from a profile*. Copy `wire-profile.csv` first.

| Field                              | Type or choose                 |
|------------------------------------|--------------------------------|
| Profile across the line            | the text of `wire-profile.csv` |
| Threshold (fraction of the height) | 0.5                            |
| Feature                            | raised line                    |

| Result                        | Value       |
|-------------------------------|-------------|
| Width                         | 0.111202 µm |
| Feature level (top or bottom) | 102 nm      |

The wire is 111.2 nm wide instead of 100 nm. How sure is that? Calculator *Uncertainty budget (GUM)* with
`wire-width-uncertainty.csv`: 1.1 nm from the scale of the microscope and 3 nm from finding the edge.

| Field                        | Type or choose                           |
|------------------------------|------------------------------------------|
| Contributions                | the text of `wire-width-uncertainty.csv` |
| Coverage factor k            | 2                                        |
| Result value y (result unit) | 111.2                                    |

| Result                                | Value               |
|---------------------------------------|---------------------|
| Expanded uncertainty U                | 6.39062 result unit |
| Relative expanded uncertainty U/\|y\| | 5.74696 %           |

So the width is 111 ± 6 nm (k = 2). An atomic force microscope draws a line a little
wider than it is, because its tip is not perfectly sharp. If that is already taken off here, the wire is really too wide.
A lower dose would make it narrower.

### 10. Evaluate the current curve

Same area, calculator *MOSFET values from a transfer curve*. The wafer below the oxide is the gate. Copy `transfer-curve.csv` first.

| Field                             | Type or choose                   |
|-----------------------------------|----------------------------------|
| Transfer curve                    | the text of `transfer-curve.csv` |
| Drain–source voltage \|V_DS\| (V) | 0.1                              |
| Channel type                      | n-channel                        |

| Result                       | Value             |
|------------------------------|-------------------|
| Threshold voltage V_T        | -8.33215 V        |
| Maximum transconductance g_m | 0.004005 µS       |
| Subthreshold swing SS        | 2561.12 mV/decade |
| On/off current ratio         | 329319            |

The wire conducts at 0 V on the gate and needs about −8 V to switch off. The swing of 2.6 V for each factor of ten is large, because the
gate acts through almost 0.4 µm of oxide.

## Expected observations

- The process, the calculators and the evaluations above show no yellow box.
- All mask rules say *to review* with 0 findings. Nothing says *passed*, and nothing is approved.
- The wire came out 11 nm too wide, almost twice the uncertainty of 6 nm.
- **Problems & run history** shows 0 errors and 0 warnings.

## Parameters and safe experiments

- **A thinner wire:** use a radius of 35 nm in step 5. The calculator warns that the wire is fully depleted: it does not conduct.
- **More current in the beam:** ten times the current writes ten times faster. What do you lose? (The beam gets wider.)
- **A coarse dose test:** 3 fields from 200 to 400 µC/cm². The calculator warns that the steps are too large.

Predict the change before you calculate. Change only your own copy.

## Troubleshooting

- **The tabs 02 and 03 are grey:** right for this sample. They need a process profile, which this lesson does not
  use. Do not press *Create exploratory profile*.
- **The other tabs are locked:** the process or the mask set has changes that are not saved. Save or discard them.
- **"... must be a number":** use a point, not a comma: 0.5.
- **The run card says that the process changed:** you saved a new process. Make a new card for the next run.

## Completion checklist and limits

- [ ] I can explain why close lines need less dose.
- [ ] I can explain how a charge on the surface changes the current.
- [ ] I know why the mask rules say *to review*.
- [ ] I can say whether the wire is too wide, and how sure I am.

The dose model has two Gaussian curves and looks only at the middle of each line. The wire formula is for a round wire of one
crystal; this wire is square and made of many small crystals, whose borders also slow the electrons down.

This is a lesson, **not tapeout-ready certification**, and not a recipe. Your lab decides about
processes, masks and people in the cleanroom. Hydrofluoric acid is dangerous: trained people only.
