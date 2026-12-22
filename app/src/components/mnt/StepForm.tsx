import { useEffect, useRef, useState } from "react";
import { mntApi, type ProcessDoc, type ProcessStep, type StepField, type StepKind, type StepKinds } from "../../api/mntClient";
import { Answer, limits, NumberInput, useNumberProblems } from "../../ui";
import { Row } from "./DeviceForm";
import { Problem, useLoad } from "./shared";

type Mask = ProcessDoc["masks"][number];
/** A mask while it is typed: an end of a stretch can still be missing. */
type OpenMask = Omit<Mask, "intervals"> & { intervals: [number | null, number | null][] };
type Guard = ReturnType<typeof useNumberProblems>["guard"];

/** The step whose fields are open, as far as it is filled in. */
export interface OpenStep {
  /** The step that is changed. Without it a new one is made. */
  of?: string;
  /** The step that a new one goes behind; null: it is the first. */
  after: string | null;
  /** The whole step, also with what has no field here. */
  values: Record<string, unknown> & { kind: string };
  /** The mask of an exposure, when it is a new one or was changed here. */
  mask?: OpenMask;
  /** The step as it was when its fields were opened: the file can be changed by another program meanwhile. */
  was?: string;
  /** Something was filled in, so closing the window would lose it. */
  typed?: boolean;
}

const free = (start: string, taken: string[]) => { let number = 1; while (taken.includes(`${start}-${number}`)) number += 1; return `${start}-${number}`; };
export const stepName = (step: Pick<ProcessStep, "kind" | "title">) => step.title || step.kind;

/** The process with the open step in its place, and that place in the list. Everything else stays as it is. */
export function withStep(doc: ProcessDoc, { of, after, values, mask }: OpenStep): { doc: ProcessDoc; at: number } {
  const steps = [...doc.steps], masks = doc.masks ?? [], next = { ...doc };
  if (mask && values.mask === mask.id) next.masks = masks.some(item => item.id === mask.id) ? masks.map(item => item.id === mask.id ? mask as Mask : item) : [...masks, mask as Mask];
  let at = steps.findIndex(step => step.id === (of ?? after));
  if (of !== undefined) steps[at] = values as ProcessStep;
  else {
    at = after === null ? 0 : at < 0 ? steps.length : at + 1;
    const { kind, title, ...others } = values;
    steps.splice(at, 0, { id: free(kind, steps.map(step => step.id)), kind, ...(title ? { title: title as string } : {}), ...others });
  }
  return { doc: { ...next, steps }, at };
}

/** The service names a field as it stands in the file. Words that mean the same here stay; the others get the name that stands beside the field. */
const SAME = new Set(["side", "material", "mask", "method", "title", "note"]);
const inWords = (text: string, fields: StepField[]) => fields.filter(field => !SAME.has(field.name)).reduce((said, field) => said.replace(new RegExp(`\\b${field.name}\\b`, "g"), field.label), text);
/** A name in the file can be anything: only a text is shown. */
const maskName = (mask: { id: string; name?: unknown }) => typeof mask.name === "string" && mask.name ? mask.name : mask.id;

const OTHER = "\n"; // no name of a material
/** The materials of the library and of this process, or a name of the person's own. */
function MaterialField({ field, value, known, own, onValue }: { field: StepField; value: string; known: StepKinds["materials"]; own: string[]; onValue: (value: string | undefined) => void }) {
  const [typing, setTyping] = useState(false), others = own.filter(id => !known.some(item => item.id === id));
  const typed = typing || value !== "" && !known.some(item => item.id === value) && !others.includes(value);
  const meant = typed ? known.find(item => item.name.toLowerCase() === value.trim().toLowerCase()) : undefined;
  return <Row name={field.label} hint={meant && `The library calls it ${meant.id}. Choose ${meant.name} in the list, then its values are known.`}>
    <select aria-label={field.label} value={typed ? OTHER : value} onChange={event => { const other = event.target.value === OTHER; setTyping(other); onValue(other ? undefined : event.target.value || undefined); }}>
      {!value && !typed && <option value="">Choose…</option>}
      {known.map(item => <option key={item.id} value={item.id}>{item.name} ({item.id})</option>)}
      {others.map(id => <option key={id} value={id}>{id}</option>)}
      <option value={OTHER}>Another material…</option></select>
    {typed && <input aria-label={`Name of the ${field.label.toLowerCase()}`} autoFocus={typing} maxLength={field.maximumLetters} value={value} onChange={event => onValue(event.target.value.trim() ? event.target.value : undefined)} />}</Row>;
}

