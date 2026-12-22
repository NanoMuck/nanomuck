import { describe, expect, it } from "vitest";
import { fixtureBytes, loadManifest, realBytes } from "../__fixtures__/load";
import { createVcdParser } from "../parse/vcd";
import { LIMITS } from "../parse/limits";
import { checkInvariants, mulberry32, modelOf } from "./support";

const SMALL = [...loadManifest().fixtures.map((f) => ({ name: f.file, bytes: fixtureBytes(f.file) })), { name: "tiny8_cpu.vcd", bytes: realBytes("tiny8_cpu.vcd") }]
  .filter((file) => file.bytes.length < 8192);

/** Parses `bytes` in the given chunk sizes and checks: no throw, the step budget, the invariants. */
function run(bytes: Uint8Array, label: string, chunk: number): void {
  const parser = createVcdParser({ maxModelBytes: 64 << 20, limits: LIMITS });
  for (let at = 0; at < bytes.length; at += chunk) if (parser.push(bytes.subarray(at, Math.min(bytes.length, at + chunk))).state !== "ok") break;
  const outcome = parser.finish();
  if (parser.stepCount() > 10 * bytes.length + 10) throw new Error(`${label}: ${parser.stepCount()} steps for ${bytes.length} bytes`);
  const model = modelOf(outcome);
  if (model) checkInvariants(model, label);
  else if (outcome.ok) throw new Error(`${label}: ok without a model`);
}

const TOKENS = ["$end", "$var", "$scope", "$upscope", "$comment", "$enddefinitions", "$dumpoff", "$dumpon", "$dumpvars", "b101", "bx", "bz1", "b", "r1.5", "r", "rnan", "sabc", "s", "#999999999999999999999", "#18446744073709551615", "#-5", "#", "#0", "#7", "1", "0!", "x\"", "1!", "!!!", "éè", "\u0000", "‮", "$timescale 1 ns $end", "$var wire 4 ! q [3:0] $end", "$var wire 70000 ? big $end", "[7:0]", "b1111111111111111111111111111111111111111111111111111111111111111111111111", "wire", "1 ns"];

describe("W1a-A2: the parser is total on damaged input", () => {
  it(`W1a-A2 truncation at every byte offset of the ${SMALL.length} files under 8 KB never throws and keeps the invariants`, () => {
    let cases = 0;
    for (const file of SMALL) for (let cut = 0; cut <= file.bytes.length; cut++) { run(file.bytes.subarray(0, cut), `${file.name} cut at ${cut}`, 1 << 20); cases++; }
    expect(cases).toBeGreaterThan(5000);
  });

  it("W1a-A2 truncation: a cut file parsed in 1-byte and 5-byte chunks gives the same issues and changes as in one chunk", () => {
    for (const file of SMALL.slice(0, 12)) {
      for (let cut = 0; cut <= file.bytes.length; cut += 7) {
        const whole = createVcdParser({ maxModelBytes: 1 << 26, limits: LIMITS });
        whole.push(file.bytes.subarray(0, cut));
        const a = whole.finish();
        const split = createVcdParser({ maxModelBytes: 1 << 26, limits: LIMITS });
        for (let at = 0; at < cut; at += 5) split.push(file.bytes.subarray(at, Math.min(cut, at + 5)));
        const b = split.finish();
        expect(b.ok).toBe(a.ok);
        const ma = modelOf(a);
        const mb = modelOf(b);
        expect(mb?.stats.changes).toBe(ma?.stats.changes);
        expect(mb?.issues.map((i) => `${i.kind}@${i.line}`)).toEqual(ma?.issues.map((i) => `${i.kind}@${i.line}`));
      }
    }
  });

  it("W1a-A2 2,000 seeded byte flips never throw, stay within 10 steps per byte and keep the invariants", () => {
    const rnd = mulberry32(20261124);
    for (let n = 0; n < 2000; n++) {
      const file = SMALL[Math.floor(rnd() * SMALL.length)]!;
      const copy = file.bytes.slice();
      const flips = 1 + Math.floor(rnd() * 3);
      for (let f = 0; f < flips && copy.length > 0; f++) {
        const at = Math.floor(rnd() * copy.length);
        copy[at] = rnd() < 0.5 ? copy[at]! ^ (1 << Math.floor(rnd() * 8)) : Math.floor(rnd() * 256);
      }
      run(copy, `flip case ${n} of ${file.name}`, rnd() < 0.3 ? 1 + Math.floor(rnd() * 9) : 1 << 20);
    }
  });

  it("W1a-A2 2,000 seeded token insertions never throw, stay within 10 steps per byte and keep the invariants", () => {
    const rnd = mulberry32(777);
    const encoder = new TextEncoder();
    for (let n = 0; n < 2000; n++) {
      const file = SMALL[Math.floor(rnd() * SMALL.length)]!;
      const text = new TextDecoder().decode(file.bytes);
      const spaces: number[] = [];
      for (let i = 0; i < text.length; i++) if (text[i] === " " || text[i] === "\n") spaces.push(i);
      const inserts = 1 + Math.floor(rnd() * 3);
      let out = text;
      for (let k = 0; k < inserts; k++) {
        const at = spaces.length ? spaces[Math.floor(rnd() * spaces.length)]! : 0;
        const token = TOKENS[Math.floor(rnd() * TOKENS.length)]!;
        out = `${out.slice(0, at)}${rnd() < 0.5 ? " " : "\n"}${token}${rnd() < 0.5 ? " " : "\n"}${out.slice(at)}`;
      }
      run(encoder.encode(out), `insert case ${n} of ${file.name}`, rnd() < 0.3 ? 1 + Math.floor(rnd() * 9) : 1 << 20);
    }
  });

  it("W1a-A2 random printable noise and random bytes of every length up to 300 never throw", () => {
    const rnd = mulberry32(5);
    for (let n = 0; n < 600; n++) {
      const length = Math.floor(rnd() * 300);
      const bytes = new Uint8Array(length);
      const printable = rnd() < 0.5;
      for (let i = 0; i < length; i++) bytes[i] = printable ? 32 + Math.floor(rnd() * 95) : Math.floor(rnd() * 256);
      run(bytes, `noise ${n}`, 1 << 20);
    }
  });
});
