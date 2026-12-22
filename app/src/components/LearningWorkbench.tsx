import { PanelTools } from "./PanelTools";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type Bit, type Evaluation, type GateLesson, type LearningEngine, type Pins } from "../learning/contract";
import { checkImportSize, draftsReplaced, evaluateProgress, exportState, loadState, parseImport, recordPasses, saveState,
  type LearningState, type LessonProgress, type LessonStatus } from "../learning/progress";
import { OFFICIAL_LICENSE, OFFICIAL_SITE, OFFICIAL_WEB_IDE, ROADMAP, projectOf, type RoadmapProject } from "../learning/roadmap";
import { LearningJourney } from "./LearningJourney";
import { ExternalLink } from "./ExternalLink";
import { LearningExperiment } from "./LearningExperiment";
import { courseBrief, courseSupport } from "../learning/courseStructure";
import { DigitalOrientation } from "./DigitalOrientation";
import { Explain } from "./Prose";
import { modalOpen } from "../ui";
import "./learning-workbench.css";

const STATUS_LABEL: Record<LessonStatus, string> = {
  explore: "Explore", not_started: "Not started", failing: "Not passing yet", changed: "Changed — check fails",
  passed: "Passes", blocked: "Needs an earlier chip",
};
type View = { kind: "orientation" } | { kind: "lesson"; id: string } | { kind: "project"; number: number } | { kind: "official" } | { kind: "journey" };

function allInputs(names: string[]): Pins[] {
  return Array.from({ length: 2 ** names.length }, (_, row) =>
    Object.fromEntries(names.map((name, index) => [name, ((row >> (names.length - 1 - index)) & 1) as Bit])));
}
/** Narrow windows start with the course map collapsed, so the lab is on the first screen. */
function wideEnoughForMap(): boolean {
  try { return !window.matchMedia("(max-width: 760px)").matches; } catch { return true; }
}
/** From this inside width on the map has a column beside the editor and "Try it" (learning-workbench.css). */
const MAP_WIDTH = 900;
/** The width that the style sheet's container rules see: without the padding and the scroll bar. */
function insideWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
}
const samePins = (a: Pins, b: Pins) => Object.keys(a).every(key => a[key] === b[key]);
/** A safe file name for the learner's chip: its CHIP name, else the lesson id. */
export function hdlFileName(source: string, fallback: string): string {
  const name = /\bCHIP\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(source)?.[1] ?? fallback;
  return `${name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "chip"}.hdl`;
}
/** The line of the learner's own text that a message names; a line of an earlier chip stands in another text. */
const wrongLine = (message: string | null): number => message?.startsWith("In your chip") ? 0 : Number(/^Line (\d+):|at the end of line (\d+)\.$/.exec(message ?? "")?.slice(1).find(Boolean) ?? 0);
const bits = (pins: Pins, names: string[]) => names.map(name => pins[name] ?? "·").join(" ");

/** Beginner workbench: build gates from NAND with live inputs, gate traces and truth tables;
 * the course goes on in the official Web IDE. Learning only. */
