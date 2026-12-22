/**
 * The analog half of the compatibility layer (docs/WAVEFORM_V2.md 5.2 `compat.ts`): the legacy export
 * `parseAnalogCsv` of `components/AnalogWaveformViewer.tsx` on top of the typed parser, with the legacy shape so the code
 * and tests that import it keep working until they are rewritten on purpose (W3c wires the components).
 *
 * What changes against the legacy parser: quoted headers, a byte order mark, CRLF and a trailing comma are read, and
 * the x column is validated. What stays: like the legacy parser, a row with a non-finite cell is dropped here (the
 * typed model keeps it as a gap, but a plain `number[]` polyline cannot draw a gap), and the axis is the first header.
 * This module builds plain arrays: it is for small data and the old component only; the viewer reads the typed model.
 */
import { parseCsvBytes } from "./parse/csv";

export interface AnalogTraceLegacy { name: string; values: number[] }
export interface AnalogData { time: number[]; traces: AnalogTraceLegacy[]; axis?: string }

const encoder = new TextEncoder();

/** The legacy `parseAnalogCsv(text)`: never throws; a text with no usable header and row gives an empty result. */
export function parseAnalogCsv(source: string): AnalogData {
  const outcome = parseCsvBytes(encoder.encode(source));
  const model = outcome.ok ? outcome.model : outcome.partial;
  if (!model || (model.x.length === 0 && model.traces.length === 0)) return { time: [], traces: [] };
  if (model.x.length === 0) return { time: [], traces: [] };
  const keep: number[] = [];
  for (let i = 0; i < model.x.length; i++) {
    let finite = true;
    for (const trace of model.traces) if (trace.y[i]! - trace.y[i]! !== 0) { finite = false; break; }
    if (finite) keep.push(i);
  }
  return {
    axis: model.xAxis.name,
    time: keep.map((i) => model.x[i]!),
    traces: model.traces.map((trace) => ({ name: trace.name, values: keep.map((i) => trace.y[i]!) })),
  };
}
