# MNT workbench (micro- and nanotechnology)

A place to plan, draw and document small devices made in a cleanroom: resistors, heaters, membranes,
cantilevers, sensors, waveguides. Open it with **Microfabrication → 04 · MNT workbench**. New here? Start
with the [course](COURSE.md).

**It teaches and it helps you plan. It does not approve anything.** Whether a device, a process or a
person may enter a cleanroom is decided by your lab (`fabricationApproved` is always false).

Every number says where it comes from:

- `formula`: a textbook formula, computed on your computer. The formula, its limits and its source are shown.
- `simulated`: the result of a numerical calculation.
- `measured`: your own data.
- `confirmed`: a value your lab confirmed, with a source.

If an input is missing, the calculation stops and names it. Nothing is filled in silently.

| Button | What you do there | Code | More |
|---|---|---|---|
| Projects | Start one of ten example projects | `mnt/showcase.py`, `resources/mnt-showcase.json` | [COURSE](COURSE.md) |
| Process | Write the list of steps and see the wafer cut open after each one | `mnt/process.py`, `mnt/process_sim.py` | below |
| Design | Calculators: films, oxidation, doping, lithography, etching, mechanics, devices, optics, sensor read-out | `mnt/calculators.py`, `litho.py`, `mems.py`, `devices.py`, `optics.py`, `sensor.py` | [LITHO_ETCH](LITHO_ETCH.md), [MEMS](MEMS.md), [DEVICES](DEVICES.md), [OPTICS](OPTICS.md) |
| Design, area "Measurement evaluation" | Turn measured data into results | `mnt/evaluation.py` | [MEASUREMENT_EVALUATION](MEASUREMENT_EVALUATION.md) |
| Materials | Look up material values, each with its source | `mnt/materials.py`, `resources/mnt-materials.json` | below |
| Masks | Draw the patterns, check distances, write a GDS file | `mnt/masks.py` | below |
| Make | Write the run card for the cleanroom and fill it in | `mnt/runcards.py` | below |

**Samples with a guide.** **Examples** offers three projects that use this workbench from start to end: **Optical Filter Lab** (11 films),
**Pressure Sensor Lab** (a membrane, five masks) and **Nanowire Sensor Lab** (electron beam, two masks). They need no chip tools, only
looking at the masks in KLayout does. Their measured values are made up for the lesson. [All samples](../user-guide/EXAMPLES.md).

## Process: the wafer cut open

The process is a list of steps in the file `mnt/process.json`. The picture shows one straight cut through
the wafer after every step. The list of steps stands beside the picture. Change the step there, with
*Previous step* and *Next step*, or with the arrow keys. *Show* switches between the front side, the back side and the whole wafer. A wafer is about a
thousand times thicker than its films, so heights are stretched; the line under the picture says how much. A
short piece of the whole wafer is narrower than it is thick: there the width is stretched, and the line says so. In the whole wafer very thin films can hide each other; look
at the front side or the back side to see each film.

| Step | What is drawn |
|---|---|
| `deposit` | A film. *directional*: only on faces that look up, as in evaporation. *conformal*: equally thick on every face |
| `spin` | Photoresist, following the surface or filling it up flat |
| `expose`, `develop` | Light through a mask changes the resist; the developer removes the changed (positive) or the unchanged (negative) part |
| `etch` | *dry-anisotropic*: straight down. *wet-isotropic*: equally fast in all directions, also under the resist edge. *koh-anisotropic*: (100) silicon with side walls at 54.74° |
| `release` | Wet removal of a layer under a structure. Without `depthNm` the thickness of the layer is the distance, and the picture says so |
| `oxidize` | Oxide grows from silicon (Deal-Grove formula, or a thickness you give). 44 % of the oxide thickness grows into the silicon. Silicon nitride protects what it covers |
| `strip` | Removes a material; with `liftoff` also everything that lies on it |
| `diffuse` | Doped silicon down to the calculated depth |
| clean, anneal, bond, dice, inspect, note | Written down, not drawn |

Two kinds of text stand under the picture. A plain sentence is information, for example how far the etch went
under the resist. A yellow box is a **warning**: something is wrong, or a formula is used outside its range. For
example: a film that a lift-off cannot remove or removes completely, resist that was exposed and not developed, a
line that the columns of the drawing make more than a tenth wider or narrower, a `release` that leaves material
under the layer above, and a part that nothing holds. The cut is one line: a part can be held in front of it or
behind it. So loose pieces are only information when another piece of the same film has a foot in the cut.
A material whose name the library does not have is drawn all the same, and the step says so: "gold" is asked
"Did you mean au (Gold)?".

