/**
 * Computed traces (MTH-01, MTH-02): the expressions of the view evaluated on one run's own samples and appended to its model
 * with the role `derived`, so lanes, legend, readouts and measurements treat them like any trace. The parser and evaluator
 * are query/expr.ts (hand written; nothing here or there evaluates a string).
 */
import type { AnalogModel, AnalogTrace, ViewExpr } from "../../../model/types";
import { interpolate } from "../../../query/analog";
import { compileExpr, type ExprError } from "../../../query/expr";
import { shownValues } from "../../../query/measure-analog";
import { S, fill } from "../../strings";

export interface Computed {
  model: AnalogModel;
  /** Expressions this run cannot evaluate (a trace it reads is missing). */
  problems: { name: string; text: string }[];
}

const problemText = (error: ExprError): string => fill(S.expr.errorAt, { n: error.position + 1, message: S.expr.errors[error.code] });

export function withComputed(model: AnalogModel, exprs: readonly ViewExpr[]): Computed {
  if (exprs.length === 0) return { model, problems: [] };
  const traces: AnalogTrace[] = [...model.traces];
  const problems: Computed["problems"] = [];
  const find = (name: string) => traces.find((t) => t.name === name);
  for (const item of exprs) {
    if (find(item.name)) continue;
    const compiled = compileExpr(item.expr, traces.map((t) => t.name));
    if (!compiled.ok) { problems.push({ name: item.name, text: problemText(compiled.error) }); continue; }
    const result = compiled.expr.evaluate((name) => {
      const t = find(name);
      return t ? { x: model.x, y: shownValues(model.analysis, t), unit: t.unit, xUnit: model.xAxis.unit } : undefined;
    });
    if (!result.ok) { problems.push({ name: item.name, text: result.name === undefined ? S.expr.noTrace : fill(S.expr.missing, { name: result.name }) }); continue; }
    // Every operand of one file shares its grid; another grid is read onto it.
    const same = result.x === model.x && result.y.length === model.x.length;
    const y = same ? Float64Array.from(result.y) : Float64Array.from(model.x, (x) => interpolate(result.x, result.y, x, { descending: model.xDescending === true }));
    let gaps = 0;
    for (let i = 0; i < y.length; i++) if (!Number.isFinite(y[i]!)) { y[i] = NaN; gaps++; }
    traces.push({ name: item.name, unit: result.unit, role: "derived", y, expr: item.expr, ...(gaps > 0 ? { gaps } : {}) });
  }
  return { model: { ...model, traces }, problems };
}

/** The name of a new computed trace: its text, numbered when a trace already has that name. */
export function computedName(text: string, taken: readonly string[]): string {
  const base = text.trim();
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base} (${n})`;
  return name;
}

export type Checked = { ok: true } | { ok: false; position: number; message: string };

/** What the expression field says about a text: the character the problem starts at (0-based) and why. */
export function checkExpr(text: string, names: readonly string[]): Checked {
  const compiled = compileExpr(text, names);
  return compiled.ok ? { ok: true } : { ok: false, position: compiled.error.position, message: problemText(compiled.error) };
}

/** The signals of an AC result, which has only mag(v(out)) and the phase of them. */
const signalsOf = (names: readonly string[]): string[] => names.flatMap((name) => /^mag\((.+)\)$/i.exec(name)?.[1] ?? []);

/** A sum or a difference of signals: its size is not that of the sizes, two outputs of opposite phase would cancel. */
export function needsPhase(text: string, names: readonly string[]): boolean {
  const signals = signalsOf(names), compiled = compileExpr(text, [...names, ...signals]);
  return compiled.ok && compiled.expr.adds(new Set(signals));
}

/** An AC result has mag(v(out)) where a person writes v(out): the text with the sizes put in, null when that is no expression or means something else. */
export function withSizes(text: string, names: readonly string[]): string | null {
  if (needsPhase(text, names)) return null;
  const known = [...names].sort((a, b) => b.length - a.length);
  const signals = signalsOf(known);
  const lower = text.toLowerCase();
  const at = (list: readonly string[], i: number) => list.find((name) => lower.startsWith(name.toLowerCase(), i));
  let out = "";
  for (let i = 0; i < text.length;) {
    const whole = at(known, i), signal = whole === undefined && !/[a-z0-9_]/i.test(text[i - 1] ?? "") ? at(signals, i) : undefined;
    const length = (whole ?? signal)?.length ?? 1, part = text.slice(i, i + length);
    out += signal === undefined ? part : `mag(${signal})`;
    i += length;
  }
  return out !== text && checkExpr(out, names).ok ? out : null;
}

/** The grey example in the field: for an AC result one that works there. */
export function exampleFor(names: readonly string[]): string {
  const sizes = names.filter((name) => /^mag\(.+\)$/i.test(name));
  return sizes.length === 0 ? S.expr.placeholder : sizes.length === 1 ? `db(${sizes[0]})` : `db(${sizes.at(-1)}/${sizes[0]})`;
}
