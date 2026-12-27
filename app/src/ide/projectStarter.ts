import microProfile from "../../../daemon/nanomuckd/resources/microfabrication-starter.json?raw";
import { emptyDrawing } from "./emptyDrawing";
import { hdlNameProblem, windowsNameProblem } from "./fileNames";
import type { PdkNode, ProjectInfo } from "../types";

export type StarterKind = "rtl" | "verilog" | "testbench" | "sdc" | "xdc" | "spice" | "schematic" | "layout" | "reference" | "header" | "vhdl" | "tcl" | "notes" | "python" | "c" | "cpp" | "cHeader" | "assembly" | "linker" | "cmake" | "platformGuide" | "process";
export interface StarterFile { kind: StarterKind; path: string; enabled: boolean }
/** The chip process of a new project, with the cell library its ASIC build uses. */
export interface StarterNode { id: PdkNode; scl: string }
export const DEFAULT_NODE: StarterNode = { id: "sky130A", scl: "sky130_fd_sc_hd" };
/**
 * What LibreLane's own timing file sets for each process beside the limits that are the same for all: how long an edge may take, how much one
 * output may charge, the gate that drives an input, and the load of an output. A process that is not here gets general values. The numbers are
 * those of KITS in daemon/nanomuckd/constraints.py; tests/starter-timing-cases.json holds both to it.
 */
const KIT_LIMITS: Readonly<Record<string, { edgeNs?: number; chargePf?: number; driver: string; loadPf: number }>> = {
  "sky130A sky130_fd_sc_hd": { edgeNs: 0.75, chargePf: 0.2, driver: "sky130_fd_sc_hd__inv_2 -pin Y", loadPf: 0.033442 },
  "ihp-sg13g2 sg13g2_stdcell": { driver: "sg13g2_buf_4 -pin X", loadPf: 0.006 },
  "ihp-sg13cmos5l sg13cmos5l_stdcell": { driver: "sg13cmos5l_buf_4 -pin X", loadPf: 0.006 },
};
/** The timing file of the small counter. It takes the place of LibreLane's own, so what is not in it is not checked. */
function starterSdc(period: number, node: StarterNode): string {
  const kit = KIT_LIMITS[`${node.id} ${node.scl}`], outside = Number((period * 0.2).toPrecision(4));
  return [
    "# Timing rules: what the circuit may expect from the world outside. The numbers are assumptions;",
    "# for a real chip, use the timing of the parts around it. This file takes the place of the one that",
    ...kit ? ["# the chip tools bring. The limits below are the same as there, so keep them."]
      : ["# the chip tools bring. The margins and the limit for the inputs are the same as there, so keep them.", "# The edge of the inputs and the load are general values."],
    "",
    `# The clock: one edge every ${period} ns. The edge may come 0.25 ns early or late, and it takes 0.15 ns.`,
    `create_clock -name clk -period ${period} [get_ports clk]`,
    "set_clock_uncertainty 0.25 [get_clocks clk]",
    "set_clock_transition 0.15 [get_clocks clk]",
    "# Safety margin: every delay may be 5 % shorter or 5 % longer than calculated.",
    "set_timing_derate -early 0.95",
    "set_timing_derate -late 1.05",
    "# One output may drive at most 10 inputs.",
    "set_max_fanout 10 [current_design]",
    ...kit?.edgeNs ? [`# An edge may take at most ${kit.edgeNs} ns: a slow edge makes the gate behind it late.`, `set_max_transition ${kit.edgeNs} [current_design]`] : [],
    ...kit?.chargePf ? [`# One output may charge at most ${kit.chargePf} pF: the wire and all inputs on it together.`, `set_max_capacitance ${kit.chargePf} [current_design]`] : [],
    `# The inputs change ${outside} ns after the clock edge, and the next chip needs the output ${outside} ns before its own.`,
    "# Write every input here except the clock.",
    `set_input_delay ${outside} -clock clk [get_ports {rst_n enable}]`,
    `set_output_delay ${outside} -clock clk [all_outputs]`,
    ...kit ? [`# What drives each input: a gate of ${node.id}. In another process it has another name.`, `set_driving_cell -lib_cell ${kit.driver} [all_inputs]`]
      : ["# How long the edge of an input takes.", "set_input_transition 0.15 [all_inputs -no_clocks]"],
    "# What each output has to charge. A pad or a board needs more.",
    `set_load ${kit?.loadPf ?? 0.033} [all_outputs]`,
    "",
  ].join("\n");
}
/** The size of the starting chip in micrometres. Without one the build makes it as small as its cells, and then the power lines do not fit. */
const STARTER_DIE: Partial<Record<PdkNode, [number, number, number, number]>> = { sky130A: [0, 0, 100, 100], "ihp-sg13g2": [0, 0, 100, 100], "ihp-sg13cmos5l": [0, 0, 100, 100] };
const OTHER_DIE: [number, number, number, number] = [0, 0, 150, 150];
/** The settings without the size of the starting chip, for a design that is another one now: the build chooses then. Any other size is a choice of the person and stays. */
export function withoutStarterSize<T extends { asic?: unknown }>(settings: T): T {
  const asic = settings.asic as { dieArea?: unknown } | undefined;
  if (![OTHER_DIE, ...Object.values(STARTER_DIE)].some(size => JSON.stringify(size) === JSON.stringify(asic?.dieArea))) return settings;
  const { dieArea: _, ...rest } = asic!;
  return { ...settings, asic: rest };
}
/** The settings without the values for the parameters of the top module: another module does not have the same parameters. */
export function withoutValues<T extends { design?: unknown }>(settings: T): T {
  const design = settings.design as { parameters?: unknown } | undefined;
  if (design?.parameters === undefined) return settings;
  const { parameters: _, ...rest } = design;
  return { ...settings, design: rest };
}
/** The settings for a design that starts with another module now. */
export const forAnotherTop = <T extends { asic?: unknown; design?: unknown }>(settings: T): T => withoutValues(withoutStarterSize(settings));
/** Said after such a change, when it took values away. */
export const VALUES_GONE = "The values of the parameters are gone, because the design starts with another module now.";
export const valuesGone = (before: { design?: { parameters?: unknown } } | null | undefined, after: { design?: { parameters?: unknown } } | null | undefined): string =>
  before?.design?.parameters !== undefined && after?.design && after.design.parameters === undefined ? VALUES_GONE : "";
