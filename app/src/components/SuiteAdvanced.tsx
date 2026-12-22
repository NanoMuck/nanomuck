import { useState } from "react";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import { Help } from "./FieldHelp";
import { SignalToAnalogDialog } from "./SignalToAnalogDialog";

/** One part of the Design suite: the reviewed change of a file, the timing by hand, GTKWave, or the digital signal for a circuit. */
export function SuiteAdvanced({ project, mode, beforeAction, onApplied, onTimingPaths, onNative, onInstall, onOpenFile, onAddLine }: {
  project: ProjectInfo; mode: "ai" | "timing" | "waves" | "signal"; beforeAction: () => Promise<void>;
  onApplied?: () => Promise<void>;
  /** Opens the panel that shows the timing of the last build. */ onTimingPaths?: () => void;
  /** Opens a waveform in GTKWave; "not-installed" is the answer when it is not there. */
  onNative?: (path: string) => void | Promise<"not-installed" | undefined>;
  onInstall?: (tool: string) => void; onOpenFile?: (path: string) => void;
  /** Writes a line into this circuit file and shows it. */ onAddLine?: (path: string, line: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(""), [path, setPath] = useState("");
  const [proposal, setProposal] = useState<{ id: string; diff: string; warning: string } | null>(null);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [netlist, setNetlist] = useState(""), [libraries, setLibraries] = useState("");
  const [sdc, setSdc] = useState(""), [spef, setSpef] = useState(""), [trusted, setTrusted] = useState(false);
  const [top, setTop] = useState(project.descriptor.design?.top ?? "");
  const [waveform, setWaveform] = useState(""), [noGtkwave, setNoGtkwave] = useState(false);
  const [handing, setHanding] = useState(false);
  const execute = async (work: () => Promise<void>) => {
    setBusy(true); setStatus("");
    try { await beforeAction(); await work(); } catch (error) { setStatus(String(error)); }
    finally { setBusy(false); }
  };
  return <article className="eng-card">
    {mode === "ai" ? <>
      <h3>Review → approve one file change</h3>
      <p>Paste only reviewed AI-generated source below. Preparing shows a diff without changing files. Approval changes one existing file, creates recovery evidence and never runs tools. No arbitrary shell actions are supported.</p>
      <Help id="edit.path"><label className="eng-field">Existing source path<input disabled={busy || !!proposal} value={path} onChange={event => setPath(event.target.value)} /></label></Help>
      <Help id="edit.text"><label className="eng-field">Proposed replacement text<textarea disabled={busy || !!proposal} rows={6} value={draft} onChange={event => setDraft(event.target.value)} /></label></Help>
      <button disabled={busy || !!proposal || !path} onClick={() => void execute(async () => setProposal(await api.prepareAiFile(project.descriptorPath, path, draft)))}>Prepare diff — no changes</button>
      {proposal && <><p>{proposal.warning}</p><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{proposal.diff || "No textual changes"}</pre><button disabled={busy} onClick={() => void execute(async () => { const result = await api.approveAiFile(proposal.id); setProposal(null); setStatus(`Applied. Recovery: ${result.recovery}. Reopen the file and verify.`); await onApplied?.(); })}>Approve this exact file change</button><button disabled={busy} onClick={() => void execute(async () => { await api.rejectAiFile(proposal.id); setProposal(null); setStatus("Rejected; no changes."); })}>Reject proposal</button></>}
    </> : mode === "timing" ? <>
      <h3>Timing by hand (OpenSTA)</h3>
      <p>Every chip build already checks the timing. Use this form only for files from elsewhere.</p>
      {onTimingPaths && <div className="eng-actions"><button onClick={onTimingPaths}>See timing paths</button></div>}
      <p>Put the files into the project folder and write their paths from there. A constraints file (SDC) is a program, so use only files that you trust. The report comes into Results. A run that succeeded can still show too little time.</p>
      {[["Gate netlist", netlist, setNetlist], ["Top module", top, setTop], ["Liberty files (one per line)", libraries, setLibraries], ["SDC constraints", sdc, setSdc], ["SPEF parasitics (optional)", spef, setSpef]] .map(([label, value, setter]) => <Help key={label as string} id={`sta.${label as string}`}><label className="eng-field">{label as string}<textarea rows={label === "Liberty files (one per line)" ? 3 : 1} disabled={busy} value={value as string} onChange={event => { (setter as (value: string) => void)(event.target.value); setTrusted(false); }} /></label></Help>)}
      <label><input type="checkbox" checked={trusted} onChange={event => setTrusted(event.target.checked)} /> I trust these inputs and approve executing their SDC/Tcl.</label>
      <button disabled={busy || !trusted || !netlist || !top || !libraries.trim() || !sdc} onClick={() => void execute(async () => { const job = await api.startSta({ descriptorPath: project.descriptorPath, netlist, top, liberty: libraries.split(/\r?\n/).map(value => value.trim()).filter(Boolean), sdc, spef: spef || null, trustedInputs: trusted }); setStatus(`Timing run ${job.id}: inspect Results or Run review.`); })}>Run standalone timing</button>
    </> : mode === "waves" ? <>
      <h3>Native GTKWave</h3><p>NanoMuck shows .vcd files itself. Use GTKWave for .fst files, or when you know it already. It opens in a tab here, and you choose the signals in its own window.</p>{!onNative && <p>Native launch is unavailable in this context.</p>}<Help id="gtkwave.path"><label className="eng-field">VCD or FST path<input value={waveform} onChange={event => { setWaveform(event.target.value); setNoGtkwave(false); }} /></label></Help><button disabled={busy || !/\.(vcd|fst)$/i.test(waveform) || !onNative} onClick={() => void execute(async () => { setNoGtkwave(false); setNoGtkwave(await onNative?.(waveform) === "not-installed"); })}>Open native GTKWave</button>
      {noGtkwave && <div role="status" className="eng-actions"><span>GTKWave is not installed.</span>{onInstall && <button onClick={() => onInstall("gtkwave")}>Install GTKWave…</button>}{onOpenFile && /\.vcd$/i.test(waveform) && <button onClick={() => onOpenFile(waveform)}>Open it in NanoMuck</button>}</div>}
    </> : <>
      <h3>Recorded digital → analog handoff</h3>
      <p>A signal that was recorded in a digital simulation becomes a voltage source for your circuit. It goes one way: the circuit cannot answer the digital part.</p>
      <button disabled={busy} onClick={() => setHanding(true)}>Use a digital signal in an analog circuit…</button>
      {handing && <SignalToAnalogDialog project={project} beforeAction={beforeAction} onAddLine={onAddLine} onClose={() => setHanding(false)} />}
    </>}
    {status && <p role="status">{status}</p>}
  </article>;
}
