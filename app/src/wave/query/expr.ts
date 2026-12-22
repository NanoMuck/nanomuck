/**
 * Math traces (MTH-01, MTH-02; docs/WAVEFORM_V2.md 3.2): a hand-written recursive-descent parser and a vector evaluator
 * for `+ - * / ^`, unary minus, parentheses, trace names, numbers with SI suffixes and the functions `abs sqrt log10 db
 * deriv integ`. There is NO `eval`, no `Function` and no dynamic code path: the text becomes a tree of plain nodes and the
 * tree is walked. A test greps this file for the forbidden words.
 *
 * Grammar (a unary minus binds weaker than `^`, so `-x^2` is `-(x^2)`; `^` is right associative):
 *   expr   = term { ("+" | "-") term }
 *   term   = unary { ("*" | "/") unary }
 *   unary  = ("-" | "+") unary | power
 *   power  = atom [ "^" unary ]
 *   atom   = number | trace | function "(" expr ")" | "(" expr ")"
 * Numbers follow SPICE: `1e-3`, `4.7k`, `2.2u`, `5m`, `3meg`; suffixes f p n u m k meg g t, case-insensitive (`m` and `M`
 * are milli, `meg` is mega). A trace name is one of the model's names (matched longest first, ignoring case: `V(OUT)`
 * finds `v(out)`), so names with dots, brackets and commas need no escaping.
 *
 * Units follow the arithmetic: V*A is W, V/A is ohm, V/V is a ratio, deriv of V is V/s, integ of A is C; a sum of two
 * different units, or any unit this table does not know, is unitless. Traces on different x grids are interpolated onto
 * the grid of the first operand. A result that is not finite is a gap (NaN).
 */
import { DB_FLOOR } from "../model/analog";
import { interpolate } from "./analog";

export const MAX_EXPR_LENGTH = 512;
const MAX_DEPTH = 100;

export type ExprErrorCode = "empty" | "too-long" | "too-deep" | "unexpected-character" | "unexpected-token" | "unexpected-end" | "unknown-trace" | "bad-number";

export interface ExprError {
  code: ExprErrorCode;
  /** 0-based index of the character the problem starts at (the text length for "unexpected-end"). */
  position: number;
}

/** A trace as the evaluator reads it. */
export interface ExprSeries {
  x: Float64Array;
  y: Float64Array;
  /** The trace's unit (`V`, `A`, ...) and the unit of its x axis (`s`, `Hz`). */
  unit: string;
  xUnit: string;
}

export type CompileResult = { ok: true; expr: CompiledExpr } | { ok: false; error: ExprError };
export type EvalResult = { ok: true; x: Float64Array; y: Float64Array; unit: string } | { ok: false; reason: "missing-trace" | "no-trace"; name?: string };

