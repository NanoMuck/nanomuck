import type { Problem, ProjectInfo } from "../types";
import { hdlNameProblem, withEnding } from "./fileNames";
import { FILE_TYPES, forAnotherTop, type StarterKind } from "./projectStarter";
import { freeName, hasFile, MOST_TESTS, testsInFile, withTest } from "./projectTests";
import { isDrawing } from "./simulatedCircuit";
import { severalTests } from "./testList";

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
  const ending = /\.([a-z][a-z0-9]*)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (["sv", "v"].includes(ending) && /(^|_)(tb|testbench|test)(_|\.)/i.test(name)) return "testbench";
  const kinds: Record<string, StarterKind> = { sv: "rtl", v: "verilog", svh: "header", vh: "header", vhd: "vhdl", vhdl: "vhdl", sdc: "sdc", xdc: "xdc", cir: "spice", sp: "spice", spi: "spice", spice: "spice",
    sch: "schematic", sym: "schematic", mag: "layout", gds: "layout", gds2: "layout", oas: "layout", lef: "layout", lib: "layout", def: "layout", c: "c", cpp: "cpp", h: "cHeader", s: "assembly", ld: "linker", py: "python", tcl: "tcl", md: "notes", txt: "notes" };
  return Object.hasOwn(kinds, ending) ? kinds[ending] : undefined;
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

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
/** Whether a Verilog text without comments puts the module `name` into another one. */
const puts = (plain: string, name: string) => new RegExp(`(?:^|;)[ \\t]*${name.replaceAll("$", "\\$")}\\s*(?:#\\s*\\(|[A-Za-z_][\\w$]*\\s*(?:\\[[^\\]]*\\]\\s*)?\\()`, "m").test(plain);
/** The modules of a Verilog text without comments. One without ports is a test, whatever its file is called. */
const modulesOf = (plain: string) => [...plain.matchAll(/^[ \t]*module\s+(?:automatic\s+)?([A-Za-z_][A-Za-z0-9_$]*)([^;]*)/gm)].map(([, name, head]) => ({ name: name!, ports: /\(\s*[^)\s]/.test(head!.replace(/#\s*\([\s\S]*?\)\s*(?=\(|$)/, "")) }));
/** The module at the top of a Verilog text: the first one that no other module there has inside. For a test, one that has no ports. */
export function moduleIn(text: string, test = false): string | undefined {
  const plain = withoutComments(text);
  const names = modulesOf(plain);
  const tops = names.filter(({ name }) => !puts(plain, name));
  return ((test && tops.find(top => !top.ports)) || tops[0] || names[0])?.name;
}
const stem = (path: string) => path.split("/").at(-1)!.replace(/\.[^.]*$/, "");
/** The name of a file as a module name, so that both are found together. Another name is allowed. */
export const moduleName = (path: string) => { const name = stem(path).replace(/[^A-Za-z0-9_]/g, "_"); return /^[A-Za-z_]/.test(name) ? name : `m_${name}`; };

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

/** `replace`: the project has a file at this place, and the person wants this one there. */
export interface AddedFile { path: string; kind?: StarterKind; text: string; /** The file as it is, in place of a text. */ data?: Blob; replace?: boolean;
  /** What the person said about newTop: true takes it, false keeps the present one. Left out: only what the texts themselves say. */ top?: boolean;
  /** It becomes a test of its own beside those that the project has (see ownTests). */ own?: true }
/** Kinds that the project settings have a place for. The first circuit of a project is what its simulation runs; another one is chosen above the file. */
export const isListed = (kind: StarterKind | undefined, descriptor?: Descriptor) => kind === "rtl" || kind === "verilog" || kind === "testbench" || kind === "header" || kind === "sdc"
  || Boolean(descriptor && !descriptor.analog && (kind === "schematic" || kind === "spice"));
/** What the first circuit of a project is simulated with: 30 ms, and the two names that most first circuits have. */
const FIRST_ANALYSIS = { type: "transient" as const, step: "50u", stop: "30m", signals: ["v(in)", "v(out)"] };

/** The module that the design would start with after these files, and why. `test`: the added test that is for it. */
export interface NewTop { top: string; test?: string; because: "holds" | "tested" | "unknown" }
/**
 * Whether the added files bring another module for the top of a design. `holds`: it has the present one inside. In a project that has one
 * circuit and its test, as the example of a new project is, an own circuit comes beside it: `tested` when a test for it came too, and
 * `unknown` when only the person knows. Null: they are parts of the design, or there is no design yet.
 */
export function newTop(descriptor: Descriptor, files: AddedFile[]): NewTop | null {
  const { design, simulation } = descriptor;
  if (!design) return null;
  const modules = files.filter(file => file.kind === "rtl" || file.kind === "verilog").flatMap(file => withoutComments(file.text).split(/^(?=[ \t]*module\s)/m)).flatMap(body => modulesOf(body).filter(one => one.ports).map(({ name }) => ({ name, body })));
  const tests = files.filter(file => file.kind === "testbench").map(file => ({ name: moduleIn(file.text, true), body: withoutComments(file.text) }));
  const testOf = (name: string) => { const test = tests.find(one => one.name && puts(one.body, name))?.name; return test ? { test } : {}; };
  const above = (name: string, seen: string[] = []): string => { const holder = modules.find(one => !seen.includes(one.name) && one.name !== name && puts(one.body, name))?.name; return holder ? above(holder, [...seen, name]) : name; };
  const holder = above(design.top);
  if (holder !== design.top) return { top: holder, ...testOf(holder), because: "holds" };
  const alone = design.sources.length === 1 && stem(design.sources[0]!) === design.top && design.testbenches?.length === 1 && simulation?.top === `${design.top}_tb`;
  if (!alone || modules.some(one => one.name === design.top)) return null;
  const tops = modules.map(one => one.name).filter(name => above(name) === name), tested = tops.find(name => testOf(name).test);
  return tested ? { top: tested, ...testOf(tested), because: "tested" } : tops[0] ? { top: tops[0], because: "unknown" } : null;
}

/**
 * The added files that can be a test of their own in a project that has one already: a new test file with a module at its top that has no
 * ports. One with ports is a model or a helper that the tests put into themselves. `takes`: the module of newTop becomes the top of the
 * design. In a project with one test, the test for that module is then the test of the project, and no second one.
 */
export function ownTests(descriptor: Descriptor, files: AddedFile[], takes = false): { path: string; top: string }[] {
  const { design, simulation } = descriptor;
  if (!design || !simulation) return [];
  const first = takes && !severalTests(descriptor) ? newTop(descriptor, files)?.test : undefined;
  return files.flatMap(({ path, kind, text }) => {
    if (kind !== "testbench" || hasFile(design.testbenches, path)) return [];
    const plain = withoutComments(text), tops = modulesOf(plain).filter(one => !one.ports).map(one => one.name), top = tops.find(name => !puts(plain, name)) ?? tops[0];
    return top && top !== first ? [{ path, top }] : [];
  }).slice(0, MOST_TESTS - testsInFile(descriptor).length);
}

/**
 * The project settings with the new files in them, or null when nothing changes. A first design file also says what the top module
 * is, a first testbench says how the simulation starts, and a first circuit gets an analysis. Settings that are there already stay as they
 * are, except the module at the top (see newTop). A test file that shall be a test of its own (`own`) becomes one more test.
 */
export function withFiles(descriptor: Descriptor, files: AddedFile[]): Descriptor | null {
  const next = structuredClone(descriptor), before = JSON.stringify(descriptor);
  const has = (path: string) => [...next.design?.sources ?? [], ...next.design?.testbenches ?? []].includes(path);
  const created: string[] = [];
  const offered = files.some(file => file.top === false) ? null : newTop(descriptor, files), found = offered?.because === "unknown" && !files.some(file => file.top) ? null : offered;
  const own = ownTests(descriptor, files, Boolean(found)).filter(({ path }) => files.some(file => file.own && file.path === path)), alone = new Set(own.map(({ path }) => path));
  const order = (file: AddedFile) => file.kind === "testbench" || file.kind === "header" ? 1 : 0; // a project without a design gets it first
  const read = new Set(files.filter(file => file.kind === "rtl" || file.kind === "verilog" || file.kind === "testbench").flatMap(file => [...withoutComments(file.text).matchAll(/\$readmem[hb]\s*\(\s*"([^"\n]+)"/g)].map(([, name]) => name!.split(/[\\/]/).at(-1)!)));
  for (const { path, kind, text } of [...files].sort((a, b) => order(a) - order(b))) {
    if (kind === "rtl" || kind === "verilog") {
      const top = moduleIn(text);
      if (!descriptor.design) created.push(text);
      if (next.design) { if (!has(path)) next.design.sources.push(path); }
      else if (top) next.design = { top, sources: [path], testbenches: [] };
    } else if (kind === "testbench" && next.design && !has(path) && !alone.has(path)) {
      next.design.testbenches.push(path);
      const top = moduleIn(text, true);
      if (!next.simulation && top) next.simulation = { engine: "verilator", top, trace: true };
    } else if (kind === "header" && next.design) {
      const folder = folderOf(path) || ".";
      if (folder !== "." && !next.design.includeDirs?.includes(folder)) next.design.includeDirs = [...next.design.includeDirs ?? [], folder];
    } else if (kind === "sdc" && next.asic && !next.asic.sdc) next.asic.sdc = path;
    else if (!next.analog && (kind === "schematic" ? isDrawing(path) : kind === "spice")) next.analog = { engine: "ngspice", ...(kind === "schematic" ? { schematic: path } : { netlist: path }), analysis: structuredClone(FIRST_ANALYSIS) };
  }
  // A data file that an added text reads belongs to the design, as the finding of a missing one says too (withUsedFile).
  for (const { path, kind } of files) if ((!kind || kind === "notes") && next.design && read.has(path.split("/").at(-1)!) && !next.design.dependencies?.includes(path)) next.design.dependencies = [...next.design.dependencies ?? [], path];
  if (next.design && created.length > 1) next.design.top = moduleIn(created.join("\n")) ?? next.design.top; // of all the files together
  const tested = own.reduce((so, { path, top }) => withTest(so, { name: freeName(testsInFile(so), top), top, files: [path] }), next);
  if (!tested.design || !found) return JSON.stringify(tested) === before ? null : tested;
  tested.design.top = found.top;
  if (found.test && tested.simulation && !severalTests(descriptor)) tested.simulation.top = found.test;
  return forAnotherTop(tested);
}

/**
 * The project settings with a file that lies in the project already, or null when they name it. `useFor` is the word of the service: a
 * file that only a test needs never becomes part of the chip, wherever it lies, and one that the design needs always does (`true` says
 * that too); a data file, an include folder and a file of the proof have lists of their own. Without the word the folder decides: a file
 * beside the tests, and not beside the design, is for the tests.
 */
export function withUsedFile(descriptor: Descriptor, path: string, useFor?: Problem["useFor"] | boolean): Descriptor | null {
  if (useFor === "data" || useFor === "headers" || useFor === "proof") {
    const next = structuredClone(descriptor), proof = next.digitalVerification?.formal;
    const list = useFor === "proof" ? proof?.sources : next.design && (useFor === "data" ? next.design.dependencies ??= [] : next.design.includeDirs ??= []);
    if (!list || list.includes(path)) return null;
    list.push(path);
    return next;
  }
  const beside = (paths: string[] = []) => paths.some(other => folderOf(other) === folderOf(path));
  const { sources, testbenches } = descriptor.design ?? {};
  const test = useFor === "test" || !useFor && beside(testbenches) && !beside(sources);
  return descriptor.design ? withFiles(descriptor, [{ path, kind: test ? "testbench" : "rtl", text: "" }]) : null;
}

/** What the message after adding says: which files the settings name now, which are only copied, and what was left out (with the reason, where it is known). */
export function addedWords(made: AddedFile[], next: Descriptor | null, left: number | { name: string; why: string }[]): string {
  const some = (names: string[]) => names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
  const saved = JSON.stringify(next), named = (file: AddedFile) => saved.includes(JSON.stringify(file.path)) || file.kind === "header" && Boolean(next?.design?.includeDirs?.includes(folderOf(file.path) || "."));
  const listed = next ? made.filter(named) : [], first = listed.length ? listed : made, copied = listed.length ? made.filter(file => !named(file)) : [];
  const out = typeof left !== "number" ? left.length && `Left out: ${some(left.map(({ name, why }) => `${name} (${why})`))}` : left && `${left} ${left === 1 ? "file" : "files"} left out`;
  return [`Added ${first.length > 3 ? `${first.length} files` : first.map(file => file.path).join(", ")}${listed.length ? " and listed in the project settings" : ""}`,
    copied.length ? `Only copied, not listed: ${some(copied.map(file => file.path))}` : "", out || ""].filter(Boolean).join(". ");
}

/** Files larger than this are not for a text editor: they go in as they are, or by way of Windows Explorer. */
export const MOST_BYTES = 5 * 1024 * 1024;
/** What may go in as it is, with the limit of the service (file_upload.py has the same list). The first ones are never a text, whatever their bytes say. */
const NEVER_TEXT = /\.(gds|gds2|oas|png|jpe?g|gif|webp|bmp|pdf|bin)$/i, OR_TEXT = /\.(lef|lib|def|csv|vcd|hex|mem)$/i, MOST_DATA = 256 * 1024 * 1024;
/**
 * The text of a chosen file, or why it cannot be added here. `encoding`: it was written in another one than UTF-8, so its text is a guess that the
 * person must agree to. `data`: no text for the editor; it goes in as it is. Only with `asItIs`: the caller can add such a file.
 */
export async function readText(file: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> }, asItIs = false): Promise<{ text: string; encoding?: string } | { data: true } | { problem: string }> {
  const other = "Copy it into the project folder with Windows Explorer; it then appears here by itself.", unpack = "Unpack it first and add the files that were in it. A whole project that somebody shared opens with Open a shared project (ZIP) in the File menu.";
  const kind = kindOfFile(file.name), code = kind && kind !== "layout" ? ["rtl", "verilog", "testbench", "header"].includes(kind) ? "no Verilog text" : "no text" : null;
  if (/\.zip$/i.test(file.name)) return { problem: `${file.name} is not a text file, it is a ZIP. ${unpack}` };
  const data = asItIs && (NEVER_TEXT.test(file.name) || OR_TEXT.test(file.name));
  if (file.size > (data ? MOST_DATA : MOST_BYTES)) return { problem: `${file.name} is larger than ${data ? 256 : 5} MB. ${other}` };
  if (data && (NEVER_TEXT.test(file.name) || file.size > MOST_BYTES)) return { data: true };
  const bytes = new Uint8Array(await file.arrayBuffer()), zip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
  // Office programs write a ZIP too, and nobody unpacks a table: only a file that should be a text is told to be one.
  const no = data ? { data: true } as const : { problem: zip && code ? `${file.name} is ${code}, it is a ZIP. ${unpack}`
    : code ? `${file.name} is ${code}. Save it again as text (UTF-8) in the program that made it, and choose it once more.` : `${file.name} is not a text file. ${other}` };
  const marked = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  if (!marked && bytes.includes(0)) return no;
  for (const encoding of marked ? [marked] : ["utf-8", "windows-1252"]) {
    try { const text = new TextDecoder(encoding, { fatal: true }).decode(bytes); return encoding === "utf-8" ? { text } : { text, encoding }; } catch { /* the next one */ }
  }
  return no;
}

/** A chosen file in the list of the dialog. `why`: it cannot be added. `encoding`: not UTF-8, added only when `agreed`. */
export interface PickedRow { name: string; path: string; kind?: StarterKind; text: string; data?: Blob; why?: string; encoding?: string; agreed?: boolean; replace?: boolean }
export type RowState = "ready" | "exists" | "encoding" | "refused" | "wrong";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(); // Windows makes no difference between them
const endingOf = (path: string) => /\.[^./]*$/.exec(path)?.[0] ?? "";

/** What stands in the way of a row. `pathProblem` looks at the form of a path; `taken` are the paths that the project has. */
export function rowState(row: PickedRow, rows: PickedRow[], taken: string[], pathProblem: (path: string) => string | null): { state: RowState; words: string; goes: boolean } {
  if (row.why) return { state: "refused", words: row.why, goes: false };
  const wrong = pathProblem(row.path) ?? (row.data && !same(endingOf(row.path), endingOf(row.name)) ? `Keep the ending ${endingOf(row.name)}: it says what the file is.` : null) ?? (rows.find(other => !other.why && same(other.path, row.path)) !== row ? "Another file of this list goes to the same place." : null);
  if (wrong) return { state: "wrong", words: wrong, goes: false };
  const free = !row.encoding || Boolean(row.agreed);
  if (taken.some(path => same(path, row.path))) return { state: "exists", words: "The project has a file with this name.", goes: Boolean(row.replace) && free };
  return row.encoding ? { state: "encoding", words: "This file is not UTF-8. Look at its special letters afterwards.", goes: free } : { state: "ready", words: "", goes: true };
}

/** Why a row of the dialog did not go in, in one short sentence for the message after it: the dialog itself said the way out. */
export function leftOut(row: PickedRow, { state, words }: { state: RowState; words: string }): { name: string; why: string } {
  if (row.why) return { name: row.name, why: (row.why.startsWith(row.name) ? `It${row.why.slice(row.name.length)}` : row.why).replace(/\.\s[\s\S]*$/, ".") };
  return { name: row.name, why: row.encoding && (state === "encoding" || row.replace) ? "It is not UTF-8." : words };
}
