import type { Experiment, ExperimentCandidate, ExperimentMeasurement, ExperimentParameterInfo, ExperimentScalar, ExperimentStatus, JobArtifact } from "../types";
import { readNumber } from "../ui/numberText";

export const LIVE_STATUSES: ExperimentStatus[] = ["queued", "running"];

/** A clock period is a number that may also be written as a frequency, as in every other clock field. */
type ValueKind = ExperimentParameterInfo["kind"] | "clock";
export const valueKind = ({ id, kind }: Pick<ExperimentParameterInfo, "id" | "kind">): ValueKind => id === "asic.clock.periodNs" ? "clock" : kind;
const tokens = (text: string) => text.split(/[,\n;]+/).map((token) => token.trim()).filter(Boolean);
const clock = (token: string) => readNumber(token, { unit: "ns", clock: true });
/** What the list of clocks was understood as, where a unit had to be converted. */
export const clockSaid = (text: string): string => tokens(text).flatMap((token) => clock(token).said ?? []).join("; ");

/** Split a comma/newline separated list; numeric parameters become numbers when they parse. */
export function parseCandidateValues(text: string, kind: ValueKind): ExperimentScalar[] {
  return tokens(text).map((token) => {
    if (kind === "clock") return clock(token).value ?? token;
    if (kind !== "number") return token;
    const value = Number(token);
    return Number.isFinite(value) ? value : token;
  });
}

const COUNT = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

/** In a list the comma stands between two values, so a lone "35,5" can be one number or two, and "1,5, 2,5" two or four: ask, do not guess. */
export function candidateProblem(text: string, kind: ValueKind = "number"): string | null {
  const pair = kind === "spice" ? /^([+\-−]?\d*),(\d+[a-zµμ]*)$/i : kind === "clock" ? /^([+\-−]?\d*),(\d+\s*[a-zµμ]*)$/i : /^([+\-−]?\d*),(\d+)$/;
  for (const piece of text.split(/[\n;]+/)) {
    const parts = piece.trim().split(/\s*,(?:\s+|$)/).map((part) => ({ part, found: pair.exec(part) }));
    if (!parts.some(({ found }) => found)) continue;
    const [withPoint, asList] = [".", "; "].map((mark) => parts.flatMap(({ part, found }) => (found ? `${found[1] || "0"}${mark}${found[2]}` : part.replaceAll(",", "; ")).split("; ")).filter(Boolean));
    const count = (values: string[]) => COUNT[values.length] ?? values.length;
    return `"${piece.trim()}" can be ${count(withPoint!)} number${withPoint!.length === 1 ? "" : "s"} or ${count(asList!)}. Write ${withPoint!.join("; ")}, or ${asList!.join("; ")}.`;
  }
  return kind === "clock" ? tokens(text).map((token) => clock(token).problem).find(Boolean) ?? null : null;
}

export function formatSetting(value: ExperimentScalar | null | undefined, unit = ""): string {
  if (value === null || value === undefined) return "default";
  const suffix = unit && !unit.includes("|") ? ` ${unit}` : "";
  return `${value}${suffix}`;
}

export function formatNumber(value: number, unit: string): string {
  if (unit === "count") return Math.round(value).toLocaleString("en-US");
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  if (magnitude >= 1e5 || magnitude < 1e-3) return value.toExponential(3);
  return Number(value.toPrecision(5)).toString();
}

/** Missing measurements are "unavailable", never zero. */
export function formatMetric(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "unavailable";
  return `${formatNumber(value, unit)}${unit && unit !== "count" ? ` ${unit}` : ""}`;
}

export function metricDelta(value: number | null | undefined, baseline: number | null | undefined): number | null {
  if (value === null || value === undefined || baseline === null || baseline === undefined) return null;
  if (!Number.isFinite(value) || !Number.isFinite(baseline)) return null;
  return value - baseline;
}

export function formatDelta(delta: number | null, unit: string): string | null {
  if (delta === null) return null;
  if (delta === 0) return "±0";
  const sign = delta > 0 ? "+" : "−";
  return `${sign}${formatNumber(Math.abs(delta), unit)}`;
}

export interface MetricColumn { id: string; label: string; unit: string; origin: string }

