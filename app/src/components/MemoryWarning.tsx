import { useRef, useState } from "react";
import { stopping } from "../ide/askToStop";
import type { Job } from "../types";
import { useClearPlace } from "./Notice";
import "./early-finding.css";

/** What the service writes into the log of a build that needs too much memory, and into those of the builds that wait for it (jobs/memory_watch.py). */
const WORDS = /^\[nanomuck\] (?:The build of (.+?) runs\. )?Memory is (short|almost used up|not known|free again): (.+)$/;

/** The last word about the memory of a running build, or for one in line about the build that runs (`build`). None while there is room, and none once the build was told to stop. */
export function memoryWarning(job: Pick<Job, "status" | "logs"> | null): { state: "short" | "almost used up" | "not known"; text: string; build?: string } | null {
  const waits = job?.status === "queued";
  if (!job || (!waits && job.status !== "running") || stopping(job)) return null;
  for (let index = job.logs.length - 1; index >= 0; index--) {
    // Others are ahead of it now: what was said before that is old.
    if (waits && job.logs[index].startsWith("[nanomuck] Waits ")) return null;
    const [, build, state, text] = WORDS.exec(job.logs[index]) ?? [];
    if (!state || waits !== Boolean(build)) continue;
    return state === "free again" ? null : { state: state as "short", text, build };
  }
  return null;
}

/** What shall go on: asked once for each build in this window, and once more when the memory is almost used up. The milder state after it is no new question. */
const goesOn = new Set<string>();

/** A running build needs more memory than Linux has. Everything gets slow then, so the question comes to the front in every view. */
export function MemoryWarning({ job, onStop }: { job: Job | null; onStop: (jobId: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [, redraw] = useState(0);
  const warning = memoryWarning(job);
  const key = `${job?.id}:${warning?.build ?? ""}:${warning?.state}`;
  const shown = job && warning && warning.state !== "not known" && !goesOn.has(key);
  useClearPlace(box);
  if (!shown) return null;
  return <div ref={box} className="toast early-finding" role="alert">
    <span><strong>The memory for {warning.build ? `the build of ${warning.build}` : "this build"} is {warning.state}.</strong> {warning.text}
      <small>{warning.build ? "Your build waits for it. Nothing is stopped by itself. To stop that build: in its project, Problems & run history, History, Cancel in its row."
        : "Nothing is stopped by itself. Stop the build: its finished steps are kept, and Linux is quick again. The next build starts from the beginning."}</small></span>
    {!warning.build && <button className="arrival-open" onClick={() => onStop(job.id)}>Stop the build</button>}
    <button className="arrival-open" onClick={() => { goesOn.add(key); if (warning.state === "almost used up") goesOn.add(key.replace(/almost used up$/, "short")); redraw(count => count + 1); }}>Let it go on</button>
  </div>;
}
