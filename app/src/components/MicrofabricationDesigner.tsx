import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { errorText } from "../api/mntClient";
import type { ProjectInfo, JobArtifact } from "../types";
import type { ProcessProfileState } from "./MicrofabricationPanel";
import { ask } from "../ide/ask";
import { Answer, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { Help } from "./FieldHelp";
import { NextRevision, revisionAfter, ruleBadge } from "./mnt/shared";

export interface MicroDevice {
  schemaVersion: 1; kind: "serpentine-resistor"; revision: string; maskId: string;
  widthUm: number; gapUm: number; lengthUm: number; legs: number; padUm: number; leadUm: number;
  sheetResistanceOhm: number | null; sheetSource: string;
}
export interface DeviceState { configured: boolean; device: MicroDevice; path?: string; sha256?: string }
export interface DevicePreview {
  polygons: number[][][]; bounds: number[]; fabricationApproved: false; tool: string; dbuUm: number;
  profileSha256: string; estimateScope: string;
  metrics: { trackLengthUm: number; squares: number; areaUm2: number; resistanceOhm: number | null };
  checks: { id: string; label: string; status: string; sourceStatus: string; count?: number; limitUm?: number; detail: string; markers: number[][] }[];
}
export interface DeviceExport { id: string; artifacts: JobArtifact[]; geometry: DevicePreview; fabricationApproved: false }
/** The limits of schemas/microfabrication-device.schema.json. */
export const DEVICE_LIMITS = {
  widthUm: { min: 0.01, max: 1000, unit: "µm" }, gapUm: { min: 0.01, max: 1000, unit: "µm" }, lengthUm: { min: 1, max: 10000, unit: "µm" },
  legs: { min: 2, max: 64, whole: true }, padUm: { min: 1, max: 2000, unit: "µm" }, leadUm: { min: 0.01, max: 2000, unit: "µm" },
} as const;
const dimensions = [
  ["widthUm", "Track width", "µm"], ["gapUm", "Track gap", "µm"],
  ["lengthUm", "Leg length", "µm"], ["legs", "Number of legs", ""],
  ["padUm", "Contact pad size", "µm"], ["leadUm", "Contact lead length", "µm"],
] as const;

/** Whether the saved values may take the place of what is in the form: without a question when nothing was typed. */
export const mayLoadSaved = async (unsaved: boolean): Promise<boolean> => !unsaved || await ask({
  title: "Load the saved values?", message: "The changes you typed are lost.", yes: "Load the saved values", no: "Keep my changes", danger: "yes" }) === "yes";

/** The mask of a device that the profile no longer has. Without it the list would show the first mask as if it were chosen. */
export function MissingMask({ id, process }: { id: string | undefined; process: ProcessProfileState }) {
  return !id || !process.profile || process.profile.masks.some(mask => mask.id === id) ? null : <option value={id}>{id} (not in the profile)</option>;
}

/** What was worked out for the last sizes that could be drawn: pale while the sizes in the form are others. */
export const olderSizes = (problem: string | null) => problem ? { opacity: .45 } : undefined;
/** The last drawing, with the reason over it when it is not the one of the form. */
export function MaskCanvas({ busy, problem, children }: { busy: boolean; problem: string | null; children: ReactNode }) {
  return <><ProblemLine text={problem && `Not up to date: ${problem}`} />
    <div className="micro-canvas" aria-busy={busy} data-stale={problem ? "" : undefined} style={olderSizes(problem)}>{children}</div></>;
}

export function MicrofabricationDesigner({ project, process, onSaved, onNative, onDirty }: {
  project: ProjectInfo; process: ProcessProfileState; onSaved: (project: ProjectInfo) => Promise<void>;
  onNative: (path: string) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [saved, setSaved] = useState<DeviceState | null>(null);
  const [device, setDevice] = useState<MicroDevice | null>(null);
  const [preview, setPreview] = useState<DevicePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null); // why the service did not draw the sizes in the form
  const numbers = useNumberProblems();
  const problem = numbers.reason ?? refused;
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [selection, setSelection] = useState<string | null>(null);
  const [exported, setExported] = useState<DeviceExport | null>(null);
  const [done, setDone] = useState<string | null>(null); // the save that worked, said until something is typed
  const dirty = saved && (numbers.reason !== null || JSON.stringify(device) !== JSON.stringify(saved.device));
  useEffect(() => { onDirty(!!dirty); return () => onDirty(false); }, [dirty, onDirty]);
  const accept = (state: DeviceState) => { setSaved(state); setDevice(state.device); setExported(null); setDone(null); numbers.reset(); };
  useEffect(() => {
    let live = true;
    void api.microDevice(project.descriptorPath).then(state => { if (live) accept(state); }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [project.descriptorPath]);
  useEffect(() => {
    if (!device || numbers.reason) { setPreviewing(false); return; }
    let live = true;
    setPreviewing(true); setError(null);
    const timer = window.setTimeout(() => {
      void api.previewMicroDevice(project.descriptorPath, device).then(result => {
        if (live) { setPreview(result); setRefused(null); setPreviewing(false); }
      }).catch(reason => { if (live) { setRefused(errorText(reason)); setPreviewing(false); } });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [device, project.descriptorPath, process.sha256, numbers.reason]);
  const update = (key: keyof MicroDevice, value: string | number | null) => {
    setDevice(current => current ? { ...current, [key]: value } : current); setExported(null); setDone(null);
  };
  const reload = async () => {
    if (!await mayLoadSaved(!!dirty)) return;
    try { accept(await api.microDevice(project.descriptorPath)); setError(null); } catch (reason) { setError(String(reason)); }
  };
  const save = async () => {
    if (!device) return;
    setBusy(true); setError(null);
    const { revision, because } = saved?.configured ? revisionAfter(saved.device.revision, device.revision) : { revision: device.revision, because: "" };
    try { accept(await api.saveMicroDevice(project.descriptorPath, { ...device, revision }, saved?.sha256 ?? "")); setDone(`Device saved as revision ${revision}${because}.`); await onSaved(await api.openProject(project.descriptorPath)); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  const exportReview = async () => {
    if (!saved?.sha256 || !process.sha256) return;
    setBusy(true); setError(null);
    try { setExported(await api.exportMicroDevice(project.descriptorPath, process.sha256, saved.sha256)); await onSaved(await api.openProject(project.descriptorPath)); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  if (!device) return <p role="status">{error ?? "Loading device parameters…"}</p>;
  const bounds = preview?.bounds ?? [0, 0, 500, 500];
  const margin = 35;
  const width = bounds[2] - bounds[0] + margin * 2;
  const height = bounds[3] - bounds[1] + margin * 2;
  const highlighted = preview?.checks.find(check => check.id === selection)?.markers ?? [];
  return <div className="micro-designer">
    <div className="micro-actions"><div><strong>Thin-film resistor</strong><small>Single-layer serpentine · exploratory geometry</small></div><span className={`state-badge state-${dirty ? "review" : "not_run"}`}>{dirty ? "Not saved yet" : saved?.configured ? "Saved" : "Example values"}</span><button disabled={busy || previewing || !preview || problem !== null || (!dirty && !!saved?.configured)} title={problem ?? undefined} onClick={() => void save()}>Save device</button><button className="micro-primary" disabled={busy || previewing || !preview || problem !== null || !!dirty || !saved?.configured} title="Save current parameters before creating the immutable review package" onClick={() => void exportReview()}>Export review package</button></div>
    <Answer tone="error" className="runtime-error" text={error ?? refused} still={error === null}>{error ?? refused}<button disabled={busy} onClick={() => void reload()}>{dirty ? "Load the saved values" : "Reload saved device"}</button></Answer>
    <Answer tone="done" text={done} />
    <Answer tone="done" className="micro-export" text={exported?.id ?? null}>{exported && <><div><strong>Review package recorded · {exported.id}</strong><p>GDS + profile snapshot + parameters + check report + SHA-256 fingerprints. Not a production mask.</p></div><button className="micro-primary" onClick={() => onNative(exported.artifacts.find(file => file.name === "device.gds")!.path)}>Open GDS in native KLayout</button><ul>{exported.artifacts.map(file => <li key={file.path}><code>{file.path}</code></li>)}</ul></>}</Answer>
    <div className="micro-design-grid">
      <aside className="micro-parameters" aria-label="Device parameters"><h3>Geometry</h3>
        <Help id="micro.revision"><label>Device revision<input aria-label="Device revision" value={device.revision} onChange={event => update("revision", event.target.value)} /></label></Help>
        {dirty && saved?.configured && <NextRevision saved={saved.device.revision} typed={device.revision} />}<small>Dimensions are illustrative, not lab limits.</small>
        <Help id="micro.mask"><label>Mask layer<select aria-label="Device mask" value={device.maskId} onChange={event => update("maskId", event.target.value)}><MissingMask id={device.maskId} process={process} />{process.profile?.masks.map(mask => <option key={mask.id} value={mask.id}>{mask.id}</option>)}</select></label></Help>
        {dimensions.map(([key, label, unit]) => <Help key={key} id={`micro.${key}`}><label>{label}<div className="micro-unit-input"><NumberInput label={label} {...DEVICE_LIMITS[key]} value={device[key]} onValue={value => update(key, value)} {...numbers.guard} /><span>{unit}</span></div></label></Help>)}
        <h3>Resistance estimate</h3><Help id="micro.sheet"><label>Sheet resistance (Ω/□)<NumberInput label="Sheet resistance" above={0} max={1000000} unit="Ω/□" optional value={device.sheetResistanceOhm} placeholder="Unknown — no estimate" onValue={value => update("sheetResistanceOhm", value)} {...numbers.guard} /></label></Help>
        <Help id="micro.sheetSource"><label>Property source / assumption<input aria-label="Sheet resistance source" value={device.sheetSource} placeholder="Measured film, paper, or stated assumption" onChange={event => update("sheetSource", event.target.value)} /></label></Help>
      </aside>
      <div className="micro-design-main"><div className="micro-preview-toolbar"><strong>Mask geometry · µm</strong><span>{previewing ? "Updating…" : preview?.tool}</span><Help id="micro.zoom" row><label>Zoom<input aria-label="Mask zoom" type="range" min="1" max="4" step="0.1" value={zoom} onChange={event => setZoom(Number(event.target.value))} /></label></Help><button onClick={() => setZoom(1)}>Fit</button></div>
        <MaskCanvas busy={previewing} problem={problem}>{preview && <svg role="img" aria-label="Interactive resistor mask preview" width={`${zoom * 100}%`} height={Math.max(340, 360 * zoom)} viewBox={`${bounds[0] - margin} ${-bounds[3] - margin} ${width} ${height}`}>
          <defs><pattern id="micro-grid" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r="0.6" fill="currentColor" /></pattern></defs>
          <rect x={bounds[0] - margin} y={-bounds[3] - margin} width={width} height={height} fill="url(#micro-grid)" className="micro-grid" />
          <g transform="scale(1,-1)">{preview.polygons.map((polygon, index) => <polygon key={index} points={polygon.map(point => point.join(",")).join(" ")} className="micro-conductor" />)}{highlighted.map((box, index) => <rect key={index} x={box[0] - 1} y={box[1] - 1} width={Math.max(2, box[2] - box[0] + 2)} height={Math.max(2, box[3] - box[1] + 2)} className="micro-violation" />)}</g>
        </svg>}</MaskCanvas>
        {preview && <div style={olderSizes(problem)}><div className="micro-metrics"><div><small>Track length</small><strong>{preview.metrics.trackLengthUm.toFixed(1)} µm</strong></div><div><small>Approximate squares</small><strong>{preview.metrics.squares.toFixed(2)}</strong></div><div><small>Estimated resistance</small><strong>{preview.metrics.resistanceOhm === null ? "Unknown" : `${preview.metrics.resistanceOhm.toFixed(2)} Ω`}</strong></div></div><p className="micro-note">{preview.estimateScope}</p>
          <h3>Geometry checks <small>Click a finding to highlight it</small></h3><div className="micro-checks">{preview.checks.map(check => <button className={selection === check.id ? "selected" : ""} key={check.id} onClick={() => setSelection(check.id)}><span className={ruleBadge(check.status, check.count)}>{check.status.replaceAll("_", " ")}</span><strong>{check.label}</strong><small>{check.limitUm === undefined ? check.detail : `${check.count} findings · ${check.limitUm} µm · ${check.sourceStatus} rule`}</small></button>)}</div><p className="micro-note">Only width and spacing checks are implemented. Unknown rules are not passed. No lab-qualified DRC, release, overlay, polarity or packaging signoff.</p></div>}
      </div>
    </div>
  </div>;
}
