import { createContext, Fragment, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { ProjectFile, ProjectInfo, ProjectModule } from "../types";
import { CurveLimits, VaryingParts, type LimitUse, type OnFormProblem, type Recorded } from "./CurveLimits";
import { LibreLaneVariables } from "./LibreLaneVariables";
import { ModuleParameters, useModuleParameters } from "./ModuleParameters";
import { Modal, NumberInput } from "../ui";
import { holdInView } from "../ui/sectionView";
import { type CircuitNames, circuitNames } from "../ide/circuitNodes";
import { drawingFollows } from "../ide/emptyDrawing";
import { withKeptProcess, withProjectProcess } from "../ide/keptProcess";
import { newLayoutPart, newLayoutTest } from "../ide/newLayoutPart";
import { VALUES_GONE, withoutStarterSize, withoutValues } from "../ide/projectStarter";
import { PATTERN_HELP, SETTING_HELP, SETTING_NAME, SETTING_START, SETTING_USUAL, settingName } from "../ide/settingHelp";
import { distance, pathNote, splitPaths } from "../ide/settingPaths";
import { testsInFile } from "../ide/projectTests";
import { isDrawing, simulatedCircuit } from "../ide/simulatedCircuit";
import { severalTests } from "../ide/testList";
import { followClock, withUsualClock } from "../ide/clockPeriod";
import { canonical } from "../ide/sameSettings";
import { isTopPlace, projectModules } from "../ide/topModules";
import { DieSize } from "./DieSize";
import { ClockNote } from "./ClockNote";
import { Help } from "./FieldHelp";
import { PortClocksTable, PortTimesTable, PortTimingProvider, usePortNames, usePortTiming } from "./PortTables";
import { OwnBlockForm, type OwnBuild, OwnBuildFields, PlaceForm, SramForm } from "./PlacedBlocks";
import { ProofFilesChoice } from "./ProofFilesChoice";
import { TopModuleChoice } from "./TopModuleChoice";
import "./project-settings.css";

const DescriptorPath = createContext("");
/** The process kit that the draft names: its cell libraries are the ones to suggest. */
const DraftKit = createContext("");
/** The module at the top of the draft's design. */
const DesignTop = createContext("");
/** The whole draft, for the fields that need to know what the simulation records. */
const Draft = createContext<Record<string, unknown>>({});
/** Changes another part of it: a limit adds its signal to those of the analysis. */
const ChangeDraft = createContext<(change: (draft: Record<string, unknown>) => Record<string, unknown>) => void>(() => {});
/** Opens the part of another setting, with the cursor in its field. */
const ShowSetting = createContext<(path: string) => void>(() => {});
/** The folder of the project. */
const ProjectRoot = createContext("");
/** What lies in the project folder; empty while nobody knows it. */
const ProjectFiles = createContext<ProjectFile[]>([]);
/** Fields say which of their names the project does not have. That holds nothing back: the file can be written later. */
const ReportMissing = createContext<(path: string, names: string) => void>(() => {});
// Fields report blocking problems so Apply is held back instead of sending a descriptor the daemon rejects.
const ReportProblem = createContext<(path: string, problem: string | null) => void>(() => {});
/** Beside the limits of Run SPICE: the way to the test in every corner, and why it has to wait. */
const EveryCorner = createContext<{ open: () => void; wait?: string } | null>(null);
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
  /** What each round needs and which fields it uses (of `target` only). For this window, not a rule. */ "x-profiles"?: Record<string, { pdk: string; scl: string | Record<string, string>; fields: string[] }>;
}
const isPathRef = (schema: SettingSchema | boolean | undefined) => typeof schema === "object" && Boolean(schema.$ref?.endsWith("/relativePath"));
// A schema pattern this browser cannot compile is skipped (null) rather than failing every value; the daemon still validates it on apply.
function matches(pattern: string, text: string): boolean | null { try { return new RegExp(pattern).test(text); } catch { return null; } }
export function unsupportedPattern(pattern: string | undefined) { return pattern !== undefined && matches(pattern, "") === null; }
/** Checks path form against the schema's relativePath rule and the daemon's guard (backslashes count as separators). Whether the file exists is another question (ide/settingPaths.ts). */
export function portablePathProblem(path: string, root: SettingSchema, optional = false): string | null {
  if (!path) return `Enter a path relative to the project folder${optional ? ", or take the tick away" : ""}.`;
  if (path !== path.trim()) return `"${path}" has leading or trailing spaces.`;
  const machine = "Use a path inside the project folder; machine-specific tool locations are runtime bindings in the Design suite (View → Panels).";
  if (/^[A-Za-z]:(?![\\/])/.test(path)) return `${path} is tied to a Windows drive (drive-relative). ${machine}`;
  if (/^(?:[A-Za-z]:)?[\\/]/.test(path)) return `${path} is an absolute machine path. ${machine}`;
  const parts = path.split(/[\\/]/);
  if (parts.includes("..")) return `${path} uses ".." to leave the project folder. Copy or import the file into the project and reference it from there.`;
  if (parts.some(part => part === "" || part === ".")) return `${path} contains "./" or an empty segment; write it as ${parts.filter(part => part && part !== ".").join("/") || "a file or folder name"}.`;
  const rejected = root.$defs?.relativePath?.not?.pattern;
  if (rejected && matches(rejected, path)) return `${path} is not a path inside the project folder.`;
  return null;
}
/** `optional`: the setting may be missing, so its tick can be taken away. */
export function settingProblem(schema: SettingSchema, root: SettingSchema, value: unknown, optional = false): string | null {
  const node = resolveSetting(schema, root);
  if (node.properties || node.enum || node.const !== undefined || node.type === "boolean" || node.type === "object" || node.type === "array") return null;
  if (isPathRef(schema)) return portablePathProblem(String(value ?? ""), root, optional);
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
  if (!text && (node.minLength || node.pattern)) return `Fill this in${optional ? ", or take the tick away" : ""}.`;
  if (node.minLength && text.length < node.minLength) return `Enter at least ${node.minLength} characters.`;
  if (node.pattern && matches(node.pattern, text) === false) return `"${text}" does not fit. ${PATTERN_HELP[node.pattern] ?? node.description ?? "Look at the (i) beside the field."}`;
  return null;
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
  microfabrication: ["Microfabrication process", "The process profile and the device file of a thin film, separate from CMOS PDKs. Process steps, masks and run cards need no entry here: Search (Ctrl+Shift+P) → Microfabrication process has them all. Its GDS files are for a review by the lab, not a fabrication approval."],
  design: ["RTL inputs", "Ordered sources, includes, data dependencies, compile-time defines and the parameters of the top module."],
  simulation: ["Digital simulation", "Verilator testbench and waveform generation. Start runs from the top bar after saving."],
  digitalVerification: ["Digital verification", "Formal bounds, equivalence inputs, CDC domain annotations and timing budgets. These are scoped checks, not qualified signoff."],
  asic: ["Digital ASIC build", "Clock and die constraints, PDK/library and synthesis/placement tuning. An SDC file remains authoritative for advanced timing constraints. Start builds from the top bar."],
  chip: ["Chip finishing", "Seal ring, metal fill, edge spacing and the reset pin of the power-up check. Pads, supplies and the die are in Chip & pads."],
  analog: ["Analog simulation", "ngspice analysis, measurement signals and model corner. SPICE values accept engineering suffixes (1n, 10u). The sizes of the parts, the supplies and the model options are not set here: they stand in the drawing or in the circuit file."],
  layout: ["Analog layout & extraction", "Magic source, cell and LVS reference; post-layout bench, corner, duration and resistance threshold. Edit physical geometry in native Magic. Re-run DRC/LVS after edits, then C/RC simulation."],
  characterization: ["CACE characterization", "Datasheet and parameter selection. Edit sweep conditions and specifications in the CACE datasheet."],
  monteCarlo: ["Statistical variation", "Runs the circuit many times, each time with other random values, and counts how many runs stay inside your limits. The parts vary that you name under parameters, or what a process kit varies."],
  target: ["Fabrication target", "The round of Tiny Tapeout or wafer.space that makes the chip, and the options of that round. Search (Ctrl+Shift+P) → wafer.space and Search → Tiny Tapeout edit the same settings with placement checks, build status and precheck results."],
  signoff: ["Mixed-signal & target checks", "Configure target evidence and acceptance inputs. Changing settings never executes signoff commands or certifies a chip. Use the PWM bridge for the configured mixed-signal example, then re-run analog/layout checks."],
};
/** What the MNT workbench has saved in the project, as the overview tells it. */
export interface WorkbenchFiles { process?: { name: string; revision: string; steps: number }; masks?: { name: string; revision: string; devices: number } }
export function workbenchSays(files: WorkbenchFiles | null | undefined): string | null {
  const { process, masks } = files ?? {};
  const parts = [process && `the process "${process.name}" with ${process.steps} step${process.steps === 1 ? "" : "s"}`, masks && `the mask set "${masks.name}" (revision ${masks.revision})`].filter(Boolean);
  return parts.length ? `This project has ${parts.join(" and ")}. Edit ${parts.length > 1 ? "them" : "it"} in Microfabrication process, tab 04.` : null;
}
/** The settings of a chip that no other window has. The rest of `chip` belongs to Chip & pads and is kept as it is. */
const CHIP_FIELDS = ["sealRing", "metalFill", "edgeSpacing", "resetPin", "resetActiveLow"];
/** So are the further tests, and the names and files that go with them (TestDialog). */
const FIRST_TEST_FIELDS = ["engine", "top", "trace", "traceDepth"];
/** The chosen round of a target: its process, its cells (those of wafer.space hang on the supply domain) and the fields it uses. */
function roundOf(root: SettingSchema, target: unknown): { profile: string; pdk: string; scl: string; fields: string[] } | undefined {
  const { profile, domain } = (target ?? {}) as { profile?: string; domain?: string };
  const schema = root.properties?.target, round = profile ? schema?.["x-profiles"]?.[profile] : undefined;
  if (!profile || !round) return undefined;
  const scl = typeof round.scl === "string" ? round.scl : round.scl[domain ?? String(schema!.properties?.domain?.default)];
  return scl ? { profile, pdk: round.pdk, scl, fields: round.fields } : undefined;
}
/** Below the fields of the target: the question when the round is made in another process, and what is set for another round. */
function RoundNotes({ root, draft, saved, write }: { root: SettingSchema; draft: Record<string, unknown>; /** The chip build in the draft is the saved one. */ saved: boolean; write: (next: Record<string, unknown>) => void }) {
  const place = useRef<HTMLDivElement>(null);
  const [answered, setAnswered] = useState<{ to: string; set: boolean } | null>(null);
  const target = draft.target as Record<string, unknown>, asic = draft.asic as { pdk?: string; scl?: string } | undefined;
  const round = roundOf(root, target);
  if (!round) return null;
  const to = [round.profile, round.pdk, round.scl].join(" "), fits = asic?.pdk === round.pdk && asic.scl === round.scl;
  const answer = (set: boolean) => {
    setAnswered({ to, set });
    if (set) write({ ...draft, asic: asic ? { ...asic, pdk: round.pdk, scl: round.scl } : withUsualClock({ ...initialSetting(root.properties!.asic, root) as object, pdk: round.pdk, scl: round.scl }) });
    place.current?.closest("details")?.querySelector<HTMLElement>('[aria-label="target.profile"]')?.focus(); // the pressed button goes away
  };
  const said = answered?.to === to ? answered : null;
  const others = Object.keys(target).filter(name => name !== "profile" && !round.fields.includes(name));
  return <div ref={place}>
    {(!fits || (said?.set && !saved)) && <div role="group" aria-label="Process of this round" className="round-note"><p role="status">{fits
      ? `Set: the process ${round.pdk} with the cells ${round.scl}. Validate & apply saves them.`
      : `This round needs the process ${round.pdk} with the cells ${round.scl}. ${!asic ? "The project has no settings of the chip build yet." : `The project has ${asic.pdk || "no process"} with ${asic.scl || "no cells"}.`}${said ? " A build for this round stops until they fit." : asic ? " Set them?" : " Add them?"}`}</p>
      {!fits && !said && <><button type="button" onClick={() => answer(true)}>{asic ? "Set them" : "Add them"}</button><button type="button" onClick={() => answer(false)}>Leave them</button></>}</div>}
    {others.length > 0 && <div role="group" aria-label="Set for another round" className="round-note"><p>Set for another round. This one does not use {others.length > 1 ? "them" : "it"}:</p>
      <ul>{others.map(name => <li key={name}><code>{name}: {JSON.stringify(target[name])}</code> <button type="button" onClick={() => { const next = { ...target }; delete next[name]; write({ ...draft, target: next }); }}>Remove {name}</button></li>)}</ul></div>}
  </div>;
}
const sectionSchema = (key: string, root: SettingSchema, value?: unknown): SettingSchema => {
  const whole = root.properties![key], only = (names: string[], all: Record<string, SettingSchema>) => Object.fromEntries(names.filter(name => all[name]).map(name => [name, all[name]!]));
  if (key === "simulation") {
    const fields = only(FIRST_TEST_FIELDS, resolveSetting(whole, root).properties ?? {});
    // The first test runs in Verilator. Only a file that names the other simulator offers a choice: back to it.
    if ((value as { engine?: string } | undefined)?.engine !== "icarus" && fields.engine?.enum) fields.engine = { ...fields.engine, enum: ["verilator"] };
    return { ...whole, properties: fields };
  }
  const round = key === "target" ? roundOf(root, value) : undefined;
  if (round) return { ...whole, properties: Object.fromEntries(Object.entries(whole.properties!).filter(([name]) => name === "profile" || round.fields.includes(name))) };
  if (key !== "chip") return whole;
  return { type: "object", properties: only(CHIP_FIELDS, resolveSetting(whole, root).properties ?? {}) };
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
/** A clock can be typed as a time or as a frequency; the field is told the unit of the project file. */
const clockField = (path: string) => path === "asic.clock.periodNs" ? { clock: true, unit: "ns" } : path === "target.info.clockHz" ? { clock: true, unit: "Hz" } : {};
/** A part that is added now. The one for the chip gets the clock of its process and not the smallest number that is allowed. */
export const newPart = (key: string, root: SettingSchema): unknown => key === "asic" ? withUsualClock(initialSetting(root.properties!.asic, root) as object) : initialSetting(root.properties![key], root);
/** The lists that have a form; the rest of the structured values is edited as text. */
const CURVE_LISTS: Record<string, LimitUse> = { "analog.checks": "limits", "layout.postLayout.checks": "limits", "monteCarlo.measurements": "samples" };
const PARAMETERS = "design.parameters";
/** The settings with one row for each port of the design. */
const PORT_TABLES: Record<string, typeof PortTimesTable> = { "digitalVerification.constraints.ioDelays": PortTimesTable, "digitalVerification.cdc.inputDomains": PortClocksTable };
function PortField({ value, path, change }: { value: unknown; path: string; change: (value: unknown) => void }) {
  const named = usePortNames(), Table = PORT_TABLES[path];
  return <FormAndText value={value} path={path} change={next => change(named(next))} form={(write, hold) => <Table value={value} change={write} onProblem={hold} />} />;
}
/** One row for each parameter of the top module. It stands here without a tick: the source always has them, and the project file only gets what differs. */
function ParameterField({ value, path, change }: { value: unknown; path: string; change: (value: unknown) => void }) {
  const known = useModuleParameters(useContext(DescriptorPath), useContext(Draft)), write = (next: unknown) => change(next && typeof next === "object" && !Array.isArray(next) && !Object.keys(next).length ? undefined : next);
  return <FormAndText value={value ?? {}} path={path} change={write} form={(put, hold) => <ModuleParameters {...known} value={value} change={put} onProblem={hold} />} />;
}
/** What the simulation of this list records. */
function recordedFor(path: string, draft: Record<string, unknown>): Recorded {
  const { analog, layout } = draft as { analog?: { analysis?: Recorded }; layout?: { postLayout?: { analysis?: Recorded } } };
  return path.startsWith("layout.") ? { type: "transient", ...layout?.postLayout?.analysis } : analog?.analysis ?? {};
}
/** Adds a signal to those that this simulation records; not given when the project file takes no more. */
function recorderFor(path: string, draft: Record<string, unknown>, change: (next: (draft: Record<string, unknown>) => Record<string, unknown>) => void) {
  const inLayout = path.startsWith("layout."), has = recordedFor(path, draft).signals?.length;
  if (!has || has >= (inLayout ? 16 : 32)) return undefined;
  return (signal: string) => change(last => {
    const next = structuredClone(last), { analog, layout } = next as { analog?: { analysis?: Recorded }; layout?: { postLayout?: { analysis?: Recorded } } };
    const analysis = inLayout ? layout?.postLayout?.analysis : analog?.analysis;
    if (analysis?.signals && !analysis.signals.includes(signal)) analysis.signals = [...analysis.signals, signal];
    return next;
  });
}
/** The limits or measurements of a simulation, beside the names in its circuit. A drawing is not read: its nets are named only in the netlist that a run makes of it. */
function CurveRows({ path, value, change, onProblem }: { path: string; value: unknown; change: (value: unknown) => void; onProblem: OnFormProblem }) {
  const draft = useContext(Draft), changeDraft = useContext(ChangeDraft), root = useContext(ProjectRoot), [circuit, setCircuit] = useState<CircuitNames | null>(null);
  const descriptor = draft as unknown as ProjectInfo["descriptor"], file = path.startsWith("layout.") ? descriptor.layout?.postLayout?.bench : simulatedCircuit(descriptor), text = file && !isDrawing(file) ? file : "";
  useEffect(() => {
    let alive = true;
    setCircuit(null);
    if (text) void Promise.resolve().then(() => api.readFile(root, text)).then(read => { if (alive && typeof read === "string") setCircuit(circuitNames(read)); }, () => {});
    return () => { alive = false; };
  }, [root, text]);
  // Record goes away once it was pressed: the cursor then goes to the signal of its row.
  const record = recorderFor(path, draft, changeDraft), [recorded, setRecorded] = useState<Element | null>(null);
  useEffect(() => { if (recorded) { recorded.querySelector<HTMLElement>('input[aria-label^="Signal, "]')?.focus(); setRecorded(null); } }, [recorded]);
  const every = useContext(EveryCorner);
  return <><CurveLimits use={CURVE_LISTS[path]} value={value} recorded={recordedFor(path, draft)} circuit={circuit} record={record && (signal => { setRecorded(document.activeElement?.closest('[role="group"]') ?? null); record(signal); })} change={change} onProblem={onProblem} />
    {every && path === "analog.checks" && <div><button type="button" disabled={Boolean(every.wait)} title={every.wait} onClick={every.open}>Test hot, cold, slow, fast…</button>{every.wait && <> {every.wait}</>}</div>}</>;
}
/** The lists of memories and finished blocks. */
const PLACE_LISTS = new Set(["asic.macros", "target.srams", "target.blocks"]);
function PlaceLists({ path, value, change, onProblem }: { path: string; value: unknown; change: (value: unknown) => void; onProblem: OnFormProblem }) {
  const draft = useContext(Draft), root = useContext(ProjectRoot), files = useContext(ProjectFiles).filter(file => file.kind === "file").map(file => file.path).sort();
  const rows = { value, change, onProblem, examples: Boolean((draft.target as { sram?: boolean } | undefined)?.sram) };
  return path === "asic.macros" ? <PlaceForm value={value} change={change} onProblem={onProblem} blocks={Object.keys((draft.blocks ?? {}) as object)} />
    : path === "target.srams" ? <SramForm {...rows} /> : <OwnBlockForm {...rows} root={root} files={files} />;
}
const isWaferSpace = (target: unknown) => String((target as { profile?: string } | undefined)?.profile).startsWith("wafer-space");
/** The processes in which a build can place its own blocks (daemon/nanomuckd/blocks.py). */
const WITH_BLOCKS = ["sky130A", "gf180mcuD", "ihp-sg13g2"];
/** Beside the places of blocks: whether this project can have any, and the blocks that it builds itself. */
function BlockParts({ placed }: { placed: boolean }) {
  const draft = useContext(Draft), changeDraft = useContext(ChangeDraft), show = useContext(ShowSetting), report = useContext(ReportProblem), kit = useContext(DraftKit), descriptorPath = useContext(DescriptorPath);
  const files = useContext(ProjectFiles).filter(file => file.kind === "file").map(file => file.path).sort(), circuit = (draft.design as { sources?: string[] } | undefined)?.sources ?? [];
  const blocks = (draft.blocks ?? {}) as Record<string, OwnBuild>, names = Object.keys(blocks), shown = placed || names.length > 0;
  const [modules, setModules] = useState<ProjectModule[]>([]), [name, setName] = useState(""), list = useId(), field = useRef<HTMLInputElement>(null), lists = useRef<HTMLButtonElement>(null);
  useEffect(() => { let alive = true; if (shown && descriptorPath) void projectModules(descriptorPath).then(found => { if (alive) setModules(found?.modules ?? []); }); return () => { alive = false; }; }, [shown, descriptorPath]);
  if (isWaferSpace(draft.target)) {
    // A build for a target refuses both (check_assembly in daemon/nanomuckd/blocks.py), also from before the target was chosen.
    const places = Object.keys((draft.asic as { macros?: object } | undefined)?.macros ?? {}).length > 0;
    const left = [places && "places of finished blocks", names.length > 0 && `blocks that it builds itself (${names.join(", ")})`].filter(Boolean).join(" and ");
    const takeOut = () => { lists.current?.focus(); changeDraft(last => { const { blocks: _blocks, ...rest } = last, { macros: _macros, ...asic } = (rest.asic ?? {}) as Record<string, unknown>; return rest.asic ? { ...rest, asic } : rest; }); };
    return <div className="round-note"><p role="status">This project is made for wafer.space, which has its own lists for memories and finished blocks.</p>
      {left && <p role="status">This project also has {left}. A build stops at that.</p>}
      <button ref={lists} type="button" onClick={() => show("target.srams")}>Show these lists</button>{left && <button type="button" onClick={takeOut}>Take them out of the project</button>}
      {names.length > 0 && <small>The files of these blocks stay in the project.</small>}</div>;
  }
  const no = draft.target ? "A tile of Tiny Tapeout is one block. A build places no finished block in it."
    : kit && !WITH_BLOCKS.includes(kit) ? `A build places finished blocks only with sky130A, gf180mcuD and ihp-sg13g2. This project uses ${kit}.`
    : draft.chip && kit !== "sky130A" ? "A chip with pads of its own (Chip & pads) can hold finished blocks only with sky130A." : null;
  const write = (next: (all: Record<string, OwnBuild>) => Record<string, OwnBuild>) => changeDraft(last => { const { blocks: all, ...rest } = last, made = next((all ?? {}) as Record<string, OwnBuild>); return Object.keys(made).length ? { ...rest, blocks: made } : rest; });
  const wrong = !name ? "Write or choose the name of the module" : !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name) ? "A name of a module has letters, digits and _ only" : Object.hasOwn(blocks, name) ? `${name} is there already` : undefined;
  const add = () => {
    const file = modules.find(module => module.name === name)?.file, clock = (draft.asic as { clock?: { port?: string; periodNs?: number } } | undefined)?.clock;
    write(all => ({ ...all, [name]: { sources: file ? [file] : [], clock: { port: clock?.port || "clk", periodNs: clock?.periodNs ?? 20 }, dieArea: [0, 0, 0, 0] } })); setName(""); field.current?.focus();
  };
  return <>{no && <div className="round-note"><p role="status">{no}</p></div>}
    {shown && <div className="placed-blocks"><p><b>Blocks that this project builds itself</b></p>
      {names.map(block => <OwnBuildFields key={block} name={block} build={blocks[block]} files={files} circuit={circuit} onProblem={problem => report(`blocks.${block}`, problem)}
        change={next => write(all => ({ ...all, [block]: next }))} remove={() => { write(({ [block]: _gone, ...rest }) => rest); field.current?.focus(); }}
        takeOut={gone => changeDraft(last => ({ ...last, design: { ...(last.design as object), sources: circuit.filter(file => !gone.includes(file)) } }))} />)}
      <div className="new-build"><Help id="block.module"><label>Its module<input ref={field} aria-label="Module of the new block" list={list} spellCheck={false} value={name} onChange={event => setName(event.target.value.trim())} /></label></Help>
        <datalist id={list}>{modules.filter(module => !Object.hasOwn(blocks, module.name)).map(module => <option key={module.name} value={module.name}>{module.file}</option>)}</datalist>
        <button type="button" disabled={Boolean(wrong)} title={wrong} onClick={add}>Add this block</button></div></div>}</>;
}
/** The chip settings go away together with the plan of the pads: that is asked first. */
function RemovePlan({ chip, title, remove }: { chip: { pins?: unknown[]; supplies?: unknown[] }; title: string; remove: () => void }) {
  const [asking, setAsking] = useState(false), place = useRef<HTMLDivElement>(null), count = (list: unknown[] | undefined, one: string) => `${list?.length ?? 0} ${one}${list?.length === 1 ? "" : "s"}`;
  const keep = () => { place.current?.closest("details")?.querySelector<HTMLElement>("summary")?.focus(); setAsking(false); };
  if (!asking) return <button aria-label={`Remove ${title} section`} onClick={() => setAsking(true)}>Remove section</button>;
  return <div ref={place} role="group" aria-label="Remove the chip plan" className="round-note"><p>This also removes the plan of Chip & pads: {count(chip.pins, "pin")}, {count(chip.supplies, "supply pad")} and the size of the chip. A build then makes your circuit without pads. Nothing is saved before Validate & apply.</p>
    <button type="button" autoFocus onClick={keep}>Keep the plan</button><button type="button" onClick={remove}>Remove the plan</button></div>;
}
/** A tolerance run without a part that varies would be refused: said here, in the words of the form. */
const partsProblem = (config: { variation?: string; parameters?: object } | undefined) => config && (config.variation ?? "tolerance") === "tolerance" && !Object.keys(config.parameters ?? {}).length
  ? `Tick "Set: ${settingName("monteCarlo.parameters")}" and add a part. Or tick "Set: ${settingName("monteCarlo.variation")}" and choose what the process kit varies.` : null;
