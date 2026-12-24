# Quantised inference lab (examples/inference-mac)

A guided workflow from one fixed-point multiply-accumulate (MAC) to a small matrix-vector accelerator
that classifies real (synthetic, original) 6x6 glyph images, with a bit-exact Python reference,
deterministic vectors, measured RTL cycles, and resource estimates that carry their provenance.
The record of the full run with real tools on 2026-11-23 is
[evidence/inference-lab-accelerator.json](evidence/inference-lab-accelerator.json): 229 of 230 checks
passed, and the one that failed was about the wording of the FPGA handoff. Nothing here is
tapeout readiness, and nothing here claims an accuracy figure beyond the stated dataset.

## A lab in a project of your own

The quickest way is the sample **Portable inference MAC** (**Examples** in the File menu): it has a lab that works, and you can change its files. For a project of your own,
put these files beside the circuit and its test bench (Add files, or New file in the Explorer). The names `neuron`, `ref/neuron.py` and `SB_BITS` are examples.

1. `ai/inference-lab.json` says what the lab consists of. This is a complete small one:

   ```json
   {
     "schemaVersion": 1,
     "title": "One neuron",
     "parameters": [{ "id": "SB_BITS", "label": "Bits of a number", "type": "int", "min": 4, "max": 12, "default": 8 }],
     "stages": [{ "id": "neuron", "label": "Neuron", "top": "neuron", "testbench": "neuron_tb", "files": ["src/neuron.sv", "tb/neuron_tb.sv"] }],
     "scripts": [{ "id": "reference", "label": "Compute the right numbers", "path": "ref/neuron.py", "outputs": ["generated/vectors.svh", "generated/report.json"] }],
     "reference": { "report": "generated/report.json" }
   }
   ```

2. `ref/neuron.py` computes the right numbers. It reads `SB_BITS` from `design.defines` in the project file, writes the inputs with the right answers to `generated/vectors.svh`, and
   writes `generated/report.json` with at least `{"params": {"SB_BITS": 8}, "vectors": 32}`.
3. `tb/neuron_tb.sv` includes `vectors.svh`, compares every output, and prints one line at the end: `SB_RESULT {"bench":"neuron_tb","vectors":32,"mismatches":0}`. Without this line the lab
   cannot say "Verified bit-exact".
4. In the project settings `src/neuron.sv` is a source, `tb/neuron_tb.sv` a test bench and `generated` an include folder, and the simulator is Verilator.

