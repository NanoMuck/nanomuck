import type { Job, JobArtifact, ProjectRun } from "../types";

/** The layout a chip build recorded. A build has one final GDS; the blocks it was assembled from keep theirs in their own runs. */
export const buildLayout = (job: Pick<Job, "artifacts">): JobArtifact | undefined => job.artifacts.find(artifact => artifact.name.toLowerCase().endsWith(".gds"));

/** The database a chip build recorded for OpenROAD. */
export const buildDatabase = (job: Pick<Job, "artifacts">): JobArtifact | undefined => job.artifacts.find(artifact => artifact.name.toLowerCase().endsWith(".odb"));

/** The build that holds the chip of the project: the newest accepted one, else the newest that finished. A block, a part of a build and the try of an experiment are no chip. */
export function newestChip(runs: readonly ProjectRun[] | undefined): ProjectRun | undefined {
  const chips = (runs ?? []).filter(run => run.kind === "asic_flow" && run.status === "succeeded" && !run.partial && !run.block && !run.experiment)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return chips.find(run => run.accepted) ?? chips[0];
}

/** The output that opens when a chip build ends: its layout. A build that failed opens nothing: its reason comes to the front instead. */
export function buildOutput(job: Pick<Job, "artifacts" | "status">): JobArtifact | undefined {
  if (job.status !== "succeeded") return undefined;
  return buildLayout(job)
    ?? job.artifacts.find(artifact => artifact.name.startsWith("synthesis-") && artifact.name.endsWith(".nl.v"))
    ?? job.artifacts.find(artifact => artifact.mediaType.startsWith("image/"));
}
