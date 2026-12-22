import type { Job } from "../types";
import { ask } from "./ask";

/** How long a run may have gone on so that stopping it needs no question. */
const SHORT_MS = 60_000;

/** "20 minutes", "2 h 5 min": what is lost with the run. */
export function lasted(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** What still happens with a build that was told to stop, from its log: its finished steps are copied first. Null: nobody stopped it, or it has ended. */
export function stopping(job: Pick<Job, "status" | "logs"> | null | undefined): string | null {
  if (job?.status !== "running" || !job.logs.includes("[nanomuck] Cancellation requested")) return null;
  return job.logs.some(line => line.startsWith("[nanomuck] Stopping. ")) ? "The finished steps are being copied into the project. This can take some minutes." : "The build is told to end.";
}

/** Stopping cannot be taken back: a run that has gone on for more than a minute asks once. True when it may be stopped. */
export async function askToStop(run: { label: string; startedAt?: string | null }, now = Date.now()): Promise<boolean> {
  const age = run.startedAt ? now - Date.parse(run.startedAt) : 0;
  if (!(age >= SHORT_MS)) return true; // not started, just started, or without a time
  // A chip build keeps its finished steps in the project; other runs have nothing to keep.
  const after = run.label === "chip build" ? "Its finished steps are kept to look at, but it cannot go on from there: the next build starts from the beginning."
    : "Its result is lost and it cannot go on from here.";
  const answer = await ask({ title: `Stop the ${run.label}?`, message: `It has run for ${lasted(age)}. ${after}`, yes: "Stop it", no: "Keep it running", danger: "yes" });
  return answer === "yes";
}