export function LearningWorkbench({ engine, lessons, intro, storage, onClose, ide, onStart }: {
  engine: LearningEngine; lessons: GateLesson[]; intro: GateLesson;
  storage?: Storage; onClose?: () => void;
  /** Which part was asked for, the lessons about the IDE or the gates: each new number shows it, also in a view that is open already. */
  ide?: { ide: boolean; asked: number };
  /** A lesson about the IDE began: it goes on in the window itself, so this view gives its place back. */
  onStart?: () => void;
}) {
  const loaded = useMemo(() => loadState(storage), [storage]);
  const [state, setState] = useState<LearningState>(loaded.state);
  const [problem, setProblem] = useState<string | null>(loaded.problem ?? null);
  /** Where the learner left the gates: the last lesson, or the first page. */
  const lastPlace = ({ selected, drafts }: LearningState): View => selected === "orientation" || (!selected && Object.keys(drafts).length === 0)
    ? { kind: "orientation" } : { kind: "lesson", id: selected ?? intro.id };
  const [view, setView] = useState<View>(() => ide?.ide ? { kind: "journey" } : lastPlace(loaded.state));
  const [toggles, setToggles] = useState<Record<string, Pins>>({});
  /** The answers of the explorer that were shown, each for one text and one set of inputs. */
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [confirmReset, setConfirmReset] = useState(false);
  const [pendingImport, setPendingImport] = useState<{ drafts: Record<string, string>; hintsShown: Record<string, number>; replaced: string[]; ignored: string[] } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [embedded, setEmbedded] = useState(false);
  const [mapOpen, setMapOpen] = useState(wideEnoughForMap);
  /** The draft that the starter took the place of, for each lesson, until it is brought back. */
  const [kept, setKept] = useState<Record<string, string>>({});
  const root = useRef<HTMLElement | null>(null);
  const lineNumbers = useRef<HTMLDivElement | null>(null);
  const asked = useRef(ide?.asked);
  useEffect(() => {
    if (ide && ide.asked !== asked.current) setView(current => ide.ide ? { kind: "journey" } : current.kind === "journey" ? lastPlace(state) : current);
    asked.current = ide?.asked;
  }, [ide]);
  // A narrow tile (even in a wide window) also starts with the map collapsed.
  useLayoutEffect(() => {
    if (root.current && root.current.clientWidth > 0 && insideWidth(root.current) < MAP_WIDTH) setMapOpen(false);
  }, []);
  // What was chosen begins at its heading. Not when the course opens, and only this panel scrolls, never the window around it.
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    const panel = root.current, heading = panel?.querySelector<HTMLElement>(".learn-main h2");
    if (!panel || !heading) return;
    const place = panel.getBoundingClientRect(), under = heading.getBoundingClientRect().top - place.top;
    if (under < 0 || under > place.height / 3) panel.scrollTop += under - 8;
    // The arrow keys go through the list of lessons: it keeps the keyboard.
    if (document.activeElement instanceof HTMLSelectElement && panel.contains(document.activeElement)) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [view]);
  // Damaged saved data is kept untouched until the learner downloads it or starts fresh.
  const [damaged, setDamaged] = useState<string | undefined>(loaded.damaged);
  const fileInput = useRef<HTMLInputElement | null>(null);
  // Over the whole window Escape closes the course, unless something in front of it, a question or a text of its own has the key.
  // The page behind it may still have the keyboard: its fields are covered, so they do not count.
  const escape = useRef<(event: KeyboardEvent) => void>(() => undefined);
  escape.current = event => {
    if (event.key !== "Escape" || event.defaultPrevented || modalOpen() || confirmReset || pendingImport || damaged !== undefined) return;
    if (event.target instanceof Element && root.current?.contains(event.target) && event.target.closest("input:not([type=radio]), textarea, select")) return;
    event.preventDefault();
    onClose?.();
  };
  const whole = onClose !== undefined;
  useEffect(() => {
    if (!whole) return;
    const listener = (event: KeyboardEvent) => escape.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [whole]);

  const all = useMemo(() => [intro, ...lessons], [intro, lessons]);
  const byId = useMemo(() => new Map(all.map(lesson => [lesson.id, lesson])), [all]);
  const progress = useMemo(() => evaluateProgress(engine, lessons, state, intro), [engine, lessons, state, intro]);

  // A pass is recorded only when the current check passes on new source.
  useEffect(() => {
    const next = recordPasses(state, progress, new Date().toISOString());
    if (next !== state) setState(next);
  }, [progress, state]);
  useEffect(() => {
    if (damaged !== undefined) return;   // never overwrite saved data the learner has not decided about
    setProblem(saveState(storage, state) ? "Your work is not being saved in this browser's storage. Export it to keep a copy." : loaded.problem && !loaded.damaged ? loaded.problem : null);
  }, [state, storage, loaded.problem, loaded.damaged, damaged]);

  const lesson = view.kind === "lesson" ? byId.get(view.id) ?? intro : null;
  const item: LessonProgress | undefined = lesson ? progress[lesson.id] : undefined;
  const pins = lesson ? toggles[lesson.id] ?? allInputs(lesson.inputs)[0] : {};
  let live: Evaluation | null = null;
  let liveError: string | null = null;
  if (lesson && item) {
    try { live = engine.evaluateChip(item.draft, pins, item.library); } catch (error) { liveError = errorMessage(error); }
  }
  const fault = item?.error ?? liveError;
  /** Nothing is written yet: that the text has no circuit is no mistake of the learner. */
  const untouched = lesson !== null && item?.draft === lesson.starter;
  /** The explorer asks for a prediction first: until it is checked nothing on the screen gives the output away. */
  const question = (inputs: Pins) => JSON.stringify([item?.draft, lesson?.inputs.map(name => inputs[name])]);
  const secret = (inputs: Pins) => lesson?.id === intro.id && !answered.has(question(inputs));
  const hidden = secret(pins);
  const graded = lessons.map(entry => progress[entry.id]);
  const passedCount = graded.filter(entry => entry?.status === "passed").length;

  const select = (next: View) => { setView(next); setConfirmReset(false); if (next.kind === "lesson" || next.kind === "orientation") setState(current => ({ ...current, selected: next.kind === "lesson" ? next.id : "orientation" })); };
  const edit = (id: string, source: string) => setState(current => ({ ...current, drafts: { ...current.drafts, [id]: source } }));
  const toggle = (name: string) => lesson && setToggles(current => ({ ...current, [lesson.id]: { ...pins, [name]: (pins[name] ? 0 : 1) as Bit } }));
  const showHint = (id: string) => setState(current => ({ ...current, hintsShown: { ...current.hintsShown, [id]: (current.hintsShown[id] ?? 0) + 1 } }));
  /** The editor gets the keyboard, so that Ctrl+Z brings the draft back at once. */
  const reset = (id: string, draft: string) => {
    setKept(current => ({ ...current, [id]: draft }));
    setState(current => { const drafts = { ...current.drafts }; delete drafts[id]; return { ...current, drafts }; });
    setConfirmReset(false);
    root.current?.querySelector<HTMLElement>(".learn-editor")?.focus();
  };
  /** A text begun in between is kept in its turn: nothing is lost either way. */
  const bringBack = (id: string, now: string, starter: string) => {
    setKept(({ [id]: _, ...others }) => now === starter ? others : { ...others, [id]: now });
    edit(id, kept[id]);
    setConfirmReset(false);
    root.current?.querySelector<HTMLElement>(".learn-editor")?.focus();
  };

  const save = (content: string, name: string, type = "application/json") => {
    try {
      const url = URL.createObjectURL(new Blob([content], { type }));
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = name;
      document.body.append(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setMessage(`Could not save the file: ${errorMessage(error)}`); }
  };
  const download = () => save(exportState(state, new Date().toISOString()), `nanomuck-learning-${new Date().toISOString().slice(0, 10)}.json`);
  const chooseImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      checkImportSize(file.size);
      const incoming = parseImport(await file.text(), all.map(entry => entry.id));
      const pending = { ...incoming, replaced: draftsReplaced(state, incoming.drafts) };
      if (pending.replaced.length) setPendingImport(pending); else applyImport(pending);
    } catch (error) { setMessage(errorMessage(error)); }
    if (fileInput.current) fileInput.current.value = "";
  };
  const applyImport = (incoming: { drafts: Record<string, string>; hintsShown: Record<string, number>; ignored: string[] }) => {
    setState(current => ({ ...current, drafts: { ...current.drafts, ...incoming.drafts },
      hintsShown: Object.fromEntries([...new Set([...Object.keys(current.hintsShown), ...Object.keys(incoming.hintsShown)])]
        .map(id => [id, Math.max(current.hintsShown[id] ?? 0, incoming.hintsShown[id] ?? 0)])) }));
    setPendingImport(null);
    setMessage(`Imported ${Object.keys(incoming.drafts).length} draft(s); every lesson was checked again.${incoming.ignored.length ? ` Ignored unknown or invalid entries: ${incoming.ignored.join(", ")}.` : ""}`);
  };

  /** The later gates that pass now and are built from this one, directly or through another. */
  const passingUsers = (id: string): GateLesson[] => {
    const uses = (entry: GateLesson): boolean => entry.prerequisites.some(needed => { const lower = byId.get(needed); return needed === id || (lower !== undefined && uses(lower)); });
    return lessons.filter(entry => progress[entry.id]?.status === "passed" && uses(entry));
  };
  const lost = lesson && confirmReset ? passingUsers(lesson.id) : [];
  const nextLesson = lessons.find(entry => progress[entry.id]?.status !== "passed");
  const projectStatus = (project: RoadmapProject) => {
    const local = project.localLessons.filter(id => id !== intro.id);
    const done = local.filter(id => progress[id]?.status === "passed").length;
    return local.length ? `${done} of ${local.length} local labs pass` : "Official Web IDE";
  };
  const mapEntry = (project: RoadmapProject) => <li key={project.number}>
      <button className={`learn-project ${view.kind === "project" && view.number === project.number ? "selected" : ""}`} onClick={() => select({ kind: "project", number: project.number })}>
        <b>{project.number}. {project.title}</b><small>{projectStatus(project)}</small></button>
      {project.localLessons.length > 0 && <ul>{project.localLessons.map(id => byId.get(id)).filter((entry): entry is GateLesson => Boolean(entry)).map(entry =>
        <li key={entry.id}><button className={`learn-lesson status-${progress[entry.id]?.status} ${lesson?.id === entry.id ? "selected" : ""}`} aria-current={lesson?.id === entry.id ? "page" : undefined} onClick={() => select({ kind: "lesson", id: entry.id })}>
          <span>{entry.title}</span><small>{STATUS_LABEL[progress[entry.id]?.status ?? "not_started"]}</small></button></li>)}</ul>}
    </li>;

  return <section ref={root} className="learn-workbench" aria-label="Learning workbench">
    {!onClose && <PanelTools info="Independent NAND labs plus a guided IDE tutorial. The labs simulate logic in your browser." infoLabel="About this course">
      <span className="strip-status">{passedCount} of {lessons.length} local labs pass</span>
      <button type="button" onClick={download}>Export my work</button>
      <button type="button" onClick={() => fileInput.current?.click()}>Import work…</button>
    </PanelTools>}
    <header className="learn-header">
      {onClose && <div><strong>First gates from NAND ({lessons.length} labs)</strong>
        <small>Independent NAND labs + guided IDE tutorial · {passedCount} of {lessons.length} local labs pass</small></div>}
      <div className="learn-actions">
        <button aria-pressed={view.kind === "orientation"} onClick={() => select({ kind: "orientation" })}>Start here</button>
        <button aria-pressed={view.kind === "journey"} onClick={() => select({ kind: "journey" })}>Learn the IDE</button>
        <button aria-expanded={mapOpen} aria-controls="learn-roadmap" onClick={() => setMapOpen(open => !open)}>{mapOpen ? "Hide course map" : "Show course map"}</button>
        {!mapOpen && <select aria-label="Go to lesson" value={view.kind === "lesson" ? view.id : view.kind === "orientation" ? "orientation" : view.kind === "official" ? "official" : view.kind === "journey" ? "journey" : ""}
          onChange={event => select(event.target.value === "orientation" ? { kind: "orientation" } : event.target.value === "journey" ? { kind: "journey" } : event.target.value === "official" ? { kind: "official" } : { kind: "lesson", id: event.target.value })}>
          <option value="orientation">Start here: digital design</option>
          {view.kind === "project" && <option value="">Project {view.number}</option>}
          {all.map(entry => <option key={entry.id} value={entry.id}>{entry.title} · {STATUS_LABEL[progress[entry.id]?.status ?? "not_started"]}</option>)}
          <option value="official">Official Web IDE (full course)</option>
          <option value="journey">Learn the IDE</option>
        </select>}
        {onClose && <button onClick={download}>Export my work</button>}
        {onClose && <button onClick={() => fileInput.current?.click()}>Import work…</button>}
        <input ref={fileInput} type="file" accept="application/json,.json" hidden aria-label="Import learning work" onChange={event => void chooseImport(event.target.files?.[0])} />
        {onClose && <button onClick={onClose} title="Close the course (Escape)">Close the course</button>}
      </div>
    </header>
    {/* The lessons about the window lead to real runs: the sentence about simulated labs is not true there. */}
    {view.kind !== "journey" && <p className="learn-scope" role="note">Learning only: simulated in your browser, nothing is fabricated. <Explain label="About these labs" docs="learning">These labs simulate logic in your browser; they are not synthesis, a chip design or anything fabricated. No runtime or WSL is needed.</Explain></p>}
    {damaged !== undefined && <div className="learn-warning" role="alertdialog" aria-label="Saved work could not be loaded">
      <p>{loaded.problem} It is kept as it is, and nothing is saved over it until you choose.</p>
      <button onClick={() => save(damaged, "nanomuck-learning-unreadable.json")}>Download the saved data</button>{" "}
      <button onClick={() => { setDamaged(undefined); setMessage("Started fresh; your work is saved again from now on."); }}>Start fresh (replace it)</button>
    </div>}
    {problem && damaged === undefined && <p className="learn-warning" role="alert">{problem}</p>}
    {message && <p className="learn-message" role="status">{message} <button className="link" onClick={() => setMessage(null)}>Dismiss</button></p>}
    {pendingImport && <div className="learn-warning" role="alertdialog" aria-label="Confirm import">
      <p>Importing replaces your current draft for: {pendingImport.replaced.map(id => byId.get(id)?.title ?? id).join(", ")}. Export first if you want to keep them.</p>
      <button onClick={() => applyImport(pendingImport)}>Replace these drafts</button> <button onClick={() => setPendingImport(null)}>Cancel import</button>
    </div>}

    <div className={`learn-grid ${mapOpen ? "" : "map-hidden"}`}>
      {mapOpen && <nav className="learn-roadmap" id="learn-roadmap" aria-label="Course roadmap">
        <h3>In NanoMuck: {lessons.length} labs</h3>
        <ol>{ROADMAP.filter(project => project.localLessons.length > 0).map(mapEntry)}</ol>
        <details className="learn-elsewhere">
          <summary>Go on elsewhere (official course)</summary>
          <ol>{ROADMAP.filter(project => project.localLessons.length === 0).map(mapEntry)}</ol>
        </details>
        <button className={`learn-project ${view.kind === "official" ? "selected" : ""}`} onClick={() => select({ kind: "official" })}><b>Official Web IDE</b><small>The full course: all 12 projects</small></button>
      </nav>}

      {view.kind === "official" && <OfficialTools embedded={embedded} onEmbed={() => setEmbedded(true)} />}
      {view.kind === "orientation" && <DigitalOrientation onStart={() => select({ kind: "lesson", id: intro.id })} />}
      {view.kind === "journey" && <LearningJourney onStart={onStart} />}

      {view.kind === "project" && (() => { const project = ROADMAP.find(entry => entry.number === view.number)!; return <article className="learn-main">
        <h2>Project {project.number}: {project.title}</h2>
        <p role="note"><b>Current support.</b> {courseSupport(project.number)}</p>
        <p><b>Before you start.</b> {courseBrief(project.number).prerequisites}</p>
        <p><b>What you build.</b> {project.builds}</p><p><b>Why it matters.</b> {project.why}</p>
        <h3>Your deliverable</h3><p>{courseBrief(project.number).deliverable}</p>
        <h3>Checkpoints</h3><ol>{courseBrief(project.number).checkpoints.map(item => <li key={item}>{item}</li>)}</ol>
        <p><b>Explain it back.</b> {courseBrief(project.number).reflection}</p>
        <p><ExternalLink className="learn-button" url={`https://www.nand2tetris.org/project${String(project.number).padStart(2, "0")}`} label="Official project specification" /></p>
        {project.localLessons.length ? <><p><b>Here in NanoMuck:</b></p><ul>{project.localLessons.map(id => <li key={id}><button className="link" onClick={() => select({ kind: "lesson", id })}>{byId.get(id)?.title ?? id}</button> — {STATUS_LABEL[progress[id]?.status ?? "not_started"]}</li>)}</ul></>
          : <p>This project does not run in NanoMuck's local engine.</p>}
        <p><b>In the official Web IDE:</b> {project.officialFor}. <button className="link" onClick={() => select({ kind: "official" })}>Open the official tools</button></p>
      </article>; })()}

      {lesson && item && <>
        <article className="learn-main" aria-label={`Lesson: ${lesson.title}`}>
          <div className="learn-lesson-head"><h2>{lesson.title}</h2><span className={`state-badge learn-status status-${item.status}`}>{STATUS_LABEL[item.status]}</span></div>
          <p className="learn-goal"><b>Goal.</b> {lesson.goal}</p>
          <p className="learn-concept">{lesson.concept}</p>
          <p className="learn-small">Reference: <ExternalLink url={`https://www.nand2tetris.org/project${String(projectOf(lesson.id)?.number ?? 1).padStart(2, "0")}`} label={`Nand2Tetris authors · ${projectOf(lesson.id)?.title ?? "Boolean logic"}`} arrow />. This lab and its feedback are NanoMuck's independent implementation, not the full official simulator.</p>
          {item.status === "blocked" && <p className="learn-warning" role="note">This chip uses your {item.waitingFor.map(id => byId.get(id)?.title ?? id).join(", ")} chip{item.waitingFor.length > 1 ? "s" : ""}, which {item.waitingFor.length > 1 ? "do" : "does"} not pass yet. Finish {item.waitingFor.length > 1 ? "them" : "it"} first: <button className="link" onClick={() => select({ kind: "lesson", id: item.waitingFor[0] })}>go to {byId.get(item.waitingFor[0])?.title}</button>.</p>}
          {item.status === "changed" && <p className="learn-warning" role="note">This passed before, but the check fails now: this chip or one it uses has changed since.</p>}
          <label className="learn-editor-label" htmlFor={`learn-hdl-${lesson.id}`}>Your HDL {lesson.prerequisites.length > 0 && <small>· you may use Nand and your {lesson.prerequisites.map(id => byId.get(id)?.title ?? id).join(", ")} chips</small>}</label>
          <div className="learn-code">
          <div ref={lineNumbers} className="learn-lines" aria-hidden="true">{item.draft.split("\n").map((_, index) => <span key={index} className={!untouched && index + 1 === wrongLine(fault) ? "wrong" : undefined}>{index + 1}</span>)}</div>
          <textarea id={`learn-hdl-${lesson.id}`} className="learn-editor" aria-label="HDL source" spellCheck={false} wrap="off" onScroll={event => { if (lineNumbers.current) lineNumbers.current.scrollTop = event.currentTarget.scrollTop; }} value={item.draft} onChange={event => edit(lesson.id, event.target.value)}
            onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z" && item.draft === lesson.starter && kept[lesson.id] !== undefined) { event.preventDefault(); bringBack(lesson.id, item.draft, lesson.starter); } }} rows={Math.max(10, item.draft.split("\n").length + 1)} />
          </div>
          <div className="learn-actions">
            {lesson.id !== intro.id && (confirmReset
              ? <span role="alert">Replace your draft with the starter? {lost.length > 0 && <>{lost.length} later {lost.length === 1 ? "gate that passes uses this one: it stops" : "gates that pass use this one: they stop"} passing until this one passes again. </>}You can bring your draft back. <button onClick={() => reset(lesson.id, item.draft)}>Replace</button> <button onClick={() => setConfirmReset(false)}>Keep my draft</button></span>
              : <button disabled={item.draft === lesson.starter} onClick={() => setConfirmReset(true)}>Reset to starter…</button>)}
            {kept[lesson.id] !== undefined && !confirmReset && <button onClick={() => bringBack(lesson.id, item.draft, lesson.starter)} title="Put back the text that stood here before the starter (Ctrl+Z)">Bring my draft back</button>}
            <button onClick={() => save(item.draft, hdlFileName(item.draft, lesson.id), "text/plain")} title="Save this draft as an .hdl file you can open in the official Web IDE">Download HDL</button>
            {lesson.hints.length > 0 && (state.hintsShown[lesson.id] ?? 0) < lesson.hints.length && <button onClick={() => showHint(lesson.id)}>Show a hint ({(state.hintsShown[lesson.id] ?? 0) + 1} of {lesson.hints.length})</button>}
          </div>
          <p className="learn-small">“Download HDL” saves this chip as a file you can load into the official Web IDE. NanoMuck and the official tools keep separate copies: nothing syncs automatically. “Export my work” is a NanoMuck backup, not an HDL file.</p>
          {(state.hintsShown[lesson.id] ?? 0) > 0 && <ol className="learn-hints" aria-label="Hints">{lesson.hints.slice(0, state.hintsShown[lesson.id]).map(hint => <li key={hint}>{hint}</li>)}</ol>}
          {fault && !untouched && <p className="learn-error" role="alert">{fault}</p>}
          {fault && untouched && item.status !== "blocked" && <p className="learn-small learn-write">Write your circuit under PARTS.</p>}
          <TruthTable lesson={lesson} item={item} pins={pins} engine={engine} secret={secret} onTry={row => setToggles(current => ({ ...current, [lesson.id]: row }))} />
          <NextStep lesson={lesson} item={item} intro={intro} next={nextLesson} byId={byId} onSelect={select} project={projectOf(lesson.id)} />
        </article>
        <aside className="learn-live" aria-label="Live circuit">
          <h3>Try it</h3>
          <div className="learn-toggles" role="group" aria-label="Inputs">{lesson.inputs.map(name => <button key={name} aria-pressed={pins[name] === 1} aria-label={`Input ${name} is ${pins[name]}`} onClick={() => toggle(name)}><span>{name}</span><b>{pins[name]}</b></button>)}</div>
          <div className="learn-outputs" aria-label="Outputs">{lesson.outputs.map(name => { const expected = lesson.expected(pins)[name]; const actual = hidden ? undefined : live?.outputs[name]; return <div key={name} className={actual === undefined ? "" : actual === expected ? "ok" : "bad"}>
            <span>{name}</span><b aria-label={`Output ${name}`}>{actual ?? "?"}</b><small>expected {hidden ? "?" : expected}</small></div>; })}</div>
          <LearningExperiment key={lesson.id} lesson={lesson} pins={pins} live={live} source={item.draft} hidden={hidden} onAnswer={() => setAnswered(current => new Set(current).add(question(pins)))} />
          <h4>Gate trace <small>{live ? `${live.trace.length} NAND evaluation(s)` : ""}</small></h4>
          <p className="learn-small">Every NAND your circuit actually used for these inputs, by instance path. This is logic, not physical timing.{live && hidden && " It opens with the answer."}</p>
          {live && !hidden && <ol className="learn-trace">{live.trace.slice(0, 200).map(gate => <li key={gate.id}><code>{gate.id}</code>{" "}
            {gate.connections
              ? <span className="learn-wires">{[...Object.keys(gate.inputs), ...Object.keys(gate.outputs)].map(pin => <span key={pin} className={pin in gate.outputs ? "learn-wire out" : "learn-wire"}>{pin}<small>={gate.connections![pin] ?? "?"}</small> <b>{gate.inputs[pin] ?? gate.outputs[pin]}</b></span>)}</span>
              : <span>{bits(gate.inputs, Object.keys(gate.inputs))} → {bits(gate.outputs, Object.keys(gate.outputs))}</span>}</li>)}</ol>}
          {live && !hidden && live.trace.some(gate => gate.connections) && <p className="learn-small">pin=net shows the wire each NAND pin is connected to; the same net name is the same wire, also across your own chips.</p>}
          {live && !hidden && live.trace.length > 200 && <p className="learn-small">Showing 200 of {live.trace.length}.</p>}
          {!live && !liveError && <p className="learn-small">Fix the HDL to see the circuit run.</p>}
        </aside>
      </>}
    </div>
  </section>;
}

