/** The unsaved text of the open file, kept outside the window's own state so that it outlives a fault in that window. */
export interface UnsavedText { path: string; text: string }

let copy: UnsavedText | null = null;

/** Called with every drawing of the editor's file. Saved, discarded or closed text is forgotten at once. */
export function keepUnsavedText(file: { path: string | null; content: string; dirty: boolean }): void {
  copy = file.dirty && file.path !== null ? { path: file.path, text: file.content } : null;
}
export const unsavedText = (): UnsavedText | null => copy;
