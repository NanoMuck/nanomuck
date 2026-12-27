import type { PdkNode } from "../types";
import type { Point } from "./schematicParts";
import { pdkTitle } from "./gdsView";
import { FET_PROCESSES, fetOf } from "./transistors";

/** A word of an entry and its place in the file; for a text in braces the place between them. */
interface Word { start: number; end: number; text: string; braced: boolean }
/** One entry of the file: a part, a wire, a line. `line` is the number of its first line, from 0; `end` is behind its last line end. */
interface Entry { kind: string; line: number; start: number; end: number; words: Word[] }
export interface SheetPart extends Point, Omit<Entry, "kind"> { symbol: string; rotation: number; flip: number; properties: Record<string, string> }
export interface SheetWire extends Omit<Entry, "kind"> { a: Point; b: Point; properties: Record<string, string> }
/** What is only drawn on the sheet: lines, boxes, texts. */
export type Drawn = { line: number; points: Point[] } & ({ kind: "line" | "box" | "graph" } | { kind: "arc"; radius: number; from: number; sweep: number } | { kind: "text"; text: string; size: number; rotation: number });
export interface Sheet { components: SheetPart[]; wires: SheetWire[]; drawn: Drawn[]; /** The first line that is no entry of an Xschem file, from 1. */ unread: number | null }

/** Braces inside a text are written \{ and \}. */
const WORD = /[ \t]*(?:\{([^\\}]*(?:\\[\s\S][^\\}]*)*)\}|([^\s{}]+))/y;
const END = /[ \t]*(?:\r?\n|$)/y;
const plain = (text: string) => text.replace(/\\([\s\S])/g, "$1");
/** What the words of an entry are: n a number, t a text in braces. */
const SHAPE: Record<string, RegExp> = { C: /^tnnnnt$/, N: /^nnnnt$/, L: /^nnnnnt$/, B: /^nnnnnt$/, P: /^nn(?:nn)+t$/, A: /^n{6}t$/, T: /^tn{6}t$/, v: /^t$/, G: /^t$/, K: /^t$/, V: /^t$/, S: /^t$/, E: /^t$/, F: /^t$/ };

function entryAt(source: string, start: number, line: number): Entry | null {
  const words: Word[] = [];
  for (let at = start; ;) {
    END.lastIndex = at;
    if (words.length && END.test(source)) {
      const [kind, ...rest] = words, shape = rest.map(({ text, braced }) => braced ? "t" : text && Number.isFinite(Number(text)) ? "n" : "w").join("");
      return !kind.braced && SHAPE[kind.text]?.test(shape) ? { kind: kind.text, line, start, end: END.lastIndex, words: rest } : null;
    }
    WORD.lastIndex = at;
    const match = WORD.exec(source);
    if (!match) return null;
    at = WORD.lastIndex;
    const braced = match[1] !== undefined, text = match[1] ?? match[2], end = at - (braced ? 1 : 0);
    words.push({ start: end - text.length, end, text, braced });
  }
}

const VALUE = /([A-Za-z_]\w*)=("(?:\\[\s\S]|[^"\\])*"|\S*)/g; // an empty value counts too: `value= m=1` and `value=""`
function properties(raw: string): Record<string, string> {
  const result = new Map<string, string>(); // any name can stand there, also "constructor"
  for (const [, name, value] of plain(raw).matchAll(VALUE)) if (!result.has(name)) result.set(name, /^".*"$/s.test(value) ? plain(value.slice(1, -1)) : value);
  return Object.fromEntries(result);
}

