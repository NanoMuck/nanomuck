import { useEffect, useState } from "react";
import { isRun, sameFolder, type RunningWork } from "../ide/runningWork";
import { runLines } from "../ide/closing";

/** What runs now, in the bottom line: in the open project the way to its runs, in another project (or with none open) its name and the way back to it. */
export function RunningStatus({ work, root, onRuns, onProject }: { work: readonly RunningWork[]; /** The folder of the open project. */ root: string | null; onRuns: () => void; onProject: (path: string) => void }) {
  const [now, setNow] = useState(() => Date.now());
  const runs = work.filter(isRun), here = runs.find(run => sameFolder(run.projectRoot, root)), first = here ?? runs[0], many = runs.length > 0;
  useEffect(() => { if (!many) return; setNow(Date.now()); const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, [many]);
  if (!first) return null;
  const lines = runLines(runs, now), others = runs.length - 1;
  const text = `● ${here ? "running" : runLines([first], now)[0]}${others > 0 ? ` and ${others} more` : ""}`;
  const path = first.descriptorPath;
  if (!here && !path) return <span className="status-running" title={lines.join("\n")}>{text}</span>;
  return <button className="status-running" title={`${lines.join("\n")}\n${here ? "Show the runs" : "Open that project"}`} aria-label={lines.join(". ")} onClick={() => here ? onRuns() : onProject(path!)}>{text}</button>;
}
