import { CircleAlert } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { usualPeriod } from "../ide/clockPeriod";
import { pdkTitle } from "../ide/gdsView";
import { keepProcess } from "../ide/keptProcess";
import { moduleNameFrom } from "../ide/projectName";
import { buildStarter, DEFAULT_NODE, FILE_TYPES, nameLabel, renameStarter, setupFields, starterPreset, StarterError, WORKFLOWS, type StarterFile, type StarterNode, type StarterPlan } from "../ide/projectStarter";
import type { PdkNode } from "../types";
import { Modal, NumberInput, useNumberProblems } from "../ui";
import { ClockNote } from "./ClockNote";
import { Help } from "./FieldHelp";
import "./project-setup.css";

/** The processes a project can be made for. ASAP7 is not among them: no factory makes it, and only its own sample uses it. */
const NODES: PdkNode[] = ["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l"];
const ABOUT_NODE: Record<PdkNode, string> = {
  sky130A: "SkyWater, 130 nm, 1.8 V: the process of most examples here.",
  gf180mcuD: "GlobalFoundries, 180 nm, 3.3 V and 5 V: the process of the wafer.space chips.",
  "ihp-sg13g2": "IHP, 130 nm, 1.2 V, with fast bipolar transistors.",
  "ihp-sg13cmos5l": "IHP, 130 nm, 1.2 V, without bipolar transistors: the process of the Tiny Tapeout IHP tiles.",
};

const bringIntoView = (element: HTMLElement | null) => { element?.scrollIntoView?.({ block: "nearest" }); };

