import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, mntApi, type MaskDeviceSpec, type MaskPreview, type MaskSet, type MaskState } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { ProblemLine } from "../../ui";
import { draftOf, FALLBACK_COLORS, nextRevision, parseJson, Problem, useLoad, Warnings, type Draft } from "./shared";

const STATUS_WORDS: Record<string, string> = { passed: "passed", failed: "failed", review: "to review", not_run: "not run" };
const INFO_WORDS: Record<string, string> = {
  approximateSquares: "squares (about)", squares: "squares", squaresBetweenTaps: "squares between the taps", squaresPerResistor: "squares per resistor",
  backsideOpeningUm: "window on the back (µm)", kohAngleDeg: "side wall angle (°)", freeLengthUm: "free length (µm)", spanUm: "free span (µm)",
  circumferenceUm: "length once around the ring (µm)", fingerPairs: "finger pairs", lengthBetweenPadsUm: "length between the pads (µm)",
  registrationGapUm: "gap of the marks when aligned (µm)", resolutionUm: "smallest shift it shows (µm)", rangeUm: "largest shift it shows (µm)", widthUm: "width (µm)",
  spacingsUm: "gaps between the contacts (µm)", gapsPerSide: "gaps on each side", areaUm2: "area (µm²)", overlapAreaUm2: "area where both plates overlap (µm²)", structure: "shape",
};
const asText = (doc: MaskSet) => JSON.stringify(doc, null, 2);
const layerColor = (index: number) => FALLBACK_COLORS[(index + 3) % FALLBACK_COLORS.length];

/** The mask set with one more device, placed to the right of what is drawn (or in a new row when the field ends). */
export function withDevice(doc: MaskSet, spec: MaskDeviceSpec, drawn: [number, number, number, number][]): { doc: MaskSet; newLayers: string[] } {
  const layers = [...doc.layers];
  const newLayers: string[] = [];
  const roles: Record<string, string> = {};
  for (const role of spec.roles) {
    const known = layers.find(l => l.id === role || l.name?.toLowerCase() === role);
    if (known) { roles[role] = known.id; continue; }
    // A device with one layer uses the first layer. With several, each part needs a mask of its own.
    if (spec.roles.length === 1 && layers.length) { roles[role] = layers[0].id; continue; }
    const name = role[0].toUpperCase() + role.slice(1).replace("-", " ");
    layers.push({ id: role, name, gdsLayer: Math.max(0, ...layers.map(l => l.gdsLayer)) + 1, datatype: 0, polarity: "as-drawn", biasUm: 0, scale: 1 });
    roles[role] = role; newLayers.push(name);
  }
  const ids = new Set(doc.devices.map(d => d.id));
  let number = 1;
  while (ids.has(`${spec.type}-${number}`)) number += 1;
  const gap = 50, [left, bottom, right] = spec.boundsUm ?? [0, 0, 0, 0];
  const field = (doc.field ?? {}) as { widthUm?: number };
  let x = gap, y = gap;
  if (drawn.length) {
    x = Math.max(...drawn.map(b => b[2])) + gap; y = Math.max(gap, Math.min(...drawn.map(b => b[1])));
    if (x + right - left > (field.widthUm ?? 10000)) { x = gap; y = Math.max(...drawn.map(b => b[3])) + gap; }
  }
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const device = { id: `${spec.type}-${number}`, type: spec.type, x: round(x - left), y: round(y - bottom), params: Object.fromEntries(spec.params.map(p => [p.name, p.default])), layers: roles };
  return { doc: { ...doc, layers, devices: [...doc.devices, device] }, newLayers };
}

