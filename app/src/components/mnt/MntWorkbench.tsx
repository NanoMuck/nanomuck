import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { mntApi, errorText, type MaterialsLibrary, type ProcessDoc, type ProcessState, type Shape, type ShowcaseProject, type Simulation } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { calcMemory } from "./calcMemory";
import { CalculatorSection } from "./CalculatorSection";
import { MaskSection } from "./MaskSection";
import { MaterialsSection } from "./MaterialsSection";
import { RunSection } from "./RunSection";
import { draftOf, FALLBACK_COLORS, nextRevision, parseJson, Problem, sideWords, useLoad, Warnings, type Draft } from "./shared";
import "./mnt.css";
import { Help } from "../FieldHelp";

type Section = "showcase" | "process" | "calculators" | "materials" | "masks" | "runs";
const SECTIONS: [Section, string, string][] = [
  ["showcase", "Projects", "Ten example projects to start from"], ["process", "Process", "The steps in the cleanroom, drawn one after the other"],
  ["calculators", "Design", "Calculators with their formula, limits and sources"], ["materials", "Materials", "Material values with their sources"],
  ["masks", "Masks", "Draw and check the patterns and write the GDS file"], ["runs", "Make", "Run cards for the cleanroom"],
];

interface WorkbenchProps {
  project: ProjectInfo; onNative?: (path: string) => void; onOpenMeasurements?: () => void;
  /** Called after the workbench changed the process profile (material adoption), so its owner reloads it. */
  onProfileChanged?: () => Promise<void> | void;
  /** True while the process or the mask set has changes that are not saved, so its owner can ask before closing. */
  onDirty?: (dirty: boolean) => void;
}

/** Another project starts with a fresh workbench: nothing typed or loaded for the old one may appear in it. */
export function MntWorkbench(props: WorkbenchProps) {
  return <Workbench key={props.project.descriptorPath} {...props} />;
}

function Workbench({ project, onNative, onOpenMeasurements, onProfileChanged, onDirty }: WorkbenchProps) {
  const [section, setSection] = useState<Section>("showcase");
  const [library, libraryError, reloadLibrary] = useLoad<MaterialsLibrary>(() => mntApi.materials(), []);
  // Unsaved edits live here, so that looking something up in another section does not lose them.
  const [processDraft, setProcessDraft] = useState<Draft | null>(null);
  const [maskDraft, setMaskDraft] = useState<Draft | null>(null);
  const [calculator] = useState(() => calcMemory(project.descriptorPath));
  const dirty = Boolean(processDraft || maskDraft);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => { report.current?.(dirty); }, [dirty]);
  useEffect(() => () => report.current?.(false), []);
  const colors = useMemo(() => Object.fromEntries((library?.materials ?? []).map(m => [m.id, m.color])), [library]);
  const names = useMemo(() => Object.fromEntries((library?.materials ?? []).map(m => [m.id, m.name.replace(/ \(.*\)$/, "")])), [library]);
  const openCalculator = (id: string, area: string) => { calculator.current = { ...calculator.current, area, selected: id }; setSection("calculators"); };
  return <div className="mnt-workbench">
    <nav className="micro-tabs" aria-label="Micro and nano stages">{SECTIONS.map(([key, label, help]) => <button key={key} title={help} className={section === key ? "selected" : ""} aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>)}
      {onOpenMeasurements && <button onClick={onOpenMeasurements}>Measure</button>}</nav>
    <p className="runtime-warning"><strong>For learning and planning: nothing here approves a device, a process or a person for the cleanroom.</strong> Every number says where it comes from: formula, simulated, measured or confirmed by the lab.</p>
    {section === "showcase" && <ShowcaseSection project={project} onStarted={() => setSection("process")} onCalculator={openCalculator} />}
    {section === "process" && <ProcessSection project={project} colors={colors} names={names} draft={processDraft} setDraft={setProcessDraft} />}
    {section === "calculators" && <CalculatorSection memory={calculator} project={project} />}
    {section === "materials" && <MaterialsSection project={project} library={library} libraryError={libraryError} reloadLibrary={reloadLibrary} onProfileChanged={onProfileChanged} />}
    {section === "masks" && <MaskSection project={project} onNative={onNative} draft={maskDraft} setDraft={setMaskDraft} />}
    {section === "runs" && <RunSection project={project} />}
  </div>;
}

