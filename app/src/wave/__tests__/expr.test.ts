import { describe, expect, it } from "vitest";
import { compileExpr, MAX_EXPR_LENGTH, type ExprSeries } from "../query/expr";
import { mulberry32 } from "./support";
import { sample, uniform } from "./analog-support";

// W1b-A7: the expression parser and evaluator (MTH-01, MTH-02).

// Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the test itself runs in Node.
// @ts-ignore
const { readFileSync } = await import("node:fs");
// @ts-ignore
const { fileURLToPath } = await import("node:url");

const x = uniform(101, 0, 1e-3);
const W = 2 * Math.PI * 1000;
const series: Record<string, ExprSeries> = {
  "v(a)": { x, y: sample(x, (t) => 1 + 1000 * t), unit: "V", xUnit: "s" },
  "v(b)": { x, y: sample(x, () => 2), unit: "V", xUnit: "s" },
  "i(c)": { x, y: sample(x, (t) => 0.5 + t), unit: "A", xUnit: "s" },
  "v(outp)": { x, y: sample(x, (t) => Math.sin(W * t + 0.2)), unit: "V", xUnit: "s" },
  "v(outn)": { x, y: sample(x, (t) => Math.sin(W * t + 0.2 + 2)), unit: "V", xUnit: "s" },
  "mag(v(out))": { x, y: sample(x, () => 3), unit: "V", xUnit: "Hz" },
};
const names = Object.keys(series);
const resolve = (name: string) => series[name];

function run(text: string, known: readonly string[] = names, lookup: (name: string) => ExprSeries | undefined = resolve) {
  const compiled = compileExpr(text, known);
  if (!compiled.ok) throw new Error(`${text}: ${compiled.error.code} at ${compiled.error.position}`);
  const result = compiled.expr.evaluate(lookup);
  if (!result.ok) throw new Error(`${text}: ${result.reason}`);
  return result;
}

const a = (i: number) => series["v(a)"]!.y[i]!;

describe("W1b-A7 grammar and precedence", () => {
  const table: [text: string, want: (i: number) => number][] = [
    ["v(a) + v(b) * 3", (i) => a(i) + 6],
    ["(v(a) + v(b)) * 3", (i) => 3 * (a(i) + 2)],
    ["-v(a)^2", (i) => -(a(i) ** 2)],
    ["v(b) * 2^3^2", () => 2 * 512],
    ["v(a) / v(b) / 2", (i) => a(i) / 4],
    ["v(a) - v(b) - 1", (i) => a(i) - 3],
    ["v(b)^-1", () => 0.5],
    ["v(b)^2^-1", () => 2 ** 0.5 ** 1 * 0 + 2 ** (2 ** -1)],
    ["1k * v(b)", () => 2000],
    ["5m + v(b)", () => 2.005],
    ["3meg * v(b)", () => 6e6],
    ["1e-3 * v(b)", () => 0.002],
    ["v(b) * 4.7K", () => 9400],
    ["v(b) * 2u", () => 4e-6],
    ["v(b) * 1.5e3", () => 3000],
    ["--v(b)", () => 2],
    ["+v(b)", () => 2],
    ["2 * v(b) ^ 2", () => 8],
    ["V(A) + v(B)", (i) => a(i) + 2],
    ["  v(a)\t+  v(b)  ", (i) => a(i) + 2],
    ["abs(-v(b))", () => 2],
    ["sqrt(v(b) * v(b))", () => 2],
    ["log10(v(b) * 50)", () => 2],
    ["db(v(b))", () => 20 * Math.log10(2)],
    ["db(v(a) / v(b))", (i) => 20 * Math.log10(a(i) / 2)],
    ["deriv(v(a))", () => 1000],
    ["integ(v(b))", (i) => 2 * x[i]!],
    ["abs(v(a) - 3) * 2 + -v(b) / 4", (i) => Math.abs(a(i) - 3) * 2 - 0.5],
  ];
  for (const [text, want] of table) {
    it(`W1b-A7: ${JSON.stringify(text)} evaluates like the arithmetic it reads as`, () => {
      const r = run(text);
      expect(r.y.length).toBe(101);
      for (let i = 0; i < 101; i++) expect(r.y[i]!, `${text} at ${i}`).toBeCloseTo(want(i), 9);
    });
  }

  it("W1b-A7: v(a) and the names it uses are listed once, in first-use order", () => {
    const c = compileExpr("v(a) * v(a) + i(c) - v(a)", names);
    expect(c.ok && c.expr.names).toEqual(["v(a)", "i(c)"]);
  });

  it("W1b-A7: names match longest first and ignore case; dots, brackets and commas need no escaping; a trace called db(...) is a trace", () => {
    const custom: Record<string, ExprSeries> = {
      "v(out)": { x, y: sample(x, () => 1), unit: "V", xUnit: "s" },
      "v(out2)": { x, y: sample(x, () => 10), unit: "V", xUnit: "s" },
      "v(xchip.ua[0].t1)": { x, y: sample(x, () => 100), unit: "V", xUnit: "s" },
      "v(a,b)": { x, y: sample(x, () => 1000), unit: "V", xUnit: "s" },
      out: { x, y: sample(x, () => 5), unit: "", xUnit: "s" },
      outx: { x, y: sample(x, () => 7), unit: "", xUnit: "s" },
      "db(v(out))": { x, y: sample(x, () => -3), unit: "dB", xUnit: "s" },
    };
    const known = Object.keys(custom);
    const pick = (text: string) => run(text, known, (n) => custom[n]).y[0];
    expect(pick("v(out2) - v(out)")).toBe(9);
    expect(pick("V(OUT2)")).toBe(10);
    expect(pick("v(xchip.ua[0].t1) + v(a,b)")).toBe(1100);
    expect(pick("outx * 2")).toBe(14);
    expect(pick("out * 2")).toBe(10);
    expect(pick("db(v(out))")).toBe(-3);
    expect(pick("db(v(out) * 10)")).toBeCloseTo(20, 9);
  });
});

