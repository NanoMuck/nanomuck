# Target profiles: Tiny Tapeout digital tiles (ttsky26d, ttgf26c, ttihp27a)

This is NanoMuck's maintained submission target for a first digital chip. Tiny Tapeout
puts many small designs on one die and provides the parts a beginner should not
have to design first:

* the pad ring and ESD protection;
* power-on behaviour and the seal ring;
* a demo board that supplies power, clock and reset and selects your design.

Your design is one or more tiles with a fixed interface. A beginner starts with [Build your first chip](FIRST_CHIP.md); this page has the details.

## Samples

**Examples** offers three tiles, all for the shuttle TTIHP27a:

| Sample | What it is | Tile | Built on 19 December 2026 |
| --- | --- | --- | --- |
| **Tiny Tapeout IHP Tile Lab** (`ttihp-counter`) | A counter that counts up and down | 1x1 | Accepted, every check `passed`, 176 s |
| **Tiny Tapeout IHP UART Lab** (`ttihp-uart`) | Receives a byte on a serial line and sends it back, plus one | 1x1 | Accepted, every check `passed`, 193 s |
| **Tiny RISC-V Microcontroller** (`ttihp-mcu`) | A small computer: processor, inputs, outputs, serial port, timer | 3x2 | Accepted, every check `passed`, 1,114 s ([details](#the-microcontroller)) |

Each of the three was also exported on that day, and `test`, `gl_test` and `docs` passed in each exported folder on the developer PC. Nothing was submitted.

## Choose a shuttle

A shuttle is one production run that many people share. NanoMuck has a profile for three of them. The steps are the same for all.

| `profile` | Process | `pdk` and `scl` | Last day |
| --- | --- | --- | --- |
| `tinytapeout-ihp-ttihp27a` | IHP SG13CMOS5L ([profile](#ihp-sg13cmos5l-profile-ttihp27a)) | `ihp-sg13cmos5l`, `sg13cmos5l_stdcell` | 8 March 2027 |
| `tinytapeout-sky130-ttsky26d` | SKY130 ([profile](#sky130-profile-ttsky26d)) | `sky130A`, `sky130_fd_sc_hd` | 30 November 2026, passed |
| `tinytapeout-gf180-ttgf26c` | GF180MCU ([profile](#gf180mcu-profile-ttgf26c)) | `gf180mcuD`, `gf180mcu_fd_sc_mcu7t5v0` | 7 December 2026, passed |

The closed ones can still be chosen, to learn or to build an older design again. A tile for them cannot be submitted to that shuttle any more.

**In a project of your own:** search (Ctrl+Shift+P) for **Tiny Tapeout target**. Choose the round, the tile size and the clock, and press
**Make this a Tiny Tapeout tile**. One save writes the target and, with it, the process kit and the cell library of the round. If the project has another process, a
question comes first. Before that the window names what the project lacks: Verilog sources, and a top module whose name begins with `tt_um_` and that has
the connections of a tile (see [the checks](#workflow-in-the-ide)). The same values stand in **Project settings** under **Fabrication target** and
**Digital ASIC build**: another round there asks whether to set its process too. The build stops with a message if they do not fit together. The two examples for the closed shuttles, `examples/tt-counter` and `examples/ttgf-counter`, are in the source only
([how to open one](user-guide/EXAMPLES.md#an-example-that-is-no-longer-offered)).

> On 2026-12-17 the deadlines of `ttsky26d` (30 November 2026) and `ttgf26c` (7 December 2026)
> had passed; `ttihp27a` was open until 8 March 2027. Check the Tiny Tapeout app.

## SKY130 profile (ttsky26d)

| Item | Value |
| --- | --- |
| Shuttle | `ttsky26d` (fabricated through ChipFoundry on SkyWater 130 nm). The submission deadline was 2026-11-30; it has passed |
| Official flow | `TinyTapeout/tt-gds-action@ttsky26d`: LibreLane 3.0.14, SKY130 open_pdks `8afc8346`, `tt-support-tools` `main` |
| NanoMuck runtime | LibreLane 3.0.14 and open_pdks `8afc8346`, the same versions |
| Pinned template | `TinyTapeout/ttsky-verilog-template@68c3fd3f` (Apache-2.0) |
| Pinned tile data | `TinyTapeout/tt-support-tools@01d5d281`: tile sizes and `tt_block_<tiles>_pg.def` pin templates (Apache-2.0) |
| Precheck PDK | open_pdks `0536d02d`, the revision the official precheck action installs (it differs from the build PDK) |

The pinned files live in `targets/tinytapeout/ttsky26d/` with SHA-256 hashes in
`MANIFEST.json`. NanoMuck refuses to build or export for this target if any pinned
file is changed or missing. `scripts/pin-tinytapeout-assets.py` refreshes them for a new
shuttle; review the diff before committing.

## Workflow in the IDE

The names of layers and nets in this section (met4, met5, `VPWR`) are those of SKY130. The other two processes have their own, see their profiles below.

1. Create a project from one of the [samples](#samples), or [choose a shuttle](#choose-a-shuttle) in a project of your own.
2. Search (Ctrl+Shift+P) for **Simulate RTL**. It runs the Verilator testbench.
3. Search (Ctrl+Shift+P) for **Tiny Tapeout target**: fill in title, author and description, the clock of the demo board
   and what each of the 24 pins does (these go into `info.yaml` and the datasheet). The tile size stands there too; another size needs a new build.
4. **Build tile** (offered once the details are saved: the build uses the saved ones).
   NanoMuck checks the interface first, then runs LibreLane with Tiny
   Tapeout's own merged configuration:
   * the template's `src/config.json`;
   * plus what `tt_tool.py --create-user-config` adds: tile `DIE_AREA`,
     `FP_DEF_TEMPLATE`, `VDD_PIN=VPWR`, `GND_PIN=VGND` and `RT_MAX_LAYER=met4`;
   * read with LibreLane's version-1 semantics, as Tiny Tapeout's file is.

   KLayout XOR and DRC are re-enabled locally; they are check-only steps the template
   skips because the official precheck runs DRC separately.
5. The build-acceptance checklist must pass. That covers DRC, LVS, XOR, timing and power
   grid (see [RTL_TO_GDS.md](RTL_TO_GDS.md#build-acceptance-fail-closed)), plus these
   profile checks against the real outputs:

   | Check | Requirement |
   | --- | --- |
   | Interface | Top module starts with `tt_um_`; exactly `ui_in[7:0]`, `uo_out[7:0]`, `uio_in[7:0]`, `uio_out[7:0]`, `uio_oe[7:0]`, `ena`, `clk`, `rst_n` (Yosys elaboration, before the build) |
   | Tile area | `DIE_AREA` equals the tile size from `tile_sizes.yaml` |
   | Pins | Every pin in the final DEF has the same layer, shape and position as the official tile DEF template; no extra pins |
   | No met5 | Nothing routed on met5 (reserved for the shuttle's power grid) |
   | Power | `VPWR` and `VGND` special nets have met4 stripes |
   | **Official precheck** | Tiny Tapeout's own `precheck.py` from the pinned `tt-support-tools`, run locally on the built GDS, LEF and gate-level netlist: Magic DRC, KLayout FEOL/BEOL/offgrid, pin, boundary, power-pin, layer, cell-name, urpm/nwell and Verilog checks. Every check must pass. It runs against the **precheck's own PDK revision**, which ciel fetches into `~/.cache/siliconbench/precheck-pdks/` (the build keeps its own PDK). The first run clones the pinned tools, installs their pinned Python requirements and fetches that PDK (these are downloaded once) |

6. **Export repository.** This is allowed only when the latest Tiny Tapeout build:
   * matches the current design files and build settings (fresh);
   * was accepted;

   and the project details are complete. Datasheet text can change without a rebuild. Only a build of the whole
   tile counts here: a timing check before the layout (or another run up to one step) and a trial of an
   experiment neither replace the accepted build nor hide it.
   Each export writes `ttsky26d-<id>.export.json`, which records:
   * the build it came from;
   * a digest of the settings, datasheet and test it used;
   * a SHA-256 for every file and for the ZIP.

   The guide counts the export only while all of these still match.
7. **Run repository checks.** These run the exported repository's own `test`, `gl_test`
   and `docs` workflows locally, with the template's pinned versions, on a scratch copy of
   the export:
   * `test`: cocotb on the RTL, with `cocotb_tools.check_results`;
   * `gl_test`: the same test on the build's powered netlist `final/pnl/<top>.pnl.v` plus
     the process's cell models, as `tt-gds-action/gl_test` runs it;
   * `docs`: `tt_tool.py --check-docs` from the pinned `tt-support-tools`.

   The results go into the export record. The guide's export stage is done only when all
   three passed on the current export. The GitHub runs remain authoritative. For the full
   beginner path and how it is tested, see [FIRST_CHIP.md](FIRST_CHIP.md).

## What the export contains

| Path | Content |
| --- | --- |
| `.github/workflows/*`, `LICENSE`, `README.md`, `.gitignore`, `test/README.md`, … | The official template, unchanged |
| `info.yaml` | Template with your title, author, description, top module, clock, tiles, source list and pinout |
| `src/config.json` | The template's config with every setting that the accepted build used: clock period, density, synthesis strategy, defines, constraints file and the settings under Key parameters |
| `src/…` | Your design sources, and the headers, memory images and constraints they need. Text files have LF line ends |
| `test/Makefile`, `test/tb.v` | Template harness pointed at your top module and sources, with your defines |
| `test/test.py` | Your cocotb test (`target.test`), or a generated reset smoke test to replace |
| `docs/info.md` | Datasheet text from your project description, the pinout and the external hardware (`target.info.externalHardware`) |
| `docs/bringup.md` | What has to be connected, and the demo-board bring-up steps for this design |
| `NANOMUCK_EVIDENCE.json` | Local build ID, input fingerprint, tool versions, build evidence and GDS hash |

**When a setting cannot be carried, the export stops and names it**, so that GitHub never builds another
tile than the one you checked. Examples are a setting that Tiny Tapeout's own tools replace, such as
`RT_MAX_LAYER`, and two files that would get the same name in `src/`.

**Give every define a default in your source.** Before it builds, Tiny Tapeout's `tt_tool.py` reads the ports of
your top module without your project's defines, so a source that cannot be read without one fails on GitHub.
NanoMuck reads it the same way before the local build and stops there. Write it like this; the value from your
project settings still replaces the default:

```verilog
`ifndef COUNT_STEP
`define COUNT_STEP 8'd1
`endif
```

Push the folder to a public GitHub repository. The official `gds`, `precheck`,
`gl_test` and `test` workflows then run there. **They are authoritative.** The local build
is a pre-flight with the same tools; it is not a shuttle acceptance. Submit through the
Tiny Tapeout app. NanoMuck never submits designs or reserves slots.

## Reference result

On 2026-10-07 the Tiny Tapeout Tile Lab (SKY130, `examples/tt-counter`) built with real tools in the managed runtime:

* all 43 pins matched the official 1x1 template;
* power was on met4, with no met5;
* routing DRC, Magic DRC, KLayout DRC, XOR and LVS were all 0;
* setup slack was +13.2 ns and hold +0.144 ns at a 20 ns clock;
* Tiny Tapeout's official precheck passed **15 of 15** checks locally.

The checklist reported max-slew findings for review: 22 core pins at the three ss
corners only (worst 1.01 ns against 0.75 ns). LibreLane does not enforce slew by default,
and the official flow uses the same configuration.

## GF180MCU profile (ttgf26c)

The same workflow and checks as for SKY130, with GF180's own data. The example **Tiny Tapeout GF180 Tile Lab**
(`examples/ttgf-counter`) is in the source only.

| Item | Value |
| --- | --- |
| Shuttle | `ttgf26c`, fabricated through wafer.space on GlobalFoundries 180 nm (Run 3). The deadline was 2026-12-07; it has passed |
| Build | LibreLane 3.0.14, gf180mcuD open_pdks `5443591`, `gf180mcu_fd_sc_mcu7t5v0` |
| Precheck PDK | open_pdks `e8daeda`; the precheck runs with `--gf` |
| Pinned template | `TinyTapeout/ttgf-verilog-template@e0d770f` (Apache-2.0) |
| Tiles | 1x1 (346.64 × 160.72 µm), 1x2, 2x2, 3x2, 3x4, 4x2, 4x4; pin templates `tt_block_<tiles>_pgvdd.def` |
| Metal | Power stripes on Metal4; nothing on Metal5 (the shuttle's grid) |
| Libraries | tt-support-tools' GF180 settings: 3.3 V (`tt_025C_3v30`, `ss_125C_3v00`, `ff_n40C_3v60`), not the PDK's 5 V defaults |

Assets are in `targets/tinytapeout/ttgf26c/`, pinned the same way.

On 2026-10-08 the GF180 Tile Lab built with real tools: all profile checks passed; routing
DRC, Magic DRC, KLayout DRC, XOR and LVS were 0; the official precheck passed **12 of 12**
on `e8daeda`; repository checks (`test`, `gl_test`, `docs`) passed. Setup slack at the slow
125 °C corner was −0.627 ns at the template's 20 ns clock and is reported for **review**; a
longer clock in the Tiny Tapeout panel closes it.

## IHP SG13CMOS5L profile (ttihp27a)

The three [samples](#samples) use this profile. The workflow and the checks are the same, with IHP's own data:

| Item | Value |
| --- | --- |
| Shuttle | `ttihp27a`, fabricated by IHP on SG13CMOS5L, its 130 nm process without the HBTs. The deadline is 2027-03-08 (read on 2026-12-17). Check the Tiny Tapeout app |
| Build | LibreLane **3.1.0rc1** (commit `ad205bb`), IHP-Open-PDK `e73adb4`, `sg13cmos5l_stdcell` |
| Precheck | Tiny Tapeout's own, from `tt-support-tools@a329b99`, with the same PDK revision |
| Pinned template | `TinyTapeout/ttihp-verilog-template@3b87b05` (Apache-2.0) |
| Tiles | 1x1 (202.08 × 154.98 µm), 1x2, 2x2, 3x2, 3x4, 4x2, 4x4, 5x4, 6x2, 6x4, 8x2, 8x4; pin templates `tt_block_<tiles>_pgvdd.def` |
| Metal | Power stripes on Metal4; nothing on TopMetal1 (the shuttle's grid) |
| Submitted netlist | `final/nl/<top>.nl.v`, the one without power pins. SKY130 and GF180 submit `final/pnl` |

Assets are in `targets/tinytapeout/ttihp27a/`, pinned the same way. The template also names
`ihp-sg13g2`, but this shuttle takes `ihp-sg13cmos5l` tiles only, so NanoMuck offers only that.

### It brings its own LibreLane

The runtime's LibreLane 3.0.14 cannot build this process. `runtime/linux/ll-run.sh` therefore runs
LibreLane 3.1.0rc1 in its own Nix environment, beside the installed tools. Nothing that is already
installed changes.

* **The first build downloads it:** about 1.7 GB, 6.5 GB on disk, so it can take well over ten
  minutes. Later builds use the files that are there. `ll-run.sh` pins LibreLane by its commit and
  by the hash of its source, and its lock file pins every tool.
* The tools go to `/nix/store`, the PDK to `/opt/siliconbench/pdks-ll/e73adb404573`.
* The precheck, the repository checks, **Open in OpenROAD**, the step commands and
  `librelane-shell` in the terminal use that environment too. The result's OpenROAD database can
  only be opened by the OpenROAD that wrote it.
* `gl_test` needs Icarus Verilog 13, which comes with it. On the runtime's Icarus 12 the IHP cell
  models stay at `x`.
* A [toolchain lock](TOOLCHAIN_PINNING.md) does not apply: the run's record says
  **Own toolchain** and names the LibreLane and PDK commits.
* Two checks still use the runtime's own Yosys: the interface check before the build and the
  clock-domain check after it. The list of LibreLane settings comes from the runtime's LibreLane
  3.0.14, so a setting that is new in 3.1 is refused.

### Reference result (IHP)

On 2026-12-17 the counter tile was built through NanoMuck's background service with the real
tools, on the developer PC and without the window. Time: 112 seconds, with the tools already downloaded.

* Routing DRC, Magic DRC, KLayout DRC, XOR, LVS and antenna: 0 findings.
* Worst setup slack 13.711 ns (`nom_slow_1p08V_125C`) and worst hold slack 0.120 ns
  (`nom_fast_1p32V_m40C`) at a 20 ns clock. The constraints were reported for **review**, because the
  lab had no SDC file of its own on that day. It has one now, and on 2026-12-19 every check said `passed`.
* All 43 pins matched the official 1x1 template; power on Metal4, nothing on TopMetal1.
* The official precheck passed **10 of 10**. The same tile with a rectangle added on TopMetal1
  failed 2 of the 10, as it should.
* Repository checks (`test`, `gl_test`, `docs`) passed.

A second tile used extra settings on the same day: two include folders with nested headers, a define, its own SDC
file, a 25 ns clock, another synthesis strategy and density, and two Key parameters. It was accepted with every
check passed. The exports of both tiles were then built a second time **with Tiny Tapeout's own `tt_tool.py`**
(`--create-user-config`, then `--harden`, as in their GitHub action, but with the local LibreLane 3.1.0rc1 instead of
the one the action installs). For both, netlist and DEF were identical, and so was the GDS apart from its date stamps.
This comparison was made on IHP only. The SKY130 and GF180 exports follow the same rules and are tested without the
real tools.

**Tiny Tapeout's own actions on GitHub, 2026-12-17:** the export of the counter tile was pushed to a
public test repository (`ttihp-siliconbench-counter`). All its workflows passed: `gds` with its
`precheck`, `gl_test` and `viewer` jobs, `test` and `docs`. NanoMuck read the results back and confirmed that the
repository holds that export. The GDS that GitHub built was not compared with the local one.

**A 2x2 tile, 2026-12-17:** a test design of 6,343 cells (14,086 with the filler cells) that fills 56 % of the tile was accepted after 9 minutes: worst setup
slack 9.321 ns, worst hold slack 0.105 ns, official precheck 10 of 10, repository checks passed. It was not pushed to GitHub.
A design that needs 160 % of the tile stops after about 30 seconds and the message says so.

#### The microcontroller

On 2026-12-19 the sample **Tiny RISC-V Microcontroller** was built with the real tools as a tile of size **3x2**, with a clock of 25 ns:

* Accepted, all 20 checks `passed`, in 1,114 seconds with other runs beside it.
* Design rules, LVS, antenna, slew and capacitance: 0 findings. Worst setup slack 4.066 ns, worst hold slack 0.040 ns.
* 6,161 cells, 54 % of the tile filled. The official precheck passed 10 of 10.
* One normal warning of the tools stayed: eight inputs of the tile are not used by the design.
* The exported folder passed `test`, `gl_test` and `docs` in 107 seconds.

**What was not done:** nothing was submitted, the microcontroller was not pushed to GitHub, and no tile sizes other than 1x1, 2x2 and 3x2 were built.

IHP calls the SG13CMOS5L PDK a preview and does not recommend it for production. Tiny Tapeout
uses it for this shuttle, and Tiny Tapeout decides what it accepts.

## Limits

* Digital tiles only. The analog template workflow is described in
  [tinytapeout-target.md](tinytapeout-target.md).
* The official precheck also runs in GitHub Actions; that run is authoritative. The local
  run uses the same pinned precheck code with the runtime's Magic 8.3.623 and KLayout
  0.30.7 (the precheck's CI pins Magic 8.3.568 and KLayout 0.30.4). On IHP the local run uses
  Magic 8.3.706 and KLayout 0.30.14 from LibreLane 3.1.0rc1's environment.
* Shuttle availability, deadlines and pricing change. Check them in the Tiny Tapeout app.
