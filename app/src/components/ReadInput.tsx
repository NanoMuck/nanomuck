import { CircleAlert } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { useNumberProblems } from "../ui";

export type Reading<T> = { value: T } | { problem: string };

/** A field for a list or a text: as with NumberInput, what is typed stays, and a wrong text is a problem of the form and not a value. */
export function ReadInput<T>({ label, value, read, show, onValue, onBlur, guard, maxLength, autoFocus }: {
  label: string; value: T; read: (text: string) => Reading<T>; show: (value: T) => string; onValue: (value: T) => void; onBlur?: () => void; guard: ReturnType<typeof useNumberProblems>["guard"]; maxLength?: number; autoFocus?: boolean;
}) {
  const id = useId(), current = show(value);
  const [typed, setTyped] = useState<{ text: string; expects: string; resetKey: number; left: boolean } | null>(null);
  const live = typed && typed.expects === current && typed.resetKey === guard.resetKey ? typed : null;
  if (typed && !live) setTyped(null); // the value came from outside
  const text = live?.text ?? current, got = read(text), problem = "problem" in got ? got.problem : null;
  const type = (next: string) => {
    const now = read(next), told = "value" in now ? show(now.value) : current;
    setTyped({ text: next, expects: told, resetKey: guard.resetKey, left: "problem" in now && (live?.left ?? false) });
    if ("value" in now && told !== current) onValue(now.value);
  };
  const { onProblem } = guard;
  useEffect(() => { onProblem(id, label, problem); }, [onProblem, id, label, problem]);
  useEffect(() => () => onProblem(id, label, null), [onProblem, id, label]);
  const shown = live?.left ? problem : null; // a list is not finished before the field is left
  return <span className="ui-number">
    <input autoComplete="off" spellCheck={false} aria-label={label} value={text} maxLength={maxLength} autoFocus={autoFocus} aria-invalid={shown ? true : undefined} aria-describedby={shown ? `${id}-note` : undefined}
      onChange={event => type(event.target.value)} onBlur={() => { setTyped(problem ? { text, expects: current, resetKey: guard.resetKey, left: true } : null); onBlur?.(); }} />
    <span aria-live="polite">{shown && <span id={`${id}-note`} className="ui-field-error"><CircleAlert size={14} aria-hidden="true" /><span>{shown}</span></span>}</span>
  </span>;
}