function ShowcaseSection({ project, onStarted, onCalculator }: { project: ProjectInfo; onStarted: () => void; onCalculator: (id: string, area: string) => void }) {
  const [data, error, reload] = useLoad(() => mntApi.showcase(), []);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const start = async (item: ShowcaseProject) => {
    setMessage(null); setBusy(true);
    try { await mntApi.createProcess(project.descriptorPath, item.id); onStarted(); }
    catch (reason) { setMessage(errorText(reason)); setBusy(false); }
  };
  if (error) return <Problem text={error}><button onClick={reload}>Read again</button></Problem>;
  if (!data) return <p>Reading the example projects…</p>;
  const tools = (items: { id: string; title: string; area: string }[] | undefined, word: string) => items && items.length > 0 && <details><summary>{items.length} {word}{items.length === 1 ? "" : "s"}</summary>
    <ul>{items.map(item => <li key={item.id}><button onClick={() => onCalculator(item.id, item.area)}>{item.title}</button></li>)}</ul></details>;
  return <div><h3>Ten example projects</h3>
    <p>Each project brings its process steps and names the calculators, masks and measurements that belong to it. Start one in a project without a process: an existing process is never overwritten.</p>
    <Problem text={message} />
    <table className="ws-table"><thead><tr><th scope="col">#</th><th scope="col">Project</th><th scope="col">You learn</th><th scope="col">Tools</th><th /></tr></thead><tbody>
      {data.projects.map(item => <tr key={item.id}><td>{item.number}</td><td><strong>{item.title}</strong><small> {item.summary}</small></td><td>{item.teaches}</td>
        <td>{tools(item.calculatorTitles, "calculator")}{tools(item.evaluationTitles, "measurement evaluation")}{item.maskDeviceTitles && item.maskDeviceTitles.length > 0 && <small>Masks: {item.maskDeviceTitles.join(", ")}</small>}</td>
        <td>{item.hasProcess && <button disabled={busy} onClick={() => void start(item)}>Start with this process</button>}</td></tr>)}
    </tbody></table></div>;
}

export type View = "front" | "back" | "all";

/** The smallest size of a drawn part, in units of the picture (a little more than one pixel of the screen). */
const THINNEST = 1.25;
/** The four corners in absolute numbers: neighbours share exactly the same edge. */
const corners = (x0: number, y0: number, x1: number, y1: number) => `M${x0},${y0}H${x1}V${y1}H${x0}Z`;

/** The height (nm) that divides the front side of the wafer from its back side. */
function waferMiddle(simulation: Simulation): number {
  const wafer = simulation.steps[0]?.shapes[0];
  return wafer ? (wafer.z0 + wafer.z1) / 2 : (simulation.zMinNm + simulation.zMaxNm) / 2;
}

/** The parts on the back of the wafer. A film too thin to see belongs to the back when the wafer that is left stands above it
 *  in its own column: below a membrane it lies far above the middle of the wafer. */
export function undersides(simulation: Simulation, shapes: Shape[], thin: number): Set<Shape> {
  const wafer = simulation.steps[0]?.shapes[0], middle = waferMiddle(simulation);
  // Deposited films can be of the same material as the wafer, so its pieces are known by their height.
  const pieces = wafer ? shapes.filter(s => s.material === wafer.material && s.z0 >= wafer.z0 - 1 && s.z1 <= wafer.z1 + 1).sort((a, b) => a.x0 - b.x0) : [];
  return new Set(shapes.filter(s => {
    const x = (s.x0 + s.x1) / 2, z = (s.z0 + s.z1) / 2;
    let above = false;
    if (s.z1 - s.z0 < thin) for (const piece of pieces) {
      if (piece.x0 > x) break;
      if (piece === s || piece.x1 < x) continue;
      if ((piece.z0 + piece.z1) / 2 < z) return false;
      above = true;
    }
    return above || z < middle;
  }));
}

