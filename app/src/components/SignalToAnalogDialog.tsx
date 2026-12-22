import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import { formatEngineering, parseSpiceNumber, spiceProblem } from "../ide/engineering";
import { MAX_WIRES, nodeName, signalDefaults, type RecordedWave, type SignalDefaults } from "../ide/signalHandoff";
import type { ProjectInfo } from "../types";
import { Field, FieldGroup, Input, Modal } from "../ui";
import { useCopy } from "./CopyCommand";

/** A signal that somebody pointed at in a recorded wave. */
export interface WaveSignal extends RecordedWave { /** Full name, with [3] for one wire of a bundle. */ path: string; width: number }

interface Made { includePath: string; manifestPath: string; nodes?: string[]; digitalDurationSeconds?: string }
const said = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
const failed = (text: string | null) => text ? { tone: "error" as const, text } : null;
const unread = (text: string) => text.trim() ? spiceProblem(text) : "Enter a number.";

/** Makes a voltage source from a recorded digital signal. Everything that the run and the project know is filled in. */
export function SignalToAnalogDialog({ project, signal, onClose, beforeAction, onAddLine }: {
  project: ProjectInfo; signal?: WaveSignal; onClose: () => void; beforeAction: () => Promise<void>;
  /** Writes the line into this file of the project and shows it. */ onAddLine?: (path: string, line: string) => Promise<void>;
}) {
  const [known, setKnown] = useState<SignalDefaults | null>(null), [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState(signal?.path ?? ""), [node, setNode] = useState(nodeName(signal?.path ?? "")), [named, setNamed] = useState(false);
  const [high, setHigh] = useState(""), [low, setLow] = useState("0"), [edge, setEdge] = useState("1p");
  const [busy, setBusy] = useState(false), [made, setMade] = useState<Made | null>(null);
  const { state: copied, copy } = useCopy(), list = useId();
  const { job, artifactPath } = signal ?? {};
  useEffect(() => {
    let left = false;
    signalDefaults(project.descriptorPath, job && artifactPath ? { job, artifactPath } : undefined).then(found => {
      if (left) return;
      setKnown(found);
      setHigh(typed => typed || (found.highVolts === null ? "" : String(found.highVolts)));
    }, reason => { if (!left) setError(said(reason)); });
    return () => { left = true; };
  }, [project.descriptorPath, job, artifactPath]);

  const numbers = [["Voltage of a 0", low], ["Voltage of a 1", high], ["Time of an edge", edge]] as const;
  const [lowV, highV, seconds] = numbers.map(([, text]) => parseSpiceNumber(text) ?? NaN);
  const wrong = numbers.find(([, text]) => unread(text));
  const name = chosen.trim(), width = signal?.width ?? known?.signals.find(one => one.name === name)?.width ?? 1;
  const nodeProblem = !node.trim() ? "Enter a name for the circuit." : /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(node.trim()) ? null : "The name begins with a letter and has only letters, digits and _.";
  const problem = !known ? "Looking for the recorded run." : !known.run ? "A digital simulation must pass first." : !name ? "Choose a signal."
    : width > MAX_WIRES ? `${name} has ${width} wires; at most ${MAX_WIRES} can be used at once. Choose single wires, for example ${name}[0].`
    : nodeProblem ?? (wrong ? `${wrong[0]}: ${unread(wrong[1])}` : highV <= lowV ? "The voltage of a 1 must be larger than the voltage of a 0." : seconds <= 0 ? "The time of an edge must be more than 0." : null);

  const make = async () => {
    if (problem || !known?.run) return;
    setBusy(true); setError(null);
    try {
      await beforeAction();
      setMade(await api.exportSignalHandoff({ descriptorPath: project.descriptorPath, sourceJob: known.run.job, artifactPath: known.run.artifactPath,
        mappings: [{ signal: name, node: node.trim(), low: lowV, high: highV, transitionSeconds: seconds }] }));
    } catch (reason) { setError(said(reason)); } finally { setBusy(false); }
  };

  if (made) {
    const line = `.include "${made.includePath}"`, circuit = project.descriptor.analog?.netlist, nodes = made.nodes ?? [node.trim()];
    const lasts = Number(made.digitalDurationSeconds), add = circuit && onAddLine && (async () => {
      setBusy(true); setError(null);
      try { await onAddLine(circuit, line); onClose(); } catch (reason) { setError(said(reason)); setBusy(false); }
    });
    const copyLine = { label: copied === "copied" ? "Copied" : "Copy the line", onSelect: () => void copy(line) };
    return <Modal open title="The source is ready" size={640} onClose={onClose} secondary="Close" message={failed(error ?? (copied === "failed" ? "The line could not be copied. Select it and press Ctrl+C." : null))}
      {...(add ? { alternate: copyLine, primary: { label: "Add the line", onSelect: () => void add(), busy } } : { primary: copyLine })}>
      <p>It drives {nodes.length > 1 ? "the nodes" : "the node"} <b>{nodes.join(", ")}</b> as <b>{name}</b> did in the run. {add ? <>Add this line to <b>{circuit.split("/").at(-1)}</b>?</> : "This line brings it into your circuit:"}</p>
      <p><code>{line}</code></p>
      <p>Take any other source on {nodes.length > 1 ? "these nodes" : "this node"} out.{lasts > 0 && ` The recording lasts ${formatEngineering(lasts, "s")}; behind it the last value stays.`}</p>
    </Modal>;
  }
  return <Modal open title="Use a digital signal in an analog circuit" size={640} onClose={onClose} secondary="Cancel" message={failed(error)}
    primary={{ label: "Make the source", onSelect: () => void make(), busy, disabledReason: problem ?? undefined }}>
    <form onSubmit={event => { event.preventDefault(); void make(); }}>
      <p>The signal as it was recorded becomes a voltage source for your circuit. The circuit cannot answer the digital part.</p>
      {known && !known.run && <p role="status">{signal ? "This wave is not from a digital simulation that passed. Run the simulation and take the signal from its wave."
        : "No digital simulation has passed and recorded a wave yet. Run it first: choose RTL above the editor and press F5."}</p>}
      <datalist id={list}>{known?.signals.map(one => <option key={one.name} value={one.name}>{one.width > 1 ? `${one.width} wires` : ""}</option>)}</datalist>
      <FieldGroup>
        {signal ? <p className="signal-source">Signal <b>{signal.path}</b><br />Run <code>{signal.job}</code></p>
          : <Field label="Signal" wide info="The list has the signals of the newest digital simulation that passed. Add [3] to a bundle for one wire of it.">
            <Input list={list} value={chosen} autoComplete="off" spellCheck={false} placeholder={known?.signals[0]?.name} onChange={event => { setChosen(event.target.value); if (!named) setNode(nodeName(event.target.value)); }} />
          </Field>}
        <Field label="Name in the circuit" info="The node of your circuit that this signal drives.">
          <Input value={node} autoComplete="off" spellCheck={false} onChange={event => { setNode(event.target.value); setNamed(true); }} />
        </Field>
        <Field label="Voltage of a 1" unit="V" info="The supply voltage of the digital part. It is taken from the process or the target of the project.">
          <Input value={high} inputMode="decimal" onChange={event => setHigh(event.target.value)} />
        </Field>
        <Field label="Voltage of a 0" unit="V"><Input value={low} inputMode="decimal" onChange={event => setLow(event.target.value)} /></Field>
        <Field label="Time of an edge" unit="s" info="How long the change from one voltage to the other takes, for example 1n.">
          <Input value={edge} onChange={event => setEdge(event.target.value)} />
        </Field>
      </FieldGroup>
      {width > 1 && width <= MAX_WIRES && !nodeProblem && <p>Each wire gets its own node: {Array.from({ length: width }, (_, wire) => `${node.trim()}_${wire}`).slice(0, 8).join(", ")}{width > 8 && " …"}</p>}
      {known !== null && known.more > 0 && !signal && <p>The list is not complete: {known.more} more signals are in this run. You can type their names.</p>}
      <button type="submit" hidden tabIndex={-1} />
    </form>
  </Modal>;
}
