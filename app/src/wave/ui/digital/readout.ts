/**
 * The second cursor's readout (MRK-02, docs/WAVEFORM_V2.md 3.1): `A 100 ns  B 110 ns  Δ 10 ns · 100 MHz · 1 rising edge of clk`.
 * The clock is the row the user chose, else the first displayed single-bit row with a clock name (SIG-13). The edge count is
 * the number of known rising edges in (A, B]. A fractional count (`= 1.25 cycles`) follows only for a regular clock, one whose
 * periods around the span are all within 1 % of their median; a gated, divided or irregular clock gets the edge count alone.
 */
import { formatFrequency, formatTime, hasRealUnit, secondsPerTick, timeDigits } from "../../model/time";
import type { DigitalModel, Store } from "../../model/types";
import { classifyName } from "../../query/defaults";
import { classifyEdge, detectLanguage, lowerBound, upperBound, type EdgeLanguage } from "../../query/digital";
import type { RowView } from "../../state/selectors";
import { S, fill } from "../strings";

/** A period that differs from the median by more than this share breaks regularity. */
export const REGULAR_TOLERANCE = 0.01;
/** At most this many periods are looked at when judging regularity. */
const MAX_PERIODS = 2048;

const leafOf = (view: RowView): string => view.path.slice(view.path.lastIndexOf(".") + 1);
const isScalar = (view: RowView): boolean => view.kind === "signal" && !view.missing && view.width === 1 && view.bitOf === undefined && view.store !== null && view.store.kind === "bit";

/** The chosen clock when it is a displayed single-bit row, else the first displayed single-bit row whose name is a clock name. */
export function clockView(views: readonly RowView[], clockKey: string | null): RowView | null {
  if (clockKey !== null) {
    const chosen = views.find((view) => view.key === clockKey && isScalar(view));
    if (chosen) return chosen;
  }
  return views.find((view) => isScalar(view) && classifyName(leafOf(view)) === "clock") ?? null;
}

/** The single-bit rows a user can choose as the clock, in display order. */
export const clockCandidates = (views: readonly RowView[]): RowView[] => views.filter(isScalar);

/** The number of known rising edges of a single-bit row in (a, b]. Edges that involve x or z are not counted. */
export function countRisingEdges(times: Float64Array, store: Store, a: number, b: number, language: EdgeLanguage): number {
  if (store.kind !== "bit" || !store.state) return 0;
  let count = 0;
  for (let i = Math.max(1, upperBound(times, store, a)); i < store.n; i++) {
    if (times[store.ts[i]!]! > b) break;
    const edge = classifyEdge(store.state[i - 1]!, store.state[i]!, language);
    if (edge && edge.kind === "rise" && !edge.unknown) count++;
  }
  return count;
}

/** The times of the known rising edges in [lo, hi], earliest first, at most `limit`. */
export function risingEdgeTimes(times: Float64Array, store: Store, lo: number, hi: number, language: EdgeLanguage, limit = Infinity): number[] {
  const out: number[] = [];
  if (store.kind !== "bit" || !store.state) return out;
  for (let i = Math.max(1, lowerBound(times, store, lo)); i < store.n && out.length < limit; i++) {
    const t = times[store.ts[i]!]!;
    if (t > hi) break;
    const edge = classifyEdge(store.state[i - 1]!, store.state[i]!, language);
    if (edge && edge.kind === "rise" && !edge.unknown) out.push(t);
  }
  return out;
}

/** The median period of the rising edges in [lo, hi] when every period is within 1 % of it (and there are at least two); else null. */
export function regularPeriod(times: Float64Array, store: Store, lo: number, hi: number, language: EdgeLanguage): number | null {
  const edges = risingEdgeTimes(times, store, lo, hi, language, MAX_PERIODS + 1);
  if (edges.length < 3) return null;
  const periods: number[] = [];
  for (let k = 1; k < edges.length; k++) periods.push(edges[k]! - edges[k - 1]!);
  const sorted = periods.slice().sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  if (!(median > 0)) return null;
  return periods.every((period) => Math.abs(period - median) <= REGULAR_TOLERANCE * median) ? median : null;
}

const signed = (ticks: number, model: Pick<DigitalModel, "timescale">): string => `${ticks < 0 ? "-" : ""}${formatTime(Math.abs(ticks), model.timescale)}`;

/** The status line of two cursors in a view `width` ticks wide. Δ is B minus A; the frequency uses |Δ| and reads `-` at 0. */
export function deltaReadout(model: DigitalModel, a: number, b: number, clock: RowView | null, width = NaN): string {
  const scale = model.timescale;
  const d = b - a;
  const at = (t: number): string => formatTime(t, scale, { significant: timeDigits(t, width) });
  let text = fill(S.digital.delta, { a: at(a), b: at(b), d: signed(d, model) });
  if (hasRealUnit(scale)) text += `${S.digital.sep}${d === 0 ? "-" : formatFrequency(1 / (Math.abs(d) * secondsPerTick(scale)))}`;
  const store = clock?.store ?? null;
  if (clock && store) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const language = detectLanguage(model);
    const edges = countRisingEdges(model.times, store, lo, hi, language);
    text += S.digital.sep + fill(edges === 1 ? S.digital.edgeOne : S.digital.edgeMany, { n: edges, clock: clock.label });
    const span = hi - lo;
    const period = span > 0 ? regularPeriod(model.times, store, lo - span, hi + span, language) : null;
    if (period !== null) {
      const cycles = span / period;
      if (Math.abs(cycles - Math.round(cycles)) >= 0.005) text += fill(S.digital.cycles, { n: cycles.toFixed(2) });
    }
  }
  return text;
}
