import { Modal } from "../ui";

export interface RunComparison {
  newer: string; older: string;
  parameters: { name: string; before: unknown; after: unknown }[];
  files: { path: string; change: "added" | "removed" | "modified" }[];
  settingsChanged: boolean; configsRecorded: boolean;
  measurements?: { name: string; before: unknown; after: unknown; delta: number | null }[];
  checks?: { name: string; before?: string; after?: string }[];
}

function show(value: unknown): string {
  if (value === undefined) return "(not set)";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** What differs between two ASIC builds: LibreLane parameters and design files. */
export function RunCompare({ comparison, onClose }: { comparison: RunComparison; onClose: () => void }) {
  return <Modal open title="Compare builds" size={880} onClose={onClose}><div className="project-settings run-compare">
    <div className="dialog-bar"><strong>What changed: <code>{comparison.older}</code> → <code>{comparison.newer}</code></strong>
      <small>Parameters from each build's recorded LibreLane configuration; files from each build's input fingerprint.</small></div>
    <div className="runtime-body">
      <h4>Recorded measurements</h4>
      <p className="muted">Timing in ns, area in µm², utilization in %, wirelength in µm. Missing values are not zero; a delta is not automatically an improvement.</p>
      {comparison.measurements?.length ? <table className="ws-table"><thead><tr><th>Measurement</th><th>Before</th><th>After</th><th>Change</th></tr></thead><tbody>{comparison.measurements.map(item => <tr key={item.name}><td>{item.name}</td><td>{show(item.before)}</td><td>{show(item.after)}</td><td>{item.delta === null ? "—" : item.delta.toFixed(3)}</td></tr>)}</tbody></table> : <p>No recorded measurements to compare.</p>}
      {!!comparison.checks?.length && <><h4>Verification checks</h4><table className="ws-table"><tbody>{comparison.checks.map(item => <tr key={item.name}><td>{item.name}</td><td>{item.before ?? "Not recorded"}</td><td>→ {item.after ?? "Not recorded"}</td></tr>)}</tbody></table></>}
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
