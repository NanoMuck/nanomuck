import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { mntApi, errorText, type MaterialsLibrary, type ProcessDoc, type ProcessState, type Shape, type ShowcaseProject, type Simulation } from "../../api/mntClient";
import { useTextHistory } from "../../ide/textHistory";
import type { ProjectInfo } from "../../types";
import { useGreyFocus } from "../../ui/greyFocus";
import { calcMemory } from "./calcMemory";
import { CalculatorSection } from "./CalculatorSection";
import { MaskSection } from "./MaskSection";
import { MaterialsSection } from "./MaterialsSection";
import { useKept, type Place } from "./place";
import { RunSection } from "./RunSection";
import { StepForm, stepName, withStep, type OpenStep } from "./StepForm";
import { draftOf, ownColors, parseJson, Problem, revisionAfter, sideWords, useLoad, Warnings, type Draft } from "./shared";
import "./mnt.css";
import { Answer } from "../../ui";
import { Help } from "../FieldHelp";
import { UndoButtons } from "../UndoButtons";
import type { ProcessProfile } from "../MicrofabricationPanel";

type Section = Place["section"];
const SECTIONS: [Section, string, string][] = [
  ["showcase", "Projects", "Ten example projects to start from"], ["process", "Process", "The steps in the cleanroom, drawn one after the other"],
  ["calculators", "Design", "Calculators with their formula, limits and sources"], ["materials", "Materials", "Material values with their sources"],
  ["masks", "Masks", "Draw and check the patterns and write the GDS file"], ["runs", "Make", "Run cards for the cleanroom"],
];

interface WorkbenchProps {
  project: ProjectInfo; onNative?: (path: string) => void;
  /** The saved profile of tab 01, when the project has one: the masks can take its rules. */
  profile?: Pick<ProcessProfile, "rules">;
  /** Called after the workbench changed the process profile (material adoption), so its owner reloads it. */
  onProfileChanged?: () => Promise<void> | void;
  /** Called after a process, a mask set, an export or a run card was written, so that the overview of the project is read again. Nothing waits for it. */
  onSaved?: () => void;
  /** True while the process, the mask set or the fields of a step have changes that are not saved, so its owner can ask before closing. */
  onDirty?: (dirty: boolean) => void;
}

/** Another project starts with a fresh workbench: nothing typed or loaded for the old one may appear in it. */
export function MntWorkbench(props: WorkbenchProps) {
  return <Workbench key={props.project.descriptorPath} {...props} />;
}

function Workbench({ project, onNative, onProfileChanged, onSaved, onDirty, profile }: WorkbenchProps) {
  const [section, setSection] = useKept(project.descriptorPath, "section", "showcase");
  const [library, libraryError, reloadLibrary] = useLoad<MaterialsLibrary>(() => mntApi.materials(), []);
  // Unsaved edits live here, so that looking something up in another section does not lose them.
  const [processDraft, setProcessDraft] = useState<Draft | null>(null);
  const [maskDraft, setMaskDraft] = useState<Draft | null>(null);
  const [openStep, setOpenStep] = useState<OpenStep | null>(null);
  const [calculator] = useState(() => calcMemory(project.descriptorPath));
  const dirty = Boolean(processDraft || maskDraft || openStep?.typed);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => { report.current?.(dirty); }, [dirty]);
  useEffect(() => () => report.current?.(false), []);
  const colors = useMemo(() => Object.fromEntries((library?.materials ?? []).map(m => [m.id, m.color])), [library]);
  const names = useMemo(() => Object.fromEntries((library?.materials ?? []).map(m => [m.id, m.name.replace(/ \(.*\)$/, "")])), [library]);
  const openCalculator = (id: string, area: string) => { calculator.current = { ...calculator.current, area, selected: id }; setSection("calculators"); };
  return <div className="mnt-workbench">
    <nav className="micro-tabs" aria-label="Micro and nano stages">{SECTIONS.map(([key, label, help]) => <button key={key} title={help} className={section === key ? "selected" : ""} aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>)}</nav>
    {section === "showcase" && <ShowcaseSection project={project} onStarted={() => { onSaved?.(); setSection("process"); }} onCalculator={openCalculator} />}
    {section === "process" && <ProcessSection project={project} colors={colors} names={names} draft={processDraft} setDraft={setProcessDraft} open={openStep} setOpen={setOpenStep} onSaved={onSaved} />}
    {section === "calculators" && <CalculatorSection memory={calculator} project={project} names={names} />}
    {section === "materials" && <MaterialsSection project={project} library={library} libraryError={libraryError} reloadLibrary={reloadLibrary} onProfileChanged={onProfileChanged} />}
    {section === "masks" && <MaskSection project={project} onNative={onNative} draft={maskDraft} setDraft={setMaskDraft} profile={profile} onSaved={onSaved} />}
    {section === "runs" && <RunSection project={project} onSaved={onSaved} />}
  </div>;
}

