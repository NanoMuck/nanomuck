import type { Job, JobArtifact, ProjectResult } from "../types";
import { buildOutput } from "./buildOutput";
import type { StageId } from "./stages";

/** The runs whose output the Simulate stage shows, by the kind of project that is open. */
const SIMULATED: Readonly<Record<string, readonly string[]>> = { digital: ["simulation"], analog: ["analog_simulation"], layout: ["layout_verification", "post_layout_simulation", "rc_transient"] };
const ended = (result: ProjectResult) => Date.parse(result.completedAt ?? result.createdAt ?? "") || 0;

/** The run that a stage is about: the one the overview counts, so a cancelled run is passed over. Null when there is none to show. */
export function stageRun(stage: StageId, results: readonly ProjectResult[], domain: string): ProjectResult | null {
  const kinds = stage === "simulate" ? SIMULATED[domain] ?? [] : stage === "build" || stage === "review" ? ["asic_flow"] : [];
  const shown = results.filter(result => kinds.includes(result.kind) && result.job && (result.status === "succeeded" || result.status === "failed"));
  return shown.reduce<ProjectResult | null>((best, result) => !best || ended(result) > ended(best) ? result : best, null);
}

/** What a run shows first: the layout of a build, the waveform of a simulation, the drawing of a layout check. */
export function mainOutput(job: Pick<Job, "kind" | "status" | "artifacts">): JobArtifact | undefined {
  if (job.kind === "asic_flow") return buildOutput(job);
  const find = (test: (artifact: JobArtifact) => boolean) => job.artifacts.find(test);
  return find(item => /\.(vcd|fst)$/i.test(item.name) && !item.name.endsWith(".view.vcd")) ?? find(item => item.name === "waveforms.csv" || item.mediaType.includes("profile=waveform"))
    ?? find(item => item.name.toLowerCase().endsWith(".gds")) ?? find(item => item.name === "layout.png");
}

/** Whether an open output is of a run before the one that counts now; a run of an experiment or of one block is neither. */
export function isEarlierRun(job: Pick<Job, "id" | "kind" | "createdAt"> & Partial<Pick<Job, "experiment">> & { runOptions?: object | null }, results: readonly ProjectResult[]): boolean {
  if (job.experiment || (job.runOptions as { block?: string } | null | undefined)?.block) return false;
  const now = results.find(result => result.kind === job.kind);
  // One row stands for several digital checks: only a newer run of the same check makes this one earlier.
  const counts = now?.parts ? now.parts.find(part => part.mode === job.id.split("-")[0])?.job : now?.job;
  return !!counts && counts !== job.id && !!now?.createdAt && job.createdAt < now.createdAt;
}
