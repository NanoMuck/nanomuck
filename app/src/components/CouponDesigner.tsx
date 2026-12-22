import { useEffect, useState } from "react";
import { api } from "../api/client";
import { errorText } from "../api/mntClient";
import { changedRow, rowKey } from "../ide/rowKeys";
import type { JobArtifact, ProjectInfo } from "../types";
import { Answer, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { DEVICE_LIMITS, MaskCanvas, MissingMask, olderSizes, type DevicePreview, type MicroDevice } from "./MicrofabricationDesigner";
import type { ProcessProfileState } from "./MicrofabricationPanel";
import { Help } from "./FieldHelp";
import { MeasuredValues } from "./MeasuredValues";
import { NextRevision, revisionAfter, ruleBadge } from "./mnt/shared";
import "./mnt/mnt.css";

export interface CouponSpec {
  schemaVersion: 1; revision: string; columns: number; separationUm: number;
  layer: number; datatype: number; labelLayer: number; labelDatatype: number;
  devices: { id: string; device: MicroDevice }[];
}
export interface CouponState { configured: boolean; fabricationApproved: false; coupon: CouponSpec; path?: string; sha256?: string }
export interface CouponDevice {
  id: string; row: number; column: number; boundsUm: number[]; squares: number;
  estimatedResistanceOhm: number | null; pads: { id: string; centreUm: number[] }[]; device: MicroDevice;
}
export interface CouponPreview {
  polygons: number[][][]; bounds: number[]; devices: CouponDevice[]; pitchUm: number[];
  checks: DevicePreview["checks"]; layer: number; datatype: number; profileSha256: string;
  limitations: string[]; fabricationApproved: false; tool: string;
}
export interface CouponExport { id: string; artifacts: JobArtifact[]; geometry: CouponPreview; fabricationApproved: false }

const COLUMNS = [["widthUm", "Width µm"], ["gapUm", "Gap µm"], ["lengthUm", "Leg µm"], ["legs", "Legs"], ["padUm", "Pad µm"], ["leadUm", "Lead µm"]] as const;
/** What the mask file takes as the name of a device. */
const NAME = /^[A-Z][A-Z0-9_]{0,23}$/;
const um = (value: number) => Number(value.toFixed(3)).toString();

/** Next free device ID (R01, R02, …). */
export function nextDeviceId(ids: string[]): string {
  for (let n = 1; ; n++) { const id = `R${n.toString().padStart(2, "0")}`; if (!ids.includes(id)) return id; }
}

/** An array of resistor variants on one mask, its measurement map and a recorded review
 * package. The GDS layer comes from the process profile's mask; labels are annotation text. */
export function CouponDesigner({ project, process, onSaved, onNative, onResults, onDirty, onProfileChanged }: {
  project: ProjectInfo; process: ProcessProfileState; onSaved: (project: ProjectInfo) => Promise<void>;
  onNative: (path: string) => void; onResults: (job: string) => void; onDirty: (dirty: boolean) => void;
  /** Called after a measured value was written into the process profile. */
  onProfileChanged?: () => Promise<void> | void;
}) {
  const [saved, setSaved] = useState<CouponState | null>(null);
  const [spec, setSpec] = useState<CouponSpec | null>(null);
  const [preview, setPreview] = useState<CouponPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null); // why the service did not draw the sizes in the form
  const numbers = useNumberProblems(), cells = useNumberProblems();
  const badName = spec?.devices.find(item => !NAME.test(item.id));
  const tableProblem = cells.reason ?? (badName ? `Name ${badName.id || "(empty)"}: Start with a capital letter. Use only capital letters, digits and _, at most 24.` : null);
  const unfit = numbers.reason ?? tableProblem, problem = unfit ?? refused;
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const [exported, setExported] = useState<CouponExport | null>(null);
  const [done, setDone] = useState<string | null>(null); // the save that worked, said until something is typed
  // Layer/datatype are set by the daemon from the profile; compare the editable part only.
  const editable = (value: CouponSpec | null) => value && JSON.stringify({ ...value, layer: 0, datatype: 0 });
  const typed = Boolean(saved && (unfit !== null || editable(spec) !== editable(saved.coupon))), dirty = Boolean(saved && !saved.configured) || typed;
  useEffect(() => { onDirty(Boolean(saved?.configured) && dirty); return () => onDirty(false); }, [dirty, saved, onDirty]);
  const accept = (state: CouponState) => { setSaved(state); setSpec(state.coupon); setExported(null); setDone(null); numbers.reset(); cells.reset(); };
  useEffect(() => {
    let live = true;
    void api.microCoupon(project.descriptorPath).then(state => { if (live) accept(state); }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [project.descriptorPath]);
  useEffect(() => {
    if (!spec || unfit) { setPreviewing(false); return; }
    let live = true;
    setPreviewing(true);
    const timer = window.setTimeout(() => {
      void api.previewMicroCoupon(project.descriptorPath, spec).then(result => { if (live) { setPreview(result); setError(null); setRefused(null); setPreviewing(false); } })
        .catch(reason => { if (live) { setRefused(errorText(reason)); setPreviewing(false); } });
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [spec, project.descriptorPath, process.sha256, unfit]);

  const change = (next: CouponSpec) => { setSpec(next); setExported(null); setDone(null); };
  const setDevice = (index: number, patch: Partial<MicroDevice>) => spec && change({ ...spec, devices: spec.devices.map((item, i) => i === index ? changedRow(item, { device: { ...item.device, ...patch } }) : item) });
  const setSheet = (patch: Partial<MicroDevice>) => spec && change({ ...spec, devices: spec.devices.map(item => changedRow(item, { device: { ...item.device, ...patch } })) });
  const save = async () => {
    if (!spec) return;
    setBusy(true); setError(null);
    const { revision, because } = saved?.configured ? revisionAfter(saved.coupon.revision, spec.revision) : { revision: spec.revision, because: "" };
    try { accept(await api.saveMicroCoupon(project.descriptorPath, { ...spec, revision }, saved?.sha256 ?? "")); setDone(`Coupon saved as revision ${revision}${because}.`); await onSaved(await api.openProject(project.descriptorPath)); }
    catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  };
  const exportReview = async () => {
    if (!saved?.sha256 || !process.sha256) return;
    setBusy(true); setError(null);
    try { setExported(await api.exportMicroCoupon(project.descriptorPath, process.sha256, saved.sha256)); await onSaved(await api.openProject(project.descriptorPath)); }
    catch (reason) { setError(String(reason)); } finally { setBusy(false); }
  };
  if (!spec) return <p role="status">{error ?? "Loading the test coupon…"}</p>;
  const first = spec.devices[0]?.device;
  const bounds = preview?.bounds ?? [0, 0, 1000, 1000];
  const margin = Math.max(40, (bounds[2] - bounds[0]) * 0.03);
  const highlighted = preview?.checks.find(check => check.id === selection)?.markers ?? [];
  const failed = preview?.checks.some(check => check.status === "failed");

  return <div className="micro-designer coupon-designer">
    <div className="micro-actions"><div><strong>Resistor test coupon</strong><small>{spec.devices.length} variants on one mask · measurement map · exploratory review package</small></div>
      <span className={`state-badge state-${typed ? "review" : "not_run"}`}>{typed ? "Not saved yet" : saved?.configured ? "Saved" : "Example values"}</span>
      <button disabled={busy || previewing || !preview || !dirty || problem !== null} title={problem ?? undefined} onClick={() => void save()}>Save coupon</button>
      <button className="micro-primary" disabled={busy || dirty || problem !== null || !saved?.configured} title={problem ?? (dirty || !saved?.configured ? "Save the coupon first: the package records the saved file" : undefined)} onClick={() => void exportReview()}>Export review package</button></div>
    <Answer tone="error" className="runtime-error" text={error ?? refused} still={error === null} />
    <Answer tone="done" text={done} />
    <Answer tone="done" className="micro-export" text={exported?.id ?? null}>{exported && <><div><strong>Review package recorded · {exported.id}</strong>
      <p>Coupon GDS, measurement CSV, review JSON, geometry checks and SHA-256 fingerprints. Not a production mask; not approved for fabrication.</p></div>
      <button className="micro-primary" onClick={() => onNative(exported.artifacts.find(file => file.name === "coupon.gds")!.path)}>Open GDS in KLayout</button>
      <button onClick={() => onResults(exported.id)}>Show in Results</button></>}</Answer>
    <div className="micro-design-grid">
      <aside className="micro-parameters" aria-label="Coupon parameters"><h3>Array</h3>
        <Help id="micro.revision"><label>Coupon revision<input aria-label="Coupon revision" value={spec.revision} onChange={event => change({ ...spec, revision: event.target.value })} /></label></Help>
        {typed && saved?.configured && <NextRevision saved={saved.coupon.revision} typed={spec.revision} />}
        <Help id="coupon.columns"><label>Columns<NumberInput label="Coupon columns" whole min={1} max={16} value={spec.columns} onValue={columns => change({ ...spec, columns })} {...numbers.guard} /></label></Help>
        <Help id="coupon.separation"><label>Separation between devices (µm)<NumberInput label="Device separation" min={1} max={10000} unit="µm" value={spec.separationUm} onValue={separationUm => change({ ...spec, separationUm })} {...numbers.guard} /></label></Help>
        <Help id="micro.mask"><label>Mask<select aria-label="Coupon mask" value={first?.maskId} onChange={event => setSheet({ maskId: event.target.value })}><MissingMask id={first?.maskId} process={process} />{process.profile?.masks.map(mask => <option key={mask.id} value={mask.id}>{mask.id}</option>)}</select></label></Help>
        <small>GDS layer {preview ? `${preview.layer}/${preview.datatype}` : "—"} comes from the process profile's mask assignment.</small>
        <Help id="coupon.label"><label>Label layer / datatype<div className="micro-unit-input"><NumberInput label="Label layer" whole min={0} max={65535} value={spec.labelLayer} onValue={labelLayer => change({ ...spec, labelLayer })} {...numbers.guard} /><NumberInput label="Label datatype" whole min={0} max={65535} value={spec.labelDatatype} onValue={labelDatatype => change({ ...spec, labelDatatype })} {...numbers.guard} /></div></label></Help>
        <small>Device IDs are GDS text on this annotation layer, not patterned lettering.</small>
        <h3>Resistance estimate</h3>
        <Help id="micro.sheet"><label>Sheet resistance (Ω/□), all devices<NumberInput label="Coupon sheet resistance" above={0} max={1000000} unit="Ω/□" optional value={first?.sheetResistanceOhm} placeholder="Unknown — no estimate" onValue={sheetResistanceOhm => setSheet({ sheetResistanceOhm })} {...numbers.guard} /></label></Help>
        <Help id="micro.sheetSource"><label>Source / assumption<input aria-label="Coupon sheet resistance source" value={first?.sheetSource ?? ""} placeholder="Measured film, paper, or stated assumption" onChange={event => setSheet({ sheetSource: event.target.value })} /></label></Help>
      </aside>
      <div className="micro-design-main">
        <div className="micro-preview-toolbar"><strong>Coupon geometry · µm</strong><span>{previewing ? "Updating…" : preview?.tool}</span></div>
        <MaskCanvas busy={previewing} problem={problem}>{preview && <svg role="img" aria-label="Coupon mask preview" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" viewBox={`${bounds[0] - margin} ${-bounds[3] - margin} ${bounds[2] - bounds[0] + 2 * margin} ${bounds[3] - bounds[1] + 2 * margin}`}>
          <g transform="scale(1,-1)">
            {preview.polygons.map((polygon, index) => <polygon key={index} points={polygon.map(point => point.join(",")).join(" ")} className="micro-conductor" />)}
            {highlighted.map((box, index) => <rect key={index} x={box[0] - 2} y={box[1] - 2} width={Math.max(4, box[2] - box[0] + 4)} height={Math.max(4, box[3] - box[1] + 4)} className="micro-violation" />)}
          </g>
          {preview.devices.map(item => <text key={item.id} x={item.boundsUm[0]} y={-item.boundsUm[1] + margin * 0.6} className="coupon-label" fontSize={margin * 0.5}>{item.id}</text>)}
        </svg>}</MaskCanvas>
        {preview && <div style={olderSizes(problem)}><h3>Geometry checks <small>Whole array, so devices placed too close are caught too. Click a finding to highlight it.</small></h3>
          <div className="micro-checks">{preview.checks.map(check => <button className={selection === check.id ? "selected" : ""} key={check.id} onClick={() => setSelection(check.id)}><span className={ruleBadge(check.status, check.count)}>{check.status.replaceAll("_", " ")}</span><strong>{check.label}</strong><small>{check.limitUm !== undefined ? `${check.limitUm} µm · ${check.count ?? 0} finding(s)${check.status === "review" ? " · the lab has not confirmed the value" : ""}` : check.detail}</small></button>)}</div>
          {failed && <p className="runtime-error">A geometry check fails: the package can still be exported for review, and records the failure.</p>}</div>}
      </div>
    </div>
    <h3>Devices and measurement map</h3>
    <div className="wide-table" role="region" aria-label="Devices and measurement map" tabIndex={0}>
        <table className="ws-table coupon-table"><thead><tr><th>ID</th>{COLUMNS.map(([, label]) => <th key={label}>{label}</th>)}<th>Pad A (µm)</th><th>Pad B (µm)</th><th>Squares</th><th>Est. R (Ω)</th><th /></tr></thead><tbody>
          {spec.devices.map((item, index) => { const row = problem ? undefined : preview?.devices.find(entry => entry.id === item.id); return <tr key={rowKey(item)}>
            <td><input aria-label={`Device ${index + 1} ID`} aria-invalid={!NAME.test(item.id) || undefined} value={item.id} onChange={event => change({ ...spec, devices: spec.devices.map((entry, i) => i === index ? changedRow(entry, { id: event.target.value.toUpperCase() }) : entry) })} /></td>
            {COLUMNS.map(([key, label]) => <td key={key}><NumberInput label={`${item.id} ${label}`} {...DEVICE_LIMITS[key]} note={false} value={item.device[key]} onValue={value => setDevice(index, { [key]: value })} {...cells.guard} /></td>)}
            <td>{row ? row.pads[0].centreUm.map(um).join(", ") : "—"}</td><td>{row ? row.pads[1].centreUm.map(um).join(", ") : "—"}</td>
            <td>{row ? row.squares.toFixed(1) : "—"}</td><td>{row?.estimatedResistanceOhm == null ? "—" : row.estimatedResistanceOhm.toFixed(1)}</td>
            <td><button aria-label={`Remove ${item.id}`} disabled={spec.devices.length === 1} onClick={() => change({ ...spec, devices: spec.devices.filter((_, i) => i !== index) })}>Remove</button></td>
          </tr>; })}
        </tbody></table></div>
    <ProblemLine text={tableProblem} />
    <button disabled={spec.devices.length >= 64} onClick={() => change({ ...spec, devices: [...spec.devices, { id: nextDeviceId(spec.devices.map(item => item.id)), device: structuredClone(spec.devices.at(-1)!.device) }] })}>Add device</button>
    <small>Pad centres are in the coupon's coordinates (µm), the same as the exported measurements.csv. Estimates are centreline length / width × sheet resistance: no contacts, pad spreading, corners, heating or TCR.</small>
    <MeasuredValues project={project} process={process} saved={saved?.configured === true} couponSha256={saved?.sha256} onProfileChanged={onProfileChanged} />
    {preview && <details><summary>Limitations recorded in the package</summary><ul>{preview.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}
  </div>;
}