/** Path fields that the schema describes as plain text. */
const ALSO_PATHS = new Set(["microfabrication.profile", "microfabrication.device", "microfabrication.coupon"]);
/** The plain name of a setting, and small beside it the one of the project file, which the guides use. */
const Named = ({ path, title }: { path: string; title?: string }) => <>{title ?? settingName(path)} <code className="setting-key">{path.split(".").at(-1)}</code></>;
/** Beside a path field: which of its names the project does not have, and the nearest one that it has. */
function PathNotes({ path, names, root, put }: { path: string; names: string[]; root: SettingSchema; put: (wrong: string, instead: string) => void }) {
  const files = useContext(ProjectFiles), report = useContext(ReportMissing);
  const notes = names.filter(name => !portablePathProblem(name, root)).flatMap(name => pathNote(name, files, path.endsWith(".includeDirs") ? "directory" : "file", names) ?? []);
  const missing = notes.filter(note => note.missing).map(note => note.path).join("\n");
  useEffect(() => { report(path, missing); return () => report(path, ""); }, [report, path, missing]);
  return <div id={`${path}-files`} role="status" className="path-notes">{notes.map(note => <p key={note.path} className="settings-warning">{note.text}{note.instead && <> <button type="button" onClick={() => put(note.path, note.instead!)}>Use {note.instead}</button></>}</p>)}</div>;
}
function Field({ schema, root, value, path, optional = false, change }: { schema: SettingSchema; root: SettingSchema; value: unknown; path: string; optional?: boolean; change: (value: unknown) => void }) {
  const node = resolveSetting(schema, root);
  const descriptorPath = useContext(DescriptorPath);
  const draftKit = useContext(DraftKit), designTop = useContext(DesignTop), listed = useContext(ProjectFiles).length > 0;
  const report = useContext(ReportProblem);
  const [unread, setUnread] = useState<string | null>(null); // a text that is no number; the draft keeps the last good one
  const problem = unread ?? (path === "monteCarlo" ? partsProblem(value as object | undefined) : null) ?? settingProblem(schema, root, value, optional), draft = useContext(Draft);
  useProblem(path, problem);
  const [edited, setEdited] = useState(false), waiting = !edited && (value === "" || value === undefined); // nobody has been here yet: no mistake
  if (path === "asic.overrides") return <fieldset><legend>Advanced LibreLane variables</legend><LibreLaneVariables descriptorPath={descriptorPath} value={value as Record<string, unknown> | undefined} change={change} onProblem={(name, said) => report(`${path}.${name}`, said)} /></fieldset>;
  if (CURVE_LISTS[path] || path === "monteCarlo.parameters") return <FormAndText value={value} path={path} change={change} form={(write, hold) => CURVE_LISTS[path]
    ? <CurveRows path={path} value={value} change={write} onProblem={hold} /> : <VaryingParts value={value} change={write} onProblem={hold} />} />;
  if (PLACE_LISTS.has(path)) return <FormAndText value={value} path={path} change={change} form={(write, hold) => <PlaceLists path={path} value={value} change={write} onProblem={hold} />} />;
  if (PORT_TABLES[path]) return <PortField value={value} path={path} change={change} />;
  if (path === PARAMETERS) return <ParameterField value={value} path={path} change={change} />;
  if (path === "asic.dieArea") return <FormAndText value={value} path={path} change={change} form={(write, hold) => <DieSize value={value} change={write} onProblem={hold} />} />;
  if (node.properties) {
    const object = (value ?? {}) as Record<string, unknown>;
    const said = path.includes(".") ? SETTING_HELP[path] ?? node.description : undefined; // the text of a whole section stands above it
    const startOf = (at: string, child: SettingSchema) => { const empty = structuredClone(SETTING_START[at]) ?? initialSetting(child, root); return at === "layout.postLayout" ? newLayoutTest(empty as object, draft) : empty; };
    const put = (key: string, next: unknown) => { const { [key]: _old, ...rest } = object; change(next === undefined ? rest : { ...object, [key]: next }); };
    return <fieldset><legend><Named path={path} title={sections[path]?.[0]} /></legend>{said && <p>{said}</p>}
      {path === "simulation" && severalTests(draft as unknown as ProjectInfo["descriptor"]) && <p>This is the first of {testsInFile(draft as unknown as ProjectInfo["descriptor"]).length} tests. Change… beside a test in Run output changes its name and its files, and the other tests.</p>}
      {Object.entries(node.properties).map(([key, child]) => {
        const optional = !node.required?.includes(key), inner = resolveSetting(child, root), at = `${path}.${key}`, name = settingName(at);
        const ticked = optional && inner.type !== "boolean" && at !== PARAMETERS; // a yes or no has its own "Default"
        return <div key={key} className="setting-field" data-setting={at}>
          {ticked && <Help name={name} text={object[key] === undefined ? SETTING_HELP[at] ?? inner.description : undefined} row><label className="setting-enable"><input type="checkbox" checked={object[key] !== undefined} onChange={event => put(key, event.target.checked ? startOf(at, child) : undefined)} />
            <span>{inner.properties ? "Set up " : "Set: "}<Named path={at} title={inner.properties && name[0].toLowerCase() + name.slice(1)} /></span></label></Help>}
          {ticked && SETTING_USUAL[at] && <small className="setting-usual">{SETTING_USUAL[at]}</small>}
          {(!ticked || object[key] !== undefined) && <Field schema={child} root={root} value={object[key]} path={at} optional={optional} change={next => put(key, next)} />}
          {at === "asic.macros" && <BlockParts placed={object[key] !== undefined} />}
        </div>;
      })}</fieldset>;
  }
  const caption = path.split(".").at(-1)!, said = SETTING_HELP[path] ?? node.description;
  const unit = caption.endsWith("Ns") ? "ns" : caption.endsWith("Seconds") ? "s" : caption.endsWith("Percent") ? "%" : caption.endsWith("Um") ? "µm" : null;
  const pathHint = isPathRef(schema) && <small>Relative to the project folder and stored in the portable project file (forward slashes recommended).{!listed && " Only the form is checked here; this does not confirm the file exists."}</small>;
  const patternNote = unsupportedPattern(node.pattern) && <small className="runtime-warning">Format rule {node.pattern} cannot be checked in this view; the daemon checks it when you apply.</small>;
  const about = { name: settingName(path), text: said };
  const label = <span><Named path={path} />{unit && <small>Unit: {unit}</small>}{pathHint}{node.default !== undefined && <small>Default: {String(node.default)}</small>}{!optional && SETTING_USUAL[path] && <small>{path === "asic.scl" && kitNames("asic.pdk", root, "")?.includes(draftKit) ? `Usual with ${draftKit}: ${kitNames(path, root, draftKit)![0]}.` : SETTING_USUAL[path]}</small>}{node.description && <small>{said}</small>}{patternNote}</span>;
  const problemNote = problem && <small id={`${path}-problem`} className={waiting ? "setting-waiting" : "runtime-error"}>{problem}</small>;
  const fixed = node.const ?? (node.enum?.length === 1 && value === node.enum[0] ? value : undefined);
  if (fixed !== undefined) return <Help {...about} row><p className="setting-fixed"><Named path={path} /> <strong>{String(fixed)}</strong></p></Help>;
  if (node.enum) return <Help {...about}><label>{label}<select aria-label={path} value={String(value)} onChange={event => change(node.enum!.find(item => String(item) === event.target.value))}>{node.enum.map(item => <option key={String(item)}>{String(item)}</option>)}</select></label></Help>;
  if (node.type === "boolean" && optional) return <Help {...about} row><label className="setting-choice"><span><Named path={path} /></span><select aria-label={path} value={value === undefined ? "" : String(Boolean(value))} onChange={event => change(event.target.value ? event.target.value === "true" : undefined)}>
    <option value="">Default{typeof node.default === "boolean" ? ` (${node.default ? "on" : "off"})` : ""}</option><option value="true">On</option><option value="false">Off</option></select></label></Help>;
  if (node.type === "boolean") return <Help {...about} row><label className="setting-enable"><input aria-label={path} type="checkbox" checked={Boolean(value)} onChange={event => change(event.target.checked)} />{label}</label></Help>;
  if (node.type === "array" && typeof node.items === "object" && resolveSetting(node.items, root).type === "string") return <Help {...about}><StringList value={value as string[]} path={path} paths={isPathRef(node.items)} unique={Boolean(node.uniqueItems)} root={root} change={change} /></Help>;
  if (node.type === "object" || node.type === "array") return <Help {...about}><JsonField value={value} path={path} said={said} change={change} /></Help>;
  if (node.type === "number" || node.type === "integer") return <Help {...about}><label>{label}<NumberInput label={path} note={false} {...clockField(path)} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${path}-problem` : undefined}
    value={typeof value === "number" ? value : null} onValue={change} onProblem={(_id, _label, said) => setUnread(said)} />{problemNote}{path === "asic.clock.periodNs" && !problem && <ClockNote kit={draftKit} ns={value as number} sdc={(draft.asic as { sdc?: string } | undefined)?.sdc} />}</label></Help>;
  const names = kitNames(path, root, draftKit);
  const warning = kitWarning(path, root, value, draftKit) ?? (path === "simulation.top" && value && value === designTop
    ? `${designTop} is the design itself. A simulation needs a test: write its module here, for example ${designTop}_tb.` : null);
  const isPath = isPathRef(schema) || ALSO_PATHS.has(path);
  return <><Help {...about}><label>{label}<input aria-label={path} aria-invalid={problem && !waiting ? true : undefined} aria-describedby={problem ? `${path}-problem` : warning ? `${path}-warning` : isPath ? `${path}-files` : undefined} list={names && `${path}-names`} type="text" value={String(value ?? "")} onChange={event => { setEdited(true); change(event.target.value); }} />{names && <datalist id={`${path}-names`}>{names.map(name => <option key={name} value={name} />)}</datalist>}{problemNote}{!problem && warning && <small id={`${path}-warning`} role="status" className="settings-warning">{warning}</small>}</label></Help>
    {isPath && <PathNotes path={path} names={[String(value ?? "")]} root={root} put={(_wrong, instead) => change(instead)} />}
    {isTopPlace(path) && <TopModuleChoice at={path} value={String(value ?? "")} draft={draft as Partial<ProjectInfo["descriptor"]>} descriptorPath={descriptorPath} change={change} />}</>;
}
function StringList({ value, path, paths, unique, root, change }: { value: string[]; path: string; paths: boolean; unique: boolean; root: SettingSchema; change: (value: unknown) => void }) {
  const [text, setText] = useState((value ?? []).join("\n"));
  const items = value ?? [], files = useContext(ProjectFiles), folder = useContext(ProjectRoot), descriptorPath = useContext(DescriptorPath), draft = useContext(Draft) as Partial<ProjectInfo["descriptor"]>;
  const write = (next: string[]) => { setText(next.join("\n")); change(next); };
  const [last, setLast] = useState(value);
  // Another field added a line (Record beside a limit): the text shows it. What is typed here comes back as the same lines.
  if (value !== last) { setLast(value); const typedNow = text.split("\n").flatMap(line => paths ? splitPaths(line, files) : line.trim() || []); if (typedNow.join("\n") !== items.join("\n")) setText(items.join("\n")); }
  const duplicate = unique ? items.find((item, index) => items.indexOf(item) !== index) : undefined;
  const problem = duplicate !== undefined ? `${duplicate} is listed more than once; each entry must be unique.`
    : paths ? items.map(item => portablePathProblem(item, root)).find(Boolean) ?? null : null;
  useProblem(path, problem);
  return <><label><span><Named path={path} /></span><small>{paths ? `One project-relative path per line (for example src/top.sv); order is preserved.${files.length ? "" : " Only the form is checked here, not whether each file exists."}` : "One entry per line; order is preserved."}</small><textarea aria-label={path} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${path}-problem` : paths ? `${path}-files` : undefined} value={text} onChange={event => {
    setText(event.target.value); change(event.target.value.split("\n").flatMap(line => paths ? splitPaths(line, files) : line.trim() || []));
  }} />{problem && <small id={`${path}-problem`} className="runtime-error">{problem}</small>}</label>
    {paths && <PathNotes path={path} names={items} root={root} put={(wrong, instead) => write(items.map(item => item === wrong ? instead : item))} />}
    {path === "digitalVerification.formal.sources" && <ProofFilesChoice value={items} files={files} root={folder} descriptorPath={descriptorPath} design={draft.design} change={write} />}</>;
}
/**
 * A form, and below it the same values as text for what the form does not hold. Each shows what was written in the other. Something wrong
 * stands only where it was typed, and a change on the other side would drop it: that side waits.
 */
