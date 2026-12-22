# Optical Filter Lab: guide

**Path:** Thin film · Basic. **Goal:** Design a mirror from thin films, and see what a
thickness error of 2 % does to it.

## Before you start

- You need your own copy of this sample (File → Examples). No Linux tools are needed.
- A film that is a quarter of a wavelength thick sends back light in step with the film below
  it. Stack two materials in turn, and almost all light of that one colour comes back.
- The wavelength inside a film is shorter than in air: divide by the refractive index n. So
  the film is 633 nm / (4 · n) thick.
- Which numbers are real? The index 1.457 of silicon dioxide is from Malitson (1965); you find
  it under **Materials**. The index 2.0 of silicon nitride, the index 3.88 of silicon, the
  deposition rates and the lab are **teaching values**. The measured thicknesses are **example
  data made for this lesson**.

## File map

- [mnt/process.json](mnt/process.json): the process, one entry for each step
- [mnt/lab.json](mnt/lab.json): the machines of a made-up example lab
- [mnt/runs/run-d3fc8489bb71.json](mnt/runs/run-d3fc8489bb71.json): a run card that is already filled in
- [mnt/data/film-stack.csv](mnt/data/film-stack.csv): the 11 films of the design, top film first
- [mnt/data/nitride-thickness.csv](mnt/data/nitride-thickness.csv): 12 readings of the nitride thickness
- [mnt/data/film-stack-as-measured.csv](mnt/data/film-stack-as-measured.csv): the 11 films with the measured thickness
- [README.md](README.md): what this sample is

## Step-by-step workflow

Search (Ctrl+Shift+P) for **Microfabrication process** and open the tab **04 · MNT workbench**.
All steps below happen there. Type the numbers as written. *Calculate* shows the results.

To use a file in a calculator: open it in the Explorer, select everything (Ctrl+A), copy it
(Ctrl+C), then paste it into the field. The heading line may stay. The Explorer is behind the
window, so copy first, then open the window and tab **04** again.

### 1. See the mirror grow

Press **Process**. The picture shows the glass cut open, after the last step. Click *Bare wafer* in
the list and go on with *Next step*. The 14 steps clean the glass, lay down 11 films in turn
and measure them. After step 12 the films are 1017.6 nm high together. No step shows a yellow warning.

### 2. Find the two thicknesses

Press **Design**, area *Light and thin-film optics*, calculator *Quarter-wave anti-reflection
coating*. A silicon test wafer lies beside the glass in the machine, because films are easier to
measure on silicon. The calculator asks: which film makes this silicon wafer dark?

| Field                                      | Type or choose |
|--------------------------------------------|----------------|
| Index of the incident medium n0            | 1              |
| Substrate index n_s                        | 3.88           |
| Design wavelength λ0 (nm)                  | 633            |
| Index of an available coating material n_c | 2.0            |

| Result                                        | Value       |
|-----------------------------------------------|-------------|
| Reflectance of the bare substrate             | 0.348293    |
| Thickness of the available coating λ0/(4·n_c) | 79.125 nm   |
| Reflectance at λ0 with the available coating  | 0.000231905 |

So nitride must be 79.1 nm thick. Bare silicon sends back 35 % of the light, with this film
almost nothing. Now the same for silicon dioxide. Only the last number changes:

| Field                                      | Type or choose |
|--------------------------------------------|----------------|
| Index of the incident medium n0            | 1              |
| Substrate index n_s                        | 3.88           |
| Design wavelength λ0 (nm)                  | 633            |
| Index of an available coating material n_c | 1.457          |

| Result                                        | Value      |
|-----------------------------------------------|------------|
| Thickness of the available coating λ0/(4·n_c) | 108.614 nm |

By hand: 633 / (4 · 1.457) = 108.6 nm.

### 3. Calculate the mirror

Calculator *Thin-film stack (transfer matrix)*. Copy `film-stack.csv` first.

| Field                                          | Type or choose               |
|------------------------------------------------|------------------------------|
| Index of the incident medium n0                | 1                            |
| Substrate index n_s                            | 1.457                        |
| Substrate extinction coefficient k_s           | 0                            |
| Layers (first row next to the incident medium) | the text of `film-stack.csv` |
| Sweep start wavelength (nm)                    | 450                          |
| Sweep stop wavelength (nm)                     | 900                          |
| Points in the sweep                            | 226                          |
| Wavelength for the single values (nm)          | 633                          |

| Result                                   | Value     |
|------------------------------------------|-----------|
| Reflectance R at the target wavelength   | 0.940497  |
| Transmittance T at the target wavelength | 0.0595029 |
| Wavelength of the highest R              | 632 nm    |

94 % of the light comes back. The curve below the results shows the mirror as a wide hill.
(632 nm is the sweep point next to 633 nm, because the sweep goes in steps of 2 nm.)

By hand, for H = nitride and L = oxide: Y = 2.0² · (2.0/1.457)¹⁰ / 1.457 = 65.2, and
R = ((1 − Y)/(1 + Y))² = 0.94.

Now delete the first line of numbers (the top film) and calculate again. The oxide is on top now:

| Field                                          | Type or choose                                                 |
|------------------------------------------------|----------------------------------------------------------------|
| Index of the incident medium n0                | 1                                                              |
| Substrate index n_s                            | 1.457                                                          |
| Substrate extinction coefficient k_s           | 0                                                              |
| Layers (first row next to the incident medium) | the text of `film-stack.csv` without its first line of numbers |
| Sweep start wavelength (nm)                    | 450                                                            |
| Sweep stop wavelength (nm)                     | 900                                                            |
| Points in the sweep                            | 226                                                            |
| Wavelength for the single values (nm)          | 633                                                            |

