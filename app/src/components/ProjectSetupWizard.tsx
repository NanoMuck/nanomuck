import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { pdkTitle } from "../ide/gdsView";
import { buildStarter, DEFAULT_NODE, FILE_TYPES, renameStarter, starterPreset, type StarterNode, type StarterPlan } from "../ide/projectStarter";
import type { PdkNode } from "../types";
import { Modal, NumberInput, useNumberProblems } from "../ui";
import { Help } from "./FieldHelp";

/** The processes a project can be made for. ASAP7 is not among them: no factory makes it, and only its own sample uses it. */
const NODES: PdkNode[] = ["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l"];

const bringIntoView = (element: HTMLElement | null) => { element?.scrollIntoView?.({ block: "nearest" }); };

export function ProjectSetupWizard({ name, busy, note, onCreate, onClose }: {
  name: string; busy: boolean; /** What is wrong with the parent folder: its field is on the card behind this dialog. */ note?: ReactNode; onCreate: (plan: StarterPlan) => void; onClose: () => void;
}) {
  const [domain, setDomain] = useState("digital");
  const [files, setFiles] = useState(() => starterPreset("digital"));
  const [top, setTop] = useState("my_design");
  const [clockNs, setClockNs] = useState(10);
  const numbers = useNumberProblems();
  const [physical, setPhysical] = useState(false);
  const [node, setNode] = useState(DEFAULT_NODE);
  // The process kits on this computer; null until the service has answered: then only the standard process can be chosen.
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
  const choices = JSON.stringify([domain, files, top, clockNs, physical, node.id]);
  const [offered] = useState(choices);
  let plan: StarterPlan | undefined, error = "";
  try { plan = buildStarter({ top, clockNs, physical, files, node, nodeInstalled: Boolean(installed?.some(item => item.id === node.id)) }); } catch (reason) { error = String(reason).replace(/^Error: /, ""); }
  return <Modal open title={`Set up ${name || "your project"}`} size={880} onClose={onClose} blockedReason={busy ? "The project is being created" : undefined} secondary="Back"
    dirty={choices !== offered || numbers.reason !== null} discardQuestion="Discard the project setup choices?"
    primary={{ label: busy ? "Creating project…" : plan?.files.length ? "Create project and files" : "Create empty project", busy, disabledReason: numbers.reason ?? (!plan ? "Fix the problem shown above first" : undefined), onSelect: () => { if (plan) onCreate(plan); } }}>
    <div className="project-setup-wizard">
    <div className="dialog-bar"><small>NEW EMPTY PROJECT</small></div>
    {note && <div role="alert" ref={bringIntoView}>{note}</div>}
    <p>Choose the files and structure you need. Nothing is built or run automatically.</p>
    <fieldset disabled={busy}><legend>1 · Choose a starting workflow</legend>
      <Help id="setup.workflow" fill><label>Workflow<select aria-label="Workflow" value={domain} onChange={event => { const workflow = event.target.value; setDomain(workflow); setFiles(starterPreset(workflow, top)); setPhysical(false); }}>
        <option value="digital">Digital RTL</option><option value="analog">Analog SPICE / schematic</option><option value="mixed">Mixed-signal starting files</option><option value="layout">Physical layout drawing</option><option value="software">Python / C / C++ host software</option><option value="firmware">Processor firmware / platform scaffolding</option><option value="custom">Custom / completely empty</option>
      </select></label></Help>
      <Help id="setup.top" fill><label>Top module name<input value={top} onChange={event => { const name = event.target.value; setFiles(current => renameStarter(current, top, name)); setTop(name); }} /></label></Help>
      <Help id="setup.clock" fill><label>Digital clock period (ns)<NumberInput label="Digital clock period (ns)" min={0.01} max={1000000} unit="ns" value={clockNs} onValue={setClockNs} {...numbers.guard} /></label></Help>
      <Help id="setup.process" fill><label>Chip process<select aria-label="Chip process" value={node.id} onChange={event => setNode(installed?.find(item => item.id === event.target.value) ?? DEFAULT_NODE)}>
        {NODES.map(id => { const there = installed?.some(item => item.id === id); return <option key={id} value={id} disabled={id !== DEFAULT_NODE.id && !there}>{pdkTitle(id)}{installed && !there ? " (not installed)" : ""}</option>; })}
      </select></label></Help>
      <p className="setup-limits">The process decides the cells of the ASIC build, the symbols and transistor models of an Xschem schematic, and the layers of a blank Magic layout. Close this and search (Ctrl+Shift+P) for Process nodes to see how to install another one.</p>
      <Help id="setup.asic" row><label className="setup-check"><input type="checkbox" checked={physical} onChange={event => setPhysical(event.target.checked)} />Configure {pdkTitle(node.id)} / LibreLane ASIC build (requires tools and PDK)</label></Help>
    </fieldset>
    <fieldset disabled={busy}><legend>2 · Select files and edit relative paths</legend>
      {files.map((file, index) => <div className="setup-file-row" key={file.kind}>
        <label><input type="checkbox" checked={file.enabled} onChange={event => setFiles(current => renameStarter(current.map((item, i) => i === index ? { ...item, enabled: event.target.checked } : item), top))} />{FILE_TYPES.find(type => type.kind === file.kind)!.label}</label>
        <input aria-label={`${file.kind} file path`} disabled={!file.enabled} value={file.path} onChange={event => setFiles(current => current.map((item, i) => i === index ? { ...item, path: event.target.value } : item))} />
      </div>)}
    </fieldset>
    <p className="setup-limits">Folders are created from these paths. RTL and SPICE starters are independent—not an assembled mixed-signal chip. Blank drawings need design and verification setup. Python/C/C++ are software, not RTL. Host CMake uses your selected source paths; firmware needs a CPU, startup and real memory map. Select the platform usage guide for instructions. XDC/VHDL/Tcl require external flow setup.</p>
    {error ? <p role="alert">{error}</p> : <details><summary>3 · Preview {plan!.files.length} files and project configuration</summary>{plan!.files.map(file => <details key={file.path}><summary>{file.path}</summary><pre>{file.content}</pre></details>)}<pre>{JSON.stringify(plan!.settings, null, 2)}</pre></details>}
  </div></Modal>;
}
