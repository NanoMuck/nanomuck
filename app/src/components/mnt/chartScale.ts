/** The scales of the curves in the lab window: round marks on both axes, written so that no two of them look alike. */

/** The round step (1, 2 or 5 times a power of ten) that puts at most `count` + 1 marks into a span. */
export function roundStep(span: number, count = 5): number {
  const raw = span / count, ten = 10 ** Math.floor(Math.log10(raw));
  return Number(([1, 2, 5, 10].find(factor => factor * ten >= raw * (1 - 1e-9))! * ten).toPrecision(1));
}
/** Two ends that only the rounding of the computer tells apart are one value. */
export const flat = (min: number, max: number) => !(max - min > 1e-12 * Math.max(Math.abs(min), Math.abs(max)));

const place = (value: number) => Math.floor(Math.log10(Math.abs(value)) + 1e-9);
const plain = (text: string, value: number) => value !== 0 && (Math.abs(value) >= 1e6 || Math.abs(value) < 1e-3) ? text.replace(/(\.\d*?)0+e/, "$1e").replace(".e", "e").replace("e+", "e") : text;
/** A mark, with as many decimals as the step needs: 531.80, 531.85. */
export function markText(value: number, step: number): string {
  if (Math.abs(value) < step / 1000) return "0";
  return Math.abs(value) >= 1e6 || Math.abs(value) < 1e-3 ? plain(value.toExponential(Math.min(14, Math.max(0, place(value) - place(step)))), value) : value.toFixed(Math.min(14, Math.max(0, -place(step))));
}
/** A value of the curve, as fine as a hundredth of the step. */
export function valueText(value: number, step: number): string {
  if (Math.abs(value) < step / 1000) return "0";
  const digits = Math.min(15, Math.max(1, place(value) - place(step) + 3)), rounded = Number(value.toPrecision(digits));
  return plain(Math.abs(rounded) >= 1e6 || Math.abs(rounded) < 1e-3 ? rounded.toExponential() : String(rounded), rounded);
}

export interface Marks { step: number; at: { value: number; text: string }[] }
/** The round values between two ends. */
export function marks(min: number, max: number, count = 5): Marks {
  if (flat(min, max)) return { step: Math.abs(min) / 100 || 1, at: [{ value: min, text: valueText(min, Math.abs(min) / 100 || 1) }] };
  const step = roundStep(max - min, count), at: Marks["at"] = [];
  for (let i = Math.ceil(min / step - 1e-6); i <= max / step + 1e-6; i += 1) { const value = Number((i * step).toPrecision(15)); at.push({ value, text: markText(value, step) }); }
  return { step, at };
}
/** The same for a logarithmic axis: powers of ten, and 2 and 5 between them when there are few. */
export function logMarks(min: number, max: number, count = 5): Marks["at"] {
  const from = Math.ceil(Math.log10(min) - 1e-9), to = Math.floor(Math.log10(max) + 1e-9), every = Math.max(1, Math.ceil((to - from) / count));
  const tens = Array.from({ length: Math.max(0, Math.floor((to - from) / every) + 1) }, (_, i) => 10 ** (from + i * every));
  const all = tens.length > 2 ? tens : Array.from({ length: to - from + 3 }, (_, i) => from - 1 + i).flatMap(power => [1, 2, 5].map(factor => factor * 10 ** power)).filter(value => value >= min * (1 - 1e-9) && value <= max * (1 + 1e-9));
  return all.length > 1 ? all.map(value => ({ value, text: valueText(value, value) })) : marks(min, max, count).at;
}
/** An axis of percent begins at 0 and ends at a round number, so that a good result looks small. */
export function percentTop(max: number): number {
  const top = Math.max(max, 1e-6), step = roundStep(top);
  return Number((Math.ceil(top / step - 1e-6) * step).toPrecision(12));
}