function FormAndText({ value, path, change, form }: { value: unknown; path: string; change: (value: unknown) => void; form: (write: (value: unknown) => void, hold: OnFormProblem) => ReactNode }) {
  const [writes, setWrites] = useState({ form: 0, text: 0 }), [textWrong, setTextWrong] = useState(false), [formWrong, setFormWrong] = useState(false);
  const report = useContext(ReportProblem), text = useRef<HTMLDetailsElement>(null);
  const takeBack = () => { setTextWrong(false); setWrites(last => ({ ...last, form: last.form + 1 })); text.current?.querySelector("summary")?.focus(); };
  return <Help name={settingName(path)} text={SETTING_HELP[path]}><div><span><Named path={path} /></span>
    {textWrong && <p role="status" className="settings-warning">The text below has a mistake, so these fields wait. Correct it under Edit as text, or take it back. <button type="button" onClick={takeBack}>Take back the text</button></p>}
    <fieldset className="form-lock" disabled={textWrong}><Fragment key={writes.text}>{form(next => { if (textWrong) return; setWrites(last => ({ ...last, form: last.form + 1 })); change(next); }, (problem, typed) => { report(path, problem); setFormWrong(typed); })}</Fragment></fieldset>
    <details ref={text}><summary>Edit as text</summary><JsonField key={writes.form} value={value} path={`${path} as text`} waits={formWrong} onInvalid={setTextWrong} change={next => { setWrites(last => ({ ...last, text: last.text + 1 })); change(next); }} /></details>
  </div></Help>;
}
function JsonField({ value, path, said, waits = false, change, onInvalid }: { value: unknown; path: string; /** What belongs here, in one sentence. */ said?: string; /** A field of the form beside it has to be corrected first. */ waits?: boolean; change: (value: unknown) => void; onInvalid?: (invalid: boolean) => void }) {
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [invalid, setInvalid] = useState(false);
  const mark = (wrong: boolean) => { setInvalid(wrong); onInvalid?.(wrong); };
  useProblem(path, invalid ? "Invalid JSON — correct this field before applying." : null);
  // An unparsable edit stays local; the draft keeps the last valid value instead of a placeholder string.
  return <label><span><Named path={path.replace(/ as text$/, "")} /> · written as JSON{said && <small>{said}</small>}</span><textarea aria-label={path} aria-invalid={invalid || undefined} readOnly={waits} aria-describedby={waits ? `${path}-waits` : undefined} value={text ?? ""} onChange={event => {
    setText(event.target.value); try { change(JSON.parse(event.target.value)); mark(false); } catch { mark(true); }
  }} />{waits && <small id={`${path}-waits`}>A field above has a mistake. Correct it first, then you can write here.</small>}{invalid && <small role="alert">Invalid JSON — correct this field before applying.</small>}</label>;
}
const ioDelays = (descriptor: unknown) => (descriptor as { digitalVerification?: { constraints?: { ioDelays?: unknown } } }).digitalVerification?.constraints?.ioDelays;
const NO_FILES: ProjectFile[] = [];
const NO_RUNS: readonly string[] = [];
/** The field of a setting. For one that is not set yet: the box that adds it, or the group that it belongs to. */
function fieldOf(section: HTMLElement, path: string): HTMLElement | null {
  const rows = [...section.querySelectorAll<HTMLElement>("[data-setting]")];
  for (let at = path; at.includes("."); at = at.slice(0, at.lastIndexOf("."))) {
    const row = rows.find(item => item.dataset.setting === at);
    if (!row) continue;
    // A form that still waits for its fields takes the cursor itself. The text field below it is folded away and can take none.
    const fields = [...row.querySelectorAll<HTMLElement>("input, select, textarea")];
    return row.querySelector<HTMLElement>(`[aria-label="${at}"]`) ?? fields.find(field => !field.closest("details:not([open])")) ?? row.querySelector<HTMLElement>("[tabindex]") ?? fields[0] ?? null;
  }
  return null;
}