function TruthTable({ lesson, item, pins, engine, secret, onTry }: { lesson: GateLesson; item: LessonProgress; pins: Pins; engine: LearningEngine; secret: (inputs: Pins) => boolean; onTry: (row: Pins) => void }) {
  // The intro is explored, not graded: show the expected and actual table without a verdict.
  let cases = item.verification?.cases;
  if (!cases && item.status === "explore") {
    try { cases = engine.verifyTruthTable(item.draft, lesson, item.library).cases; } catch { cases = undefined; }
  }
  const failing = cases?.filter(row => !row.passed).length ?? 0;
  return <section className="learn-table" aria-label="Truth table">
    <h3>Truth table <small>{cases ? (item.status === "explore" ? cases.some(row => secret(row.inputs)) ? "a row opens when you check your prediction" : "expected and actual" : failing ? `${failing} of ${cases.length} rows differ` : `all ${cases.length} rows match`) : item.status === "blocked" ? "checked once earlier chips pass" : item.draft === lesson.starter ? "checked once your circuit is written" : "fix the HDL to check it"}</small></h3>
    <table className="ws-table"><thead><tr>{lesson.inputs.map(name => <th key={name}>{name}</th>)}{lesson.outputs.map(name => <th key={`e-${name}`}>expected {name}</th>)}{cases && lesson.outputs.map(name => <th key={`a-${name}`}>your {name}</th>)}<th /></tr></thead>
      <tbody>{(cases ?? allInputs(lesson.inputs).map(inputs => ({ inputs, expected: lesson.expected(inputs), actual: {} as Pins, passed: false }))).map(row => ({ ...row, closed: secret(row.inputs) })).map((row, index) =>
        <tr key={index} className={`${cases && !row.closed ? (row.passed ? "row-ok" : "row-bad") : ""} ${samePins(row.inputs, pins) ? "row-current" : ""}`}>
          {lesson.inputs.map(name => <td key={name}>{row.inputs[name]}</td>)}
          {lesson.outputs.map(name => <td key={`e-${name}`}>{row.closed ? "?" : row.expected[name]}</td>)}
          {cases && lesson.outputs.map(name => <td key={`a-${name}`}>{row.closed ? "?" : row.actual[name] ?? "?"}</td>)}
          <td>{cases && !row.closed && <span aria-label={row.passed ? "row matches" : "row differs"}>{row.passed ? "✓" : "✗"}</span>} <button className="link" onClick={() => onTry(row.inputs)}>Try this row</button></td>
        </tr>)}</tbody></table>
  </section>;
}