export function MaskSection({ project, onNative, draft, setDraft }: { project: ProjectInfo; onNative?: (path: string) => void; draft: Draft | null; setDraft: (draft: Draft | null) => void }) {
  const [state, error, reload, setState] = useLoad<MaskState>(() => mntApi.masks(project.descriptorPath), [project.descriptorPath]);
  const [lib, libError, reloadLib] = useLoad<{ devices: MaskDeviceSpec[] }>(() => mntApi.maskLibrary(), []);
  /** The picture and the checks with the text they were made from: those of another text must not stand for this one. */
  const [drawn, setDrawn] = useState<{ result: MaskPreview; of: string } | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [type, setType] = useState("resistor");
  const [problem, setProblem] = useState<string | null>(null);
  /** What was done. With `gds`: the file that was written, so that it can be opened. */
  const [message, setMessage] = useState<{ text: string; gds?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);
  const look = useCallback(async (doc: MaskSet) => {
    const ticket = ++asked.current; // only the newest question may change the picture
    const of = asText(doc);
    setProblem(null); setDrawing(true);
    try { const result = await mntApi.previewMasks(doc); if (ticket === asked.current) setDrawn({ result, of }); }
    catch (reason) { if (ticket === asked.current) setProblem(errorText(reason)); }
    finally { if (ticket === asked.current) setDrawing(false); }
  }, []);
  const unsaved = useRef(draft);
  unsaved.current = draft;
  useEffect(() => {
    if (!state) return;
    void look((unsaved.current && parseJson(unsaved.current.text).value) ?? state.maskset);
    return () => { asked.current += 1; };
  }, [state, look]);
  if (error || libError) return <Problem text={error ?? libError}><button onClick={() => { reload(); reloadLib(); }}>Read again</button></Problem>;
  if (!state || !lib) return <p>Reading the mask set…</p>;
  const saved = asText(state.maskset), text = draft?.text ?? saved;
  const parsed = parseJson(text);
  const preview = drawn?.result, otherText = drawn !== null && drawn.of !== (parsed.error ? null : asText(parsed.value));
  const edit = (typed: string) => {
    const next = draftOf(typed, saved, draft ? draft.sha256 : state.sha256 ?? null);
    setMessage(null); setDraft(next);
    if (draft && !next) void look(state.maskset); // typed back to the saved text: its own checks again
  };
  const addDevice = () => {
    const spec = lib.devices.find(d => d.type === type);
    if (!spec || !Array.isArray(parsed.value?.layers) || !Array.isArray(parsed.value?.devices)) return;
    const added = withDevice(parsed.value, spec, preview?.layers.flatMap(l => l.bounds ? [l.bounds] : []) ?? []);
    edit(JSON.stringify(added.doc, null, 2));
    setMessage({ text: `${spec.title} added.${added.newLayers.length ? ` New layers: ${added.newLayers.join(", ")}.` : ""} Change its sizes in the text below, then save.` });
    void look(added.doc);
  };
  const save = async () => {
    if (!parsed.value) return;
    setMessage(null); setProblem(null); setBusy(true);
    try {
      const doc = parsed.value as MaskSet;
      if (state.configured && doc.revision === state.maskset.revision) doc.revision = nextRevision(doc.revision);
      const next = await mntApi.saveMasks(project.descriptorPath, doc, draft ? draft.sha256 : state.sha256 ?? null);
      setDraft(null); setState(next); setMessage({ text: `Mask set saved as revision ${next.maskset.revision}.` });
    } catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  const exportSet = async () => {
    setMessage(null); setProblem(null); setBusy(true);
    try {
      const done = await mntApi.exportMasks(project.descriptorPath, state.sha256!);
      const gds = done.artifacts.find(a => a.name.endsWith(".gds"))!;
      setMessage({ text: `The file ${gds.name} is written. It was read back and has the same shapes as your masks. You find it in your project: ${gds.path} · fingerprint ${done.gdsSha256.slice(0, 12)}`, gds: gds.path });
    } catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  const all = preview?.layers.flatMap(l => l.bounds ? [l.bounds] : []) ?? [];
  const box = all.length ? [Math.min(...all.map(b => b[0])), Math.min(...all.map(b => b[1])), Math.max(...all.map(b => b[2])), Math.max(...all.map(b => b[3]))] : null;
  const w = box ? Math.max(box[2] - box[0], 1) : 1, h = box ? Math.max(box[3] - box[1], 1) : 1;
  return <div className="mnt-masks">
    <div className="micro-actions"><select aria-label="Device type" value={type} onChange={event => setType(event.target.value)}>{lib.devices.map(d => <option key={d.type} value={d.type}>{d.title}</option>)}</select><button disabled={!parsed.value || busy} onClick={addDevice}>Add device</button>
      <button className="micro-primary" disabled={!parsed.value || busy || (state.configured && !draft)} onClick={() => void save()}>Save mask set</button>
      <button disabled={!state.configured || Boolean(draft) || busy} title={draft || !state.configured ? "Save the mask set first: the export writes the saved version" : undefined} onClick={() => void exportSet()}>Export GDS and read back</button>
      {draft && <><span className="state-badge state-review">Not saved yet</span><button disabled={busy} onClick={() => { setDraft(null); setMessage(null); reload(); }}>Discard changes</button></>}</div>
    <Problem text={problem ?? parsed.error} />
    {message && <p role="status">{message.text}{message.gds && onNative && <> <button onClick={() => onNative(message.gds!)}>Open in KLayout</button></>}</p>}
    <ProblemLine text={otherText ? `Not up to date: the picture and the checks below are from another text. ${drawing ? "The new ones are being made." : parsed.error ? "Correct the text first." : "Press Draw and check without saving."}` : null} />
    {preview && <>
      {box ? <svg viewBox={`${box[0] - 0.05 * w} ${-box[3] - 0.05 * h} ${1.1 * w} ${1.1 * h}`} width="100%" height="320" role="img" aria-label="Mask preview">
        {preview.layers.map((layer, li) => layer.polygons.map((p, pi) => <path key={`${li}-${pi}`} fillRule="evenodd" fill={layerColor(li)} fillOpacity={0.55} stroke="#333" strokeWidth={w / 2000}
          d={[p.hull, ...p.holes].map(ring => `M${ring.map(([x, y]) => `${x},${-y}`).join("L")}Z`).join("")} />))}
        {preview.checks.filter(c => c.status === "failed").flatMap(c => (c.markers ?? []).map((m, i) => <rect key={`${c.id}-${i}`} x={m[0] - w / 400} y={-m[3] - w / 400} width={m[2] - m[0] + w / 200} height={m[3] - m[1] + w / 200} fill="none" stroke="#d62728" strokeWidth={w / 600}><title>{c.id}</title></rect>))}</svg>
        : <p>Nothing is drawn yet. Choose a device above and press Add device.</p>}
      <table className="ws-table"><thead><tr><th scope="col">Layer</th><th scope="col">Name</th><th scope="col">Number in the GDS file</th><th scope="col">Shapes</th></tr></thead><tbody>{preview.layers.map((layer, li) => <tr key={layer.id}><td><i className="mnt-swatch" style={{ background: layerColor(li) }} /> {layer.id}</td><td>{layer.name}</td><td>{layer.gds[0]}/{layer.gds[1]}</td><td>{layer.polygonCount}{layer.polygonCount > layer.polygons.length ? ` (first ${layer.polygons.length} shown)` : ""}</td></tr>)}</tbody></table>
      <Warnings items={preview.warnings} />
      {preview.devices.filter(d => d.unmappedRoles.length).map(d => <p key={d.id} className="mnt-warning"><strong>Warning:</strong> {d.id}: these parts have no layer and are not drawn: {d.unmappedRoles.join(", ")}</p>)}
      {preview.checks.length > 0 ? <table className="ws-table"><thead><tr><th scope="col">Rule</th><th scope="col">Layers</th><th scope="col">Result</th><th scope="col">Findings</th></tr></thead><tbody>{preview.checks.map(c => <tr key={c.id}><td>{c.id} ({c.kind}{c.requiredUm !== undefined ? `, at least ${Number(c.requiredUm.toPrecision(6))} µm` : ""})</td><td>{c.layer}{c.other ? ` / ${c.other}` : ""}</td><td><span className={`state-badge state-${c.status}`}>{STATUS_WORDS[c.status] ?? c.status}</span></td><td>{c.count}{c.detail ? <small> {c.detail}</small> : null}</td></tr>)}</tbody></table>
        : <p><small>This mask set has no rules yet, so no distances were checked. Ask your lab for its smallest line width and gap and add them under "rules" below.</small></p>}
      {preview.devices.length > 0 && <details><summary>What the devices are</summary><ul>{preview.devices.map(d => <li key={d.id}><strong>{d.id}</strong> {Object.entries(d.info).map(([key, value]) => key === "note" || key === "volumeNote" ? String(value) : `${INFO_WORDS[key] ?? key}: ${typeof value === "number" ? Number(value.toPrecision(6)) : Array.isArray(value) ? value.join(", ") : String(value)}`).join(" · ")}</li>)}</ul></details>}
      {preview.wafer && <p>Wafer map: {preview.wafer.count} whole chips fit inside the usable circle of the wafer.</p>}</>}
    <details><summary>Edit the mask set as text (layers, devices, rules, wafer)</summary><textarea className="process-json" aria-label="Mask set JSON" spellCheck={false} value={text} onChange={event => edit(event.target.value)} />
      <button disabled={!parsed.value} onClick={() => void look(parsed.value)}>Draw and check without saving</button></details>
  </div>;
}