export interface CompiledExpr {
  text: string;
  /** The model trace names the expression reads, in first-use order. */
  names: string[];
  /** Whether one of these traces is added to or subtracted from something, itself or in a product. `db`, `abs` and `log10` make a plain number of it. */
  adds(names: ReadonlySet<string>): boolean;
  evaluate(resolve: (name: string) => ExprSeries | undefined): EvalResult;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tokens

type Token =
  | { k: "num"; v: number; at: number }
  | { k: "name"; name: string; at: number }
  | { k: "fn"; name: Fn; at: number }
  | { k: "op"; op: "+" | "-" | "*" | "/" | "^"; at: number }
  | { k: "("; at: number }
  | { k: ")"; at: number }
  | { k: "end"; at: number };

type Fn = "abs" | "sqrt" | "log10" | "db" | "deriv" | "integ";
const FUNCTIONS: ReadonlySet<string> = new Set<Fn>(["abs", "sqrt", "log10", "db", "deriv", "integ"]);

const SUFFIX: ReadonlyArray<readonly [text: string, scale: number]> = [
  ["meg", 1e6], ["f", 1e-15], ["p", 1e-12], ["n", 1e-9], ["u", 1e-6], ["µ", 1e-6], ["μ", 1e-6], ["m", 1e-3], ["k", 1e3], ["g", 1e9], ["t", 1e12],
];

const isDigit = (c: string): boolean => c >= "0" && c <= "9";
const isNameChar = (c: string): boolean => /[A-Za-z0-9_.$#@:[\]]/.test(c);

class SyntaxProblem extends Error {
  constructor(readonly problem: ExprError) { super(problem.code); }
}

function tokenize(text: string, names: readonly string[]): Token[] {
  const tokens: Token[] = [];
  // Known names, longest first, so `v(out2)` is not read as `v(out)` followed by garbage.
  const known = [...names].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === " " || c === "\t") { i++; continue; }
    if ("+-*/^".includes(c)) { tokens.push({ k: "op", op: c as "+", at: i }); i++; continue; }
    if (c === "(" || c === ")") { tokens.push({ k: c, at: i }); i++; continue; }
    if (isDigit(c) || (c === "." && isDigit(text[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i))!;
      let value = Number(m[0]);
      let at = i + m[0].length;
      const rest = lower.slice(at);
      const suffix = SUFFIX.find(([s]) => rest.startsWith(s));
      if (suffix) { value *= suffix[1]; at += suffix[0].length; }
      if (at < text.length && isNameChar(text[at]!)) throw new SyntaxProblem({ code: "bad-number", position: at });
      if (!Number.isFinite(value)) throw new SyntaxProblem({ code: "bad-number", position: i });
      tokens.push({ k: "num", v: value, at: i });
      i = at;
      continue;
    }
    // A known trace name (case-insensitive, whole token).
    let matched: string | null = null;
    for (const name of known) {
      if (!lower.startsWith(name.toLowerCase(), i)) continue;
      const after = text[i + name.length] ?? "";
      if (!name.endsWith(")") && after !== "" && isNameChar(after)) continue;
      matched = name;
      break;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))?.[0] ?? "";
    const isCall = FUNCTIONS.has(ident.toLowerCase()) && /^\s*\(/.test(text.slice(i + ident.length));
    if (matched !== null && !(isCall && ident.length > matched.length)) {
      tokens.push({ k: "name", name: matched, at: i });
      i += matched.length;
      continue;
    }
    if (isCall) { tokens.push({ k: "fn", name: ident.toLowerCase() as Fn, at: i }); i += ident.length; continue; }
    if (/[A-Za-z_@$]/.test(c)) throw new SyntaxProblem({ code: "unknown-trace", position: i });
    throw new SyntaxProblem({ code: "unexpected-character", position: i });
  }
  tokens.push({ k: "end", at: text.length });
  return tokens;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tree and parser

type Node =
  | { t: "num"; v: number }
  | { t: "name"; name: string }
  | { t: "neg"; a: Node }
  | { t: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: Node; b: Node }
  | { t: "call"; fn: Fn; a: Node };

function parse(tokens: Token[]): Node {
  let p = 0;
  let depth = 0;
  const peek = (): Token => tokens[p]!;
  const fail = (token: Token): never => {
    throw new SyntaxProblem({ code: token.k === "end" ? "unexpected-end" : "unexpected-token", position: token.at });
  };
  const enter = (): void => { if (++depth > MAX_DEPTH) throw new SyntaxProblem({ code: "too-deep", position: peek().at }); };
  const leave = (): void => { depth--; };

  function expr(): Node {
    enter();
    let node = term();
    for (let t = peek(); t.k === "op" && (t.op === "+" || t.op === "-"); t = peek()) { p++; node = { t: "bin", op: t.op, a: node, b: term() }; }
    leave();
    return node;
  }
  function term(): Node {
    let node = unary();
    for (let t = peek(); t.k === "op" && (t.op === "*" || t.op === "/"); t = peek()) { p++; node = { t: "bin", op: t.op, a: node, b: unary() }; }
    return node;
  }
  function unary(): Node {
    const t = peek();
    if (t.k === "op" && (t.op === "-" || t.op === "+")) {
      p++;
      enter();
      const inner = unary();
      leave();
      return t.op === "-" ? { t: "neg", a: inner } : inner;
    }
    return power();
  }
  function power(): Node {
    const base = atom();
    const t = peek();
    if (t.k === "op" && t.op === "^") { p++; return { t: "bin", op: "^", a: base, b: unary() }; }
    return base;
  }
  function atom(): Node {
    const t = peek();
    if (t.k === "num") { p++; return { t: "num", v: t.v }; }
    if (t.k === "name") { p++; return { t: "name", name: t.name }; }
    if (t.k === "fn") {
      p++;
      if (peek().k !== "(") return fail(peek());
      p++;
      const a = expr();
      if (peek().k !== ")") return fail(peek());
      p++;
      return { t: "call", fn: t.name, a };
    }
    if (t.k === "(") {
      p++;
      const inner = expr();
      if (peek().k !== ")") return fail(peek());
      p++;
      return inner;
    }
    return fail(t);
  }

  const tree = expr();
  if (peek().k !== "end") fail(peek());
  return tree;
}

// ---------------------------------------------------------------------------------------------------------------------
// Units

/** Exponents of the base units; `null` stands for a unit this table does not know. */
type Dims = { V: number; A: number; s: number; deg: number; dB: number };
interface Unit { dims: Dims | null; /** Derived from a named unit, so a zero exponent vector reads `ratio`. */ named: boolean }

const ZERO: Dims = { V: 0, A: 0, s: 0, deg: 0, dB: 0 };
const dims = (part: Partial<Dims>): Dims => ({ ...ZERO, ...part });
const NUMBER: Unit = { dims: ZERO, named: false };

function unitOf(text: string): Unit {
  switch (text) {
    case "": return NUMBER;
    case "V": return { dims: dims({ V: 1 }), named: true };
    case "A": return { dims: dims({ A: 1 }), named: true };
    case "s": return { dims: dims({ s: 1 }), named: true };
    case "Hz": return { dims: dims({ s: -1 }), named: true };
    case "W": return { dims: dims({ V: 1, A: 1 }), named: true };
    case "ohm": case "Ω": return { dims: dims({ V: 1, A: -1 }), named: true };
    case "C": return { dims: dims({ A: 1, s: 1 }), named: true };
    case "deg": return { dims: dims({ deg: 1 }), named: true };
    case "ratio": return { dims: ZERO, named: true };
    default: return text.startsWith("dB") ? { dims: dims({ dB: 1 }), named: true } : { dims: null, named: true };
  }
}

const NAMED: ReadonlyArray<readonly [Partial<Dims>, string]> = [
  [{ V: 1 }, "V"], [{ A: 1 }, "A"], [{ s: 1 }, "s"], [{ s: -1 }, "Hz"], [{ V: 1, A: 1 }, "W"], [{ V: 1, A: -1 }, "ohm"], [{ A: 1, s: 1 }, "C"],
  [{ deg: 1 }, "deg"], [{ dB: 1 }, "dB"],
];
const SUPERSCRIPT: Record<number, string> = { 2: "²", 3: "³" };

function unitText(u: Unit): string {
  if (!u.dims) return "";
  const d = u.dims;
  const keys = (Object.keys(d) as (keyof Dims)[]).filter((k) => d[k] !== 0);
  if (keys.length === 0) return u.named ? "ratio" : "";
  for (const [part, text] of NAMED) {
    const want = dims(part);
    if ((Object.keys(want) as (keyof Dims)[]).every((k) => want[k] === d[k])) return text;
  }
  const side = (positive: boolean): string => keys
    .filter((k) => (d[k] > 0) === positive)
    .map((k) => { const n = Math.abs(d[k]); return n === 1 ? k : `${k}${SUPERSCRIPT[n] ?? `^${n}`}`; })
    .join("·");
  const top = side(true);
  const bottom = side(false);
  return bottom === "" ? top : top === "" ? `1/${bottom}` : `${top}/${bottom}`;
}

function combine(a: Unit, b: Unit, sign: 1 | -1): Unit {
  if (!a.dims || !b.dims) return { dims: null, named: true };
  return { dims: { V: a.dims.V + sign * b.dims.V, A: a.dims.A + sign * b.dims.A, s: a.dims.s + sign * b.dims.s, deg: a.dims.deg + sign * b.dims.deg, dB: a.dims.dB + sign * b.dims.dB }, named: a.named || b.named };
}

const sameUnit = (a: Unit, b: Unit): boolean => !!a.dims && !!b.dims && (Object.keys(a.dims) as (keyof Dims)[]).every((k) => a.dims![k] === b.dims![k]);

// ---------------------------------------------------------------------------------------------------------------------
// Evaluation

type Val = { s: true; v: number; unit: Unit } | { s: false; x: Float64Array; y: Float64Array; unit: Unit; xUnit: string };

function sanitize(y: Float64Array): Float64Array {
  for (let i = 0; i < y.length; i++) if (y[i]! - y[i]! !== 0) y[i] = NaN;
  return y;
}

function sameGrid(a: Float64Array, b: Float64Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** `b` on the grid `x` (linear interpolation; NaN outside its range or across a gap). */
function onGrid(x: Float64Array, b: { x: Float64Array; y: Float64Array }): Float64Array {
  if (sameGrid(x, b.x)) return b.y;
  return Float64Array.from(x, (q) => interpolate(b.x, b.y, q));
}

function apply(op: "+" | "-" | "*" | "/" | "^", a: number, b: number): number {
  switch (op) {
    case "+": return a + b;
    case "-": return a - b;
    case "*": return a * b;
    case "/": return a / b;
    default: return Math.pow(a, b);
  }
}

function unitOfBinary(op: "+" | "-" | "*" | "/" | "^", a: Val, b: Val): Unit {
  switch (op) {
    case "+": case "-": return sameUnit(a.unit, b.unit) ? { dims: a.unit.dims, named: a.unit.named || b.unit.named } : { dims: null, named: false };
    case "*": return combine(a.unit, b.unit, 1);
    case "/": return combine(a.unit, b.unit, -1);
    default: {
      // Only a constant integer exponent keeps a unit: V^2 is V squared.
      if (!b.s || !Number.isInteger(b.v) || !a.unit.dims) return a.unit.dims && !a.unit.named ? NUMBER : { dims: null, named: true };
      const d = a.unit.dims;
      return { dims: { V: d.V * b.v, A: d.A * b.v, s: d.s * b.v, deg: d.deg * b.v, dB: d.dB * b.v }, named: a.unit.named };
    }
  }
}

function binary(op: "+" | "-" | "*" | "/" | "^", a: Val, b: Val): Val {
  const unit = unitOfBinary(op, a, b);
  if (a.s && b.s) return { s: true, v: apply(op, a.v, b.v), unit };
  if (a.s && !b.s) return { s: false, x: b.x, y: sanitize(Float64Array.from(b.y, (v) => apply(op, a.v, v))), unit, xUnit: b.xUnit };
  if (!a.s && b.s) return { s: false, x: a.x, y: sanitize(Float64Array.from(a.y, (v) => apply(op, v, b.v))), unit, xUnit: a.xUnit };
  const sa = a as Extract<Val, { s: false }>;
  const sb = b as Extract<Val, { s: false }>;
  const other = onGrid(sa.x, sb);
  return { s: false, x: sa.x, y: sanitize(Float64Array.from(sa.y, (v, i) => apply(op, v, other[i]!))), unit, xUnit: sa.xUnit };
}

function elementwise(fn: Fn, a: Val): Val {
  const f = (v: number): number => {
    switch (fn) {
      case "abs": return Math.abs(v);
      case "sqrt": return v < 0 ? NaN : Math.sqrt(v);
      case "log10": return v > 0 ? Math.log10(v) : NaN;
      default: { const m = Math.abs(v); const d = m > 0 ? 20 * Math.log10(m) : -Infinity; return d <= DB_FLOOR ? DB_FLOOR : d; }
    }
  };
  const unit: Unit = fn === "abs" ? a.unit
    : fn === "db" ? { dims: dims({ dB: 1 }), named: true }
    : fn === "log10" ? NUMBER
    : a.unit.dims && (Object.values(a.unit.dims) as number[]).every((n) => n % 2 === 0)
      ? { dims: { V: a.unit.dims.V / 2, A: a.unit.dims.A / 2, s: a.unit.dims.s / 2, deg: a.unit.dims.deg / 2, dB: a.unit.dims.dB / 2 }, named: a.unit.named }
      : { dims: null, named: true };
  return a.s ? { s: true, v: f(a.v), unit } : { s: false, x: a.x, y: sanitize(Float64Array.from(a.y, f)), unit, xUnit: a.xUnit };
}

/** Derivative by central differences on the (non-uniform) grid; one-sided at the ends; NaN where the grid has no extent. */
function derivative(x: Float64Array, y: Float64Array): Float64Array {
  const n = x.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - 1);
    const hi = Math.min(n - 1, i + 1);
    const dx = x[hi]! - x[lo]!;
    if (hi > lo && dx !== 0) out[i] = (y[hi]! - y[lo]!) / dx;
  }
  return sanitize(out);
}

/** Cumulative trapezoid from the first sample; a gap outputs NaN and the next interval is skipped. */
function integral(x: Float64Array, y: Float64Array): Float64Array {
  const out = new Float64Array(x.length);
  let acc = 0;
  let last = NaN;
  for (let i = 0; i < x.length; i++) {
    const v = y[i]!;
    if (v !== v) { out[i] = NaN; last = NaN; continue; }
    if (i > 0 && last === last) acc += ((last + v) / 2) * (x[i]! - x[i - 1]!);
    out[i] = acc;
    last = v;
  }
  return out;
}

function calculus(fn: "deriv" | "integ", a: Val): Val | null {
  if (a.s) return null;
  const hz = a.xUnit === "Hz";
  const xUnit = hz ? { dims: ZERO, named: true } : unitOf(a.xUnit);
  let unit: Unit;
  if (hz) unit = { dims: a.unit.dims ? { ...a.unit.dims } : null, named: a.unit.named };
  else unit = combine(a.unit, xUnit, fn === "deriv" ? -1 : 1);
  const y = fn === "deriv" ? derivative(a.x, a.y) : integral(a.x, a.y);
  const result: Val = { s: false, x: a.x, y, unit, xUnit: a.xUnit };
  if (hz) (result as { unitText?: string }).unitText = fn === "deriv" ? `${unitText(a.unit) || "1"}/Hz` : `${unitText(a.unit) || "1"}·Hz`;
  return result;
}

export function compileExpr(text: string, names: readonly string[]): CompileResult {
  if (text.trim() === "") return { ok: false, error: { code: "empty", position: 0 } };
  if (text.length > MAX_EXPR_LENGTH) return { ok: false, error: { code: "too-long", position: MAX_EXPR_LENGTH } };
  let tree: Node;
  try {
    tree = parse(tokenize(text, names));
  } catch (error) {
    if (error instanceof SyntaxProblem) return { ok: false, error: error.problem };
    return { ok: false, error: { code: "unexpected-character", position: 0 } };
  }
  const used: string[] = [];
  const walk = (node: Node): void => {
    if (node.t === "name") { if (!used.includes(node.name)) used.push(node.name); }
    else if (node.t === "neg" || node.t === "call") walk(node.a);
    else if (node.t === "bin") { walk(node.a); walk(node.b); }
  };
  walk(tree);

  const expr: CompiledExpr = {
    text,
    names: used,
    adds(names) {
      const holds = (node: Node): boolean => node.t === "name" ? names.has(node.name) : node.t === "neg" ? holds(node.a)
        : node.t === "bin" ? holds(node.a) || holds(node.b) : node.t === "call" && !["db", "abs", "log10"].includes(node.fn) && holds(node.a);
      const found = (node: Node): boolean => node.t === "neg" || node.t === "call" ? found(node.a)
        : node.t === "bin" && (((node.op === "+" || node.op === "-") && holds(node)) || found(node.a) || found(node.b));
      return found(tree);
    },
    evaluate(resolve) {
      let missing: string | undefined;
      const run = (node: Node): Val | null => {
        switch (node.t) {
          case "num": return { s: true, v: node.v, unit: NUMBER };
          case "name": {
            const series = resolve(node.name);
            if (!series) { missing ??= node.name; return null; }
            return { s: false, x: series.x, y: series.y, unit: unitOf(series.unit), xUnit: series.xUnit };
          }
          case "neg": { const a = run(node.a); return a && (a.s ? { s: true, v: -a.v, unit: a.unit } : { s: false, x: a.x, y: Float64Array.from(a.y, (v) => -v), unit: a.unit, xUnit: a.xUnit }); }
          case "bin": { const a = run(node.a); const b = run(node.b); return a && b ? binary(node.op, a, b) : null; }
          default: {
            const a = run(node.a);
            if (!a) return null;
            return node.fn === "deriv" || node.fn === "integ" ? calculus(node.fn, a) : elementwise(node.fn, a);
          }
        }
      };
      const value = run(tree);
      if (!value) return missing !== undefined ? { ok: false, reason: "missing-trace", name: missing } : { ok: false, reason: "no-trace" };
      if (value.s) return { ok: false, reason: "no-trace" };
      const special = (value as { unitText?: string }).unitText;
      return { ok: true, x: value.x, y: value.y, unit: special ?? unitText(value.unit) };
    },
  };
  return { ok: true, expr };
}