export function ProjectSettingsPanel({ project, files = NO_FILES, beforeSave, saveProject = api.saveSettings, onSaved, onClose, onConditions, initialSection, initialField, workbench, runs = NO_RUNS }: { /** Opens the card of the test in every corner. */ onConditions?: () => void; project: ProjectInfo; /** What runs in this project now, one line each: the settings wait for it. */ runs?: readonly string[]; workbench?: WorkbenchFiles | null; /** What the Explorer lists: names that are not there are said at their field. */ files?: ProjectFile[]; beforeSave: () => Promise<void>; saveProject?: typeof api.saveSettings; onSaved: (project: ProjectInfo) => Promise<void>; onClose: () => void; initialSection?: string; /** The setting that a button is about, such as asic.clock.periodNs: the cursor goes there. */ initialField?: string }) {
  const settingsBody = useRef<HTMLDivElement>(null);
  const [schema, setSchema] = useState<SettingSchema | null>(null);
  const [snapshot, setSnapshot] = useState(project);
  const [draft, setDraft] = useState<Record<string, unknown>>(structuredClone(project.descriptor)), typed = useRef(draft);
  typed.current = draft;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(""), [open, setOpen] = useState(false);
  /** The save was refused because something runs. "named": what it is was on the screen, so its end can be seen here, too. */
  const [waits, setWaits] = useState<"no" | "asked" | "named">("no"), going = runs.length;
  useEffect(() => { if (waits === "asked" && going) setWaits("named"); }, [waits, going]);
  const answer = useRef<HTMLDivElement>(null);
  const [answers, setAnswers] = useState(0);
  const [revision, setRevision] = useState(0);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const report = useCallback((path: string, problem: string | null) => setProblems(current => {
    if ((current[path] ?? null) === problem) return current;
    const next = { ...current }; if (problem) next[path] = problem; else delete next[path]; return next;
  }), []);
  // "Settings saved" is about what was saved: it goes with the next change, right or wrong. The name of a written timing file is no change by a person.
  const named = useRef(false), typedClock = useRef(false);
  useEffect(() => { if (named.current) named.current = false; else setMessage(""); }, [draft, problems]);
  const timing = usePortTiming(snapshot, draft), [written, setWritten] = useState<ProjectFile[]>([]);
  const [missing, setMissing] = useState<Record<string, string>>({});
  const reportMissing = useCallback((path: string, names: string) => setMissing(current => (current[path] ?? "") === names ? current : { ...current, [path]: names }), []);
  const absent = [...new Set(Object.values(missing).flatMap(names => names ? names.split("\n") : []))];
  const notThere = absent.length ? `Not in the project yet: ${absent.join(", ")}.` : "";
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
  /** Where the page opens: at a section, or at one setting, which a command names as asic.macros. The blocks of a wafer.space chip have their own lists. */
  const single = initialSection?.includes(".") ? initialSection === "asic.macros" && isWaferSpace(project.descriptor.target) ? "target.srams" : initialSection : undefined;
  const firstSection = single ? single.split(".")[0] : initialSection, firstField = initialField ?? single;
  const showSetting = useCallback((path: string) => {
    const section = settingsBody.current?.querySelector<HTMLDetailsElement>(`[data-settings-section="${path.split(".")[0]}"]`), field = section && fieldOf(section, path);
    if (!section) return;
    section.open = true; field?.scrollIntoView?.({ block: "center" }); (field ?? section.querySelector("summary"))?.focus();
  }, []);
  // A part that is added or removed moves to another place on the page, and the pressed button goes away with it.
  const [moved, setMoved] = useState("");
  useEffect(() => {
    if (!moved) return;
    const summary = settingsBody.current?.querySelector<HTMLElement>(`${moved} > summary`);
    summary?.scrollIntoView?.({ block: "nearest" }); summary?.focus(); setMoved("");
  }, [moved]);
  useEffect(() => {
    const page = settingsBody.current;
    if (!schema || !page) return undefined;
    const section = [...page.querySelectorAll<HTMLDetailsElement>("details[data-settings-section]")].find(item => item.dataset.settingsSection === firstSection);
    if (section) section.open = true;
    const field = section && firstField ? fieldOf(section, firstField) : null;
    // Until the settings are read the page itself has the focus: the first button in it throws the edits away.
    if (document.activeElement === page || document.activeElement === document.body) (field ?? (section ?? page).querySelector("summary"))?.focus({ preventScroll: true });
    return field ? holdInView(field, "center") : section && holdInView(section);
  }, [schema, firstSection, firstField]);
  useEffect(() => { let alive = true; void Promise.all([api.settingsSchema(), api.openProject(project.descriptorPath)]).then(([nextSchema, next]) => { if (alive) { setSchema(nextSchema); setSnapshot(next); setDraft(structuredClone(next.descriptor)); } }).catch(error => { if (alive) setError(String(error)); }); return () => { alive = false; }; }, [project.descriptorPath, revision]);
  // The button stands in the foot of the window, its answer at the end of a long page: bring the answer into view, every time.
  useEffect(() => { if (answers) answer.current?.scrollIntoView?.({ block: "nearest" }); }, [answers]);
  /** `times`: the table of times becomes the timing file of the chip build in the same step. `replace`: another text in that file may go. */
  const apply = async (times?: { replace: boolean }) => {
    if (problemList.length) return;
    setBusy(true); setError(null); setMessage(""); setWaits("no");
    try {
      await beforeSave();
      const before = snapshot.descriptor, die = (from: unknown) => canonical((from as { asic?: { dieArea?: unknown } }).asic?.dieArea);
      const values = (from: unknown) => canonical((from as { design?: { parameters?: unknown } }).design?.parameters);
      // Another circuit at the top does not have the size of the example that the project began with, nor the parameters of the module before. What was typed together with it stays.
      const another = (draft.design as { top?: string } | undefined)?.top !== before.design?.top, size = another && die(draft) === die(before), given = another && values(draft) === values(before);
      const fitted = <T extends object>(from: T): T => { const now = size && die(from) === die(draft) ? withoutStarterSize(from) : from; return given && values(now) === values(draft) ? withoutValues(now) : now; };
      const sent = fitted(draft);
      const made = times ? await api.usePortTiming(snapshot, sent, times.replace) : null;
      const next = made?.project ?? await saveProject(snapshot, sent as unknown as ProjectInfo["descriptor"]);
      if (made) setWritten([{ path: made.path, kind: "file" } as ProjectFile]);
      // The form takes only what the save itself has changed: what was typed while it was on its way is newer.
      let now = fitted(typed.current);
      const file = (from: unknown) => (from as { asic?: { sdc?: string } }).asic?.sdc;
      if (made && now.asic && file(now) === file(sent) && file(now) !== made.path) now = { ...now, asic: { ...now.asic, sdc: made.path } };
      if (now !== typed.current) { named.current = true; setDraft(now); }
      const fileWords = made ? `The next chip build uses the times of the table: ${made.path}.${made.trashed ? ` The old file is in the trash of the project: ${made.trashed}.` : ""} `
        : timing.seen?.build?.file && timing.seen.build.uses !== "table" && canonical(ioDelays(draft)) !== canonical(ioDelays(snapshot.descriptor)) ? 'The chip build does not use the new times yet. Press "Use these times in the chip build" beside the table. ' : "";
      const drawing = await drawingFollows(next);
      // Said as soon as it is true, and the window is free: what follows asks the tools, and that can take a while on a busy PC.
      setSnapshot(next); setOpen(Boolean(notThere) || drawing?.again === false); setMessage(`Settings saved. ${die(sent) === die(draft) ? "" : "The chip size of the example is gone, because the design is another one now. The build chooses the size. "}${values(sent) === values(draft) ? "" : `${VALUES_GONE} `}${fileWords}${drawing ? `${drawing.words} ` : ""}${notThere ? `${notThere} A run that needs ${absent.length > 1 ? "them" : "it"} will stop. ` : ""}Existing outputs are historical; rerun affected stages before reviewing evidence.`); setAnswers(count => count + 1);
      void onSaved(next).catch(() => undefined);
    } catch (error) { const words = error instanceof Error ? error.message : String(error); setError(words); setWaits(/^(Wait for this project's active runs|A build experiment is running for this project)/.test(words) ? "asked" : "no"); }
    finally { setBusy(false); setAnswers(count => count + 1); }
  };
  // The Explorer reads the folder a moment later: the file that was just written is there already. An empty list means that nobody knows the files.
  const known = files.length ? [...files, ...written.filter(item => !files.some(file => file.path === item.path))] : files;
  /** What the project has stands first, everything else under "Add another part". The workbench can have files without a section here. */
  const used = (key: string, now = draft) => now[key] !== undefined || (key === "microfabrication" && workbenchSays(workbench) !== null);
  const offered = Object.keys(sections).filter(key => key !== "chip" || draft.chip !== undefined), inUse = offered.filter(key => used(key)), others = offered.filter(key => !used(key));
  const part = (schema: SettingSchema, key: string) => { const [title, help] = sections[key], remove = () => { const next = { ...draft }; delete next[key]; setDraft(next); setMoved(used(key, next) ? `[data-settings-section="${key}"]` : "[data-settings-more]"); }; return <details key={key} data-settings-section={key} open={draft[key] !== undefined || firstSection === key}><summary>{title}{draft[key] === undefined && used(key) ? " · no profile" : ""}{changedSections.includes(key) ? " · modified" : ""}{problemList.some(([path]) => path === key || path.startsWith(`${key}.`) || (key === "asic" && path.startsWith("blocks."))) ? " · needs correction" : ""}</summary><p>{help}</p>{key === "microfabrication" && workbenchSays(workbench) && <p>{workbenchSays(workbench)}</p>}
        {draft[key] === undefined ? <button onClick={() => { if (key === "asic") typedClock.current = false; setDraft({ ...draft, [key]: key === "asic" ? withProjectProcess(withKeptProcess(newPart(key, schema) as object, snapshot.descriptor.name), draft, schema.properties?.asic?.["x-kits"]) : key === "layout" ? newLayoutPart(newPart(key, schema) as object, draft, known.map(file => file.path)) : newPart(key, schema) }); setMoved(`[data-settings-section="${key}"]`); }}>Configure {title}</button> : <><Field schema={sectionSchema(key, schema, draft[key])} root={schema} value={draft[key]} path={key} change={value => setDraft({ ...draft, [key]: key === "asic" && !snapshot.descriptor.asic ? followClock(draft.asic as object, value as object, typedClock) : value })} />{key === "target" && <RoundNotes root={schema} draft={draft} saved={canonical(draft.asic) === canonical(snapshot.descriptor.asic)} write={setDraft} />}{key === "chip" ? <RemovePlan chip={draft.chip as object} title={title} remove={remove} /> : <button aria-label={`Remove ${title} section`} onClick={remove}>Remove section</button>}</>}
      </details>; };
  return <Modal open title="Project settings" size={880} initialFocus={settingsBody} onClose={onClose} dirty={dirty} blockedReason={busy ? "Wait for the settings to finish saving" : undefined} secondary="Close"
      discardQuestion={`Discard unsaved project settings changes${problemList.length ? ", including fields that still need correction" : ""}? Copy the pending configuration first if you need it.`}
      primary={{ label: "Validate & apply", onSelect: () => void apply(), busy, disabledReason: !schema ? "The settings are still loading" : problemList.length > 0 ? "Correct the listed fields first" : undefined }}>
    <div className="project-settings"><div ref={settingsBody} tabIndex={-1} className="runtime-body"><p>Apply validates and saves the portable project file. It does not start tools. Optional overrides can be removed to restore engine defaults. Native tool settings and foundry qualification rules are not replaced here.</p>
      <p>File paths here (sources, testbenches, constraints, netlists) are relative to the project folder <code>{snapshot.root}</code> and travel with the project. Tool executables, versions and other machine-specific locations are runtime bindings kept outside the project; set them in View → Panels → Design suite.</p>
      {changedSections.length > 0 && <div role="status" className="runtime-warning">Requires rerun after applying: {changedSections.map(key => sections[key][0]).join(", ")}. Dependent stages may also become out of date.</div>}
      {schema ? <EveryCorner.Provider value={onConditions ? { open: () => { onClose(); onConditions(); }, wait: busy || dirty ? "Apply your changes first." : undefined } : null}><Draft.Provider value={draft}><ShowSetting.Provider value={showSetting}><ChangeDraft.Provider value={setDraft}><ReportProblem.Provider value={report}><DescriptorPath.Provider value={snapshot.descriptorPath}><DraftKit.Provider value={String((draft.asic as { pdk?: unknown } | undefined)?.pdk ?? "")}><DesignTop.Provider value={String((draft.design as { top?: unknown } | undefined)?.top ?? "")}><ProjectRoot.Provider value={snapshot.root}><ProjectFiles.Provider value={known}><PortTimingProvider {...timing} periodNs={(draft.asic as { clock?: { periodNs?: number } } | undefined)?.clock?.periodNs} blocked={busy ? "The settings are being saved." : problemList.length ? "Correct the marked fields of this window first." : null} use={replace => void apply({ replace })}><ReportMissing.Provider value={reportMissing}><div key={revision}>{inUse.map(key => part(schema, key))}
        {others.length > 0 && <details data-settings-more className="settings-more" open={!inUse.length || others.includes(firstSection ?? "")}><summary>Add another part <small>{others.map(key => sections[key][0]).join(", ")}</small></summary>{others.map(key => part(schema, key))}</details>}<details><summary>Review pending project configuration</summary><pre>{JSON.stringify(draft, null, 2)}</pre></details></div></ReportMissing.Provider></PortTimingProvider></ProjectFiles.Provider></ProjectRoot.Provider></DesignTop.Provider></DraftKit.Provider></DescriptorPath.Provider></ReportProblem.Provider></ChangeDraft.Provider></ShowSetting.Provider></Draft.Provider></EveryCorner.Provider> : <p>Loading settings…</p>}
      <div ref={answer}>{error && waits === "named" && !going ? <p role="status" className="settings-answer" data-settings-wait>The run has ended. Press Validate & apply now.</p>
        : error && <p role="alert" className="settings-answer runtime-error">{waits === "named" ? `Not saved yet: ${going > 1 ? "runs of this project have" : "a run of this project has"} to end first. ${runs.map(line => line.replace(/\.$/, "")).join(". ")}. Wait for ${going > 1 ? "them" : "it"}, or stop ${going > 1 ? "them" : "it"}.` : error}</p>}{message && <p role="status" className={`settings-answer${open ? " settings-warning" : ""}`}>{message}</p>}</div>
      {problemList.length > 0 && <div role="status" className="runtime-warning" aria-label="Fields to correct">Correct {problemList.length === 1 ? "this field" : `these ${problemList.length} fields`} before applying:<ul>{problemList.map(([path, problem]) => <li key={path}>{SETTING_NAME[path] && `${SETTING_NAME[path]} `}<code>{path}</code> — {problem}</li>)}</ul></div>}
      {notThere && (dirty || !message) && <div role="status" className="runtime-warning" aria-label="Names that are not in the project">{notThere} You can apply all the same and write {absent.length > 1 ? "them" : "it"} later.</div>}
      <div className="dialog-bar"><button disabled={busy} onClick={() => discard("reload")}>Discard edits & reload</button></div>{confirmDiscard("reload")}
    </div></div></Modal>;
}
