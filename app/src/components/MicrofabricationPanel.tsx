import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import { errorText } from "../api/mntClient";
import type { ProjectInfo } from "../types";
import { CouponDesigner } from "./CouponDesigner";
import { MicrofabricationDesigner, mayLoadSaved } from "./MicrofabricationDesigner";
import { MntWorkbench } from "./mnt/MntWorkbench";
import { TourStrip } from "./TourStrip";
import { Modal, NumberInput, ProblemLine, useNumberProblems, type NumberRule } from "../ui";
import { Help } from "./FieldHelp";

export interface ProcessFact { value: string | number | null; status: "unknown" | "assumed" | "confirmed"; source: string | null; note: string }
export interface ProcessProfile {
  schemaVersion: 1; id: string; revision: string; name: string; laboratory: string | null;
  substrate: ProcessFact;
  materials: { id: string; material: ProcessFact; thicknessNm: ProcessFact }[];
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
export function MicrofabricationPanel({ project, onClose, onSaved, onNative, onResults }: {
  project: ProjectInfo; onClose: () => void; onSaved: (project: ProjectInfo) => Promise<void>;
  onNative: (path: string) => void; onResults?: (job: string) => void;
}) {
  const [state, setState] = useState<ProcessProfileState | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"process" | "device" | "coupon" | "mnt">("process");
  const [editing, setEditing] = useState(false);
  const [deviceDirty, setDeviceDirty] = useState(false);
  const facts = useNumberProblems(); // texts in the fields that are no number: the draft does not have them
  const accept = (next: ProcessProfileState) => { setState(next); setDraft(next.profile ? JSON.stringify(next.profile, null, 2) : ""); facts.reset(); };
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
  const create = async () => {
    setBusy(true); setError(null);
    try { accept(await api.initializeProcessProfile(project.descriptorPath)); await onSaved(await api.openProject(project.descriptorPath)); }
    catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError(null);
    try {
      accept(await api.saveProcessProfile(project.descriptorPath, JSON.parse(draft), state!.sha256!));
      await onSaved(await api.openProject(project.descriptorPath));
    } catch (reason) { setError(errorText(reason)); }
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
  return <Modal open title="Microfabrication process" size={880} onClose={onClose} dirty={profileDirty || deviceDirty} blockedReason={busy ? "Wait for the running step to finish" : undefined}><div className="project-settings micro-workspace">
    <TourStrip inside="microfabrication" />
    <div className="dialog-bar"><small>LAB WORKSPACE / EXPLORATORY</small></div>
    <nav className="micro-tabs" aria-label="Microfabrication sections"><button disabled={deviceDirty} title={deviceDirty ? "Save device edits before switching sections" : undefined} className={tab === "process" ? "selected" : ""} onClick={() => setTab("process")}>01 · Process & materials</button><button disabled={!profile || profileDirty || (deviceDirty && tab !== "device")} title={profileDirty ? "Save or discard process changes before designing" : deviceDirty && tab !== "device" ? "Save or discard changes before switching sections" : undefined} className={tab === "device" ? "selected" : ""} onClick={() => setTab("device")}>02 · Device & mask review</button><button disabled={!profile || profileDirty || deviceDirty} title={profileDirty || deviceDirty ? "Save or discard changes before switching sections" : undefined} className={tab === "coupon" ? "selected" : ""} onClick={() => setTab("coupon")}>03 · Test coupon array</button><button disabled={profileDirty || deviceDirty} title={profileDirty || deviceDirty ? "Save or discard changes before switching sections" : undefined} className={tab === "mnt" ? "selected" : ""} onClick={() => setTab("mnt")}>04 · MNT workbench</button></nav>
    <div className="runtime-body">
      <div className="runtime-warning"><strong>Exploratory—not approved for fabrication</strong><p>This is not a CMOS PDK and not a process that a lab has approved. Recorded confirmations require a source but are not independently verified. Lab review and authorization remain separate.</p></div>
      {error && <p role="alert" className="runtime-error">{error} <button disabled={busy} onClick={() => void mayLoadSaved(profileDirty).then(yes => { if (yes) void load(); })}>{profileDirty ? "Load the saved values" : "Reload"}</button></p>}
      {!state && !error && tab !== "mnt" && <p>Reading process profile…</p>}
      {tab === "mnt" && <MntWorkbench project={project} onNative={onNative} onDirty={setDeviceDirty} onProfileChanged={async () => { await load(); await onSaved(await api.openProject(project.descriptorPath)); }} />}
      {state && !state.configured && tab === "process" && <><p>Start with unknown fabrication limits and explicitly assumed teaching-layer assignments. No EDA tools or fabrication commands run.</p><button disabled={busy} onClick={() => void create()}>Create exploratory profile</button><p>Or attach your existing profile under Project build settings → Microfabrication process.</p></>}
      {state && profile && tab === "device" && <MicrofabricationDesigner project={project} process={state} onSaved={onSaved} onNative={onNative} onDirty={setDeviceDirty} />}
      {state && profile && tab === "coupon" && <CouponDesigner project={project} process={state} onSaved={onSaved} onNative={onNative} onResults={job => { onClose(); onResults?.(job); }} onDirty={setDeviceDirty} />}
      {state && profile && tab === "process" && <>
        <h3>{profile.name} · revision {profile.revision}</h3><p>{profile.laboratory ?? "Laboratory not assigned"} · <code>{state.path}</code></p>
        <div className="micro-actions"><button disabled={busy || facts.reason !== null} title={facts.reason ?? undefined} onClick={() => setEditing(value => !value)}>{editing ? "Inspect values" : "Edit process values"}</button>{profileDirty && <span className="state-badge state-review">Unsaved process changes</span>}{editing && <><Help id="process.revision"><label>Process revision<input aria-label="Process revision" value={profile.revision} onChange={event => setDraft(JSON.stringify({ ...profile, revision: event.target.value }, null, 2))} /></label></Help><button className="micro-primary" disabled={busy || !profileDirty || reason !== null} title={reason ?? undefined} onClick={() => void save()}>Save process revision</button><button disabled={busy} onClick={() => void load()}>Discard process edits</button></>}</div>
        <ProblemLine text={reason} />
        <p>{state.counts?.unknown} unknown · {state.counts?.assumed} assumed · {state.counts?.confirmed} confirmed with recorded provenance</p>
        <h4>Substrate</h4><Fact fact={profile.substrate} label="Substrate" guard={facts.guard} onChange={changeFact(["substrate"])} />
        <h4>Material stack · bottom to top</h4><table className="ws-table"><thead><tr><th>Layer</th><th>Material</th><th>Thickness (nm)</th></tr></thead><tbody>{profile.materials.map((material, index) => <tr key={material.id}><td>{material.id}</td><td><Fact fact={material.material} label={`${material.id} material`} guard={facts.guard} onChange={changeFact(["materials", index, "material"])} /></td><td><Fact fact={material.thicknessNm} rule={POSITIVE.nm} label={`${material.id} thickness`} guard={facts.guard} onChange={changeFact(["materials", index, "thicknessNm"])} /></td></tr>)}</tbody></table>
        <h4>Mask assignments</h4><table className="ws-table"><thead><tr><th>Mask / purpose</th><th>GDS layer</th><th>Datatype</th><th>Polarity</th></tr></thead><tbody>{profile.masks.map((mask, index) => <tr key={mask.id}><td>{mask.id}<small>{mask.purpose}</small></td>{(["layer", "datatype", "polarity"] as const).map(key => <td key={key}><Fact fact={mask[key]} rule={key === "polarity" ? undefined : LAYER} label={`${mask.id} ${key}`} guard={facts.guard} onChange={changeFact(["masks", index, key])} /></td>)}</tr>)}</tbody></table>
        <h4>Process rules · width and gap checks available in Device review</h4>{profile.rules.map((rule, index) => <div className="process-rule" key={rule.id}><strong>{rule.description}</strong><Fact fact={rule.valueUm} rule={POSITIVE["µm"]} label={rule.id} guard={facts.guard} onChange={changeFact(["rules", index, "valueUm"])} /></div>)}
        <h4>Lab questions & assumptions</h4><ul>{profile.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
        <details><summary>Edit versioned profile JSON</summary><p>Keep unknown values null. Confirmed values need a document/reference in source. Increment revision when changing process knowledge. Saving validates the schema, positive dimensions and unique mask mappings; it does not approve fabrication.</p><textarea className="process-json" aria-label="Process profile JSON" readOnly={facts.reason !== null} title={facts.reason ?? undefined} value={draft} onChange={event => { setEditing(false); setDraft(event.target.value); }} /><ProblemLine text={reason} /><div className="micro-actions"><button className="micro-primary" disabled={busy || reason !== null} title={reason ?? undefined} onClick={() => void save()}>Validate & save profile</button><button disabled={busy} onClick={() => void load()}>Discard edits & reload</button></div></details>
        <small>Recorded profile SHA-256: {state.sha256}</small>
      </>}
    </div>
  </div></Modal>;
}
