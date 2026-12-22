/** The words and rules the share tab and the import dialog have in common. No React and no network here. */
import { projectNameProblem } from "./projectName";
import { plainText } from "./projectTrust";
import type { ReadinessReport } from "./readiness";

/** One file of a project as the service lists it for sharing (daemon/nanomuckd/declared_files.py). */
export interface SharedFile {
  path: string;
  /** What the project needs it for; empty for a file the project does not name. */
  why: string;
  state: "present" | "missing" | "not-shareable";
  /** Why a ZIP may not hold it. */
  reason: string | null;
}
/** `files`: what the project needs, as far as the service can tell. `others`: the rest of its folder. Neither says that a ZIP is complete. */
export interface ShareList { files: SharedFile[]; others: SharedFile[] }

/** A project opens and builds without these two. */
export const canDoWithout = (file: SharedFile): boolean => file.why === "guide" || file.why === "tool versions";

/** A ZIP without the project file cannot be opened, so that one is always ticked. */
export const alwaysSent = (file: SharedFile): boolean => file.why === "project file";

/** What the service puts into one ZIP at most (design_suite.py). */
export const MOST_FILES = 2000;

/** What the share tab shows, kept while another tab of the Design suite is open. `refused`: why the last press made no ZIP. */
export interface Sharing { list: ShareList | null; selected: string[]; made: { path: string; sha256: string } | null; refused?: string | null }
export const NOTHING_SHARED: Sharing = { list: null, selected: [], made: null };

/** File names for a sentence: at most twelve, as plain text (they can come from somebody else's project). */
export function nameList(names: string[]): string {
  const shown = names.slice(0, 12).map(name => plainText(name, 80)).join(", ");
  return names.length > 12 ? `${shown} and ${names.length - 12} more` : shown;
}

/** A path as it was pasted: "Copy as path" of the Windows Explorer puts quotes around it. */
export function cleanPath(text: string): string {
  return text.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
}

/** A folder name for the project in a ZIP: the ZIP's name without what the export and a browser added to it. Empty when nothing usable is left. */
export function folderNameFor(archive: string): string {
  const file = cleanPath(archive).split(/[\\/]/).at(-1) ?? "";
  const name = file.replace(/\.zip$/i, "").replace(/ \(\d+\)$/, "").replace(/-[0-9a-f]{12}$/, "")
    .replace(/[^A-Za-z0-9 _.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 60).replace(/[ .]+$/, "");
  return projectNameProblem(name) ? "" : name;
}

/** Whether the report the window has already says that nothing can run yet, because the Linux runtime or its tools are not set up. */
export function linuxToolsMissing(report: Pick<ReadinessReport, "components"> | null): boolean {
  return Boolean(report?.components.some(part => (part.id === "runtime" || part.id === "tools") && (part.state === "blocked" || part.state === "working")));
}
