# Bringing a Vivado SystemVerilog core to NanoMuck

NanoMuck is an ASIC workbench, not a replacement for Vivado board builds.
Keep the FPGA board wrapper/project separate from the portable compute core.
There is no automatic Vivado, Quartus or nextpnr build/program adapter yet.

## Ask a collaborator for these inputs

- Ordered synthesizable .sv/.v source list (packages first), includes and defines.
- Top module, clock/reset specification and external interface protocol.
- Self-checking testbench and golden input/output vectors from FPGA/reference model.
- Weights/ROM initialization/data files and explicit redistribution permissions.
- Precision, signed arithmetic, overflow/saturation, throughput/latency, memory and area goals.
- List of Xilinx DSP/RAM/PLL/I/O IP, any licensed/encrypted blocks and intended replacements.
- Vivado reports and board constraints as reference evidence, not ASIC signoff.

Do not request confidential/licensed IP for publication. RTL ownership stays with
the collaborator. ONNX/Python inference models are not directly compilable RTL.

## In the IDE

For a first trial, create **Portable inference MAC** under **Digital · FPGA handoff**.
Its native testbench checks a small signed dot product; it is not a trained model
or evidence that a collaborator's FPGA/ASIC design already works.

1. Save current edits and stop native sessions. Use **File → Import RTL / FPGA → ASIC**.
2. Browse to the core folder. It cannot lie inside another NanoMuck project: copy it to a
   place outside first. NanoMuck looks through it and fills in the top module, the
   files in compile order, the testbench, include folders, data files of `$readmemh` and the
   clock of the board's `.xdc` or `.sdc`. This is a guess from the text: look through it, and
   change what is wrong. What you typed yourself stays. When more than one module can be the
   top, each has a button. When more than one testbench uses the top, a note names them with
   their files, also when all of them are called `testbench`, and says which one is filled in. Do not include the testbench in synthesis sources.
   While something is missing, **Import and open** cannot be pressed and says what. A top
   module that is in none of the files is refused, with the names that were found.
3. Add testbench files and its simulation top. Add include folders, defines and
   weights/vectors to explicit dependencies. Files outside the folder must be
   copied in with permission; the importer does not follow escaping paths.
4. Enter clock port/period only when known. This configures a SKY130 core, not a
   complete chip. No clock defaults, die dimensions or board pin rules are guessed.
5. **Import and open** creates a new project file (`.nanomuck`) without modifying RTL or overwriting existing projects.
   Import itself runs no RTL or project scripts. Before the first simulation, check or
   build, NanoMuck asks once **Run code from this project?** Say yes only to sources
   you trust: simulators and HDL tasks run code with your permissions and can change your
   Windows files. The question is your consent, not a sandbox
   ([Trusting a project](user-guide/WORKSPACE.md#trusting-a-project)).
6. After the import the form closes and the review of the new project is shown. For the
   project that is open, press **Check portability**. Click a finding to navigate to its source in the same IDE.
   This is a conservative text scan, not a language parser or certification.
   It also names start values (`reg x = 1`, `initial`): they work only in an FPGA.
   In a chip a reset must set these registers. A data file of `$readmemh` that lies beside the
   source that reads it, or under the written path from the project folder, is found by every
   run and needs no list. A simulation also finds a listed file by its bare name, the chip build
   does not: the review names such a file. When the list alone helps, the finding has a button
   that puts the file there.
7. Run native simulation, lint and structural CDC checks. Configure real golden
   reference equivalence/formal checks; never infer equivalence from a clean scan.
8. Resolve vendor IP. DSP multiplication can be generic RTL but costs area; FPGA
   block RAM is not an ASIC SRAM. Choose a proven ASIC macro or small synthesized
   memory implementation with explicit initialization/interface behavior.
9. Specify I/O timing budgets and clock domains, synthesize/place/route, then inspect
   gates/STA/DRC/LVS in native tools. Check signed fixed-point results against FPGA
   vectors, including reset, stalls, backpressure and precision corner cases.
10. Export an RTL handoff ZIP. It snapshots selected source/header/data/SDC inputs,
    descriptor, hashes and findings, excluding unrelated files and run directories.
    The files of the FPGA board (`.xdc`, `.qsf`, `.pcf`) are left out, and the window
    names them: a chip does not use them. **Show in folder** leads to the ZIP.
    Review licenses before sharing. The ZIP is **not** a foundry submission package.

Use a selected shuttle's official integration/acceptance rules for chip assembly,
power/pads, timing, full-chip verification and submission. A passing FPGA or core
GDS does not establish tapeout readiness or commercial-tool coverage.

## Actual integration boundaries

| Platform | NanoMuck integration |
| --- | --- |
| Vivado/Quartus | External board validation; manual portable RTL handoff |
| Verilator | Native RTL/testbench simulation, supported language subset |
| Yosys | Native elaboration/synthesis/equivalence within implemented coverage |
| LibreLane + SKY130 | Real ASIC core flow; requires explicit configuration |
| OpenROAD/KLayout | Native physical output and timing inspection |
| VHDL / encrypted IP / ONNX | Not integrated; no silent conversion |

Sources: [Verilator language support](https://github.com/verilator/verilator/blob/master/docs/guide/languages.rst),
[Yosys frontends](https://yosyshq.readthedocs.io/projects/yosys/en/stable/cmd/index_frontends.html),
[LibreLane configuration](https://librelane.readthedocs.io/en/latest/reference/configuration.html).
LibreLane itself has a separate VHDL flow; NanoMuck's current adapter does not expose it.