Open **Quantised inference lab**, press **Apply to project**, then **Run steps 1 to 3**. A key that the lab does not know is named there. All keys stand under
[Lab descriptor](#lab-descriptor-aiinference-labjson-daemon-contract), the result line under [Testbench result line](#testbench-result-line).

## What the learner does

1. **Stage 1: the MAC** (`inference_mac`, unchanged, the existing guided lab): signed 8x8 products into
   a 24-bit accumulator, directed bench. It stays the first lesson and keeps passing its own bench.
2. **Stage 2: the quantised MAC** (`qmac`): parameterised precision, accumulator width, rounding mode and
   saturation; counters for overflow and saturation events.
3. **Stage 3: the matrix-vector accelerator** (`mv_accel`): `ROWS` outputs, each a dot product over `COLS`
   inputs, `LANES` MACs per cycle, weights either in a **ROM** (constants) or a **writable weight RAM**,
   requantisation (shift, rounding, saturation) to `OUT_BITS`, `argmax` class output.
4. Runs the **reference** (Python, integers only), generates vectors, **simulates** (Verilator),
   **synthesises** (Yosys: technology-independent, iCE40 and xc7 estimates; LibreLane synthesis on
   SKY130A for area), optionally runs the **ASIC flow**, and exports the **FPGA handoff**.
5. Reads the results: bit-exact mismatches, overflow/saturation counts, accuracy on the glyph set
   (float baseline vs quantised vs RTL), cycles (predicted vs measured), resources with provenance.

## Parameters (`design.defines`, names prefixed `SB_`)

| Name | Range | Default | Meaning |
| --- | --- | --- | --- |
| `SB_DATA_BITS` | 4..12 | 8 | Signed width of activations and weights |
| `SB_ACC_BITS` | 12..32 | 24 (stage 2) / 20 (stage 3) | Signed accumulator width |
| `SB_LANES` | 1..12 dividing `COLS` (1, 2, 3, 4, 6, 9, 12) | 4 | MACs per cycle (parallelism); must divide `COLS` (rule `SB_COLS % SB_LANES == 0`) |
| `SB_ROWS` / `SB_COLS` | fixed by the model | 4 / 36 | Output classes / input pixels (6x6) |
| `SB_SHIFT` | 0..16 | 9 | Right shift when requantising the accumulator to `SB_OUT_BITS`; with 9 the trained model's accumulators on the 24 images (-42,851..60,660) become outputs of -84..118, inside 8 bits, so no image clamps |
| `SB_ROUND` | 0 truncate (floor), 1 half up, 2 nearest-even | 1 | Rounding of the requantiser; negative values follow arithmetic (floor-based) rules, documented with worked examples |
| `SB_SAT` | 0 wrap, 1 saturate | 1 | Accumulator and output overflow behaviour (saturate order: accumulate, then requantise, then clamp) |
| `SB_OUT_BITS` | 4..12 | 8 | Signed output width |
| `SB_WEIGHT_MEM` | 0 ROM, 1 weight RAM | 0 | Memory choice: constants in logic vs a loadable register array |

Defaults of stage 2/3 reproduce stage 1's arithmetic where they overlap. Parameter bounds are enforced
by the lab descriptor, the reference script, and an `$error` in the RTL (elaboration time).

## Model and data (original)

`model/weights.json` holds a 4-class, 36-input linear classifier (no bias term) for 6x6 glyph images
(bar, cross, ring, slash patterns with seeded integer noise). `ref/train.py` trained it offline: an
averaged multi-class perceptron on 160 generated training images (a different set from the evaluation
images), 12 epochs, seed 7, integers only (Fisher-Yates shuffles from the PRNG, the weights scaled to
signed 8 bits by round-half-up integer arithmetic). The committed file carries its SHA-256, the
command, the seed, the epochs, the integer sums before scaling (for the float baseline) and the
accuracy, so the numbers can be re-derived but are never silently retrained: running `ref/train.py`
only *checks* that training reproduces the file byte for byte (`--write` replaces it; the lab never
does). The 24 evaluation images (4 classes x 6) are generated by `ref/qref.py` from a
mulberry32-style integer PRNG (never `random`; its first outputs equal the original JavaScript
implementation's), so every Python 3 version gives identical bytes. Accuracy statements say "on this
24-image synthetic set": at the defaults the float baseline gets 23 of 24 and the quantised reference
(and the RTL, which the bench checks image by image) 23 of 24; the one error is a bar read as a slash.

## Files

* `src/inference_mac.sv` (stage 1, unchanged), `src/qmac.sv`, `src/mv_accel.sv`, `src/sb_requant.sv`
  (the requantiser both stages share), `src/sb_params.svh` (defaulted macros and elaboration checks).
* `tb/inference_mac_tb.sv` (unchanged), `tb/mv_accel_tb.sv`, `tb/qmac_tb.sv`.
* `ref/qref.py` (bit-exact model: `mac`, `requantize`, `infer`, PRNG, edge-case vector builders, glyph
  set), `ref/gen_vectors.py` (writes `generated/vectors.svh`, `generated/weights.svh`,
  `generated/expected_counts.svh`, `generated/reference-report.json`), `ref/train.py`.
* `generated/` (deterministic; LF line endings; hashes recorded in the report), `model/weights.json`,
  `ai/inference-lab.json` (the lab descriptor), README.md, GUIDE.md. `design.includeDirs` is
  `["src", "generated"]`; the generated files and the model are in `design.dependencies`, so a change
  to any of them makes earlier simulation and synthesis records stale.

## Testbench result line

The benches finish with exactly one line (after the human-readable `PASS`/`FAIL`):

```
SB_RESULT {"bench":"mv_accel_tb","vectors":44,"images":24,"mismatches":0,"cycles_per_inference":37,"predicted_cycles_per_inference":37,"load_cycles":0,"input_cycles_per_vector":36,"total_cycles":3256,"ovf":0,"sat":19,"expected_ovf":0,"expected_sat":19,"rtlAccuracy":{"correct":23,"total":24},"params_match":true,"params":{"SB_DATA_BITS":8,"SB_ACC_BITS":20,"SB_LANES":4,"SB_ROWS":4,"SB_COLS":36,"SB_SHIFT":9,"SB_ROUND":1,"SB_SAT":1,"SB_OUT_BITS":8,"SB_WEIGHT_MEM":0}}
```

That is the stage-3 baseline, as printed by Verilator 5.020. Keys are fixed by the daemon's parser;
unknown keys are kept. `mismatches` counts every compared value that differs (each accumulator, each
output, the class, the latency, the final counters); when it is not 0 the line also carries
`"first_mismatch":{"vector":V,"field":"acc[0]","expected":E,"actual":A}` (`vector` is -1 for the final
counters). `params_match` is false when `generated/vectors.svh` was generated for other parameters than
the ones the bench was compiled with (the bench then also fails); `params` are the compiled values. The
stage-2 bench prints `{"bench":"qmac_tb","vectors":26,"terms":267,"mismatches":0,"total_cycles":300,
"ovf":0,"sat":8,"expected_ovf":0,"expected_sat":8,"params_match":true,"params":{...six values}}`.
A bench fails (`$fatal`) on any mismatch or stale parameter; the line is printed before `$fatal` so a
failing run still reports numbers.

## Reference arithmetic, cycles and measured results (example)

**Arithmetic contract** (the docstring of `ref/qref.py` is the specification; the RTL and the tests
follow it). The products of one group of `LANES` columns are summed exactly, added to the accumulator,
and the sum is clamped (`SB_SAT=1`) or wrapped (`SB_SAT=0`) to `SB_ACC_BITS`; an overflow event (`ovf`)
is a group addition whose exact result did not fit. After the last group of a row the accumulator is
divided by 2**`SB_SHIFT` with the rounding mode and clamped or wrapped to `SB_OUT_BITS`; a saturation
event (`sat`) is an output that did not fit. Rounding of negative values follows the arithmetic shift:
truncate = floor, half up = `(acc + (1 << (shift - 1))) >> shift`, nearest even = floor plus one when more
than half was dropped and the even neighbour on an exact tie; `SB_SHIFT=0` drops nothing in every mode.
The class is the argmax of the outputs, the lowest index winning a tie. Clamping is not associative, so
with `SB_SAT=1` the lane count changes where an accumulator clamps and the reference takes the lane
count as an input; wrapping gives the same result for every lane count. The weights and images are
defined at 8 bits and re-expressed for another `SB_DATA_BITS` (a left shift when widening; a half-up
shift and clamp when narrowing).

**Cycles.** `cycles per inference = ROWS * (COLS / LANES) + 1`, counted from the clock edge after the one
that samples `start` up to and including the edge after which `done` is high. With `SB_WEIGHT_MEM=1` the
bench first writes the weights (`ROWS * COLS` = 144 cycles) and writes each input vector in `COLS`
cycles; `total_cycles = load + vectors * (COLS + 1 + cycles per inference)`. The bench measures the
latency of every vector and counts a difference as a mismatch.

**Measured on 2026-11-23** with Verilator 5.020 through the daemon's own adapter (every row: mismatches
0, the cycles equal the formula, the expected event counts equal the RTL counters) and Yosys 0.62
`synth -flatten` through the synthesis-statistics step (generic technology-independent cells; an
estimate, no placement, routing or timing):

| Preset (stage 3) | Parameters changed from the baseline | Vectors | Cycles per inference | Load | ovf | sat | Accuracy (RTL = reference, 24 images) | Generic cells |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | none: 8-bit, 20-bit accumulator, 4 lanes, shift 9, half up, saturate, ROM | 44 | 37 | 0 | 0 | 19 | 23 | 6,642 |
| narrow | 4-bit, 12-bit accumulator, shift 2 | 44 | 37 | 0 | 0 | 9 | 24 | 3,446 |
| wide | 12-bit, 28-bit accumulator, 12 lanes, shift 14, 12-bit outputs | 44 | 13 | 0 | 0 | 10 | 23 | 18,629 |
| serial | 1 lane | 44 | 145 | 0 | 0 | 19 | 23 | 3,115 |
| stress | 16-bit accumulator, shift 4, nearest even | 42 | 37 | 0 | 170 | 146 | 22 | 6,329 |
| weight-ram | weights in a register array | 44 | 37 | 144 | 0 | 19 | 23 | 11,112 |

Other points: 6 lanes 25 cycles and 12 lanes 13; stage 2 at its defaults (26 directed streams, 267
terms) 300 cycles, ovf 0, sat 8, and with 4-bit data, a 12-bit accumulator, shift 2, nearest even 368
cycles, ovf 5, sat 8; stage 1 synthesises to 721 generic cells and the default quantised MAC to 970.
The baseline maps to 3,542 iCE40 cells (2,926 LUT4, 483 flip-flops, 131 carry) and 1,746 xc7 cells (203
flip-flops, 4 DSP blocks) through the product's own route (the figures of an earlier development script,
3,674 and 1,692, were not reproduced and are withdrawn; the other presets were not mapped to FPGA targets
in the acceptance run). All totals count Yosys's one `$scopeinfo` bookkeeping cell. The
weight array adds about 1,150 flip-flops (there is no SRAM macro). 24 images are too few to rank
precisions: the 4-bit preset's 24 of 24 against the baseline's 23 is one image. The accumulators of the
24 images need at most 17 bits, so the stress preset overflows only because its accumulator is 16 bits.