describe("W1b-A7 errors name the character position", () => {
  const table: [text: string, code: string, position: number][] = [
    ["", "empty", 0], ["   ", "empty", 0],
    ["v(a) + * v(b)", "unexpected-token", 7],
    ["(v(a) + v(b)", "unexpected-end", 12],
    ["v(a) v(b)", "unexpected-token", 5],
    ["v(a) +", "unexpected-end", 6],
    ["v(a))", "unexpected-token", 4],
    ["foo", "unknown-trace", 0],
    ["v(a) + foo(1)", "unknown-trace", 7],
    ["v(zzz)", "unknown-trace", 0],
    ["abs v(a)", "unknown-trace", 0],
    ["2x", "bad-number", 1],
    ["1.5.2", "bad-number", 3],
    ["1e", "bad-number", 1],
    ["v(a) # 2", "unexpected-character", 5],
    ["v(a) ? 2", "unexpected-character", 5],
    ["abs(", "unexpected-end", 4],
    ["abs()", "unexpected-token", 4],
    ["deriv v(a)", "unknown-trace", 0],
    ["*v(a)", "unexpected-token", 0],
  ];
  for (const [text, code, position] of table) {
    it(`W1b-A7: ${JSON.stringify(text)} is ${code} at ${position}`, () => {
      expect(compileExpr(text, names)).toEqual({ ok: false, error: { code, position } });
    });
  }

  it("W1b-A7: a text over 512 characters and a nesting over 100 levels are errors, not a hang or a stack overflow", () => {
    const long = compileExpr("v(a)+".repeat(200), names);
    expect(long).toMatchObject({ ok: false, error: { code: "too-long", position: MAX_EXPR_LENGTH } });
    const deep = compileExpr(`${"(".repeat(150)}v(a)${")".repeat(150)}`, names);
    expect(deep).toMatchObject({ ok: false, error: { code: "too-deep" } });
    const ok = compileExpr(`${"(".repeat(50)}v(a)${")".repeat(50)}`, names);
    expect(ok.ok).toBe(true);
    const unary = compileExpr(`${"-".repeat(400)}v(a)`, names);
    expect(unary.ok).toBe(false);
  });
});

