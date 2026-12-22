import { useEffect, useRef, useState } from "react";
import { daemonUpdates } from "../api/updatesClient";
import type { ConnectionState } from "../types";
import type { Activity, ActivityReason } from "./updates";

/** Something that runs in the service now, in any project. */
export type RunningWork = ActivityReason;

/** A build or a simulation, whatever started it. */
export const isRun = (work: RunningWork) => work.kind === "job" || work.kind === "pipeline";
/** Something that changes the tools or the Linux part: closing in the middle leaves it half done. */
export const isInstall = (work: RunningWork) => work.kind === "toolchain_install" || work.kind === "runtime_setup";
export const isTool = (work: RunningWork) => work.kind === "native_tool";

/** One folder, however it is written: slashes, a slash at the end and, for a Windows path, capital letters do not count. */
export function sameFolder(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const plain = (path: string) => { const one = path.replace(/\\/g, "/").replace(/(?<=.)\/+$/, ""); return /^([a-z]:|\/\/)/i.test(one) ? one.toLowerCase() : one; };
  return plain(a) === plain(b);
}

/** One line for one thing: the build inside a pipeline run and the runs of an experiment are not listed again. */
export function wholeWork(reasons: readonly RunningWork[]): RunningWork[] {
  const parts = new Set(reasons.flatMap(item => item.includes ?? []));
  return reasons.filter(item => !parts.has(item.id));
}

/** An answer to a burst of messages waits this long: a run that ends sends several at once. */
const SETTLE_MS = 300;

/**
 * What runs in the service now, in any project. Asked when the window is connected and shortly after `changed` changes; there is no timer
 * and no question per log line. An answer that failed or cannot be read keeps the last list: "nothing runs" is only said when it is known.
 */
export function useRunningWork(connection: ConnectionState, changed: unknown, ask: () => Promise<Activity | null> = daemonUpdates.getActivity): RunningWork[] {
  const [work, setWork] = useState<RunningWork[]>([]);
  const asking = useRef(ask); asking.current = ask;
  const first = useRef(true);
  useEffect(() => {
    if (connection !== "connected") { first.current = true; return; }
    let gone = false;
    const timer = window.setTimeout(() => {
      asking.current().then(answer => { if (!gone && answer) setWork(old => { const next = wholeWork(answer.reasons); return JSON.stringify(next) === JSON.stringify(old) ? old : next; }); }).catch(() => undefined);
    }, first.current ? 0 : SETTLE_MS);
    first.current = false;
    return () => { gone = true; window.clearTimeout(timer); };
  }, [connection, changed]);
  return work;
}