| Result                                 | Value    |
|----------------------------------------|----------|
| Reflectance R at the target wavelength | 0.782176 |

One film less, and 22 % instead of 6 % of the light goes through. The last film matters.

### 4. Set the time of the machine

Area *Thin films and resistors*, calculator *Deposition time*. This machine (PECVD) has no thickness
monitor, so type the rate from its recipe as *Rate at the monitor*. The tooling factor says how much more film the sample
really gets than this rate promises. It comes from an earlier test run.

| Field                             | Type or choose |
|-----------------------------------|----------------|
| Target thickness (nm)             | 79.1           |
| Rate at the monitor (nm/s)        | 0.5            |
| Tooling factor (sample / monitor) | 1.1            |

| Result          | Value     |
|-----------------|-----------|
| Deposition time | 143.818 s |

### 5. Read the run card

Press **Make** and open *Example run (made up for this lesson)*. It has one row for each step.
13 of 14 steps are filled in. Compare *Planned* with *Actual values* in step 2: the
nitride is 80.7 nm thick instead of 79.1 nm. The last row is for you: write
`peak_nm = 640` into *Actual values* after step 7 of this guide and set the status to *done*. An
entry is saved when you leave its field.

### 6. Evaluate the thickness measurement

**Design**, area *Measurement evaluation*, calculator *Film thickness from repeated readings*.
Copy `nitride-thickness.csv` first.

| Field                       | Type or choose                      |
|-----------------------------|-------------------------------------|
| Repeated thickness readings | the text of `nitride-thickness.csv` |
| Coverage factor k           | 2                                   |

| Result                      | Value       |
|-----------------------------|-------------|
| Mean thickness              | 80.7 nm     |
| Sample standard deviation s | 0.213201 nm |
| Expanded uncertainty U      | 0.123091 nm |
| Number of readings          | 12          |

80.7 nm is 1.6 nm too much. The scatter of the readings is far smaller than that, so the
error is real and not noise.

### 7. Calculate the mirror that was made

Area *Light and thin-film optics* again, calculator *Thin-film stack (transfer matrix)*, this time
with `film-stack-as-measured.csv`.

| Field                                          | Type or choose                           |
|------------------------------------------------|------------------------------------------|
| Index of the incident medium n0                | 1                                        |
| Substrate index n_s                            | 1.457                                    |
| Substrate extinction coefficient k_s           | 0                                        |
| Layers (first row next to the incident medium) | the text of `film-stack-as-measured.csv` |
| Sweep start wavelength (nm)                    | 450                                      |
| Sweep stop wavelength (nm)                     | 900                                      |
| Points in the sweep                            | 226                                      |
| Wavelength for the single values (nm)          | 633                                      |

| Result                                 | Value    |
|----------------------------------------|----------|
| Reflectance R at the target wavelength | 0.939851 |
| Wavelength of the highest R            | 640 nm   |

The mirror still works at 633 nm, because its hill is wide. But the top of the hill moved from
632 to 640 nm. A narrow filter would miss its colour.

Correct the machine for the next run: the tooling factor is 1.1 · 80.7 / 79.1 = 1.122. Area
*Thin films and resistors*, calculator *Deposition time*:

| Field                             | Type or choose |
|-----------------------------------|----------------|
| Target thickness (nm)             | 79.1           |
| Rate at the monitor (nm/s)        | 0.5            |
| Tooling factor (sample / monitor) | 1.122          |

| Result          | Value     |
|-----------------|-----------|
| Deposition time | 140.998 s |

## Expected observations

- The process has no warning, and every calculator above answers without a yellow box.
- 11 films reflect 94 % at 633 nm, 10 films 78 %.
- 2 % more nitride moves the top of the curve by about 7 nm (from 632 to 640 nm in a sweep with steps of 2 nm).
- **Problems & run history** shows 0 errors and 0 warnings.

## Parameters and safe experiments

- Delete two more lines at a time from the film list. Watch how the reflection falls.
- Design the mirror for green light at 532 nm: calculate both thicknesses, then change the film list.
- Use the glass (index 1.457) instead of silicon in step 2, with the nitride. The calculator warns
  that the film reflects more than the bare glass. For an anti-reflection coating this is bad.
  For a mirror it is what you want.

Predict the change before you calculate. Change only your own copy.

## Troubleshooting

- **The tabs 02 and 03 are grey:** right for this sample. They need a process profile, which this
  lesson does not use. Do not press *Create exploratory profile*.
- **"... must be a number":** use a point, not a comma: 1.457.
- **Reflection of 78 % instead of 94 %:** the list lost its first film. Copy the file again.
- **"The process changed since then" beside the run card:** you saved a new process. The card keeps
  the old planned values, so that nobody mixes them up.

## Completion checklist and limits

- [ ] I can calculate a quarter-wave film by hand.
- [ ] I know why the first row of the film list is the top film.
- [ ] I compared planned and measured thickness and corrected the machine time.

The calculation assumes flat films, light that falls straight on, and the same index for all
colours. Glass also reflects on its back side (about 3.5 %), which is not included.

This is a lesson, **not tapeout-ready certification**, and not a recipe. Your lab decides about
machines, materials and people in the cleanroom.