**Negative controls** (opt-in native tests): changing one expected constant in `generated/vectors.svh`
fails the simulation with `first_mismatch` naming the field (`acc[0]`, expected, actual); changing a
define without regenerating is reported as `params_match: false` and as the vectors whose rounding really
differs; flipping the RTL's rounding rule (half up behaving as nearest even, and the reverse) with the
reference untouched is caught; stale weights stop the compile with "weights.svh was generated for
SB_DATA_BITS=8 but this build uses 6"; invalid parameters stop elaboration with the parameter named.

**Reproducibility.** `ref/gen_vectors.py` is integer-only and writes LF bytes without timestamps. The
four generated files are byte-identical across runs, `PYTHONHASHSEED` values, host Python 3.13 and the
managed runtime's Python 3.12.3 (tested for two parameter sets). The report records the tool name
`qref.py`, the script, the model hash and the SHA-256 of every generated file; it does not record the
interpreter version of a run (that would break byte-identity): the script runner's `script-manifest.json`
does. On a Windows checkout with `core.autocrlf` these files must keep LF (`-text` or `eol=lf` for
`examples/inference-mac/generated/**` and `model/**` in `.gitattributes`), or their recorded hashes stop
matching the bytes on disk.

**Known issue (open on 2026-11-23).** `adapters/digital.py` wraps `-I` and `-D` options in quotes and Yosys
keeps the quotes, so the structural clock/reset review fails for any project with `design.includeDirs`
(this example now has two) until the options are passed unquoted, as `synth_stats.py` does. The
example's own test for it skips itself with that reason until the adapter is fixed. Until then the
existing `tests/daemon/test_digital_learning.py::test_learning_native_simulation_and_elaboration[inference-mac]`
also fails at its last step (`Native cdc failed or was unproven`), because the template now has include
directories; with the unquoted options applied in memory, all three existing inference-mac tests
(template creation, guide links, native simulation plus review) pass. The fix belongs in
`adapters/digital.py`, not in the example: pass `-I<dir>` and `-D<name>=<value>` unquoted after checking
them against `A-Za-z0-9_./+=-`, and keep `quote()` for the source paths.

