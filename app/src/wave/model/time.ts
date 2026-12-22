/**
 * Timescale, exact time and time formatting (docs/WAVEFORM_V2.md 3.1 NAV-05, 5.3).
 *
 * Times in the digital model are timescale ticks held in a `Float64Array`. A tick count above 2^53 cannot be held
 * exactly, so the parser keeps its exact decimal text next to the nearest double (`DigitalModel.exact`); `timeText` and
 * `endTimeText` read both. `BigInt` is only ever called as a function, never written as a literal: the `safari13`
 * build target rejects the literal syntax.
 */
import type { DigitalModel, TimeScale, TimeUnit } from "./types";

export const TICKS: TimeScale = { count: 1, unit: "ticks" };

type SiUnit = Exclude<TimeUnit, "ticks">;
const UNIT_EXPONENT: Record<SiUnit, number> = { s: 0, ms: -3, us: -6, ns: -9, ps: -12, fs: -15 };
/** Largest unit first: the order `pickUnit` walks. */
export const SI_UNITS: readonly SiUnit[] = ["s", "ms", "us", "ns", "ps", "fs"];

/** `1ns`, `10 ps`, `100fs` (the text of a `$timescale` command with its tokens joined) or null. Any positive integer count. */
export function parseTimescale(text: string): TimeScale | null {
  const match = /^\s*(\d+)\s*(s|ms|us|ns|ps|fs)\s*$/i.exec(text);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count < 1) return null;
  return { count, unit: match[2]!.toLowerCase() as SiUnit };
}

/** `1ps`, or null for a file without a timescale (raw ticks). */
export function timescaleLabel(scale: TimeScale): string | null {
  return scale.unit === "ticks" ? null : `${scale.count}${scale.unit}`;
}

export function hasRealUnit(scale: TimeScale): boolean {
  return scale.unit !== "ticks";
}

/** Seconds per tick (NaN for raw ticks). */
export function secondsPerTick(scale: TimeScale): number {
  return scale.unit === "ticks" ? NaN : scale.count * Math.pow(10, UNIT_EXPONENT[scale.unit]);
}

export function ticksToSeconds(ticks: number, scale: TimeScale): number {
  return ticks * secondsPerTick(scale);
}

/** The unit in which `seconds` reads between 1 and 999 (NAV-05: one unit for the whole ruler); fs below that. */
export function pickUnit(seconds: number): SiUnit {
  const magnitude = Math.abs(seconds);
  if (!(magnitude > 0) || !Number.isFinite(magnitude)) return "ns";
  for (const unit of SI_UNITS) if (magnitude >= Math.pow(10, UNIT_EXPONENT[unit]) * (1 - 1e-12)) return unit;
  return "fs";
}

/** The value of `ticks` in `unit` (the unit must be an SI unit and the scale must have one). */
export function ticksInUnit(ticks: number, scale: TimeScale, unit: SiUnit): number {
  if (scale.unit === "ticks") return NaN;
  return ticks * scale.count * Math.pow(10, UNIT_EXPONENT[scale.unit] - UNIT_EXPONENT[unit]);
}

/** At most `significant` significant digits, no trailing zeros, never an exponent for the magnitudes a ruler shows. */
export function formatNumber(value: number, significant = 6): string {
  if (!Number.isFinite(value)) return Number.isNaN(value) ? "nan" : value < 0 ? "-inf" : "inf";
  if (value === 0) return "0";
  const rounded = Number(value.toPrecision(significant));
  const magnitude = Math.abs(rounded);
  if (magnitude >= 1e21 || magnitude < 1e-6) return rounded.toExponential(Math.max(0, significant - 1)).replace(/\.?0+e/, "e");
  return String(rounded);
}

export interface FormatTimeOptions {
  /** Force a unit (a ruler uses one for all labels). */
  unit?: SiUnit;
  /** Significant digits, default 6. */
  significant?: number;
}

