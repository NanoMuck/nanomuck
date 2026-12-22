/** What Alt+Tab, the task bar and a browser tab show: the project, and a dot in front while something is not saved. */
export const windowTitle = (project: string | null, unsaved: boolean): string => project ? `${unsaved ? "● " : ""}${project} - NanoMuck` : "NanoMuck";
