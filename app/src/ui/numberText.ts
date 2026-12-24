// Reading a number that a person typed: with a point or a comma, never by guessing. daemon/nanomuckd reads numbers by the
// same rule and says the same sentences; tests/number-text-cases.json holds both to it.

export interface NumberRule {
  min?: number; max?: number; above?: number; below?: number; whole?: boolean; unit?: string;
  /** A clock, in the unit of the field: it may also be written with another unit, as a time or as a frequency (see clockText). */
  clock?: boolean;
}
/** `said`: what was made of a clock in another unit, "25 MHz = 40 ns". The field shows it. */
export type Read = { value: number; problem?: undefined; said?: string } | { value?: undefined; problem: string; said?: undefined };

/**
 * The comma rule alone: "10,5u" -> "10.5u". For readers that allow letters after the number (SPICE).
 * One comma with exactly three digits after it can also be a thousands separator ("1,000"), so it is refused, except behind
 * a lone 0 or nothing: nobody writes 265 as "0,265".
 */
export function withPoint(text: string): { text: string; problem?: undefined } | { text?: undefined; problem: string } {
  const lead = /^\s*[+\-−]?[\d.,]*/.exec(text)![0];
  if (!lead.includes(",")) return { text };
  const written = text.trim(), number = lead.trim(), rest = text.slice(lead.length).trimEnd();
  if (number.split(",").length > 2 || number.includes(".")) return { problem: `"${written}" has more than one separator. Write it with one decimal point and no commas.` };
  const [whole, decimals] = number.split(",");
  if (decimals.length === 3 && !/^[+\-−]?0?$/.test(whole)) {
    // Made from the text and not from the number, so that every language writes the same two readings.
    const [small, large] = [`${whole}.${decimals}`.replace(/\.?0+$/, ""), whole + decimals];
    return { problem: `"${written}" can mean ${small}${rest} or ${large}${rest}. Write it with a decimal point, or without the comma.` };
  }
  return { text: text.replace(",", ".") };
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
/** 10^18 and 5*10^17, as they stand in papers and data sheets. */
const POWER = /^([+-]?)(?:(\d+\.?\d*|\.\d+)\s*[*x×·]\s*)?10\^([+-]?\d+)$/i;

/** The number that stands in `text`, or the sentence that says why it cannot be read. */
export function plainNumber(text: string): Read {
  const written = text.trim();
  if (!written) return { problem: "Enter a number." };
  const read = withPoint(written);
  if (read.problem !== undefined) return { problem: read.problem };
  const plain = read.text.replaceAll("−", "-");
  const power = POWER.exec(plain);
  const number = power ? `${power[1]}${power[2] ?? 1}e${power[3]}` : plain;
  if (!NUMBER.test(number)) return { problem: `"${written}" is not a number. Write a number such as 10.5.` };
  const value = Number(number);
  return Number.isFinite(value) ? { value: value === 0 ? 0 : value } : { problem: `"${written}" is too large for the computer to handle.` };
}

const inside = (value: number, { min, max, above, below }: NumberRule): boolean =>
  (min === undefined || value >= min) && (max === undefined || value <= max) && (above === undefined || value > above) && (below === undefined || value < below);

/** The range in words, "" when there is none. */
export function limits({ min, max, above, below, unit }: NumberRule): string {
  const end = unit ? ` ${unit}.` : ".";
  if (min !== undefined && max !== undefined) return `Between ${min} and ${max}${end}`;
  const low = min !== undefined ? `at least ${min}` : above !== undefined ? `more than ${above}` : "";
  const high = max !== undefined ? `at most ${max}` : below !== undefined ? `less than ${below}` : "";
  const range = [low, high].filter(Boolean).join(" and ");
  return range && `${range[0].toUpperCase()}${range.slice(1)}${end}`;
}

/** The units that a clock is written in: a time counted in ns, a frequency counted in Hz. */
const CLOCK_UNITS: Readonly<Record<string, { name: string; kind: "time" | "rate"; size: number }>> = Object.fromEntries([
  ["s", "time", 1e9], ["ms", "time", 1e6], ["us", "time", 1e3], ["ns", "time", 1], ["ps", "time", 1e-3], ["Hz", "rate", 1], ["kHz", "rate", 1e3], ["MHz", "rate", 1e6], ["GHz", "rate", 1e9],
].map(([name, kind, size]) => [String(name).toLowerCase(), { name, kind, size }])) as never;
const WITH_LETTERS = /^(.*?)\s*([a-zµμ]+)$/i;
const unitKey = (letters: string) => letters.toLowerCase().replace(/[µμ]/g, "u"); // both signs that a keyboard gives for micro

/** A clock with its unit, "25 MHz" or "0,04 us", as a number in the unit of the field. A number alone does not come here. */
function clockText(text: string, unit: string): Read {
  const written = text.trim(), [, digits, letters] = WITH_LETTERS.exec(written) ?? [], from = CLOCK_UNITS[unitKey(letters ?? "")], to = CLOCK_UNITS[unit.toLowerCase()];
  const wrong = { problem: `"${written}" is not a clock. Write a time such as 40 ns, or a frequency such as 25 MHz.` };
  if (!from || !to || !digits) return wrong;
  const number = plainNumber(digits);
  if (number.problem !== undefined) return withPoint(digits).problem === undefined ? wrong : number;
  if (from === to) return number;
  const same = from.kind === to.kind, value = Number(((same ? number.value * from.size : 1e9 / (number.value * from.size)) / to.size).toPrecision(same ? 12 : 6));
  return Number.isFinite(value) ? { value, said: `${number.value} ${from.name} = ${value} ${to.name}` } : wrong;
}

/** plainNumber and the limits of the field. */
export function readNumber(text: string, rule: NumberRule): Read {
  const plain = plainNumber(text), read = plain.problem !== undefined && rule.clock && rule.unit && /[a-zµμ]/i.test(text) ? clockText(text, rule.unit) : plain;
  if (read.problem !== undefined) {
    if (rule.clock) return read;
    const bare = text.replace(/\s*[^\d\s.,]+\s*$/, "");
    if (!rule.unit || bare === text || unfinished(text) || plainNumber(bare).problem !== undefined) return read;
    return { problem: `"${text.trim()}" is not a number. Write only the number, the unit is ${rule.unit}.` };
  }
  if (rule.whole && !Number.isInteger(read.value)) {
    const example = [4, rule.min, rule.max].find(value => value !== undefined && inside(value, rule));
    return { problem: `Write a whole number${example === undefined ? "" : `, for example ${example}`}.` };
  }
  return inside(read.value, rule) ? read : { problem: limits(rule) };
}

function halfUnit(text: string): boolean {
  const [, digits, letters] = WITH_LETTERS.exec(text.trim()) ?? [], typed = unitKey(letters ?? "");
  return Boolean(digits) && plainNumber(digits!).problem === undefined && !CLOCK_UNITS[typed] && Object.keys(CLOCK_UNITS).some(unit => unit.startsWith(typed));
}

/** How a number stands in a field. */
export const numberText = (value: number | null | undefined): string => value == null || Number.isNaN(value) ? "" : String(value);

/** Nothing yet, or the beginning of a number that needs another key ("-", "10,", "1e", "5*10^"), or of the unit of a clock ("25 M"): too early to say that it is wrong. */
export const unfinished = (text: string, clock = false): boolean => clock && halfUnit(text) || /^\s*[+\-−]?(?:[\d.,]*[.,]|[\d.,]*\d\s*(?:e[+\-−]?|\^[+\-−]?|[*x×·]\s*(?:1|10|10\^[+\-−]?)?))?\s*$/i.test(text);