function ShowcaseSection({ project, onStarted, onCalculator }: { project: ProjectInfo; onStarted: () => void; onCalculator: (id: string, area: string) => void }) {
  const [data, error, reload] = useLoad(() => mntApi.showcase(), []);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A process is there already. When this cannot be read, the service still refuses: it never writes over one. */
  const [taken, setTaken] = useState(false);
  const why = useId();
  useEffect(() => {
    let live = true;
    void (async () => { try { const { configured } = await mntApi.process(project.descriptorPath); if (live) setTaken(configured); } catch { /* the Process section says it */ } })();
    return () => { live = false; };
  }, [project.descriptorPath]);
  const start = async (item: ShowcaseProject) => {
    if (taken) return;
    setMessage(null); setBusy(true);
    try { await mntApi.createProcess(project.descriptorPath, item.id); onStarted(); }
    catch (reason) { setMessage(errorText(reason)); setBusy(false); }
  };
  if (error) return <Problem text={error}><button onClick={reload}>Read again</button></Problem>;
  if (!data) return <p>Reading the example projects…</p>;
  const tools = (items: { id: string; title: string; area: string }[] | undefined, word: string) => items && items.length > 0 && <details><summary>{items.length} {word}{items.length === 1 ? "" : "s"}</summary>
    <ul>{items.map(item => <li key={item.id}><button onClick={() => onCalculator(item.id, item.area)}>{item.title}</button></li>)}</ul></details>;
  return <div><h3>Ten example projects</h3>
    <p>MNT means micro and nano technology. Each project brings its process steps and names the calculators, masks and measurements that belong to it.</p>
    <p id={why}>{taken ? "This project has a process already. Make a new project to start one of these." : "Start one in a project without a process: an existing process is never overwritten."}</p>
    <Problem text={message} />
    <table className="ws-table"><thead><tr><th scope="col">#</th><th scope="col">Project</th><th scope="col">You learn</th><th scope="col">Tools</th><th /></tr></thead><tbody>
      {data.projects.map(item => <tr key={item.id}><td>{item.number}</td><td><strong>{item.title}</strong><small> {item.summary}</small></td><td>{item.teaches}</td>
        <td>{tools(item.calculatorTitles, "calculator")}{tools(item.evaluationTitles, "measurement evaluation")}{item.maskDeviceTitles && item.maskDeviceTitles.length > 0 && <small>Masks: {item.maskDeviceTitles.join(", ")}</small>}</td>
        <td>{item.hasProcess && <button disabled={busy} aria-disabled={taken || undefined} aria-describedby={taken ? why : undefined} onClick={() => void start(item)}>Start with this process</button>}</td></tr>)}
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
  const palette = useMemo(() => ownColors([...new Set(simulation.steps.flatMap(step => step.shapes.map(s => s.material)))], colors), [simulation, colors]);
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
      <g shapeRendering="crispEdges">{visible.map((s, i) => <path key={i} fill={palette[s.material]} d={outline(s)}><title>{`${names[s.material] ?? s.material}${s.doping ? ` (${s.doping}-doped)` : ""}: x ${s.x0.toFixed(2)}–${s.x1.toFixed(2)} µm, height ${s.z0.toFixed(1)}–${s.z1.toFixed(1)} nm`}</title></path>)}</g>
      {visible.map((s, i) => s.doping && <path key={i} className="mnt-doped" fill="none" stroke="#d62728" strokeWidth={0.6} pointerEvents="none" d={corners(sx(s.x0), sz(s.z1), sx(s.x1), sz(s.z0))} />)}
    </svg>
    <figcaption>{[...new Set(visible.map(s => s.material))].map(m => <span key={m} className="mnt-legend"><i style={{ background: palette[m] }} />{names[m] ?? m}</span>)}{visible.some(s => s.doping) && <span className="mnt-legend"><i style={{ borderColor: "#d62728" }} />red outline: doped silicon</span>}
      <small>Shown: {Number(simulation.lengthUm.toPrecision(4))} µm wide, {Number(((zMax - zMin) / 1000).toPrecision(3))} µm high.{stretch > 1.5 ? ` Heights are stretched about ${Number(stretch.toPrecision(2))} times, or the films would be too thin to see.` : stretch < 1 / 1.5 ? ` The width is stretched about ${Number((1 / stretch).toPrecision(2))} times, or this piece would be too narrow to see.` : ""}</small></figcaption>
  </figure>;
}


