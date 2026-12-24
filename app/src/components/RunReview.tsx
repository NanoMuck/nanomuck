import { PanelTools } from "./PanelTools";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { EvidenceSelector, Job, JobArtifact, RunFindings, ProjectOverview } from "../types";
import { RunReviewExport } from "./RunReviewExport";
import { RunRecordDetails } from "./CopyCommand";
import { built } from "../ide/buildWord";
import { runChoices, runName } from "../ide/runName";
import { EarlierRunsNote, useEarlierRunCount } from "./EarlierRuns";
import { checkChip, findingSelector } from "../ide/evidence";
import { endingOf, verdictOf } from "../ide/resultWords";
import { runChip } from "../ide/runChip";
import { FailureAction } from "../wave/integration/FailureAction";
import type { WaveFocusRequest } from "../wave/model/types";
import { formatSI } from "../wave/view/units";
import { Clamp } from "./Prose";
import { Chip, EmptyState, ErrorState, Loading } from "../ui";

/** The limits of a circuit simulation as the service saved them (daemon adapters/waveform_checks.py). */
interface Limits {
  checks: { name: string; signal: string; unit: string; value: number | null; minimum: number | null; maximum: number | null; passed: boolean; where: string; problem?: string }[];
  /** Limits of another kind of analysis: this run says nothing about them. */
  skipped: string[];
}

function limitText({ minimum, maximum, unit }: Limits["checks"][number]): string {
  if (minimum === null) return maximum === null ? "none" : `at most ${formatSI(maximum, unit)}`;
  return maximum === null ? `at least ${formatSI(minimum, unit)}` : `${formatSI(minimum, unit)} to ${formatSI(maximum, unit)}`;
}

/** Lines of one kind with other numbers or names share one entry, and the first one stands for all of them. */
function howOften({ occurrences, alike }: { occurrences: number; alike?: boolean }): string {
  return alike ? `${occurrences} lines of this kind, with other numbers or names. The first one:` : `${occurrences} occurrence(s)`;
}

