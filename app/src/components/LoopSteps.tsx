import type { Problem } from "../types";
import "./loop-steps.css";

/** The way of a loop through the design (circular logic): each step leads to its line. */
export function LoopSteps({ steps, onOpen }: { steps: NonNullable<Problem["loop"]>; onOpen: (file: string, line: number) => void }) {
  return <details className="loop-steps">
    <summary>Follow the loop, step by step</summary>
    <ol>{steps.map(({ file, line, text }, index) => <li key={index}>{file && line
      ? <button type="button" className="link" title={`Go to ${file}, line ${line}`} onClick={() => onOpen(file, line)}>{text}<span className="loop-place">{file}:{line}</span></button> : text}</li>)}</ol>
    <p>Then it begins again at the first step.</p>
  </details>;
}
