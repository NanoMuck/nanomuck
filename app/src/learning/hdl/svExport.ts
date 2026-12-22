// SystemVerilog bridge (docs/NAND_COURSE_ARCHITECTURE.md section 9): turn a learner chip and the
// learner chips it uses into structural SystemVerilog, and a vector table into a self-checking
// testbench. This is a learning bridge, not a route to a tape-out ready chip.
//
// Output rules, chosen so the files are simple, portable and lint-clean:
//   * one module per file, named like the chip, ANSI port lists, `wire` for every net and port;
//   * `Nand` is `assign out = ~(a & b)`; `DFF` is an always_ff on the rising edge of a clock port
//     whose state starts at 0, matching the simulator; a chip that contains a DFF anywhere inside it
//     gets one clock input, passed down the hierarchy;
//   * bus slices become part-selects and concatenations (most significant part first), constants are
//     sized literals, an unconnected output is an empty connection `.pin()`;
//   * no latches, no delays and no `initial` blocks in design files;
//   * reference built-ins: the purely combinational ones are expanded from svTemplates.ts; clocked or
//     machine built-ins are refused with an error that says what to build instead.

import type { ElabChip, ElabPart } from "./elabTypes";
import { elaborateTop } from "./elaborate";
import { parseChip } from "./parser";
import { rowStep, type VectorTable } from "./vectors";
import { SV_COMBINATIONAL_TEMPLATES, SV_KEYWORDS } from "./svTemplates";
import { resolveLimits, isBuiltinChip, type BuiltinChip, type ChipDef, type ChipLibrary, type Diagnostic, type Limits, type PinSpec } from "./types";

export interface SvFile {
  path: string;
  text: string;
}

export interface SvExport {
  /** One file per module: Nand.sv, DFF.sv, reference chips used, learner chips (leaves first, top last). Empty when there are errors. */
  files: SvFile[];
  diagnostics: Diagnostic[];
  /** Module name of the top chip. */
  top: string;
  /** True when the top module has a clock input. */
  clocked: boolean;
  /** Name of the clock input, when clocked. */
  clockPort?: string;
}

/** An identifier that is safe in SystemVerilog: keywords get a trailing underscore. */
export function svName(name: string): string {
  return SV_KEYWORDS.has(name) ? `${name}_` : name;
}

const HEADER_PRAGMAS = [
  "/* verilator lint_off UNUSEDSIGNAL */",
  "/* verilator lint_off UNOPTFLAT */",
  "/* verilator lint_off PINCONNECTEMPTY */",
  "/* verilator lint_off DECLFILENAME */",
];

/** The constant `true` (all ones) or `false` (all zeros) as a sized literal: 1'b1, 3'h7, 16'hffff, 8'h0. */
export function svConstant(value: 0 | 1, width: number): string {
  if (width === 1) return `1'b${value}`;
  if (value === 0) return `${width}'h0`;
  const rem = width % 4;
  return `${width}'h${rem ? ((1 << rem) - 1).toString(16) : ""}${"f".repeat(Math.floor(width / 4))}`;
}

/** Sized literal of an arbitrary value (for testbenches): 1'b1, 4'h8, 16'hbeef. */
export function svLiteral(value: number, width: number): string {
  if (width === 1) return `1'b${value & 1}`;
  return `${width}'h${value.toString(16)}`;
}

function declWidth(width: number): string {
  return width > 1 ? ` [${width - 1}:0]` : "";
}

interface ModuleInfo {
  name: string;
  clocked: boolean;
  /** SystemVerilog port names, in the order of the chip's input and output pins. */
  inputs: string[];
  outputs: string[];
}

function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
  taken.add(name);
  return name;
}

function netPartSelect(name: string, netWidth: number, lo: number, width: number): string {
  if (lo === 0 && width === netWidth) return name;
  return width === 1 ? `${name}[${lo}]` : `${name}[${lo + width - 1}:${lo}]`;
}

class Exporter {
  readonly diagnostics: Diagnostic[] = [];
  private readonly learner = new Map<string, ElabChip>();
  private readonly builtins = new Map<string, BuiltinChip>();
  private readonly infos = new Map<string, ModuleInfo>();
  clockPort = "clk";

  constructor(private readonly top: ElabChip) {}

  private error(chip: string, code: string, message: string, part: ElabPart, hint?: string): void {
    const r = part.def.chipRange;
    this.diagnostics.push({ severity: "error", code, chip, message, hint, line: r.line, column: r.column, endLine: r.endLine, endColumn: r.endColumn });
  }

