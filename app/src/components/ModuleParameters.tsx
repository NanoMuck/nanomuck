/**
 * "Parameters of the top module": one row for each parameter that the source has, with another value for it. The project file gets only
 * the values that differ. What stops the runs and what a test needs stands here before anything is saved.
 */
import { useEffect, useRef, useState } from "react";
import { type ModuleParameters as Seen, moduleParameters, type TestNeeds } from "../api/moduleParametersClient";
import { inWords } from "../ide/projectTests";
import { NumberInput } from "../ui";
import { useCopy } from "./CopyCommand";
import { type OnFormProblem, useFieldProblems, useSaid } from "./CurveLimits";
import "./module-parameters.css";

const HIGHEST = 2147483647;
/** The service did not answer: the form asks again after this time, because nothing on it can be pressed for that. */
const ASK_AGAIN = 5000;
interface Known { seen: Seen | null; failed: string | null }

/** What the source says about the settings in the window. */
export function useModuleParameters(descriptorPath: string, draft: Record<string, unknown>): Known {
  const [state, setState] = useState<Known>({ seen: null, failed: null });
  useEffect(() => {
    if (!descriptorPath) return undefined;
    let alive = true;
    let timer = window.setTimeout(ask, 250);
    function ask() {
      moduleParameters(descriptorPath, draft).then(seen => { if (alive) setState({ seen, failed: null }); }, (error: unknown) => {
        if (!alive) return;
        setState({ seen: null, failed: error instanceof Error ? error.message : String(error) });
        timer = window.setTimeout(ask, ASK_AGAIN);
      });
    }
    return () => { alive = false; window.clearTimeout(timer); };
  }, [descriptorPath, draft]);
  return state;
}

function CopyLine({ text, label }: { text: string; label: string }) {
  const { state, copy } = useCopy();
  return <div className="parameter-line"><pre>{text}</pre><button type="button" aria-label={label} onClick={() => void copy(text)}>{state === "copied" ? "Copied" : "Copy"}</button>
    <span role="status">{state === "failed" ? "It could not be copied. Mark the text and copy it by hand." : ""}</span></div>;
}

/** `listed`: the test has a list of parameters in its head, so `lines` belong into it, and `moved` stand below it, where nothing can set them. `hand` takes the place of `old`; empty when there is nothing to write. */
type Needed = TestNeeds & { listed?: boolean; moved?: string[]; old?: string };

/** What a person writes into a test that does not try the values. */
function Needs({ need, module, names }: { need: Needed; module: string; names: string[] }) {
  const { listed = false, moved = [], old = "" } = need, list = `the list #( ... ) behind the name ${need.test}`;
  return <div className="round-note" role="group" aria-label={`What ${need.test} needs`}><p>{need.said}</p>
    {need.fixed.length > 0 && <p>Take the localparam {inWords(need.fixed)} out of {need.test}. Nothing outside can set it.</p>}
    {moved.length > 0 && <p>Move {inWords(moved)} into {list}, without the semicolon. Below such a list nothing outside can set {moved.length > 1 ? "them" : "it"}.</p>}
    {need.lines.length > 0 && <><p>{listed ? `Add to ${list}, with a comma between two parameters:` : `Add ${need.lines.length > 1 ? "each on a line" : "on a line"} of its own below module ${need.test}:`}</p>
      <CopyLine text={need.lines.join(listed ? ",\n" : "\n")} label={`Copy the parameter for ${need.test}`} /></>}
    {need.hand && <><p>Write behind the name {module} there{old && `, in place of ${old}`}:</p><CopyLine text={need.hand} label={`Copy what ${need.test} hands on`} /></>}
    <p>Then the signals and the expected values of the test have to follow {inWords(names)}, too. Or make a new test from the pins: press the plus button of the Explorer and choose Testbench.</p></div>;
}

const isGroup = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fits = (value: unknown): value is number => Number.isInteger(value) && value as number >= 0 && value as number <= HIGHEST;

export function ModuleParameters({ value, seen, failed, change, onProblem }: Known & { value: unknown; change: (value: Record<string, unknown> | undefined) => void; onProblem: OnFormProblem }) {
  const numbers = useFieldProblems(), box = useRef<HTMLDivElement>(null);
  const given = isGroup(value) ? value : {}, names = Object.keys(given), wrong = names.find(name => !fits(given[name]));
  useSaid(value !== undefined && !isGroup(value) ? "These are no names with numbers. Correct them under Edit as text."
    : numbers.reason ?? (wrong === undefined ? null : `${wrong}: Write a whole number from 0 to ${HIGHEST}.`), numbers.typed, onProblem);
  const put = (name: string, next: number | null) => {
    if (next !== null) return change({ ...given, [name]: next });
    const { [name]: _gone, ...rest } = given;
    change(Object.keys(rest).length ? rest : undefined);
  };
  /** The pressed button goes away with its row: the cursor stays here. */
  const takeOut = (name: string, field?: string) => { ((field ? box.current?.querySelector<HTMLElement>(`[data-parameter="${field}"] input`) : null) ?? box.current)?.focus(); put(name, null); };
  const listed = seen?.parameters ?? [], known = new Set(listed.map(one => one.name)), others = seen || failed ? names.filter(name => !known.has(name)) : [];
  return <div ref={box} tabIndex={-1} className="module-parameters">
    {failed ? <p role="status" className="settings-warning">{failed}</p> : !seen ? <p role="status">Reading the parameters of the design…</p>
      : seen.unread ? <p role="status" className="settings-warning">{seen.unread}</p> : listed.length === 0 && <p>{seen.module} has no parameters.</p>}
    {seen?.blocked && names.length > 0 && <p role="alert" className="settings-warning">{seen.blocked}</p>}
    {listed.length > 0 && <ul>{listed.map(one => {
      const set = given[one.name], source = one.source || "no value";
      return <li key={one.name} data-parameter={one.name}><code>{one.name}</code><span className="parameter-source">{source} in the source</span>
        {one.why ? <span>{one.why}</span> : <NumberInput label={`Value of ${one.name}`} optional whole min={0} max={HIGHEST} placeholder={one.source} value={typeof set === "number" ? set : null}
          onValue={next => put(one.name, next)} onBlur={() => { if (set !== undefined && set === one.number) put(one.name, null); }} {...numbers.guard} />}
        {set !== undefined && <button type="button" aria-label={one.why || !one.source ? undefined : `Use ${one.source} of the source for ${one.name}`} onClick={() => takeOut(one.name, one.name)}>{one.why || !one.source ? `Take out ${one.name}` : `Use ${one.source} of the source`}</button>}</li>;
    })}</ul>}
    {others.length > 0 && <ul>{others.map(name => <li key={name}><span role="status">{seen?.gone.find(one => one.name === name)?.said ?? `${name} is ${String(given[name])} here.`}</span>
      <button type="button" aria-label={`Remove ${name}`} onClick={() => takeOut(name)}>Remove</button></li>)}</ul>}
    {names.length > 0 && seen?.tests.map(need => <Needs key={need.test} need={need} module={seen.module} names={names} />)}
  </div>;
}
