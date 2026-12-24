import { isCircuit, isDrawing, isEmptySheet, isRunCopy, simulatedCircuit } from "../ide/simulatedCircuit";
import type { ProjectInfo } from "../types";
import "./workbench.css";

/** Beside Run SPICE: which circuit it simulates, and the button that makes the open file that circuit, for circuit files and
 * for both views of a drawing. */
export function CircuitChoice({ descriptor, path, source, busy, onUse }: {
  descriptor: ProjectInfo["descriptor"];
  /** The open file and its text. */
  path: string; source: string;
  busy: boolean;
  onUse: (path: string) => void;
}) {
  const circuit = simulatedCircuit(descriptor), name = (file: string) => file.split("/").at(-1);
  if (circuit === path) return <span className="ro-muted" title={path}>Run SPICE simulates this file</span>;
  if (isCircuit(path) && isRunCopy(path)) return <span className="ro-muted" title={circuit ?? undefined}>This is the copy of a run.{circuit && ` Change the ${isDrawing(circuit) ? "drawing" : "circuit file"} ${name(circuit)}.`}</span>;
  const empty = isDrawing(path) && isEmptySheet(source);
  return <>
    {circuit && <span className="ro-muted" title={circuit}>Run SPICE simulates {name(circuit)}</span>}
    {isCircuit(path) && <button type="button" disabled={busy || empty} title={empty ? "This drawing is empty." : `Run SPICE then simulates ${name(path)}`} onClick={() => onUse(path)}>Use this circuit</button>}
  </>;
}
