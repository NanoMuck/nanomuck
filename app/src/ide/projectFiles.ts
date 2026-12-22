import { useCallback, useEffect, useRef, useState } from "react";
import { whenWritten } from "../api/written";
import type { ProjectFile } from "../types";

/** While a terminal or a drawing tool is open, files can appear at any time: the folder is looked at this often. */
export const LOOK_MS = 3000;
/** A folder that answers slowly is asked less and less often, but never less often than this. */
export const LONGEST_MS = 30_000;
const SLOW_MS = 500, SETTLE_MS = 300;

/** The same files in the same order: nothing has to be drawn again. */
export const sameFiles = (a: readonly ProjectFile[], b: readonly ProjectFile[]) =>
  a.length === b.length && a.every((file, i) => file.path === b[i]!.path && file.kind === b[i]!.kind);

/**
 * Keeps the list of the project's files current. It looks when the window comes to the front, after everything that this window writes, after
 * `changed` changes (a run ended), and every few seconds while `busy` and the window can be seen. Never two looks at once.
 * `look` answers when a look is done that began after the call. `problem`: two looks in a row failed, so the shown list may be old.
 */
export function useProjectFiles({ root, busy, changed, read, onFiles, onLook }: {
  root: string | null; busy: boolean; changed?: unknown; read: (root: string) => Promise<ProjectFile[]>;
  onFiles: (next: (now: ProjectFile[]) => ProjectFile[]) => void; /** The open file may be newer on the disk as well. */ onLook?: (root: string) => void;
}): { look: () => Promise<void>; problem: boolean } {
  const [problem, setProblem] = useState(false);
  const props = useRef({ root, read, onFiles, onLook }); props.current = { root, read, onFiles, onLook };
  const state = useRef({ running: null as Promise<void> | null, next: null as Promise<void> | null, failed: 0, took: 0 }).current;
  const once = useCallback(() => {
    const { root: asked, read: ask } = props.current;
    if (!asked) return Promise.resolve();
    const started = Date.now();
    state.running = (async () => {
      try {
        const files = await ask(asked);
        if (props.current.root !== asked) return;
        state.failed = 0;
        setProblem(false);
        props.current.onFiles(now => sameFiles(now, files) ? now : files);
      } catch { if (props.current.root === asked && ++state.failed >= 2) setProblem(true); } finally { state.took = Date.now() - started; state.running = null; }
    })();
    return state.running;
  }, [state]);
  /** A look that runs already may have read the folder before the change that this one is about: it is followed by one more. */
  const look = useCallback(() => state.running ? state.next ??= state.running.then(() => { state.next = null; return once(); }) : once(), [state, once]);

  useEffect(() => { state.failed = 0; setProblem(false); }, [root, state]);
  useEffect(() => { if (changed) void look(); }, [changed, look]);
  useEffect(() => {
    if (!root) return;
    const front = () => { if (document.visibilityState === "visible") { void look(); props.current.onLook?.(root); } };
    let timer: number | undefined;
    const quiet = whenWritten(() => { window.clearTimeout(timer); timer = window.setTimeout(() => void look(), SETTLE_MS); });
    window.addEventListener("focus", front);
    document.addEventListener("visibilitychange", front);
    return () => { quiet(); window.clearTimeout(timer); window.removeEventListener("focus", front); document.removeEventListener("visibilitychange", front); };
  }, [root, look]);
  useEffect(() => {
    if (!root || !busy) return;
    let pause = LOOK_MS, gone = false, timer: number;
    const wait = () => { timer = window.setTimeout(() => void again(), pause); };
    const again = async () => {
      if (document.visibilityState === "visible") {
        await look();
        if (gone) return;
        pause = state.took > SLOW_MS ? Math.min(pause * 2, LONGEST_MS) : LOOK_MS;
        props.current.onLook?.(root);
      }
      wait();
    };
    wait();
    return () => { gone = true; window.clearTimeout(timer); };
  }, [root, busy, look, state]);
  return { look, problem };
}

/** Some programs save a file by deleting it and writing it anew: it must be away this long to count as gone. */
export const GONE_MS = 1500;

/** The path of the open file once it is no longer in the folder: it was in the list while it was open, left it, and cannot be read either. */
export function useGone({ root, path, files, read }: { root: string | null; path: string | null; files: readonly ProjectFile[]; read: (root: string, path: string) => Promise<unknown> }): string | null {
  const [gone, setGone] = useState<string | null>(null);
  const seen = useRef<string | null>(null), ask = useRef(read); ask.current = read;
  const key = root !== null && path !== null ? `${root}\n${path}` : null;
  const there = path !== null && files.some(file => file.path === path);
  useEffect(() => {
    if (there) seen.current = key;
    if (there || key === null || seen.current !== key) { setGone(null); return; }
    let live = true;
    const timer = window.setTimeout(() => void ask.current(root!, path!).then(() => undefined, () => { if (live) setGone(path); }), GONE_MS);
    return () => { live = false; window.clearTimeout(timer); };
  }, [there, key, root, path]);
  return gone === path ? gone : null;
}
