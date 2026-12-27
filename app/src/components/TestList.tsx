import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Play, Square } from "lucide-react";
import { formatSeconds } from "../ide/pipeline";
import { resultWord, type ResultWord } from "../ide/resultWords";
import { listRuns, listSaid, type TestListRecord, type TestPart } from "../ide/testList";
import type { ProjectTest } from "../types";
import { Chip } from "../ui";
import { Clamp } from "./Prose";
import { RunNumber } from "./RunNumber";
import "./test-list.css";

type Line = ResultWord & { words: string; time?: string; /** The random number of the run that the line speaks of. */ number?: number };
const sentence = (text: string) => text && `${text[0]!.toUpperCase()}${text.slice(1).replace(/\.$/, "")}.`;

/** One line: a list at work says what is known of the test now, and else its last run does. */
function lineOf(part: TestPart, list: TestListRecord | null | undefined): Line {
  const test = list?.tests.find(item => item.name === part.label);
  if (listRuns(list) && test) {
    if (test.state === "running") return { ...resultWord({ state: "running" }), words: "", number: part.job === test.jobId ? part.seed : undefined };
    if (test.state === "waiting") return { status: "not-run", label: "Waiting", words: "" };
    if (test.state !== "ended") return { ...resultWord({ state: "not_run" }), words: test.error ?? "" };
    if (part.job !== test.jobId || part.state === "running") return { status: "not-run", label: "Ended", words: "Reading the result…" };
  }
  const { state, checked, status, detail, staleReason, failed } = part, word = resultWord({ state, checked, status: state === "running" ? undefined : status, kind: "simulation" });
  const refused = test?.state === "not_started" && !(Date.parse(part.createdAt ?? "") > Date.parse(list?.createdAt ?? "")) ? test.error : null;
  const words = refused ? `It could not be started. ${refused}` : state === "running" || word.status === "passed" ? "" : state === "stale" && !failed && staleReason ? sentence(staleReason) : detail;
  return { ...word, words, time: state === "running" ? "" : formatSeconds(part.seconds), number: part.seed };
}

/** The tests of a project with several of them, one line each: how it ended, how long it took and what it said, with its waveform and a run of its own. */
export function TestList({ parts, list, detail, shown, why, hint, going, onRunAll, onRunFailed, onRun, onRunAgain, asked, beside, onStop, onShow, onWave, onChange }: {
  parts: TestPart[];
  /** The tests that run one after the other now, or the last ones that did. */
  list?: TestListRecord | null;
  /** What the overview says of all of them. */
  detail: string;
  /** The run whose output stands below. */
  shown?: string;
  /** Why nothing can be started now, else empty. */ why: string; hint?: string;
  /** Something runs that Stop ends. */ going: boolean;
  onRunAll: () => void; onRunFailed?: () => void; /** Stands beside these two buttons. */ beside?: ReactNode;
  /** Runs this test alone. */ onRun?: (part: TestPart) => void;
  /** The same with the random number of its last run. */ onRunAgain?: (part: TestPart) => void;
  /** The random number that the settings give this test now, see RunNumber. */ asked?: (part: TestPart) => ProjectTest["seed"] | null;
  onStop: () => void; onShow: (job: string) => void; onWave: (part: TestPart) => void;
  /** Its name, its files and its simulator. */ onChange?: (part: TestPart) => void;
}) {
  // A button that starts or stops goes away with its press. The line above the buttons gets the keyboard then, not the page.
  const root = useRef<HTMLElement>(null), said = useRef<HTMLParagraphElement>(null), held = root.current?.contains(document.activeElement);
  useLayoutEffect(() => {
    const now = document.activeElement;
    if (held && (now === document.body || (now instanceof HTMLButtonElement && now.disabled))) said.current?.focus({ preventScroll: true });
  });
  return <section className="tl" aria-label="Tests" ref={root}>
    <p className="tl-said" role="status" tabIndex={-1} ref={said}>{listRuns(list) ? listSaid(list) : detail}</p>
    <div className="ro-actions">
      {/* The keys: without them the pressed Stop becomes Run all tests under the finger. */}
      {going ? <button key="stop" type="button" onClick={onStop}><Square size={12} aria-hidden="true" /> Stop</button> : <>
        <button key="all" type="button" className="ro-primary" disabled={Boolean(why)} title={why || undefined} onClick={onRunAll}><Play size={13} aria-hidden="true" /> Run all tests</button>
        {onRunFailed && parts.some(part => part.failed) && <button type="button" disabled={Boolean(why)} title={why || undefined} onClick={onRunFailed}>Run failed tests again</button>}
        {beside}
        <span className="ro-muted">{why || hint}</span></>}
    </div>
    {/* The roles stay when the lines of a narrow panel are laid out as blocks. */}
    <table className="tl-table" role="table" aria-label="Tests">
      <thead className="ui-sr-only"><tr role="row">{["Result", "Test", "Time", "What it said", "Actions"].map(name => <th key={name} role="columnheader" scope="col">{name}</th>)}</tr></thead>
      <tbody>{parts.map(part => {
        const { status, label, words, time, number } = lineOf(part, list), open = Boolean(part.job) && part.job === shown;
        return <tr role="row" key={part.label} className={open ? "tl-open" : undefined}>
          <td role="cell"><Chip status={status} label={label} /></td>
          <td role="cell" className="tl-name">{part.job ? <button type="button" aria-current={open || undefined} title="Shows the output of this test below" onClick={() => onShow(part.job!)}>{part.label}</button> : part.label}</td>
          <td role="cell" className="tl-time">{time}</td>
          <td role="cell" className="tl-words">{words && <Clamp text={words} label={`What ${part.label} said`} />}
            {number !== undefined && <RunNumber number={number} failed={Boolean(part.failed) && !listRuns(list)} asked={asked?.(part)} test={part.label} why={why || (going ? "A run is in progress." : "")} onAgain={onRunAgain && (() => onRunAgain(part))} />}</td>
          <td role="cell" className="tl-actions">
            {part.waveform && part.state !== "running" && <button type="button" aria-label={`Open waveform of ${part.label}`} onClick={() => onWave(part)}>Open waveform</button>}
            {onRun && <button type="button" aria-label={`Run ${part.label}`} disabled={Boolean(why) || going} title={why || (going ? "A run is in progress." : undefined)} onClick={() => onRun(part)}>Run</button>}
            {onChange && <button type="button" aria-label={`Change ${part.label}…`} onClick={() => onChange(part)}>Change…</button>}
          </td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}