describe("W1b-A7 unit table", () => {
  const unitOf = (text: string, lookup: (n: string) => ExprSeries | undefined = resolve) => run(text, names, lookup).unit;
  it("W1b-A7: V*A is W, V/A is ohm, V/V is a ratio, deriv of V is V/s, integ of A is C", () => {
    const table: [string, string][] = [
      ["v(a) * i(c)", "W"], ["v(a) / i(c)", "ohm"], ["v(a) / v(b)", "ratio"], ["deriv(v(a))", "V/s"], ["integ(i(c))", "C"],
      ["abs(v(a))", "V"], ["-i(c)", "A"], ["2 * v(a)", "V"], ["v(a) * 2", "V"], ["v(a) + v(b)", "V"], ["v(a) - v(b)", "V"],
      ["v(a) * v(b)", "V²"], ["v(a)^2", "V²"], ["v(a)^3", "V³"], ["sqrt(v(a) * v(b))", "V"], ["db(v(a) / v(b))", "dB"], ["log10(v(a))", ""],
      ["v(a) + i(c)", ""], ["v(a) ^ v(b)", ""], ["sqrt(v(a))", ""], ["integ(v(a))", "V·s"], ["deriv(i(c))", "A/s"], ["v(a) / v(b) * 3", "ratio"],
      ["1 / v(a)", "1/V"], ["v(a) * i(c) / v(b)", "A"], ["v(b) / v(b)", "ratio"],
    ];
    for (const [text, unit] of table) expect(unitOf(text), text).toBe(unit);
  });

  it("W1b-A7: an unknown unit, or arithmetic that mixes units this table does not know, is unitless; calculus over frequency keeps Hz readable", () => {
    const odd: Record<string, ExprSeries> = { ...series, "v(a)": { ...series["v(a)"]!, unit: "furlong" } };
    expect(unitOf("v(a) * v(b)", (n) => odd[n])).toBe("");
    expect(unitOf("2 * v(a)", (n) => odd[n])).toBe("");
    expect(unitOf("deriv(mag(v(out)))")).toBe("V/Hz");
    expect(unitOf("integ(mag(v(out)))")).toBe("V·Hz");
  });
});

describe("W1b-A7 evaluation", () => {
  it("W1b-A7: a differential trace of two shifted sines equals the analytic result within 1e-9", () => {
    const t = uniform(2001, 0, 4e-3);
    const local: Record<string, ExprSeries> = {
      "v(outp)": { x: t, y: sample(t, (s) => Math.sin(W * s + 0.2)), unit: "V", xUnit: "s" },
      "v(outn)": { x: t, y: sample(t, (s) => Math.sin(W * s + 0.2 + 2)), unit: "V", xUnit: "s" },
    };
    const r = run("v(outp) - v(outn)", Object.keys(local), (n) => local[n]);
    // sin(th) - sin(th + 2) = -2 cos(th + 1) sin(1)
    for (let i = 0; i < t.length; i++) expect(Math.abs(r.y[i]! - -2 * Math.cos(W * t[i]! + 0.2 + 1) * Math.sin(1))).toBeLessThan(1e-9);
    expect(r.unit).toBe("V");
    expect(r.x).toBe(t);
  });

  it("W1b-A7: traces on different grids are interpolated onto the first operand's grid, and NaN marks what the second does not cover", () => {
    const g1 = Float64Array.of(0, 1, 2, 3, 4);
    const g2 = Float64Array.of(0.5, 2.5, 3.5);
    const local: Record<string, ExprSeries> = {
      p: { x: g1, y: Float64Array.of(0, 10, 20, 30, 40), unit: "V", xUnit: "s" },
      q: { x: g2, y: Float64Array.of(1, 5, 7), unit: "V", xUnit: "s" },
    };
    const r = run("p + q", ["p", "q"], (n) => local[n]);
    expect(Array.from(r.y)).toEqual([NaN, 10 + 2, 20 + 4, 30 + 6, NaN]);
    expect(r.x).toBe(g1);
    expect(Array.from(run("q + p", ["p", "q"], (n) => local[n]).x)).toEqual([0.5, 2.5, 3.5]);
  });

  it("W1b-A7: a result that is not finite is a gap; a gap propagates; deriv and integ treat a vertical step and a gap with care", () => {
    const g = Float64Array.of(0, 1, 2, 3);
    const local: Record<string, ExprSeries> = {
      z: { x: g, y: Float64Array.of(0, 1, -4, NaN), unit: "V", xUnit: "s" },
      s: { x: Float64Array.of(0, 1, 1, 2), y: Float64Array.of(0, 0, 1, 1), unit: "V", xUnit: "s" },
    };
    const at = (text: string) => Array.from(run(text, ["z", "s"], (n) => local[n]).y);
    expect(at("1 / z")).toEqual([NaN, 1, -0.25, NaN]);
    expect(at("sqrt(z)")).toEqual([0, 1, NaN, NaN]);
    expect(at("log10(z)")).toEqual([NaN, 0, NaN, NaN]);
    expect(at("z * 2")).toEqual([0, 2, -8, NaN]);
    expect(at("integ(z)")).toEqual([0, 0.5, -1, NaN]);
    // Central differences over the neighbours: the two samples of a vertical step read the secant slope across it.
    expect(at("deriv(s)")).toEqual([0, 1, 1, 0]);
    expect(Array.from(run("deriv(t)", ["t"], () => ({ x: Float64Array.of(0, 1, 1, 1, 2), y: Float64Array.of(0, 0, 1, 2, 2), unit: "V", xUnit: "s" })).y)[2]).toBeNaN();
    expect(at("db(z)")[0]).toBe(-200);
  });

  it("W1b-A7: a missing trace and a pure number are typed results", () => {
    const c = compileExpr("v(a) + v(b)", names);
    if (!c.ok) throw new Error("compile");
    expect(c.expr.evaluate((n) => (n === "v(a)" ? series[n] : undefined))).toEqual({ ok: false, reason: "missing-trace", name: "v(b)" });
    const number = compileExpr("2 + 3 * 4", names);
    if (!number.ok) throw new Error("compile");
    expect(number.expr.evaluate(resolve)).toEqual({ ok: false, reason: "no-trace" });
  });
});

