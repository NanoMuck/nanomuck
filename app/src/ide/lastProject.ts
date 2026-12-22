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

const folder = (path: string) => path.replace(/[\\/]+[^\\/]*$/, "");
/** The last two folders of a project file: enough to tell two copies of one name apart. */
export const folderOf = (path: string) => folder(path).split(/[\\/]+/).filter(Boolean).slice(-2).join(path.includes("\\") ? "\\" : "/");
/** Where the window that chooses a project starts: beside the open one, else one above the last one, else where Windows likes. */
export function startFolder(open: string | null, last: string | null): string | undefined {
  const path = open ? folder(open) : last ? folder(folder(last)) : "";
  return /^[a-z]:$/i.test(path) ? `${path}\\` : path || undefined;
}
