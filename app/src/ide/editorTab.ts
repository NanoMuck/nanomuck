/**
 * The title of the editor's dock tab: the open file's name, and a dot while the file has unsaved changes. The dot is what the
 * row of editor tabs showed before the dock tab became the only tab of the file; the title bar's dot and Save's enabled state
 * say the same thing.
 */
export const DIRTY_MARK = "•";

export function editorTabTitle(path: string, dirty: boolean): string {
  const name = path.split("/").at(-1) ?? "Design";
  return dirty ? `${name} ${DIRTY_MARK}` : name;
}
