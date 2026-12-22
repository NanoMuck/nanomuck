import { ask } from "./ask";

/** How long a run may have gone on so that stopping it needs no question. */
const SHORT_MS = 60_000;

/** "20 minutes", "2 h 5 min": what is lost with the run. */
export function lasted(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** Stopping cannot be taken back: a run that has gone on for more than a minute asks once. True when it may be stopped. */
export async function askToStop(run: { label: string; startedAt?: string | null }, now = Date.now()): Promise<boolean> {
  const age = run.startedAt ? now - Date.parse(run.startedAt) : 0;
  if (!(age >= SHORT_MS)) return true; // not started, just started, or without a time
  const answer = await ask({ title: `Stop the ${run.label}?`, message: `It has run for ${lasted(age)}. Its result is lost and it cannot go on from here.`, yes: "Stop it", no: "Keep it running", danger: "yes" });
  return answer === "yes";
}
