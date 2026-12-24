import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Job } from "../types";

interface Item { severity: "warning" | "info"; text: string; file?: string | null; line?: number | null; todo?: string | null; code?: string | null }
type Report = Item[] | "old" | "unreadable";

/** The runs whose report holds a list of points: what a person has to look at, and what to do. */
const NOTHING: Record<string, string> = {
  "cdc-report.json": "Nothing to look at. The review reads the structure and is no proof.",
  "constraints-report.json": "The draft leaves nothing out. Read its numbers before you use it.",
};

/** A review of a version that listed every memory as something it cannot read. */
const EARLY: Item = { severity: "info", text: "This run is from an earlier version, which could not read memories. Run it again." };
/** Points that a person answers in the settings: the clock of an input. */
const ANSWERS = new Set(["input", "setting"]);
interface Ways { onSource: (path: string, line: number) => void; /** Opens the settings of the digital checks. */ onSettings?: () => void }

/** What the clock and reset review or the draft of the constraints found. Nothing for other runs, and for a run that did not end well. */
export function CheckFindings({ job, ...ways }: { job: Job } & Ways) {
  const report = job.status === "succeeded" ? job.artifacts.find(item => item.name in NOTHING) : undefined;
  const [items, setItems] = useState<Report | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null);
    if (report) void fetch(api.artifactUrl(job.id, report.path)).then(async response => {
      const read = await response.json() as { items?: Item[]; memories?: unknown };
      if (!response.ok || !read || typeof read !== "object") throw new Error("not a report");
      const early = report.name === "cdc-report.json" && !("memories" in read) ? [EARLY] : [];
      if (live) setItems(Array.isArray(read.items) ? [...read.items, ...early] : "old");
    }).catch(() => { if (live) setItems("unreadable"); });
    return () => { live = false; };
  }, [job.id, report?.path]);
  if (!report || !items) return null;
  if (items === "unreadable") return <p className="eng-needs">The report of this run cannot be read. Run it again.</p>;
  if (items === "old") return <p className="eng-muted">This run is from an earlier version. Run it again to see here what it found.</p>;
  // A remark without a next step says what was looked at; it is nothing to do.
  const open = items.filter(item => item.severity === "warning" || item.todo);
  return <>
    {open.length ? <Points items={open} {...ways} /> : <p className="eng-muted">{NOTHING[report.name]}</p>}
    {items.filter(item => !open.includes(item)).map((item, index) => <p className="eng-muted" key={index}>{item.text}</p>)}
  </>;
}

function Points({ items, onSource, onSettings }: { items: Item[] } & Ways) {
  return <ul className="eng-list" aria-label="What was found">{items.map((item, index) => <li key={index}>
    {item.text}{item.file && item.line && <> <button className="eng-link" onClick={() => onSource(item.file!, item.line!)}>Open {item.file}, line {item.line}</button></>}
    {item.todo && <div className="eng-muted">{item.todo}{onSettings && ANSWERS.has(item.code ?? "") && <> <button className="eng-link" onClick={onSettings}>Open clock settings</button></>}</div>}
  </li>)}</ul>;
}
