import { useState } from "react";
import type { Evaluation, GateLesson, GateTrace, Pins, Bit } from "../learning/contract";

/** Prediction feedback uses the actual current evaluation; editing invalidates the answer. */
export function LearningExperiment({ lesson, pins, live, source, hidden = false, onAnswer }: {
  lesson: GateLesson; pins: Pins; live: Evaluation | null; source: string;
  /** The answer for these inputs is still kept back: what the gates give is drawn as "?". */
  hidden?: boolean;
  /** The prediction was checked, or the answer was asked for. */
  onAnswer?: () => void;
}) {
  const [prediction, setPrediction] = useState<Record<string, Bit>>({});
  const [revealed, setRevealed] = useState<string | null>(null);
  const [net, setNet] = useState<string | null>(null);
  const identity = JSON.stringify([source, pins, live]);
  const ready = lesson.outputs.every(name => prediction[name] !== undefined);
  const checked = revealed === identity;
  const connected = live?.trace.filter(gate => Object.values(gate.connections ?? {}).includes(net ?? "")) ?? [];
  const driven = new Set(live?.trace.map(gate => gate.connections?.out));
  const value = (gate: GateTrace, pin: string): Bit | "?" => hidden && (pin === "out" || driven.has(gate.connections?.[pin])) ? "?" : gate.inputs[pin] ?? gate.outputs[pin];
  /** A wire whose value is kept back is neither bright nor muted. */
  const wire = (gate: GateTrace, pin: string) => { const bit = value(gate, pin); return bit === "?" ? { stroke: "currentColor", strokeDasharray: "4 4" } : { className: bit ? "bit-high" : "bit-low" }; };
  return <section className="learn-experiment" aria-label="Prediction and wire explorer">
    <h4>Predict → check → explain</h4>
    <p className="learn-small">Choose your predicted output for the current inputs before checking. Then follow the wire that explains it.</p>
    {lesson.outputs.map(name => <div key={name} className="learn-actions"><span>Predict {name}:</span>{([0, 1] as Bit[]).map(bit =>
      <button key={bit} aria-label={`Predict ${name} ${bit}`} aria-pressed={prediction[name] === bit} onClick={() => { setPrediction(value => ({ ...value, [name]: bit })); setRevealed(null); }}>{bit}</button>)}</div>)}
    <button disabled={!ready || !live} onClick={() => { setRevealed(identity); onAnswer?.(); }}>Check my prediction</button>
    {hidden && <> <button disabled={!live} onClick={onAnswer}>Show the answer</button></>}
    {checked && live && <p role="status">{lesson.outputs.every(name => prediction[name] === live.outputs[name]) ? "Your prediction matches your circuit." : "Your circuit did something different. Follow its NAND inputs below."} {lesson.outputs.every(name => live.outputs[name] === lesson.expected(pins)[name]) ? "This input case also matches the specification." : "This input case does not match the specification."} One case is not a full verification.</p>}
    <label>Inspect wire <select aria-label="Inspect learning wire" value={net && live?.trace.some(gate => Object.values(gate.connections ?? {}).includes(net)) ? net : ""} onChange={event => setNet(event.target.value || null)}>
      <option value="">Choose a net…</option>{[...new Set(live?.trace.flatMap(gate => Object.values(gate.connections ?? {})) ?? [])].sort().map(name => <option key={name}>{name}</option>)}
    </select></label>
    {live && <div className="learn-gate-cards" aria-label="Live NAND gate diagrams">{(net ? connected : live.trace).slice(0, 12).map(gate =>
      <figure key={gate.id}><figcaption><code>{gate.id}</code></figcaption>
        <svg viewBox="0 0 260 90" role="img" aria-label={`${gate.id}: a ${value(gate, "a")}, b ${value(gate, "b")}, output ${value(gate, "out")}`}>
          <path d="M78 20 H118 C170 20 170 70 118 70 H78 Z" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="160" cy="45" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M30 32 H78" {...wire(gate, "a")} fill="none" strokeWidth={gate.connections?.a === net ? 5 : 2} />
          <path d="M30 58 H78" {...wire(gate, "b")} fill="none" strokeWidth={gate.connections?.b === net ? 5 : 2} />
          <path d="M165 45 H222" {...wire(gate, "out")} fill="none" strokeWidth={gate.connections?.out === net ? 5 : 2} />
          <text x="4" y="36" fill="currentColor">a {value(gate, "a")}</text><text x="4" y="62" fill="currentColor">b {value(gate, "b")}</text>
          <text x="100" y="50" fill="currentColor">NAND</text><text x="225" y="50" fill="currentColor">{value(gate, "out")}</text>
        </svg>
      </figure>)}</div>}
    {live && <p className="learn-small">Bright wires carry 1; muted wires carry 0. A thicker wire is your selected net. Showing up to 12 evaluated gates; these are live logic symbols, not a physical layout or delay simulation.</p>}
    {net && connected.length > 0 && <div aria-label="Selected wire connections"><p><code>{net}</code> touches {connected.length} evaluated NAND instance(s):</p><ul>{connected.map(gate => <li key={gate.id}><code>{gate.id}</code>: {Object.entries(gate.connections ?? {}).filter(([, name]) => name === net).map(([pin]) => `${pin}=${value(gate, pin)}`).join(", ")}</li>)}</ul></div>}
    {!live && <p className="learn-small">Fix the circuit to unlock prediction checking and wire inspection.</p>}
  </section>;
}
