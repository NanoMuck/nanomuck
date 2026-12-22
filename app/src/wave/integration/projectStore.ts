/** The project's `waveform-views/` folder through the project file API (docs/WAVEFORM_V2.md PER-01). */
import { api } from "../../api/client";
import type { Job, JobArtifact } from "../../types";
import { viewKey } from "../state/persist";
import type { AnalogCompanion } from "../ui/analog";
import type { OverlayCandidate } from "../ui/analog/overlay/runs";
import type { ViewFileStore } from "./persistence";

/**
 * The view key of a run's output (PER-01): the path inside the run's folder, never the job id, so a re-run finds the same
 * view; a post-layout run keeps a view of its own although its files have the same names, and so does each testbench (two
 * benches may write the same `$dumpfile`). A run recorded without its testbench keeps the key without it.
 */
export function runViewKey(job: Pick<Job, "id" | "runId" | "kind" | "benchId">, path: string): string {
  return viewKey(runViewPath(job, path), job.kind === "post_layout_simulation" ? "postlayout" : null, job.benchId);
}

/** The path of an artifact inside its run's folder. An earlier run is viewed under another id than its folder's name. */
export function runViewPath(job: Pick<Job, "id" | "runId">, path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  const at = parts.indexOf(job.runId ?? job.id);
  return at >= 0 ? parts.slice(at + 1).join("/") : parts.join("/");
}

const folder = (path: string): string => path.replace(/\\/g, "/").replace(/[^/]*$/, "");

/**
 * What an analog result of a run brings to its document: `phase.csv` beside it (AXS-05), the other waveform files of the
 * run as overlay candidates (AXS-09, keyed by their path in the run so a saved overlay is found after a re-run), and the
 * view key: the path in the run with the run's analysis kind, or else the kind of the x column (PER-01).
 */
export function analogRunProps(job: Pick<Job, "id" | "runId" | "kind" | "artifacts" | "benchId">, path: string) {
  const artifacts = job.artifacts ?? [];
  const source = (file: { path: string; name: string }) => ({ url: api.artifactUrl(job.id, file.path), name: file.name, key: runViewPath(job, file.path) });
  const phaseOf = (of: string) => artifacts.find((a) => a.name === "phase.csv" && a.path !== of && folder(a.path) === folder(of));
  const phase = phaseOf(path);
  const companions: AnalogCompanion[] = phase ? [{ name: phase.name, src: source(phase) }] : [];
  const waveform = (a: JobArtifact) => a.name.toLowerCase().endsWith(".csv") && a.name !== "phase.csv"
    && (a.mediaType.includes("profile=waveform") || a.name === "waveforms.csv" || /(^|\/)pvt\//.test(a.path.replace(/\\/g, "/")));
  const overlayCandidates: OverlayCandidate[] = artifacts.filter((a) => a.path !== path && waveform(a)).map((a) => {
    const other = phaseOf(a.path);
    return { label: runViewPath(job, a.path), src: source(a), ...(other ? { phase: source(other) } : {}) };
  });
  const analysis = job.kind === "post_layout_simulation" ? "postlayout" : job.kind === "monte_carlo" ? "mc" : "auto";
  return { viewPath: runViewPath(job, path), analysis, companions, overlayCandidates, ...(job.benchId ? { bench: job.benchId } : {}) };
}

export function projectViewStore(root: string): ViewFileStore {
  return {
    // A view that was never saved is answered without content and without an error status (no console error on the first
    // open of a trace); the viewer treats any read failure as "no saved view".
    read: async (path) => {
      const text = await api.readFile(root, path);
      if (text === "") throw new Error("No saved view");
      return text;
    },
    write: (path, text) => api.writeFile(root, path, text),
  };
}