/** The unit as the screen shows it, the same on the ruler and in every time text. Names in files keep `us`. */
const unitText = (unit: SiUnit): string => (unit === "us" ? "µs" : unit);

/** The digits that tell two places of a view apart that is `span` ticks wide: 6, and more late in a long wave. */
export function timeDigits(ticks: number, span: number): number {
  const needed = Math.ceil(Math.log10((Math.abs(ticks) * 1000) / span)) + 1;
  return Number.isFinite(needed) ? Math.min(15, Math.max(6, needed)) : 6;
}

/** `120 ns`, `2.66 µs`; raw ticks read `1200 ticks`. */
export function formatTime(ticks: number, scale: TimeScale, options: FormatTimeOptions = {}): string {
  const significant = options.significant ?? 6;
  if (scale.unit === "ticks") return `${formatNumber(ticks, significant)} ticks`;
  const unit = options.unit ?? pickUnit(ticksToSeconds(ticks, scale));
  return `${formatNumber(ticksInUnit(ticks, scale, unit), significant)} ${unitText(unit)}`;
}

/** A duration in seconds with the best SI unit: `10 ns`. */
export function formatSeconds(seconds: number, significant = 6): string {
  const unit = pickUnit(seconds);
  return `${formatNumber(seconds / Math.pow(10, UNIT_EXPONENT[unit]), significant)} ${unitText(unit)}`;
}

const FREQUENCY_STEPS: ReadonlyArray<[number, string]> = [[1e12, "THz"], [1e9, "GHz"], [1e6, "MHz"], [1e3, "kHz"], [1, "Hz"], [1e-3, "mHz"]];

/** `100 MHz`; non-finite or non-positive values read `-`. */
export function formatFrequency(hertz: number, significant = 6): string {
  if (!(hertz > 0) || !Number.isFinite(hertz)) return "-";
  for (const [scale, label] of FREQUENCY_STEPS) if (hertz >= scale * (1 - 1e-12)) return `${formatNumber(hertz / scale, significant)} ${label}`;
  return `${formatNumber(hertz * 1e3, significant)} mHz`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Exact time

/** The decimal text of a tick count held as a double (exact for integers: `BigInt(2 ** 64)` is `18446744073709551616`). */
export function tickText(ticks: number): string {
  if (Number.isSafeInteger(ticks)) return String(ticks);
  if (Number.isInteger(ticks)) return BigInt(ticks).toString();
  return String(ticks);
}

/** Exact decimal text of the timestamp at index `index` of `model.times`. */
export function timeText(model: Pick<DigitalModel, "times" | "exact">, index: number): string {
  return model.exact?.times.get(index) ?? tickText(model.times[index]!);
}

/** Exact decimal text of the model's end time. */
export function endTimeText(model: Pick<DigitalModel, "endTime" | "exact">): string {
  return model.exact?.end ?? tickText(model.endTime);
}

/** A decimal time text (`WaveTime.value`, a saved cursor) as a `BigInt`, or null when it is not a non-negative integer. */
export function parseTimeText(text: string): bigint | null {
  return /^\d{1,40}$/.test(text) ? BigInt(text) : null;
}

/** The nearest double of a decimal time text (what the view math uses); NaN when the text is not a number. */
export function timeFromText(text: string): number {
  return /^\d{1,40}$/.test(text) ? Number(text) : NaN;
}

const nudgeBuffer = new Float64Array(1);
const nudgeWords = new Uint32Array(nudgeBuffer.buffer);
const LITTLE_ENDIAN = (() => { nudgeBuffer[0] = 1; return nudgeWords[1] === 0x3ff00000; })();

/** The next double above `value` (positive finite values). Used to keep `times` strictly increasing above 2^53. */
export function nextDouble(value: number): number {
  if (!LITTLE_ENDIAN) return value * (1 + Number.EPSILON);
  nudgeBuffer[0] = value;
  if (++nudgeWords[0] === 0) ++nudgeWords[1];
  return nudgeBuffer[0]!;
}