How the daemon reads it (Verilator and Icarus adapters alike): the **last** output line that starts
with `SB_RESULT ` (prefix and one space, at the very start of the line) is parsed as JSON. A JSON
object is written to `sb-result.json` in the run's directory and added to the job's artifacts (media
type `application/json`, after any waveform); a line that is not valid JSON, not an object, or contains
`NaN`/`Infinity` is written as `{"error": "...", "line": "<first 300 characters>"}` instead, and the raw
line stays in the job log. A line is never a reason to fail the job, and a run that fails
(non-zero exit) still gets `sb-result.json` so its numbers stay reachable. No line, no file.
`params` (the `SB_*` values the bench was compiled with) lets the summary tell whether a result belongs
to the parameters now in effect.

## Daemon pieces

* **Verilator and Icarus adapters** collect `SB_RESULT` into the artifact `sb-result.json` (and keep the
  raw log), as described above.
* **Project script runner** (`POST /api/v1/scripts/run`, `daemon/nanomuckd/script_runner.py`): runs a
  project's own Python script (`python3 -I -B`, stdlib only) in the managed runtime with a wall-clock
  limit (`timeout -s KILL`), output cap, cancellation and a recorded manifest of the files written
  (SHA-256 before/after). It is an explicit user action ("runs a Python script from this project"), never
  automatic on open or import: the IDE asks first and only then calls the route. **It executes project code
  with the user's permissions inside the managed runtime**; the limits bound time and output, they are not a
  sandbox. Trusted shipped scripts only for this lab; the learning course does not use it.
