import type { JobStatus, ProjectOverview } from "../types";

/** The overview as it was read, without a run "running" that has ended since. Reading it again takes half a minute for a whole chip. */
export function withEnded(read: ProjectOverview, ended: Readonly<Record<string, JobStatus>>): ProjectOverview {
  const late = (item: { id: string; status: string }) => ended[item.id] !== undefined && (item.status === "queued" || item.status === "running");
  return read.runs?.some(late) ? { ...read, runs: read.runs.map(item => late(item) ? { ...item, status: ended[item.id]! } : item) } : read;
}
