/**
 * Helpers shared by the W1a tests: parse a byte array in chunks, read a model back as the manifest's vocabulary, and the
 * seeded generators of the model-size shapes. Not a test file.
 */
import { loadManifest, type Expect, type ManifestFixture } from "../__fixtures__/load";
import type { DigitalModel, ParseOutcome, VcdParserOptions } from "../model/types";
import { NO_PARENT, NO_STORE, aliasTarget, declCount, keyAt, nameAt, pathAt, rangeText, scopeCount, scopePathAt, varTypeAt } from "../model/packed";
import { endTimeText, timeText, timescaleLabel } from "../model/time";
import { createVcdParser } from "../parse/vcd";
import { LIMITS } from "../parse/limits";
import { canonicalText } from "../query/radix";

export const CHUNK_SIZES = [1048576, 7, 1] as const;

export function parseChunked(bytes: Uint8Array, chunk: number, options: Partial<VcdParserOptions> = {}): ParseOutcome {
  const parser = createVcdParser({ maxModelBytes: Number.MAX_SAFE_INTEGER, limits: LIMITS, ...options });
  for (let at = 0; at < bytes.length; at += chunk) {
    const status = parser.push(bytes.subarray(at, Math.min(bytes.length, at + chunk)));
    if (status.state !== "ok") break;
  }
  return parser.finish();
}

export function parseText(text: string, options: Partial<VcdParserOptions> = {}, chunk = 1048576): ParseOutcome {
  return parseChunked(new TextEncoder().encode(text), chunk, options);
}

/** The model of an outcome: the model itself, or what was parsed before an error (undefined when nothing usable exists). */
export function modelOf(outcome: ParseOutcome): DigitalModel | undefined {
  return outcome.ok ? outcome.model : outcome.partial;
}

export function mustModel(outcome: ParseOutcome): DigitalModel {
  const model = modelOf(outcome);
  if (!model) throw new Error(outcome.ok ? "no model" : `no model: ${outcome.error.code} ${outcome.error.message}`);
  return model;
}

export interface Described {
  timescale: string | null;
  endTime: string;
  signals: { s: string; n: string; t: string; w: number; r?: string }[];
  changes: Record<string, [string, string][]>;
  times: string[];
  gaps: string[][];
  kinds: string[];
}

/** A model in the manifest's vocabulary: signals in declaration order, every change as [exact time text, canonical value]. */
export function describe(model: DigitalModel): Described {
  const out: Described = { timescale: timescaleLabel(model.timescale), endTime: endTimeText(model), signals: [], changes: {}, times: [], gaps: [], kinds: [] };
  const header = model.header;
  for (let i = 0; i < declCount(header); i++) {
    const range = rangeText(header, i);
    const signal: Described["signals"][number] = { s: scopePathAt(header, header.scope[i]!), n: nameAt(header, i), t: varTypeAt(header, i), w: header.width[i]! };
    if (range) signal.r = range.slice(1, -1);
    out.signals.push(signal);
    const path = pathAt(header, i);
    const storeIndex = header.store[i]!;
    const list: [string, string][] = [];
    if (storeIndex !== NO_STORE) {
      const store = model.stores[storeIndex]!;
      for (let k = 0; k < store.n; k++) list.push([timeText(model, store.ts[k]!), canonicalText(store, header.width[i]!, k)]);
    }
    out.changes[path] = list;
  }
  for (let k = 0; k < model.times.length; k++) out.times.push(timeText(model, k));
  for (let k = 0; k < model.gaps.length; k += 2) out.gaps.push([String(model.gaps[k]), String(model.gaps[k + 1])]);
  out.kinds = [...new Set(model.issues.map((issue) => issue.kind))].sort();
  return out;
}

/** The manifest's changes with the records that repeat the previous value of the same signal removed (events keep all). */
export function expectedChanges(fixture: Pick<ManifestFixture, "expect">): Record<string, [string, string][]> {
  const out: Record<string, [string, string][]> = {};
  const types = new Map(fixture.expect.signals.map((signal) => [signal.s ? `${signal.s}.${signal.n}` : signal.n, signal.t]));
  for (const [path, list] of Object.entries(fixture.expect.changes)) {
    const isEvent = types.get(path) === "event";
    const kept: [string, string][] = [];
    for (const change of list) {
      const last = kept[kept.length - 1];
      if (!isEvent && last && last[1] === change[1]) continue;
      kept.push([change[0], change[1]]);
    }
    out[path] = kept;
  }
  return out;
}

/** The issue ids of the manifest mapped to the viewer's kinds (policy.issueKinds); `no-enddefinitions` is the typed error. */
export function expectedKinds(expect: Expect): { kinds: string[]; notAVcd: boolean } {
  const map = loadManifest().policy.issueKinds as Record<string, string>;
  const kinds = new Set<string>();
  let notAVcd = false;
  for (const id of expect.issues ?? []) {
    if (id === "no-enddefinitions") { notAVcd = true; continue; }
    kinds.add(map[id] ?? id);
  }
  return { kinds: [...kinds].sort(), notAVcd };
}