/** The heights (nm) to show. A wafer is about a thousand times thicker than its films, so the front and
 *  the back view look only at the films and the nearby silicon of their side. */
export function heightRange(simulation: Simulation, shapes: Shape[], view: View): [number, number] {
  const full = Math.max(simulation.zMaxNm - simulation.zMinNm, 1);
  const whole: [number, number] = [simulation.zMinNm - 0.02 * full, simulation.zMaxNm + 0.02 * full];
  if (view === "all") return whole;
  const wafer = simulation.steps[0]?.shapes[0];
  const middle = waferMiddle(simulation);
  const front = view === "front";
  let low = Infinity, high = -Infinity;
  for (const s of shapes) {
    const bare = s.material === wafer?.material && !s.doping; // of the wafer only the surface matters
    for (const z of bare ? [front ? s.z1 : s.z0] : [s.z0, s.z1]) {
      if (front ? z < middle : z > middle) continue;
      low = Math.min(low, z); high = Math.max(high, z);
    }
  }
  if (low > high) return whole;
  const span = Math.max(high - low, 200);
  return front ? [low - 0.35 * span, high + 0.15 * span] : [low - 0.15 * span, high + 0.35 * span];
}

export function CrossSection({ simulation, index, colors, names = {}, view = "all" }: { simulation: Simulation; index: number; colors: Record<string, string>; names?: Record<string, string>; view?: View }) {
  const snap = simulation.steps[index];
  const width = 760, height = 300;
  const shapes = snap?.shapes ?? [];
  const [zMin, zMax] = heightRange(simulation, shapes, view);
  const sx = (x: number) => (x / simulation.lengthUm) * width;
  const sz = (z: number) => height - ((Math.max(Math.min(z, zMax), zMin) - zMin) / (zMax - zMin)) * height;
  // One colour per material for the whole process, also when the materials library could not be read.
  const order = useMemo(() => [...new Set(simulation.steps.flatMap(step => step.shapes.map(s => s.material)))], [simulation]);
  const palette = (material: string) => colors[material] ?? FALLBACK_COLORS[order.indexOf(material) % FALLBACK_COLORS.length];
  // A film that is too thin to see grows outwards, away from the wafer, and the outermost film is drawn last:
  // so it hides as little as possible of the films below it.
  const thin = THINNEST * (zMax - zMin) / height, back = undersides(simulation, shapes, thin), onBack = (s: Shape) => back.has(s);
  const inRange = shapes.filter(s => s.z1 > zMin && s.z0 < zMax);
  const visible = [...inRange.filter(onBack).reverse(), ...inRange.filter(s => !onBack(s))];
  const outline = (s: Shape) => onBack(s) ? corners(sx(s.x0), sz(s.z1), Math.max(sx(s.x1), sx(s.x0) + THINNEST), Math.max(sz(s.z0), sz(s.z1) + THINNEST))
    : corners(sx(s.x0), Math.min(sz(s.z1), sz(s.z0) - THINNEST), Math.max(sx(s.x1), sx(s.x0) + THINNEST), sz(s.z0));
  const stretch = (height / ((zMax - zMin) / 1000)) / (width / simulation.lengthUm);
  return <figure className="mnt-section">
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`Cross-section after ${snap?.title ?? "the substrate"}`}>
      <rect width={width} height={height} fill="#fbfbfd" />
      {/* A soft edge between two parts lets the light background through, and a slope of many columns then looks like
          a paler, striped material. With crisp edges and shared corners every pixel belongs to exactly one part. */}
      <g shapeRendering="crispEdges">{visible.map((s, i) => <path key={i} fill={palette(s.material)} d={outline(s)}><title>{`${names[s.material] ?? s.material}${s.doping ? ` (${s.doping}-doped)` : ""}: x ${s.x0.toFixed(2)}–${s.x1.toFixed(2)} µm, height ${s.z0.toFixed(1)}–${s.z1.toFixed(1)} nm`}</title></path>)}</g>
      {visible.map((s, i) => s.doping && <path key={i} className="mnt-doped" fill="none" stroke="#d62728" strokeWidth={0.6} pointerEvents="none" d={corners(sx(s.x0), sz(s.z1), sx(s.x1), sz(s.z0))} />)}
    </svg>
    <figcaption>{[...new Set(visible.map(s => s.material))].map(m => <span key={m} className="mnt-legend"><i style={{ background: palette(m) }} />{names[m] ?? m}</span>)}{visible.some(s => s.doping) && <span className="mnt-legend"><i style={{ borderColor: "#d62728" }} />red outline: doped silicon</span>}
      <small>Shown: {Number(simulation.lengthUm.toPrecision(4))} µm wide, {Number(((zMax - zMin) / 1000).toPrecision(3))} µm high.{stretch > 1.5 ? ` Heights are stretched about ${Number(stretch.toPrecision(2))} times, or the films would be too thin to see.` : stretch < 1 / 1.5 ? ` The width is stretched about ${Number((1 / stretch).toPrecision(2))} times, or this piece would be too narrow to see.` : ""}</small></figcaption>
  </figure>;
}


