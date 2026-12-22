# MNT course: ten example projects

Teach yourself with the MNT workbench (**Microfabrication → 04 · MNT workbench**). Every project follows the
life of a device: design numbers, process, masks, making (run card), measuring. Work through them in order;
each one adds one idea. No cleanroom is needed to do them on the screen.

How to use a project:

1. Make a new, empty project for each example. **Projects** → *Start with this process* writes the steps into
   the file `mnt/process.json`. It never overwrites a process you already have.
2. **Process**: click through the steps or use the arrow keys. Read *How it is drawn* under the picture. A
   yellow box is a warning; the example processes have none. Switch *Show* to the back side or the whole wafer
   when a step works on the back.
3. **Design**: run the calculators of the project (in the **Projects** list you can open them directly).
   *Example* fills in a case with a known answer. *Check known answers* runs all examples of the calculator on
   your computer and shows any difference. Each calculator keeps what you type, also after you close the
   window. An example over your own numbers can be taken back with *Bring back my numbers*. *Keep in project*
   writes a result with its inputs into a file of your project.
4. **Masks**: add the devices of the project. Set the rule values your lab gives you; until then the result
   says *to review* or *not run*. Save, then export the GDS file.
5. **Make**: create a run card from the process. Fill in what really happened.
6. **Design**, area *Measurement evaluation*: turn measured data into results.

Every number says where it comes from: `formula`, `simulated`, `measured` or `confirmed`. Nothing here
approves a process, a device or a person for a cleanroom; your lab does that.

| # | Project | You learn | Calculators | Mask devices | Measurement evaluation |
|---|---|---|---|---|---|
| 1 | Thin-film resistor test piece | Masks, sheet resistance, measuring | Film resistor: sheet resistance and resistance; Film resistor: length for a target resistance; Temperature coefficient of resistance (linear); Thermal oxidation of silicon (Deal–Grove); Deposition time | Straight resistor with pads; Four-terminal (Kelvin) resistor; Van der Pauw cross; Transfer-length (contact resistance) structure; Alignment cross and boxes | Four-point probe sheet resistance; Van der Pauw sheet resistance; Transfer length method (contact and sheet resistance) |
| 2 | Microheater with temperature sensor | Heat, lift-off, calibration | Film resistor: sheet resistance and resistance; Temperature coefficient of resistance (linear); KOH etching of (100) Si: mask opening and membrane width; Square membrane (clamped plate) under pressure | Heater / resistor meander; Straight resistor with pads; Membrane with KOH backside opening; Alignment cross and boxes | Four-point probe sheet resistance; Uncertainty budget (GUM) |
| 3 | Cantilever | Etching, release, vibration | Cantilever: bending under a load; Cantilever: natural frequencies; Beam finite elements: deflection, f1 and mesh check; Film stress from wafer bow (Stoney) | Cantilever with anchor; Alignment cross and boxes | Step height from a surface profile; Peak fit (Gaussian or Lorentzian) |
| 4 | Silicon-membrane pressure sensor | The complete journey, as in the lab course | Thermal oxidation of silicon (Deal–Grove); Doping depth after diffusion; KOH etching of (100) Si: mask opening and membrane width; Square membrane (clamped plate) under pressure; Piezoresistive full bridge on a membrane; Film resistor: sheet resistance and resistance | Membrane with KOH backside opening; Piezoresistor Wheatstone bridge on a membrane; Bond pad with passivation opening; Alignment cross and boxes; Vernier scale pair | Four-point probe sheet resistance; Step height from a surface profile; Uncertainty budget (GUM) |
| 5 | Capacitive accelerometer | Deep etching, comb drives, damping | Accelerometer (spring and proof mass); Comb drive: force and capacitance; Squeeze-film damping of a rectangular plate; Capacitive readout (parallel plates); Pull-in (snap-down) of a parallel-plate actuator | Comb drive; Bond pad with passivation opening; Alignment cross and boxes | Peak fit (Gaussian or Lorentzian); Uncertainty budget (GUM) |
| 6 | MOS capacitor | Oxide, interfaces, capacitance curves | Thermal oxidation of silicon (Deal–Grove); MOS capacitor | MOS capacitor dot; Alignment cross and boxes | Uncertainty budget (GUM) |
| 7 | Nanowire sensor | E-beam, size effects, contacts | E-beam proximity correction of a line/space test pattern; E-beam writing time; E-beam dose test plan; Nanowire surface depletion; Film resistor: sheet resistance and resistance | Nanowire with contact pads; Alignment cross and boxes | Line width from a profile; MOSFET values from a transfer curve |
| 8 | Ring resonator | Waveguides, photonics run | Slab waveguide (TE modes); Ring resonator (all-pass); Directional coupler; Grating coupler (first order) | Ring resonator with bus waveguide; Alignment cross and boxes | Peak fit (Gaussian or Lorentzian) |
| 9 | Optical filter from thin films | Deposition, ellipsometry | Thin-film stack (transfer matrix); Quarter-wave anti-reflection coating; Deposition time | none (no mask needed) | Film thickness from repeated readings; Peak fit (Gaussian or Lorentzian) |
| 10 | Pressure sensor with its read-out | Sensor, amplifier, resolution | Square membrane (clamped plate) under pressure; Piezoresistive full bridge on a membrane; Bridge sensor read-out: gain, noise and resolution | Membrane with KOH backside opening; Piezoresistor Wheatstone bridge on a membrane; Bond pad with passivation opening | Uncertainty budget (GUM) |