function ProcessSection({ project, colors, names, draft, setDraft, open: opened, setOpen, onSaved }: { project: ProjectInfo; colors: Record<string, string>; names: Record<string, string>; draft: Draft | null; setDraft: (draft: Draft | null) => void;
  open: OpenStep | null; setOpen: (open: OpenStep | null) => void; onSaved?: () => void }) {
  const [state, error, reload, setState] = useLoad<ProcessState>(() => mntApi.process(project.descriptorPath), [project.descriptorPath]);
  /** `of`: the process that was drawn. The service has looked at that one, and not at what was typed since. */
  const [simulation, setSimulation] = useState<{ result: Simulation; unsaved: boolean; of: string } | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  /** What came of "Draw without saving", for the place under its button; the picture itself is far above. */
  const [pressed, setPressed] = useState<{ text: string; bad?: boolean } | null>(null);
  const [index, setIndex] = useKept(project.descriptorPath, "step", null); // null: the last step
  const [view, setView] = useKept(project.descriptorPath, "view", "front");
  const [textOpen, setTextOpen] = useKept(project.descriptorPath, "processText", false);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What came of a button that changes the steps. */
  const [stepSaid, setStepSaid] = useState<{ text: string; bad?: boolean; still?: boolean } | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const asked = useRef(0), unsaved = useRef(draft);
  unsaved.current = draft;
  const list = useRef<HTMLOListElement>(null);
  const draw = async (process: ProcessDoc, unsaved: boolean, byButton = false) => {
    const ticket = ++asked.current; // only the newest question may change the picture
    setSimError(null); setPressed(null);
    try {
      const result = await mntApi.simulate({ process });
      if (ticket !== asked.current) return;
      setSimulation({ result, unsaved, of: JSON.stringify(process) });
      if (byButton) setPressed({ text: "Drawn: the picture above is from this text." });
    } catch (reason) {
      if (ticket !== asked.current) return;
      if (byButton) setPressed({ text: errorText(reason), bad: true }); else setSimError(errorText(reason));
    }
  };
  useEffect(() => {
    if (!state?.configured || !state.process) return;
    const typed = unsaved.current && parseJson(unsaved.current.text).value;
    void draw(typed ?? state.process, Boolean(typed));
    return () => { asked.current += 1; };
  }, [state]);
  useEffect(() => { // the list has its own scroll bar: the chosen step stays in sight, and the page does not move
    const box = list.current, item = box?.querySelector<HTMLElement>(".selected")?.parentElement;
    if (!box || !item) return;
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
  }, [index, simulation]);
  const saved = state?.process, savedText = useMemo(() => saved ? JSON.stringify(saved, null, 2) : "", [saved]), text = draft?.text ?? savedText;
  const parsed = useMemo(() => parseJson(text), [text]), now = useMemo(() => JSON.stringify(parsed.value), [parsed]);
  const edit = (typed: string, back = false) => {
    if (!state || !saved) return;
    const next = draftOf(typed, savedText, draft ? draft.sha256 : state.sha256 ?? null);
    setMessage(null); setPressed(null); setStepSaid(null); setDraft(next);
    if (draft && !next) void draw(saved, false); // back at the saved text: its own drawing again
    else if (back) { const { value } = parseJson(typed); if (value) void draw(value, true); }
  };
  const history = useTextHistory({ id: project.descriptorPath, text, onChange: edit, onJump: () => undefined });
  const wasOpen = useRef(false);
  useEffect(() => { // the button that closed the fields went away with them
    if (wasOpen.current && !opened && document.activeElement === document.body) row.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    wasOpen.current = opened !== null;
  }, [opened]);
  useEffect(() => { // the file was changed outside, and the step whose fields are open is gone
    if (opened?.of !== undefined && simulation && !simulation.result.steps.some(step => step.id === opened.of)) setOpen(null);
  }, [opened, simulation]);
  useGreyFocus(button => row.current?.contains(button) ? row.current.querySelector<HTMLElement>("button:not(:disabled)") : null);
  const create = async () => {
    setProblem(null); setBusy(true);
    try { setState(await mntApi.createProcess(project.descriptorPath, null)); onSaved?.(); } catch (reason) { setProblem(errorText(reason)); } finally { setBusy(false); }
  };
  if (error) return <Problem text={error}><button onClick={reload}>Read again</button></Problem>;
  if (!state) return <p>Reading the process…</p>;
  if (!state.configured || !saved) return <div><p>This project has no process yet. Start one of the example projects (button Projects above) or begin with an empty process.</p><button disabled={busy} onClick={() => void create()}>Create an empty process</button><Problem text={problem} /></div>;
  const save = async () => {
    if (!draft || !parsed.value) return;
    setMessage(null); setProblem(null); setBusy(true);
    try {
      const typed = parsed.value as ProcessDoc;
      const { revision, because } = typeof typed.revision === "string" ? revisionAfter(saved.revision, typed.revision) : { revision: typed.revision, because: "" };
      const done = await mntApi.saveProcess(project.descriptorPath, { ...typed, revision }, draft.sha256!);
      setDraft(null); setState(done); setStepSaid(null); setMessage(`Saved as revision ${done.process!.revision}${because}. Run cards made from the old process now say so.`); onSaved?.();
    } catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  const steps = simulation?.result.steps ?? [];
  const current = Math.max(0, Math.min(index ?? steps.length - 1, steps.length - 1));
  const snap = steps[current];
  // The buttons and the fields work on the text, and only on one that the service could draw: any other can hold anything.
  const doc = simulation && steps.length > 0 && simulation.of === now ? parsed.value as ProcessDoc : null;
  const open = opened && doc && (opened.of === undefined || doc.steps.some(step => step.id === opened.of)) ? opened : null;
  const at = current - 1, chosen = doc?.steps[at];
  const off = parsed.error ? "Correct the text below first." : !doc ? "The picture is not from the text below. Press Draw without saving first." : open ? "The fields of a step are open. Finish or close them first." : undefined;
  const offStep = off ?? (chosen ? undefined : "Choose a step in the list first.");
  /** A change by the buttons or the fields is taken only when the service can draw it. Otherwise nothing changes, and the reason is said. */
  const take = async (next: ProcessDoc, place: number, said: string, still: boolean, refused = "") => {
    if (busy) return;
    if (JSON.stringify(next) === now) { setOpen(null); setStepSaid({ text: "Nothing was changed.", still: true }); return; }
    const ticket = ++asked.current;
    setStepSaid(null); setBusy(true);
    try {
      const result = await mntApi.simulate({ process: next });
      if (ticket !== asked.current) return;
      const written = JSON.stringify(next, null, 2);
      setSimError(null); setSimulation({ result, unsaved: written !== savedText, of: JSON.stringify(next) }); setIndex(place + 1); setOpen(null);
      history.change(written); setStepSaid({ text: said, still });
    } catch (reason) { if (ticket === asked.current) setStepSaid({ text: `${refused}${errorText(reason)}`, bad: true }); }
    finally { setBusy(false); }
  };
  const finish = (step: OpenStep) => {
    if (step.was !== undefined && step.was !== JSON.stringify(doc!.steps.find(item => item.id === step.of))) return setStepSaid({ text: "This step was changed in the file after you opened it here. Close these fields and open them again, then nothing of the other change is lost.", bad: true });
    const { doc: next, at: place } = withStep(doc!, step);
    void take(next, place, `Step ${place + 1} is ${step.of === undefined ? "added" : "changed"}. It is kept when you save.`, false);
  };
  const move = (by: 1 | -1) => {
    const order = [...doc!.steps];
    [order[at], order[at + by]] = [order[at + by], order[at]];
    void take({ ...doc!, steps: order }, at + by, `${stepName(chosen!)} is now step ${at + by + 1}.`, true, "Not moved. ");
  };
  const remove = () => void take({ ...doc!, steps: doc!.steps.filter(step => step !== chosen) }, Math.min(at, doc!.steps.length - 2), `Step ${at + 1}, ${stepName(chosen!)}, is removed. Undo brings it back.`, true, "Not removed. ");
  const onKey = (event: KeyboardEvent) => {
    const next = { ArrowRight: current + 1, ArrowDown: current + 1, ArrowLeft: current - 1, ArrowUp: current - 1, Home: 0, End: steps.length - 1 }[event.key];
    if (next === undefined || next < 0 || next >= steps.length) return;
    event.preventDefault(); setIndex(next);
    list.current?.querySelectorAll("button")[next]?.focus();
  };
  return <div className="mnt-process" onKeyDown={event => { if (!busy && !open) history.onKeyDown(event); }}>
    <h3>{saved.name} · revision {saved.revision}</h3>
    <p><small>{state.path} · fingerprint {state.digest?.slice(0, 12)}</small></p>
    <Problem text={simError} />
    {steps.length === 1 && <p>This process has no steps yet. Press Add step, or start an example project to see how a process looks.</p>}
    {simulation && <><div className="micro-actions" role="group" aria-label="Change the steps" ref={row}>
      <button disabled={off !== undefined} title={off ?? "Adds a step after the chosen one"} onClick={() => { if (!busy) { setStepSaid(null); setOpen({ after: chosen?.id ?? null, values: { kind: "deposit" } }); } }}>Add step</button>
      <button disabled={offStep !== undefined} title={offStep} onClick={() => { if (!busy) { setStepSaid(null); setOpen({ of: chosen!.id, after: null, values: chosen!, was: JSON.stringify(chosen) }); } }}>Change step</button>
      <button disabled={offStep !== undefined || at === 0} title={offStep} onClick={() => move(-1)}>Earlier</button><button disabled={offStep !== undefined || at === doc!.steps.length - 1} title={offStep} onClick={() => move(1)}>Later</button>
      <button disabled={offStep !== undefined} title={offStep} onClick={remove}>Remove step</button>
      <UndoButtons history={history} sign={false} blocked={busy || open !== null} />{!doc && <small>{off}</small>}</div>
      {open && <StepForm key={`${open.of ?? ""}-${open.after ?? ""}`} doc={doc!} open={open} onChange={next => { setStepSaid(null); setOpen({ ...next, typed: true }); }} onDone={finish} onClose={() => { setStepSaid(null); setOpen(null); }} busy={busy} problem={stepSaid?.bad ? stepSaid.text : null} />}
      {!open && <Answer tone={stepSaid?.bad ? "error" : "done"} className={stepSaid?.bad ? "runtime-error" : undefined} still={stepSaid?.still} text={stepSaid?.text ?? null} />}
      <div className="mnt-walk">
      <ol className="mnt-steps" ref={list} onKeyDown={onKey} aria-label="Process steps">{steps.map((step, i) => <li key={step.id}><button className={i === current ? "selected" : ""} aria-current={i === current ? "step" : undefined} onClick={() => setIndex(i)}>{i === 0 ? "Bare wafer" : `${i}. ${step.title}${sideWords(step.title, step.side)}`}{step.warnings.length > 0 ? " · warning" : ""}</button></li>)}</ol>
      <div><div className="micro-actions"><button disabled={current === 0} onClick={() => setIndex(current - 1)}>Previous step</button><button disabled={current >= steps.length - 1} onClick={() => setIndex(current + 1)}>Next step</button>
        <Help id="mnt.view" row><label>Show <select aria-label="Part of the wafer" value={view} onChange={event => setView(event.target.value as View)}><option value="front">the front side</option><option value="back">the back side</option><option value="all">the whole wafer</option></select></label></Help>
        {simulation.unsaved && <span className="state-badge state-review">Drawn from changes that are not saved</span>}</div>
      <CrossSection simulation={simulation.result} index={current} colors={colors} names={names} view={view} />
      {snap && <div aria-live="polite"><p><strong>{snap.title}.</strong> {snap.note}</p>{snap.rule && <p><strong>How it is drawn:</strong> {snap.rule}</p>}
        {(snap.notes ?? []).map((note, i) => <p key={i}>{note}</p>)}<Warnings items={snap.warnings} /></div>}</div></div>
      {!open && ((doc ?? saved).masks ?? []).length > 0 && <p><small>The masks of this process are stretches along the cut, typed for the drawing. They are not taken from the mask set in Masks.</small></p>}
      <p><small>{simulation.result.scope}</small></p>
    </>}
    <details open={textOpen} onToggle={event => setTextOpen(event.currentTarget.open)}><summary>Edit the process as text</summary>
      <textarea className="process-json" aria-label="Process JSON" spellCheck={false} readOnly={busy || open !== null} title={open ? off : undefined} value={text} onChange={event => history.change(event.target.value, "text")} onBlur={history.endStep} />
      <Problem text={parsed.error} />
      <div className="micro-actions"><button disabled={!parsed.value || busy} onClick={() => void draw(parsed.value, Boolean(draft), true)}>Draw without saving</button></div>
      <Answer tone={pressed?.bad ? "error" : "done"} className={pressed?.bad ? "runtime-error" : undefined} text={pressed?.text ?? null} />
    </details>
    <div className="micro-actions"><button className="micro-primary" disabled={!draft || !parsed.value || busy || open !== null} title={open ? off : undefined} onClick={() => void save()}>Save as a new revision</button>
      {draft && <><button disabled={busy} onClick={() => { setDraft(null); setOpen(null); setMessage(null); setProblem(null); setPressed(null); setStepSaid(null); reload(); }}>Discard changes</button><span className="state-badge state-review">The process has changes that are not saved</span></>}</div>
    <Answer tone="error" className="runtime-error" text={problem} />
    <Answer tone="done" text={message} />
  </div>;
}
