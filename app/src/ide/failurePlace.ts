import type { Job } from "../types";

/** Where "Open failing check" leads: to the settings that hold the cause, to the line the tool named, to the card of the run in Run output, or to what the run said. */
export type FailurePlace = { kind: "box" } | { kind: "settings"; section: string } | { kind: "source"; file: string; line: number } | { kind: "locations" } | { kind: "log" };

/** The run knows its cause itself; the place found for the Problems list comes second. There is always an answer. */
export function failurePlace(job: Pick<Job, "errorDetails" | "kind"> & Partial<Pick<Job, "status">>, problem?: { file?: string | null; line?: number | null; action?: string | null }): FailurePlace {
  // The card says the reason, names the signals that there are and has the button to the settings or the line.
  if (job.kind === "analog_simulation") return { kind: "box" };
  // The simulator ended well and the test printed that it failed. The waveform is open already and has no mark: the card says the line.
  if (job.kind === "simulation" && job.status === "succeeded") return { kind: "box" };
  const details = job.errorDetails;
  if (details?.action?.startsWith("settings.")) return { kind: "settings", section: details.action.slice("settings.".length) };
  if (details?.file && (!details.action || details.action === "open.file")) return { kind: "source", file: details.file, line: details.line ?? 1 };
  if (problem?.action === "drc.locations") return { kind: "locations" };
  return problem?.file ? { kind: "source", file: problem.file, line: problem.line ?? 1 } : { kind: "log" };
}