describe("W1b-A7 no code path evaluates a string", () => {
  it("W1b-A7: the module source holds no eval, Function constructor, dynamic import or timer", () => {
    const path = fileURLToPath(new URL("../query/expr.ts", import.meta.url)) as string;
    const source = (readFileSync(path, "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of [/\beval\b/, /new\s+Function/, /\bFunction\s*\(/, /\bimport\s*\(/, /\bsetTimeout\b/, /\bsetInterval\b/, /\bdocument\b/, /\bwindow\b/, /\bglobalThis\b/, /\bprocess\b/, /innerHTML/, /\[\s*["'`]constructor/, /\.constructor\b/]) {
      expect(source, String(forbidden)).not.toMatch(forbidden);
    }
  });

  it("W1b-A7: hostile text is an error code, never executed", () => {
    (globalThis as { __pwned?: boolean }).__pwned = false;
    const hostile = [
      'constructor.constructor("globalThis.__pwned = true")()', "process.exit(1)", "__proto__", "v(a).constructor", "alert(1)", "`${globalThis.__pwned = true}`",
      "v(a); globalThis.__pwned = true", "(globalThis.__pwned = true)", "import('fs')", "require('fs')", "this", "[]", "{}", "v(a) ? 1 : 2", "1 + (2", "v(a)\u0000",
      "toString", "v(a) => 1", "1; 2", "a.b.c", "v(a)[0]",
    ];
    for (const text of hostile) {
      const r = compileExpr(text, names);
      expect(r.ok, text).toBe(false);
    }
    expect((globalThis as { __pwned?: boolean }).__pwned).toBe(false);
  });

  it("W1b-A7: 3,000 random strings over the expression alphabet never throw and give a result or a coded error", () => {
    const rnd = mulberry32(17);
    const alphabet = ["v(a)", "v(b)", "i(c)", "1", "2.5", "1k", "m", "(", ")", "+", "-", "*", "/", "^", " ", "abs(", "db(", "deriv(", "integ(", "sqrt(", "log10(", "e", ".", "x", "#"];
    const codes = new Set(["empty", "too-long", "too-deep", "unexpected-character", "unexpected-token", "unexpected-end", "unknown-trace", "bad-number"]);
    let accepted = 0;
    for (let k = 0; k < 3000; k++) {
      const text = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]!).join("");
      const r = compileExpr(text, names);
      if (r.ok) {
        accepted++;
        const e = r.expr.evaluate(resolve);
        expect(typeof e.ok).toBe("boolean");
      } else {
        expect(codes.has(r.error.code), text).toBe(true);
        expect(r.error.position).toBeGreaterThanOrEqual(0);
        expect(r.error.position).toBeLessThanOrEqual(text.length);
      }
    }
    expect(accepted).toBeGreaterThan(20);
  });
});
