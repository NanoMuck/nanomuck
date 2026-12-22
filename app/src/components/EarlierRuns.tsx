import { useEffect, useState } from "react";
import { api, earlierRunJob } from "../api/client";
import type { EarlierRun, EarlierRunList, Job, JobArtifact } from "../types";
import { Chip, ErrorState } from "../ui";
import { When } from "./When";
import { outputFolder, shortRunName } from "../ide/runName";
import "./earlier-runs.css";

/** What the record says about its outcome, never as a result of this folder. The saved status decides first. */
export function earlierOutcome(run: Pick<EarlierRun, "kind" | "recordedStatus" | "recordedAccepted">): string {
  if (run.recordedStatus === "failed") return "Recorded as failed there";
  if (run.recordedStatus === "cancelled") return "Recorded as cancelled there";
  if (run.recordedStatus !== "succeeded") return "Outcome unknown";
  if (run.kind !== "asic_flow") return "Recorded as passed there";
  return run.recordedAccepted ? "Recorded as accepted there" : "Recorded as finished, not accepted, there";
}

export interface EarlierFound { total: number; /** Runs and files that pass the search and format filters. */ runs: number; files: number }

const several = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The one line the Overview and the Runs tab add when the folder holds earlier runs. */
export function EarlierRunsNote({ count, onShow, listed }: { count: number; onShow?: () => void; /** Says where they are, where no button leads there. */ listed?: string }) {
  if (count < 1) return null;
  const said = count === 1 ? "1 earlier run came with this folder and is not counted here."
    : `${count} earlier runs came with this folder and are not counted here.`;
  return <p className="earlier-runs-note">
    {said}
    {listed && <> {listed}</>}
    {onShow && <> <button type="button" className="link" onClick={onShow}>Show in Results</button>.</>}
  </p>;
}

/** How many earlier runs came with the folder, for a panel that has no run of its own to show (`wanted`). Zero while
 * unread or unreadable: Results says why. */
export function useEarlierRunCount(wanted: boolean, descriptorPath: string, again?: unknown): number {
  const [read, setRead] = useState<{ key?: string; count: number }>({ count: 0 });
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void Promise.resolve().then(async () => {
      const list = await api.earlierRuns(descriptorPath);
      if (live) setRead({ key: descriptorPath, count: list.runs.length + list.notShown });
    }).catch(() => { if (live) setRead({ key: descriptorPath, count: 0 }); });
    return () => { live = false; };
  }, [wanted, descriptorPath, again]);
  return wanted && read.key === descriptorPath ? read.count : 0;
}

/** Results: the runs that came with a copied or moved folder, read-only and apart from this folder's own. Their files open
 * in the usual viewers; nothing here re-checks, reviews, compares or hands a file to a native tool. */
export function EarlierRuns({ descriptorPath, refresh, needle, category, categoryOf, onOpen, onFound }: {
  descriptorPath: string; /** Changes when the person asks to read again. */ refresh: number;
  /** The Results search (lower case) and format filter. */ needle: string; category: string;
  categoryOf: (artifact: JobArtifact) => string; onOpen: (job: Job, artifact: JobArtifact) => void;
  /** What is listed here, so that Results never says nothing matches above a run that does. */
  onFound?: (found: EarlierFound) => void;
}) {
  const [read, setRead] = useState<{ path: string; list?: EarlierRunList; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.earlierRuns(descriptorPath))
      .then(list => { if (live) setRead({ path: descriptorPath, list }); })
      .catch(reason => { if (live) setRead({ path: descriptorPath, error: String(reason) }); });
    return () => { live = false; };
  }, [descriptorPath, refresh, attempt]);
  // What was read for another project is never shown for this one.
  const list = read?.path === descriptorPath ? read.list : undefined;
  const total = list ? list.runs.length + list.notShown : 0;
  const rows = (list?.runs ?? []).flatMap(run => {
    const named = `${run.runName} ${shortRunName(run.runName)} ${run.runId} ${run.kind} ${run.error ?? ""} ${run.recordedIn}`.toLowerCase().includes(needle);
    const files = run.artifacts.filter(file => (category === "All" || categoryOf(file) === category) && (named || `${file.name} ${file.path}`.toLowerCase().includes(needle)));
    return files.length || (named && category === "All") ? [{ run, files }] : [];
  });
  const matchingRuns = rows.length;
  const matchingFiles = rows.reduce((sum, row) => sum + row.files.length, 0);
  useEffect(() => { onFound?.({ total, runs: matchingRuns, files: matchingFiles }); }, [onFound, total, matchingRuns, matchingFiles]);
  if (!read || read.path !== descriptorPath) return null;
  if (read.error !== undefined) return <ErrorState what="Earlier runs could not be read." impact="Runs that came with this folder are not listed. The list of this folder's runs is not affected." next="Retry; nothing on disk changed." raw={read.error} onRetry={() => setAttempt(value => value + 1)} />;
  if (!list || !total) return null;
  const { notShown } = list;
  const toggle = (id: string, open: boolean) => setExpanded(current => {
    if (current.has(id) === open) return current;
    const next = new Set(current);
    if (open) next.add(id); else next.delete(id);
    return next;
  });
  return <section className="earlier-runs" aria-label="Earlier runs from another folder">
    <h3>Earlier runs from another folder ({total})</h3>
    <p>These runs came with this folder and have not been checked here, so they do not count in the Overview, the guide, sign-off or exports. You can open their files. Run again to get a result for this folder. Block builds from the old folder must be built again here.</p>
    {rows.length === 0 && <p>No earlier runs match the filters.</p>}
    {rows.map(({ run, files }) => {
      // The service's name ends with the exact instant in UTC: it is said once, in the app's one date form.
      const name = shortRunName(run.runName);
      const dated = name !== run.runName;
      return <details key={run.id} onToggle={event => toggle(run.id, event.currentTarget.open)}>
      <summary title={`${dated ? `${run.runName}. ` : ""}Internal run ID: ${run.runId}`}>
        <strong>{name}</strong> <Chip status="not-run" label={earlierOutcome(run)} />
        <small>{!dated && <>{run.createdAt ? <When value={run.createdAt} /> : "Date not recorded"} · </>}Recorded in {run.recordedIn} · {files.length === run.artifacts.length ? several(files.length, "file", "files")
          : `${files.length} of ${run.artifacts.length} files ${files.length === 1 ? "matches" : "match"}`}</small>
        {run.sameFolder && <small>Recorded under a different spelling of this folder's path</small>}
        {run.filesNotShown > 0 && <small>{several(run.filesNotShown, "listed file is", "listed files are")} not shown.</small>}
        {run.recordedStatus === "failed" && run.error && <small>{run.error}</small>}
      </summary>
      {expanded.has(run.id) && <ul>{files.map(file => { const folder = outputFolder(file.path); return <li key={file.path}>
        <button type="button" title={file.path} onClick={() => onOpen(earlierRunJob(run), file)}><strong>{file.name}</strong>{folder && <small>{folder}</small>}<small>{categoryOf(file)}</small></button>
      </li>; })}</ul>}
    </details>; })}
    {notShown > 0 && <p>{several(notShown, "more earlier run is", "more earlier runs are")} not listed.</p>}
  </section>;
}