function StepValue({ field, value, onValue, guard }: { field: StepField; value: unknown; onValue: (value: unknown) => void; guard: Guard }) {
  const { label, unit, required } = field, name = `${unit ? `${label} (${unit})` : label}${required || field.type === "choice" || field.type === "yesno" ? "" : ", can stay empty"}`;
  if (field.type === "number") {
    const min = field.minimum ?? undefined;
    return <Row name={name} hint={min ? limits({ min, unit }) : undefined}><NumberInput label={label} unit={unit || undefined} min={min} max={field.maximum ?? undefined} above={field.above ?? undefined} optional={!required} value={typeof value === "number" ? value : null} onValue={(next: number | null) => onValue(next ?? undefined)} {...guard} /></Row>;
  }
  if (field.type === "choice") return <Row name={name}><select aria-label={label} value={String(value ?? field.default ?? "")} onChange={event => onValue(event.target.value || undefined)}>
    {field.empty && <option value="">{field.empty}</option>}{field.choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Row>;
  if (field.type === "yesno") return <Row name={name}><select aria-label={label} value={value === true ? "yes" : "no"} onChange={event => onValue(event.target.value === "yes" ? true : undefined)}><option value="no">no</option><option value="yes">yes</option></select></Row>;
  const text = { "aria-label": label, maxLength: field.maximumLetters, value: typeof value === "string" ? value : "" };
  const typed = (next: string) => onValue(next.trim() ? next : undefined);
  // A longer text can have several lines, and a field of one line would drop them.
  return <Row name={name}>{field.maximumLetters > 256 ? <textarea {...text} onChange={event => typed(event.target.value)} /> : <input autoComplete="off" {...text} onChange={event => typed(event.target.value)} />}</Row>;
}

/** What a mask covers along the cut. */
function MaskFields({ mask, lengthUm, also, onChange, guard }: { mask: OpenMask; lengthUm: number; also: string[]; onChange: (mask: OpenMask) => void; guard: Guard }) {
  const stretch = (index: number, ends: [number | null, number | null]) => onChange({ ...mask, intervals: mask.intervals.map((item, i) => i === index ? ends : item) });
  return <div className="mnt-stretches" role="group" aria-label="The mask along the cut">
    <Row name="Name of the mask"><input aria-label="Name of the mask" autoComplete="off" maxLength={256} value={typeof mask.name === "string" ? mask.name : mask.id} onChange={event => onChange({ ...mask, name: event.target.value })} /></Row>
    <Row name="The stretches are"><select aria-label="The stretches are" value={mask.intervalsAre} onChange={event => onChange({ ...mask, intervalsAre: event.target.value as Mask["intervalsAre"] })}><option value="clear">open: light comes through</option><option value="opaque">covered: no light comes through</option></select></Row>
    {mask.intervals.map(([from, to], index) => <div key={index} className="mnt-stretch">
      <Row name={`Stretch ${index + 1} from (µm)`}><NumberInput label={`Stretch ${index + 1} from`} unit="µm" value={from} onValue={value => stretch(index, [value, to])} {...guard} /></Row>
      <Row name="to (µm)"><NumberInput label={`Stretch ${index + 1} to`} unit="µm" value={to} onValue={value => stretch(index, [from, value])} {...guard} /></Row>
      <button aria-label={`Remove stretch ${index + 1}`} onClick={() => onChange({ ...mask, intervals: mask.intervals.filter((_, i) => i !== index) })}>Remove</button></div>)}
    <button onClick={() => onChange({ ...mask, intervals: [...mask.intervals, [null, null]] })}>Add a stretch</button>
    <small>The cut goes from 0 to {lengthUm} µm. Type the stretches here: they are not taken from the mask set in Masks.{also.length > 0 && ` ${also.join(", ")} ${also.length > 1 ? "use" : "uses"} this mask too and will change with it.`}</small>
  </div>;
}

/** The fields of one step, new or changed. What may stand in them comes from the service, which also judges the whole step when it draws it. */
export function StepForm({ doc, open, onChange, onDone, onClose, busy, problem }: {
  doc: ProcessDoc; open: OpenStep; onChange: (open: OpenStep) => void; onDone: (open: OpenStep) => void; onClose: () => void; busy: boolean; problem: string | null;
}) {
  const [list, error, reload] = useLoad<StepKinds>(async () => mntApi.stepKinds(), []);
  const numbers = useNumberProblems(), box = useRef<HTMLElement>(null), adding = open.of === undefined;
  useEffect(() => { box.current?.querySelector<HTMLElement>("select, input")?.focus(); }, [list]);
  const close = <button onClick={onClose}>{adding ? "Do not add" : "Close without a change"}</button>;
  if (error) return <section className="mnt-step-form" aria-label="Step"><Problem text={`The list of steps could not be read. ${error}`}><button onClick={reload}>Read again</button></Problem>{close}</section>;
  if (!list) return <section className="mnt-step-form" aria-label="Step"><p>Reading the kinds of steps…</p></section>;
  const kind = list.kinds.find(item => item.kind === open.values.kind), masks = doc.masks ?? [], number = doc.steps.findIndex(step => step.id === (open.of ?? open.after)) + 1;
  const title = !adding ? `Change step ${number}` : number ? `New step after ${number}. ${stepName(doc.steps[number - 1])}` : open.after === null ? "New first step" : "New last step";
  if (!kind) return <section className="mnt-step-form" aria-label="Step"><h4>{title}</h4><p>This kind of step ({open.values.kind}) has no fields here. Change it in the text below.</p>{close}</section>;
  // A choice that must be made shows its first answer, so a new step has that one as long as nobody chooses another.
  const values = adding ? { ...Object.fromEntries(kind.fields.filter(field => field.required && field.type === "choice").map(field => [field.name, field.choices[0].value])), ...open.values } : open.values;
  const set = (name: string, value: unknown, mask?: OpenMask) => {
    const { [name]: _, ...others } = open.values;
    onChange({ ...open, mask, values: (value === undefined ? others : { ...open.values, [name]: value }) as OpenStep["values"] });
  };
  const choose = (next: StepKind) => {
    const same = (name: string) => { const field = next.fields.find(item => item.name === name); return field && field.type !== "choice" && field.type === kind.fields.find(item => item.name === name)?.type; };
    onChange({ after: open.after, values: { ...Object.fromEntries(Object.entries(open.values).filter(([name]) => same(name))), kind: next.kind } });
  };
  const own = [...new Set([doc.substrate?.material, ...doc.steps.map(step => step.material)].filter((id): id is string => typeof id === "string" && id !== ""))];
  const mask = open.mask?.id === values.mask ? open.mask : masks.find(item => item.id === values.mask);
  const chooseMask = (id: string) => {
    if (id !== OTHER) return set("mask", id);
    const fresh = free("mask", masks.map(item => item.id));
    set("mask", fresh, { id: fresh, name: `Mask ${fresh.slice(5)}`, intervalsAre: "clear", intervals: [[null, null]] });
  };
  const missing = kind.fields.find(field => field.required && (field.type === "material" || field.type === "mask") && !values[field.name]);
  // Judged here and not in the field: whichever end is typed first, both numbers are taken.
  const turned = kind.fields.some(field => field.type === "mask") && mask ? mask.intervals.findIndex(([from, to]) => from !== null && to !== null && to <= from) : -1;
  const reason = missing ? `Choose the ${missing.label.toLowerCase()} first.` : numbers.reason ?? (turned >= 0 ? `Stretch ${turned + 1}: the end must be higher than the start.` : null);
  return <section className="mnt-step-form" aria-label="Step" ref={box}>
    <h4>{title}{!adding && `: ${kind.title}`}</h4>
    <fieldset disabled={busy}>
      {adding && <Row name="Kind of step"><select aria-label="Kind of step" value={kind.kind} onChange={event => choose(list.kinds.find(item => item.kind === event.target.value)!)}>{list.kinds.map(item => <option key={item.kind} value={item.kind}>{item.title}</option>)}</select></Row>}
      <p><small>{kind.rule}</small></p>
      {kind.hint && <p>{kind.hint}</p>}
      <div className="mnt-form">{kind.fields.map(field => {
        const key = `${kind.kind}-${field.name}`, value = values[field.name];
        if (field.type === "material") return <MaterialField key={key} field={field} value={typeof value === "string" ? value : ""} known={list.materials} own={own} onValue={next => set(field.name, next, open.mask)} />;
        if (field.type === "mask") return <Row key={key} name={field.label}><select aria-label={field.label} value={String(value ?? "")} onChange={event => chooseMask(event.target.value)}>
          {!value && <option value="">Choose…</option>}{masks.map(item => <option key={item.id} value={item.id}>{maskName(item)}</option>)}
          {mask && !masks.some(item => item.id === mask.id) && <option value={mask.id}>{maskName(mask)}, new</option>}<option value={OTHER}>New mask…</option></select></Row>;
        return <StepValue key={key} field={field} value={value} onValue={next => set(field.name, next, open.mask)} guard={numbers.guard} />;
      })}</div>
      {mask && kind.fields.some(field => field.type === "mask") && <MaskFields key={mask.id} mask={mask} lengthUm={doc.cut.lengthUm} guard={numbers.guard} onChange={next => onChange({ ...open, mask: next })}
        also={doc.steps.filter(step => step.kind === "expose" && step.mask === mask.id && step.id !== open.of).map(stepName)} />}
      <div className="micro-actions"><button className="micro-primary" disabled={reason !== null} title={reason ?? undefined} onClick={() => onDone({ ...open, values: values as OpenStep["values"] })}>{adding ? "Add to the process" : "Change the step"}</button>{close}{reason && <small>{reason}</small>}</div>
    </fieldset>
    <Answer tone="error" className="runtime-error" text={problem && inWords(problem, kind.fields)} />
  </section>;
}