/** All that stands in an Xschem file, also what is written over several lines. */
export function readSheet(source: string): Sheet {
  const sheet: Sheet = { components: [], wires: [], drawn: [], unread: null };
  let line = 0;
  for (let at = 0; at < source.length;) {
    const next = source.indexOf("\n", at), lineEnd = next < 0 ? source.length : next + 1;
    // The symbol of a part can stand in the file behind it, in square brackets. It belongs to the part.
    const symbol = source[at] === "[" ? /^\[\r?\n[\s\S]*?^\][^\n]*(?:\n|$)/m.exec(source.slice(at)) : null;
    const entry = symbol || !source.slice(at, lineEnd).trim() ? null : entryAt(source, at, line);
    const end = symbol ? at + symbol[0].length : entry?.end ?? lineEnd;
    if (symbol) { const part = sheet.components.at(-1); if (part) part.end = end; }
    else if (entry) add(sheet, entry);
    else if (source.slice(at, end).trim()) sheet.unread ??= line + 1;
    for (let from = at; (from = source.indexOf("\n", from) + 1) && from <= end;) line += 1;
    at = Math.max(end, at + 1);
  }
  return sheet;
}

function add(sheet: Sheet, { kind, ...entry }: Entry): void {
  const { line, words } = entry, numbers = words.filter(({ braced }) => !braced).map(({ text }) => Number(text)), last = words.at(-1)!.text;
  const pairs = (from: number) => numbers.slice(from).flatMap((x, index, all) => index % 2 ? [] : [{ x, y: all[index + 1] }]);
  if (kind === "C") sheet.components.push({ ...entry, symbol: plain(words[0].text), x: numbers[0], y: numbers[1], rotation: numbers[2], flip: numbers[3], properties: properties(last) });
  else if (kind === "N") sheet.wires.push({ ...entry, a: { x: numbers[0], y: numbers[1] }, b: { x: numbers[2], y: numbers[3] }, properties: properties(last) });
  else if (kind === "L") sheet.drawn.push({ line, kind: "line", points: pairs(1) });
  else if (kind === "B") sheet.drawn.push({ line, kind: /\bflags=\S*graph/.test(last) ? "graph" : "box", points: pairs(1) });
  else if (kind === "P") sheet.drawn.push({ line, kind: "line", points: pairs(2) });
  else if (kind === "A") sheet.drawn.push({ line, kind: "arc", points: [{ x: numbers[1], y: numbers[2] }], radius: numbers[3], from: numbers[4], sweep: numbers[5] });
  else if (kind === "T") sheet.drawn.push({ line, kind: "text", points: [{ x: numbers[0], y: numbers[1] }], rotation: numbers[2], text: plain(words[0].text), size: numbers[5] });
}

/** A change of the file: only these places get another text, all the rest stays as it is, letter by letter. */
export type Edit = [start: number, end: number, text: string];
export const edited = (source: string, edits: readonly Edit[]) =>
  [...edits].sort(([one], [two]) => two - one).reduce((text, [start, end, next]) => text.slice(0, start) + next + text.slice(end), source);

export const partTo = (part: SheetPart, { x, y }: Point): Edit[] => [x, y].map((value, index): Edit => [part.words[index + 1].start, part.words[index + 1].end, String(value)]);
export const wireTo = (wire: SheetWire, a: Point, b: Point): Edit[] =>
  [a.x, a.y, b.x, b.y].flatMap((value, index): Edit[] => Number(wire.words[index].text) === value ? [] : [[wire.words[index].start, wire.words[index].end, String(value)]]);

