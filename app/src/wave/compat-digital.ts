/**
 * The digital half of the compatibility layer (docs/WAVEFORM_V2.md 5.2 `compat.ts`): the three legacy exports of
 * `components/WaveformViewer.tsx`, `parseVcd`, `valueAt` and `changeTimes`, on top of the new parser, with the legacy
 * shapes so the code and tests that import them keep working until they are rewritten on purpose (W3c wires the
 * components; the analog half is W1b's).
 *
 * What changes against the legacy parser is what 5.9 fixes: aliases are signals (`tiny8` gives 91, not 70), multi-line
 * headers, comments, reals, strings, events, wide vectors and times above 2^53 are read correctly, and values are
 * canonical (a vector at its full width, lower-case state characters). Names keep the legacy form: the hierarchical
 * path plus the range text (`counter_tb.count [7:0]`), which is `SignalMeta.key`. This module builds one object per
 * change and is for small data only; the viewer reads the model.
 */
import { declCount, keyAt } from "./model/packed";
import { timescaleLabel } from "./model/time";
import { NO_STORE } from "./model/packed";
import { parseVcdBytes } from "./parse/vcd";
import { canonicalText } from "./query/radix";

export interface Transition { time: number; value: string }
export interface Signal { id: string; name: string; width: number; transitions: Transition[] }
export interface VcdData { timescale: string; endTime: number; signals: Signal[] }

const encoder = new TextEncoder();

/** The legacy `parseVcd(text)`: never throws; a text that is not a VCD gives an empty result. */
export function parseVcd(source: string): VcdData {
  const outcome = parseVcdBytes(encoder.encode(source));
  const model = outcome.ok ? outcome.model : outcome.partial;
  if (!model) return { timescale: "ticks", endTime: 1, signals: [] };
  const header = model.header;
  const byStore = new Map<number, Transition[]>();
  const signals: Signal[] = [];
  for (let decl = 0; decl < declCount(header); decl++) {
    const storeIndex = header.store[decl]!;
    const width = header.width[decl]!;
    let transitions: Transition[] = [];
    if (storeIndex !== NO_STORE) {
      const cached = byStore.get(storeIndex);
      if (cached) transitions = cached;
      else {
        const store = model.stores[storeIndex]!;
        for (let i = 0; i < store.n; i++) transitions.push({ time: model.times[store.ts[i]!]!, value: canonicalText(store, width, i) });
        byStore.set(storeIndex, transitions);
      }
    }
    signals.push({ id: `d${decl}`, name: keyAt(header, decl), width, transitions });
  }
  return { timescale: timescaleLabel(model.timescale) ?? "ticks", endTime: Math.max(1, model.endTime), signals };
}

/** A signal's value at a time: its last change at or before it ("x" before the first). */
export function valueAt(signal: Signal, time: number): string {
  const list = signal.transitions;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid]!.time <= time) lo = mid + 1; else hi = mid;
  }
  return lo === 0 ? "x" : list[lo - 1]!.value;
}

/** Every time any signal changes, sorted and distinct, for stepping the cursor change by change. */
export function changeTimes(data: VcdData): number[] {
  const seen = new Set<number>();
  for (const signal of data.signals) for (const transition of signal.transitions) seen.add(transition.time);
  return [...seen].sort((a, b) => a - b);
}