function NextStep({ lesson, item, intro, next, byId, onSelect, project }: {
  lesson: GateLesson; item: LessonProgress; intro: GateLesson; next?: GateLesson; byId: Map<string, GateLesson>;
  onSelect: (view: View) => void; project?: RoadmapProject;
}) {
  let body;
  if (lesson.id === intro.id) body = <>Switch the inputs, predict the output and check it. When every row makes sense, build your first gate: {next && <button onClick={() => onSelect({ kind: "lesson", id: next.id })}>Start: {next.title}</button>}</>;
  else if (item.status === "passed") body = next ? <>Milestone reached: {lesson.title} passes every row. <button onClick={() => onSelect({ kind: "lesson", id: next.id })}>Next: {next.title}</button></>
    : <>Every local lab passes. Continue with the rest of {project ? `project ${project.number}` : "the course"} and projects 3–12 in the official Web IDE. <button onClick={() => onSelect({ kind: "official" })}>Open the official tools</button></>;
  else if (item.status === "blocked") body = <>Finish {byId.get(item.waitingFor[0])?.title} first; this chip is checked with your own version of it.</>;
  else if (item.draft === lesson.starter) body = <>Add parts under PARTS: start with the row whose expected output surprises you, and use “Try this row”.</>;
  else if (item.error) body = <>Correct the text first: the message above says what is wrong. Stuck? Show a hint.</>;
  else body = <>Compare the red rows: expected versus your circuit. Try one with “Try this row” and follow the gate trace. Stuck? Show a hint.</>;
  return <p className="learn-next" aria-label="Next step"><b>Next step.</b> {body}</p>;
}