  private collect(chip: ElabChip): void {
    if (this.learner.has(chip.name)) return;
    for (const part of chip.parts) {
      if (part.kind === "chip") this.collect(part.chip!);
      else if (part.kind === "builtin") {
        const builtin = part.builtin!;
        this.builtins.set(builtin.name, builtin);
        if (builtin.clocked) {
          this.error(chip.name, "export.clocked-builtin", `The reference chip ${builtin.name} keeps state, and the SystemVerilog export does not expand reference memory chips.`, part,
            `Build ${builtin.name} yourself from DFF (a chip you finished earlier in the course can be used here), then export again.`);
        } else if (!SV_COMBINATIONAL_TEMPLATES[builtin.name]) {
          this.error(chip.name, "export.unsupported-builtin", `The reference chip ${builtin.name} has no SystemVerilog template, so it cannot be exported.`, part,
            `Only ${Object.keys(SV_COMBINATIONAL_TEMPLATES).join(", ")}, Nand and DFF can be exported as reference parts. Replace ${builtin.name} with chips you built.`);
        }
      }
    }
    this.learner.set(chip.name, chip);
  }

  private pickClockName(): void {
    const taken = new Set<string>();
    for (const chip of this.learner.values()) {
      for (const net of chip.nets) taken.add(net.name);
    }
    let name = "clk";
    while (taken.has(name)) name = `sb_${name}`;
    this.clockPort = name;
  }

  private buildInfos(): void {
    this.infos.set("Nand", { name: "Nand", clocked: false, inputs: ["a", "b"], outputs: ["out"] });
    this.infos.set("DFF", { name: "DFF", clocked: true, inputs: ["in"], outputs: ["out"] });
    for (const builtin of this.builtins.values()) {
      if (this.infos.has(builtin.name)) continue;
      this.infos.set(builtin.name, { name: builtin.name, clocked: false, inputs: builtin.inputs.map(p => p.name), outputs: builtin.outputs.map(p => p.name) });
    }
    for (const chip of this.learner.values()) {
      const taken = new Set<string>(chip.clocked ? [this.clockPort] : []);
      this.infos.set(chip.name, {
        name: svName(chip.name), clocked: chip.clocked,
        inputs: chip.inputs.map(p => uniqueName(svName(p.name), taken)),
        outputs: chip.outputs.map(p => uniqueName(svName(p.name), taken)),
      });
    }
  }

  private renderChip(chip: ElabChip): string {
    const info = this.infos.get(chip.name)!;
    const taken = new Set<string>([...info.inputs, ...info.outputs]);
    if (chip.clocked) taken.add(this.clockPort);
    const names: string[] = chip.nets.map(net => {
      if (net.kind === "in") return info.inputs[net.pinIndex];
      if (net.kind === "out") return info.outputs[net.pinIndex];
      return uniqueName(svName(net.name), taken);
    });
    const netExpr = (netIndex: number, lo: number, width: number): string => netPartSelect(names[netIndex], chip.nets[netIndex].width, lo, width);

    const ports: string[] = [];
    if (chip.clocked) ports.push(`  input  wire ${this.clockPort}`);
    chip.inputs.forEach((pin, i) => ports.push(`  input  wire${declWidth(pin.width)} ${info.inputs[i]}`));
    chip.outputs.forEach((pin, i) => ports.push(`  output wire${declWidth(pin.width)} ${info.outputs[i]}`));

    const lines: string[] = [
      `// Generated by NanoMuck from the chip ${chip.name}. Structural export for the SystemVerilog bridge;`,
      "// a learning design, not a tape-out ready chip.",
      ...HEADER_PRAGMAS,
      `module ${info.name}${ports.length === 0 ? " ();" : " ("}`,
    ];
    if (ports.length > 0) lines.push(ports.join(",\n"), ");");
    chip.nets.forEach((net, i) => { if (net.kind === "internal") lines.push(`  wire${declWidth(net.width)} ${names[i]};`); });

    const instanceNames = new Set<string>(taken);
    const extra: string[] = [];
    for (const part of chip.parts) {
      const childInfo = this.infos.get(part.chipName)!;
      const inst = uniqueName(`u${part.index}`, instanceNames);
      const connections: string[] = [];
      if (childInfo.clocked) connections.push(`.${this.clockPort}(${this.clockPort})`);
      part.inputs.forEach((_, i) => {
        const segments = [...part.byPin[i]].sort((a, b) => b.pinLo - a.pinLo)
          .map(b => (b.net < 0 ? svConstant(b.value, b.width) : netExpr(b.net, b.netLo, b.width)));
        connections.push(`.${childInfo.inputs[i]}(${segments.length === 1 ? segments[0] : `{${segments.join(", ")}}`})`);
      });
      part.outputs.forEach((pin, o) => {
        const bindings = [...part.byPin[part.inputs.length + o]].sort((a, b) => a.pinLo - b.pinLo);
        const port = childInfo.outputs[o];
        if (bindings.length === 0) { connections.push(`.${port}()`); return; }
        let cursor = 0;
        const direct = bindings.every(b => { const ok = b.pinLo === cursor; cursor += b.width; return ok; }) && cursor === pin.width;
        if (direct) {
          const exprs = bindings.slice().reverse().map(b => netExpr(b.net, b.netLo, b.width));
          connections.push(`.${port}(${exprs.length === 1 ? exprs[0] : `{${exprs.join(", ")}}`})`);
        } else {
          // Gaps or fan-out: collect the pin in a local wire, then copy the bits where they are used.
          const tmp = uniqueName(`${inst}_${svName(pin.name)}`, instanceNames);
          lines.push(`  wire${declWidth(pin.width)} ${tmp};`);
          connections.push(`.${port}(${tmp})`);
          for (const b of bindings) extra.push(`  assign ${netExpr(b.net, b.netLo, b.width)} = ${netPartSelect(tmp, pin.width, b.pinLo, b.width)};`);
        }
      });
      lines.push(`  ${childInfo.name} ${inst} (${connections.join(", ")});`);
    }
    lines.push(...extra, "endmodule", "");
    return lines.join("\n");
  }

