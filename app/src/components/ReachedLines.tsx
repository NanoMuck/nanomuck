import { useLayoutEffect, useRef, useState } from "react";
import type { ReachedAnswer, ReachedLines as Lines } from "../api/reachedClient";
import { inWords } from "../ide/projectTests";
import { MISSING } from "../ide/reachedLines";
import "./reached-lines.css";

const MOST = 200;
const linesOf = ({ line, last }: Lines) => last > line ? `lines ${line} to ${last}` : `line ${line}`;

/** The box beside the button that starts the tests. A text stands in its place when the simulator cannot do it. */
export function MeasureBox({ measure }: { measure: { on: boolean; set: (on: boolean) => void } | string }) {
  if (typeof measure === "string") return <span className="ro-muted">{measure}</span>;
  return <label className="rl-box" title="Verilator counts how often each line of the design runs. A list then names the lines that the test never reached."><input type="checkbox" checked={measure.on} onChange={event => measure.set(event.target.checked)} />
    <span>Measure which lines the test reaches</span></label>;
}

/** The lines of the design that a run, or all tests together, never reached. It says nothing about whether a result is right, so nothing here is green. */
export function ReachedLines({ answer, error, several = false, onPlace }: {
  answer: ReachedAnswer | null; /** Why the list could not be read. */ error?: string | null;
  /** The answer is about the tests of the project together. */ several?: boolean;
  /** Opens a file of the project at a line. */ onPlace?: (file: string, line: number) => void;
}) {
  const [all, setAll] = useState(false), list = useRef<HTMLElement>(null);
  // The pressed button goes away: the cursor goes to the first line that was added.
  useLayoutEffect(() => { if (all) (list.current?.querySelectorAll("li")[MOST]?.querySelector("button") ?? list.current)?.focus(); }, [all]);
  if (error) return <p className="ro-muted rl">The list of the reached lines could not be read. {error}</p>;
  if (!answer?.measured || (!answer.report && !answer.without?.length)) return null;
  const { report, changed, without = [] } = answer, tests = report?.tests ?? [], who = several && tests.length > 1 ? "tests" : "test";
  const heading = several && !tests.length ? "Lines that no test reached" : !several ? "Lines the test never reached" : tests.length > 1 ? `Lines that none of the ${tests.length} tests reached` : `Lines the test ${tests[0]} never reached`;
  const files = report?.files ?? [], every = files.length > 0 && files.every(file => !file.never.length && !file.partly.length);
  let left = all ? Infinity : MOST;
  const hidden = files.reduce((sum, file) => sum + file.never.length + file.partly.length, 0) - left;
  const place = (file: string, one: Lines) => {
    const text = `${one.module ? `${one.module}, ` : ""}${linesOf(one)}`;
    return onPlace ? <button type="button" title={`Opens ${file} at line ${one.line}`} onClick={() => onPlace(file, one.line)}>{text}</button> : <span>{text}</span>;
  };
  return <section ref={list} tabIndex={-1} className="rl" aria-label="Reached lines">
    <strong>{heading}</strong>
    {report?.why && <p>{report.why}</p>}
    {!report && <p>There is no list now.</p>}
    {files.map(({ file, lines, reached, never, partly }) => {
      const rows = [...never.map(one => ({ one, said: "" })), ...partly.map(one => ({ one, said: MISSING[one.missing] ?? MISSING.part }))].sort((a, b) => a.one.line - b.one.line).slice(0, Math.max(left, 0));
      left -= rows.length;
      return <div key={file}>
        <p>{file}: {reached} of {lines} {lines === 1 ? "line" : "lines"} reached</p>
        {rows.length > 0 && <ul>{rows.map(({ one, said }) => <li key={`${one.line} ${said}`}>{place(file, one)}{said && <span>: {said}</span>}</li>)}</ul>}
      </div>;
    })}
    {hidden > 0 && <p>and {hidden} more <button type="button" onClick={() => setAll(true)}>Show all</button></p>}
    {every && <p>The {who} reached every line that was counted. That does not mean that everything is tested.</p>}
    {report && !report.why && report.nothingToCount.map(({ file, modules }) => <p key={file} className="ro-muted">{modules.length ? `${file}, ${modules.length > 1 ? "modules" : "module"} ${inWords(modules)}` : file}: nothing was counted here. There are only assign lines or declarations, or the {who} {who === "test" ? "does" : "do"} not use it.</p>)}
    {without.map(({ test, why }) => <p key={test}>Without {test}: {why}</p>)}
    {changed.map(file => <p key={file}>{file} has changed since this run, so its lines are not marked in the editor. Simulate again.</p>)}
    {files.length > 0 && <p className="ro-muted">Reached means only that the line was used. Whether its result is right, the test has to compare.</p>}
  </section>;
}
