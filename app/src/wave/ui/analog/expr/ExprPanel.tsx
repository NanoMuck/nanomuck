/**
 * The expression field (MTH-01; key X): type an expression over trace names, Enter adds a computed trace; a problem is told
 * with its character position and a caret under it. The computed traces are listed with a Remove button. Text only.
 */
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ViewExpr } from "../../../model/types";
import type { WaveAction } from "../../../state/actions";
import { MAX_EXPRS, measureActions } from "../../../state/slices/analog-measure";
import { S, fill } from "../../strings";
import { checkExpr, computedName, exampleFor, needsPhase, withSizes } from "./computed";

export interface ExprPanelProps {
  /** Every trace name an expression can read (computed traces included). */
  names: readonly string[];
  exprs: readonly ViewExpr[];
  problems: readonly { name: string; text: string }[];
  units: ReadonlyMap<string, string>;
  dispatch(action: WaveAction): void;
  onClose(): void;
}

export function ExprPanel({ names, exprs, problems, units, dispatch, onClose }: ExprPanelProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<{ position: number; message: string; text: string; instead?: string | null; phase?: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const hintId = useId();
  useEffect(() => { input.current?.focus(); }, []);

  const add = (text: string) => {
    if (exprs.length >= MAX_EXPRS) { setError({ position: 0, message: fill(S.expr.tooMany, { n: MAX_EXPRS }), text }); return; }
    const checked = checkExpr(text, names);
    if (!checked.ok) {
      setError({ position: checked.position, message: checked.message, text, instead: withSizes(text, names), phase: needsPhase(text, names) });
      input.current?.focus();
      input.current?.setSelectionRange(checked.position, checked.position);
      return;
    }
    dispatch(measureActions.addExpr({ name: computedName(text, names), expr: text.trim() }));
    setText("");
    setError(null);
  };

  /** Writes a trace name where the cursor stands. */
  const put = (name: string) => {
    const field = input.current!, from = field.selectionStart ?? text.length, to = field.selectionEnd ?? from;
    const next = text.slice(0, from) + name + text.slice(to);
    // At once, so that the cursor can stand behind the name.
    flushSync(() => { setText(next); setError(null); });
    field.focus();
    field.setSelectionRange(from + name.length, from + name.length);
  };

  return (
    <section
      className="wave-expr" aria-label={S.expr.title}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}
    >
      <form className="wave-expr-form" onSubmit={(event) => { event.preventDefault(); add(text); }}>
        <input
          ref={input} className="wave-expr-input" type="text" value={text} spellCheck={false} autoComplete="off" aria-label={S.expr.field}
          aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : hintId} placeholder={exampleFor(names)}
          onChange={(event) => { setText(event.target.value); setError(null); }}
        />
        <button type="submit" className="wave-tool">{S.expr.add}</button>
        <button type="button" className="wave-tool" onClick={onClose}>{S.expr.close}</button>
      </form>
      {error ? (
        <div id={errorId} className="wave-expr-error" role="alert">
          <p>{error.message}</p>
          {error.text !== "" ? <pre aria-hidden="true">{`${error.text}\n${" ".repeat(error.position)}^`}</pre> : null}
          {error.instead ? <p>{S.expr.twoCurves} {fill(S.expr.didYouMean, { text: error.instead })} <button type="button" className="wave-tool" onClick={() => { input.current?.focus(); add(error.instead!); }}>{S.expr.useThat}</button></p> : null}
          {error.phase ? <p>{S.expr.twoCurves} {S.expr.needsPhase}</p> : null}
        </div>
      ) : <p id={hintId} className="wave-expr-hint">{S.expr.hint}</p>}
      <div className="wave-expr-names" role="group" aria-label={S.expr.names}>
        {names.map((name) => <button key={name} type="button" className="wave-tool" onClick={() => put(name)}>{name}</button>)}
      </div>
      {exprs.length > 0 ? (
        <ul className="wave-expr-list" aria-label={S.expr.listed}>
          {exprs.map((item) => {
            const problem = problems.find((p) => p.name === item.name);
            return (
              <li key={item.name} data-expr={item.name}>
                <span className="wave-computed-mark" aria-hidden="true">{S.expr.mark}</span>
                <span className="wave-expr-name">{item.name}</span>
                <span className="wave-expr-unit">{problem ? problem.text : units.get(item.name) || S.analog.unitless}</span>
                <button type="button" className="wave-tool" aria-label={fill(S.expr.removeNamed, { name: item.name })} onClick={() => { dispatch(measureActions.removeExpr(item.name)); input.current?.focus(); }}>{S.expr.remove}</button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
