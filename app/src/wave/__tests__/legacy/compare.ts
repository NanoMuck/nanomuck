/**
 * Does the legacy oracle reproduce a fixture's ground truth? The TypeScript twin of `legacyAgreement` in
 * scripts/wave/gen-legacy.mjs (which writes `legacyAgrees` into the manifest); legacy.test.ts proves the two agree on
 * every fixture. Later milestones use `legacyAgreement` to compare the new parser with the oracle only where the
 * manifest says the oracle is right.
 */
import type { Expect } from "../../__fixtures__/load";
import { busLabel, parseVcd } from "./legacyVcd";

const pad = (bits: string, width: number) => {
  const fill = bits[0] === "x" ? "x" : bits[0] === "z" ? "z" : "0";
  return bits.length >= width ? bits.slice(bits.length - width) : fill.repeat(width - bits.length) + bits;
};

export interface LegacyAgreement {
  agrees: boolean;
  /** Everything wrong except the cosmetic range in the name, sorted. */
  differences: string[];
  /** `range-in-name` when the legacy name carries the range text (`count [3:0]` for `count`). */
  cosmetic: string[];
}

export function legacyAgreement(text: string, expect: Expect): LegacyAgreement {
  const reasons = new Set<string>();
  let data: ReturnType<typeof parseVcd> | null = null;
  try { data = parseVcd(text); } catch { reasons.add("crash"); }
  if (data) {
    if (expect.timescale !== undefined && (expect.timescale ?? "ticks") !== data.timescale) {
      reasons.add(`timescale ${data.timescale} (want ${expect.timescale ?? "none"})`);
    }
    const byName = new Map(data.signals.map((signal) => [signal.name, signal]));
    for (const wanted of expect.signals) {
      const path = wanted.s ? `${wanted.s}.${wanted.n}` : wanted.n;
      let found = byName.get(path);
      if (!found && wanted.r !== undefined) {
        found = byName.get(`${path} [${wanted.r}]`);
        if (found) reasons.add("name-includes-range-text");
      }
      if (!found) { reasons.add("signal-missing(alias/regex)"); continue; }
      const want = expect.changes[path] ?? [];
      const isReal = wanted.t.includes("real");
      if (isReal) reasons.add("real-treated-as-bit-string");
      if (wanted.t === "string" || wanted.t === "event") {
        if (want.length && !found.transitions.length) reasons.add(`${wanted.t}-dropped`);
        continue;
      }
      const got = found.transitions.map((change) => [
        String(change.time), isReal ? change.value : wanted.w > 1 ? pad(change.value.toLowerCase(), wanted.w) : change.value.toLowerCase(),
      ]);
      if (got.length !== want.length) reasons.add(got.length < want.length ? "changes-missing" : "changes-extra");
      else {
        for (let i = 0; i < want.length; i++) {
          if (got[i]![0] !== want[i]![0]) { reasons.add(Number(want[i]![0]) > 2 ** 53 ? "time-precision>2^53" : "wrong-time"); break; }
          if (got[i]![1] !== want[i]![1]) {
            if (isReal && Number(got[i]![1]) === Number(want[i]![1])) continue;
            reasons.add(/[uwlh-]/.test(want[i]![1]) ? "ext-states-dropped/changed" : "wrong-value");
            break;
          }
        }
      }
      const hex = expect.hex?.[path];
      const first = found.transitions[0];
      if (hex && first && busLabel(first.value).toLowerCase().replace("0x", "") !== hex[0]) reasons.add("wrong-hex(>53 bits)");
    }
    if (expect.endTime && expect.endTime.length < 16 && Number(expect.endTime) > 0 && data.endTime !== Number(expect.endTime)) {
      reasons.add(`endTime ${data.endTime} (want ${expect.endTime})`);
    }
  }
  const cosmetic = reasons.has("name-includes-range-text") ? ["range-in-name"] : [];
  reasons.delete("name-includes-range-text");
  const differences = [...reasons].sort();
  return { agrees: differences.length === 0, differences, cosmetic };
}
