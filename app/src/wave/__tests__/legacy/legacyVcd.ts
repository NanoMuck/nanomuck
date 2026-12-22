/**
 * FROZEN ORACLE: the legacy digital parser, a verbatim copy of `parseVcd`, `valueAt`, `changeTimes` and `busLabel` from
 * app/src/components/WaveformViewer.tsx at 165bd55 (only `export` keywords added). Milestone W0 keeps it so the new
 * parser can be compared on the fixtures the manifest flags `legacyAgrees` (docs/WAVEFORM_V2.md 7.1). Do not edit it,
 * do not import from the component (the component becomes a wrapper), and do not "fix" its known defects: they are the
 * point (aliases dropped, multi-line $timescale, 53-bit hex, real values as bit strings, ...).
 */

export interface Transition { time: number; value: string }
export interface Signal { id: string; name: string; width: number; transitions: Transition[] }
export interface VcdData { timescale: string; endTime: number; signals: Signal[] }

export function parseVcd(source: string): VcdData {
  const signals = new Map<string, Signal>();
  const scopes: string[] = [];
  let timescale = "ticks";
  let time = 0;
  let endTime = 0;
  let definitions = true;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (definitions) {
      const scale = line.match(/^\$timescale\s+(.+?)\s+\$end$/);
      if (scale) timescale = scale[1].replace(/\s+/g, "");
      const scope = line.match(/^\$scope\s+\w+\s+(\S+)\s+\$end$/);
      if (scope) scopes.push(scope[1]);
      if (line.startsWith("$upscope")) scopes.pop();
      const variable = line.match(/^\$var\s+\w+\s+(\d+)\s+(\S+)\s+(.+?)\s+\$end$/);
      if (variable && !signals.has(variable[2])) {
        signals.set(variable[2], {
          width: Number(variable[1]), id: variable[2],
          name: [...scopes, variable[3]].join("."), transitions: [],
        });
      }
      if (line.startsWith("$enddefinitions")) definitions = false;
      continue;
    }
    if (line.startsWith("#")) {
      time = Number(line.slice(1));
      endTime = Math.max(endTime, time);
      continue;
    }
    const vector = line.match(/^[br]([^\s]+)\s+(\S+)$/i);
    const scalar = line.match(/^([01xz])(.+)$/i);
    const id = vector?.[2] ?? scalar?.[2];
    const value = vector?.[1] ?? scalar?.[1];
    const signal = id ? signals.get(id) : undefined;
    if (signal && value !== undefined) signal.transitions.push({ time, value });
  }
  return { timescale, endTime: Math.max(1, endTime), signals: [...signals.values()] };
}

/** A signal's value at a time: its last change at or before it ("x" before the first). */
export function valueAt(signal: Signal, time: number): string {
  let value = "x";
  for (const transition of signal.transitions) { if (transition.time > time) break; value = transition.value; }
  return value;
}

/** Every time any signal changes, sorted, for stepping the cursor change by change. */
export function changeTimes(data: VcdData): number[] {
  return [...new Set(data.signals.flatMap(signal => signal.transitions.map(transition => transition.time)))].sort((a, b) => a - b);
}

export function busLabel(value: string): string {
  if (/^[01]+$/.test(value)) return `0x${Number.parseInt(value, 2).toString(16).toUpperCase()}`;
  return value.toUpperCase();
}