export interface StarterOptions { top: string; clockNs: number; physical: boolean; files: StarterFile[]; node?: StarterNode; /** The process kit of `node` is on this computer. */ nodeInstalled?: boolean }
/** `opens`: the window in which the work on such a project begins. */
export interface StarterPlan { files: { path: string; content: string; kind?: StarterKind }[]; settings: Partial<ProjectInfo["descriptor"]>; opens?: "microfabrication" }
/** What the form asks for beside the files. */
export type SetupField = "process" | "name" | "clock" | "asic";
/** Why there is no plan, and the field that has to change. */
export class StarterError extends Error {
  readonly field: SetupField | StarterKind;
  constructor(field: SetupField | StarterKind, message: string) { super(message); this.field = field; }
}
/** The kinds of starting file. The first ending is the usual one; `top` in a path stands for the name of the module, circuit or cell. */
export const FILE_TYPES: { kind: StarterKind; label: string; path: string; extensions: string[] }[] = [
  { kind: "rtl", label: "SystemVerilog design", path: "src/top.sv", extensions: [".sv"] },
  { kind: "verilog", label: "Verilog design", path: "src/top.v", extensions: [".v"] },
  { kind: "testbench", label: "SystemVerilog testbench", path: "tb/top_tb.sv", extensions: [".sv"] },
  { kind: "sdc", label: "ASIC timing constraints (SDC)", path: "constraints/top.sdc", extensions: [".sdc"] },
  { kind: "xdc", label: "FPGA constraints (XDC; manual board configuration)", path: "constraints/board.xdc", extensions: [".xdc"] },
  { kind: "spice", label: "SPICE simulation netlist", path: "analog/top_rc.cir", // not the name of the drawing: this one runs, and it is an RC example
    extensions: [".cir", ".spice", ".sp", ".spi"] },
  { kind: "schematic", label: "Xschem schematic (blank drawing)", path: "schematic/top.sch", extensions: [".sch"] },
  { kind: "layout", label: "Magic layout (blank cell)", path: "layout/top.mag", extensions: [".mag"] },
  { kind: "reference", label: "Circuit the drawing is compared with", path: "reference/top.spice", extensions: [".spice", ".cir", ".sp", ".spi"] },
  { kind: "header", label: "Verilog include file", path: "include/definitions.svh", extensions: [".svh", ".vh"] },
  { kind: "vhdl", label: "VHDL source (manual external flow)", path: "src/component.vhd", extensions: [".vhd", ".vhdl"] },
  { kind: "tcl", label: "Tcl script (not executed automatically)", path: "scripts/setup.tcl", extensions: [".tcl"] },
  { kind: "notes", label: "Design notes", path: "docs/design.md", extensions: [".md"] },
  { kind: "python", label: "Python automation / host script", path: "scripts/analyze.py", extensions: [".py"] },
  { kind: "c", label: "C software source", path: "sw/main.c", extensions: [".c"] },
  { kind: "cpp", label: "C++ host software source", path: "host/main.cpp", extensions: [".cpp"] },
  { kind: "cHeader", label: "C/C++ header", path: "sw/include/platform.h", extensions: [".h"] },
  { kind: "assembly", label: "Assembly startup scaffold (target setup required)", path: "sw/startup.S", extensions: [".S"] },
  { kind: "linker", label: "Firmware linker scaffold (memory map required)", path: "sw/link.ld", extensions: [".ld"] },
  { kind: "cmake", label: "CMake host build (requires compiler and CMake)", path: "CMakeLists.txt", extensions: ["CMakeLists.txt"] },
  { kind: "platformGuide", label: "Software / platform usage guide", path: "docs/platform.md", extensions: [".md"] },
  { kind: "process", label: "Process profile (materials, thicknesses, masks)", path: "process/process-profile.json", extensions: [".json"] },
];
/** The kinds of project: the files each one starts with, and what a person has to know before the first step. */
export const WORKFLOWS: Record<string, { label: string; kinds: StarterKind[]; about?: string }> = {
  digital: { label: "Digital RTL", kinds: ["rtl", "testbench", "sdc", "notes"], about: "The design is a small counter with a test that runs at once. Put your own circuit in its place." },
  analog: { label: "Analog SPICE / schematic", kinds: ["spice", "schematic", "notes"], about: "The netlist is a small RC example that can be simulated at once. The schematic is empty: draw it in Xschem." },
  mixed: { label: "Mixed-signal starting files", kinds: ["rtl", "testbench", "sdc", "spice", "schematic", "notes"], about: "The digital and the analog files are two separate starts, not yet one mixed-signal chip. The netlist is a small RC example that can be simulated at once." },
  layout: { label: "Physical layout drawing", kinds: ["layout", "reference", "notes"], about: "The layout check compares the drawing with a circuit, a SPICE netlist. Both are empty at first, and an empty one never passes." },
  micro: { label: "Thin film / MEMS", kinds: ["process"], about: "For films, sensors and masks, not for a transistor chip. The process profile holds the values of your lab; what is not known yet says so." },
  software: { label: "Python / C / C++ host software", kinds: ["python", "c", "cpp", "cHeader", "cmake", "platformGuide"], about: "Programs for a computer, not a circuit. CMake builds the C and C++ files that are ticked here." },
  firmware: { label: "Processor firmware / platform scaffolding", kinds: ["c", "cHeader", "assembly", "linker", "platformGuide"], about: "Firmware needs the start code and the memory map of your processor. These files mark where they go." },
  custom: { label: "Custom / completely empty", kinds: [] },
};
const HDL: StarterKind[] = ["rtl", "verilog", "testbench", "sdc"];
const USED_BY: Record<SetupField, StarterKind[]> = {
  process: ["rtl", "verilog", "schematic", "layout"], name: [...HDL, "spice", "schematic", "layout", "reference"], clock: HDL, asic: ["rtl", "verilog"],
};
const ticks = (files: StarterFile[], kinds: StarterKind[]) => files.some(file => file.enabled && kinds.includes(file.kind));
/** What has to be asked: only what a ticked file uses. */
export const setupFields = (files: StarterFile[]): Set<SetupField> => new Set((Object.keys(USED_BY) as SetupField[]).filter(field => ticks(files, USED_BY[field])));
/** What the one name of the starting files is the name of. */
export const nameLabel = (files: StarterFile[]) => ticks(files, HDL) ? "Top module name" : ticks(files, ["layout"]) ? "Cell name" : "Circuit name";
/** The module of the Verilog file that stands beside a SystemVerilog design. */
const besideName = (top: string) => `${top}_verilog`;
const bothDesigns = (files: StarterFile[]) => files.filter(file => file.enabled && (file.kind === "rtl" || file.kind === "verilog")).length === 2;
/** Where a starting file goes: it has the name of its module, circuit or cell. Lint reports a module in a file of another name. */
const starterPath = (kind: StarterKind, top: string, both = false) =>
  FILE_TYPES.find(type => type.kind === kind)!.path.replace(/\btop(?=(_tb|_rc)?\.)/, () => kind === "verilog" && both ? besideName(top) : top);