  private renderPrimitive(name: "Nand" | "DFF"): string {
    const header = [`// Generated by NanoMuck: the ${name} primitive.`, ...HEADER_PRAGMAS];
    if (name === "Nand") {
      return [...header, "module Nand (", "  input  wire a,", "  input  wire b,", "  output wire out", ");", "  assign out = ~(a & b);", "endmodule", ""].join("\n");
    }
    return [
      ...header, "module DFF (", `  input  wire ${this.clockPort},`, "  input  wire in,", "  output wire out", ");",
      "  // One bit of state that starts at 0, like the simulator.",
      "  logic state = 1'b0;",
      `  always_ff @(posedge ${this.clockPort}) state <= in;`,
      "  assign out = state;", "endmodule", "",
    ].join("\n");
  }

  private renderBuiltin(chip: BuiltinChip): string {
    const body = SV_COMBINATIONAL_TEMPLATES[chip.name];
    const ports: string[] = [
      ...chip.inputs.map(p => `  input  wire${declWidth(p.width)} ${p.name}`),
      ...chip.outputs.map(p => `  output wire${declWidth(p.width)} ${p.name}`),
    ];
    return [
      `// Generated by NanoMuck: reference chip ${chip.name} as RTL. ${chip.doc.summary}`,
      ...HEADER_PRAGMAS,
      `module ${chip.name} (`, ports.join(",\n"), ");",
      ...body.map(line => `  ${line}`),
      "endmodule", "",
    ].join("\n");
  }