What the picture does not know: the third dimension, stress, redeposited material, crystal faces other than
the 54.74° one, sideways growth of oxide under a nitride edge (the "bird's beak"), sideways doping, and the
slower etch rate in narrow trenches. It shows whether the **order of the steps** works. It is not a process
simulator. A real one would be ViennaPS; it is not installed and the workbench does not use it.

Limits: 120 steps, 4000 columns. A process that would need too much work is refused with a message that says
what to make smaller.

*Add step* puts a new step behind the chosen one: choose its kind, then fill in the fields. *Change step*, *Earlier*,
*Later* and *Remove step* work on the chosen step, and *Undo* takes one change back. An exposure can use a mask of the
process or a new one: say from where to where along the cut it is open. A change is taken only when the process can still
be drawn; otherwise nothing changes and the reason is shown. The wafer, the length of the cut and the equipment of a step
stand only in the text.

*Edit the process as text* opens the file. *Draw without saving* tries a change. *Save as a new revision*
raises the revision number by itself, so that run cards can tell which process they were made from. A higher number
that you type is kept; a lower one is replaced by the next, and the window says so. The masks do the same.

## Materials

Values from the literature, each with its source. The density is shown in g/cm³ and in kg/m³, because the
calculators ask for kg/m³. *Adopt as assumed* copies one value into the process profile
of your project, where it stands under its layer in tab 01 and can be taken out again. When the layer is another
material, or its name says more than the library's (aluminium oxide, gold on chromium), you are asked first.
"Assumed" means: from the literature, not confirmed by your lab. Thin films often differ from these values.

In a calculator, `10,5` is read as 10.5, and `10^18` or `5*10^17` can stand as in a paper. `1,000` is refused,
because it can mean 1 or 1000. A wavelength, a film of a stack or a doping far outside the usual range is calculated, and
the answer asks: "0.532 nm is outside the usual 100 to 20000 nm. Did you mean 532 nm?" A step of a process with a film
thinner than an atom asks the same.

*Keep in project*, below a result, writes one readable file into `mnt/results/` of your project: the date, the
inputs as you typed them, the results, the warnings and the whole table with all digits (a semicolon between the
columns). *Copy the table* takes all rows to a spreadsheet. A kept result is a note for you: no other step reads it.

The window opens where you left it: the tab, the part of tab 04, the chosen step, an opened text, the open run card and
the last result of a calculator, as long as its numbers are the same. After a new start of NanoMuck it begins at tab 01.

## Masks

A mask set (`mnt/masks.json`) has **layers** (one per mask, each with its number in the GDS file), **devices**
from a library of 20, and **rules**. *Add device* puts a new device beside the drawn ones. A device with
several parts (for example metal and opening) gets a layer for each part. Press a name in the list *Devices* under the
picture to change its sizes, its place and its layers in fields; *Copy* and *Remove* stand below them, and *Undo* takes
one step back. The fields and *Edit the mask set as text* are the same mask set: a change in one shows in the other.

The masks of a process are not taken from the mask set. They are stretches along the cut that you type in Process. When
you change a line in *Masks*, change its stretch in *Process* as well, or the picture there stays as it was.

The picture is the layout viewer that also shows finished chips: the wheel zooms, dragging moves it, the bar in the
corner is the scale, and layers can be hidden. *Show the smallest part* goes to the thinnest line of all masks.

For a row of equal nanowires between two common pads take **one** *Nanowire with contact pads* and set
*Number of wires* and *Pitch of the wires* (the distance from one wire to the next); the pads grow with the row. In a *Cantilever
with anchor* and a *Bridge* the plate covers the anchor opening on every side; *What the devices are* says how long
the beam is from the edge of the plate and from the edge of the opening.

| Rule | Meaning |
|---|---|
| `width` | No line is narrower than the value |
| `space` | No gap is narrower than the value |
| `enclosure` | The second layer lies inside the first, with at least the value on every side |
| `overlap` | The two layers overlap by at least the value |
| `separation` | The two layers stay at least the value apart |

Results: *failed*; *passed* (only if your lab confirmed the value, with a source); *to review* (no fault
found, but the value is not confirmed); *not run* (no value, or nothing drawn). *Show* and *Next place* beside the
number of findings move the picture to the places, which are red there. KLayout, an open-source layout program, does all
the geometry. The rules look at the drawing before the size correction below.

When the profile in tab 01 has a smallest width or a smallest gap, *Take the rules of the profile* makes a rule of it
for every layer. Save the mask set to keep them. When the value in the profile changes later, the button comes back.
When the profile no longer has the value, the window names the old rule, and the button takes it out.

