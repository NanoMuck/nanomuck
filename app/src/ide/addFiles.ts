import type { ProjectInfo } from "../types";
import { hdlNameProblem, withEnding } from "./fileNames";
import { FILE_TYPES, type StarterKind } from "./projectStarter";

type Descriptor = ProjectInfo["descriptor"];

/** One row of the Explorer's plus button: a kind of file, its ending and what it is for. */
export interface NewFileType { id: string; kind?: StarterKind; label: string; ending: string; help: string }
export const NEW_FILE_GROUPS: { title: string; types: NewFileType[] }[] = [
  { title: "Circuit", types: [
    { id: "rtl", kind: "rtl", label: "SystemVerilog design", ending: ".sv", help: "A block of your digital circuit: its inputs, its outputs and what happens between them." },
    { id: "verilog", kind: "verilog", label: "Verilog design", ending: ".v", help: "The same as .sv in the older form of the language, which every tool understands." },
    { id: "testbench", kind: "testbench", label: "Testbench", ending: ".sv", help: "A test for your circuit: it sets the inputs and looks at the outputs, and never becomes part of the chip." },
    { id: "header", kind: "header", label: "Verilog include file", ending: ".svh", help: "Names and numbers that several circuit files share." },
    { id: "vhdl", kind: "vhdl", label: "VHDL design", ending: ".vhd", help: "A circuit in the language VHDL; you can write it here, but the simulation and the build do not use it." },
  ] },
  { title: "Analog and layout", types: [
    { id: "schematic", kind: "schematic", label: "Xschem schematic", ending: ".sch", help: "A drawing of an analog circuit with transistors, resistors and wires." },
    { id: "spice", kind: "spice", label: "SPICE netlist", ending: ".cir", help: "An analog circuit as text: one line for each part, then the simulation you want." },
    { id: "layout", kind: "layout", label: "Magic layout", ending: ".mag", help: "The shapes of the chip layers, drawn by hand." },
  ] },
  { title: "Timing and pins", types: [
    { id: "sdc", kind: "sdc", label: "Chip timing (SDC)", ending: ".sdc", help: "Says how fast the clock is and how much time the outside needs, so that the build can check the timing." },
    { id: "xdc", kind: "xdc", label: "FPGA pins (XDC)", ending: ".xdc", help: "Says which pin of an FPGA board belongs to which signal; the chip build does not use it." },
  ] },
  { title: "Programs and notes", types: [
    { id: "c", kind: "c", label: "C program", ending: ".c", help: "Software, for example for the processor on your chip." },
    { id: "cHeader", kind: "cHeader", label: "C header", ending: ".h", help: "Names and addresses that several C files share." },
    { id: "assembly", kind: "assembly", label: "Assembly", ending: ".S", help: "Single processor instructions, usually for the first steps after reset." },
    { id: "python", kind: "python", label: "Python script", ending: ".py", help: "A helper that runs on your computer, for example to prepare or to read data." },
    { id: "tcl", kind: "tcl", label: "Tcl script", ending: ".tcl", help: "Commands for a chip tool; nothing runs it by itself." },
    { id: "notes", kind: "notes", label: "Notes", ending: ".md", help: "Text for people: what the design does and what is still open." },
    { id: "other", label: "Another file", ending: "", help: "An empty file with the name and the ending that you type." },
  ] },
];
export const NEW_FILE_TYPES = NEW_FILE_GROUPS.flatMap(group => group.types);

const folderOf = (path: string | undefined) => path?.includes("/") ? path.slice(0, path.lastIndexOf("/")) : path === undefined ? undefined : "";
/** Where a kind of file goes: beside the files of that kind that the project has, else the usual folder. */
export function folderFor(kind: StarterKind | undefined, descriptor: Descriptor): string {
  const { design, asic, analog, layout } = descriptor;
  const beside = kind === "rtl" || kind === "verilog" ? design?.sources[0] : kind === "testbench" ? design?.testbenches[0] : kind === "sdc" ? asic?.sdc
    : kind === "spice" ? analog?.netlist : kind === "schematic" ? analog?.schematic : kind === "layout" ? layout?.source : undefined;
  if (kind === "header" && design?.includeDirs?.[0]) return design.includeDirs[0];
  return folderOf(beside) ?? folderOf(FILE_TYPES.find(type => type.kind === kind)?.path) ?? "";
}

/** The kind of a file that was made elsewhere, told from its name (and, for a testbench, from the word tb in it). */
export function kindOfFile(name: string): StarterKind | undefined {
  const ending = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (["sv", "v"].includes(ending) && /(^|_)(tb|testbench|test)(_|\.)/i.test(name)) return "testbench";
  const kinds: Record<string, StarterKind> = { sv: "rtl", v: "verilog", svh: "header", vh: "header", vhd: "vhdl", vhdl: "vhdl", sdc: "sdc", xdc: "xdc", cir: "spice", sp: "spice", spi: "spice", spice: "spice",
    sch: "schematic", sym: "schematic", mag: "layout", c: "c", cpp: "cpp", h: "cHeader", s: "assembly", ld: "linker", py: "python", tcl: "tcl", md: "notes", txt: "notes" };
  return kinds[ending];
}

/** Other endings that a kind of file can have as well as its own. */
const ALSO_RIGHT: Partial<Record<StarterKind, string[]>> = { testbench: [".v"], header: [".vh"], vhdl: [".vhdl"], spice: [".sp", ".spi", ".spice"], assembly: [".asm"], notes: [".txt"] };
const KNOWN_ENDINGS = [...new Set([...NEW_FILE_TYPES.map(type => type.ending), ...Object.values(ALSO_RIGHT).flat()])].filter(Boolean);
/** The typed name as a path: the folder when none was typed, and the ending of the chosen kind in place of a missing or another one. */
export function newFilePath(type: NewFileType, typed: string, folder: string): string {
  const name = typed.trim().replaceAll("\\", "/");
  if (!name) return "";
  const ended = withEnding(name, type.kind && ALSO_RIGHT[type.kind] ? [type.ending, ...ALSO_RIGHT[type.kind]!] : [type.ending], KNOWN_ENDINGS);
  return ended.includes("/") || !folder ? ended : `${folder}/${ended}`;
}

