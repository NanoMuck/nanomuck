import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorText, mntApi, type MaskDeviceSpec, type MaskPreview, type MaskSet, type MaskState } from "../../api/mntClient";
import { useTextHistory } from "../../ide/textHistory";
import type { ProjectInfo } from "../../types";
import { Answer, ProblemLine, useNumberProblems } from "../../ui";
import { GdsViewer } from "../GdsViewer";
import type { ProcessFact, ProcessProfile } from "../MicrofabricationPanel";
import { UndoButtons } from "../UndoButtons";
import { DeviceForm, listOf, readableDevices } from "./DeviceForm";
import { maskBounds, maskClient, maskColor, smallestPart } from "./maskPicture";
import { maskText } from "./maskText";
import { useKept } from "./place";
import { draftOf, parseJson, revisionAfter, ruleBadge, Problem, useLoad, Warnings, type Draft } from "./shared";

const STATUS_WORDS: Record<string, string> = { passed: "passed", failed: "failed", review: "to review", not_run: "not run" };
const INFO_WORDS: Record<string, string> = {
  approximateSquares: "squares (about)", squares: "squares", squaresBetweenTaps: "squares between the taps", squaresPerResistor: "squares per resistor",
  backsideOpeningUm: "window on the back (µm)", kohAngleDeg: "side wall angle (°)", freeLengthUm: "free length (µm)", lengthFromOpeningUm: "from the edge of the anchor opening to the tip (µm)", spanUm: "free span (µm)", openingToOpeningUm: "from one anchor opening to the other (µm)", wires: "wires",
  circumferenceUm: "length once around the ring (µm)", fingerPairs: "finger pairs", lengthBetweenPadsUm: "length between the pads (µm)",
  registrationGapUm: "gap of the marks when aligned (µm)", resolutionUm: "smallest shift it shows (µm)", rangeUm: "largest shift it shows (µm)", widthUm: "width (µm)",
  spacingsUm: "gaps between the contacts (µm)", gapsPerSide: "gaps on each side", areaUm2: "area (µm²)", overlapAreaUm2: "area where both plates overlap (µm²)", structure: "shape",
};

type Bounds = [left: number, bottom: number, right: number, top: number];
/** The name and the place of one more device: to the right of what is drawn, or in a new row when the field ends. `bounds`: its outline at (0, 0). */
function freePlace(doc: MaskSet, type: string, [left, bottom, right]: Bounds, drawn: Bounds[]) {
  const ids = new Set(doc.devices.map(d => d.id));
  let number = 1;
  while (ids.has(`${type}-${number}`)) number += 1;
  const gap = 50, field = (doc.field ?? {}) as { widthUm?: number };
  let x = gap, y = gap;
  if (drawn.length) {
    x = Math.max(...drawn.map(b => b[2])) + gap; y = Math.max(gap, Math.min(...drawn.map(b => b[1])));
    if (x + right - left > (field.widthUm ?? 10000)) { x = gap; y = Math.max(...drawn.map(b => b[3])) + gap; }
  }
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { id: `${type}-${number}`, type, x: round(x - left), y: round(y - bottom) };
}

/** The mask set with one more device. */
export function withDevice(doc: MaskSet, spec: MaskDeviceSpec, drawn: Bounds[]): { doc: MaskSet; newLayers: string[] } {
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
  const device = { ...freePlace(doc, spec.type, spec.boundsUm ?? [0, 0, 0, 0], drawn), params: Object.fromEntries(spec.params.map(p => [p.name, p.default])), layers: roles };
  return { doc: { ...doc, layers, devices: [...doc.devices, device] }, newLayers };
}

interface ProfileRule { id: string; kind: string; layer: string; value: ProcessFact }
const PROFILE_RULES = [["minimum-width", "width", "smallest width"], ["minimum-gap", "space", "smallest gap"]] as const;