/** The declaration id whose hierarchical path or key (path plus range) is `path`. */
export function findSignal(model: DigitalModel, path: string): number {
  for (let i = 0; i < declCount(model.header); i++) if (pathAt(model.header, i) === path || keyAt(model.header, i) === path) return i;
  throw new Error(`no signal ${path}`);
}

export { aliasTarget };

// ---------------------------------------------------------------------------------------------------------------------
// Seeded generators (small, in memory) for the model-size and perf-shape tests

export const mulberry32 = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const ALPHABET: string[] = [];
for (let c = 33; c <= 126; c++) ALPHABET.push(String.fromCharCode(c));
export function idCode(index: number): string {
  let id = "";
  let n = index;
  do { id += ALPHABET[n % 94]; n = Math.floor(n / 94); } while (n > 0);
  return id;
}

export type Shape = "dense-scalar" | "sparse-scalar" | "wide-bus" | "mixed";

/** A seeded VCD text of a model-size shape; `steps` timestamps. Returns the text and how many records it holds. */
export function generateShape(shape: Shape, steps: number, seed = 1): { text: string; records: number } {
  const rnd = mulberry32(seed);
  const lines: string[] = ["$timescale 1ps $end", "$scope module top $end"];
  const specs: { id: string; width: number; p: number; state: number }[] = [];
  const add = (count: number, width: number, p: number) => { for (let i = 0; i < count; i++) specs.push({ id: idCode(specs.length), width, p, state: 0 }); };
  if (shape === "dense-scalar") add(64, 1, 1);
  else if (shape === "sparse-scalar") add(64, 1, 0.03);
  else if (shape === "wide-bus") add(8, 288, 0.5);
  else { add(20, 1, 0.5); add(10, 8, 0.4); add(6, 40, 0.3); add(3, 64, 0.2); add(2, 130, 0.1); }
  specs.forEach((spec, i) => lines.push(`$var wire ${spec.width} ${spec.id} s${i}${spec.width > 1 ? ` [${spec.width - 1}:0]` : ""} $end`));
  lines.push("$upscope $end", "$enddefinitions $end", "#0");
  let records = 0;
  for (const spec of specs) { lines.push(spec.width === 1 ? `0${spec.id}` : `b${"0".repeat(spec.width)} ${spec.id}`); records++; }
  for (let step = 1; step <= steps; step++) {
    lines.push(`#${step * 10}`);
    for (const spec of specs) {
      if (rnd() >= spec.p) continue;
      if (spec.width === 1) { spec.state ^= 1; lines.push(`${spec.state}${spec.id}`); } else {
        let bits = "";
        for (let k = 0; k < spec.width; k++) bits += rnd() < 0.5 ? "0" : "1";
        lines.push(`b${bits} ${spec.id}`);
      }
      records++;
    }
  }
  lines.push("");
  return { text: lines.join("\n"), records };
}

/** The model invariants of W1a-A2: times strictly increasing, indexes in range, widths at least 1. */
export function checkInvariants(model: DigitalModel, label: string): void {
  const times = model.times;
  for (let i = 1; i < times.length; i++) if (!(times[i]! > times[i - 1]!)) throw new Error(`${label}: times not strictly increasing at ${i}`);
  if (times.length > 0 && model.endTime < times[times.length - 1]!) throw new Error(`${label}: endTime before the last step`);
  let changes = 0;
  for (const store of model.stores) {
    changes += store.n;
    if (store.ts.length !== store.n) throw new Error(`${label}: ts length`);
    for (let i = 0; i < store.n; i++) {
      const ts = store.ts[i]!;
      if (ts >= times.length) throw new Error(`${label}: time index out of range`);
      if (i > 0 && ts < store.ts[i - 1]!) throw new Error(`${label}: ts not sorted`);
    }
    if (store.kind === "bit" && store.state!.length !== store.n) throw new Error(`${label}: state length`);
    if (store.kind === "vec" && store.words!.length !== store.n * (store.stride ?? 1)) throw new Error(`${label}: words length`);
    if (store.kind === "real" && store.f64!.length !== store.n) throw new Error(`${label}: f64 length`);
    if (store.kind === "str") for (let i = 0; i < store.n; i++) if (store.words![i]! >= store.strings!.length) throw new Error(`${label}: string index`);
  }
  if (changes !== model.stats.changes) throw new Error(`${label}: stats.changes ${model.stats.changes} != ${changes}`);
  const header = model.header;
  for (let i = 0; i < declCount(header); i++) {
    if (header.width[i]! < 1) throw new Error(`${label}: width below 1`);
    const store = header.store[i]!;
    if (store !== NO_STORE && store >= model.stores.length) throw new Error(`${label}: store index`);
    const scope = header.scope[i]!;
    if (scope !== NO_PARENT && scope >= scopeCount(header)) throw new Error(`${label}: scope index`);
    if (header.nameOff[i + 1]! < header.nameOff[i]!) throw new Error(`${label}: name offsets`);
  }
  for (let s = 0; s < scopeCount(header); s++) {
    const parent = header.scopeParent[s]!;
    if (parent !== NO_PARENT && parent >= s) throw new Error(`${label}: scope parent`);
  }
  if (model.issues.length > LIMITS.maxIssues || model.issuesCounted < model.issues.length) throw new Error(`${label}: issue counts`);
}