/** The files after the module got another name, or after a kind of file was chosen or left out. A path that the person wrote stays. */
export const renameStarter = (files: StarterFile[], from: string, to = from): StarterFile[] =>
  files.map(file => [false, true].some(both => file.path === starterPath(file.kind, from, both)) ? { ...file, path: starterPath(file.kind, to, bothDesigns(files)) } : file);
export function starterPreset(domain: string, top = "my_design"): StarterFile[] {
  const kinds = WORKFLOWS[domain]?.kinds ?? [];
  return FILE_TYPES.map(type => ({ kind: type.kind, path: starterPath(type.kind, top), enabled: kinds.includes(type.kind) }));
}
export function buildStarter(options: StarterOptions): StarterPlan {
  const selected = options.files.filter(file => file.enabled), asked = setupFields(options.files);
  if (asked.has("name")) {
    const circuit = ticks(options.files, HDL);
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(options.top) || circuit && hdlNameProblem(options.top)) throw new StarterError("name", circuit ? "Use a valid, non-keyword module name, such as my_design." : `Give the ${ticks(options.files, ["layout"]) ? "drawing" : "circuit"} a name of letters, digits and _.`);
    const reserved = windowsNameProblem(options.top);
    if (reserved) throw new StarterError("name", reserved);
  }
  if (asked.has("clock") && (!Number.isFinite(options.clockNs) || options.clockNs < 0.01 || options.clockNs > 1000000)) throw new StarterError("clock", "Clock period must be between 0.01 and 1000000 ns.");
  const used = new Map<string, StarterKind>();
  const paths = new Map<StarterKind, string>();
  for (const file of selected) {
    const path = file.path.trim().replaceAll("\\", "/"), wrong = (message: string) => new StarterError(file.kind, message);
    const endings = FILE_TYPES.find(type => type.kind === file.kind)!.extensions;
    if (file.kind === "cmake" && path !== "CMakeLists.txt") throw wrong("The host build file must be CMakeLists.txt in the project root.");
    if (!endings.some(ending => path.toLowerCase().endsWith(ending.toLowerCase()))) throw wrong(`The name of this file must end in ${endings.join(", ").replace(/, ([^,]*)$/, " or $1")}.`);
    if (path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === ".." || windowsNameProblem(part))) throw wrong("File paths must be safe project-relative paths, such as src/top.sv.");
    const key = path.toLowerCase();
    if (used.has(key) || ["readme.md", "guide.md"].includes(key) || key.startsWith(".wafersmith/")) throw wrong(`Duplicate or reserved path: ${path}`);
    used.set(key, file.kind); paths.set(file.kind, path);
  }
  for (const [path, kind] of used) if ([...used.keys()].some(other => other !== path && other.startsWith(`${path}/`))) throw new StarterError(kind, `A file cannot also be a folder: ${path}`);
  const rtl = paths.get("rtl") ?? paths.get("verilog"), bench = paths.get("testbench"), spice = paths.get("spice");
  const drawing = paths.get("layout"), reference = paths.get("reference"), cell = (drawing ?? "cell").split("/").at(-1)!.replace(/\.mag$/i, "");
  if (reference && !drawing) throw new StarterError("reference", "Select a Magic layout for the circuit it is compared with, or uncheck that circuit.");
  if (drawing && reference && !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(cell)) throw new StarterError("layout", "Give the drawing a name of letters, digits and _.");
  if (bench && !rtl) throw new StarterError("testbench", "Select a design source for the testbench, or uncheck the testbench.");
  if (options.physical && !rtl) throw new StarterError("asic", "ASIC setup needs a Verilog or SystemVerilog design source.");
  if (paths.has("cmake") && !paths.has("c") && !paths.has("cpp")) throw new StarterError("cmake", "Select a C or C++ source for the host CMake build.");
  const unsafe = paths.has("cmake") && (["c", "cpp", "cHeader"] as const).find(kind => /[$;\[\]]/.test(paths.get(kind) ?? ""));
  if (unsafe) throw new StarterError(unsafe, "CMake source/header paths must not contain $, semicolons or brackets.");
  const top = options.top, period = options.clockNs, node = options.node ?? DEFAULT_NODE;
  const shellPath = (path: string) => `'${path.replaceAll("'", `'"'"'`)}'`;
  const softwareKinds: StarterKind[] = ["python", "c", "cpp", "cHeader", "assembly", "linker", "cmake"];
  const softwareFiles = [...paths].filter(([kind]) => softwareKinds.includes(kind));
  const headerDirectory = paths.get("cHeader")?.split("/").slice(0, -1).join("/") || ".";
  const cmakeTargets = (["c", "cpp"] as const).filter(kind => paths.has(kind)).map(kind => `add_executable(sb_${kind} "${paths.get(kind)}")\n${paths.has("cHeader") ? `target_include_directories(sb_${kind} PRIVATE "${headerDirectory}")\n` : ""}add_test(NAME sb_${kind}_selfcheck COMMAND sb_${kind})`).join("\n\n");
  const content: Record<StarterKind, string> = {
    python: '#!/usr/bin/env python3\n"""Host automation starter; not synthesized and not executed automatically."""\nimport argparse\n\ndef main():\n    parser = argparse.ArgumentParser(description=__doc__)\n    parser.add_argument("--value", type=int, default=7)\n    args = parser.parse_args()\n    print(f"NanoMuck host script: value={args.value}")\n\nif __name__ == "__main__":\n    main()\n',
    c: "/* Software starter: returns 0 when its self-check passes.\n * For firmware, configure the CPU ABI, startup and memory map first.\n * This is NOT a hardware design or an automatically loaded ROM image. */\nint main(void) {\n    volatile unsigned value = 7u;\n    return value + 1u == 8u ? 0 : 1;\n}\n",
    cpp: "// Host-side C++ starter, not synthesizable RTL or an automatic DPI harness.\n#include <iostream>\nint main() {\n    std::cout << \"NanoMuck host self-check passed\\n\";\n    return 0;\n}\n",
    cHeader: "#ifndef SB_PLATFORM_H\n#define SB_PLATFORM_H\n/* Add reviewed platform declarations and register definitions here.\n * Do not guess peripheral addresses; use the RTL memory-map specification. */\n#endif\n",
    assembly: "/* Target-specific startup scaffold, deliberately no _start implementation.\n * Choose ISA/ABI, reset entry, stack, .data copy and .bss initialization.\n * Assembly syntax and instructions depend on the processor. */\n",
    linker: '/* UNCONFIGURED firmware linker scaffold. Not used by the host CMake build.\n * Replace this guard only after defining the actual CPU memory map:\n * ROM/RAM origin + length, entry point, stack/heap bounds, section placement\n * and .data load/runtime addresses. Inspect the linker map for overflow. */\nASSERT(0, "Configure the actual CPU memory map and startup before linking firmware");\nSECTIONS {\n  .text : { *(.text*) *(.rodata*) }\n  .data : { *(.data*) }\n  .bss : { *(.bss*) *(COMMON) }\n}\n',
    cmake: `# Host programs only: NOT the target CPU firmware or the ASIC build.\ncmake_minimum_required(VERSION 3.16)\nproject(NanoMuckHost LANGUAGES ${paths.has("c") ? "C" : ""} ${paths.has("cpp") ? "CXX" : ""})\nset(CMAKE_C_STANDARD 11)\nset(CMAKE_CXX_STANDARD 17)\nenable_testing()\n${cmakeTargets}\n`,
    platformGuide: `# Software and platform files\n\nThese files are separate from RTL. Python runs on the host/runtime; C/C++ host programs compile for that host. Firmware needs a CPU-specific compiler, startup, linker memory map and a ROM/loader connection to the RTL. Creating a file does not connect it automatically.\n\n## Your selected files\n\n${softwareFiles.map(([kind, path]) => `- ${kind}: ${path}`).join("\n") || "No software files selected."}\n\n## Run in NanoMuck\n\nOpen Terminal (Ctrl+backtick) in the project. On Windows this is Linux inside managed WSL, not Windows Python/PowerShell. Check your environment with sb-help. Nothing below runs automatically and no compiler is installed by this wizard.\n\n${paths.has("python") ? `Run the script: \`python3 ${shellPath(paths.get("python")!)} --value 8\`. Inspect it before running.\n\n` : ""}${paths.has("cmake") ? "With CMake and a host C/C++ compiler installed:\n\n```sh\ncmake -S . -B build/host\ncmake --build build/host\nctest --test-dir build/host --output-on-failure\n```\n\nCMake already references the source paths selected in the wizard. After renaming or adding files later, update CMakeLists.txt. The host build intentionally excludes assembly and linker scaffolds.\n\n" : "C/C++ files alone need a reviewed build recipe; they are not built by Simulate RTL or Build ASIC.\n\n"}## Firmware / platform checklist\n\n1. Choose the actual processor ISA, ABI and supported cross compiler.\n2. Derive ROM/RAM/peripheral addresses and sizes from your RTL/platform specification.\n3. Implement reset startup, stack, data initialization and peripheral headers.\n4. Configure the linker script with that memory map; its deliberate guard prevents accidental use.\n5. Compile + link to ELF, retain the map/disassembly, and check sections and stack bounds.\n6. Convert the image to the exact ROM/readmemh or loader format expected by your testbench.\n7. Configure that RTL/testbench interface, simulate the program and inspect its assertions and outputs.\n\nThe generic wizard does not automate this firmware pipeline. For a configured learning platform, create the RISC-V Out-of-Order Chip example and follow its README: bash sw/build.sh builds its software images, then Simulate RTL uses its existing loader/testbench. That recipe and its addresses are specific to that CPU, not universal defaults.\n\nSoftware paths are not inserted into design.sources. C/C++ is not automatically HLS, DPI or firmware co-simulation. Linker and startup templates are scaffolds, not deployable firmware.\n`,
    verilog: `// Editable starter. When SV is also selected, this is a separate reusable block.\nmodule ${paths.has("rtl") ? besideName(top) : top}(input clk, rst_n, enable, output reg [3:0] count);\nalways @(posedge clk)\n  if (!rst_n) count <= 4'd0; else if (enable) count <= count + 4'd1;\nendmodule\n`,
    rtl: `// A small example to start from: it counts clock edges while enable is 1. Replace it with your design.\nmodule ${top}(input logic clk, rst_n, enable, output logic [3:0] count);\nalways_ff @(posedge clk)\n  if (!rst_n) count <= 4'd0; else if (enable) count <= count + 4'd1;\nendmodule\n`,
    testbench: `\`timescale 1ns/1ps\nmodule ${top}_tb;\nlogic clk=0, rst_n=0, enable=0; wire [3:0] count;\n${top} dut(.*);\nalways #(${period}/2.0) clk=~clk;\ninitial begin\n  $dumpfile("${top}.vcd"); $dumpvars(0, ${top}_tb);\n  repeat(2) @(negedge clk);\n  if(count !== 0) $fatal(1,"reset failed");\n  rst_n=1; enable=1; repeat(3) @(negedge clk);\n  if(count !== 3) $fatal(1,"count failed: got %0d", count);\n  enable=0; @(negedge clk);\n  if(count !== 3) $fatal(1,"hold failed");\n  $display("PASS: starter reset, count and hold"); $finish;\nend\nendmodule\n`,
    sdc: starterSdc(period, node),
    xdc: "# Board-specific starter. Add approved pins, IOSTANDARD and clocks from your board documentation.\n# Not automatically consumed by the ASIC flow.\n",
    spice: "* Generic RC learning starter; no transistor PDK is required\nVin in 0 PULSE(0 1 0 1u 1u 5m 10m)\nR1 in out 1k\nC1 out 0 1u\n.end\n",
    schematic: "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n",
    layout: emptyDrawing(node.id),
    reference: `* The circuit that the drawing is compared with. Write the parts of the drawing here, with the same names\n* of the pins as in the drawing, for example:\n* .subckt ${cell} in out vdd gnd\n.subckt ${cell}\n.ends\n`,
    process: microProfile,
    header: "// Shared definitions. Include explicitly from RTL when needed.\n`ifndef SB_DEFINITIONS_SVH\n`define SB_DEFINITIONS_SVH\n`endif\n",
    vhdl: `library ieee;\nuse ieee.std_logic_1164.all;\nentity component_stub is\n  port(a: in std_logic; y: out std_logic);\nend entity;\narchitecture rtl of component_stub is begin y <= a; end architecture;\n-- Manual external VHDL flow required; not registered with Verilator/Yosys.\n`,
    tcl: "# Add reviewed tool-specific commands here. Not executed automatically.\n",
    notes: `# ${top}: design plan\n\n1. Record the intended behavior and interface.\n2. Edit sources and expand the self-checking bench.\n3. Save, simulate, and inspect the actual outputs and Problems.\n4. Configure tools/PDK and real timing budgets before physical implementation.\n\nBlank schematics/layouts must be designed before verification. SPICE and RTL starters are independent; mixed-signal co-simulation and physical assembly are not created by this wizard. These files do not establish tapeout readiness.\n`,
  };
  const settings: StarterPlan["settings"] = {};
  const includeDirectory = paths.get("header")?.split("/").slice(0, -1).join("/");
  if (rtl) settings.design = { top, sources: [paths.get("rtl"), paths.get("verilog")].filter((path): path is string => Boolean(path)), testbenches: bench ? [bench] : [], ...(includeDirectory ? { includeDirs: [includeDirectory] } : {}) };
  if (bench) settings.simulation = { engine: "verilator", top: `${top}_tb`, trace: true };
  // The process of a drawing: Xschem takes its symbols and ngspice its models from it. Only a process kit that is there: the RC example must run without one.
  const sheet = paths.get("schematic"), drawn = sheet && options.nodeInstalled;
  // Without the RC example the empty drawing itself is the circuit: Run SPICE says so until something is drawn.
  if (spice || sheet) settings.analog = { engine: "ngspice", ...(drawn ? { pdk: node.id, corner: "tt" as const } : {}), ...(spice ? { netlist: spice } : { schematic: sheet }), analysis: { type: "transient", step: "50u", stop: "30m", signals: ["v(in)", "v(out)"] } };
  // The check of a drawing needs a circuit to compare it with. An empty one never passes, so nothing looks finished too early.
  if (drawing && reference) settings.layout = { engine: "magic", source: drawing, cell, pdk: node.id, reference: { spice: reference, cell } };
  if (options.physical && rtl) settings.asic = { flow: "librelane", pdk: node.id, scl: node.scl, clock: { port: "clk", periodNs: period }, dieArea: STARTER_DIE[node.id] ?? [...OTHER_DIE], ...(paths.has("sdc") ? { sdc: paths.get("sdc") } : {}) };
  if (paths.has("process")) settings.microfabrication = { profile: paths.get("process")! };
  return { files: [...paths].map(([kind, path]) => ({ kind, path, content: content[kind] })), settings, ...(paths.has("process") ? { opens: "microfabrication" as const } : {}) };
}