/** What the profile in tab 01 knows about lines and gaps: its values in words, what it lacks, and a rule of each for every layer. `gone`: the rules that it gave when it knew more. */
export function profileRules(profile: Pick<ProcessProfile, "rules">, layers: { id: string }[]) {
  const facts = PROFILE_RULES.map(([id, kind, words]) => ({ id, kind, words, fact: profile.rules.find(rule => rule.id === id)?.valueUm }));
  const known = facts.filter(item => typeof item.fact?.value === "number"), lacks = facts.filter(item => !known.includes(item));
  return {
    said: known.map(item => `${item.words} ${item.fact!.value} µm`).join(", "),
    lacks: lacks.map(item => `no ${item.words}`).join(" and "),
    gone: layers.flatMap(layer => lacks.map(item => ({ id: `${item.id}-${layer.id}`, kind: item.kind, layer: layer.id, words: `no ${item.words}` }))),
    rules: layers.flatMap(layer => known.map((item): ProfileRule => ({ id: `${item.id}-${layer.id}`, kind: item.kind, layer: layer.id, value: item.fact! }))),
  };
}

/** One more device for the mask set, beside what the picture of just this set shows. */
type Placing = (doc: MaskSet, picture: MaskPreview) => { doc: MaskSet; id: string; said: string } | null;
const NONE: Placing[] = [];
const outlinesOf = (picture: MaskPreview) => picture.layers.flatMap(layer => layer.bounds ? [layer.bounds] : []);

