# RTL → GDSII in NanoMuck: coverage, gaps and parameter ownership

Status as of NanoMuck 0.5.0-rc.1 with LibreLane 3.0.14 and the SKY130A PDK
(open_pdks `8afc834`) in the managed WSL runtime (sections 1 to 6 were last reviewed against 0.3.0;
section 7, the pipeline record and the layout viewer, describes 0.5.0-beta.1). This document distinguishes
what runs, what you can change, what you can inspect, and what is still missing.
A finished flow, a generated GDS or zero reported DRC/LVS counts are **not**
tapeout readiness.

## 1. What the IDE runs today

| Stage | Tool | How it is driven | Inspectable in the IDE |
| --- | --- | --- | --- |
| RTL lint/simulation | Verilator | Search (Ctrl+Shift+P) for **Simulate RTL**; Characterization → RTL lint | Log, VCD waveform |
| Synthesis | Yosys (LibreLane step `Yosys.Synthesis`) | Build ASIC | Mapped netlist, gate schematic, native Yosys |
| Floorplan → routing → STA | OpenROAD (LibreLane Classic, 80 steps) | Build ASIC / Build to step | Every step directory (search (Ctrl+Shift+P) for **Inspect ASIC run steps**) |
| DRC / LVS / antenna | Magic, KLayout, Netgen (LibreLane checkers) | Build ASIC | Step reports, flow metrics |
| Layout viewing | KLayout, OpenROAD GUI (embedded) | Output tabs | Native session inside the IDE |
| Analog block | Xschem, ngspice, Magic, Netgen | Analog/layout labs | Waveforms, DRC/LVS logs |
| Chip assembly with pads | LibreLane `Chip` flow (pad ring, core ring, seal ring, filler, density) | **Chip & pads** workflow (see §4) | Same step inspector |
| ASAP7 (learning only) | OpenROAD-flow-scripts, pinned `a0baaef` | Build ASIC on an `asic.flow: "orfs"` project ([PDKS.md](PDKS.md#asap7-learning-only)) | Log, metrics, GDS/DEF/ODB; no step inspector |

## 2. Parameters: who owns what

Every LibreLane variable is now reachable, and each has one owner, so nothing is
silently overridden.

| Owner | Where to set it | Examples |
| --- | --- | --- |
| Design identity and sources | Project settings → RTL inputs | `DESIGN_NAME`, `VERILOG_FILES`, include dirs, defines, `SYNTH_PARAMETERS` from the parameters of the top module |
| Target | Project settings → Digital ASIC build | `PDK`, `STD_CELL_LIBRARY` |
| Timing intent | ASIC build → clock / SDC | `CLOCK_PORT`, `CLOCK_PERIOD`, `PNR_SDC_FILE`, `SIGNOFF_SDC_FILE` |
| Floorplan geometry | ASIC build → die area | `DIE_AREA`, `FP_SIZING` |
| Common tuning | ASIC build → tuning | `FP_CORE_UTIL`, `PL_TARGET_DENSITY_PCT`, `SYNTH_STRATEGY` |
| **Everything else (user-owned)** | ASIC build → **Advanced LibreLane variables** | PDN pitches and widths, routing adjustments, antenna/diode strategy, CTS, resizer margins, checker enables, pin placement mode, … |
| Pads and macros | Chip & pads planner | `PAD_*`, `MACROS` |

The advanced editor reads the catalogue from the installed LibreLane itself
(410 variables for Classic in 3.0.14). It shows type, units, default and the
steps that consume each variable, and type-checks every value against that
installation before a build. Project-relative file paths are copied with the
design inputs. Complex structured types (for example `Dict[str, Instance]`) are
flagged; edit those in a native LibreLane config. Any numeric or enumerated
variable can also be swept in **Build experiments**.

Reading the catalogue changes nothing in the project. NanoMuck runs its own helper from a temporary
folder it creates, never from the project. The tools start through Nix, also here and in a build, so Nix
can renew its package index and download small helper programs
([the internet after setup](user-guide/RUNTIME_SETUP.md#the-internet-after-setup)). If part of the
LibreLane environment is missing (for example after a Nix garbage collection), Nix may download or build
it during this read, with no time limit, as in 0.5.0-beta.1; tool version checks and the chip planner's
reading of the core's ports with Yosys run the same way.

An opt-in, `NANOMUCK_NIX_OFFLINE_READS=1` in the service's environment, off by default and **not yet
checked on a real managed runtime**, changes these three reads: Nix is told not to download or build,
the catalogue read and the port read give up after three minutes and a version check after two, and a
view whose environment is missing says so. Run runtime setup (**Setup and health**) then, which
downloads it again. Version checks and the port read pass the settings through `NIX_CONFIG`, which by
itself does not rule out an attempt to fetch a missing flake input; the time limit bounds it. Runtime
setup run with this version keeps the tool environments from garbage collection in either setting. A
build job runs Yosys and the other tools without these limits.

## 3. Seeing and debugging every step

* **Inspect ASIC run steps** (search with Ctrl+Shift+P) lists every LibreLane step with status,
  runtime, the exact recorded subprocess command (`COMMANDS`), its
  `config.json`, logs, `state_in/out` and reports. Each file opens in an IDE tab.
* **Debug run**: the ASIC flow panel can stop after any step (`--to`) so that
  floorplan or placement problems can be examined without a full build. A partial
  run is labelled partial and never treated as a finished build.
* **Terminal** (Ctrl+`): a real shell in the project inside the EDA runtime,
  with `PDK_ROOT`, `PDK` and `STD_CELL_LIBRARY` set. `librelane-python` and
  `librelane-shell` give LibreLane's exact tool environment. Opening it runs nothing the project
  ships: its helpers start with an isolated Python, and `.wafersmith/tools/bin` is last on `PATH`.
* Per step, *Eject* writes the step's exact tool command and environment to
  `eject-run.sh` without running it (`librelane.steps eject`). *Re-run* executes
  only that step into a new directory (`librelane.steps run`). On WSL, the run's
  former scratch path is re-pointed at the copied outputs so recorded absolute
  paths resolve.
* **DRC findings at their location.** When a Magic, KLayout or fill DRC check in the
  build checklist is not clean, *Show locations* lists every finding from the run's marker
  databases (`reports/*.lyrdb`) with its rule, cell and box in µm. A finding inside a cell,
  for example a pad, has its place on the chip and its place in the cell. Opening one starts
  KLayout inside the IDE on the final GDS with the marker database loaded in its marker
  browser, the view zoomed to that place and a frame around it.
* **Clock domains and resets (structural CDC)** is a build check. Yosys elaborates and
  flattens the RTL; NanoMuck finds the clock domains, every flip-flop whose data
  depends on another domain, two-flop synchronisers, and asynchronous resets that do not
  end in step with the clock. An unsynchronised crossing *fails*, and the text says why:
  logic in front of the first flop, no second flop behind it, or something else that reads
  the first one. Several synchronised bits (a possible bus) and a reset that ends at any
  time are *review*. It is
  structural only: it cannot prove a handshake, Gray code or FIFO protocol. Registers
  inside hardened blocks are checked in each block's own build.
  * *Two flops in a row* counts bit by bit, also as a shift register. No logic may stand in
    between and nothing else may read the first flop. A synchronous reset in front of a flop
    is no logic when it belongs to the flop's own clock. When only an output of the design
    shows the first flop, too, the check is *review* and names the output: take it from the
    second flop.
  * *Resets.* Two or more flops in a row that bring the end of a reset to their clock are no
    finding, also as a shift register and active high: all of them are reset at once by the
    same signal, the first takes over a constant that is not its reset value, and only the
    second reads the first. What they reset is no finding either, as long as it has the same
    clock. Every other flop with an asynchronous reset is *review* and is named: reset from an
    input, from another clock (a word of a memory included), or by logic. A reset that comes out
    of an own block, or out of something that cannot be read, is not judged. The clock and reset
    review judges resets in the same way.
  * *Memories.* A memory that is never written is a table: no finding. A written memory
    belongs to the clocks of its write ports. One that is written with one clock and read
    with another is *review* and never *passed*: the check names it with both clocks, file
    and line, and says what goes between the two clocks through two flops. It can be right,
    in a FIFO. Pointers that cross without two flops *fail*. Memories of one clock are named
    in the text, so that you see that they were looked at.
  * *A value that goes straight into a memory of another clock* fails when nothing in the
    design can keep it still: the memory then also takes it while it changes. When a signal
    goes between the two clocks through two flops (a handshake), or when both clocks are made
    from one (a gated or divided clock), it is *review*: confirm that the value stands still
    when the memory takes it. A shared enable makes no two clocks into one. When it cannot be
    told which input of a gate is the clock, the text says so.
  * *Gray code* is recognised when it is written as `n ^ (n >> 1)`. Another way, for example
    a table, reads as "no Gray code was found". Whether the number moves by one step at a
    time is not checked.
  * *What it cannot read* is named and makes a *review*: a latch, a memory that is written
    without a clock, a module without its contents. The chip's own blocks are named too, as
    not looked inside, and change nothing. Inputs are not judged here: the clock and reset
    review does that, with the clocks that you name for them.
* **Start values without a reset** is the check beside it. `reg x = 1` and `initial` work in
  an FPGA, which loads them when it starts. A chip has no such moment: the register starts at
  random. The check names each register that has a start value and no reset, and is *review*:
  give it a reset, or write down why any start value is good. *(maybe)* means that
  something else than an input alone chooses the zero, so it can be a reset or not: look at it.

### Build acceptance (fail-closed)

A LibreLane exit code of 0 only says the configured steps ran without raising. A
user can disable a checker (`RUN_LVS=false`), skip its step, or switch off its
`ERROR_ON_*` variable, and the flow still exits 0. NanoMuck therefore
**accepts** a finished build only when every required check has recorded its own
result in `final/metrics.json` and that result meets LibreLane's *default* policy.
A missing result is never a pass, and user `ERROR_ON_*` overrides do not change
acceptance.

| Check | Metric | Rule |
| --- | --- | --- |
| Routing DRC | `route__drc_errors` | must be 0 |
| Power-grid connectivity | `design__power_grid_violation__count` | must be 0 |
| GDS XOR (Magic vs KLayout) | `design__xor_difference__count` | must be 0 |
| Magic DRC | `magic__drc_error__count` | must be 0 (chip builds: chip DRC policy) |
| KLayout DRC | `klayout__drc_error__count` | must be recorded; findings are *review* (LibreLane default `ERROR_ON_KLAYOUT_DRC=False`; chip builds: chip DRC policy) |
| Illegal overlaps | `magic__illegal_overlap__count` | must be 0 (chip builds: chip DRC policy) |
| LVS | `design__lvs_error__count` | must be 0 |
| Setup timing | `timing__setup__ws__corner:*` | slack ≥ 0 at `SETUP_VIOLATION_CORNERS` (default `TIMING_VIOLATION_CORNERS`, `*tt*`); other violating corners are *review* |
| Hold timing | `timing__hold__ws__corner:*` | slack ≥ 0 at `HOLD_VIOLATION_CORNERS` (default all corners) |
| Setup and hold without a path | a slack of 1e30 or more: the tool timed no path | never a pass. No checked corner timed is *missing* and blocks (most often the clock reaches no register); one of several is *review*, and the check names it. In a design whose cell count shows neither registers nor macros it is *review*: a person can accept it |
| Timing constraints | OpenSTA `check_setup` in the post-route STA `checks.rpt` (every corner) | must report no unclocked registers, unconstrained endpoints, inputs missing `set_input_delay` or combinational loops. Otherwise those paths were never timed and the slack above does not cover them. With no project SDC, LibreLane's generic defaults apply and the check is *review* |
| Antenna, max slew, max cap | `route__antenna_violation__count`, … | advisory: findings are *review* |
| Seal ring, metal fill (chip) | step performed? | advisory today: reported as *not performed*; a shuttle profile will require them |

The result is a checklist on the ASIC flow panel. Each check shows passed, failed,
missing, review or not performed, and links to the LibreLane step that produces it.
The same record is written to `wafersmith-build-evidence.json` in the run
directory and stored with the job. A build that is not accepted is reported as
failed (category `evidence`), but its GDS, metrics and reports remain inspectable.
A build that LibreLane ended with an exit code other than 0 is judged in the same way, as far as
its steps left a result, and is never accepted: checks it did not reach are *not performed*.
A step LibreLane skipped is recognisable because its directory has no `COMMANDS`
or log; the detail says so.

Build acceptance is not foundry or shuttle signoff. Target-specific requirements
belong to a shuttle profile (see the roadmap).

#### Timing constraints

Without an SDC, LibreLane times every input and output against the same generic
assumption. By default each is delayed by 20 % of the clock period, with 0.25 ns
uncertainty and a 33 fF load. That assumption is not the interface of the devices the chip
connects to, so the checklist shows it as *review*.

A build takes its times only from the file in `asic.sdc`. The table **Times outside the chip** in
**Project settings**, **Digital verification** makes such a file: each input and output has a smallest and a
largest time in ns. The window shows the SDC text and says which times the build uses now.
**Use these times in the chip build** saves the settings, writes the file (`constraints/<top>.sdc` or the
one in `asic.sdc`) and enters its name. A file with another text is replaced only after a question and goes to the
trash of the project. After a later change in the table press the button again: until then the build uses
the old file, and the window says so. Every port needs its times first. A second clock gets no period this way;
the text names it, and its `create_clock` line has to be written by hand. The file also has the limits of the process
kit (how slow an edge may be, how much one output may charge, the load of an output), as the file from the ports below.
It has one general value for how steep the inputs are. Builds for ASAP7, for wafer.space and for a chip with
pads have timing files of their own and do not use the table.

**Create timing constraints (SDC)** (search with Ctrl+Shift+P) writes `constraints/<top>.sdc` from the
design's real ports, which Yosys elaborates. It then sets `asic.sdc` to use that file. When a
file is there already, the command uses it if it fits the ports, and asks before it writes over
one that the project uses or that somebody wrote. The old file goes to the trash of the project.
The new file is commented:

* the clock;
* a prepared line for every other input that clocks registers, such as `rclk` in a FIFO with two clocks. NanoMuck does
  not know its period, nor how the clocks fit together, so the line starts with `#` and has `<ns>` in the place of the
  period. The window names the clock. Until you fill the line in, its registers have no clock, and a build is not
  accepted. Such an input gets no input delay: as data of the first clock it would only look timed;
* the limits of LibreLane's own timing file, see below;
* input delays;
* reset inputs, with a suggested `set_false_path` for an asynchronous, internally
  synchronised reset (not applied);
* output delays and loads.

Every value is marked as an assumption for you to replace. Once a project SDC is in use, the
`constraints` check fails if any port or register is left unconstrained. For example, a
file with only `create_clock` fails with "2 input ports missing set_input_delay
(enable, rst_n); 8 unconstrained endpoints (count[0] …)". Before this check, that build
was accepted with passing setup and hold.

**What a project SDC replaces.** LibreLane reads the project SDC in place of its own `base.sdc`. What
`base.sdc` sets is then gone when the file does not set it. For `sky130A` with `sky130_fd_sc_hd` these are
`set_max_transition` 0.75 ns, `set_max_capacitance` 0.2 pF, `set_max_fanout` 10, a derate of 5 %,
`set_driving_cell` `sky130_fd_sc_hd__inv_2/Y` and `set_load` 0.033442 pF. The two IHP kits name no limit
for transition and capacitance; their driving cells are `sg13g2_buf_4/X` and `sg13cmos5l_buf_4/X`, with
a load of 0.006 pF. **Create timing constraints (SDC)** writes these values for the three processes. A limit that the project
sets under Key parameters (such as `MAX_FANOUT_CONSTRAINT` or `TIME_DERATING_CONSTRAINT`) is written with that number. For
`gf180mcuD` they were not read from the kit yet, so the file has only the derate, the fanout, an input
transition of 0.15 ns and a load of 0.033 pF. The timing file of a new project (`ide/projectStarter.ts`)
has the same limits with the same numbers; `tests/starter-timing-cases.json` holds both to it. When the project SDC stands in the editor, a note above it
lists which of these limits it has and which not. A file with loops, conditions or `source` can have a
limit that is not seen there: the note then says *not known*. Synthesis is not affected: it takes its
load, driving cell, fanout and transition from the LibreLane configuration, not from an SDC.

**The clock period stands in two places.** `asic.clock.periodNs` becomes `CLOCK_PERIOD`, which synthesis
uses. Placement, routing and every timing step read the project SDC. The window changes both in one step
(`ide/clockChange.ts`): it shows the old and the new line first, writes the file before the settings and
puts the file back when the settings cannot be saved. Only one plain number of one `create_clock` is ever
changed (`timing_file.py`). Variables, expressions, several or generated clocks, `-waveform`, `set_units`,
loops, conditions and `source` are left to the person. When both numbers are known and differ, Problems
has an entry, the build asks before it starts, and its log says it. `-period $::env(CLOCK_PERIOD)` in the
file takes the number of the settings, so the two cannot differ. Build experiments that vary the period
need this form ([Experiments](EXPERIMENTS.md)).

Chip projects are refused here; their constraints come from the pad plan. The pins of a chip
have other names than the ports of the design inside (`clk_pad`, not `clk`). So the build
compares the names in `get_ports` with these pins. A file that names other ports is not used:
the clock and the I/O timing come from **Chip & pads**, and the build log and the record of the
build say so. When no clock pin is chosen there, the build takes the input pad that carries the
clock of the design. When there is no such pad, the plan and the build log say that no register
is timed. A file that names the pins is used as it is. A file with variables, patterns or
loops cannot be compared. It is used too, with a note in the log.

**Chip & pads** then offers **Make a timing file for the pads**: the text of your file with the names of
the pads. You read it first. The button writes a new file, `constraints/<chip top>.sdc` or the next free
name, and enters it in `asic.sdc`; the old file stays. Lines for ports without a pad are listed and left
as comments. The lines for loads, input edges and driving cells are left out as well, because they
describe ports inside the chip: the load and the driver of **I/O timing assumptions** take their place. A
`create_clock` line without `-name` gets the name of its old port, for example `-name clk`: without it the clock
would be called after its pad, and the lines with `-clock clk` would find none. There is
no offer for a file with variables, patterns, loops or the names of cells and registers.

The new file brings its own clock. When the settings name another period, the offer says both numbers
before you press the button. Afterwards the page says which clock the chip gets, and **Make the clocks
equal** asks which of the two shall count ([one clock in two places](user-guide/ASIC_FLOW.md#one-clock-in-two-places)).

## 4. Chip-level integration (pads, ESD, pinout, power)

A block GDS is not a chip. A chip also needs a padframe, ESD, supply pads and
a power connection from pads to core. With the installed tools:

| Need | Real mechanism | NanoMuck support |
| --- | --- | --- |
| I/O pads with ESD | `sky130_ef_io__gpiov2_pad_wrapped` (foundry pad, built-in ESD clamps) | Pinout planner instantiates it per digital pin |
| Output stage ("totem pole") | gpiov2 drive mode `DM=110`: strong-1/strong-0 push-pull, per the PDK Verilog model | Per-pin drive mode: push-pull, open-drain (`100`), open-source (`101`), weak pull variants, input-only |
| Analog pins | `sky130_ef_io__analog_esd_pad` / `analog_noesd_pad` | Analog pins must use an analog pad; the no-ESD variant needs an explicit acknowledgement. Not yet exercised by a real chip build |
| Supply pads with clamps | `vccd_lvc_clamped`, `vssd_lvc_clamped`, `vddio_hvc_clamped`, `vssio_hvc_clamped`, `vdda_hvc_clamped`, `vssa_hvc_clamped` | Planner requires all six domains whenever gpiov2 pads are used (the ring carries every rail) |
| Pad ring assembly | LibreLane `OpenROAD.PadRing` (`place_pad`, corners, fillers, `connect_by_abutment`) | Generated `PAD_SOUTH/EAST/NORTH/WEST`, fillers, corners |
| Pad sites | Not in this PDK's LEF | Supplied through LibreLane `PAD_FAKE_SITES` (no PDK edits) |
| Pad orientation | `sky130_ef_io` cells are drawn with the bond pad at the top and the core-side pins at y = 0, the opposite of OpenROAD's default IO-row convention | The generated `PAD_CFG` rotates every IO site row by 180° (`make_io_sites -rotation_* R180`), so bond pads face the die edge and the corner cell (drawn as the top-right corner) fits all four corners. A fail-closed **pad orientation** check verifies every placed pad from the final DEF |
| Ring-bus alignment | Ring buses are at the same distance from the *outer* edge in every ring cell, including the 13 µm taller wrapped gpiov2 | The `PAD_CFG` aligns each placed pad's outer edge with its row's outer edge, then sources LibreLane's own `pad_cfg.tcl` |
| Pad timing views | PDK Liberty exists only for gpiov2 | gpiov2 Liberty per corner (tt 3.3 V, ss 3.0 V, ff 5.5 V VDDIO); an **interface-only** Liberty (pins, no timing) is generated from the LEF for supply pads |
| Chip-level I/O timing | LibreLane base SDC variables | User-owned `chip.ioTiming`: 5 pF output load, 20 % I/O delay budget, `buf_16` off-chip driver model; pad ports declared by direction |
| Pads → core power | `PDN_CORE_RING` + `PDN_CORE_RING_CONNECT_TO_PADS` | Enabled with explicit ring width/spacing/offset (overridable) |
| Seal ring | PDK `seal_ring_generator/sky130_gen_sealring.py` (Caravel's `advSeal_6um`) | Generated for the die when the chip is generated (`-outer`: outermost 6 µm, pad ring inset by 6 µm) and placed by `KLayout.SealRing`. Magic DRC uses the generator's abstract view, as Caravel does; KLayout DRC checks the full ring. **Required** in build acceptance when enabled (default) |
| Metal fill | PDK `generate_fill.py` (Magic wafflefill), default on | Generated, then fragments below minimum width/area removed (tile seams) and fill thinned on any layer above 55 % density (the generator alone over-filled li1 on the reference chip). Filler closer to metal of 3 µm and more than the foundry allows there (`m1.3ab`, `m2.3ab`, `m3.3cd`, `m4.5ab`) is taken away. **Verified** by running the foundry KLayout deck on a copy with fill (datatype 99) merged into the drawing layers, because the deck reads drawing datatypes only. Magic DRC skips the fill cell (pre-fill check) because Magic misreads datatype 99 under the standard tech |
| Pattern density | PDK `met_min_ca_density.lydrc` | Enabled for every chip build (LibreLane's `KLayout.Density` otherwise skips): clear area ≥ 40 % per layer, a **required** check |
| Power-up / pad enables | No POR cell in this PDK; `ENABLE_H`/`HLD_H_N` tied to each pad's `TIE_HI_ESD` | **Power-up check**: the generated pad configuration is simulated with the foundry's power-aware I/O models (Icarus Verilog) in both supply orders, with core outputs undefined until `chip.resetPin` is applied. It reports the board requirement (VCCD no later than VDDIO, reset held until both are stable) and fails if outputs never become defined |
| Electrical design rules at pads | LibreLane applies core std-cell slew/cap/fanout limits everywhere | Violators split into pad-ring pins (bond pads with the off-chip load, ring AMUXBUS) and core pins, with corners. Core pins are told by the [wires they are on](characterization-and-signoff.md#wires-over-a-limit); advisory, as in LibreLane |

### The size of the chip

The pads stand on the four sides between the corner cells, so they decide how small a chip can be.
**Chip & pads** offers two sizes and takes any other one:

| Choice | What it does |
| --- | --- |
| **Fit die to pads** | A square chip with room for every pad on the side where it is now: the first size that fits, in steps of 10 µm from 1000 µm on |
| **Spread pads evenly** | Moves pads from the fullest side to the emptiest and takes the smaller size that is then enough. It is offered only when the chip gets smaller. Supply pads stay |
| The four numbers of the die | Your own size. A larger chip leaves more room for the design and costs more |

A side can have enough length for its pads and still be too short: a `gpiov2` pad is 211 µm deep and
the corner cell 200 by 204 µm, so two pads right beside a corner can overlap. NanoMuck keeps 3 µm
free between them there. That number is a cautious choice: a whole chip with 3.035 µm passed every
layout check, and less was not tried. Where less is free, the plan is *Not buildable yet*. It names
the two pads, says whether they overlap or how much stays free, and names a size that is large enough.

That size is no lower limit: a larger chip can be too small again. The chip tool puts whole
micrometres between the pads and shares the rest between the two ends of a side. A larger chip has
more room at the ends, until the gaps between the pads grow by 1 µm and take it back. With 11 pads on
two sides that meet, 1360 µm fit, 1362 to 1369 do not, and 1370 fit again. Each size that you type is
checked at once, and a line below the four numbers says whether the pads fit.

Up to 0.5.0-rc.8 the plan said *Plan is valid*, and the build stopped at the pad ring with
`PAD-0002`, "are touching, but are connected to different nets". A build that starts with such a plan
stops before the chip tool, and its message has the button **Open Chip & pads**.

### DRC policy for chip builds

LibreLane's own DRC failure switches are disabled **only** for chip builds and
replaced by NanoMuck's location-aware check (`wafersmith-drc-scope.json` in
the run directory). Every finding is located against the placed pad cells from the
final DEF (inside a pad cell, at a seam within 1 µm of a pad outline, or elsewhere):

* **KLayout DRC** sees the full foundry geometry. Findings strictly inside a foundry
  `sky130_ef_io` cell are reported by rule and never waived. Findings at seams or
  anywhere else **fail** the build. KLayout names only one place for a finding in a cell
  that stands in several places. NanoMuck looks for the others in the final layout: when
  one of them is not inside a pad cell, or they cannot be looked up, the finding **fails**.
* **Magic DRC** checks the pad cells as the PDK's simplified (`maglef`) views, as the
  Caravel harness does. Those views give findings that the real cells do not have (for
  example `nwell.4`: the taps are not in the simplified view). Every Magic finding at a pad
  seam or inside a pad is therefore checked again on the real layout, automatically:
  Magic loads the foundry geometry and checks the place with 3 µm around it, once in the
  chip and once in the foundry's own pad cell alone (`wafersmith-window-drc.tcl`/`.log`).
  This uses the complete rule set `drc(full)`. Magic's default, `drc(fast)`, does not
  contain `nwell.4`, so its silence about that rule would prove nothing.
  * The rule comes back, or the chip has something there that the pad cell alone does not:
    the build **fails**.
  * The real layout has nothing there that the foundry's own cell does not also have: the
    finding is **not a fault**, and is listed with this reason.
  * Anything else is reported as *review*.
* **Magic illegal overlaps** (a simplified obstruction that meets real metal) **fail**
  when metal that LibreLane generated passes through the place, or when the place is not
  clean on the real layout. Foundry cells overlap their neighbours by design (for example
  `vccd_lvc_clamped_pad` reaches 11.2 µm over the filler beside it). Such an overlap passes
  only when KLayout finds the metal on both sides to be the **same supply rail**.
* **Pad ring supply rails**: KLayout follows the real metal of the whole chip from the pins
  of every pad, the analog ones too (`wafersmith-ring.json`). Each supply rail must be one piece around the ring,
  and no two rails may touch, except those that the foundry joins inside a pad (VDDIO with
  VDDIO_Q, VSSIO with VSSIO_Q). A short, or a rail in two pieces, **fails** the build.
  A ring that is open at one place only is still one piece: that is not reported.
* **Each finding keeps its place**: rule, layer, coordinates, the pad cells and their
  instances, the shapes that meet, the result and its reason are in
  `wafersmith-drc-scope.json`, and in the window under **Show locations**.
* **A finished build can be checked again without building**: **Check the pad ring again**
  in the build evidence or beside the problem. It takes some minutes and changes no layout.
  It is refused when a layout file is no longer the one that the build made, because LVS and
  the other checks have not seen the changed one. When Magic or KLayout does not finish, the
  recorded result stays as it was.
* **A check that cannot run fails the build**, like a missing report. So does a report with
  fewer places than the build counted, and a layout that Magic could not read.
* **Stop** during these checks ends the check that runs, and no other one is started. When LibreLane
  had finished the chip, the run is *cancelled*: nothing is judged, and it is never accepted. Its
  list has the files of the layout, but nothing says that they are good. When LibreLane had ended
  with an error, the build stays *failed* and keeps its reasons. What needs no tool is judged all
  the same: the pad orientation, all that KLayout found, and what Magic found outside the pads.
  What waited for the check of the pad ring or for Magic is *not performed*: the next build does it.
* **Pad orientation**: a pad whose bond pad faces the core fails the build. LVS and
  routing DRC cannot detect an inside-out ring.
* **A missing report fails a finished build.** Because LibreLane's own switches are
  off for chip builds, an absent KLayout, Magic or extraction report means nothing
  was checked. (Before 0.4-dev, a chip build with no DRC report at all passed.)

The foundry IO GDS has one known malformed polygon
(`sky130_fd_io__overlay_vddio_lvc`); only that exact Magic read message is accepted.

### Real-tool evidence (Counter Chip Lab, LibreLane 3.0.14, SKY130A open_pdks 8afc834)

Counter Chip Lab (`examples/chip-padframe`), Multi-block Lab (`examples/multi-block`) and Chip Blocks Lab (`examples/chip-blocks`) are examples
in the source only: the app does not offer them ([how to open one](user-guide/EXAMPLES.md#an-example-that-is-no-longer-offered)).

Exploratory iterations, each a full LibreLane Chip run in managed WSL, changed one
cause at a time:

| Iteration | Finding | Fix |
| --- | --- | --- |
| 1 | Synthesis: corner/supply pads unknown | Interface-only Liberty for pads without PDK Liberty |
| 2 | STA: Liberty thresholds missing | Standard 50 %/20–80 % thresholds |
| 3 | Pad ring: supply pads removed by Yosys | `(* keep *)` on pad instances; clock on the pad port |
| 4 | Resizer: pad cells missing at ss/ff corners | Per-corner pad Liberty |
| 5–6 | Magic stream-out: base `sky130_fd_io` cells and wrapped/analog GDS missing | All four pad GDS files, base library first |
| 7 | Full flow completes: LVS match, routing DRC 0, antenna 0; setup −14.9 ns (I/O path); 464,672 Magic + 224 KLayout DRC, **all in the pad ring** | — |
| 8 | Magic on abstract pad views: 644; setup −3.8 ns | Realistic I/O assumptions |
| 11 | Wrapped-pad buses aligned: **KLayout DRC 0**, Magic 29, setup **+3.27 ns**, hold +0.13 ns, LVS match, routing DRC 0, antenna 0 | 13 µm bus alignment; directional ports |
| 12 | Investigating the `met4.5b` corner seams showed the **ring was inside out**: every pad's bond pad faced the core, and core signals were routed through the pad cells to pins at the die edge. LVS and routing DRC passed regardless | Rotate IO rows 180°; align pads by outer edge; add the fail-closed pad-orientation check |
| 15 | Verified metal fill: seam fragments removed, thinning to ≤ 55 % density, foundry deck with fill merged **0 findings** (FEOL+BEOL), PDK density deck **0 violations**; full-geometry re-check reads the pre-fill GDS (minutes instead of > 30 min). **Build accepted** with seal ring, fill, density and power-up checks | Fill thinning and merged-deck verification |
| 14 | PDK seal ring (`advSeal_6um`, Magic checks the generator's abstract view, KLayout the full ring), power-up check with the foundry I/O models, electrical review split into pad-ring and core pins, provenance for every result: **build accepted**; KLayout DRC 0 with the full seal ring, LVS match, setup +8.0 ns (tt) / +3.35 ns (ss) at 20 ns, hold +0.145 ns; core slew/cap violations 0. Fill evaluated separately and left opt-in (see table above) | Seal ring abstract via `MAGIC_DRC_MAGLEFS`; fill opt-in |
| 13 | Correct ring: **all 13 pads face the die edge**, corner stubs meet the row buses exactly, `met4.5b`/`met5.1` gone; KLayout DRC 0, LVS match, routing DRC 0, antenna 0, XOR 0, setup +7.99 ns, hold +0.144 ns. Remaining Magic abstract-view findings (5 `nwell.4` at the core edge of HV supply pads, 20 overlaps of foundry pad metal with a neighbouring filler's abstract) **do not reproduce on full foundry geometry**; reported as review. **Build accepted** | Automatic full-geometry window re-check |

The Counter Chip Lab chip build therefore **passes NanoMuck build acceptance**
with real tools. The checklist still shows, for review: the full-geometry windows
around HV supply pads report Magic's generic "Can't overlap those layers" for
foundry pad geometry (KLayout's foundry deck reports 0 findings there); max slew
(14) and max capacitance (36) findings, all on pad-ring pins (bond pads carrying the
5 pF off-chip load and the ring's AMUXBUS; core nets have none); the power-up
requirement (VCCD no later than VDDIO, reset held until both are stable). Metal fill
and pattern density are verified. Build acceptance is not tapeout readiness.

**Not established**, whatever the flow reports: foundry-qualified ESD and
latch-up verification, a power-on-reset for the pad enables (the generated wrapper
ties `ENABLE_H` high through each pad's own `TIE_HI_ESD`, a documented
power-sequencing risk), package/bond-wire models, IR/EM signoff of the pad ring,
SSO (simultaneous switching) analysis, and shuttle acceptance.

### Multi-block assembly (hardened digital macros)

A larger digital design is built as blocks. Each block is hardened once, and the top level
places it as a macro, as many times as it is needed. In the project:

```json
"blocks": { "count4": { "sources": ["blocks/count4.v"],
                        "clock": { "port": "clk", "periodNs": 10 },
                        "dieArea": [0, 0, 60, 60] } },
"asic": { "macros": { "u_a": { "block": "count4", "location": [30, 50] },
                      "u_b": { "block": "count4", "location": [150, 50] } } }
```

The key under `blocks` is the block's module name. The keys under `asic.macros` are the
instance names in the top RTL. Block sources stay out of `design.sources`; simulation
includes them automatically.

1. **Build block count4** (search with Ctrl+Shift+P, or the arrow of the run button) hardens the block on its own. Its power grid is one metal
   stack (`PDN_MULTILAYER=false`) and routing stops at met4 (`RT_MAX_LAYER=met4`), so the
   top level's met5 straps pass over it. The block must pass the full build acceptance.
2. **Build ASIC** builds the top. For every block it takes the views (GDS, LEF,
   netlists, Verilog header, SPICE, per-corner Liberty and SPEF) from the block's latest
   build made in this project folder. That build must be **accepted and current**: same
   block files and same block settings. Otherwise the top build stops with "Build the
   block first". An out-of-date macro is never assembled. Block builds that came with a
   copied or moved folder must be built again here; a case-only rename of the folder is neither.
3. The top configuration adds three settings:
   * `MACROS` with each instance;
   * `PDN_MACRO_CONNECTIONS`, which connects each instance's `VPWR`/`VGND` to the grid;
   * strap pitches of at most two thirds of the smallest macro, so straps cross every
     macro in both directions.

Two placement rules came from real failures while building the Multi-block Lab:

| Without the rule | Result with the real tools | Rule |
| --- | --- | --- |
| Macro origin at (30, 50) µm | 3 Magic `met2.2` and 1 KLayout `m2.2` errors: the macro's met2 pin sat off the top level's track grid, so the router jogged into it | Origins snap to the track grid: 0.92 µm in x (met4 pitch, covers met2), 0.68 µm in y (met3, covers met1) |
| Row segments 15 µm wide left between core edge and macro halo | 1180 Magic errors (`nwell.4`, `LU.2/3`: no well taps) and 48 LVS errors (floating fill-cell wells) | `FP_PRUNE_THRESHOLD = 25` µm removes such slivers |

With both rules, the lab's top build passes every check:

* 0 findings in routing DRC, Magic DRC, KLayout DRC, XOR, LVS, illegal overlaps and the
  power grid;
* setup slack +5.58 ns and hold slack +0.111 ns at a 10 ns clock.

The **Hardened blocks** check records which block build each macro came from, and where
it was placed.

Limits:

* At the top level, LVS compares each macro as a black box connected at its pins. Its
  devices were compared in the block's own build.
* Supported on SKY130A, GF180MCU-D and IHP SG13G2. The same lab, built with real tools on
  each node, is clean in DRC, LVS, XOR and the power grid:

  | Node | Block power stack | Track grid | Result |
  | --- | --- | --- | --- |
  | SKY130A | grid on met4, routing up to met4 | 0.92 × 0.68 µm | setup +5.58 ns, hold +0.111 ns |
  | GF180MCU-D | grid on Metal4, routing up to Metal4 | 0.56 × 0.56 µm | setup met at typical (+3.36 ns); the slow 125 °C corner needs more than 10 ns (*review*); hold +0.238 ns |
  | IHP SG13G2 | grid on TopMetal1, routing up to Metal5 | 0.48 × 0.42 µm | setup +6.79 ns, hold +0.198 ns |

  The block's parasitic corners are taken as built: SKY130 has nom, min and max; IHP has
  nom only.
* Blocks inside a pad-ring chip work on SKY130A (see below). Shuttle targets cannot be
  combined with blocks (a Tiny Tapeout tile is a single block), and analog macros are not
  yet handled.

#### Blocks inside a pad-ring chip

The **Chip Blocks Lab** (`chip-blocks`) is a padframed SKY130 chip whose core places two
copies of a hardened block. The chip flow wraps the core in a generated chip top that
instantiates it as `core`. After synthesis flattens that hierarchy, the macro instances
are named `core.u_a` and `core.u_b`, so NanoMuck prefixes `MACROS` instances and
`PDN_MACRO_CONNECTIONS` with `core.` in chip builds. Macro origins are given in chip
coordinates (inside the core area) and snapped to the track grid as before.

Result with real tools (2026-10-09; simulate → Build block count4 → Build ASIC):

* the chip is **accepted**: 0 findings in routing DRC, KLayout DRC, LVS, XOR, illegal
  overlaps, antenna and the power grid; all 18 pads face the die edge; seal ring, verified
  fill and pattern density pass;
* setup slack +7.18 ns and hold slack +0.111 ns at a 20 ns clock;
* *review* items, as on the Counter Chip Lab: 5 Magic `nwell.4` findings at pad-ring cell
  seams on the abstract view that do not reproduce on full foundry geometry; slew on 2
  core pins; bond-pad capacitance; the power-up sequencing requirement (no POR); generic
  I/O constraints (no project SDC).

Pad-ring chips with blocks are SKY130A only, because the chip planner is.

### Power and reliability: what is and is not checked

| Concern | Status | Evidence |
| --- | --- | --- |
| Static IR drop | **Checked** in every build | OpenROAD PSM through LibreLane. Passes at ≤ 5 % of the supply, review at 5–10 %, fails above 10 % (a NanoMuck budget, not a foundry rule). Static, vectorless, nominal corner |
| Electromigration | **Not judged** | OpenROAD can report the current in every power-grid segment (`analyze_power_grid -enable_em`). On the Multi-block Lab the worst VPWR segment carries 24 µA. The open PDKs publish no current-density limits (their tech LEFs have no `DCCURRENTDENSITY`), so a pass/fail needs foundry data that NanoMuck does not invent |
| Latch-up | **Checked by DRC** | SKY130's tap-distance rules (`LU.2`, `LU.3`) are in Magic DRC. Building the Multi-block Lab triggered them until untapped row slivers were pruned |
| ESD | **Foundry cells only** | The chip planner places only the PDK's ESD-protected pad cells (`sky130_ef_io`). There is no HBM/CDM analysis or custom ESD design |
| Power-on reset | **IP qualified; chip integration open** | See [POR.md](POR.md) |
| Package | **Not modelled** | Bond-wire inductance, package resonance and supply bounce are outside the open flow |

## 5. Remaining gaps (honest list)

1. **Hierarchy limits.** Digital blocks can be hardened and placed as macros (see
   above) on SKY130A, GF180MCU-D and IHP SG13G2, and inside a SKY130A pad-ring chip, but
   only one level deep and not together with a shuttle target. There is no graphical floorplan editor: the
   places are typed in Project settings ([Pads, memories and blocks](user-guide/PADS_AND_BLOCKS.md)) or in the project file.
2. **Analog in the chip flow** relies on an abstract (LEF) and GDS of the analog
   block exported from Magic. Full-chip LVS with analog devices and pad CDLs is
   not proven by NanoMuck tests.
3. **Signoff STA** uses LibreLane's corners only; there is no multi-mode setup
   and no SPEF-based cross-corner report beyond what LibreLane produces.
4. **Re-run from a step inside the full flow** (`--from`) is not exposed; the
   supported debug paths are stop-after-step, single-step re-run and eject.
5. **Cross-platform**: Windows (managed WSL) and native Linux are both tested with
   real tools (see `tests/daemon/test_native_integration.py`). On Linux, set
   `NANOMUCK_PDK_ROOT` when the PDK is not under `~/.ciel`. macOS has no
   supported runtime and is untested.
6. **Chip assembly completeness**: there is no power-on-reset circuit (a verified board
   sequencing requirement replaces it). Analog pads and analog macros inside the chip
   flow have not yet been built with real tools. Local density rules beyond the PDK's
   whole-chip density deck are not checked.
7. **Power-up behaviour, ESD/latch-up and reliability** need foundry decks and
   data that open PDK flows do not provide.

## 6. Verification evidence

See the release report for the tests and real-tool runs performed for each
capability. Automated tests use test-double runtimes and are not EDA evidence.

## 7. The RTL-to-GDSII pipeline record and the layout viewer

**Implement → RTL to GDS pipeline** shows one run from source to layout as one record. It does
not run anything itself except through the same managers as the single-stage buttons.

* **Run RTL to GDS** runs the project's simulation, then the ASIC build, as one recorded run
  (`.wafersmith/pipelines/<id>/pipeline.json` names the two jobs). A failed simulation stops the
  run before the build starts, and the record then shows the build as *not run*. A project with
  several tests runs all of them, also when one fails, and the build starts only when every test
  has a result and none has failed. *Stop after*
  uses LibreLane's `--to` for a partial run. One run per project at a time; cancel stops the
  child job, whose finished steps are copied into the project. Right after the start of the PC
  Windows may not have said yet whether Linux is there. The run then waits for it, and after it
  for Linux to say which tools it has; the page names what it waits for, and **Stop** ends the
  run at once. A chip build, a simulation and an experiment of their own wait the same way, and
  their log or notes say so.
* **Eleven stages**: Sources & constraints, RTL simulation, Lint & clock-domain checks, Synthesis,
  Floorplan & power grid, Placement, Clock tree, Routing, Timing & power analysis, Physical
  verification, GDSII & report. Each LibreLane step directory is assigned to the stage whose
  result it judges (a `Checker.SetupViolations` failure belongs to *Timing*, not *Physical*).
* **Stage states are distinct**: *passed*, *needs review* (ran; a check wants your attention, for
  example generic constraints), *failed*, *running*, *waiting*, *cancelled* (you stopped the run
  during it), *skipped* (a run set to stop early, a step skipped, or a stage this flow does not
  have, such as signoff DRC on ASAP7), *not reached* (an earlier stage failed, or the run was
  cancelled before it) and *not run*. A cancelled run is headed *Cancelled*, not *Failed*, unless
  something had failed before. A run that was still going when the daemon stopped is
  **interrupted** (outcome unknown), never passed.
* **A failed step is explained**: the record names the step, quotes LibreLane's own message from
  `flow.log` and shows the same "what to try next" hint as the checklist.
* **Artifacts belong to a stage**: reports and logs by the step that wrote them, the final GDS,
  LEF, netlists, ODB, SDC, SPEF, metrics and evidence (with SHA-256) under *GDSII & report*.
  The record also stores the exact versions the run used (LibreLane, Yosys, OpenROAD, KLayout,
  Magic, Netgen, Verilator and the PDK revision with whether it matches the LibreLane pin), read
  from the runtime when the job starts.
* **Three outcomes, never merged**: *Build checks* (NanoMuck's fail-closed acceptance of this
  run), *Target precheck* (the shuttle's own official precheck on its pinned PDK; *not applicable*
  without a target) and *External fabrication acceptance* (only a foundry or shuttle operator can
  give it: it is *not established* until you record their answer, and then it is shown as
  **self-reported** and flagged if the layout changed since).
* **Reopening**: the record is derived from the persisted `job.json` files and the run
  directory, so it can be rebuilt after a restart; the technology block comes from the PDK
  registry (`pdks.py`) for the selected node and flow.
* **Layout viewer**: opening a `.gds` result renders the shapes read from that exact file with the
  `klayout` Python package (pan, zoom, layer list with the PDK's own names and colours from its
  KLayout layer-properties file, cell outlines, a shape budget with an honest "zoom in" notice).
  It is a viewer, not an editor; **Open in native KLayout** is still available for editing and
  DRC markers.

**What the record says when it does not know (added after the adversarial review of 2026-11-24).**

* **Stage state "Not confirmed"** (`unknown`). A stage whose result cannot be read is never shown as
  *passed* or *waiting*. This happens while a build still runs in the runtime's scratch space and its
  step folders cannot be read, or when the daemon stopped and nothing recorded the outcome. While a
  build runs, the record reads the live scratch folder read-only (`stepsSource` is `runtime`, or
  `project` once the steps were copied back, or `none`); `buildStatus` is the build job's own status.
  A LibreLane stage with no recorded step in a *finished* build reads *not run* ("No step of this stage
  is recorded in this build"): the flow ran without it, which is not the same as the stage passing.
* **Record status "Incomplete"** (`incomplete`). The header names only what was judged. A partial run
  (stopped early on request), a simulation with no build, and a build marked accepted with **no check
  result recorded behind it** all read "Incomplete", never "Passed". The record's `status` is one of
  `running`, `failed`, `cancelled`, `not_run`, `stale`, `review`, `passed` or `incomplete`; the panel never shows a
  header better than its *Build checks* card, even for a record an older daemon wrote.
* **A cancel that came too late** is kept as `manifest.cancelRequested` and shown as such: the build
  finished anyway. Cancel pressed while a job is still being created reaches that job. Two starts for
  the same project at the same moment make one run (the second is refused with 409); a missing PDK
  or tool is refused with 409 before anything is recorded.

API: `POST /api/v1/pipelines`, `GET /api/v1/pipelines`, `GET /api/v1/pipelines/{id|latest}`,
`POST /api/v1/pipelines/{id}/cancel`, `GET /api/v1/test-lists`, `POST /api/v1/test-lists`,
`POST /api/v1/test-lists/{id}/cancel`, `POST /api/v1/pipelines/external-outcome`,
`GET /api/v1/gds/info`, `GET /api/v1/gds/window`.

`GET /api/v1/gds/window` takes the window (`x0`, `y0`, `x1`, `y1`), `layers`, `maxShapes`, `top`, `minSize`
and the new query parameter **`cells`** (default off; with `cells=true` the answer also lists the
instances of the top cell inside the window, and `instancesTruncated` says when that list was cut). The
answer's **`limit`** says why a window is not complete: `null` (nothing was cut), `shapes` or `vertices`
(the shape budget) or `work` (the scan visited too many shapes or ran too long, 8 million shapes or
8 seconds, so a small file that expands into billions of tiny shapes cannot keep the service busy).
A window whose client has gone away is abandoned (HTTP 499, nobody is waiting).

### Verified with real tools (2026-11-23)

`scripts/verify_rtl_to_gds.py` drives a real daemon through the Counter Lab (`examples/counter`, SKY130A,
`sky130_fd_sc_hd`, 10 ns clock, 100 x 100 µm die): constraints from the design's real ports,
Verilator simulation, the 76-step LibreLane Classic build (about 62 s on the development
machine, 24 cores), acceptance, the layout read back through the viewer API (31 layers, about
60,000 shapes), a daemon restart, and a 1 ns clock that fails timing. Versions recorded by the
run: Verilator 5.020, Yosys 0.62 (`7326bb7d`), OpenROAD `dcf36133a`, LibreLane 3.0.14, KLayout
0.30.7, Magic 8.3.623, Netgen 1.5.316, sky130A open_pdks `8afc8346a57f` (the LibreLane pin).
The evidence file is `docs/evidence/rtl-to-gds-counter.json`. On 2026-12-15 the same script passed its 24 checks
again, on the same PC, with the packaged service of a trial build of 0.5.0-rc.1
(`docs/evidence/rtl-to-gds-counter-0.5.0-rc.1-trial.json`). That was not the final candidate. On 2026-12-19 it passed
them with the source of 0.5.0-rc.3 and the Counter Lab of this version, which has a timing file of its own
(`docs/evidence/rtl-to-gds-counter-0.5.0-rc.3.json`).

Build acceptance is not target acceptance and neither is fabrication acceptance.
