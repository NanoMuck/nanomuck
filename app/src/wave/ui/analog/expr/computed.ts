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