export function MaskSection({ project, onNative, draft, setDraft, profile, onSaved }: { project: ProjectInfo; onNative?: (path: string) => void; draft: Draft | null; setDraft: (draft: Draft | null) => void;
  /** The saved profile of tab 01, when the project has one. */
  profile?: Pick<ProcessProfile, "rules">;
  /** Called after the mask set or its GDS file was written. */
  onSaved?: () => void }) {
  const [state, error, reload, setState] = useLoad<MaskState>(() => mntApi.masks(project.descriptorPath), [project.descriptorPath]);
  const [lib, libError, reloadLib] = useLoad<{ devices: MaskDeviceSpec[] }>(() => mntApi.maskLibrary(), []);
  /** The picture and the checks with the text they were made from: those of another text must not stand for this one. */
  const [drawn, setDrawn] = useState<{ result: MaskPreview; of: string; doc: MaskSet; number: number } | null>(null);
  const client = useMemo(() => drawn && maskClient(drawn.result, drawn.doc), [drawn]);
  const picture = useRef<HTMLDivElement>(null), places = useRef(0);
  /** The place that the picture was moved to, and which finding of a rule it is. */
  const [place, setPlace] = useState<{ box: Bounds; id: number; rule?: string; index: number } | null>(null);
  const show = (box: Bounds, rule?: string, index = 0) => { setPlace({ box, id: ++places.current, rule, index }); picture.current?.scrollIntoView?.({ block: "nearest" }); };
  const [drawing, setDrawing] = useState(false);
  const [type, setType] = useState("resistor");
  /** What went wrong, and where it is said: under the buttons at the top, under the fields, under the button below the text, or on the page when nothing was pressed. */
  const [problem, setProblem] = useState<{ text: string; at: "page" | "top" | "fields" | "text" } | null>(null);
  const [checked, setChecked] = useState(false); // "Draw and check without saving" has drawn the text; the picture is far above
  /** What was done. With `gds`: the file that was written, so that it can be opened. `atRules`: said below the rules and not at the top. */
  const [message, setMessage] = useState<{ text: string; warning?: string; gds?: string; still?: boolean; atRules?: boolean } | null>(null);
  const ruleTable = useRef<HTMLTableElement>(null);
  const [busy, setBusy] = useState(false);
  const [openDevice, setOpenDevice] = useKept(project.descriptorPath, "maskDevice", null);
  const [textOpen, setTextOpen] = useKept(project.descriptorPath, "maskText", false);
  const sizes = useNumberProblems(); // texts in the fields that are no number: the draft does not have them
  const asked = useRef(0), waiting = useRef<number>(undefined);
  /** The devices that are still to be placed. The picture can be of an older text, and then a free place in it is none: they wait for the next one. */
  const [placings, setPlacings] = useState(NONE), toPlace = useRef(placings);
  toPlace.current = placings;
  const look = useCallback(async (doc: MaskSet, at: "page" | "top" | "fields" | "text" = "page") => {
    window.clearTimeout(waiting.current);
    const ticket = ++asked.current; // only the newest question may change the picture
    const of = maskText(doc);
    setProblem(null); setChecked(false); setDrawing(true);
    try { const result = await mntApi.previewMasks(doc); if (ticket === asked.current) { setDrawn({ result, of, doc, number: ticket }); setPlace(null); setChecked(at === "text"); } }
    catch (reason) {
      if (ticket !== asked.current) return;
      const lost = toPlace.current.length;
      setProblem({ text: `${errorText(reason)}${lost ? `${/[.!?]$/.test(errorText(reason)) ? "" : "."} The ${lost > 1 ? "devices were" : "device was"} not added.` : ""}`, at });
      if (lost) { setPlacings(NONE); setMessage(null); }
    }
    finally { if (ticket === asked.current) setDrawing(false); }
  }, []);
  const unsaved = useRef(draft);
  unsaved.current = draft;
  useEffect(() => {
    if (!state) return;
    setPlacings(NONE);
    void look((unsaved.current && parseJson(unsaved.current.text).value) ?? state.maskset);
    return () => { asked.current += 1; window.clearTimeout(waiting.current); };
  }, [state, look]);
  const saved = useMemo(() => state ? maskText(state.maskset) : "", [state]), text = draft?.text ?? saved;
  const parsed = useMemo(() => parseJson(text), [text]), now = useMemo(() => parsed.error ? null : maskText(parsed.value), [parsed]);
  const readable = useMemo(() => readableDevices(parsed.value), [parsed]);
  const edit = (typed: string, back: boolean) => {
    if (!state) return;
    const next = draftOf(typed, saved, draft ? draft.sha256 : state.sha256 ?? null);
    setMessage(null); setProblem(null); setChecked(false); setDraft(next);
    if (draft && !next) void look(state.maskset); // back at the saved text: its own checks again
    else if (back) { const { value } = parseJson(typed); if (value) void look(value); }
  };
  // Another text empties it: Discard, and a save that gives the set a new revision. A first save changes nothing in the text, so its steps stay.
  const history = useTextHistory({ id: project.descriptorPath, text, onChange: edit, onJump: () => undefined });
  useEffect(() => {
    if (!placings.length || drawing || busy) return;
    if (!readable) { setPlacings(NONE); return; }
    if (drawn?.of !== now) { void look(parsed.value, "top"); return; }
    const made = placings[0](readable, drawn!.result);
    setPlacings(before => before.slice(1));
    if (!made) return;
    history.change(maskText(made.doc)); setOpenDevice(made.id);
    setMessage({ text: made.said, still: true }); // the focus stays on the button: the next device may follow
    void look(made.doc, "top");
  });
  if (error || libError) return <Problem text={error ?? libError}><button onClick={() => { reload(); reloadLib(); }}>Read again</button></Problem>;
  if (!state || !lib) return <p>Reading the mask set…</p>;
  const preview = drawn?.result, otherText = drawn !== null && drawn.of !== now;
  const held = busy || placings.length > 0; // a save now would be without the device that was asked for
  /** A change in the fields. The picture follows when the typing stops for a moment. */
  const change = (doc: MaskSet, field: string) => {
    window.clearTimeout(waiting.current); asked.current += 1; setDrawing(true);
    waiting.current = window.setTimeout(() => void look(doc, "fields"), 250);
    history.change(maskText(doc), field);
  };
  const addDevice = () => {
    const spec = lib.devices.find(d => d.type === type);
    if (spec) setPlacings(before => [...before, (doc, picture) => {
      const added = withDevice(doc, spec, outlinesOf(picture));
      return { doc: added.doc, id: added.doc.devices.at(-1)!.id, said: `${spec.title} added.${added.newLayers.length ? ` New layers: ${added.newLayers.join(", ")}.` : ""} Change its sizes in the fields under the picture, then save.` };
    }]);
  };
  const copyDevice = (index: number, spec: MaskDeviceSpec) => {
    const { id } = readable!.devices[index];
    setPlacings(before => [...before, (doc, picture) => {
      const device = doc.devices.find(item => item.id === id);
      if (!device) return null;
      const copy = { ...device, ...freePlace(doc, device.type, picture.devices.find(item => item.id === id)?.boundsUm ?? spec.boundsUm ?? [0, 0, 0, 0], outlinesOf(picture)) };
      return { doc: { ...doc, devices: [...doc.devices, copy] }, id: copy.id, said: `${copy.id} is a copy of ${id}, beside the others.` };
    }]);
  };
  const removeDevice = (index: number) => {
    const doc = readable!, { id } = doc.devices[index], next: MaskSet = { ...doc, devices: doc.devices.filter((_, i) => i !== index) };
    // A later device can get the same name, and it must not count as joined with the partner of this one.
    if (Array.isArray(doc.joined)) next.joined = doc.joined.filter(pair => !(Array.isArray(pair) && pair.includes(id)));
    history.change(maskText(next)); setOpenDevice(null);
    setMessage({ text: `${id} is removed. Undo brings it back.` });
    void look(next, "top");
  };
  const save = async () => {
    if (!parsed.value) return;
    setMessage(null); setProblem(null); setBusy(true);
    try {
      const typed = parsed.value as MaskSet;
      const { revision, because } = state.configured && typeof typed.revision === "string" ? revisionAfter(state.maskset.revision, typed.revision) : { revision: typed.revision, because: "" };
      const doc = { ...typed, revision };
      const next = await mntApi.saveMasks(project.descriptorPath, doc, draft ? draft.sha256 : state.sha256 ?? null);
      setDraft(null); setState(next); setMessage({ text: `Mask set saved as revision ${next.maskset.revision}${because}.` }); onSaved?.();
    } catch (reason) { setProblem({ text: errorText(reason), at: "top" }); }
    finally { setBusy(false); }
  };
  const exportSet = async () => {
    setMessage(null); setProblem(null); setBusy(true);
    try {
      const done = await mntApi.exportMasks(project.descriptorPath, state.sha256!);
      const gds = done.artifacts.find(a => a.name.endsWith(".gds"))!;
      const failed = done.checks.some(rule => rule.status === "failed"), rules = done.rulesSaid ?? "";
      setMessage({ text: `The file ${gds.name} is written. It was read back and has the same shapes as your masks. ${rules && !failed ? `${rules} ` : ""}You find it in your project: ${gds.path} · fingerprint ${done.gdsSha256.slice(0, 12)}`, warning: failed ? rules : undefined, gds: gds.path }); onSaved?.();
    } catch (reason) { setProblem({ text: errorText(reason), at: "top" }); }
    finally { setBusy(false); }
  };
  const layers = listOf(parsed.value, "layers") as MaskSet["layers"] | null, rules = listOf(parsed.value, "rules");
  const offered = profile && layers?.length && rules ? profileRules(profile, layers) : null;
  const own = (rules ?? []) as unknown as ProfileRule[], taken = offered?.rules.map(rule => own.find(item => item.id === rule.id)) ?? [];
  /** They were taken before; since then the profile changed, or a layer came. */
  const changed = taken.some(Boolean) && taken.some((rule, i) => JSON.stringify(rule?.value) !== JSON.stringify(offered!.rules[i].value));
  const offers = Boolean(offered?.said) && (changed || own.length === 0);
  /** Rules that were taken when the profile still had the value. */
  const old = own.filter(rule => typeof rule.value?.value === "number" && offered?.gone.some(({ id, kind, layer }) => rule.id === id && rule.kind === kind && rule.layer === layer)), oldIds = old.map(rule => rule.id).join(", ");
  const takeRules = () => {
    const fresh = offers ? offered!.rules : [], ids = new Set([...fresh, ...old].map(rule => rule.id)), count = layers!.length;
    const next = { ...parsed.value, rules: [...own.filter(rule => !ids.has(rule.id)), ...fresh] } as MaskSet;
    history.change(maskText(next));
    setMessage({ text: [offers && `The rules of the profile are taken for ${count === 1 ? "the layer" : `${count} layers`}.`, old.length && `Taken out: ${oldIds}.`, `Save the mask set to keep ${old.length ? "this" : "them"}.`].filter(Boolean).join(" "), atRules: true });
    void look(next, "top");
  };
  const placeButton = (rule: string, markers: Bounds[], count: number) => {
    const at = place?.rule === rule ? place.index : -1, next = (at + 1) % markers.length;
    return <> <button aria-label={`${at < 0 || markers.length === 1 ? "Show" : "Next place"}: ${rule}`} title="Moves the picture to the place" onClick={() => show(markers[next], rule, next)}>{at < 0 || markers.length === 1 ? "Show" : "Next place"}</button>{at >= 0 && <span role="status"> Place {at + 1} of {count > markers.length ? `the first ${markers.length}` : markers.length}</span>}</>;
  };
  return <div className="mnt-masks" onKeyDown={event => { if (!held) history.onKeyDown(event); }}>
    <div className="micro-actions"><select aria-label="Device type" value={type} onChange={event => setType(event.target.value)}>{lib.devices.map(d => <option key={d.type} value={d.type}>{d.title}</option>)}</select><button disabled={!readable || busy} onClick={addDevice}>Add device</button><UndoButtons history={history} sign={false} blocked={held} />
      <button className="micro-primary" disabled={!parsed.value || held || sizes.reason !== null || (state.configured && !draft)} title={sizes.reason ?? undefined} onClick={() => void save()}>Save mask set</button>
      <button disabled={!state.configured || Boolean(draft) || held || sizes.reason !== null} title={sizes.reason ? sizes.reason : draft || !state.configured ? "Save the mask set first: the export writes the saved version" : undefined} onClick={() => void exportSet()}>Export GDS and read back</button>
      {draft && <><span className="state-badge state-review">Not saved yet</span><button disabled={held} onClick={() => { setDraft(null); setMessage(null); sizes.reset(); reload(); }}>Discard changes</button></>}</div>
    <Answer tone="error" className="runtime-error" text={parsed.error ?? (problem?.at === "page" || problem?.at === "top" ? problem.text : null)} still={parsed.error !== null || problem?.at === "page"} />
    <Answer tone="done" text={message?.atRules ? null : message?.text ?? null} still={message?.still}>{message?.text}{message?.gds && onNative && <> <button onClick={() => onNative(message.gds!)}>Open in KLayout</button></>}
      {message?.warning && <p className="mnt-warning"><strong>Warning:</strong> {message.warning}{preview && preview.checks.length > 0 && <> <button onClick={() => { ruleTable.current?.scrollIntoView?.({ block: "nearest" }); ruleTable.current?.focus({ preventScroll: true }); }}>Show the rules</button></>}</p>}</Answer>
    <ProblemLine text={otherText ? `Not up to date: the picture and the checks below are from another text. ${drawing ? "The new ones are being made." : parsed.error ? "Correct the text first." : "Press Draw and check without saving."}` : null} />
    {preview && (maskBounds(preview) ? <><div className="mnt-picture" ref={picture}><GdsViewer descriptorPath={project.descriptorPath} path="masks" title="Mask drawing" client={client!} revision={String(drawn.number)} focus={place ?? undefined} outlines="Device names" /></div>
          <button title="Moves the picture to the thinnest line of all masks" onClick={() => { const part = smallestPart(preview); if (part) show(part); }}>Show the smallest part</button></>
        : <p>Nothing is drawn yet. Choose a device above and press Add device.</p>)}
    {!readable ? <section className="mnt-devices" aria-label="Devices"><p>Correct the text below first, then the fields come back.</p></section>
      : readable.devices.length > 0 && <DeviceForm doc={readable} specs={lib.devices} open={openDevice} onOpen={setOpenDevice} busy={busy} guard={sizes.guard} onLeave={history.endStep} onCopy={copyDevice} onRemove={removeDevice}
        onChange={(index, device, field) => change({ ...readable, devices: readable.devices.map((item, i) => i === index ? device : item) }, `${device.id} ${field}`)}>
        <Answer tone="error" className="runtime-error" still text={problem?.at === "fields" ? problem.text : null} /></DeviceForm>}
    {preview && <>
      <table className="ws-table"><thead><tr><th scope="col">Layer</th><th scope="col">Name</th><th scope="col">Number in the GDS file</th><th scope="col">Shapes</th></tr></thead><tbody>{preview.layers.map((layer, li) => <tr key={layer.id}><td><i className="mnt-swatch" style={{ background: maskColor(li) }} /> {layer.id}</td><td>{layer.name}</td><td>{layer.gds[0]}/{layer.gds[1]}</td><td>{layer.polygonCount}{layer.polygonCount > layer.polygons.length ? ` (first ${layer.polygons.length} shown)` : ""}</td></tr>)}</tbody></table>
      <Warnings items={preview.warnings} />
      {preview.devices.filter(d => d.unmappedRoles.length).map(d => <p key={d.id} className="mnt-warning"><strong>Warning:</strong> {d.id}: these parts have no layer and are not drawn: {d.unmappedRoles.join(", ")}</p>)}
      {preview.checks.length > 0 ? <table className="ws-table" aria-label="Rules" ref={ruleTable} tabIndex={-1}><thead><tr><th scope="col">Rule</th><th scope="col">Layers</th><th scope="col">Result</th><th scope="col">Findings</th></tr></thead><tbody>{preview.checks.map(c => <tr key={c.id}><td>{c.id} ({c.kind}{c.requiredUm !== undefined ? `, at least ${Number(c.requiredUm.toPrecision(6))} µm` : ""})</td><td>{c.layer}{c.other ? ` / ${c.other}` : ""}</td><td><span className={ruleBadge(c.status, c.count)}>{STATUS_WORDS[c.status] ?? c.status}</span></td><td>{c.count}{c.detail ? <small> {c.detail}</small> : null}{c.markers?.length ? placeButton(c.id, c.markers, c.count) : null}</td></tr>)}</tbody></table>
        : <p><small>This mask set has no rules yet, so no distances were checked. {offered?.said ? `The profile in tab 01 has: ${offered.said}.` : `${offered ? `The profile in tab 01 has ${offered.lacks} yet. ` : ""}Ask your lab for its smallest line width and gap and add them ${offered ? "there, or " : ""}under "rules" below.`}</small></p>}
      {changed && <p><small>Not every layer has the values of the profile in tab 01: {offered!.said}.</small></p>}
      {old.length > 0 && <p><small>The profile in tab 01 has {[...new Set(offered!.gone.filter(item => old.some(rule => rule.id === item.id)).map(item => item.words))].join(" and ")} any more, but this mask set still has the rule{old.length > 1 ? "s" : ""} {oldIds}.</small></p>}
      {(offers || old.length > 0) && <button disabled={held} onClick={takeRules}>{offers ? "Take the rules of the profile" : old.length > 1 ? "Take these rules out" : "Take this rule out"}</button>}
      <Answer tone="done" text={message?.atRules ? message.text : null} />
      {preview.devices.length > 0 && <details><summary>What the devices are</summary><ul>{preview.devices.map(d => <li key={d.id}><strong>{d.id}</strong> {Object.entries(d.info).map(([key, value]) => key === "note" || key === "volumeNote" ? String(value) : `${INFO_WORDS[key] ?? key}: ${typeof value === "number" ? Number(value.toPrecision(6)) : Array.isArray(value) ? value.join(", ") : String(value)}`).join(" · ")}</li>)}</ul></details>}
      {preview.wafer && <p>Wafer map: {preview.wafer.count} whole chips fit inside the usable circle of the wafer.</p>}</>}
    <p><small>A process does not change when you change a mask here. It has its own masks, which you change in Process.</small></p>
    <details open={textOpen} onToggle={event => setTextOpen(event.currentTarget.open)}><summary>Edit the mask set as text (layers, devices, rules, wafer)</summary><textarea className="process-json" aria-label="Mask set JSON" aria-invalid={parsed.error ? true : undefined} spellCheck={false} readOnly={sizes.reason !== null} title={sizes.reason ?? undefined} value={text} onChange={event => history.change(event.target.value, "text")} onBlur={history.endStep} />
      {parsed.error && <small className="ui-field-error">{parsed.error}</small>}
      <button disabled={!parsed.value} onClick={() => void look(parsed.value, "text")}>Draw and check without saving</button>
      <Answer tone="error" className="runtime-error" text={problem?.at === "text" ? problem.text : null} />
      <Answer tone="done" text={checked ? "Drawn and checked: the picture and the rules above are from this text." : null} /></details>
  </div>;
}
