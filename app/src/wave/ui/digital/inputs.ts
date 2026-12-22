/**
 * What the digital panels turn typed text and markers into: go to time (NAV-04), the marker list and its table (MRK-03,
 * MRK-06) and a value search over the displayed rows (SRC-01, SRC-05). Pure functions over the model, the row views and the
 * state; the commands and the panels call them and do the dispatching.
 */
import { formatTime, hasRealUnit, secondsPerTick, timeDigits } from "../../model/time";
import type { DigitalModel, TimeScale } from "../../model/types";
import { compilePattern, countMatches, findValue, type FindResult, type Pattern } from "../../query/search";
import type { RowView } from "../../state/selectors";
import type { FindState, FindStatus } from "../../state/slices/digital";
import type { Marker } from "../../view/markers";
import { S, fill } from "../strings";

// ---------------------------------------------------------------------------------------------------------------------
// Go to time (NAV-04)

const UNIT_SECONDS = new Map<string, number>([["s", 1], ["ms", 1e-3], ["us", 1e-6], ["µs", 1e-6], ["μs", 1e-6], ["ns", 1e-9], ["ps", 1e-12], ["fs", 1e-15]]);
const TIME_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([a-zµμ]*)$/i;

export type TimeParse = { ok: true; ticks: number } | { ok: false };

/**
 * `120 ns`, `1.5us`, `1.5 µs`, `120` (a plain number is in `plainUnit`, the unit of the ruler) or the name of a marker.
 * The result is rounded to the nearest tick. A file without a timescale takes plain numbers only, in ticks.
 */
export function parseTimeInput(text: string, scale: TimeScale, markers: readonly Marker[], plainUnit: string | null): TimeParse {
  const raw = text.trim();
  if (raw === "") return { ok: false };
  const match = TIME_PATTERN.exec(raw);
  if (match) {
    const value = Number(match[1]);
    const unit = (match[2] ?? "").toLowerCase();
    if (Number.isFinite(value) && value >= 0) {
      if (!hasRealUnit(scale)) {
        if (unit === "") return { ok: true, ticks: Math.round(value) };
      } else {
        const factor = UNIT_SECONDS.get(unit === "" ? (plainUnit ?? "") : unit);
        if (factor !== undefined) {
          const ticks = Math.round((value * factor) / secondsPerTick(scale));
          if (Number.isFinite(ticks)) return { ok: true, ticks };
        }
      }
    }
  }
  const named = markers.find((marker) => marker.name.toLowerCase() === raw.toLowerCase());
  return named ? { ok: true, ticks: named.time } : { ok: false };
}

// ---------------------------------------------------------------------------------------------------------------------
// Markers

/** `M1`, `M2`...: the smallest number whose name is free. */
export function nextMarkerName(markers: readonly Marker[]): string {
  const names = new Set(markers.map((marker) => marker.name));
  for (let n = 1; ; n++) if (!names.has(`M${n}`)) return `M${n}`;
}

/** The first marker after `t` (markers are in time order), or -1. */
export const markerAfter = (markers: readonly Marker[], t: number): number => markers.findIndex((marker) => marker.time > t);

/** The last marker before `t`, or -1. */
export function markerBefore(markers: readonly Marker[], t: number): number {
  for (let i = markers.length - 1; i >= 0; i--) if (markers[i]!.time < t) return i;
  return -1;
}

export interface MarkerRow {
  index: number;
  name: string;
  time: string;
  /** Δ to the previous marker, or `-` for the first. */
  dPrev: string;
  /** Δ to the cursor (marker minus cursor), or `-` without a cursor. */
  dCursor: string;
}

const delta = (ticks: number, scale: TimeScale): string => `${ticks < 0 ? "-" : ticks > 0 ? "+" : ""}${formatTime(Math.abs(ticks), scale)}`;

/** `width`: how many ticks the view shows, for the digits of the times. */
export function markerRows(markers: readonly Marker[], cursor: number | null, scale: TimeScale, width = NaN): MarkerRow[] {
  return markers.map((marker, index) => ({
    index, name: marker.name, time: formatTime(marker.time, scale, { significant: timeDigits(marker.time, width) }),
    dPrev: index === 0 ? "-" : delta(marker.time - markers[index - 1]!.time, scale),
    dCursor: cursor === null ? "-" : delta(marker.time - cursor, scale),
  }));
}

