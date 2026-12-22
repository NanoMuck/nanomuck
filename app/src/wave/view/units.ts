/**
 * SI formatting of analog values and axis labels (docs/WAVEFORM_V2.md AXS-06, NAV-05): `500 mV`, `10 µs`, `1.8 nA`.
 * At most 6 significant digits, an SI prefix chosen so the number reads between 1 and 999, and no prefix for units that
 * take none (degrees, dB, ratios, unitless values) or that never take a multiple (`s` stays seconds above 1).
 */
import { formatNumber } from "../model/time";

export interface Prefix {
  /** The value of one prefixed unit in base units: 1e-3 for `m`. */
  scale: number;
  symbol: string;
}

const TABLE: ReadonlyArray<readonly [exponent: number, symbol: string]> = [
  [12, "T"], [9, "G"], [6, "M"], [3, "k"], [0, ""], [-3, "m"], [-6, "µ"], [-9, "n"], [-12, "p"], [-15, "f"],
];

/** Units that take no prefix: angles, ratios, dB in every flavour and the unitless lane. */
function prefixless(unit: string): boolean {
  return unit === "" || unit === "deg" || unit === "°" || unit === "ratio" || unit.startsWith("dB");
}

/** The largest exponent a unit takes: seconds read 1500 s, not 1.5 ks. */
function maxExponent(unit: string): number {
  return unit === "s" ? 0 : 12;
}

const NONE: Prefix = { scale: 1, symbol: "" };

/** The prefix in which `value` reads between 1 and 999 (after rounding to `significant` digits); none for zero and non-finite. */
export function siPrefix(value: number, unit = "", significant = 6): Prefix {
  if (prefixless(unit) || !Number.isFinite(value) || value === 0) return NONE;
  const magnitude = Number(Math.abs(value).toPrecision(significant));
  let exponent = Math.floor(Math.log10(magnitude) / 3) * 3;
  if (magnitude / Math.pow(10, exponent) >= 1000 * (1 - 1e-12)) exponent += 3;
  else if (magnitude / Math.pow(10, exponent) < 1 - 1e-12) exponent -= 3;
  exponent = Math.max(-15, Math.min(maxExponent(unit), exponent));
  const row = TABLE.find((entry) => entry[0] === exponent)!;
  return { scale: Math.pow(10, row[0]), symbol: row[1] };
}

/** `value` in `prefix` and `unit`: `1.8 nA`. A prefixless unit keeps its own spacing: `45 deg`, `-3.01 dB`. */
export function formatWithPrefix(value: number, prefix: Prefix, unit: string, significant = 6): string {
  const text = formatNumber(value / prefix.scale, significant);
  const label = `${prefix.symbol}${unit}`;
  return label === "" ? text : `${text} ${label}`;
}

/** `500 mV`, `10 µs`, `1.8 nA`, `-2.5 mA`, `1.5 kHz`, `0 V`: at most 6 significant digits, the prefix of the value itself. */
export function formatSI(value: number, unit = "", significant = 6): string {
  return formatWithPrefix(value, siPrefix(value, unit, significant), unit, significant);
}

/**
 * The one prefix of a whole ruler (NAV-05): the largest prefix in which no non-zero label reads below 1, so a ruler
 * never shows `0.2` where `200 ns` fits and never `123100 ns` where `123.1 µs` fits.
 */
export function rulerPrefix(values: readonly number[], unit = "", significant = 6): Prefix {
  if (prefixless(unit)) return NONE;
  let smallest = Infinity;
  for (const value of values) {
    const magnitude = Math.abs(value);
    if (magnitude > 0 && Number.isFinite(magnitude) && magnitude < smallest) smallest = magnitude;
  }
  return Number.isFinite(smallest) ? siPrefix(smallest, unit, significant) : NONE;
}