const spelled = (value: string) => /[\s"\\]|^$/.test(value) ? `"${value.replace(/["\\]/g, "\\$&")}"` : value;
const inFile = (text: string) => text.replace(/[{}\\]/g, "\\$&");
/** Where a property stands in the file: its name, its value and its end. */
function propertyAt(part: SheetPart, name: string): { from: number; value: number; end: number } | null {
  const { start, text } = part.words.at(-1)!, old = [...plain(text).matchAll(VALUE)].find((match) => match[1] === name);
  if (!old) return null;
  // The place was counted without the backslashes of the file: count them in again.
  const letters = [...text.matchAll(/\\[\s\S]|[\s\S]/g)], value = old.index + name.length + 1, place = (index: number) => start + (letters[index]?.index ?? text.length);
  return { from: place(old.index), value: place(value), end: place(value + old[2].length) };
}
export function propertyTo(part: SheetPart, name: string, value: string): Edit {
  const { end, text } = part.words.at(-1)!, at = propertyAt(part, name);
  return at ? [at.value, at.end, inFile(spelled(value))] : [end, end, `${text && !/\s$/.test(text) ? " " : ""}${name}=${inFile(spelled(value))}`];
}
/** A property and the space before it go. */
export function propertyOut(part: SheetPart, name: string): Edit[] {
  const { start, text } = part.words.at(-1)!, at = propertyAt(part, name);
  return at ? [[start + text.slice(0, at.from - start).trimEnd().length, at.end, ""]] : [];
}

/** New entries stand at the end of the file and end their lines as the file does. */
export function withEntries(source: string, lines: readonly string[]): string {
  if (!lines.length) return source;
  const ends = source.includes("\r\n") ? "\r\n" : "\n";
  return `${source}${source && !source.endsWith("\n") ? ends : ""}${lines.join(ends)}${ends}`;
}
const written = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => `${name}=${inFile(spelled(value))}`).join(" ");
export const partLine = (symbol: string, { x, y }: Point, rotation: number, values: Record<string, string>) => `C {${inFile(symbol)}} ${x} ${y} ${rotation} 0 {${written(values)}}`;
export const wireLine = (a: Point, b: Point) => `N ${a.x} ${a.y} ${b.x} ${b.y} {}`;

/** The name of a symbol without its folder, for the screen. */
export const symbolName = (symbol: string) => symbol.split(/[\\/]/).at(-1)!.replace(/\.sym$/, "");
/** The kind of a part: a plain name only for the symbols that come with Xschem. A symbol of the same name in another folder can look different. */
export function kind(symbol: string): string {
  const folder = symbol.split(/[\\/]/).slice(0, -1);
  return !folder.length || folder.at(-1) === "devices" ? symbolName(symbol) : symbol.replace(/\.sym$/, "");
}
/** Their pins stand 30 above and below the middle, or left and right of it when the part is turned. */
export const TWO_PINS = ["res", "capa", "vsource", "isource"];
/** One pin, in the middle. */
export const ONE_PIN = ["gnd", "vdd", "lab_pin", "lab_wire", "ipin", "opin", "iopin"];
/** Texts and commands: they have no pins. */
const NO_PIN = ["title", "title-2", "title-3", "code", "code_shown", "netlist", "netlist_not_shown", "netlist_at_end", "simulator_commands", "simulator_commands_shown", "launcher"];
const knownPart = (symbol: string) => [...TWO_PINS, ...ONE_PIN, ...NO_PIN].includes(kind(symbol));

/** Why this program only shows a sheet and does not change it, or null. The connections of a part whose pins it does not know would be lost.
 *  `pdk`: the process of the project, whose transistors it knows. */
export function onlyShown({ components, unread }: Sheet, pdk?: PdkNode | null): string | null {
  if (unread !== null) return `Line ${unread} of this file is nothing that NanoMuck knows from an Xschem file, so it shows the rest and changes nothing.`;
  const others = components.filter((part) => !knownPart(part.symbol)), its = FET_PROCESSES.find((one) => one !== pdk && others.every((part) => fetOf(part, one)));
  const unknown = [...new Set(others.filter((part) => !fetOf(part, pdk)).map((part) => `${symbolName(part.symbol)}${fetOf({ ...part, rotation: 0 }, pdk) ? " (turned)" : ""}`))];
  if (!unknown.length) return null;
  if (its) return `This sheet has transistors of ${pdkTitle(its)}${pdk ? `, but the project uses ${pdkTitle(pdk)}. To change the sheet here, both must be the same: the process stands in` : ". To change them here, choose this process in"} Project settings, Analog simulation.`;
  const names = unknown.length > 3 ? `${unknown.slice(0, 3).join(", ")} and ${unknown.length - 3} more` : unknown.length > 1 ? `${unknown.slice(0, -1).join(", ")} and ${unknown.at(-1)}` : unknown[0];
  return `This sheet has parts that only Xschem can draw and change: ${names}. Here each is a box with its name, and a wire can end just before it.`;
}
