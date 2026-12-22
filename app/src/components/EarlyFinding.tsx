import { useRef, useState } from "react";
import type { Problem } from "../types";
import { useClearPlace } from "./Notice";
import "./early-finding.css";

/** The builds that shall go on: asked once for each build in this window. */
const goesOn = new Set<string>();

type Run = { id: string; status: string; /** It was told to stop and has not ended yet. */ stopping?: boolean };

/** What a running build has failed already, or a stopped one had, in short words: the row in Problems has the corner and the slack. Null when nothing is known. */
export function failedAlready(problems: readonly Problem[], run: Run | null | undefined): string | null {
  const found = run?.status === "running" || run?.status === "cancelled" ? problems.filter(problem => problem.id.startsWith(`early-${run.id}-`)) : [];
  return found.map(problem => problem.message.replace(/ \(Worst [^)]*\)/, "").replace(/ The build goes on .*$/, "")).join(" ") || null;
}

/**
 * A build that still runs has failed a check already (the rows "early-…" of the overview). It can take an hour to its end, so the
 * person decides: stop it, or let the other checks finish.
 */
export function EarlyFinding({ problems, job, runs = job ? [job] : [], onStop }: { problems: readonly Problem[]; job?: Run | null; runs?: readonly Run[]; onStop: (jobId: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [, redraw] = useState(0);
  const build = runs.find(run => run.status === "running" && !run.stopping && !goesOn.has(run.id) && failedAlready(problems, run));
  useClearPlace(box);
  if (!build) return null;
  return <div ref={box} className="toast early-finding" role="alert">
    <span><strong>This build cannot pass any more.</strong> {failedAlready(problems, build)}
      <small>Go on: the other checks still run, and you see all faults at the end. Stop now: the finished steps are kept, but this build gives no verdict.</small></span>
    <button className="arrival-open" onClick={() => onStop(build.id)}>Stop now</button>
    <button className="arrival-open" onClick={() => { goesOn.add(build.id); redraw(count => count + 1); }}>Go on</button>
  </div>;
}