Two masks never lie exactly on top of each other. Put the largest shift of your mask aligner into
`alignmentToleranceUm`, and set `includeAlignment` in an `enclosure` or `separation` rule: the shift is then
added to the value.

Below the rules stand warnings about things that no rule finds:

* The mask file has a grid of 0.001 µm. A shape that is smaller is gone in the file; so is a line that the size
  correction or the scale of its layer takes away, also when it is a finger or a lead that hangs on a wider shape.
  The warning names the first place, and the export refuses until the shape is larger or removed.
* Two devices that touch or overlap on one layer become one shape; so do two that the size correction of the layer
  makes so wide that they touch. The warning names both and the place. If you
  want that, write the pair into the mask set: `"joined": [["finger1", "pad2"]]`.

`wafer` describes the wafer and the chip size. The workbench then counts the whole chips inside the usable
circle.

Three corrections per layer, applied in this order:

1. `biasUm` moves **every edge** outwards. A line becomes wider by **twice** the value.
2. `polarity` swaps drawn and empty areas inside the mask field.
3. `scale` enlarges the pattern.

A back-side mask is given in the same x positions as the front side, as if you looked through the wafer. Ask
your mask shop whether it needs the mirrored pattern.

*Export GDS and read back* writes `.wafersmith/runs/microfab-masks-<id>/maskset.gds`, reads the file again
and compares every layer with the drawing. The window stays open and says where the file is and how the rules
ended: a rule that failed does not stop the export, so read the warning. *Results*, *Review* lists every rule of the
file. *Open in KLayout* opens it and closes the window. The same mask set always gives the same file. GDS cannot store a
shape with a hole, so such a shape (a ring) is written with a cut line; its corners are rounded to the 1 nm
grid. Positions up to 300 mm are accepted.

The route `masks/import` reads GDS, OASIS and DXF shapes into a mask set. There is no button for it yet.

## Run cards

A run card is the list you take into the cleanroom: one row per step, with the planned values and fields for
the actual values, the operator, the date, the status and what was different. Write actual values as
`name = value`, with a semicolon between two values: `temperature = 1049; time = 62`. The status is *to do*,
*done*, *skipped* or *done differently*, on the screen and on paper. For *done differently*, first write down
what was different, in the field below the status. If the process changed after the card was made, the card says so.
*Print* hands the card to the print window of your computer. *Rename* gives the card another title. *Move to trash* asks
first; *Project trash…* in the menu *File* brings the card back.

`mnt/lab.json` can list your machines with their limits (highest temperature, thickest film). A step above the
limit of its machine then shows a warning on the card. There is no form for this file and none for photos yet:
the HTTP routes `lab` and `runs/{id}/row` accept them, photos as paths of files inside the project.

If the project also has a simulation or a chip build, a change of the process or the masks marks that older
result as out of date. The lab profile and the run cards change no result.

## Sensor read-out

The calculator "Bridge sensor read-out" (area Design) finds the gain that fills the analogue-to-digital
converter (ADC), the noise of bridge and amplifier, the ADC step, and the smallest change of the measured
quantity you can see. The amplifier is described by its data-sheet numbers. The workbench does not simulate the
amplifier circuit together with the sensor.

## How it was checked

- `tests/daemon/test_mnt_process.py`, `test_mnt_masks.py`, `test_mnt_api.py`: calculation, files and routes.
  One test takes each of the ten projects from *Start* to the finished run card: every step, every listed
  calculator with its example, every mask device, rules, GDS export and reading it back.
- `app/src/components/mnt/MntWorkbench.test.tsx`: the screen.
- Results were compared with separate calculations: a numerical solution for the resistance of a meander,
  KLayout shapes for wet etching and conformal films, stepwise integration for oxide growth, and hand
  calculation for the area of every device.

Nothing was compared with a real wafer, and no cleanroom has reviewed the example processes.

## HTTP routes

All under `/api/v1/mnt` (see `mnt/api.py`): `calculators`, `calculators/{id}`, `calculators/{id}/examples`,
`materials`, `materials/adopt`, `showcase`, `process`, `process/kinds`, `process/simulate`, `masks/library`, `masks`,
`masks/preview`, `masks/export`, `masks/import`, `lab`, `runs`, `runs/{id}`, `runs/{id}/row`,
`runs/{id}/title`, `runs/{id}/trash`, `runs/{id}/print`. Wrong input, or a file that somebody else changed in the meantime, gives status 400
with a sentence that says what is wrong. When `app.py` passes `guard=trusted_suite_request`, every POST and PUT must
come from the IDE.
