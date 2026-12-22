import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Job } from "../types";

interface Item { severity: "warning" | "info"; text: string; file?: string | null; line?: number | null; todo?: string | null }
type Report = Item[] | "old" | "unreadable";

/** The runs whose report holds a list of points: what a person has to look at, and what to do. */
const NOTHING: Record<string, string> = {
  "cdc-report.json": "Nothing to look at. The review reads the structure and is no proof.",
  "constraints-report.json": "The draft leaves nothing out. Read its numbers before you use it.",
};

/** What the clock and reset review or the draft of the constraints found. Nothing for other runs, and for a run that did not end well. */
export function CheckFindings({ job, onSource }: { job: Job; onSource: (path: string, line: number) => void }) {
  const report = job.status === "succeeded" ? job.artifacts.find(item => item.name in NOTHING) : undefined;
  const [items, setItems] = useState<Report | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null);
    if (report) void fetch(api.artifactUrl(job.id, report.path)).then(async response => {
      const read = await response.json() as { items?: Item[] };
      if (!response.ok || !read || typeof read !== "object") throw new Error("not a report");
      if (live) setItems(Array.isArray(read.items) ? read.items : "old");
    }).catch(() => { if (live) setItems("unreadable"); });
    return () => { live = false; };
  }, [job.id, report?.path]);
  if (!report || !items) return null;
  if (items === "unreadable") return <p className="eng-needs">The report of this run cannot be read. Run it again.</p>;
  if (items === "old") return <p className="eng-muted">This run is from an earlier version. Run it again to see here what it found.</p>;
  if (!items.length) return <p className="eng-muted">{NOTHING[report.name]}</p>;
  return <Points items={items} onSource={onSource} />;
}

function Points({ items, onSource }: { items: Item[]; onSource: (path: string, line: number) => void }) {
  return <ul className="eng-list" aria-label="What was found">{items.map((item, index) => <li key={index}>
    {item.text}{item.file && item.line && <> <button className="eng-link" onClick={() => onSource(item.file!, item.line!)}>Open {item.file}, line {item.line}</button></>}
    {item.todo && <div className="eng-muted">{item.todo}</div>}
  </li>)}</ul>;
}
