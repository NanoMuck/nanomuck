import { inDesktopApp } from "./desktop";

/** The project file that the window was started with, or that a second start handed over (a double click in Windows), once; null when there is none. */
export async function takeOpenedProject(): Promise<string | null> {
  if (!inDesktopApp()) return null;
  try { const { invoke } = await import("@tauri-apps/api/core"); return await invoke<string | null>("project_to_open"); } catch { return null; }
}

/** Calls `open` each time a second start hands a project over; the file is then there to take. Returns the end of the listening. */
export function watchOpenedProject(open: () => void): () => void {
  if (!inDesktopApp()) return () => undefined;
  let ended = false, off: (() => void) | undefined;
  void import("@tauri-apps/api/event").then(({ listen }) => listen("nanomuck://open-project", open)).then(stop => { if (ended) stop(); else off = stop; }).catch(() => undefined);
  return () => { ended = true; off?.(); };
}

/** The same file for Windows: capitals and the kind of slash do not matter. */
export const sameFile = (a: string, b: string): boolean => { const plain = (path: string) => path.replace(/[\\/]+/g, "/").toLowerCase(); return plain(a) === plain(b); };