  run(): SvExport {
    this.collect(this.top);
    if (this.diagnostics.length > 0) return { files: [], diagnostics: this.diagnostics, top: svName(this.top.name), clocked: this.top.clocked };
    this.pickClockName();
    this.buildInfos();
    const files: SvFile[] = [
      { path: "Nand.sv", text: this.renderPrimitive("Nand") },
      { path: "DFF.sv", text: this.renderPrimitive("DFF") },
    ];
    for (const builtin of [...this.builtins.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (builtin.name === "Nand" || builtin.name === "DFF") continue;
      files.push({ path: `${builtin.name}.sv`, text: this.renderBuiltin(builtin) });
    }
    for (const chip of this.learner.values()) files.push({ path: `${svName(chip.name)}.sv`, text: this.renderChip(chip) });
    return { files, diagnostics: this.diagnostics, top: svName(this.top.name), clocked: this.top.clocked, clockPort: this.top.clocked ? this.clockPort : undefined };
  }
}

/**
 * Export a learner chip. `top` is the name of a chip in `library` (or its source text, or a parsed
 * chip). On any error `files` is empty and `diagnostics` says why.
 */
export function exportSystemVerilog(top: string | ChipDef, library: ChipLibrary, limits?: Partial<Limits>): SvExport {
  const lim = resolveLimits(limits);
  const fail = (diagnostics: Diagnostic[], name: string): SvExport => ({ files: [], diagnostics, top: svName(name), clocked: false });
  let def: ChipDef;
  if (typeof top === "string") {
    if (/[\s{]/.test(top)) {
      const parsed = parseChip(top, { limits: lim });
      if (!parsed.chip) return fail(parsed.diagnostics, "");
      def = parsed.chip;
    } else {
      const ref = library.resolve(top);
      if (!ref) {
        const own = library.diagnostics?.(top) ?? [];
        return fail(own.length > 0 ? own : [{ severity: "error", code: "export.unknown-chip", line: 0, column: 0, message: `There is no chip called "${top}" to export.`, hint: "Export a chip that is in your library." }], top);
      }
      if (isBuiltinChip(ref)) {
        return fail([{ severity: "error", code: "export.reference-top", line: 0, column: 0, message: `${top} is a reference chip, not one you built, so there is nothing of yours to export.`, hint: "Build the chip from Nand (and DFF) and export that." }], top);
      }
      def = ref;
    }
  } else {
    def = top;
  }
  const elaborated = elaborateTop(def, library, lim);
  if (!elaborated.chip) return fail(elaborated.diagnostics, def.name);
  const exporter = new Exporter(elaborated.chip);
  const result = exporter.run();
  return { ...result, diagnostics: [...elaborated.diagnostics, ...result.diagnostics] };
}

// ---------------------------------------------------------------------------------------------
// Testbench
// ---------------------------------------------------------------------------------------------

export interface TestbenchOptions {
  /** Name of the DUT's clock input, when the exported chip is clocked (SvExport.clockPort). Default: "clk" if the table is clocked. */
  clockPort?: string;
  /** Most rows the generated bench may have (default 20,000). */
  maxRows?: number;
  /** Name of the VCD file the bench writes (default: the chip name). */
  dumpFile?: string;
}

export interface Testbench {
  path: string;
  text: string;
  /** Rows of the table the bench applies; the PASS line states this number. */
  vectors: number;
  module: string;
  diagnostics: Diagnostic[];
}

/**
 * A self-checking testbench for a table. It applies each row, waits one time unit, compares every
 * expected output with `!==` and calls $fatal on the first mismatch; at the end it prints
 * "PASS: <chip> <n> vectors". It dumps a VCD. Clock handling matches the simulator for the two
 * steps a synchronous design can show: a `tick` row is checked just before the rising edge (the
 * outputs the simulator shows after a tick), and the following `tock` row after the edge; a `step`
 * row is a whole cycle. A table that checks outputs between a tick and something other than a tock
 * has no equivalent in synchronous RTL and is refused.
 */
export function generateTestbench(table: VectorTable, top: string, options: TestbenchOptions = {}): Testbench {
  const chip = svName(top);
  const module = `tb_${chip}`;
  const diagnostics: Diagnostic[] = [];
  const refuse = (code: string, message: string, hint?: string): Testbench => {
    diagnostics.push({ severity: "error", code, message, hint, line: 0, column: 0 });
    return { path: `${module}.sv`, text: "", vectors: 0, module, diagnostics };
  };
  const maxRows = options.maxRows ?? 20_000;
  if (table.rows.length === 0) return refuse("bench.empty", "The table has no rows, so there is nothing to check.");
  if (table.rows.length > maxRows) {
    return refuse("bench.too-large", `The table has ${table.rows.length.toLocaleString("en-US")} rows, which is over the limit of ${maxRows.toLocaleString("en-US")} for a generated testbench.`,
      "Use a smaller table for the SystemVerilog check, for example seeded-random vectors with a count of a few hundred.");
  }
  const steps = table.rows.map(row => rowStep(table, row));
  const usesClock = table.clocked || steps.some(s => s !== "eval") || options.clockPort !== undefined;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] === "tick" && steps[i + 1] !== "tock") {
      return refuse("bench.half-cycle", `Row ${i + 1} is a tick that is not followed by a tock, so outputs would be checked in the middle of a cycle.`,
        "Synchronous RTL changes its outputs at the clock edge, so the bench can only check after a tock or a full step. Pair each tick row with a tock row.");
    }
  }

  const portOf = (name: string): string => svName(name);
  const taken = new Set<string>([...table.inputs, ...table.outputs].map(p => portOf(p.name)));
  const clockPort = options.clockPort ?? "clk";
  if (usesClock && taken.has(clockPort)) {
    // The exported chip never gives its clock the name of one of its pins, so this is the wrong clock name.
    return refuse("bench.clock-port-conflict", `The clock port "${clockPort}" has the same name as a pin of the table.`,
      "Use the clockPort that exportSystemVerilog returned: it never clashes with a pin of the chip.");
  }
  const clockSignal = uniqueName(clockPort, taken);
  /** Text that is safe inside a SystemVerilog string literal on one line. */
  const stringSafe = (text: string): string => text.replace(/[\r\n]+/g, " ").replace(/["\\%]/g, " ");
  const dut = [
    ...(usesClock ? [`.${clockPort}(${clockSignal})`] : []),
    ...table.inputs.map(p => `.${portOf(p.name)}(${portOf(p.name)})`),
    ...table.outputs.map(p => `.${portOf(p.name)}(${portOf(p.name)})`),
  ].join(", ");
  const lines: string[] = [
    `// Self-checking testbench generated by NanoMuck for the chip ${top}.`,
    `// ${table.rows.length} vector${table.rows.length === 1 ? "" : "s"}. ${(table.coverageNote ?? `Coverage: ${table.coverage}.`).replace(/\s+/g, " ")}`,
    "// Delays are used only here, to let signals settle and to toggle the clock; run with a simulator that supports them",
    "// (for example Icarus Verilog, or Verilator with --timing).",
    "/* verilator lint_off UNUSEDSIGNAL */",
    `module ${module};`,
  ];
  for (const pin of table.inputs) lines.push(`  logic${declWidth(pin.width)} ${portOf(pin.name)};`);
  for (const pin of table.outputs) lines.push(`  wire${declWidth(pin.width)} ${portOf(pin.name)};`);
  if (usesClock) lines.push(`  logic ${clockSignal};`);
  lines.push(`  ${chip} dut (${dut});`, "", "  initial begin");
  lines.push(`    $dumpfile("${(options.dumpFile ?? chip).replace(/[^A-Za-z0-9_.-]/g, "_")}.vcd");`, `    $dumpvars(0, ${module});`);
  for (const pin of table.inputs) lines.push(`    ${portOf(pin.name)} = ${svLiteral(0, pin.width)};`);
  if (usesClock) lines.push(`    ${clockSignal} = 1'b0;`);
  lines.push("    #1;");

  const outputWidth = new Map<string, PinSpec>(table.outputs.map(p => [p.name, p]));
  let clockHigh = false;
  const check = (rowIndex: number, expect: Record<string, number>, note: string | undefined): void => {
    for (const name of Object.keys(expect)) {
      const pin = outputWidth.get(name);
      if (!pin) continue;
      const want = svLiteral(expect[name], pin.width);
      lines.push(`    if (${portOf(name)} !== ${want}) begin`,
        `      $display("FAIL: ${chip} row ${rowIndex + 1}${note ? ` (${stringSafe(note)})` : ""}: ${name} is %b but %b was expected", ${portOf(name)}, ${want});`,
        `      $fatal(1, "${chip}: output ${name} is wrong in row ${rowIndex + 1}");`, "    end");
    }
  };
  table.rows.forEach((row, i) => {
    const step = steps[i];
    lines.push(`    // row ${i + 1}${row.note ? `: ${row.note.replace(/[\r\n]+/g, " ")}` : ""} (${step})`);
    for (const name of Object.keys(row.set)) {
      const pin = table.inputs.find(p => p.name === name);
      if (pin) lines.push(`    ${portOf(name)} = ${svLiteral(row.set[name], pin.width)};`);
    }
    if (step === "eval") {
      lines.push("    #1;");
      check(i, row.expect, row.note);
    } else if (step === "tick") {
      lines.push("    #1;");
      check(i, row.expect, row.note);
      lines.push(`    ${clockSignal} = 1'b1;`, "    #1;");
      clockHigh = true;
    } else if (step === "tock") {
      if (clockHigh) lines.push(`    ${clockSignal} = 1'b0;`);
      lines.push("    #1;");
      clockHigh = false;
      check(i, row.expect, row.note);
    } else {
      lines.push("    #1;", `    ${clockSignal} = 1'b1;`, "    #1;", `    ${clockSignal} = 1'b0;`, "    #1;");
      clockHigh = false;
      check(i, row.expect, row.note);
    }
  });
  lines.push(`    $display("PASS: ${top} ${table.rows.length} vectors");`, "    $finish;", "  end", "endmodule", "");
  return { path: `${module}.sv`, text: lines.join("\n"), vectors: table.rows.length, module, diagnostics };
}