function OfficialTools({ embedded, onEmbed }: { embedded: boolean; onEmbed: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(OFFICIAL_WEB_IDE); setCopied(true); } catch { setCopied(false); } };
  return <article className="learn-main learn-official" aria-label="Official tools">
    <h2>The full course: official Nand2Tetris Web IDE</h2>
    <p>All twelve projects, with buses, clocked memory, the course's test scripts, the CPU emulator, assembler, VM and compiler tools, run in the official Web IDE by the course authors. NanoMuck's local labs cover only the small single-bit gates above.</p>
    <p>The official site is a third-party website with its own privacy and analytics settings (it may ask for consent); make those choices there. NanoMuck does not choose them for you.</p>
    <p>Work you do there is stored by that site in its own browser storage, not in NanoMuck; nothing syncs between the two. Use “Download HDL” on a lab to carry a chip over. Your local drafts stay here and can be exported. Course materials are the authors' (terms: <ExternalLink url={OFFICIAL_LICENSE} label={OFFICIAL_LICENSE} name="course terms" />); NanoMuck does not copy them. Please do not publish course solutions.</p>
    <div className="learn-actions">
      <ExternalLink className="learn-button" url={OFFICIAL_WEB_IDE} label="Open the Web IDE in your browser" />
      <button onClick={() => void copy()}>{copied ? "Link copied" : "Copy link"}</button>
      {!embedded && <button onClick={onEmbed}>Open it here</button>}
      <ExternalLink url={OFFICIAL_SITE} label="Course website" />
    </div>
    <p className="learn-small"><code>{OFFICIAL_WEB_IDE}</code> · needs an internet connection. “Open it here” loads the site inside NanoMuck only when you ask.</p>
    {embedded && <iframe className="learn-frame" title="Official Nand2Tetris Web IDE" src={OFFICIAL_WEB_IDE} referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-modals" />}
    {embedded && <p className="learn-small">If this stays blank (offline, or blocked by your network), use “Open the Web IDE in your browser”.</p>}
  </article>;
}