export function RunReview({ root, descriptorPath, revision, overview, initialJob, onOpen, onOpenEvidence, onOpenFailure }: { root: string; /** The open project's file: reads the earlier runs. */ descriptorPath: string; /** Changes when a run of this project starts or ends: the list is read again. */ revision?: unknown; /** What the service says of the newest runs. */ overview?: Pick<ProjectOverview, "runs" | "results"> | null; initialJob?: string; onOpen: (job: Job, artifact: JobArtifact) => void;
  /** INT-02: open a failed run's waveform at its first failure. */
  onOpenFailure?: (job: Job, artifact: JobArtifact, focus: WaveFocusRequest) => void;
  /** Open the report of one finding of the selected run, from its saved files (nothing is rerun). */
  onOpenEvidence?: (jobId: string, selector: EvidenceSelector) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [listed, setListed] = useState<string | null>(null);
  const [selected, setSelected] = useState(initialJob ?? "");
  const [review, setReview] = useState<RunFindings | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [section, setSection] = useState("checks");
  const [refresh, setRefresh] = useState(0);
  // The panel stays when another project is opened: a run chosen for the folder before is not one of this folder's.
  const chosenFor = useRef(root);
  useEffect(() => { if (chosenFor.current === root) return; chosenFor.current = root; setSelected(""); setJobs([]); }, [root]);
  useEffect(() => { let live = true; void api.listJobs(root, { logs: 0 }).then(all => { if (!live) return; const found = all.filter(job => job.projectRoot === root); setJobs(found); setListed(root); setSelected(current => current || found.find(job => job.status === "succeeded" || job.status === "failed")?.id || found[0]?.id || ""); }).catch(reason => live && setError(String(reason))); return () => { live = false; }; }, [root, refresh, revision]);
  useEffect(() => { if (initialJob) setSelected(initialJob); }, [initialJob]);
  useEffect(() => { let live = true; setReview(null); setError(""); if (selected) void api.runFindings(selected).then(data => live && setReview(data)).catch(reason => live && setError(String(reason))); return () => { live = false; }; }, [selected, refresh]);
  const job = jobs.find(item => item.id === selected);
  const wordOf = (item: Job) => runChip({ status: item.status, kind: item.kind, ...built(item), ending: endingOf(item), ...verdictOf(overview, item.id) });
  const said = overview?.results.find(result => result.job === selected)?.detail ?? verdictOf(overview, selected)?.short;
  const limitsPath = job?.artifacts.find(item => item.name === "checks.json")?.path;
  /** Null while the file is read; a failed run has its limits too. */
  const [limits, setLimits] = useState<Limits | "unreadable" | null>(null);
  useEffect(() => {
    let live = true;
    setLimits(null);
    if (selected && limitsPath) void fetch(api.artifactUrl(selected, limitsPath)).then(async response => {
      const report = await response.json() as Limits;
      if (!response.ok || !Array.isArray(report.checks) || !Array.isArray(report.skipped)) throw new Error("not a limits file");
      if (live) setLimits(report);
    }).catch(() => live && setLimits("unreadable"));
    return () => { live = false; };
  }, [selected, limitsPath, refresh]);
  const limitResults = limits === null || limits === "unreadable" ? null : limits;
  const matches = (value: unknown) => JSON.stringify(value).toLowerCase().includes(query.toLowerCase());
  const events = review?.events.filter(matches) ?? [];
  const known = review?.knownMessages?.filter(matches) ?? [];
  /** One explanation for all the lines it belongs to. */
  const knownGroups = [...new Set(known.map(item => item.id))].map(id => known.filter(item => item.id === id));
  const metrics = useMemo(() => review?.snapshots.flatMap(snapshot => Object.entries(snapshot.metrics).map(([name, value]) => ({ name, value, step: snapshot.step, path: snapshot.path }))).filter(matches) ?? [], [review, query]);
  // Nothing to choose, search or show a section of: the panel says only that, and where the earlier runs are.
  const none = listed === root && jobs.length === 0 && !selected;
  const earlier = useEarlierRunCount(none, descriptorPath, refresh);
  const open = (name: string, path: string, mediaType = "text/plain") => { if (job) onOpen(job, { name, path, mediaType }); };
  return <section className="run-review" aria-label="Historical run findings">
    <PanelTools info="Every run stays selectable, even when a newer build failed or was cancelled. Reviewing never reruns tools." infoLabel="About run review" infoDocs="runReview"><button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh saved evidence</button></PanelTools>
    {!none && <select aria-label="Review run" value={selected} onChange={event => setSelected(event.target.value)}>{runChoices(jobs, runName, item => ` · ${wordOf(item).label}`).map((text, i) => <option key={jobs[i]!.id} value={jobs[i]!.id} title={runName(jobs[i]!)}>{text}</option>)}</select>}
    {job && <details><summary>Internal run ID</summary><code>{job.id}</code></details>}
    {job?.remarks?.map(({ text }) => <p key={text}>{text}</p>)}
    {job && <RunRecordDetails job={job} onOpen={onOpen} />}
    {job && onOpenFailure && <FailureAction job={job} onOpen={onOpenFailure} />}
    {!none && <nav className="dock-segmented review-sections" aria-label="Review sections">{["checks", "violations", "events", "metrics", "reports"].map(item => <button aria-pressed={section === item} key={item} onClick={() => setSection(item)}>{item} {review && ({ checks: review.checks.length + (limitResults?.checks.length ?? 0), violations: review.markers.length, events: review.events.length, metrics: metrics.length, reports: review.reports.length } as Record<string, number>)[item]}{item === "events" && Boolean(review?.knownMessages?.length) && ` · ${review!.knownMessages!.length} known`}</button>)}</nav>}
    {!none && <input aria-label="Search run findings" placeholder="Find a violation, corner, metric or step…" value={query} onChange={event => setQuery(event.target.value)} />}
    {error ? <ErrorState what="The saved review could not be read." impact="No findings are shown for this run." next="Retry; nothing is rerun." raw={error} onRetry={() => setRefresh(value => value + 1)} />
      : none ? <><EmptyState title="No runs recorded in this folder." line="A run appears here once the service records it." /><EarlierRunsNote count={earlier} listed="They are listed under Outputs." /></>
      : !review ? <Loading label={selected ? "Indexing saved checks and step reports…" : "Reading run history…"} /> : <>
      <p className="review-coverage"><Clamp text={review.coverage.note} label="About this coverage" docs="runReview" /></p>
      {job && <RunReviewExport job={job} review={review} />}
      {onOpenEvidence && review.findings && review.findings.length > 0 && <section className="review-findings" aria-label="Findings with evidence">
        <h3>Findings</h3>
        <p>Opens a finding's report at its line. Nothing is rerun.</p>
        <ul>{review.findings.map(finding => <li key={`${finding.kind}:${finding.id}`}>
          <Chip {...checkChip(finding.status)} /> <strong>{finding.label}</strong>{finding.stageLabel && <small> · {finding.stageLabel}</small>}{" "}
          <button aria-label={`Open evidence for ${finding.label}`} onClick={() => onOpenEvidence(review.jobId, findingSelector(finding))}>Open evidence</button>
        </li>)}</ul>
      </section>}
      {review.coverage.limitedFiles.length > 0 && <details><summary>Not everything was read: {review.coverage.limitedFiles.length === 1 ? "1 file or list is" : `${review.coverage.limitedFiles.length} files or lists are`} incomplete here</summary>{review.coverage.limitedFiles.map(path => <p key={path}>{path}</p>)}</details>}
      {section === "checks" && limitsPath && <section aria-label="Limits">
        <h3>Limits{limitResults && limitResults.checks.length > 0 && `: ${limitResults.checks.filter(item => item.passed).length} of ${limitResults.checks.length} passed`}</h3>
        {limits === null && <p>Reading the limits of this run…</p>}
        {limits === "unreadable" && <p role="alert">The limits of this run could not be read. Open checks.json under Outputs.</p>}
        {limitResults?.checks.filter(matches).map((item, index) => <article key={index}>
          <Chip status={item.passed ? "passed" : "failed"} /> <strong>{item.name}</strong>
          <p>{item.value === null ? `No value: ${item.problem ?? "not recorded"}.` : `Value ${formatSI(item.value, item.unit)}.`} Limits: {limitText(item)}.</p>
          <small>{item.signal}, {item.where}</small>
        </article>)}
        {limitResults?.skipped.filter(matches).map(name => <article key={name}><Chip status="not-run" label="Not checked" /> <strong>{name}</strong><p>This limit belongs to another kind of analysis.</p></article>)}
      </section>}
      {section === "checks" && <div>{review.checks.filter(matches).map(check => <article key={check.id}><Chip {...checkChip(check.status)} /> <strong>{check.label}</strong><p>{check.detail}</p><small>{check.step} {check.value != null && `· value ${check.value}`}</small></article>)}{!review.checks.length && !limitsPath && <p>This run has no list of checks.{said && ` ${job?.remarks?.reduce((rest, { text }) => rest.replace(text, "").trim(), said) ?? said}`}</p>}</div>}
      {section === "events" && <div>{events.slice(0, 250).map((event, index) => <article key={index}><b>{event.severity} · {event.step} · {howOften(event)}</b><p>{event.message}</p>{event.path && <button onClick={() => open(event.path!.split("/").at(-1)!, event.path!)}>Open source log · line {event.line}</button>}</article>)}{events.length > 250 && <p>Showing 250 of {events.length}. Narrow the search.</p>}{!events.length && <p>No matching warning/error messages in the scanned records. See coverage limits above.</p>}</div>}
      {section === "events" && known.length > 0 && <section aria-label="Messages from the tools that this version knows">
        <h3>Messages from the tools that this version knows ({known.length})</h3>
        <p>The tools print these lines in good runs too, for the reason given with each of them. They are in this list only if the whole text, the step and the tool version are the same as in a recorded run. The checks of the run do not use this list.</p>
        {knownGroups.map(group => <article key={group[0]!.id}><p>{group[0]!.explanation}</p>{group.map((item, index) => <div key={index}><p><b>{item.step} · {howOften(item)}</b><br />{item.message}</p>{item.path && <button onClick={() => open(item.path!.split("/").at(-1)!, item.path!)}>Open source log · line {item.line}</button>}</div>)}</article>)}
      </section>}
      {section === "violations" && <div><p>DRC markers from saved KLayout report databases, including intermediate steps and target checks. Earlier violations may have been repaired later; inspect the step and final checks.</p>{review.markers.filter(matches).slice(0, 250).map((marker, index) => <article key={index}><strong>{marker.rule} · {marker.step}</strong><p>Cell: {marker.cell} · Geometry: {marker.geometry || "not recorded"}</p><small>{marker.path}</small></article>)}{!review.markers.length && <p>No KLayout markers indexed. This is not a declaration that all verification tools passed.</p>}{review.markers.filter(matches).length > 250 && <p>Showing 250 matching markers. Narrow the search; complete counts are in Reports.</p>}</div>}
      {section === "metrics" && <><p>Metric names and units come from the tool. Compare snapshots by step; do not sum them.</p><table><thead><tr><th>Step</th><th>Metric / tool unit</th><th>Value</th></tr></thead><tbody>{metrics.slice(0, 500).map((metric, index) => <tr key={index}><td>{metric.step}</td><td>{metric.name}</td><td>{JSON.stringify(metric.value)}</td></tr>)}</tbody></table>{metrics.length > 500 && <p>Showing 500 of {metrics.length}. Search to inspect a specific corner or violation count.</p>}</>}
      {section === "reports" && <div>{review.reports.filter(matches).map(report => <article key={report.path}><strong>{report.step} · {report.name}</strong>{report.markerCount != null && <p>{report.markerCount} DRC markers in this report</p>}<p>{report.path}</p><button onClick={() => open(report.name, report.path, "text/plain")}>Open report</button></article>)}</div>}
    </>}
  </section>;
}