* **Synthesis statistics** (`POST /api/v1/engineering/synth-stats`, target `generic | ice40 | xc7`,
  `daemon/nanomuckd/synth_stats.py`): one Yosys run, `read_verilog -sv` (with the project's include
  directories and defines) then `hierarchy -check -top`, `synth -flatten` (generic), `synth_ice40` or
  `synth_xilinx -family xc7 -flatten -noiopad -noclkbuf`, and `stat -json`, parsed into cells by type and a
  total, with provenance `{tool, version, command, defines, sourceHashes, ranAt, scope}`; plus a parser for
  LibreLane's `06-yosys-synthesis/reports/stat.json` (SKY130A cells and area, run id and LibreLane version
  from the job record) from a synthesis-only partial run. These are *estimates*: generic cell counts, FPGA LUT
  counts without placement or vendor tools, and standard-cell area before placement. The record says which
  and names what it leaves out. Yosys keeps the quotes of a quoted option, so include directories and define
  values are passed unquoted and must be plain (`A-Za-z0-9_./+-`, no spaces); anything else is refused with a
  message rather than mangled.
* **Lab descriptor** (`ai/inference-lab.json`): parameters with ranges, presets, stages (top and
  testbench per stage), script names and output paths. Validated by the daemon; unknown keys rejected.
  The exact shape is in the next section.

## Lab descriptor (`ai/inference-lab.json`), daemon contract

The file is validated against `schemas/inference-lab.schema.json` (JSON Schema 2020-12, every object
closed: an unknown key is an error) and then checked semantically by `daemon/nanomuckd/inference_lab.py`.
All paths are project-relative with forward slashes. The project file stays the single
source of truth for the *applied* values: the lab writes `design.defines`, `design.top` and
`simulation.top` into it, nothing else. Every stage's RTL and bench files must therefore already be listed
in `design.sources` / `design.testbenches` (a missing one is a warning in the lab response).

