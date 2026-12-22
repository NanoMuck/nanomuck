/**
 * CSV export (docs/WAVEFORM_V2.md EXP-03). Digital: `time_<unit>` and one column per displayed row, one line per time at
 * which a displayed row changes inside the range, the first line carrying every value at the range start. Analog: x and the
 * traces at full precision, one line per sample in the range. Cells that a spreadsheet would run as a formula get a leading
 * apostrophe; numbers never do. More than a million lines is refused.
 */
import type { AnalogModel, DigitalModel } from "../model/types";
import { tickText, timeText } from "../model/time";
import { changeAt } from "../query/digital";
import { canonicalText, formatValue } from "../query/radix";
import type { RowView } from "../state/selectors";
import { S } from "../ui/strings";

export const MAX_CSV_LINES = 1000000;
const CHUNK = 10000;

export type CsvResult = { ok: true; parts: string[]; lines: number } | { ok: false; message: string };

const quote = (text: string): string => (/[",\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
/** A name or a string value: never a formula in a spreadsheet. */
export const textCell = (text: string): string => quote(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
const NUMBER = /^-?(\d+(\.\d+)?([eE][+-]?\d+)?|inf|nan|Infinity)$/;

export interface CsvCell { text: string; numeric: boolean }

/** The value of change `i` of a row as it is written (-1: before the first); `raw` writes buses in binary without a prefix. */
export function digitalCell(view: RowView, i: number, raw = false): CsvCell {
  const store = view.store;
  if (!store || store.n === 0) return { text: "-", numeric: false };
  if (i < 0) return { text: "x", numeric: false };
  if (store.kind === "real") return { text: String(store.f64![i]!), numeric: true };
  const text = raw && store.kind === "vec" ? canonicalText(store, view.width, i) : formatValue(store, view.width, i, view.radix, view.names);
  const numeric = !raw && store.kind === "vec" && (view.radix === "udec" || view.radix === "sdec") && NUMBER.test(text);
  return { text, numeric };
}

/** The full path with the range: `TOP.tb.count [7:0]`. */
export const rowName = (view: RowView): string => (view.scopePath ? `${view.scopePath}.${view.label}` : view.label);

export interface DigitalCsvInput {
  model: Pick<DigitalModel, "times" | "timescale" | "endTime" | "exact">;
  /** The displayed rows; groups, dividers and rows the file does not have are left out. */
  rows: readonly RowView[];
  /** The range in ticks (the view or the whole trace). */
  from: number;
  to: number;
  raw?: boolean;
  maxLines?: number;
}

/** First index whose value is above `t` in a sorted list of `n` values. */
function firstAbove(n: number, at: (i: number) => number, t: number): number {
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (at(mid) <= t) lo = mid + 1; else hi = mid; }
  return lo;
}

export function digitalCsv(input: DigitalCsvInput): CsvResult {
  const { model, raw = false, maxLines = MAX_CSV_LINES } = input;
  const rows = input.rows.filter((view) => view.kind === "signal" && !view.missing);
  if (rows.length === 0) return { ok: false, message: S.export.noRows };
  const from = Math.max(0, Math.ceil(input.from)), to = Math.max(from, Math.min(model.endTime, Math.floor(input.to)));
  const times = model.times;
  // The time indices after the start and up to the end at which a displayed row changes.
  const lo = firstAbove(times.length, (i) => times[i]!, from), hi = firstAbove(times.length, (i) => times[i]!, to) - 1;
  const marks = new Uint8Array(Math.max(0, hi - lo + 1));
  let lines = 1;
  for (const view of rows) {
    const store = view.store;
    if (!store) continue;
    for (let k = firstAbove(store.n, (i) => store.ts[i]!, lo - 1); k < store.n && store.ts[k]! <= hi; k++) {
      const at = store.ts[k]! - lo;
      if (marks[at]) continue;
      marks[at] = 1;
      if (++lines > maxLines) return { ok: false, message: S.export.tooMany };
    }
  }
  const { count, unit } = model.timescale;
  const scaled = (ticks: string): string => (count === 1 || !/^-?\d+$/.test(ticks) ? ticks : (BigInt(ticks) * BigInt(count)).toString());
  const at: number[] = rows.map((view) => (view.store ? changeAt(times, view.store, from) : -1));
  const line = (time: string): string => `${time},${rows.map((view, r) => { const cell = digitalCell(view, at[r]!, raw); return cell.numeric ? cell.text : textCell(cell.text); }).join(",")}\n`;
  const parts: string[] = [];
  let chunk = `time_${unit},${rows.map((view) => textCell(rowName(view))).join(",")}\n${line(scaled(tickText(from)))}`;
  let written = 1;
  for (let m = 0; m < marks.length; m++) {
    if (!marks[m]) continue;
    const index = lo + m;
    for (let r = 0; r < rows.length; r++) {
      const store = rows[r]!.store;
      if (!store) continue;
      while (at[r]! + 1 < store.n && store.ts[at[r]! + 1]! <= index) at[r]!++;
    }
    chunk += line(scaled(timeText(model, index)));
    if (++written % CHUNK === 0) { parts.push(chunk); chunk = ""; }
  }
  parts.push(chunk);
  return { ok: true, parts, lines: written };
}

export interface AnalogCsvInput {
  /** `traces` includes the computed ones. */
  model: Pick<AnalogModel, "x" | "xAxis" | "traces">;
  /** The visible traces. */
  traces: readonly string[];
  from: number;
  to: number;
  maxLines?: number;
}

export function analogCsv({ model, traces, from, to, maxLines = MAX_CSV_LINES }: AnalogCsvInput): CsvResult {
  const columns = traces.flatMap((name) => model.traces.find((trace) => trace.name === name) ?? []);
  if (columns.length === 0) return { ok: false, message: S.export.noRows };
  const low = Math.min(from, to), high = Math.max(from, to);
  const parts: string[] = [];
  let chunk = `${[model.xAxis.name, ...columns.map((trace) => trace.name)].map(textCell).join(",")}\n`;
  let written = 0;
  for (let i = 0; i < model.x.length; i++) {
    const x = model.x[i]!;
    if (x < low || x > high) continue;
    if (written >= maxLines) return { ok: false, message: S.export.tooMany };
    chunk += `${x},${columns.map((trace) => { const y = trace.y[i]!; return Number.isFinite(y) ? String(y) : ""; }).join(",")}\n`;
    if (++written % CHUNK === 0) { parts.push(chunk); chunk = ""; }
  }
  parts.push(chunk);
  return { ok: true, parts, lines: written };
}
