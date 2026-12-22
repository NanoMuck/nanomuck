import type { Job, RunFindings } from "../types";

export interface ReviewExportOptions { redact: boolean; generatedAt?: string }

/** Best effort only: callers must review exported content before sharing. */
export function redactReviewText(text: string, projectRoot: string): string {
  let result = projectRoot ? text.split(projectRoot).join("<project>") : text;
  if (projectRoot) result = result.split(projectRoot.replaceAll("\\", "/")).join("<project>");
  return result
    .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+/gi, "<home>")
    .replace(/\/(?:home|Users)\/[^/\s"']+/g, "<home>")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, "$1<redacted>")
    .replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)[^\s,;"']+/gi, "$1<redacted>");
}

function transform(value: unknown, job: Job, redact: boolean): unknown {
  if (typeof value === "string") return redact ? redactReviewText(value, job.projectRoot) : value;
  if (Array.isArray(value)) return value.map(item => transform(item, job, redact));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, transform(item, job, redact)]));
  return value;
}

export function reviewExport(job: Job, review: RunFindings, options: ReviewExportOptions) {
  if (job.id !== review.jobId) throw new Error("Run identity mismatch; refresh the selected run before exporting.");
  return transform({
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    run: { id: job.id, kind: job.kind, status: review.status, createdAt: job.createdAt,
      startedAt: job.startedAt, completedAt: job.completedAt, toolVersions: job.toolVersions },
    sharing: { redacted: options.redact, note: "Best-effort redaction only. Review before sharing; private design names or secrets may remain." },
    interpretation: "Recorded findings, not signoff certification. Scan limits apply. Intermediate findings may be repaired later. Metrics are per-step snapshots, not additive.",
    findings: review,
  }, job, options.redact) as {
    schemaVersion: number; generatedAt: string; run: Record<string, unknown>;
    sharing: { redacted: boolean; note: string }; interpretation: string; findings: RunFindings;
  };
}

/** Quote every field and neutralize spreadsheet formulas in untrusted tool text. */
export function csvField(value: unknown): string {
  let text = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[\s]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function reviewCsv(job: Job, review: RunFindings, options: ReviewExportOptions): string {
  const report = reviewExport(job, review, options);
  const data = report.findings;
  const rows: unknown[][] = [["section", "runId", "step", "name", "status", "value", "detail", "path"]];
  const first = (alike?: boolean) => alike ? " [the first of several lines with other numbers or names]" : "";
  const row = (section: string, step: string | null, name: string, status: string, value: unknown, detail: string, path = "") => rows.push([section, job.id, step, name, status, value, detail, path]);
  row("metadata", "", "generatedAt", "", report.generatedAt, report.interpretation);
  row("metadata", "", "sharing", "", report.sharing.redacted, report.sharing.note);
  row("metadata", "", "run", data.status, report.run, "Tool versions and timestamps from the recorded run.");
  row("coverage", "", "logsScanned", "", data.coverage.logsScanned, data.coverage.note);
  for (const limit of data.coverage.limitedFiles) row("coverage", "", "scan limitation", "incomplete", "", limit);
  for (const check of data.checks) row("check", check.step, check.label, check.status, check.value, check.detail);
  for (const event of data.events) row("event", event.step, `line ${event.line}`, event.severity, event.occurrences, event.message + first(event.alike), event.path ?? "");
  for (const item of data.knownMessages ?? []) row("known message", item.step, `line ${item.line}`, "known", item.occurrences, `${item.message}${first(item.alike)} (${item.explanation})`, item.path ?? "");
  for (const marker of data.markers) row("violation", marker.step, marker.rule, "recorded", marker.geometry, marker.cell, marker.path);
  for (const snapshot of data.snapshots) for (const [name, value] of Object.entries(snapshot.metrics)) row("metric", snapshot.step, name, "snapshot", value, "", snapshot.path);
  for (const file of data.reports) row("report", file.step, file.name, "recorded", { bytes: file.bytes, markerCount: file.markerCount }, "", file.path);
  return rows.map(fields => fields.map(csvField).join(",")).join("\r\n") + "\r\n";
}