/** The table as tab-separated lines with a header line: what Copy as text puts on the clipboard. */
export function markersText(rows: readonly MarkerRow[]): string {
  const head = [S.digital.marker.name, S.digital.marker.time, S.digital.marker.dPrev, S.digital.marker.dCursor].join("\t");
  return [head, ...rows.map((row) => [row.name, row.time, row.dPrev, row.dCursor].join("\t"))].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------
// Find value (SRC-01, SRC-05)

/** Matches are counted up to this number; `999+` above 999. */
export const COUNT_LIMIT = 1000;

export interface FindArgs {
  model: DigitalModel;
  views: readonly RowView[];
  selection: readonly string[];
  find: Pick<FindState, "pattern" | "scope">;
  /** Where the search starts: the active cursor (null searches from the start or the end). */
  from: number | null;
  direction: "forward" | "backward";
}

export interface FindOutcome {
  time: number | null;
  /** The row the match is in. */
  key: string | null;
  status: FindStatus;
}

const status = (part: Partial<FindStatus>): FindStatus => ({ count: "", note: "", row: "", miss: "", ...part });
const hasChanges = (view: RowView): boolean => view.kind === "signal" && !view.missing && view.store !== null && view.store.n > 0;

function countText(n: number, capped: boolean): string {
  if (capped || n >= COUNT_LIMIT) return S.digital.find.countMany;
  return n === 1 ? S.digital.find.countOne : fill(S.digital.find.countN, { n });
}

/** A value to type for this row, written as the row shows its values; it fits every bus. */
export function exampleValue(view: RowView | undefined): string {
  const kind = view?.store?.kind;
  if (kind === "real") return "1.5";
  if (kind === "str") return "ready";
  if (view?.width === 1) return "1";
  if (view?.radix === "names") return Object.values(view.names ?? {})[0] ?? "0x3";
  return view?.radix === "udec" ? "3" : view?.radix === "sdec" ? "1" : view?.radix === "bin" ? "0b11" : view?.radix === "oct" ? "0o3" : "0x3";
}

/** Runs one search: the next change into a match from the cursor, in the direction asked, wrapping once. */
export function runFind(args: FindArgs): FindOutcome {
  const { model, views, direction } = args;
  const text = args.find.pattern.trim();
  const none = (part: Partial<FindStatus>): FindOutcome => ({ time: null, key: null, status: status(part) });
  if (text === "") return none({ miss: S.digital.find.empty });

  let rows: RowView[];
  if (args.find.scope === "all") rows = views.filter((view) => hasChanges(view) && view.bitOf === undefined);
  else {
    const last = [...args.selection].reverse().map((key) => views.find((view) => view.key === key && view.kind === "signal")).find((view) => view !== undefined);
    if (!last) return none({ miss: S.digital.find.noRow });
    rows = hasChanges(last) ? [last] : [];
  }
  const compiled = new Map<string, Pattern>();
  const patternOf = (view: RowView): Pattern => {
    let pattern = compiled.get(view.key);
    if (!pattern) {
      pattern = compilePattern(text, { radix: view.radix, width: view.width, kind: view.store!.kind, names: view.names });
      compiled.set(view.key, pattern);
    }
    return pattern;
  };
  const usable = rows.filter((view) => patternOf(view).ok);
  if (usable.length === 0) {
    const first = rows[0] ? patternOf(rows[0]) : null;
    return none({ miss: first && !first.ok ? first.message : fill(S.digital.find.none, { pattern: text }) });
  }

  const from = args.from ?? (direction === "forward" ? -Infinity : Infinity);
  const earlier = (a: number, b: number): boolean => (direction === "forward" ? a < b : a > b);
  const search = (start: number): { hit: FindResult; view: RowView } | null => {
    let best: { hit: FindResult; view: RowView } | null = null;
    for (const view of usable) {
      const hit = findValue(model.times, view.store!, view.width, patternOf(view), start, direction, { wrap: false });
      if (hit && (!best || earlier(hit.time, best.hit.time))) best = { hit, view };
    }
    return best;
  };
  let found = search(from);
  let wrapped = false;
  if (!found) { found = search(direction === "forward" ? -Infinity : Infinity); wrapped = found !== null; }
  if (!found) return none({ miss: fill(S.digital.find.none, { pattern: text }) });

  let total = 0;
  let capped = false;
  for (const view of usable) {
    const counted = countMatches(view.store!, view.width, patternOf(view), COUNT_LIMIT - total);
    total += counted.count;
    if (counted.capped || total >= COUNT_LIMIT) { capped = true; break; }
  }
  return {
    time: found.hit.time, key: found.view.key,
    status: status({
      count: countText(total, capped), note: wrapped ? (direction === "forward" ? S.digital.find.wrappedFirst : S.digital.find.wrappedLast) : "",
      row: args.find.scope === "all" ? found.view.label : "",
    }),
  };
}

/** The line the status bar repeats after a search. */
export function findMessage(outcome: FindOutcome): string {
  const s = outcome.status;
  if (s.miss) return s.miss;
  return [s.count, s.note, s.row ? fill(S.digital.find.inRow, { row: s.row }) : ""].filter(Boolean).join(S.digital.sep);
}
