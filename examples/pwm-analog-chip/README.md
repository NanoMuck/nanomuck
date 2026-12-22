# PWM → analog chip lab

Start with [GUIDE.md](GUIDE.md) for prerequisites, the file map, step-by-step workflow,
expected observations, safe experiments, troubleshooting and completion limits.

## Tiny Tapeout submission-preparation phase

Open **Characterization & signoff → Prepare Tiny Tapeout workspace**. This
creates a new local integration workspace under `.siliconbench/submissions/`
without changing your design. It includes the pinned official SKY130 analog
interface, 1x2 DEF floorplan, source snapshot, pin plan, checks and SHA-256 manifest.
Click **Open official floorplan in Magic** to edit the real template in the IDE.
The floorplan must still be populated, connected and verified; preparation is
not physical integration or tapeout signoff. The custom-GDS Verilog stub only
declares pins and must not be synthesized as a completed chip.

Official sources: TinyTapeout/ttsky-analog-template at
`301590bc02ffeabc2bb176489de9db0818a4b958` and tt-support-tools at
`01d5d2814fa9dd61e9d211e0b235a4a592a9316a`. Apache-2.0 notices are preserved.
The reference workflow is not automatically enabled or published. Read the
exported README before using the template's actual checks on a completed GDS.

This project puts three real design views in one SiliconBench project:

| View | Files | What the tool does |
| --- | --- | --- |
| Digital | `src/pwm4.sv`, `tb/pwm4_tb.sv` | Verilator checks 50% duty; LibreLane builds a SKY130 standard-cell GDS |
| Analog | `analog/pwm_rc_ota.cir` | ngspice uses SKY130 MOS models for an OTA following an RC-filtered PWM signal |
| Physical analog | `layout/sky130_ota.mag`, `reference/sky130_ota.spice` | Magic checks DRC and extracts; Netgen checks LVS; KLayout opens GDS |

The PWM output becomes an analog voltage waveform, which an RC low-pass
filter smooths and an OTA buffers. The `.sbproj` descriptor makes all three
views visible in one file tree. Start with **Simulate RTL** and inspect the
`pwm_out` trace. The included testbench expects 128 high samples in 256 cycles.
After that, click **RTL → SPICE** to replace the marked PWM source in the
analog and post-layout benches with the **actual simulated** digital edges.
The bridge changes only the marked blocks and leaves your other edits intact. The
equivalent standalone command is `python tools/vcd_to_spice.py <path-to-pwm4.vcd>`
from the project directory. Run **SPICE** to inspect PWM,
filter, and buffer voltages. Separately run **Build ASIC** for the digital GDS
and **DRC + LVS** for the OTA layout; after verification, run **C transient**
to simulate the Magic-extracted OTA using the same PWM waveform. The native
tools can inspect both GDS outputs. The initially supplied analog source is
a 50% duty pulse so SPICE
also runs before the VCD handoff.
The example's 100 µm square digital die rectangle is editable in the
`.sbproj`; it gives the tiny PWM block enough room for placement and is not a
global SiliconBench constraint or a final mixed-chip die size.
On the supplied project, Verilator passed the 128/256 duty test, the
VCD-to-SPICE bridge transferred 33 state samples, ngspice produced numeric
filter/buffer traces, the OTA layout passed zero-violation Magic DRC and
Netgen LVS, and the Magic-extracted OTA also produced a post-layout follower
transient. LibreLane produced a separate digital GDS with zero reported
DRC violations and nonnegative timing slack. Recheck after any edit.

This is a learning *cell system*, **not a tapeout-ready integrated chip**.
The resistor and capacitor are ideal simulation elements, not placed PDK
passives. The digital GDS and analog OTA GDS are separate, with no shared
top-level floorplan, padframe, supply network, analog/digital isolation,
full-chip LVS/DRC, extraction, ESD, antenna, latch-up, corner, or reliability
signoff. A target shuttle is not specified, so a tapeout submission cannot
be certified. The project intentionally exposes these gaps rather than
presenting two valid block layouts as a completed chip.
See [the readiness ledger](TAPEOUT_READINESS.md) for the evidence and missing
whole-chip gates.

Suggested experiments: change `duty` to 4 (25%), regenerate the PWL from the
new VCD, and compare the filter's average voltage. Then change `RFILTER` or
`CFILTER` and watch ripple versus settling time. Before physical integration,
replace ideal R/C with chosen SKY130 devices and prove their layout and
extraction against a circuit reference.
