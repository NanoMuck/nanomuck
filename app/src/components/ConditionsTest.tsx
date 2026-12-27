import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { plural } from "../ide/diagnostics";
import type { ConditionsChoice, ConditionsOffer, Job, ProjectInfo } from "../types";
import { NumberInput, useNumberProblems } from "../ui";
import { Help, HelpMark } from "./FieldHelp";
import "./conditions-test.css";

/** What the person sees. An empty temperature is left out; a corner, source or voltage that the circuit has no more is dropped in `choiceOf`. */
interface Draft { corners: string[]; temperatures: (number | null)[]; supply: string; factors: number[] }

/** Whether the project has a limit that a run of its analysis can meet or miss. */
export const hasLimits = ({ descriptor: { analog } }: ProjectInfo): boolean => Boolean(analog?.checks?.some(check => (check.analysis ?? "transient") === analog.analysis.type));

/** The choice of the last run, as far as the circuit still has it; for the rest everything. */
function begin(offer: ConditionsOffer, last: ConditionsChoice | undefined): Draft {
  const corners = offer.corners.filter(corner => last?.corners.includes(corner.id)), known = last && (!last.supply || offer.supplies.some(one => one.id === last.supply));
  const temperatures: (number | null)[] = [...last?.temperatures ?? offer.temperatures];
  while (temperatures.length < offer.temperatures.length) temperatures.push(null);
  return { corners: (corners.length ? corners : offer.corners).map(corner => corner.id), temperatures,
    supply: (known ? last.supply : offer.supply) ?? "", factors: last?.supply ? last.factors : offer.factors };
}
function choiceOf(offer: ConditionsOffer, draft: Draft): ConditionsChoice {
  const supply = offer.supplies.some(one => one.id === draft.supply) ? draft.supply : null;
  return { corners: offer.corners.map(corner => corner.id).filter(id => draft.corners.includes(id)), supply,
    temperatures: [...new Set(draft.temperatures.filter(value => value !== null))], factors: supply ? [...draft.factors].sort((a, b) => a - b) : [1] };
}
/** The pressed button was off meanwhile and lost the cursor: the next Tab leads to it again. */
const takeCursor = (element: HTMLElement | null) => element?.focus();
const volts = (value: number, factor: number) => `${Number((value * factor).toPrecision(10))} V`;

/**
 * The choices of "Test hot, cold, slow, fast": the corners of the kit, the temperatures and one supply. They belong to the next run and
 * not to the project. `problem` says why no run can start with them, `count` how many runs it will be. The circuit is read again each
 * time that the card comes on the screen (`shown`) and after a file was saved (`saved`: its text), and once more by `still`, just before
 * a start: it says whether the run is the one on the card. If not, the card has the new voltages and says so.
 */
export function useConditions(project: ProjectInfo, shown: boolean, history: readonly Job[], saved?: string): { form: ReactNode; count: string; problem: string | null; choice: ConditionsChoice | null; still?: () => Promise<boolean> } {
  const [read, setRead] = useState<{ of: ProjectInfo; offer?: ConditionsOffer; error?: string } | null>(null);
  const [edited, setEdited] = useState<{ root: string; draft: Draft } | null>(null);
  /** The folder of the project whose circuit was another one just before a start. */
  const [moved, setMoved] = useState<string | null>(null);
  const numbers = useNumberProblems();
  const limited = hasLimits(project), asked = limited && shown;
  useEffect(() => {
    if (!asked) return;
    let live = true;
    void api.conditions(project.descriptorPath).then(offer => { if (live) setRead({ of: project, offer }); })
      .catch((reason: unknown) => { if (live) setRead({ of: project, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { live = false; };
  }, [asked, project, saved]);
  const offer = read?.of.root === project.root ? read.offer : undefined;
  if (!limited || !offer) return { form: null, count: "", choice: null, problem: limited ? (read?.of.root === project.root && read.error) || "The circuit is being read." : null };

  const last = history.filter(run => run.kind === "conditions" && run.runOptions?.conditions).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.runOptions?.conditions;
  const draft = edited?.root === project.root ? edited.draft : begin(offer, last), choice = choiceOf(offer, draft);
  const change = (next: Partial<Draft>) => { setMoved(null); setEdited({ root: project.root, draft: { ...draft, ...next } }); };
  const still = async () => {
    const now = await api.conditions(project.descriptorPath);
    const runsOf = (from: ConditionsOffer) => JSON.stringify([choiceOf(from, draft), from.supplies.find(one => one.id === choice.supply)?.value]);
    const same = runsOf(now) === runsOf(offer);
    setRead({ of: project, offer: now }); setMoved(same ? null : project.root);
    return same;
  };
  const toggled = <T,>(list: T[], one: T) => list.includes(one) ? list.filter(item => item !== one) : [...list, one];
  const parts = [...(offer.corners.length ? [choice.corners.length] : []), choice.temperatures.length, ...(choice.supply ? [choice.factors.length] : [])];
  const runs = parts.reduce((all, part) => all * part, 1), chosen = offer.supplies.find(one => one.id === choice.supply);
  const problem = numbers.reason ?? (offer.corners.length > 0 && !choice.corners.length ? "Choose at least one corner." : !choice.temperatures.length ? "Give at least one temperature."
    : !choice.factors.length ? "Choose at least one supply voltage." : runs > offer.most ? `${runs} runs are too many: at most ${offer.most}.` : null);
  return { choice, problem, still, count: `${parts.length > 1 ? `${parts.join(" x ")} = ` : ""}${plural(runs, "run", "runs")}`, form: <div className="conditions-test">
    {offer.corners.length > 0 && <fieldset><legend>Corners</legend><HelpMark id="conditions.corners" />{offer.corners.map(corner =>
      <label key={corner.id}><input type="checkbox" checked={draft.corners.includes(corner.id)} onChange={() => change({ corners: toggled(draft.corners, corner.id) })} />{corner.words}</label>)}</fieldset>}
    <fieldset><legend>Temperatures</legend><HelpMark id="conditions.temperatures" />{draft.temperatures.map((value, at) => <span className="conditions-degrees" key={at}>
      <NumberInput label={`Temperature ${at + 1}`} optional min={-100} max={250} value={value} onValue={next => change({ temperatures: draft.temperatures.map((one, i) => i === at ? next : one) })} {...numbers.guard} /><span aria-hidden="true">°C</span></span>)}</fieldset>
    <fieldset><legend>Supply</legend>
      <Help id="conditions.supply"><label className="eng-field"><span>Source</span><select value={choice.supply ?? ""} onChange={event => change({ supply: event.target.value })}>
        <option value="">Leave the supply as it is</option>{offer.supplies.map(one => <option key={one.id} value={one.id}>{one.name}, {volts(one.value, 1)}</option>)}</select></label></Help>
      {chosen && offer.factors.map(factor => <label key={factor}><input type="checkbox" checked={draft.factors.includes(factor)} onChange={() => change({ factors: toggled(draft.factors, factor) })} />{volts(chosen.value, factor)}</label>)}</fieldset>
    {moved === project.root && <p role="alert" className="eng-alert" tabIndex={-1} ref={takeCursor}>The circuit has changed: look at the supply and its voltages, then press the button again.</p>}
  </div> };
}
