import { useId, useState } from "react";
import { api } from "../api/client";
import { parseSpiceNumber, spiceProblem } from "../ide/engineering";
import type { ProjectInfo } from "../types";
import { Help } from "./FieldHelp";

export function SuiteAdvanced({ project, mode, beforeAction, onApplied, onNative }: {
  project: ProjectInfo; mode: "tools" | "ai"; beforeAction: () => Promise<void>;
  onApplied?: () => Promise<void>; onNative?: (path: string) => void;
}) {
  const [draft, setDraft] = useState(""), [path, setPath] = useState("");
  const [proposal, setProposal] = useState<{ id: string; diff: string; warning: string } | null>(null);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [netlist, setNetlist] = useState(""), [libraries, setLibraries] = useState("");
  const [sdc, setSdc] = useState(""), [spef, setSpef] = useState(""), [trusted, setTrusted] = useState(false);
  const [top, setTop] = useState(project.descriptor.design?.top ?? "");
  const [waveform, setWaveform] = useState("");
  const [sourceJob, setSourceJob] = useState(""), [signal, setSignal] = useState("");
  const [node, setNode] = useState("DIGITAL_IN"), [high, setHigh] = useState("1.8");
  const [low, setLow] = useState("0"), [transition, setTransition] = useState("1e-12");
  // The names of the three numbers of the signal handoff, as they stand on the screen.
  const volts = [["Low voltage (V)", low], ["High voltage (V)", high], ["Transition time (s), for example 1n", transition]] as const;
  const unread = (text: string) => text.trim() ? spiceProblem(text) : "Enter a number.";
  const [lowV, highV, seconds] = volts.map(([, text]) => parseSpiceNumber(text) ?? NaN);
  const wrong = volts.find(([, text]) => unread(text));
  const handoffProblem = !sourceJob.trim() ? "Enter the run ID of a passed simulation." : !signal.trim() ? "Enter the name of the signal, for example top.dut.enable."
    : !waveform.trim() ? "Enter the VCD path in the field VCD or FST path above." : !node.trim() ? "Enter the SPICE input node." : wrong ? `${wrong[0]}: ${unread(wrong[1])}`
    : highV <= lowV ? "High voltage must be larger than low voltage." : seconds <= 0 ? "Transition time must be more than 0." : null;
  const handoffId = useId();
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
    </> : <>
      <h3>Standalone OpenSTA timing</h3>
      <p>Paths are project-relative. Select a synthesized gate netlist and matching Liberty model(s), SDC and optional SPEF. SDC is executable Tcl: use trusted files only. Reports go to Results and Run review; success is not timing closure.</p>
      {[["Gate netlist", netlist, setNetlist], ["Top module", top, setTop], ["Liberty files (one per line)", libraries, setLibraries], ["SDC constraints", sdc, setSdc], ["SPEF parasitics (optional)", spef, setSpef]] .map(([label, value, setter]) => <Help key={label as string} id={`sta.${label as string}`}><label className="eng-field">{label as string}<textarea rows={label === "Liberty files (one per line)" ? 3 : 1} disabled={busy} value={value as string} onChange={event => { (setter as (value: string) => void)(event.target.value); setTrusted(false); }} /></label></Help>)}
      <label><input type="checkbox" checked={trusted} onChange={event => setTrusted(event.target.checked)} /> I trust these inputs and approve executing their SDC/Tcl.</label>
      <button disabled={busy || !trusted || !netlist || !top || !libraries.trim() || !sdc} onClick={() => void execute(async () => { const job = await api.startSta({ descriptorPath: project.descriptorPath, netlist, top, liberty: libraries.split(/\r?\n/).map(value => value.trim()).filter(Boolean), sdc, spef: spef || null, trustedInputs: trusted }); setStatus(`Timing run ${job.id}: inspect Results or Run review.`); })}>Run standalone timing</button>
      <h3>Native GTKWave</h3><p>Open a recorded project VCD or FST in the real GTKWave viewer, streamed into an IDE tab with full-screen controls. It requires GTKWave and the native-display dependencies in managed WSL. No PDK is needed. Signal selection stays in GTKWave; cross-probing is not supported.</p>{!onNative && <p>Native launch is unavailable in this context.</p>}<Help id="gtkwave.path"><label className="eng-field">VCD or FST path<input value={waveform} onChange={event => setWaveform(event.target.value)} /></label></Help><button disabled={busy || !/\.(vcd|fst)$/i.test(waveform) || !onNative} onClick={() => void execute(async () => onNative?.(waveform))}>Open native GTKWave</button>
      <h3>Recorded digital → analog handoff</h3>
      <p>Use a successful, current simulation's run ID and recorded VCD path. Select a scalar signal (full hierarchy recommended). This creates a SPICE include and provenance manifest without changing your circuit. It does not provide live feedback or encode buses.</p>
      {[["Simulation run ID", sourceJob, setSourceJob], ["Hierarchical scalar signal", signal, setSignal], ["SPICE input node", node, setNode], ["Low voltage (V)", low, setLow], ["High voltage (V)", high, setHigh], [volts[2][0], transition, setTransition]].map(([label, value, setter]) => {
        const problem = volts.some(([name]) => name === label) ? unread(value as string) : null, noteId = `${handoffId}-${(label as string).split(" ")[0]}`;
        return <Help key={label as string} id={`bridge.${label === volts[2][0] ? "Transition time (seconds)" : label as string}`}><label className="eng-field">{label as string}<input aria-label={label as string} aria-invalid={problem ? true : undefined} aria-describedby={problem ? noteId : undefined} disabled={busy} value={value as string} onChange={event => (setter as (value: string) => void)(event.target.value)} />{problem && <small id={noteId} className="ui-field-error">{problem}</small>}</label></Help>;
      })}
      <p>VCD path: use the waveform path above. Transitions start at each digital edge. Traces with closer edges are rejected. Check your analog stop time against the recorded duration.</p>
      <button disabled={busy || handoffProblem !== null} aria-describedby={handoffProblem ? handoffId : undefined} onClick={() => void execute(async () => {
        const result = await api.exportSignalHandoff({ descriptorPath: project.descriptorPath, sourceJob, artifactPath: waveform, mappings: [{ signal, node, low: lowV, high: highV, transitionSeconds: seconds }] });
        setStatus(`Created ${result.includePath}. Look at the file, then add this line to your SPICE circuit: .include "../../handoffs/${result.includePath.split("/").slice(-2).join("/")}" Remove any other source on ${node} and run SPICE. Where the signal came from: ${result.manifestPath}`);
        await onApplied?.();
      })}>Export SPICE signal include</button>{handoffProblem && <> <small id={handoffId} role="status">{handoffProblem}</small></>}
    </>}
    {status && <p role="status">{status}</p>}
  </article>;
}
