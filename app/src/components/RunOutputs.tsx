import type { ReactNode } from "react";
import type { Job, JobArtifact } from "../types";
import { folderWords, outputFolder, runName } from "../ide/runName";
import { orderOutputs } from "./RunOutputPanel";
import "./run-outputs.css";

export function artifactCategory(artifact: JobArtifact): string {
  if (/\.(vcd|fst)$/i.test(artifact.name) || artifact.mediaType.includes("profile=waveform")) return "Waveforms";
  if (/\.(gds|odb|def|mag)$/i.test(artifact.name) || artifact.mediaType.startsWith("image/")) return "Layouts";
  if (/\.(v|sv|spice|cir|lef)$/i.test(artifact.name)) return "Netlists";
  return "Reports";
}

/** A folder of a run with more files than this is folded: a chip build writes 15 timing reports for each case. */
const LOOSE = 3;
/** CACE writes three files for each case, with the same names every time: all cases of a value are one fold. */
const foldOf = (folder: string) => folder.replace(/(\/parameters\/[^/]+)\/run_\d+$/, "$1/run_*");
const stepOf = (folder: string) => Number.parseInt(folder, 10) || 0;

/** The files a run wrote, for every list of them: the results first, then the large folders, each folded and named by its timing
 * case, the latest step first. Every button also names its folder, so that no two read alike. `open` shows all folders open. */
export function RunOutputs({ job, artifacts = job.artifacts, open = false, onOpen, beside }: {
  job: Job; /** The files to show, when not all of the run. */ artifacts?: JobArtifact[]; open?: boolean;
  onOpen: (artifact: JobArtifact) => void; /** A second button of a file. */ beside?: (artifact: JobArtifact) => ReactNode;
}) {
  const folders = new Map<string, JobArtifact[]>();
  for (const artifact of artifacts) { const folder = foldOf(outputFolder(artifact.path)); folders.set(folder, [...(folders.get(folder) ?? []), artifact]); }
  const large = [...folders].filter(([folder, found]) => folder && !/^final(\/|$)/.test(folder) && found.length > LOOSE)
    .sort(([a], [b]) => stepOf(b) - stepOf(a) || a.localeCompare(b));
  const inside = new Set(large.flatMap(([, found]) => found)), loose = orderOutputs(artifacts.filter(artifact => !inside.has(artifact)));
  const row = (artifact: JobArtifact, folded: boolean) => {
    const folder = outputFolder(artifact.path), said = !folded && folderWords(folder);
    return <article key={artifact.path}>
      <button onClick={() => onOpen(artifact)} title={`${artifact.path}\n${runName(job)}\nInternal run ID: ${job.id}`}><strong>{artifact.name}</strong>
        {said && <small>{said}</small>}{folder && <small className={folded && foldOf(folder) === folder ? "ui-sr-only" : undefined}>{folder}</small>}{!folded && <small>{artifactCategory(artifact)}</small>}</button>
      {beside?.(artifact)}
    </article>;
  };
  return <>
    {loose.length > 0 && <div className="result-library-list">{loose.map(artifact => row(artifact, false))}</div>}
    {large.map(([folder, found]) => { const said = folder.endsWith("/run_*") ? "Files of the single cases" : folderWords(folder); return <details className="run-case" key={folder} open={open}>
      <summary><strong>{said ?? folder}</strong><small>{said && `${folder} · `}{found.length} files</small></summary>
      <div className="result-library-list">{found.map(artifact => row(artifact, true))}</div>
    </details>; })}
  </>;
}
