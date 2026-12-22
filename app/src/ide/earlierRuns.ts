/** What the workbench never does with the files of a run that came with a copied or moved folder (its stand-in job
 * carries `recordedIn`; see components/EarlierRuns.tsx). */
import type { OutputTarget } from "../components/OutputViewer";
import type { Job, JobArtifact } from "../types";

/** The netlist "Latest gate schematic" takes from what is already open: the shown build's, else an open output's. An
 * earlier run's netlist came with the folder and is never taken for this project's latest. */
export function openNetlist(build: Pick<Job, "artifacts"> | null | undefined, tabs: OutputTarget[]): JobArtifact | undefined {
  const netlist = (artifact: JobArtifact) => artifact.name.endsWith(".nl.v");
  return build?.artifacts.find(netlist) ?? tabs.find(({ job, artifact }) => !job.recordedIn && netlist(artifact))?.artifact;
}

/** The viewers' way to a native tool: none for an earlier run's files. */
export const nativeOpener = <T,>(target: OutputTarget, open: T): T | undefined => target.job.recordedIn ? undefined : open;
