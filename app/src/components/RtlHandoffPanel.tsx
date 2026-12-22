import { useState } from "react";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { Modal, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { Help } from "./FieldHelp";

export const HANDOFF_TITLE = "FPGA to ASIC handoff";

export function RtlHandoffPanel({ project, onImported, onClose, chooseFolder, beforeRun, beforeImport, onSource }: {
  project: ProjectInfo | null; onImported: (project: ProjectInfo) => Promise<void>;
  onClose: () => void; chooseFolder: () => Promise<string | null>;
  beforeRun: () => Promise<void>; /** Asks about what the import would replace; false: stay here, import nothing. */
  beforeImport: () => Promise<boolean>; onSource: (path: string, line: number) => void;
}) {
  const [root, setRoot] = useState("");
  const [name, setName] = useState("Imported RTL");
  const [top, setTop] = useState("");
  const [sources, setSources] = useState("");
  const [benches, setBenches] = useState("");
  const [benchTop, setBenchTop] = useState("");
  const [includes, setIncludes] = useState("");
  const [dependencies, setDependencies] = useState("");
  const [defines, setDefines] = useState("");
  const [clock, setClock] = useState("");
  const [period, setPeriod] = useState<number | null>(null);
  const numbers = useNumberProblems();
  const [review, setReview] = useState<Awaited<ReturnType<typeof api.portability>> | null>(null);
  const [archive, setArchive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What is typed here and not yet imported: closing asks before it is thrown away.
  const typed = JSON.stringify([root, name, top, sources, benches, benchTop, includes, dependencies, defines, clock, period]);
  const [imported, setImported] = useState(typed);
  const dirty = typed !== imported || numbers.reason !== null;
  const wait = busy ? "Wait until the current step ends" : undefined;
  // A finding's file link closes the dialog too: it waits while a step runs, and typed details are asked about first.
  const [leaving, setLeaving] = useState<{ path: string; line: number } | null>(null);
  const follow = (path: string, line: number) => { if (dirty) setLeaving({ path, line }); else onSource(path, line); };
  const lines = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const importProject = () => run(async () => {
    if (!await beforeImport()) return;
    const entries = lines(defines).map(line => {
      const equal = line.indexOf("=");
      if (equal < 1) throw new Error("Use NAME=value for each define.");
      return [line.slice(0, equal), line.slice(equal + 1)];
    });
    if (new Set(entries.map(entry => entry[0])).size !== entries.length) throw new Error("Duplicate define name.");
    if (clock.trim() && period === null) throw new Error("Enter a positive clock period in ns.");
    const created = await api.importRtl({ root: root.trim(), name: name.trim(), top: top.trim(),
      sources: lines(sources), testbenches: lines(benches), testbenchTop: benchTop.trim() || null,
      includeDirs: lines(includes), dependencies: lines(dependencies), defines: Object.fromEntries(entries),
      clockPort: clock.trim() || null, clockPeriodNs: period });
    await onImported(created);
    setImported(typed);
    setReview(await api.portability(created.descriptorPath)); setArchive(null);
  });
  return <><Modal open title={HANDOFF_TITLE} size={880} onClose={onClose} dirty={dirty} discardQuestion="Discard the import details?"
    blockedReason={wait}>
    <div className="rtl-handoff">
      <div className="runtime-body">
        <p>Keep Vivado/Quartus for FPGA validation. Bring the portable Verilog/SystemVerilog core here for native simulation and ASIC development. No vendor scripts are executed or converted.</p>
        <details open={!project}><summary>Import an existing RTL folder</summary>
          <p>Creates one new project file in that folder. Source files are not copied or changed. Paths below are relative to the folder; one per line, in compile order.</p>
          <Help id="handoff.root"><label>RTL folder<div className="path-input"><input value={root} onChange={e => setRoot(e.target.value)} /><button disabled={busy} onClick={() => void run(async () => { const path = await chooseFolder(); if (path) setRoot(path); })}>Browse</button></div></label></Help>
          <div className="handoff-grid">
            <Help id="handoff.name"><label>Project name<input value={name} onChange={e => setName(e.target.value)} /></label></Help>
            <Help id="handoff.top"><label>Synthesis top module<input value={top} onChange={e => setTop(e.target.value)} /></label></Help>
            <Help id="handoff.sources"><label>Ordered RTL files<textarea placeholder={"rtl/types.sv\nrtl/core.sv"} value={sources} onChange={e => setSources(e.target.value)} /></label></Help>
            <Help id="handoff.benches"><label>Testbench files<textarea value={benches} onChange={e => setBenches(e.target.value)} /></label></Help>
            <Help id="handoff.benchTop"><label>Simulation top (testbench)<input value={benchTop} onChange={e => setBenchTop(e.target.value)} /></label></Help>
            <Help id="handoff.includes"><label>Include directories<textarea value={includes} onChange={e => setIncludes(e.target.value)} /></label></Help>
            <Help id="handoff.dependencies"><label>Data / weights / explicit dependencies<textarea value={dependencies} onChange={e => setDependencies(e.target.value)} /></label></Help>
            <Help id="handoff.defines"><label>Defines (NAME=value)<textarea value={defines} onChange={e => setDefines(e.target.value)} /></label></Help>
            <Help id="handoff.clock"><label>ASIC clock port (optional)<input value={clock} onChange={e => setClock(e.target.value)} /></label></Help>
            <Help id="handoff.period"><label>Clock period in ns (optional)<NumberInput label="Clock period in ns (optional)" above={0} unit="ns" optional note={false} value={period} onValue={setPeriod} {...numbers.guard} /></label></Help>
          </div>
          <p>Setting the clock creates a SKY130 core configuration, not board pin constraints or an approved chip interface. Multiple-clock designs require explicit constraint review.</p>
          <ProblemLine text={numbers.reason} />
          <button className="primary" disabled={busy || numbers.reason !== null} title={wait ?? numbers.reason ?? undefined} onClick={importProject}>Import selected RTL</button>
        </details>
        {project?.descriptor.design && <section>
          <h3>{project.descriptor.name} · portability review</h3>
          <div className="characterization-actions">
            <button disabled={busy} onClick={() => void run(async () => { await beforeRun(); setReview(await api.portability(project.descriptorPath)); setArchive(null); })}>Check portability</button>
            <button disabled={busy} onClick={() => void run(async () => { await beforeRun(); const result = await api.exportHandoff(project.descriptorPath); setArchive(`${project.root}/${result.path}`); })}>Export RTL handoff ZIP</button>
          </div>
          {archive && <p role="status">Archive saved locally: <code>{archive}</code>. Review redistribution rights before sharing. This is not a submission package.</p>}
          {review && <>
            <p>{review.status === "no-text-blockers" ? "No text-scan blockers found. Native checks are still required." : "Resolve or review the findings below before attempting an ASIC build."}</p>
            {review.findings.map((finding, index) => <div className="signoff-check" key={index}>
              <span className={`job-status ${finding.severity === "blocker" ? "failed" : "queued"}`}>{finding.severity}</span>
              <div>{finding.detail}{finding.path && <button disabled={busy} title={wait} onClick={() => follow(finding.path!, finding.line ?? 1)}>{finding.path}{finding.line ? `:${finding.line}` : ""}</button>}</div>
            </div>)}
            <h3>Platform boundaries</h3>
            {review.platforms.map(platform => <p key={platform.name}><strong>{platform.name}</strong>: {platform.support}</p>)}
          </>}
          <h3>Run the real workflow</h3>
          <p>Simulate with F5. Then search (Ctrl+Shift+P) for Characterization & signoff: RTL lint, CDC and equivalence, where configured. Set explicit timing budgets, then search for Build ASIC. Inspect gate netlists and native OpenROAD/KLayout outputs. Select a shuttle and complete full-chip checks separately.</p>
        </section>}
        {error && <p className="runtime-error" role="alert">{error}</p>}
      </div>
    </div>
  </Modal>
    {leaving && <Modal open size={480} title="Discard the import details?" onClose={() => setLeaving(null)} secondary="Keep editing"
      primary={{ label: "Discard changes", danger: true, onSelect: () => { setLeaving(null); onSource(leaving.path, leaving.line); } }}>
      <p>Opening <code>{leaving.path}</code> closes the handoff, and what you typed here and have not imported is not kept.</p>
    </Modal>}
  </>;
}
