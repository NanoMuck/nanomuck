import { inDesktopApp } from "./desktop";

/** A file that an export of the window has put on the disk, as the desktop program saw it. */
export interface SavedFile { number: number; name: string; folder: string; ok: boolean }

/**
 * Tells of each file that is saved. The desktop program says it in a plain box of its own until this page has said that it does it itself,
 * so an export is never silent. In a browser the browser says it.
 */
export function watchSavedFiles(tell: (saved: SavedFile) => void): () => void {
  if (!inDesktopApp()) return () => undefined;
  let ended = false, off: (() => void) | undefined;
  void (async () => {
    const [{ listen }, { invoke }] = await Promise.all([import("@tauri-apps/api/event"), import("@tauri-apps/api/core")]);
    const stop = await listen<SavedFile>("nanomuck://saved", event => tell(event.payload));
    if (ended) { stop(); return; }
    off = stop;
    await invoke("page_tells_saved");
  })().catch(() => undefined);
  return () => { ended = true; off?.(); };
}

/** Marks the saved file in the Explorer of Windows. */
export async function showSaved(number: number): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("show_saved", { number });
}
