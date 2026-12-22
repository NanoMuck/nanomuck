import type { Job, JobArtifact } from "../types";

/** The layout a chip build recorded. A build has one final GDS; the blocks it was assembled from keep theirs in their own runs. */
export const buildLayout = (job: Pick<Job, "artifacts">): JobArtifact | undefined => job.artifacts.find(artifact => artifact.name.toLowerCase().endsWith(".gds"));

/** The output that opens when a chip build ends: its layout. A build that failed opens nothing: its reason comes to the front instead. */
export function buildOutput(job: Pick<Job, "artifacts" | "status">): JobArtifact | undefined {
  if (job.status !== "succeeded") return undefined;
  return buildLayout(job)
    ?? job.artifacts.find(artifact => artifact.name.startsWith("synthesis-") && artifact.name.endsWith(".nl.v"))
    ?? job.artifacts.find(artifact => artifact.mediaType.startsWith("image/"));
}
