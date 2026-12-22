import { Fragment, useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import { errorText, mntApi } from "../api/mntClient";
import { ask } from "../ide/ask";
import type { ProjectInfo } from "../types";
import { CouponDesigner } from "./CouponDesigner";
import { MicrofabricationDesigner, mayLoadSaved } from "./MicrofabricationDesigner";
import { MntWorkbench } from "./mnt/MntWorkbench";
import { useKept } from "./mnt/place";
import { NextRevision, revisionAfter } from "./mnt/shared";
import { TourStrip } from "./TourStrip";
import { Answer, Modal, NumberInput, ProblemLine, useNumberProblems, type NumberRule } from "../ui";
import { Help } from "./FieldHelp";
import { ReadInput, type Reading } from "./ReadInput";

export interface ProcessFact { value: string | number | null; status: "unknown" | "assumed" | "confirmed"; source: string | null; note: string }
export interface ProcessProfile {
  schemaVersion: 1; id: string; revision: string; name: string; laboratory: string | null;
  substrate: ProcessFact;
  materials: { id: string; material: ProcessFact; thicknessNm: ProcessFact;
    /** Values that were copied from the materials library or written in the text, at most one of each name. */
    properties?: { name: string; value: number | null; unit: string; status: ProcessFact["status"]; source: string | null; note: string }[] }[];
  masks: { id: string; purpose: string; layer: ProcessFact; datatype: ProcessFact; polarity: ProcessFact }[];
  rules: { id: string; description: string; valueUm: ProcessFact }[];
  notes: string[];
}
export interface ProcessProfileState {
  configured: boolean; fabricationApproved: false; profile?: ProcessProfile; path?: string; sha256?: string;
  counts?: Record<ProcessFact["status"], number>; scope?: string;
  facts?: { label: string; unit: string; fact: ProcessFact }[];
}
type Guard = ReturnType<typeof useNumberProblems>["guard"];
/** A number of the process; a fact without a rule is a text. The limits of schemas/process-profile.schema.json. */
const LAYER: NumberRule = { whole: true, min: 0, max: 65535 };
const POSITIVE = { nm: { above: 0, unit: "nm" }, "µm": { above: 0, unit: "µm" } } as const;

const UNKNOWN: ProcessFact = { value: null, status: "unknown", source: null, note: "" };
const MOST_ROWS = 64;
/** "layer-2" for the second layer, or the next number that no row has. */
function freeName(kind: string, rows: { id: string }[]): string {
  let number = rows.length + 1;
  while (rows.some(row => row.id === `${kind}-${number}`)) number += 1;
  return `${kind}-${number}`;
}
const readName = (kind?: string, others: string[] = []) => (text: string): Reading<string> => {
  const name = text.trim();
  if (!name) return { problem: "Enter a name." };
  return others.includes(name) ? { problem: `There is a ${kind} "${name}" already.` } : { value: name };
};
const same = (text: string) => text;

/** What a value that is said to be known still needs. */
const lacking = (fact: ProcessFact, number: boolean) => fact.status !== "unknown" && (fact.value ?? "") === "" ? `Enter a ${number ? "number" : "value"}, or choose unknown.` : null;
/** The first such value of the draft itself, so that it counts also while its field is not on the page. */
function missingValue(draft: ProcessProfile | undefined): string | null {
  try {
    const { substrate, materials, masks, rules } = draft!;
    const facts: [string, ProcessFact, boolean][] = [["Substrate", substrate, false],
      ...materials.flatMap((item): [string, ProcessFact, boolean][] => [[`${item.id} material`, item.material, false], [`${item.id} thickness`, item.thicknessNm, true]]),
      ...masks.flatMap(item => (["layer", "datatype", "polarity"] as const).map((key): [string, ProcessFact, boolean] => [`${item.id} ${key}`, item[key], key !== "polarity"])),
      ...rules.map((item): [string, ProcessFact, boolean] => [item.id, item.valueUm, true])];
    for (const [label, fact, number] of facts) { const said = lacking(fact, number); if (said) return `${label}: ${said}`; }
  } catch { /* A text without these parts is refused by the service, which says what it needs. */ }
  return null;
}

function FactEditor({ fact, label, rule, guard, onChange }: { fact: ProcessFact; label: string; rule?: NumberRule; guard: Guard; onChange: (next: ProcessFact) => void }) {
  const id = useId();
  const [unread, setUnread] = useState(false); // the field says itself that its text is no number
  const open = fact.status !== "unknown";
  const missing = unread ? null : lacking(fact, rule !== undefined);
  const field = { disabled: !open, placeholder: open ? rule ? "Enter a number" : "Enter a value" : "Not specified", "aria-invalid": missing ? true : undefined, "aria-describedby": missing ? `${id}-missing` : undefined };
  return <div className="process-fact-editor"><select aria-label={`${label} status`} value={fact.status} onChange={event => { const status = event.target.value as ProcessFact["status"]; onChange({ ...fact, status, value: status === "unknown" ? null : fact.value }); }}>{["unknown", "assumed", "confirmed"].map(status => <option key={status} value={status}>{status}</option>)}</select>
    {/* Another key for unknown: a refused text must not stay in a field that is switched off. */}
    {rule ? <NumberInput key={open ? "open" : "unknown"} label={`${label} value`} {...rule} {...field} optional value={typeof fact.value === "number" ? fact.value : null} resetKey={guard.resetKey}
        onValue={value => onChange({ ...fact, value })} onProblem={(field, name, problem) => { setUnread(problem !== null); guard.onProblem(field, name, problem); }} />
      : <input aria-label={`${label} value`} {...field} value={fact.value ?? ""} onChange={event => onChange({ ...fact, value: event.target.value || null })} />}
    {missing && <small id={`${id}-missing`} className="ui-field-error">{missing}</small>}
    <input aria-label={`${label} source`} value={fact.source ?? ""} placeholder="Source required for confirmed values" onChange={event => onChange({ ...fact, source: event.target.value || null })} /><details><summary>Note</summary><textarea aria-label={`${label} note`} value={fact.note} onChange={event => onChange({ ...fact, note: event.target.value })} /></details></div>;
}
function Fact({ fact, label, rule, guard, onChange }: { fact: ProcessFact; label: string; rule?: NumberRule; guard: Guard; onChange?: (next: ProcessFact) => void }) {
  if (onChange) return <FactEditor fact={fact} label={label} rule={rule} guard={guard} onChange={onChange} />;
  return <span className="process-fact"><strong>{fact.value === null ? "Not specified" : `${fact.value} ${rule?.unit ?? ""}`}</strong>
    <span className={`state-badge ${fact.status === "confirmed" ? "state-review" : "state-not_run"}`}>{fact.status}</span>
    <small>{fact.note}</small>{fact.source && <small>Source: {fact.source}</small>}</span>;
}
type MaterialValue = NonNullable<ProcessProfile["materials"][number]["properties"]>[number];
/** The values of the material of one layer: the known ones with their source, the others by name. They are read, copied in Materials, and taken out here. */
function MaterialValues({ layer, values, words, guard, onChange }: { layer: string; values: MaterialValue[]; words: Record<string, string>; guard: Guard; onChange?: (left: MaterialValue[]) => void }) {
  const known = values.filter(value => value.status !== "unknown"), wordOf = (value: MaterialValue) => words[value.name] ?? value.name;
  return <>{known.map(value => <div key={value.name} className="process-rule"><strong>{wordOf(value)}</strong><div><Fact fact={value} rule={{ unit: value.unit }} label={wordOf(value)} guard={guard} />
    {onChange && <button aria-label={`Remove ${wordOf(value)} of ${layer}`} onClick={() => onChange(values.filter(item => item !== value))}>Remove</button>}</div></div>)}
    {known.length < values.length && <small>Not known yet: {values.filter(value => value.status === "unknown").map(wordOf).join(", ")}</small>}</>;
}
export function MicrofabricationPanel({ project, onClose, onSaved, onNative, onResults }: {
  project: ProjectInfo; onClose: () => void; onSaved: (project: ProjectInfo) => Promise<void>;
  onNative: (path: string) => void; onResults?: (job: string) => void;
}) {
  const [state, setState] = useState<ProcessProfileState | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ text: string; at: "values" | "text" } | null>(null); // why a save did not work, and which button asked for it
  const [done, setDone] = useState<{ text: string; at: "values" | "text"; of: string } | null>(null); // the save that worked, said until the draft changes
  const [busy, setBusy] = useState(false);
  const [lastTab, setTab] = useKept(project.descriptorPath, "tab", "process");
  // Tabs 02 and 03 need a profile, and the project can have lost it since.
  const tab = state && !state.configured && lastTab !== "mnt" ? "process" : lastTab;
  const [editing, setEditing] = useState(false);
  const [deviceDirty, setDeviceDirty] = useState(false);
  const facts = useNumberProblems(); // texts in the fields that are no number: the draft does not have them
  const [words, setWords] = useState<Record<string, string>>({}); // "Resistivity" for resistivity_ohm_m
  const [masksInUse, setMasksInUse] = useState<{ mask: string; by: string }[]>([]);
  // A row keeps its key when its name changes: with another key the field would go away while one types in it.
  const rowKeys = useRef(new Map<string, number>()), lastKey = useRef(0);
  const keyOf = (row: string) => { if (!rowKeys.current.has(row)) rowKeys.current.set(row, lastKey.current += 1); return rowKeys.current.get(row)!; };
  const added = useRef<string | null>(null), afterRemove = useRef<HTMLButtonElement | null>(null);
  const addLayer = useRef<HTMLButtonElement>(null), addMask = useRef<HTMLButtonElement>(null);
  const accept = (next: ProcessProfileState) => { setState(next); setDraft(next.profile ? JSON.stringify(next.profile, null, 2) : ""); setRefused(null); facts.reset(); };
  const load = async () => {
    setBusy(true); setError(null);
    try { accept(await api.processProfile(project.descriptorPath)); }
    catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    let live = true;
    void api.processProfile(project.descriptorPath).then(next => { if (live) accept(next); }).catch(reason => { if (live) setError(errorText(reason)); });
    return () => { live = false; };
  }, [project.descriptorPath]);
  /** Another tab wrote a value into the profile. */
  const profileChanged = async () => { await load(); await onSaved(await api.openProject(project.descriptorPath)); };
  const create = async () => {
    setBusy(true); setError(null);
    try { accept(await api.initializeProcessProfile(project.descriptorPath)); await onSaved(await api.openProject(project.descriptorPath)); }
    catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  const save = async (at: "values" | "text") => {
    setBusy(true); setError(null); setRefused(null); setDone(null);
    try {
      const typed = JSON.parse(draft) as ProcessProfile, before = state!.profile!;
      const changed = JSON.stringify(typed) !== JSON.stringify(before) && typeof typed?.revision === "string";
      const { revision, because } = changed ? revisionAfter(before.revision, typed.revision) : { revision: "", because: "" };
      const next = await api.saveProcessProfile(project.descriptorPath, changed ? { ...typed, revision } : typed, state!.sha256!);
      accept(next);
      setDone({ text: `Saved as revision ${next.profile!.revision}${because}.`, at, of: JSON.stringify(next.profile, null, 2) });
      await onSaved(await api.openProject(project.descriptorPath));
    } catch (reason) { setRefused({ text: errorText(reason), at }); }
    finally { setBusy(false); }
  };
  let parsedDraft: ProcessProfile | undefined;
  try { parsedDraft = JSON.parse(draft) as ProcessProfile; } catch { /* Advanced JSON may be incomplete. */ }
  const profileDirty = !!state?.profile && (facts.reason !== null || draft !== JSON.stringify(state.profile, null, 2));
  const reason = facts.reason ?? (editing || profileDirty ? missingValue(parsedDraft) : null);
  const profile = editing && parsedDraft ? parsedDraft : state?.profile;
  const changeFact = (path: (string | number)[]) => editing && parsedDraft ? (fact: ProcessFact) => {
    const updated = structuredClone(parsedDraft);
    let target: any = updated;
    for (const segment of path.slice(0, -1)) target = target[segment];
    target[path.at(-1)!] = fact;
    setDraft(JSON.stringify(updated, null, 2));
  } : undefined;
  const change = (part: Partial<ProcessProfile>) => setDraft(JSON.stringify({ ...parsedDraft, ...part }, null, 2));
  const editsRows = editing && tab === "process";
  useEffect(() => {
    if (!editsRows) return;
    let live = true;
    // Which masks the saved devices use. Without an answer nothing is said about them.
    const inUse = async (mask: () => Promise<string | undefined>, by: string) => { try { const used = await mask(); return used ? [{ mask: used, by }] : []; } catch { return []; } };
    void Promise.all([
      inUse(async () => { const found = await api.microDevice(project.descriptorPath); return found.configured ? found.device.maskId : undefined; }, "The resistor of tab 02"),
      inUse(async () => { const found = await api.microCoupon(project.descriptorPath); return found.configured ? found.coupon.devices[0]?.device.maskId : undefined; }, "The test coupon of tab 03"),
    ]).then(found => { if (live) setMasksInUse(found.flat()); });
    return () => { live = false; };
  }, [editsRows, project.descriptorPath]);
  const rename = (group: "materials" | "masks", index: number, id: string) => {
    const before = `${group}/${parsedDraft![group][index].id}`;
    rowKeys.current.set(`${group}/${id}`, keyOf(before)); rowKeys.current.delete(before);
    change({ [group]: parsedDraft![group].map((row, i) => i === index ? { ...row, id } : row) });
  };
  const removeRow = async (group: "materials" | "masks", id: string, facts: ProcessFact[], more = 0) => {
    const list = group === "masks" ? masksInUse.filter(item => item.mask === id).map(item => `${item.by} uses this mask.`) : [], filled = more > 0 || facts.some(fact => fact.status !== "unknown" || fact.source || fact.note);
    if ((filled || list.length) && await ask({ title: `Remove the ${group === "masks" ? "mask" : "layer"} ${id}?`, message: filled ? "Its values are removed with it." : "It has no values yet.", list, yes: "Remove", danger: "yes" }) !== "yes") return;
    afterRemove.current = (group === "masks" ? addMask : addLayer).current; rowKeys.current.delete(`${group}/${id}`);
    setDraft(now => { const next = JSON.parse(now) as ProcessProfile; return JSON.stringify({ ...next, [group]: (next[group] as { id: string }[]).filter(row => row.id !== id) }, null, 2); });
  };
  useEffect(() => {
    added.current = null;
    if (afterRemove.current && document.activeElement === document.body) afterRemove.current.focus(); // the button that was pressed is gone
    afterRemove.current = null;
  }, [draft]);
  const hasValues = Boolean(state?.profile?.materials.some(layer => layer.properties?.length));
  useEffect(() => {
    if (!hasValues) return;
    let live = true;
    void Promise.resolve().then(() => mntApi.propertyCatalogue()).then(found => { if (live) setWords(Object.fromEntries(found.properties.map(item => [item.name, item.label]))); }).catch(() => undefined); // the stored names are shown then
    return () => { live = false; };
  }, [hasValues]);
  const readAgain = <button disabled={busy} onClick={() => void mayLoadSaved(profileDirty).then(yes => { if (yes) void load(); })}>{profileDirty ? "Load the saved values" : "Reload"}</button>;
  const refusal = (at: "values" | "text") => <Answer tone="error" className="runtime-error" text={refused?.at === at ? refused.text : null}>{refused?.text} {readAgain}</Answer>;
  const confirmation = (at: "values" | "text") => <Answer tone="done" text={done?.at === at && done.of === draft ? done.text : null} />;
  return <Modal open title="Microfabrication process" size={880} onClose={onClose} dirty={profileDirty || deviceDirty} blockedReason={busy ? "Wait for the running step to finish" : undefined}><div className="project-settings micro-workspace">
    <TourStrip inside="microfabrication" />
    <nav className="micro-tabs" aria-label="Microfabrication sections"><button disabled={deviceDirty} title={deviceDirty ? "Save device edits before switching sections" : undefined} className={tab === "process" ? "selected" : ""} onClick={() => setTab("process")}>01 · Process profile</button><button disabled={!profile || profileDirty || (deviceDirty && tab !== "device")} title={profileDirty ? "Save or discard process changes before designing" : deviceDirty && tab !== "device" ? "Save or discard changes before switching sections" : undefined} className={tab === "device" ? "selected" : ""} onClick={() => setTab("device")}>02 · Device & mask review</button><button disabled={!profile || profileDirty || deviceDirty} title={profileDirty || deviceDirty ? "Save or discard changes before switching sections" : undefined} className={tab === "coupon" ? "selected" : ""} onClick={() => setTab("coupon")}>03 · Test coupon array</button><button disabled={profileDirty || deviceDirty} title={profileDirty || deviceDirty ? "Save or discard changes before switching sections" : "Micro and nano technology"} className={tab === "mnt" ? "selected" : ""} onClick={() => setTab("mnt")}>04 · MNT workbench</button></nav>
    <div className="runtime-body">
      {/* The workbench needs the height for its pictures: there the box is one line. */}
      <details key={tab === "mnt" ? "line" : "box"} className="runtime-warning" open={tab !== "mnt"}><summary>Exploratory—not approved for fabrication</summary>
        <p>This is not a CMOS PDK and not a process that a lab has approved. Recorded confirmations require a source but are not independently verified. Lab review and authorization remain separate.</p>
        {tab === "mnt" && <p>The workbench is for learning and planning: nothing here approves a device, a process or a person for the cleanroom. Every number says where it comes from: formula, simulated, measured or confirmed by the lab.</p>}</details>
      {error && <p role="alert" className="runtime-error">{error} {readAgain}</p>}
      {!state && !error && tab !== "mnt" && <p>Reading process profile…</p>}
      {tab === "mnt" && <MntWorkbench project={project} profile={state?.profile} onNative={onNative} onDirty={setDeviceDirty} onSaved={() => void api.openProject(project.descriptorPath).then(onSaved).catch(() => undefined)} onProfileChanged={profileChanged} />}
      {state && !state.configured && tab === "process" && <><p>Start with unknown fabrication limits and explicitly assumed teaching-layer assignments. No EDA tools or fabrication commands run.</p><button disabled={busy} onClick={() => void create()}>Create exploratory profile</button><p>Or attach your existing profile under Project settings → Microfabrication process.</p></>}
      {state && profile && tab === "device" && <MicrofabricationDesigner project={project} process={state} onSaved={onSaved} onNative={onNative} onDirty={setDeviceDirty} />}
      {state && profile && tab === "coupon" && <CouponDesigner project={project} process={state} onSaved={onSaved} onNative={onNative} onResults={job => { onClose(); onResults?.(job); }} onDirty={setDeviceDirty} onProfileChanged={profileChanged} />}
      {state && profile && tab === "process" && <>
        <h3>{profile.name} · revision {profile.revision}</h3><p>{profile.laboratory ?? "Laboratory not assigned"} · <code>{state.path}</code></p>
        <div className="micro-actions"><button disabled={busy || facts.reason !== null} title={facts.reason ?? undefined} onClick={() => setEditing(value => !value)}>{editing ? "Inspect values" : "Edit process values"}</button>{profileDirty && <span className="state-badge state-review">Unsaved process changes</span>}{editing && <><Help id="process.revision" row><label>Process revision<input aria-label="Process revision" value={profile.revision} onChange={event => setDraft(JSON.stringify({ ...profile, revision: event.target.value }, null, 2))} /></label></Help>{profileDirty && state.profile && <NextRevision saved={state.profile.revision} typed={profile.revision} />}<button className="micro-primary" disabled={busy || !profileDirty || reason !== null} title={reason ?? undefined} onClick={() => void save("values")}>Save process revision</button><button disabled={busy} onClick={() => void load()}>Discard process edits</button></>}</div>
        {refusal("values")}{confirmation("values")}
        <ProblemLine text={reason} />
        <p>{state.counts?.unknown} unknown · {state.counts?.assumed} assumed · {state.counts?.confirmed} confirmed with recorded provenance</p>
        {editing && masksInUse.filter(item => !profile.masks.some(mask => mask.id === item.mask)).map(item => <p key={item.by} className="mnt-warning"><strong>Warning:</strong> {item.by} uses the mask "{item.mask}", which this profile no longer has. After saving, choose another mask there.</p>)}
        {editing && <div className="mnt-form"><Help id="process.name"><label>Name of the process<ReadInput label="Name of the process" value={profile.name} read={readName()} show={same} maxLength={128} onValue={name => change({ name })} guard={facts.guard} /></label></Help>
          <Help id="process.laboratory"><label>Laboratory<input aria-label="Laboratory" maxLength={128} value={profile.laboratory ?? ""} onChange={event => change({ laboratory: event.target.value || null })} /></label></Help></div>}
        <h4>Substrate</h4><Fact fact={profile.substrate} label="Substrate" guard={facts.guard} onChange={changeFact(["substrate"])} />
        <h4>Material stack · bottom to top</h4><table className="ws-table"><thead><tr><th>Layer</th><th>Material</th><th>Thickness (nm)</th></tr></thead><tbody>{profile.materials.map((material, index) => <Fragment key={keyOf(`materials/${material.id}`)}><tr>
          <td>{editing ? <div className="process-fact-editor"><ReadInput label={`Name of layer ${index + 1}`} value={material.id} read={readName("layer", profile.materials.filter((_, i) => i !== index).map(row => row.id))} show={same} autoFocus={added.current === `materials/${material.id}`} onValue={id => rename("materials", index, id)} guard={facts.guard} />
            <button aria-label={`Remove ${material.id}`} onClick={() => void removeRow("materials", material.id, [material.material, material.thicknessNm], material.properties?.length)}>Remove</button></div> : material.id}</td>
          <td><Fact fact={material.material} label={`${material.id} material`} guard={facts.guard} onChange={changeFact(["materials", index, "material"])} /></td><td><Fact fact={material.thicknessNm} rule={POSITIVE.nm} label={`${material.id} thickness`} guard={facts.guard} onChange={changeFact(["materials", index, "thicknessNm"])} /></td></tr>
          {(material.properties?.length ?? 0) > 0 && <tr aria-label={`Material values of ${material.id}`}><td>Material values</td><td colSpan={2}><MaterialValues layer={material.id} values={material.properties!} words={words} guard={facts.guard}
            onChange={editing ? left => { afterRemove.current = addLayer.current; const { properties: _, ...row } = material; change({ materials: profile.materials.map((item, i) => i === index ? left.length ? { ...row, properties: left } : row : item) }); } : undefined} /></td></tr>}</Fragment>)}</tbody></table>
        {editing && <button ref={addLayer} disabled={profile.materials.length >= MOST_ROWS} title={profile.materials.length >= MOST_ROWS ? `A profile holds at most ${MOST_ROWS} layers` : "The new layer lies on top"} onClick={() => { const id = freeName("layer", profile.materials); added.current = `materials/${id}`;
          change({ materials: [...profile.materials, { id, material: UNKNOWN, thicknessNm: UNKNOWN }] }); }}>Add layer</button>}
        <h4>Mask assignments</h4><table className="ws-table"><thead><tr><th>Mask / purpose</th><th>GDS layer</th><th>Datatype</th><th>Polarity</th></tr></thead><tbody>{profile.masks.map((mask, index) => <tr key={keyOf(`masks/${mask.id}`)}><td>{editing ? <div className="process-fact-editor"><ReadInput label={`Name of mask ${index + 1}`} value={mask.id} read={readName("mask", profile.masks.filter((_, i) => i !== index).map(row => row.id))} show={same} autoFocus={added.current === `masks/${mask.id}`} onValue={id => rename("masks", index, id)} guard={facts.guard} />
            <input aria-label={`Purpose of mask ${index + 1}`} placeholder="What it is for" value={mask.purpose} onChange={event => change({ masks: profile.masks.map((row, i) => i === index ? { ...row, purpose: event.target.value } : row) })} />
            <button aria-label={`Remove ${mask.id}`} onClick={() => void removeRow("masks", mask.id, [mask.layer, mask.datatype, mask.polarity], mask.purpose.length)}>Remove</button></div> : <>{mask.id}<small>{mask.purpose}</small></>}</td>{(["layer", "datatype", "polarity"] as const).map(key => <td key={key}><Fact fact={mask[key]} rule={key === "polarity" ? undefined : LAYER} label={`${mask.id} ${key}`} guard={facts.guard} onChange={changeFact(["masks", index, key])} /></td>)}</tr>)}</tbody></table>
        {editing && <button ref={addMask} disabled={profile.masks.length >= MOST_ROWS} title={profile.masks.length >= MOST_ROWS ? `A profile holds at most ${MOST_ROWS} masks` : undefined} onClick={() => { const id = freeName("mask", profile.masks); added.current = `masks/${id}`;
          change({ masks: [...profile.masks, { id, purpose: "", layer: UNKNOWN, datatype: UNKNOWN, polarity: UNKNOWN }] }); }}>Add mask</button>}
        <h4>Process rules · width and gap checks available in Device review</h4>{profile.rules.map((rule, index) => <div className="process-rule" key={rule.id}><strong>{rule.description}</strong><Fact fact={rule.valueUm} rule={POSITIVE["µm"]} label={rule.id} guard={facts.guard} onChange={changeFact(["rules", index, "valueUm"])} /></div>)}
        <h4>Lab questions & assumptions</h4><ul>{profile.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
        <details><summary>Edit versioned profile JSON</summary><p>Keep unknown values null. Confirmed values need a document/reference in source. A change is saved as the next revision by itself. Saving validates the schema, positive dimensions and unique mask mappings; it does not approve fabrication.</p><textarea className="process-json" aria-label="Process profile JSON" readOnly={facts.reason !== null} title={facts.reason ?? undefined} value={draft} onChange={event => { setEditing(false); setDraft(event.target.value); }} /><ProblemLine text={reason} /><div className="micro-actions"><button className="micro-primary" disabled={busy || reason !== null} title={reason ?? undefined} onClick={() => void save("text")}>Validate & save profile</button><button disabled={busy} onClick={() => void load()}>Discard edits & reload</button></div>{refusal("text")}{confirmation("text")}</details>
        <small>Recorded profile SHA-256: {state.sha256}</small>
      </>}
    </div>
  </div></Modal>;
}
