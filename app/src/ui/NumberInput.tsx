import { CircleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentPropsWithRef } from "react";
import { useFieldControl } from "./Field";
import { numberText, readNumber, unfinished, type NumberRule } from "./numberText";
import { joinIds } from "./util";
import "./ui.css";

export type NumberInputProps = NumberRule & Omit<ComponentPropsWithRef<"input">, "value" | "defaultValue" | "onChange" | "type" | "inputMode" | "min" | "max" | "step" | "aria-label"> & {
  /** The accessible name, and the name in the reason of a disabled button. */
  label: string;
  value: number | null | undefined;
  /** "leave" reports on leaving the field and on Enter only: for a form that rounds the number. */
  when?: "key" | "leave";
  /** false: the form shows the sentence itself, for a table cell or a narrow column. The field stays marked. */
  note?: boolean;
  onProblem?: (id: string, label: string, problem: string | null) => void;
  /** Another key puts the value back in place of what is typed (see useNumberProblems). */
  resetKey?: number;
} & Report;
/**
 * `onValue` hears every good number. While the text in the field is wrong the form has the number from before the typing began.
 * An empty field is an answer only with `optional` (null), otherwise it is a problem.
 */
type Report = { optional?: false; onValue: (value: number) => void } | { optional: boolean; onValue: (value: number | null) => void };

/** What stands in the field, the value it belongs to, and the value from before the typing began. */
type Typed = { text: string; expects: number | null; before: number | null; resetKey: number; left?: boolean; said?: string };

/**
 * A field for a number. It is a text field: a number field of the browser drops the comma before the program sees it, and
 * a state that holds a number turns an empty field into 0. The text stays as typed until the field is left; a wrong or
 * missing number never reaches the form as a number: it is a problem that the form shows and that blocks its button.
 * A `clock` may be typed with another unit ("25 MHz" in a field for ns); the field says under it what it understood.
 */
export function NumberInput({ label, value, onValue, optional = false, when = "key", note = true, onProblem, resetKey = 0, min, max, above, below, whole, unit, clock, className, title, onBlur, onKeyDown, ...rest }: NumberInputProps) {
  const control = useFieldControl();
  const id = useId();
  const report = onValue as (value: number | null) => void;
  const rule = { min, max, above, below, whole, unit, clock };
  const current = value == null || Number.isNaN(value) ? null : value;
  const [typed, setTyped] = useState<Typed | null>(null);
  const live = typed && typed.resetKey === resetKey && Object.is(typed.expects, current) ? typed : null;
  if (typed && !live) setTyped(null); // the value came from outside; the old text must not return with the old value
  const text = live?.text ?? numberText(current);
  /** The number, null for an empty optional field, undefined when there is a problem. */
  const read = (written: string): number | null | undefined => optional && !written.trim() ? null : readNumber(written, rule).value;
  const problem = read(text) === undefined ? readNumber(text, rule).problem ?? null : null;
  const shown = live?.left || !unfinished(text, clock) ? problem : null;
  const said = text.trim() ? readNumber(text, rule).said ?? live?.said : undefined;

  const before = live ? live.before : current;
  const type = (next: string) => {
    const number = read(next);
    // Behind a wrong text the form has the number from before, and not the half-typed "1" of "1,000".
    const told = when === "leave" ? current : number !== undefined ? number : before !== null || optional ? before : current;
    setTyped({ text: next, expects: told, before, resetKey });
    if (told !== current) report(told);
  };
  const leave = () => {
    const number = read(text);
    // What was understood of a clock stays: a line that goes away when the button is pressed moves the button, and the press is lost.
    setTyped(number === undefined ? { text, expects: current, before, resetKey, left: true } : said ? { text: numberText(number), expects: number, before: number, resetKey, said } : null);
    if (number !== undefined && number !== current) report(number);
  };

  const tell = useRef(onProblem);
  useEffect(() => { tell.current = onProblem; });
  useEffect(() => { tell.current?.(id, label, problem); }, [id, label, problem]);
  useEffect(() => () => tell.current?.(id, label, null), [id]); // a removed row must not block its form for ever

  const noteId = `${id}-note`;
  return <span className="ui-number">
    <input autoComplete="off" spellCheck={false} {...control} {...rest} aria-label={label} className={className} value={text}
      inputMode={clock ? "text" : whole && (min ?? above ?? -1) >= 0 ? "numeric" : "decimal"} title={title ?? (note ? undefined : shown ?? undefined)}
      aria-invalid={shown ? true : rest["aria-invalid"] ?? control["aria-invalid"]} aria-describedby={joinIds(control["aria-describedby"], rest["aria-describedby"], (note && shown || said) && noteId)}
      onChange={event => type(event.target.value)} onBlur={event => { leave(); onBlur?.(event); }}
      onKeyDown={event => { if (when === "leave" && event.key === "Enter") leave(); onKeyDown?.(event); }} />
    {(note || clock) && <span aria-live="polite">{note && shown ? <span id={noteId} className="ui-field-error"><CircleAlert size={14} aria-hidden="true" /><span>{shown}</span></span> : said && <span id={noteId} className="ui-field-said">{said}</span>}</span>}
  </span>;
}

/**
 * The problems of the number fields of one form. Spread `guard` over each field; `reason` blocks the button and says why;
 * `reset` puts the values back in place of wrong texts, also when the value is the one the form has already.
 */
export function useNumberProblems() {
  const [problems, setProblems] = useState<Array<{ id: string; text: string }>>([]);
  const [resetKey, setResetKey] = useState(0);
  const onProblem = useCallback((id: string, label: string, problem: string | null) => setProblems(all => {
    const text = `${label}: ${problem}`, known = all.find(item => item.id === id);
    if (problem === null) return known ? all.filter(item => item !== known) : all;
    if (!known) return [...all, { id, text }];
    return known.text === text ? all : all.map(item => item === known ? { id, text } : item);
  }), []);
  const guard = useMemo(() => ({ onProblem, resetKey }), [onProblem, resetKey]);
  const reset = useCallback(() => setResetKey(key => key + 1), []);
  return { reason: problems[0]?.text ?? null, guard, reset };
}
