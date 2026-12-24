import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { plural } from "../ide/diagnostics";
import { projectNameProblem } from "../ide/projectName";
import type { ProjectInfo } from "../types";
import { Modal, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { Help } from "./FieldHelp";
import { FileLocation } from "./FileLocation";

export const HANDOFF_TITLE = "FPGA to ASIC handoff";

const lines = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const words = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
/** The names that the service takes too. */
const notAName = (what: string, text: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(text) ? null : `${what} is one word of letters, digits and _, and does not begin with a digit`;

/** NAME=value, one per line; or what is wrong, with the number of the line as the field shows it. */
function readDefines(text: string): { values: Record<string, string>; problem: string | null } {
  const values = new Map<string, string>();
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim(), equal = line.indexOf("=");
    if (!line) continue;
    const name = line.slice(0, equal), at = `Defines, line ${index + 1}:`;
    if (equal < 1) return { values: {}, problem: `${at} write NAME=value` };
    if (values.has(name)) return { values: {}, problem: `${at} ${name} is there twice` };
    values.set(name, line.slice(equal + 1));
  }
  return { values: Object.fromEntries(values), problem: null };
}

/** What an RTL folder seems to hold: a proposal for each module that can be the top, the largest design first. */
export interface ImportChoice { top: string; sources: string[]; testbenches: string[]; testbenchTop: string | null; includeDirs: string[]; dependencies: string[]; clockPort: string | null; clockPeriodNs: number | null; notes: string[] }
export interface ImportProposal { tops: ImportChoice[]; notes: string[] }
interface Form { root: string; name: string; top: string; sources: string; benches: string; benchTop: string; includes: string; dependencies: string; defines: string; clock: string; period: number | null }
const NOTHING: ImportChoice = { top: "", sources: [], testbenches: [], testbenchTop: null, includeDirs: [], dependencies: [], clockPort: null, clockPeriodNs: null, notes: [] };
const EMPTY: Form = { root: "", name: "Imported RTL", top: "", sources: "", benches: "", benchTop: "", includes: "", dependencies: "", defines: "", clock: "", period: null };
const asForm = (choice: ImportChoice): Partial<Form> => ({ top: choice.top, sources: choice.sources.join("\n"), benches: choice.testbenches.join("\n"), benchTop: choice.testbenchTop ?? "",
  includes: choice.includeDirs.join("\n"), dependencies: choice.dependencies.join("\n"), clock: choice.clockPort ?? "", period: choice.clockPeriodNs });
const FILLED: Partial<Record<keyof Form, string>> = { top: "top module", sources: "RTL files", benches: "testbench", includes: "include directories", dependencies: "data files", clock: "clock" };

// A clock and its period belong together, and so do a testbench and its top.
const PAIRS: [keyof Form, keyof Form][] = [["clock", "period"], ["benches", "benchTop"]];
const wholePairs = (keys: (keyof Form)[]) => keys.filter(key => PAIRS.every(pair => !pair.includes(key) || pair.every(one => keys.includes(one))));
const LOOKING = "Looking through the folder…";

/** What the export wrote, with the names of the files that are in it and of the board files that are not. */
type Exported = Awaited<ReturnType<typeof api.exportHandoff>> & { included?: string[]; leftOut?: string[] };
type Finding = Awaited<ReturnType<typeof api.portability>>["findings"][number] & { /** A file of the project that is missing on its list. */ declare?: string };

export function RtlHandoffPanel({ project, onImported, onClose, chooseFolder, beforeRun, beforeImport, onSource, saveProject, onSaved, propose }: {
  project: ProjectInfo | null; onImported: (project: ProjectInfo) => Promise<void>;
  onClose: () => void; chooseFolder: () => Promise<string | null>;
  beforeRun: () => Promise<void>; /** Asks about what the import would replace; false: stay here, import nothing. */
  beforeImport: () => Promise<boolean>; onSource: (path: string, line: number) => void;
  /** Both are needed to repair a finding from here. */
  saveProject?: (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => Promise<ProjectInfo>; onSaved?: (project: ProjectInfo) => Promise<void>;
  /** Looks into the chosen folder, so that the form need not be typed. */ propose?: (root: string) => Promise<ImportProposal>;
}) {
  const [form, setForm] = useState(EMPTY);
  const { root, name, top, sources, benches, benchTop, includes, dependencies, defines, clock, period } = form;
  const numbers = useNumberProblems();
  const [review, setReview] = useState<Awaited<ReturnType<typeof api.portability>> | null>(null);
  const [archive, setArchive] = useState<Exported | null>(null);
  const [message, setMessage] = useState<{ tone: "error" | "done"; text: string } | null>(null);
  const [formOpen, setFormOpen] = useState(true); // the menu entry that opens this window asks for an import
  const [arrived, setArrived] = useState(false);
  const reviewed = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (arrived) { reviewed.current?.focus(); setArrived(false); } }, [arrived]);
  const [busy, setBusy] = useState(false);
  // What is typed here and not yet imported: closing asks before it is thrown away. What the folder filled in was not typed.
  const [settled, setSettled] = useState(EMPTY);
  const dirty = (Object.keys(form) as (keyof Form)[]).some(key => form[key] !== settled[key]) || numbers.reason !== null;
  const [found, setFound] = useState<{ root: string; proposal: ImportProposal; given: Partial<Form>; chosen?: ImportChoice; filled: string[] } | null>(null);
  const latest = useRef({ form, given: {} as Partial<Form> });
  latest.current = { form, given: found?.given ?? {} };
  /** Fills the fields that are empty or hold what a proposal put there. What was typed stays. */
  const fill = (from: string, proposal: ImportProposal, chosen?: ImportChoice) => {
    const now = latest.current, wanted = asForm(chosen ?? NOTHING);
    const free = (Object.keys(wanted) as (keyof Form)[]).filter(key => now.form[key] === EMPTY[key] || now.form[key] === now.given[key]);
    const given = Object.fromEntries(wholePairs(free).map(key => [key, wanted[key]])) as Partial<Form>;
    setForm(before => ({ ...before, ...given })); setSettled(before => ({ ...before, root: from, ...given }));
    setFound({ root: from, proposal, given, chosen, filled: (Object.keys(FILLED) as (keyof Form)[]).filter(key => given[key]).map(key => FILLED[key]!) });
  };
  /** Another folder: what the one before filled in goes, so that its files are not imported from this one. */
  const forget = () => {
    const now = latest.current, held = wholePairs((Object.keys(now.given) as (keyof Form)[]).filter(key => now.form[key] === now.given[key]));
    const none = Object.fromEntries(held.map(key => [key, EMPTY[key]])) as Partial<Form>;
    setForm(before => ({ ...before, ...none })); setSettled(before => ({ ...before, ...none })); setFound(null);
    looked.current = ""; setLook(null);
  };
  const looked = useRef(""); // the folder whose answer still counts
  const [lookAt, setLook] = useState<"runs" | "failed" | null>(null);
  const look = async (path: string) => {
    if (!propose || !path || path === looked.current) return;
    looked.current = path; setLook("runs");
    try {
      const proposal = await propose(path);
      if (looked.current === path) { fill(path, proposal, proposal.tops[0]); setLook(null); }
    } catch { if (looked.current === path) { looked.current = ""; setLook("failed"); } } // the import says what is wrong with a folder
  };
  const wait = busy ? "Wait until the current step ends" : undefined;
  // A finding's file link closes the dialog too: it waits while a step runs, and typed details are asked about first.
  const [leaving, setLeaving] = useState<{ path: string; line: number } | null>(null);
  const follow = (path: string, line: number) => { if (dirty) setLeaving({ path, line }); else onSource(path, line); };
  /** A field: what is typed takes the older message away. */
  const typing = (key: Exclude<keyof Form, "period">) => ({ value: form[key], onChange: (event: { target: { value: string } }) => { const text = event.target.value; if (key === "root") forget(); setForm(before => ({ ...before, [key]: text })); setMessage(null); } });
  const definitions = readDefines(defines);
  /** The first thing that keeps the import from starting. */
  const missing = (lookAt === "runs" ? LOOKING : null) ?? numbers.reason ?? (!root.trim() ? "Choose the RTL folder" : null) ?? projectNameProblem(name.trim())
    ?? (!top.trim() ? "Name the top module" : notAName("The top module", top.trim())) ?? (lines(sources).length ? null : "List at least one RTL file")
    ?? (benchTop.trim() ? notAName("The simulation top", benchTop.trim()) : lines(benches).length ? "Name the simulation top of the testbench" : null) ?? definitions.problem
    ?? (clock.trim() ? notAName("The clock port", clock.trim()) ?? (period === null ? "Enter a clock period, or empty the clock port" : null) : period === null ? null : "Name the clock port, or empty the clock period");
  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setMessage(null);
    try { await operation(); }
    catch (reason) { setMessage({ tone: "error", text: words(reason) }); }
    finally { setBusy(false); }
  };
  const importProject = () => run(async () => {
    if (!await beforeImport()) return;
    const created = await api.importRtl({ root: root.trim(), name: name.trim(), top: top.trim(),
      sources: lines(sources), testbenches: lines(benches), testbenchTop: benchTop.trim() || null,
      includeDirs: lines(includes), dependencies: lines(dependencies), defines: definitions.values,
      clockPort: clock.trim() || null, clockPeriodNs: period });
    setReview(null); setArchive(null); // of the project that was open before
    await onImported(created);
    setSettled(form); setFormOpen(false); setFound(null); looked.current = ""; setLook(null);
    const here = `${created.descriptor.name} is imported and open`;
    try { setReview(await api.portability(created.descriptorPath)); }
    catch (reason) { throw new Error(`${here}, but the review did not work: ${words(reason)}`); }
    setMessage({ tone: "done", text: `${here}. Look through its review.` }); setArrived(true);
  });
  /** Puts a file on the project's list and looks through the project again. */
  const declare = (path: string) => run(async () => {
    const design = project!.descriptor.design!;
    await beforeRun();
    const next = await saveProject!(project!, { ...project!.descriptor, design: { ...design, dependencies: [...design.dependencies ?? [], path] } });
    void onSaved!(next).catch(() => undefined); // asks the tools again, which can take seconds
    setReview(await api.portability(next.descriptorPath)); setArchive(null);
    setMessage({ tone: "done", text: `${path} is on the project's list now` });
  });
  return <><Modal open title={HANDOFF_TITLE} size={880} onClose={onClose} dirty={dirty} discardQuestion="Discard the import details?"
    blockedReason={wait} message={message} primary={formOpen ? { label: "Import and open", busy, disabledReason: missing ?? undefined, onSelect: () => void importProject() } : undefined}>
    <div className="rtl-handoff">
      <div className="runtime-body">
        <p>Keep Vivado/Quartus for FPGA validation. Bring the portable Verilog/SystemVerilog core here for native simulation and ASIC development. No vendor scripts are executed or converted.</p>
        <details open={formOpen} onToggle={event => setFormOpen(event.currentTarget.open)}><summary>Import an existing RTL folder</summary>
          <p>Creates one new project file in that folder. Source files are not copied or changed. Paths below are relative to the folder; one per line, in compile order.</p>
          <Help id="handoff.root"><label>RTL folder<div className="path-input"><input {...typing("root")} onBlur={() => void look(root.trim())} /><button disabled={busy} onClick={() => void run(async () => { const path = await chooseFolder(); if (path) { forget(); setForm(before => ({ ...before, root: path })); void look(path); } })}>Browse</button></div></label></Help>
          {lookAt && <div className="handoff-found" role="status"><p>{lookAt === "runs" ? LOOKING : "The folder could not be looked through. Fill in the fields yourself."}</p></div>}
          {found && found.root === root.trim() && <div className="handoff-found" role="status">
            {found.filled.length > 0 && <p>Filled in from the folder: {found.filled.join(", ")}. Look through them; every field can be changed.</p>}
            {[...found.proposal.notes, ...found.chosen?.notes ?? []].map(note => <p key={note}>{note}</p>)}
            {found.proposal.tops.length > 1 && <div className="characterization-actions"><span>Another module can be the top, too:</span>{found.proposal.tops.filter(one => one !== found.chosen).map(one =>
              <button key={one.top} type="button" onClick={() => fill(found.root, found.proposal, one)}>Use {one.top}</button>)}</div>}
          </div>}
          <div className="handoff-grid">
            <Help id="handoff.name"><label>Project name<input {...typing("name")} /></label></Help>
            <Help id="handoff.top"><label>Synthesis top module<input {...typing("top")} /></label></Help>
            <Help id="handoff.sources"><label>Ordered RTL files<textarea placeholder={"rtl/types.sv\nrtl/core.sv"} {...typing("sources")} /></label></Help>
            <Help id="handoff.benches"><label>Testbench files<textarea {...typing("benches")} /></label></Help>
            <Help id="handoff.benchTop"><label>Simulation top (testbench)<input {...typing("benchTop")} /></label></Help>
            <Help id="handoff.includes"><label>Include directories<textarea {...typing("includes")} /></label></Help>
            <Help id="handoff.dependencies"><label>Data / weights / explicit dependencies<textarea {...typing("dependencies")} /></label></Help>
            <Help id="handoff.defines"><label>Defines (NAME=value)<textarea {...typing("defines")} /></label></Help>
            <Help id="handoff.clock"><label>ASIC clock port (optional)<input {...typing("clock")} /></label></Help>
            <Help id="handoff.period"><label>Clock period in ns (optional)<NumberInput label="Clock period in ns (optional)" above={0} unit="ns" clock optional note={false} value={period} onValue={next => { setForm(before => ({ ...before, period: next })); setMessage(null); }} {...numbers.guard} /></label></Help>
          </div>
          <p>Setting the clock creates a SKY130 core configuration, not board pin constraints or an approved chip interface. Multiple-clock designs require explicit constraint review.</p>
          <ProblemLine text={numbers.reason} />
        </details>
        {project?.descriptor.design && <section>
          <h3 ref={reviewed} tabIndex={-1}>{project.descriptor.name} · portability review</h3>
          <div className="characterization-actions">
            <button disabled={busy} onClick={() => void run(async () => { await beforeRun(); setReview(await api.portability(project.descriptorPath)); setArchive(null); })}>Check portability</button>
            <button disabled={busy} onClick={() => void run(async () => { await beforeRun(); const result = await api.exportHandoff(project.descriptorPath); setArchive(result); })}>Export RTL handoff ZIP</button>
          </div>
          {archive && <div className="handoff-saved">
            <p role="status">Saved: {plural(archive.files, "file", "files")}.{archive.leftOut?.length ? ` Left out: ${archive.leftOut.join(", ")}. ${archive.leftOut.length === 1 ? "It belongs" : "They belong"} to the FPGA board, and a chip does not use ${archive.leftOut.length === 1 ? "it" : "them"}.` : ""}</p>
            <FileLocation root={project.root} path={archive.path} />
            {archive.included && <details><summary>Files in the archive</summary><ul>{archive.included.map(name => <li key={name}><code>{name}</code></li>)}</ul></details>}
            <p>Review redistribution rights before sharing. This is not a submission package.</p>
          </div>}
          {review && <>
            <p>{review.status === "no-text-blockers" ? "No text-scan blockers found. Native checks are still required." : "Resolve or review the findings below before attempting an ASIC build."}</p>
            {review.findings.map((finding: Finding, index) => <div className="signoff-check" key={index}>
              <span className={`job-status ${finding.severity === "blocker" ? "failed" : "queued"}`}>{finding.severity}</span>
              <div>{finding.detail}{finding.path && <button disabled={busy} title={wait} onClick={() => follow(finding.path!, finding.line ?? 1)}>{finding.path}{finding.line ? `:${finding.line}` : ""}</button>}
                {finding.declare && saveProject && onSaved && <button disabled={busy} title={wait} onClick={() => void declare(finding.declare!)}>Add {finding.declare} to the project's list</button>}</div>
            </div>)}
            <h3>Platform boundaries</h3>
            {review.platforms.map(platform => <p key={platform.name}><strong>{platform.name}</strong>: {platform.support}</p>)}
          </>}
          <h3>Run the real workflow</h3>
          <p>Simulate with F5. Then search (Ctrl+Shift+P) for Characterization & signoff: RTL lint, CDC and equivalence, where configured. Set explicit timing budgets, then search for Build ASIC. Inspect gate netlists and native OpenROAD/KLayout outputs. Select a shuttle and complete full-chip checks separately.</p>
        </section>}
      </div>
    </div>
  </Modal>
    {leaving && <Modal open size={480} title="Discard the import details?" onClose={() => setLeaving(null)} secondary="Keep editing"
      primary={{ label: "Discard changes", danger: true, onSelect: () => { setLeaving(null); onSource(leaving.path, leaving.line); } }}>
      <p>Opening <code>{leaving.path}</code> closes the handoff, and what you typed here and have not imported is not kept.</p>
    </Modal>}
  </>;
}
