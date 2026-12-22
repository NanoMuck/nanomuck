import { sameFolder } from "./runningWork";

/** The project this window opens again after a reload or a restart. */
const LAST_PROJECT = "nanomuck.lastProject";
export const rememberedProject = (): string | null => { try { return localStorage.getItem(LAST_PROJECT); } catch { return null; } };
export const rememberProject = (path: string | null) => { try { if (path) localStorage.setItem(LAST_PROJECT, path); else localStorage.removeItem(LAST_PROJECT); } catch { /* storage unavailable */ } };

/** The projects that were on the screen, newest first. The list names folders of this PC: it stays in this window's storage and goes into no report, ZIP or run. */
const RECENT_PROJECTS = "nanomuck.recentProjects";
const KEPT = 8;
export interface RecentProject { path: string; name: string; /** When it was opened. */ at?: string }
export function recentProjects(): RecentProject[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_PROJECTS) ?? "[]");
    return (Array.isArray(saved) ? saved : []).flatMap(item => {
      const { path, name, at } = (item ?? {}) as Record<string, unknown>;
      return typeof path === "string" && path && typeof name === "string" && name ? [{ path, name, ...(typeof at === "string" ? { at } : {}) }] : [];
    }).slice(0, KEPT);
  } catch { return []; }
}
const keep = (list: RecentProject[]) => { try { localStorage.setItem(RECENT_PROJECTS, JSON.stringify(list.slice(0, KEPT))); } catch { /* storage unavailable */ } return list.slice(0, KEPT); };
/** One project counts once, however its path is written. */
export const noteRecent = (path: string, name: string, at = new Date().toISOString()) => keep([{ path, name, at }, ...recentProjects().filter(item => !sameFolder(item.path, path))]);
export const forgetRecent = (path: string) => keep(recentProjects().filter(item => !sameFolder(item.path, path)));

/** The file that was on the screen in each of these projects, and the line in it, newest first. Never its text. */
const LAST_FILES = "nanomuck.lastFiles";
export interface LastFile { file: string; line?: number }
function lastFiles(): (LastFile & { project: string })[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LAST_FILES) ?? "[]");
    return (Array.isArray(saved) ? saved : []).flatMap(item => {
      const { project, file, line } = (item ?? {}) as Record<string, unknown>;
      return typeof project === "string" && project && typeof file === "string" && file ? [{ project, file, ...(Number.isInteger(line) && (line as number) > 0 ? { line: line as number } : {}) }] : [];
    }).slice(0, KEPT);
  } catch { return []; }
}
export function lastFile(project: string): LastFile | null {
  const found = lastFiles().find(item => sameFolder(item.project, project));
  return found ? { file: found.file, ...(found.line ? { line: found.line } : {}) } : null;
}
export const forgetFile = (project: string) => { try { localStorage.setItem(LAST_FILES, JSON.stringify(lastFiles().filter(item => !sameFolder(item.project, project)))); } catch { /* storage unavailable */ } };
/** Without a line, the one that is known for this file stays. */
export function noteFile(project: string, file: string, line?: number) {
  const before = lastFile(project), at = line ?? (before?.file === file ? before.line : undefined);
  try { localStorage.setItem(LAST_FILES, JSON.stringify([{ project, file, ...(at ? { line: at } : {}) }, ...lastFiles().filter(item => !sameFolder(item.project, project))].slice(0, KEPT))); } catch { /* storage unavailable */ }
}

const folder = (path: string) => path.replace(/[\\/]+[^\\/]*$/, "");
/** The last two folders of a project file: enough to tell two copies of one name apart. */
export const folderOf = (path: string) => folder(path).split(/[\\/]+/).filter(Boolean).slice(-2).join(path.includes("\\") ? "\\" : "/");
/** Where the window that chooses a project starts: beside the open one, else one above the last one, else where Windows likes. */
export function startFolder(open: string | null, last: string | null): string | undefined {
  const path = open ? folder(open) : last ? folder(folder(last)) : "";
  return /^[a-z]:$/i.test(path) ? `${path}\\` : path || undefined;
}
