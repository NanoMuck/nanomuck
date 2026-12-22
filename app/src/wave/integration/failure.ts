/**
 * "Open waveform at failure" (docs/WAVEFORM_V2.md INT-02, INT-05, S-FAIL step 1): the first failure a simulation job's log
 * names, as the service answers `GET /api/v1/jobs/{id}/sim-events` (milestone W7), turned into a focus request. A time is
 * used only when the service gives one: it is never guessed here.
 */
import type { Job, JobArtifact } from "../../types";
import type { TimeUnit, WaveFocusRequest } from "../model/types";
import { S, fill } from "../ui/strings";

export interface SimFailure {
  time: { value: string; unit?: TimeUnit; source?: string } | null;
  message: string;
  /** Signals the failure names; the default rows when none. */
  signals: string[];
  /** The log shows that the run was aborted (`$fatal`, `$stop`, `Aborting...`): the events route says `aborted: true`. */
  aborted?: boolean;
}

const UNITS: readonly string[] = ["s", "ms", "us", "ns", "ps", "fs", "ticks"] satisfies TimeUnit[];

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The failure in an answer of the events route (`{failure}` or the event itself), or null: untrusted data, checked. */
export function failureOf(body: unknown): SimFailure | null {
  const outer = record(body);
  const found = record(outer?.failure) ?? outer;
  if (!found || typeof found.message !== "string") return null;
  const time = record(found.time);
  // A unit the viewer does not know makes the time unusable: reading it as ticks would be a guess.
  const known = time?.unit === undefined || (typeof time.unit === "string" && UNITS.includes(time.unit));
  const value = known && typeof time?.value === "string" && /^\d{1,30}(\.\d{1,18})?$/.test(time.value) ? time.value : null;
  const signals = Array.isArray(found.signals) ? found.signals.filter((s): s is string => typeof s === "string" && s.length <= 1024).slice(0, 64) : [];
  return {
    message: found.message.slice(0, 400), signals, ...(found.aborted === true ? { aborted: true } : {}),
    time: value === null ? null : { value, ...(typeof time?.unit === "string" && UNITS.includes(time.unit) ? { unit: time.unit as TimeUnit } : {}), ...(typeof time?.source === "string" ? { source: time.source.slice(0, 40) } : {}) },
  };
}

/** `1230.5` becomes `1,230.5`, exact for any number of digits. */
const grouped = (value: string): string => value.replace(/^\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ","));

/**
 * Without a time the waveform opens at the end of the trace and the banner says so. For an aborted run the banner is
 * `Run stopped at {time}`, and the document fills in the last time of the trace it reads, which is not a failure time.
 */
export function failureFocus(jobId: string, failure: SimFailure): WaveFocusRequest {
  const { time } = failure;
  const shown = time ? `${grouped(time.value)}${time.unit ? ` ${time.unit}` : ""}` : "";
  const message = time?.source === "message" ? fill(S.failure.fromMessage, { message: failure.message }) : failure.message;
  return {
    id: `failure:${jobId}:${time?.value ?? "end"}`,
    time: time ? { value: time.value, ...(time.unit ? { unit: time.unit } : {}) } : "end",
    flag: S.focus.flag,
    ...(failure.signals.length > 0 ? { rows: failure.signals } : {}),
    banner: time ? fill(S.failure.banner, { time: shown, message }) : failure.aborted ? S.failure.stopped : fill(S.failure.noTime, { message }),
  };
}

/** The trace a failure opens in: a failed proof's counterexample first, else the run's first VCD. */
export function failureTrace(job: Pick<Job, "artifacts">): JobArtifact | null {
  const traces = (job.artifacts ?? []).filter((artifact) => artifact.name.toLowerCase().endsWith(".vcd"));
  return traces.find((artifact) => artifact.name.toLowerCase().includes("counterexample")) ?? traces[0] ?? null;
}
