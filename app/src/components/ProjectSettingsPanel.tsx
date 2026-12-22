import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { LibreLaneVariables } from "./LibreLaneVariables";
import { Modal, NumberInput } from "../ui";
import { SETTING_HELP } from "../ide/settingHelp";
import { Help } from "./FieldHelp";
import "./project-settings.css";

const DescriptorPath = createContext("");
/** The process kit that the draft names: its cell libraries are the ones to suggest. */
const DraftKit = createContext("");
// Fields report blocking problems so Apply is held back instead of sending a descriptor the daemon rejects.
const ReportProblem = createContext<(path: string, problem: string | null) => void>(() => {});
function useProblem(path: string, problem: string | null) {
  const report = useContext(ReportProblem);
  useEffect(() => { if (problem === null) return; report(path, problem); return () => report(path, null); }, [report, path, problem]);
}

export interface SettingSchema {
  type?: string; const?: unknown; default?: unknown; enum?: unknown[]; $ref?: string;
  properties?: Record<string, SettingSchema>; $defs?: Record<string, SettingSchema>;
  required?: string[]; description?: string; minimum?: number; maximum?: number;
  exclusiveMinimum?: number; exclusiveMaximum?: number; items?: SettingSchema | boolean;
  pattern?: string; minLength?: number; uniqueItems?: boolean; not?: SettingSchema;
  /** Known process kits and their cell libraries (of `asic` only). Suggestions, not a rule. */ "x-kits"?: Record<string, string[]>;
}
const isPathRef = (schema: SettingSchema | boolean | undefined) => typeof schema === "object" && Boolean(schema.$ref?.endsWith("/relativePath"));
// A schema pattern this browser cannot compile is skipped (null) rather than failing every value; the daemon still validates it on apply.
function matches(pattern: string, text: string): boolean | null { try { return new RegExp(pattern).test(text); } catch { return null; } }
export function unsupportedPattern(pattern: string | undefined) { return pattern !== undefined && matches(pattern, "") === null; }
/** Checks path form against the schema's relativePath rule and the daemon's guard (backslashes count as separators). It never checks that the file exists. */
export function portablePathProblem(path: string, root: SettingSchema): string | null {
  if (!path) return "Enter a path relative to the project folder, or remove this override.";
  if (path !== path.trim()) return `"${path}" has leading or trailing spaces.`;
  const machine = "Use a path inside the project folder; machine-specific tool locations are runtime bindings in the Design suite (View → Panels).";
  if (/^[A-Za-z]:(?![\\/])/.test(path)) return `${path} is tied to a Windows drive (drive-relative). ${machine}`;
  if (/^(?:[A-Za-z]:)?[\\/]/.test(path)) return `${path} is an absolute machine path. ${machine}`;
  const parts = path.split(/[\\/]/);
  if (parts.includes("..")) return `${path} uses ".." to leave the project folder. Copy or import the file into the project and reference it from there.`;
  if (parts.some(part => part === "" || part === ".")) return `${path} contains "./" or an empty segment; write it as ${parts.filter(part => part && part !== ".").join("/") || "a file or folder name"}.`;
  const rejected = root.$defs?.relativePath?.not?.pattern;
  if (rejected && matches(rejected, path)) return `${path} is not accepted as a project-relative path (${rejected}).`;
  return null;
}
export function settingProblem(schema: SettingSchema, root: SettingSchema, value: unknown): string | null {
  const node = resolveSetting(schema, root);
  if (node.properties || node.enum || node.const !== undefined || node.type === "boolean" || node.type === "object" || node.type === "array") return null;
  if (isPathRef(schema)) return portablePathProblem(String(value ?? ""), root);
  if (node.type === "number" || node.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number.";
    if (node.type === "integer" && !Number.isInteger(value)) return "Enter a whole number.";
    if (node.minimum !== undefined && value < node.minimum) return `Must be at least ${node.minimum}.`;
    if (node.maximum !== undefined && value > node.maximum) return `Must be at most ${node.maximum}.`;
    if (node.exclusiveMinimum !== undefined && value <= node.exclusiveMinimum) return `Must be greater than ${node.exclusiveMinimum}.`;
    if (node.exclusiveMaximum !== undefined && value >= node.exclusiveMaximum) return `Must be less than ${node.exclusiveMaximum}.`;
    return null;
  }
  const text = String(value ?? "");
  if (!text && (node.minLength || node.pattern)) return "Required — enter a value, or remove this override.";
  if (node.minLength && text.length < node.minLength) return `Enter at least ${node.minLength} characters.`;
  if (node.pattern && matches(node.pattern, text) === false) return `"${text}" is not in the accepted format (${node.pattern}).`;
  return null;
}
/** How many letters differ. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) row = row.reduce<number[]>((next, above, j) => [...next, j === 0 ? i : Math.min(above + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))], []);
  return row[b.length];
}
/** The known name that a person most likely meant: one that holds the typed text, else one that differs in one or two letters. */
function nearestName(text: string, names: string[]): string | undefined {
  const typed = text.toLowerCase();
  if (typed.length > 2) { const holds = names.find(name => name.toLowerCase().includes(typed)); if (holds) return holds; }
  return names.map(name => ({ name, off: distance(typed, name.toLowerCase()) })).filter(item => item.off <= 2).sort((a, b) => a.off - b.off)[0]?.name;
}
/** The names to suggest for the process kit and its cell library; undefined for every other field. */
export function kitNames(path: string, root: SettingSchema, kit: string): string[] | undefined {
  const kits = root.properties?.asic?.["x-kits"];
  if (!kits) return undefined;
  if (path === "asic.pdk") return Object.keys(kits);
  return path === "asic.scl" ? kits[kit] ?? [...new Set(Object.values(kits).flat())] : undefined;
}
/** Says before the save that a kit or library is not known. It is no error: a kit of the person's own is allowed, and old projects keep their names. */
export function kitWarning(path: string, root: SettingSchema, value: unknown, kit: string): string | null {
  const names = kitNames(path, root, kit);
  const text = String(value ?? "");
  if (!names || !text || names.includes(text)) return null;
  const owner = path === "asic.scl" ? Object.entries(root.properties!.asic["x-kits"]!).find(([, libraries]) => libraries.includes(text))?.[0] : undefined;
  if (owner) return `${text} is a cell library of ${owner}. For ${kit}, use ${names.join(" or ")}.`;
  const near = nearestName(text, names);
  return `NanoMuck does not know the ${path === "asic.pdk" ? "process kit" : "cell library"} "${text}". ${near ? `Did you mean ${near}?` : `It knows ${names.join(", ")}.`} You can save another name, but a build works only if files with exactly this name are installed.`;
}
const sections: Record<string, [string, string]> = {
  microfabrication: ["Microfabrication process", "Project-relative profile and optional device JSON, separate from CMOS PDKs. Search (Ctrl+Shift+P) → Microfabrication process inspects materials and rules, designs a thin-film resistor and exports exploratory GDS for lab review—not fabrication approval."],
  design: ["RTL inputs", "Ordered sources, includes, data dependencies and compile-time defines."],
  simulation: ["Digital simulation", "Verilator testbench and waveform generation. Start runs from the top bar after saving."],
  digitalVerification: ["Digital verification", "Formal bounds, equivalence inputs, CDC domain annotations and timing budgets. These are scoped checks, not qualified signoff."],
  asic: ["Digital ASIC build", "Clock and die constraints, PDK/library and synthesis/placement tuning. An SDC file remains authoritative for advanced timing constraints. Start builds from the top bar."],
  chip: ["Chip finishing", "Seal ring, metal fill, edge spacing and the reset pin of the power-up check. Pads, supplies and the die are in Chip & pads."],
  analog: ["Analog simulation", "ngspice analysis, measurement signals and model corner. SPICE values accept engineering suffixes (1n, 10u). Device sizes, supplies and model options stay in native Xschem or the netlist."],
  layout: ["Analog layout & extraction", "Magic source, cell and LVS reference; post-layout bench, corner, duration and resistance threshold. Edit physical geometry in native Magic. Re-run DRC/LVS after edits, then C/RC simulation."],
  characterization: ["CACE characterization", "Datasheet and parameter selection. Edit sweep conditions and specifications in the CACE datasheet."],
  monteCarlo: ["Statistical variation", "Samples, reproducible seed, distributions and measurement acceptance bounds."],
  target: ["Fabrication target", "Tiny Tapeout or wafer.space profile and its options (slot, supply domain, packaging, SRAM macros, asynchronous inputs). Search (Ctrl+Shift+P) → wafer.space and Search → Tiny Tapeout edit the same settings with placement checks, build status and precheck results."],
  signoff: ["Mixed-signal & target checks", "Configure target evidence and acceptance inputs. Changing settings never executes signoff commands or certifies a chip. Use the PWM bridge for the configured mixed-signal example, then re-run analog/layout checks."],
};
/** The settings of a chip that no other window has. The rest of `chip` belongs to Chip & pads and is kept as it is. */
const CHIP_FIELDS = ["sealRing", "metalFill", "edgeSpacing", "resetPin", "resetActiveLow"];
const sectionSchema = (key: string, root: SettingSchema): SettingSchema => {
  const whole = root.properties![key];
  if (key !== "chip") return whole;
  const all = resolveSetting(whole, root).properties ?? {};
  return { type: "object", properties: Object.fromEntries(CHIP_FIELDS.filter(name => all[name]).map(name => [name, all[name]])) };
};
export function resolveSetting(schema: SettingSchema, root: SettingSchema): SettingSchema {
  return schema.$ref ? root.$defs?.[schema.$ref.split("/").at(-1)!] ?? schema : schema;
}
export function initialSetting(schema: SettingSchema, root: SettingSchema): unknown {
  const resolved = resolveSetting(schema, root);
  if (resolved.default !== undefined) return structuredClone(resolved.default);
  if (resolved.const !== undefined) return resolved.const;
  if (resolved.enum) return resolved.enum[0];
  if (resolved.type === "object") return Object.fromEntries((resolved.required ?? []).map(key => [key, initialSetting(resolved.properties?.[key] ?? {}, root)]));
  if (resolved.type === "array") return [];
  if (resolved.type === "boolean") return false;
  if (resolved.type === "number" || resolved.type === "integer") return resolved.minimum ?? (resolved.exclusiveMinimum ?? 0) + 1;
  return "";
}
function Field({ schema, root, value, path, change }: { schema: SettingSchema; root: SettingSchema; value: unknown; path: string; change: (value: unknown) => void }) {
  const node = resolveSetting(schema, root);
  const descriptorPath = useContext(DescriptorPath);
  const draftKit = useContext(DraftKit);
  const report = useContext(ReportProblem);
  const [unread, setUnread] = useState<string | null>(null); // a text that is no number; the draft keeps the last good one
  const problem = unread ?? settingProblem(schema, root, value);
  useProblem(path, problem);
  if (path === "asic.overrides") return <fieldset><legend>Advanced LibreLane variables</legend><LibreLaneVariables descriptorPath={descriptorPath} value={value as Record<string, unknown> | undefined} change={change} onProblem={(name, said) => report(`${path}.${name}`, said)} /></fieldset>;
  if (node.properties) {
    const object = (value ?? {}) as Record<string, unknown>;
    return <fieldset><legend>{path.split(".").at(-1)}</legend>{node.description && <p>{node.description}</p>}
      {Object.entries(node.properties).map(([key, child]) => <div key={key} className="setting-field">
        {!node.required?.includes(key) && <label className="setting-enable"><input type="checkbox" checked={object[key] !== undefined} onChange={event => {
          const next = { ...object }; if (event.target.checked) next[key] = initialSetting(child, root); else delete next[key]; change(next);
        }} />Override {key}</label>}
        {(object[key] !== undefined || node.required?.includes(key)) && <Field schema={child} root={root} value={object[key]} path={`${path}.${key}`} change={next => change({ ...object, [key]: next })} />}
      </div>)}</fieldset>;
  }
  const caption = path.split(".").at(-1)!;
  const unit = caption.endsWith("Ns") ? "ns" : caption.endsWith("Seconds") ? "s" : caption.endsWith("Percent") ? "%" : caption.endsWith("Um") ? "µm" : null;
  const pathHint = isPathRef(schema) && <small>Relative to the project folder and stored in the portable project file (forward slashes recommended). Only the form is checked here; this does not confirm the file exists.</small>;
  const patternNote = unsupportedPattern(node.pattern) && <small className="runtime-warning">Format rule {node.pattern} cannot be checked in this view; the daemon checks it when you apply.</small>;
  const about = { name: path, text: SETTING_HELP[path] ?? node.description };
  const label = <span>{caption}{unit && <small>Unit: {unit}</small>}{pathHint}{node.default !== undefined && <small>Schema default: {JSON.stringify(node.default)}</small>}{node.description && <small>{node.description}</small>}{patternNote}</span>;
  const problemNote = problem && <small id={`${path}-problem`} className="runtime-error">{problem}</small>;
  if (node.const !== undefined) return <Help {...about}><label>{label}<input aria-label={path} readOnly value={String(node.const)} /></label></Help>;
  if (node.enum) return <Help {...about}><label>{label}<select aria-label={path} value={String(value)} onChange={event => change(node.enum!.find(item => String(item) === event.target.value))}>{node.enum.map(item => <option key={String(item)}>{String(item)}</option>)}</select></label></Help>;
  if (node.type === "boolean") return <Help {...about}><label>{label}<input aria-label={path} type="checkbox" checked={Boolean(value)} onChange={event => change(event.target.checked)} /></label></Help>;
  if (node.type === "array" && typeof node.items === "object" && resolveSetting(node.items, root).type === "string") return <Help {...about}><StringList value={value as string[]} path={path} paths={isPathRef(node.items)} unique={Boolean(node.uniqueItems)} root={root} change={change} /></Help>;
  if (node.type === "object" || node.type === "array") return <Help {...about}><JsonField value={value} path={path} change={change} /></Help>;
  if (node.type === "number" || node.type === "integer") return <Help {...about}><label>{label}<NumberInput label={path} note={false} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${path}-problem` : undefined}
    value={typeof value === "number" ? value : null} onValue={change} onProblem={(_id, _label, said) => setUnread(said)} />{problemNote}</label></Help>;
  const names = kitNames(path, root, draftKit);
  const warning = kitWarning(path, root, value, draftKit);
  return <Help {...about}><label>{label}<input aria-label={path} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${path}-problem` : warning ? `${path}-warning` : undefined} list={names && `${path}-names`} type="text" value={String(value ?? "")} onChange={event => change(event.target.value)} />{names && <datalist id={`${path}-names`}>{names.map(name => <option key={name} value={name} />)}</datalist>}{problemNote}{!problem && warning && <small id={`${path}-warning`} role="status" className="settings-warning">{warning}</small>}</label></Help>;
}
function StringList({ value, path, paths, unique, root, change }: { value: string[]; path: string; paths: boolean; unique: boolean; root: SettingSchema; change: (value: unknown) => void }) {
  const [text, setText] = useState((value ?? []).join("\n"));
  const items = value ?? [];
  const duplicate = unique ? items.find((item, index) => items.indexOf(item) !== index) : undefined;
  const problem = duplicate !== undefined ? `${duplicate} is listed more than once; each entry must be unique.`
    : paths ? items.map(item => portablePathProblem(item, root)).find(Boolean) ?? null : null;
  useProblem(path, problem);
  return <label><span>{path.split(".").at(-1)}</span><small>{paths ? "One project-relative path per line (for example src/top.sv); order is preserved. Only the form is checked here, not whether each file exists." : "One entry per line; order is preserved."}</small><textarea aria-label={path} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${path}-problem` : undefined} value={text} onChange={event => {
    setText(event.target.value); change(event.target.value.split("\n").map(item => item.trim()).filter(Boolean));
  }} />{problem && <small id={`${path}-problem`} className="runtime-error">{problem}</small>}</label>;
}
function JsonField({ value, path, change }: { value: unknown; path: string; change: (value: unknown) => void }) {
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  useProblem(path, invalid ? "Invalid JSON — correct this field before applying." : null);
  // An unparsable edit stays local; the draft keeps the last valid value instead of a placeholder string.
  return <label><span>{path.split(".").at(-1)} · structured JSON</span><textarea aria-label={path} aria-invalid={invalid || undefined} value={text ?? ""} onChange={event => {
    setText(event.target.value); try { change(JSON.parse(event.target.value)); setInvalid(false); } catch { setInvalid(true); }
  }} />{invalid && <small role="alert">Invalid JSON — correct this field before applying.</small>}</label>;
}
// Key order changes when an override is toggled off and on; compare content, not insertion order.
const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
export function ProjectSettingsPanel({ project, beforeSave, onSaved, onClose, initialSection }: { project: ProjectInfo; beforeSave: () => Promise<void>; onSaved: (project: ProjectInfo) => Promise<void>; onClose: () => void; initialSection?: string }) {
  const settingsBody = useRef<HTMLDivElement>(null);
  const [schema, setSchema] = useState<SettingSchema | null>(null);
  const [snapshot, setSnapshot] = useState(project);
  const [draft, setDraft] = useState<Record<string, unknown>>(structuredClone(project.descriptor));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const answer = useRef<HTMLDivElement>(null);
  const [answers, setAnswers] = useState(0);
  const [revision, setRevision] = useState(0);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const report = useCallback((path: string, problem: string | null) => setProblems(current => {
    if ((current[path] ?? null) === problem) return current;
    const next = { ...current }; if (problem) next[path] = problem; else delete next[path]; return next;
  }), []);
  const changedSections = Object.keys(sections).filter(key => canonical(draft[key]) !== canonical((snapshot.descriptor as unknown as Record<string, unknown>)[key]));
  const problemList = Object.entries(problems);
  const dirty = problemList.length > 0 || canonical(draft) !== canonical(snapshot.descriptor);
  // Close and reload both drop the draft; ask inline (no browser popup) rather than losing edits silently.
  const [pendingDiscard, setPendingDiscard] = useState<"close" | "reload" | null>(null);
  const reload = () => { setPendingDiscard(null); setSchema(null); setError(null); setMessage(""); setRevision(revision + 1); };
  const discard = (action: "close" | "reload") => { if (dirty) setPendingDiscard(action); else if (action === "close") onClose(); else reload(); };
  const confirmDiscard = (action: "close" | "reload") => pendingDiscard === action && <div role="alertdialog" aria-label="Discard unsaved settings?" className="runtime-warning">
    <p>Discard unsaved project settings changes{problemList.length ? ", including fields that still need correction" : ""}? Copy the pending configuration below first if you need it.</p>
    <button autoFocus onClick={() => setPendingDiscard(null)}>Keep editing</button><button onClick={() => { if (action === "close") onClose(); else reload(); }}>Discard changes</button>
  </div>;
  useEffect(() => {
    if (!schema || !initialSection) return;
    const section = [...(settingsBody.current?.querySelectorAll<HTMLDetailsElement>("details[data-settings-section]") ?? [])]
      .find(item => item.dataset.settingsSection === initialSection);
    if (section) { section.open = true; section.scrollIntoView?.({ block: "start", behavior: "smooth" }); }
  }, [schema, initialSection]);
  useEffect(() => { let alive = true; void Promise.all([api.settingsSchema(), api.openProject(project.descriptorPath)]).then(([nextSchema, next]) => { if (alive) { setSchema(nextSchema); setSnapshot(next); setDraft(structuredClone(next.descriptor)); } }).catch(error => { if (alive) setError(String(error)); }); return () => { alive = false; }; }, [project.descriptorPath, revision]);
  // The button stands in the foot of the window, its answer at the end of a long page: bring the answer into view, every time.
  useEffect(() => { if (answers) answer.current?.scrollIntoView?.({ block: "nearest" }); }, [answers]);
  const apply = async () => {
    if (problemList.length) return;
    setBusy(true); setError(null); setMessage("");
    try {
      await beforeSave();
      const next = await api.saveSettings(snapshot, draft as unknown as ProjectInfo["descriptor"]);
      // Said as soon as it is true: what follows asks the tools, and that can take a while on a busy PC.
      setSnapshot(next); setMessage("Settings saved. Existing outputs are historical; rerun affected stages before reviewing evidence."); setAnswers(count => count + 1);
      await onSaved(next);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); setAnswers(count => count + 1); }
  };
  return <Modal open title="Project build settings" size={880} onClose={onClose} dirty={dirty} blockedReason={busy ? "Wait for the settings to finish saving" : undefined} secondary="Close"
      discardQuestion={`Discard unsaved project settings changes${problemList.length ? ", including fields that still need correction" : ""}? Copy the pending configuration first if you need it.`}
      primary={{ label: "Validate & apply", onSelect: () => void apply(), busy, disabledReason: !schema ? "The settings are still loading" : problemList.length > 0 ? "Correct the listed fields first" : undefined }}>
    <div className="project-settings"><div ref={settingsBody} className="runtime-body"><p>Apply validates and saves the portable project file. It does not start tools. Optional overrides can be removed to restore engine defaults. Native tool settings and foundry qualification rules are not replaced here.</p>
      <p>File paths here (sources, testbenches, constraints, netlists) are relative to the project folder <code>{snapshot.root}</code> and travel with the project. Tool executables, versions and other machine-specific locations are runtime bindings kept outside the project; set them in View → Panels → Design suite.</p>
      {changedSections.length > 0 && <div role="status" className="runtime-warning">Requires rerun after applying: {changedSections.map(key => sections[key][0]).join(", ")}. Dependent stages may also become out of date.</div>}
      {schema ? <ReportProblem.Provider value={report}><DescriptorPath.Provider value={snapshot.descriptorPath}><DraftKit.Provider value={String((draft.asic as { pdk?: unknown } | undefined)?.pdk ?? "")}><div key={revision}>{Object.entries(sections).filter(([key]) => key !== "chip" || draft.chip !== undefined).map(([key, [title, help]]) => <details key={key} data-settings-section={key} open={draft[key] !== undefined || initialSection === key}><summary>{title}{draft[key] === undefined ? " · not configured" : ""}{changedSections.includes(key) ? " · modified" : ""}{problemList.some(([path]) => path === key || path.startsWith(`${key}.`)) ? " · needs correction" : ""}</summary><p>{help}</p>
        {draft[key] === undefined ? <button onClick={() => setDraft({ ...draft, [key]: initialSetting(schema.properties![key], schema) })}>Configure {title}</button> : <><Field schema={sectionSchema(key, schema)} root={schema} value={draft[key]} path={key} change={value => setDraft({ ...draft, [key]: value })} />{key !== "chip" && <button aria-label={`Remove ${title} section`} onClick={() => { const next = { ...draft }; delete next[key]; setDraft(next); }}>Remove section</button>}</>}
      </details>)}<details><summary>Review pending project configuration</summary><pre>{JSON.stringify(draft, null, 2)}</pre></details></div></DraftKit.Provider></DescriptorPath.Provider></ReportProblem.Provider> : <p>Loading settings…</p>}
      <div ref={answer}>{error && <p role="alert" className="settings-answer runtime-error">{error}</p>}{message && <p role="status" className="settings-answer">{message}</p>}</div>
      {problemList.length > 0 && <div role="status" className="runtime-warning" aria-label="Fields to correct">Correct {problemList.length === 1 ? "this field" : `these ${problemList.length} fields`} before applying:<ul>{problemList.map(([path, problem]) => <li key={path}><code>{path}</code> — {problem}</li>)}</ul></div>}
      <div className="dialog-bar"><button disabled={busy} onClick={() => discard("reload")}>Discard edits & reload</button></div>{confirmDiscard("reload")}
    </div></div></Modal>;
}
