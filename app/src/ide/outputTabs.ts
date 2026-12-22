import type { Job, JobArtifact } from "../types";
import { formatWhen, toMoment } from "./dates";
import { outputFolder } from "./runName";

type Tab = { job: Pick<Job, "id" | "createdAt"> & Partial<Pick<Job, "runName" | "recordedIn">> & { runId?: string | null }; artifact: Pick<JobArtifact, "name" | "path"> };

/** What the tabs with results say: the file and when its run was ("wave.vcd · 14:02", on another day "wave.vcd · 20 Dec 14:02"), and the run in the
 * tooltip. Two that would read alike show the seconds, two files of one run their folder. */
export function outputTitles(tabs: readonly Tab[], now: Date = new Date()): { title: string; hint: string }[] {
  const today = formatWhen(now).split(" ").slice(0, 2).join(" ");
  const clock = (tab: Tab, seconds = false) => {
    const when = formatWhen(tab.job.createdAt), at = toMoment(tab.job.createdAt);
    if (!when || !at) return "";
    const short = when.startsWith(`${today} `) && at.getFullYear() === now.getFullYear() ? when.slice(today.length + 1) : when;
    return ` · ${short}${seconds ? `:${String(at.getSeconds()).padStart(2, "0")}` : ""}`;
  };
  const texts = tabs.map(tab => `${tab.artifact.name}${clock(tab)}`);
  return tabs.map((tab, i) => {
    const alike = tabs.filter((_, k) => k !== i && texts[k] === texts[i]);
    const folder = alike.some(other => other.job.id === tab.job.id) ? outputFolder(tab.artifact.path).split("/").at(-1) : "";
    const title = `${tab.artifact.name}${clock(tab, alike.some(other => other.job.id !== tab.job.id))}${folder ? ` · ${folder}` : ""}`;
    return { title, hint: `${title}\n${[tab.job.runName, tab.job.recordedIn ? tab.job.runId : tab.job.id].filter(Boolean).join("\n")}` };
  });
}