/** The name of the first module in a Verilog text. */
export const moduleIn = (text: string): string | undefined =>
  /^[ \t]*module\s+(?:automatic\s+)?([A-Za-z_][A-Za-z0-9_$]*)/m.exec(text.replace(/\/\*[\s\S]*?\*\//g, ""))?.[1];
const stem = (path: string) => path.split("/").at(-1)!.replace(/\.[^.]*$/, "");
/** The name of a file as a module name: lint reports a module whose file has another one. */
const moduleName = (path: string) => { const name = stem(path).replace(/[^A-Za-z0-9_]/g, "_"); return /^[A-Za-z_]/.test(name) ? name : `m_${name}`; };

/** Why the module of a new circuit file cannot be named after it, or null. */
export const moduleNameProblem = (kind: StarterKind | undefined, path: string): string | null =>
  kind === "rtl" || kind === "verilog" || kind === "testbench" ? hdlNameProblem(moduleName(path)) : kind === "vhdl" ? hdlNameProblem(moduleName(path), "vhdl") : null;

/** What a new file starts with: the smallest text that its tool accepts. */
export function newFileText(kind: StarterKind | undefined, path: string, descriptor: Descriptor): string {
  const name = moduleName(path), top = descriptor.design?.top;
  if (kind === "rtl") return `// ${name}: say here what this block does.\nmodule ${name} (\n  // input  logic a,\n  // output logic y\n);\n\nendmodule\n`;
  if (kind === "verilog") return `// ${name}: say here what this block does.\nmodule ${name} (\n  // input  a,\n  // output y\n);\n\nendmodule\n`;
  if (kind === "testbench") return `\`timescale 1ns/1ps\nmodule ${name};\n\n  // Put the circuit here, for example: ${top ?? "my_design"} dut (.*);\n\n  initial begin\n    // Set the inputs, wait, then compare the outputs.\n    #10 $finish;\n  end\n\nendmodule\n`;
  if (kind === "header") { const guard = `${name.toUpperCase()}_SVH`; return `\`ifndef ${guard}\n\`define ${guard}\n\n\`endif\n`; }
  if (kind === "cHeader") { const guard = `${name.toUpperCase()}_H`; return `#ifndef ${guard}\n#define ${guard}\n\n#endif\n`; }
  if (kind === "schematic") return "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n";
  if (kind === "layout") {
    const node = descriptor.layout?.pdk ?? descriptor.asic?.pdk ?? descriptor.analog?.pdk ?? "sky130A";
    return `magic\ntech ${node}\n${node === "sky130A" ? "magscale 1 2\n" : ""}timestamp 0\n<< end >>\n`;
  }
  if (kind === "spice") return `* ${stem(path)}\n\n.end\n`;
  if (kind === "notes") return `# ${stem(path)}\n\n`;
  return "";
}

export interface AddedFile { path: string; kind?: StarterKind; text: string }
/** Kinds that the project settings have a place for. */
export const isListed = (kind: StarterKind | undefined) => kind === "rtl" || kind === "verilog" || kind === "testbench" || kind === "header" || kind === "sdc";

/**
 * The project settings with the new files in them, or null when nothing changes. A first design file also says what the top module
 * is, and a first testbench says how the simulation starts. Settings that are there already stay as they are.
 */
export function withFiles(descriptor: Descriptor, files: AddedFile[]): Descriptor | null {
  const next = structuredClone(descriptor), before = JSON.stringify(descriptor);
  const has = (path: string) => [...next.design?.sources ?? [], ...next.design?.testbenches ?? []].includes(path);
  const order = (file: AddedFile) => file.kind === "testbench" || file.kind === "header" ? 1 : 0; // a project without a design gets it first
  for (const { path, kind, text } of [...files].sort((a, b) => order(a) - order(b))) {
    if (kind === "rtl" || kind === "verilog") {
      const top = moduleIn(text);
      if (next.design) { if (!has(path)) next.design.sources.push(path); }
      else if (top) next.design = { top, sources: [path], testbenches: [] };
    } else if (kind === "testbench" && next.design && !has(path)) {
      next.design.testbenches.push(path);
      const top = moduleIn(text);
      if (!next.simulation && top) next.simulation = { engine: "verilator", top, trace: true };
    } else if (kind === "header" && next.design) {
      const folder = folderOf(path) || ".";
      if (folder !== "." && !next.design.includeDirs?.includes(folder)) next.design.includeDirs = [...next.design.includeDirs ?? [], folder];
    } else if (kind === "sdc" && next.asic && !next.asic.sdc) next.asic.sdc = path;
  }
  return JSON.stringify(next) === before ? null : next;
}

/** Files larger than this are not for a text editor; they belong into the folder by way of Windows Explorer. */
export const MOST_BYTES = 5 * 1024 * 1024;
/** The text of a chosen file, or why it cannot be added here. */
export async function readText(file: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }): Promise<{ text: string } | { problem: string }> {
  const other = "Copy it into the project folder with Windows Explorer; it then appears here by itself.";
  if (file.size > MOST_BYTES) return { problem: `${file.name} is larger than 5 MB. ${other}` };
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await file.arrayBuffer());
    return text.includes("\0") ? { problem: `${file.name} is not a text file. ${other}` } : { text };
  } catch { return { problem: `${file.name} is not a text file. ${other}` }; }
}