```jsonc
{
  "schemaVersion": 1,
  "title": "Quantised inference lab",              // optional
  "description": "...",                            // optional
  "parameters": [{
    "id": "SB_DATA_BITS",                          // ^SB_[A-Z0-9_]+$ ; becomes -DSB_DATA_BITS=<int>
    "label": "Data width", "description": "...", "unit": "bits",   // optional text
    "type": "int",                                 // only "int"
    "min": 4, "max": 12, "default": 8,             // integers, min <= default <= max
    "choices": [1, 2, 4, 6, 12]                    // optional discrete set inside [min, max]; default must be in it
  }],                                              // a model-fixed value is min == max == default
  "rules": [{                                      // cross-parameter rules, all must hold
    "id": "lanes-divide-cols",
    "expr": "SB_COLS % SB_LANES == 0",             // see grammar below
    "message": "SB_LANES must divide SB_COLS"
  }],
  "stages": [{
    "id": "mv_accel",                              // ^[a-z][a-z0-9_-]{0,31}$
    "label": "Stage 3: matrix-vector accelerator", "description": "...",   // label required
    "top": "mv_accel",                             // -> design.top
    "testbench": "mv_accel_tb",                    // -> simulation.top
    "files": ["src/mv_accel.sv", "tb/mv_accel_tb.sv"],   // must exist; top and testbench must be defined in them
    "parameters": ["SB_DATA_BITS", "SB_ACC_BITS"], // ids written as defines for this stage; omitted = all; [] = none
    "defaults": {"SB_ACC_BITS": 20}                // optional per-stage default (stage 2 uses 24, stage 3 uses 20)
  }],
  "presets": [{
    "id": "tiny", "label": "Tiny 4-bit", "description": "...",
    "stage": "mv_accel",                           // one stage's parameters only
    "values": {"SB_DATA_BITS": 4, "SB_LANES": 6}   // in range, in choices, rules hold on the resolved set
  }],
  "scripts": [{
    "id": "vectors", "label": "Generate vectors and reference report",
    "path": "ref/gen_vectors.py",                  // a regular .py file inside the project
    "args": ["--check"],                           // optional fixed arguments (<= 16)
    "outputs": ["generated/vectors.svh"],          // files it writes (reported with SHA-256 by the lab response)
    "stages": ["mv_accel"],                        // optional: stages it applies to (omitted = all)
    "timeoutSeconds": 60                           // optional, 1..300
  }],
  "reference": {"report": "generated/reference-report.json"}   // optional: the reference script's JSON report
}
```

**Resolved values.** A stage's values are: the project's `design.defines` entry if present and valid,
else the stage default, else the parameter default. `apply` writes every parameter of the stage as a
define (so the project file shows what ran), keeps defines that are not lab parameters, removes lab
parameters the new stage does not use, and does nothing (no file write) when nothing changes. Values
omitted from an apply request keep their current resolved value.

**Rule grammar** (`expr`, at most 200 characters, evaluated with a small checked evaluator, never `eval`):
integer literals, `True`/`False`, parameter ids, `+ - * // % << >>`, unary `-`, comparisons
(`== != < <= > >=`, chains allowed), `and`, `or`, `not`, parentheses. A rule applies to a stage only when
every parameter it names is one of that stage's parameters. Defaults and presets must satisfy the rules.

**Script contract (what the shipped scripts must do).** They run as `python3 -I -B <path> <args>` with the
project root as the working directory, stdlib only. `-I` means the script's own directory is **not** on
`sys.path`: a script that imports a sibling module must insert its directory itself
(`sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))`). Read the applied parameters from the
project descriptor's `design.defines` (the one `*.nanomuck` or `*.sbproj` in the working directory) so reference, RTL and
synthesis use the same numbers; write only inside the project, with LF line endings and no timestamps, so
outputs are byte-reproducible. Exit status non-zero means failure; stdout and stderr are merged into the job
log. Generated files that RTL reads must be listed in `design.includeDirs` (headers) or `design.dependencies`
(data) so a changed file marks earlier simulation results stale.

### Daemon API (all `descriptorPath` values are the project file)