/** Ordered union of measurement columns across candidates, with the origin of first report. */
export function metricColumns(experiment: Experiment): MetricColumn[] {
  const columns = new Map<string, MetricColumn>();
  for (const candidate of experiment.candidates) {
    for (const measurement of candidate.measurements) {
      if (!columns.has(measurement.id)) {
        columns.set(measurement.id, { id: measurement.id, label: measurement.label, unit: measurement.unit, origin: measurement.origin.replace(/runs\/[^ ]+\/final/, "runs/<job>/final") });
      }
    }
  }
  return [...columns.values()];
}

/**
 * The columns that differ between the runs, and those with the same number in all of them. One run has nothing to be compared with, and a
 * number that a finished run does not have is a difference: both stay in sight. A failed run may lack a number, its status says why.
 */
export function splitColumns(experiment: Experiment): { differ: MetricColumn[]; same: MetricColumn[] } {
  const differ: MetricColumn[] = [], same: MetricColumn[] = [];
  for (const column of metricColumns(experiment)) {
    const value = (candidate: ExperimentCandidate) => measurement(candidate, column.id)?.value ?? null;
    const missing = experiment.candidates.some(candidate => candidate.status === "succeeded" && value(candidate) === null);
    const values = experiment.candidates.map(value).filter(item => item !== null);
    (!missing && values.length > 1 && values.every(item => item === values[0]) ? same : differ).push(column);
  }
  return { differ, same };
}

export function baselineCandidate(experiment: Experiment): ExperimentCandidate | undefined {
  return experiment.candidates.find((candidate) => candidate.isBaseline);
}

export function measurement(candidate: ExperimentCandidate, id: string): ExperimentMeasurement | undefined {
  return candidate.measurements.find((item) => item.id === id);
}

export function statusCounts(experiment: Experiment): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const candidate of experiment.candidates) counts[candidate.status] = (counts[candidate.status] ?? 0) + 1;
  return counts;
}

const isReport = (artifact: JobArtifact) => artifact.name.endsWith(".rpt");

/** Compact description of what a run wrote, e.g. "GDS · ODB · netlist · 180 reports". */
export function artifactSummary(artifacts: JobArtifact[]): string {
  const parts: string[] = [];
  if (artifacts.some((a) => a.name.endsWith(".gds"))) parts.push("GDS");
  if (artifacts.some((a) => a.name.endsWith(".odb"))) parts.push("ODB");
  if (artifacts.some((a) => a.name.endsWith(".nl.v"))) parts.push("netlist");
  if (artifacts.some((a) => a.name === "waveforms.csv")) parts.push("waveforms");
  if (artifacts.some((a) => a.name === "metrics.json")) parts.push("metrics");
  const reports = artifacts.filter(isReport).length;
  if (reports) parts.push(`${reports} report${reports === 1 ? "" : "s"}`);
  if (!parts.length && artifacts.length) parts.push(`${artifacts.length} file${artifacts.length === 1 ? "" : "s"}`);
  return parts.length ? parts.join(" · ") : "none";
}

/** Primary outputs first; per-corner STA reports grouped by "<step> / <corner>" directory. */
export function groupArtifacts(artifacts: JobArtifact[]): { primary: JobArtifact[]; reports: { group: string; items: JobArtifact[] }[] } {
  const groups = new Map<string, JobArtifact[]>();
  for (const artifact of artifacts.filter(isReport)) {
    const parts = artifact.path.split("/");
    const group = parts.length >= 3 ? `${parts.at(-3)} / ${parts.at(-2)}` : "reports";
    groups.set(group, [...(groups.get(group) ?? []), artifact]);
  }
  return {
    primary: artifacts.filter((artifact) => !isReport(artifact)),
    reports: [...groups.entries()].map(([group, items]) => ({ group, items })),
  };
}

export function shortHash(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 10) : "—";
}

export const EVIDENCE_LABELS = {
  processCompleted: { yes: "Completed", no: "Did not complete", unknown: "Unknown" },
  timing: { met: "Met", violated: "Violated", unavailable: "Unavailable", not_applicable: "n/a" },
  verification: { clean_reported: "0 reported", violations_reported: "Violations", unavailable: "Unavailable", not_applicable: "n/a" },
} as const;

export const STATUS_LABELS: Record<string, string> = {
  pending: "Queued", running: "Running", succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled",
  interrupted: "Interrupted", queued: "Queued", completed: "Completed", completed_with_failures: "Completed with failures",
};
