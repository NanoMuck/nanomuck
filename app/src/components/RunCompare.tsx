import type { ReactNode } from "react";
import { Modal } from "../ui";

export interface RunComparison {
  newer: string; older: string;
  parameters: { name: string; before: unknown; after: unknown }[];
  files: { path: string; change: "added" | "removed" | "modified" }[];
  settingsChanged: boolean; configsRecorded: boolean;
  /** An older service sends no words and no unit. */
  measurements?: { name: string; label?: string; unit?: string; before: unknown; after: unknown; delta: number | null }[];
  checks?: { name: string; label?: string; before?: string | null; after?: string | null }[];
}

function show(value: unknown): string {
  if (value === undefined) return "(not set)";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Three digits after the point are enough to compare; the tooltip has them all. */
const short = (value: number) => String(Number(value.toFixed(3)));
function Amount({ value, unit }: { value: unknown; unit?: string }) {
  if (value === null || value === undefined) return <td>Not recorded</td>;
  return typeof value === "number" ? <td title={String(value)}>{short(value)}{unit && ` ${unit}`}</td> : <td>{show(value)}</td>;
}
/** The rows that changed; the equal ones are counted and folded. */
function Changed<T extends { name: string; before?: unknown; after?: unknown }>({ items, head, row, words }: {
  items: readonly T[]; head?: ReactNode; row: (item: T) => ReactNode; words: [one: string, many: string];
}) {
  const equal = items.filter(item => (item.before ?? null) === (item.after ?? null)), changed = items.filter(item => !equal.includes(item));
  const table = (rows: readonly T[]) => <table className="ws-table">{head}<tbody>{rows.map(item => <tr key={item.name}>{row(item)}</tr>)}</tbody></table>;
  return <>
    {changed.length > 0 ? table(changed) : <p className="muted">Nothing changed.</p>}
    {equal.length > 0 && <details><summary>{equal.length} {equal.length === 1 ? words[0] : words[1]}</summary>{table(equal)}</details>}
  </>;
}

/** What differs between two ASIC builds: LibreLane parameters and design files. */
export function RunCompare({ comparison, onClose }: { comparison: RunComparison; onClose: () => void }) {
  return <Modal open title="Compare builds" size={880} onClose={onClose}><div className="project-settings run-compare">
    <div className="dialog-bar"><strong>What changed: <code>{comparison.older}</code> → <code>{comparison.newer}</code></strong>
      <small>Parameters from each build's recorded LibreLane configuration; files from each build's input fingerprint.</small></div>
    <div className="runtime-body">
      <h4>Recorded measurements</h4>
      <p className="muted">A change is not automatically an improvement.</p>
      {comparison.measurements?.length ? <Changed items={comparison.measurements} words={["value is equal", "values are equal"]}
        head={<thead><tr><th>Measurement</th><th>Before</th><th>After</th><th>Change</th></tr></thead>}
        row={item => <><td>{item.label ?? item.name}</td><Amount value={item.before} unit={item.unit} /><Amount value={item.after} unit={item.unit} /><td>{item.delta === null ? "—" : `${item.delta > 0 ? "+" : ""}${short(item.delta)}`}</td></>} />
        : <p>No recorded measurements to compare.</p>}
      {!!comparison.checks?.length && <><h4>Verification checks</h4><Changed items={comparison.checks} words={["check is equal", "checks are equal"]}
        row={item => <><td>{item.label ?? item.name}</td><td>{item.before ?? "Not recorded"}</td><td>→ {item.after ?? "Not recorded"}</td></>} /></>}
      {!comparison.configsRecorded && <p className="runtime-error">One of the builds has no recorded configuration; only files can be compared.</p>}
      <h4>Parameters ({comparison.parameters.length})</h4>
      {comparison.parameters.length === 0 ? <p className="muted">Same LibreLane parameters.</p> :
        <table className="ws-table compare-table"><thead><tr><th>Variable</th><th>Before</th><th>After</th></tr></thead><tbody>
          {comparison.parameters.map((item) => <tr key={item.name}><td><code>{item.name}</code></td><td><code>{show(item.before)}</code></td><td><code>{show(item.after)}</code></td></tr>)}
        </tbody></table>}
      <h4>Design files ({comparison.files.length})</h4>
      {comparison.files.length === 0 ? <p className="muted">Same design files.</p> :
        <ul>{comparison.files.map((file) => <li key={file.path}><code>{file.path}</code> {file.change}</li>)}</ul>}
    </div>
  </div></Modal>;
}