export function ProjectSetupWizard({ name, busy, note, onCreate, onClose }: {
  name: string; busy: boolean; /** What is wrong with the parent folder: its field is on the card behind this dialog. */ note?: ReactNode; onCreate: (plan: StarterPlan) => void; onClose: () => void;
}) {
  const [domain, setDomain] = useState("digital");
  const [top, setTop] = useState(() => moduleNameFrom(name));
  const [files, setFiles] = useState(() => starterPreset("digital", top));
  const [more, setMore] = useState<boolean | null>(null); // the files that this kind does not start with; null: not touched
  const [typedNs, setClockNs] = useState<number | null>(null); // null: the usual one of the process
  const numbers = useNumberProblems();
  const [physical, setPhysical] = useState(false);
  const [chosen, setNode] = useState<StarterNode | null>(null);
  // The process kits on this computer; null until the service has answered: until then only the standard process can be chosen.
  const [installed, setInstalled] = useState<StarterNode[] | null>(null);
  useEffect(() => {
    let open = true;
    void api.processNodes().then(nodes => {
      if (open) setInstalled(nodes.flatMap(item => {
        const id = NODES.find(known => known === item.id);
        return id && item.defaultScl && item.installation.installed ? [{ id, scl: item.defaultScl }] : [];
      }));
    }).catch(() => undefined);
    return () => { open = false; };
  }, []);
  // The choices as the wizard opened: closing it with others asks before they are thrown away.
  const choices = JSON.stringify([domain, files, top, typedNs, physical, chosen?.id]);
  const [offered] = useState(choices);
  const asked = setupFields(files), usual = WORKFLOWS[domain]!.kinds;
  // What a workflow begins with stays in the form when its files are not wanted: the choice counts for the chip build that is set up later.
  const begins = setupFields(starterPreset(domain)), shown = { has: (field: "process" | "clock" | "asic") => asked.has(field) || begins.has(field) };
  const node = chosen ?? installed?.find(item => item.id === DEFAULT_NODE.id) ?? installed?.[0] ?? DEFAULT_NODE;
  const clockNs = typedNs ?? usualPeriod(node.id);
  // A drawing is worth nothing in another process, so the choice between several is the person's.
  const undecided = !chosen && (installed?.length ?? 0) > 1 && files.some(file => file.enabled && (file.kind === "layout" || file.kind === "schematic"));
  let plan: StarterPlan | undefined, error: StarterError | undefined;
  try { plan = buildStarter({ top, clockNs, physical: physical && asked.has("asic"), files, node, nodeInstalled: Boolean(installed?.some(item => item.id === node.id)) }); } catch (reason) { if (!(reason instanceof StarterError)) throw reason; error = reason; }
  const reason = numbers.reason ?? (undecided ? "Choose the chip process" : error?.message);
  const submit = () => {
    if (!plan || reason || busy) return;
    if (shown.has("process") && !plan.settings.asic) keepProcess(name, { pdk: node.id, scl: node.scl, periodNs: clockNs });
    onCreate(plan);
  };
  const errorId = useId();
  /** The one problem of the form stands under the field that has to change. */
  const problem = (field: StarterError["field"]) => error?.field === field && <p id={errorId} role="alert" className="ui-field-error setup-problem"><CircleAlert size={14} aria-hidden="true" /><span>{error.message}</span></p>;
  const marked = (field: StarterError["field"]) => error?.field === field ? { "aria-invalid": true, "aria-describedby": errorId } as const : {};
  const change = (kind: StarterFile["kind"], part: Partial<StarterFile>) => {
    if (!usual.includes(kind)) setMore(true); // it was forced open for a problem, and must not close when that is repaired
    setFiles(current => { const next = current.map(item => item.kind === kind ? { ...item, ...part } : item); return part.path === undefined ? renameStarter(next, top) : next; });
  };
  const rows = (list: StarterFile[]) => list.map(file => <div key={file.kind}><div className="setup-file-row">
    <label><input type="checkbox" checked={file.enabled} onChange={event => change(file.kind, { enabled: event.target.checked })} />{FILE_TYPES.find(type => type.kind === file.kind)!.label}</label>
    {file.enabled && <input aria-label={`${file.kind} file path`} value={file.path} {...marked(file.kind)} onChange={event => change(file.kind, { path: event.target.value })} />}
  </div>{problem(file.kind)}</div>);
  const others = files.filter(file => !usual.includes(file.kind)), ticked = others.filter(file => file.enabled).length, wrongInside = others.some(file => file.kind === error?.field);
  return <Modal open title={`Set up ${name || "your project"}`} size={880} onClose={onClose} blockedReason={busy ? "The project is being created" : undefined} secondary="Back"
    dirty={choices !== offered || numbers.reason !== null} discardQuestion="Discard the project setup choices?"
    primary={{ label: busy ? "Creating project…" : files.some(file => file.enabled) ? "Create project and files" : "Create empty project", busy, disabledReason: reason, onSelect: submit }}>
    <div className="project-setup-wizard" onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement && event.target.type !== "checkbox") { event.preventDefault(); submit(); } }}>
    <div className="dialog-bar"><small>NEW EMPTY PROJECT</small></div>
    {note && <div role="alert" ref={bringIntoView}>{note}</div>}
    <p>Choose the files and structure you need. Nothing is built or run automatically.</p>
    <fieldset disabled={busy}><legend>1 · Choose a starting workflow</legend>
      <Help id="setup.workflow" fill><label>Workflow<select aria-label="Workflow" value={domain} onChange={event => { const workflow = event.target.value; setDomain(workflow); setFiles(starterPreset(workflow, top)); setPhysical(false); setMore(null); }}>
        {Object.entries(WORKFLOWS).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
      </select></label></Help>
      {WORKFLOWS[domain]!.about && <p className="setup-limits">{WORKFLOWS[domain]!.about}</p>}
      {shown.has("process") && <><Help id="setup.process" fill><label>Chip process<select aria-label="Chip process" value={undecided ? "" : node.id} onChange={event => setNode(installed?.find(item => item.id === event.target.value) ?? DEFAULT_NODE)}>
        {undecided && <option value="" disabled>Please choose</option>}
        {NODES.map(id => { const there = installed?.some(item => item.id === id); return <option key={id} value={id} disabled={id !== DEFAULT_NODE.id && !there}>{pdkTitle(id)}{installed && !there ? " (not installed)" : ""}</option>; })}
      </select></label></Help>
      <p className="setup-limits">{undecided ? "A drawing belongs to one process: its layers and parts mean nothing in another." : ABOUT_NODE[node.id]} {installed && installed.length < NODES.length && "Close this and search (Ctrl+Shift+P) for Process nodes to see how to install another one."}</p></>}
      {asked.has("name") && <><Help id="setup.top" name={nameLabel(files)} fill><label>{nameLabel(files)}<input value={top} spellCheck={false} {...marked("name")} onChange={event => { const next = event.target.value; setFiles(current => renameStarter(current, top, next)); setTop(next); }} /></label></Help>{problem("name")}</>}
      {shown.has("clock") && <><Help id="setup.clock" fill><label>Digital clock period (ns)<NumberInput label="Digital clock period (ns)" min={0.01} max={1000000} unit="ns" clock value={clockNs} onValue={setClockNs} {...numbers.guard} /></label></Help><ClockNote kit={node.id} ns={numbers.reason ? null : clockNs} />{problem("clock")}</>}
      {shown.has("asic") && <><Help id="setup.asic" row><label className="setup-check"><input type="checkbox" checked={physical && asked.has("asic")} disabled={!asked.has("asic")} onChange={event => setPhysical(event.target.checked)} />Configure {pdkTitle(node.id)} / LibreLane ASIC build (requires tools and PDK)</label></Help>{problem("asic")}
        {!asked.has("asic") ? <p className="setup-limits">A chip build needs a design file. Add yours later: Project settings, Digital ASIC build, then starts with this process and this clock.</p>
          : !physical && <p className="setup-limits">You can also do this later. Project settings, Digital ASIC build, then starts with this process and this clock.</p>}</>}
    </fieldset>
    <fieldset disabled={busy} className="setup-files"><legend>2 · Select files and edit relative paths</legend>
      {rows(files.filter(file => usual.includes(file.kind)))}
      <details className="setup-more" open={(more ?? !usual.length) || wrongInside} onToggle={event => { if (wrongInside) event.currentTarget.open = true; setMore(event.currentTarget.open); }}>
        <summary>{usual.length ? "More files" : "Files"}{ticked > 0 && ` (${ticked} chosen)`}</summary>{rows(others)}
      </details>
    </fieldset>
    <p className="setup-limits">Folders are created from these paths. You can add, rename and remove files later.</p>
    {plan && <details><summary>3 · Preview {plan.files.length} {plan.files.length === 1 ? "file" : "files"} and project configuration</summary>{plan.files.map(file => <details key={file.path}><summary>{file.path}</summary><pre>{file.content}</pre></details>)}<pre>{JSON.stringify(plan.settings, null, 2)}</pre></details>}
  </div></Modal>;
}