function ProcessSection({ project, colors, names, draft, setDraft }: { project: ProjectInfo; colors: Record<string, string>; names: Record<string, string>; draft: Draft | null; setDraft: (draft: Draft | null) => void }) {
  const [state, error, reload, setState] = useLoad<ProcessState>(() => mntApi.process(project.descriptorPath), [project.descriptorPath]);
  const [simulation, setSimulation] = useState<{ result: Simulation; unsaved: boolean } | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [index, setIndex] = useState<number | null>(null); // null: the last step
  const [view, setView] = useState<View>("front");
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);
  const list = useRef<HTMLOListElement>(null);
  const draw = async (process: ProcessDoc, unsaved: boolean) => {
    const ticket = ++asked.current; // only the newest question may change the picture
    setSimError(null);
    try { const result = await mntApi.simulate({ process }); if (ticket === asked.current) setSimulation({ result, unsaved }); }
    catch (reason) { if (ticket === asked.current) setSimError(errorText(reason)); }
  };
  useEffect(() => {
    if (!state?.configured || !state.process) return;
    void draw(state.process, false);
    return () => { asked.current += 1; };
  }, [state]);
  const create = async () => {
    setProblem(null); setBusy(true);
    try { setState(await mntApi.createProcess(project.descriptorPath, null)); } catch (reason) { setProblem(errorText(reason)); } finally { setBusy(false); }
  };
  if (error) return <Problem text={error}><button onClick={reload}>Read again</button></Problem>;
  if (!state) return <p>Reading the process…</p>;
  if (!state.configured || !state.process) return <div><p>This project has no process yet. Start one of the example projects (button Projects above) or begin with an empty process.</p><button disabled={busy} onClick={() => void create()}>Create an empty process</button><Problem text={problem} /></div>;
  const saved = state.process;
  const savedText = JSON.stringify(saved, null, 2), text = draft?.text ?? savedText;
  const parsed = parseJson(text);
  const edit = (typed: string) => {
    const next = draftOf(typed, savedText, draft ? draft.sha256 : state.sha256 ?? null);
    setMessage(null); setDraft(next);
    if (draft && !next) void draw(saved, false); // typed back to the saved text: its own drawing again
  };
  const save = async () => {
    if (!draft || !parsed.value) return;
    setMessage(null); setProblem(null); setBusy(true);
    try {
      const next = parsed.value as ProcessDoc;
      if (next.revision === saved.revision) next.revision = nextRevision(saved.revision);
      const done = await mntApi.saveProcess(project.descriptorPath, next, draft.sha256!);
      setDraft(null); setState(done); setMessage(`Saved as revision ${done.process!.revision}. Run cards made from the old process now say so.`);
    } catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  const steps = simulation?.result.steps ?? [];
  const current = Math.max(0, Math.min(index ?? steps.length - 1, steps.length - 1));
  const snap = steps[current];
  const onKey = (event: KeyboardEvent) => {
    const next = { ArrowRight: current + 1, ArrowDown: current + 1, ArrowLeft: current - 1, ArrowUp: current - 1, Home: 0, End: steps.length - 1 }[event.key];
    if (next === undefined || next < 0 || next >= steps.length) return;
    event.preventDefault(); setIndex(next);
    list.current?.querySelectorAll("button")[next]?.focus();
  };
  return <div className="mnt-process">
    <h3>{saved.name} · revision {saved.revision}</h3>
    <p><small>{state.path} · fingerprint {state.digest?.slice(0, 12)}</small></p>
    <Problem text={simError} />
    {steps.length === 1 && <p>This process has no steps yet. Add them in the text below, or start an example project to see how a process looks.</p>}
    {simulation && <>
      <ol className="mnt-steps" ref={list} onKeyDown={onKey} aria-label="Process steps">{steps.map((step, i) => <li key={step.id}><button className={i === current ? "selected" : ""} aria-current={i === current ? "step" : undefined} onClick={() => setIndex(i)}>{i === 0 ? "Bare wafer" : `${i}. ${step.title}${sideWords(step.title, step.side)}`}{step.warnings.length > 0 ? " · warning" : ""}</button></li>)}</ol>
      <div className="micro-actions"><button disabled={current === 0} onClick={() => setIndex(current - 1)}>Previous step</button><button disabled={current >= steps.length - 1} onClick={() => setIndex(current + 1)}>Next step</button>
        <Help id="mnt.view" row><label>Show <select aria-label="Part of the wafer" value={view} onChange={event => setView(event.target.value as View)}><option value="front">the front side</option><option value="back">the back side</option><option value="all">the whole wafer</option></select></label></Help>
        {simulation.unsaved && <span className="state-badge state-review">Drawn from changes that are not saved</span>}</div>
      <CrossSection simulation={simulation.result} index={current} colors={colors} names={names} view={view} />
      {snap && <div aria-live="polite"><p><strong>{snap.title}.</strong> {snap.note}</p>{snap.rule && <p><strong>How it is drawn:</strong> {snap.rule}</p>}
        {(snap.notes ?? []).map((note, i) => <p key={i}>{note}</p>)}<Warnings items={snap.warnings} /></div>}
      <p><small>{simulation.result.scope}</small></p>
    </>}
    <details><summary>Edit the process as text</summary>
      <textarea className="process-json" aria-label="Process JSON" spellCheck={false} value={text} onChange={event => edit(event.target.value)} />
      <Problem text={parsed.error} />
      <div className="micro-actions"><button disabled={!parsed.value || busy} onClick={() => void draw(parsed.value, Boolean(draft))}>Draw without saving</button><button className="micro-primary" disabled={!draft || !parsed.value || busy} onClick={() => void save()}>Save as a new revision</button>
        {draft && <button disabled={busy} onClick={() => { setDraft(null); setMessage(null); setProblem(null); reload(); }}>Discard changes</button>}</div>
    </details>
    {draft && <p><span className="state-badge state-review">The process has changes that are not saved</span></p>}
    <Problem text={problem} />
    {message && <p role="status">{message}</p>}
  </div>;
}
