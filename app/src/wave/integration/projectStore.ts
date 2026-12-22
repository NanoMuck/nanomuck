/** The project's `waveform-views/` folder through the project file API (docs/WAVEFORM_V2.md PER-01). */
import { api } from "../../api/client";
import { whenTitle } from "../../ide/dates";
import { runAnalysis, runChoices, runWhat } from "../../ide/runName";
import { sameFolder } from "../../ide/runningWork";
import type { Job, JobArtifact } from "../../types";
import { cornerLabel } from "../model/analog";
import { viewKey } from "../state/persist";
import type { AnalogCompanion } from "../ui/analog";
import { cornerOf, type OverlayCandidate } from "../ui/analog/overlay/runs";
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

type AnalogRun = Pick<Job, "id" | "runId" | "kind" | "artifacts" | "benchId"> & Partial<Pick<Job, "runOptions" | "projectRoot" | "createdAt">>;
/** The waveform files of a run, without the phase files that belong to them. */
const filesOf = (job: Pick<AnalogRun, "artifacts">): JobArtifact[] => (job.artifacts ?? []).filter((a) => a.name.toLowerCase().endsWith(".csv") && a.name !== "phase.csv"
  && (a.mediaType.includes("profile=waveform") || a.name === "waveforms.csv" || /(^|\/)pvt\//.test(a.path.replace(/\\/g, "/"))));
const phaseOf = (job: AnalogRun, of: string) => job.artifacts?.find((a) => a.name === "phase.csv" && a.path !== of && folder(a.path) === folder(of));
const sourceOf = (job: AnalogRun, file: JobArtifact, before = "") => ({ url: api.artifactUrl(job.id, file.path), name: file.name, key: before + runViewPath(job, file.path) });
function candidate(job: AnalogRun, file: JobArtifact, label: string, before = ""): OverlayCandidate {
  const phase = phaseOf(job, file.path);
  return { label, src: sourceOf(job, file, before), ...(phase ? { phase: sourceOf(job, phase, before) } : {}) };
}

/** The simulations of a drawing. With those of the circuit they are the two sides of one comparison. */
const DRAWN: Readonly<Record<string, string | undefined>> = { post_layout_simulation: "Drawing with wire capacitance", rc_transient: "Drawing with wire resistance and capacitance" };
const sideOf = (run: AnalogRun): "circuit" | "drawing" | null => (DRAWN[run.kind] ? "drawing" : run.kind === "analog_simulation" ? "circuit" : null);
/** A drawing is simulated over time only; its record does not say so. */
const analysisOf = (run: AnalogRun): string | null => (DRAWN[run.kind] ? "transient" : runAnalysis(run));
const cornerRun = (run: AnalogRun): string | null => run.runOptions?.corner ?? null;

/** A run whose kind of analysis is not recorded can be any but AC, which its phase file tells. */
const sameAnalysis = (a: string | null, b: string | null): boolean => a === b || (a === null && b !== "ac") || (b === null && a !== "ac");

/**
 * What an analog result of a run brings to its document: `phase.csv` beside it (AXS-05), the other waveform files of the
 * run as overlay candidates (AXS-09, keyed by their path in the run so a saved overlay is found after a re-run), then those
 * of the finished runs of the same analysis among `others` (`run:<job id>/<path in the run>`), newest first, the name of this
 * run beside them, and the view key: the path in the run with the run's analysis kind, or else the kind of the x column
 * (PER-01). A circuit and its drawing are offered to each other; the newest run of the other side, first
 * one of the same recorded corner, is the `counterpart`.
 */
export function analogRunProps(job: AnalogRun, path: string, others: readonly Job[] = []) {
  const earlier = others.filter((run) => run.id !== job.id && run.id !== job.runId && run.status === "succeeded" && (run.kind === job.kind || (sideOf(run) !== null && sideOf(job) !== null))
    && sameFolder(run.projectRoot, job.projectRoot) && sameAnalysis(analysisOf(run), analysisOf(job)) && filesOf(run).length > 0)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const across = earlier.filter((run) => sideOf(run) !== sideOf(job));
  const facing = across.find((run) => cornerRun(run) !== null && cornerRun(run) === cornerRun(job)) ?? across[0];
  // `runWhat` begins with the kind of the run; the words of a drawing stand in its place.
  const what = (run: AnalogRun) => (DRAWN[run.kind] ? [DRAWN[run.kind], ...runWhat(run).split(", ").slice(1)].join(", ") : `${facing ? "Circuit: " : ""}${runWhat(run)}`);
  const [own, ...names] = runChoices<AnalogRun>([job, ...earlier], (run) => `${what(run)}, ${whenTitle(run.createdAt) ?? run.runId ?? run.id}`, () => "");
  /** The name of one file of a run: a run of several says which. */
  const named = (run: AnalogRun, name: string, file: Pick<JobArtifact, "name" | "path">): string => {
    const corner = cornerOf(file.name);
    return filesOf(run).length > 1 ? `${name}, ${corner ? cornerLabel(corner) : runViewPath(run, file.path)}` : name;
  };
  const overlayCandidates: OverlayCandidate[] = [
    ...filesOf(job).filter((file) => file.path !== path).map((file) => candidate(job, file, runViewPath(job, file.path))),
    ...earlier.flatMap((run, i) => {
      const files = filesOf(run), main = run === facing ? files.find((file) => file.name === "waveforms.csv") ?? files[0] : undefined;
      return files.map((file): OverlayCandidate => ({ ...candidate(run, file, named(run, names[i]!, file), `run:${run.id}/`), other: true, ...(file === main ? { counterpart: true } : {}) }));
    }),
  ];
  const phase = phaseOf(job, path);
  const companions: AnalogCompanion[] = phase ? [{ name: phase.name, src: sourceOf(job, phase) }] : [];
  const analysis = job.kind === "post_layout_simulation" ? "postlayout" : job.kind === "monte_carlo" ? "mc" : "auto";
  const runName = named(job, own!, { name: path.split(/[\\/]/).at(-1)!, path });
  return { viewPath: runViewPath(job, path), runName, analysis, companions, overlayCandidates, ...(job.benchId ? { bench: job.benchId } : {}) };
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