| Route | Result |
| --- | --- |
| `GET /api/v1/inference/lab?descriptorPath=` | `{present, labPath, sha256, descriptor, errors, warnings, stage, values, ruleViolations, generated}`; never fails on a bad descriptor, it lists the errors |
| `POST /api/v1/inference/apply` `{descriptorPath, stage, values, expectedDescriptor?}` | the updated project (like `PUT /projects/settings`); 400 with every problem named; 409 while runs are active; `expectedDescriptor` (the caller's copy) is compared with the file so a stale view is rejected |
| `POST /api/v1/inference/check` same body | `{ok, errors, values}`, nothing written (live validation) |
| `GET /api/v1/inference/summary?descriptorPath=` | `{stage, params, reference, simulation, resources, asic, verified}`, built only from recorded job records and their artifacts, with freshness |
| `POST /api/v1/scripts/run` `{descriptorPath, script, args?, timeoutSeconds?}` | 202 job (`script-...`, kind `digital_verification`) |
| `POST /api/v1/engineering/synth-stats` `{descriptorPath, target}` | 202 job (`synth-...`, kind `digital_verification`), `target` is `generic`, `ice40` or `xc7` |

Script jobs write `script-manifest.json` (script path and SHA-256, arguments, interpreter version,
exit code, seconds, whether it timed out, and the SHA-256 of every file under the project, outside
`.wafersmith/`, that changed, appeared or was removed, at most 200 entries) and `output.log`. Synthesis
jobs write `synth-stat.json` (parsed cells and provenance), the raw `stat.json`, `synth.ys` and `synth.log`.
A script runs project code with the user's permissions inside the managed runtime: it is started only by
an explicit user action and is stopped by `timeout -s KILL` (default 60 s, at most 300 s) or by cancelling
the job. Processes a script moves into another session are not covered by the kill.

### What the summary says when it does not know (after the review of 2026-11-24)

* **Interrupted.** A simulation or LibreLane record still "running" or "queued" with no owner (the daemon
  stopped) reads `interrupted` (`simulation.interruptedJobId`, `asic.interruptedJobId`), not "in progress"
  for ever, and it does not hide an older finished run: that run stays the evidence, with a sentence that a
  later run was interrupted and proves nothing.
* **The `asic.setup` object** keeps two numbers apart: `judgedSlackNs` (setup slack at the corners the build
  policy judges, `judgedCorners`, by default `*tt*`) and `worstSlackNs` with its `worstCorner` (the worst of
  every corner LibreLane timed); `corners` counts them and `unjudgedBelowZero` counts the corners the policy
  does not judge that are below zero. A build can be **accepted** with +9.3 ns at the judged corners and
  still be below zero at slow corners: the row says both and says that timing is not closed there. Neither
  number is called "the" slack.
* **Area has names.** `asic.areaUm2` is the *instance area* (every placed instance, fill cells included, so it
  equals the core area `asic.coreAreaUm2`); `asic.standardCellAreaUm2` is the area of the standard cells
  alone, when the run recorded it. `asic.checks` counts the check results recorded with the build.
* **Accepted with no checks is not verified.** A build marked accepted but with zero recorded check results
  reads `not_performed` in the summary's `verified` rows and "Finished, not judged" on the lab's step card.
* **Only a build of the whole chip counts as the ASIC build.** A timing check before the layout, a run up to
  one step, the build of one block and a trial of an experiment are left out: they neither stand in for a
  build nor hide the one before them.
* **A failed simulation names its first mismatch** (vector, field, expected and actual, as the bench printed
  them, shortened); "0 mismatches of 0 vectors" is not "verified".

## Verified vs not verified (shown in the IDE)

| Target / stage | Status |
| --- | --- |
| Verilator RTL simulation, bit-exact vs reference | verified in this pass (see progress record) |
| Yosys technology-independent / iCE40 / xc7 resource estimates | produced with Yosys 0.62; estimates, not place-and-route |
| LibreLane synthesis + full flow, SKY130A | verified in this pass for the stated parameter set(s) |
| FPGA place and route, timing closure, board bring-up | **not performed**: no Vivado/Quartus/nextpnr integration |
| Silicon, shuttle precheck | not applicable |

## Acceptance (also in the progress record)

Bit-exact RTL vs reference (mismatches 0) for at least three precision/lane settings including a
saturating one; a negative control (flip one reference constant or one RTL constant) makes the job fail;
vector generation is byte-identical across two runs and between host and WSL Python; measured
cycles equal the published formula; resources and area carry provenance; one LibreLane SKY130A run of
the accelerator ends accepted (or the failure is recorded with its cause); the lab opens, edits
parameters, runs, shows results and reopens after a restart.