## Questions to answer per project

1. **Resistor.** Which mask feature sets the number of squares? How much does a 10 % thickness error
   change the resistance, and how does the Kelvin structure remove the contact resistance?
2. **Microheater.** Why does the backside window have to be wider than the membrane? (Use the
   KOH calculator: the side walls are 54.74° steep.) Which temperature coefficient of resistance (TCR)
   would you trust, and why must it be calibrated on your own film?
3. **Cantilever.** How far must the HF release reach, and what does the table "mesh check" of the
   finite-element calculator tell you about the textbook formula for the resonance?
4. **Pressure sensor.** Trace the membrane thickness from the KOH depth and the wafer thickness in the
   cross-section. Where do the piezoresistors have to sit for the largest stress, and which junction
   depth does the boron step give? Why does the back need silicon nitride
   for the long KOH etch, and why must the front with its aluminium be sealed in a holder?
5. **Accelerometer.** When does the air film between the plates (squeeze-film damping) brake the mass
   most? How close may the drive voltage come to pull-in?
6. **MOS capacitor.** Grow the oxide with Deal–Grove; then compare accumulation capacitance and flat-band
   voltage from the MOS capacitor calculator with your measured C–V curve.
7. **Nanowire.** What dose does a dense pattern need after proximity correction, and how long is the
   write? At which surface potential does the wire pinch off?
8. **Ring resonator.** What gap gives critical coupling, and how does the free spectral range follow from
   the circumference?
9. **Optical filter.** How does the reflectance peak grow with the number of quarter-wave pairs, and what
   thickness error shifts it by 5 nm?
10. **Sensor read-out.** Which amplifier gain fills the ADC, and is the resolution limited by noise or by the
    ADC step?

## What only the lab can do

Rule values, limits of machines, process times and the decision to run anything come from your lab and its
staff. Enter them as *confirmed* with their source; until then the workbench shows *to review* or *not run*.

## What was checked, and what was not

An automatic test takes each of the ten projects from the start button to the finished run card, and the known
answers were calculated again in separate scripts (see [README](README.md)). The example processes are for
learning: no cleanroom has reviewed or run them. Larger simulators for the process in three dimensions, for
semiconductor devices and for light (ViennaPS, DEVSIM, Meep) are not part of the workbench.
