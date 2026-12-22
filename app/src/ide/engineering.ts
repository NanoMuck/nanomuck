// Engineering numbers: SPICE values as ngspice reads them, and readable values with SI prefixes.
import { withPoint } from "../ui/numberText";

const SPICE_SCALE: Record<string, number> = {
  t: 1e12, g: 1e9, meg: 1e6, k: 1e3, mil: 25.4e-6, m: 1e-3, u: 1e-6, "µ": 1e-6, n: 1e-9, p: 1e-12, f: 1e-15,
};

/** A SPICE number as ngspice reads it: "10m" = 0.01, "1meg" = 1e6, "50us" = 50e-6 (letters after
 * the scale factor, such as the unit, are ignored, as ngspice does). Null when it is not a number.
 * Note: "M" means milli, not mega, in SPICE. A decimal comma is read as a point (see ui/numberText). */
export function parseSpiceNumber(text: string): number | null {
  const match = spiceParts(text);
  if (!match) return null;
  const value = Number(match[1] + match[2]) * (match[3] ? SPICE_SCALE[match[3].toLowerCase()] : 1);
  return Number.isFinite(value) ? value : null;
}
/** Digits, exponent and scale of a SPICE number. */
const spiceParts = (text: string) => /^\s*([+-]?(?:\d+\.?\d*|\.\d+))((?:e[+-]?\d+)?)(meg|mil|[tgkmuµnpf])?([a-zµ]*)\s*$/i.exec(withPoint(text).text?.replaceAll("−", "-") ?? "");

/** Why a text cannot be saved as a SPICE number; null when it can (see spiceText). */
export function spiceProblem(text: string): string | null {
  const written = text.trim(), said = withPoint(written).problem;
  if (said) return said;
  const match = spiceParts(written);
  if (!match) {
    const joined = written.replace(/\s+/g, "");
    return `"${written}" is not a SPICE number. ${joined !== written && spiceParts(joined) ? `Write it without the space: ${joined}.` : "Write 10m, 50u, 1meg or 2e-9."}`;
  }
  if (match[3]?.toLowerCase() === "mil") return `"${written}" is a length in mil. Write the length in metres, for example 25.4u.`;
  return Math.abs(Number(match[2].slice(1))) > 99 ? `"${written}" is too large or too small for a simulation.` : null;
}

const SCALE_OF: Record<number, string> = { [-15]: "f", [-12]: "p", [-9]: "n", [-6]: "u", [-3]: "m", 0: "", 3: "k", 6: "meg", 9: "g", 12: "t" };
/** The same number in the one form that the project file and every reader of it take: "1e5" -> "100000", "20kHz" -> "20k",
 * "2e-9" -> "2n". Worked out on the digits, so nothing is rounded. Null when spiceProblem has something to say. */
export function spiceText(text: string): string | null {
  if (spiceProblem(text) !== null) return null;
  const [, digits, power, typed = ""] = spiceParts(text)!;
  let shift = Number(power.slice(1)), scale = typed.toLowerCase().replace("µ", "u");
  // 1e-7 is 100n: a small number gets the scale below it. A large one with no scale of its own is written out.
  const below = 3 * Math.floor(shift / 3);
  if (!scale && (shift < 0 || shift === below) && SCALE_OF[below]) [scale, shift] = [SCALE_OF[below], shift - below];
  let [whole, part = ""] = digits.replace(/^[+-]/, "").split(".");
  if (shift > 0) [whole, part] = [whole + part.slice(0, shift).padEnd(shift, "0"), part.slice(shift)];
  if (shift < 0) [whole, part] = [whole.slice(0, shift), whole.slice(shift).padStart(-shift, "0") + part];
  if (power) [whole, part] = [whole.replace(/^0+(?=\d)/, ""), part.replace(/0+$/, "")];
  return `${digits.startsWith("-") ? "-" : ""}${whole || "0"}${part && `.${part}`}${scale}`;
}

const PREFIXES: [number, string][] = [[1e12, "T"], [1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"], [1e-15, "f"]];

/** A value with an SI prefix and unit, e.g. 3e-4 s -> "300 µs", 1800 Hz -> "1.8 kHz". */
export function formatEngineering(value: number, unit = "", digits = 3): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return `0${unit ? ` ${unit}` : ""}`;
  const magnitude = Math.abs(value);
  const [scale, prefix] = PREFIXES.find(([factor]) => magnitude >= factor * 0.9995) ?? PREFIXES[PREFIXES.length - 1];
  const scaled = Number((value / scale).toPrecision(digits));
  return `${scaled}${unit || prefix ? " " : ""}${prefix}${unit}`;
}

/** Seconds per tick of a VCD timescale such as "1ps", "10ns" or "1 us"; null when unknown. */
export function timescaleSeconds(timescale: string): number | null {
  const match = /^\s*(\d+)\s*(s|ms|us|ns|ps|fs)\s*$/i.exec(timescale);
  if (!match) return null;
  const unit = { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15 }[match[2].toLowerCase() as "s"];
  return Number(match[1]) * unit;
}

/** The longest dotted prefix all names share ("TOP.counter_tb."), so rows can show short names. */
export function commonScope(names: string[]): string {
  if (names.length < 2) return "";
  const split = names.map(name => name.split("."));
  const shared: string[] = [];
  for (let index = 0; index < Math.min(...split.map(parts => parts.length - 1)); index++) {
    const part = split[0][index];
    if (split.every(parts => parts[index] === part)) shared.push(part); else break;
  }
  return shared.length ? `${shared.join(".")}.` : "";
}
