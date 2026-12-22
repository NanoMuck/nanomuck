import type { ProjectFile } from "../types";

/** Folders that the list of the project's files leaves out (list_files in daemon/nanomuckd/projects/service.py): of a name in one, nobody can say whether it is there. */
export const UNSEEN = new Set([".git", ".wafersmith", ".siliconbench", "node_modules", "target", "__pycache__"]);

/** How many letters differ. */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) row = row.reduce<number[]>((next, above, j) => [...next, j === 0 ? i : Math.min(above + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))], []);
  return row[b.length];
}

const spelled = (path: string) => path.replaceAll("\\", "/");
/** Endings that a person mixes up, because the tools take each of them. */
const FAMILIES = [["v", "sv"], ["vh", "svh"], ["cir", "sp", "spi", "spice"], ["yaml", "yml"]];
function partsOf(path: string) {
  const [, folder = "", base = ""] = /^(?:(.*)\/)?([^/]*)$/.exec(path.toLowerCase()) ?? [];
  const [, stem = base, ending = ""] = /^(.+)\.([^.]+)$/.exec(base) ?? [];
  return { folder, stem, ending, family: FAMILIES.find(family => family.includes(ending))?.[0] ?? ending };
}
/** The name that a person most likely meant: the same in another folder or with another ending, else one with one or two other letters. */
function nearest(path: string, names: string[]): string | undefined {
  const typed = partsOf(path), most = Math.min(2, Math.floor(typed.stem.length / 3));
  return names.map(name => ({ name, ...partsOf(name) })).filter(item => (!typed.ending || item.family === typed.family) && Math.abs(item.stem.length - typed.stem.length) <= most)
    .map(item => ({ name: item.name, off: distance(typed.stem, item.stem), rank: (item.ending === typed.ending ? 0 : 1) + (item.folder === typed.folder ? 0 : 2) }))
    .filter(item => item.off <= most).sort((a, b) => a.off - b.off || a.rank - b.rank)[0]?.name;
}

/** What is to be said about a name in the settings. `missing`: the project has no such file or folder. `instead`: the name to put in its place. */
export interface PathNote { path: string; text: string; missing?: true; instead?: string }
/** Looks a name up in the list of the project's files; null when it is there, or when the list cannot tell. `taken`: names that the field holds already. */
export function pathNote(path: string, files: ProjectFile[], wants: ProjectFile["kind"], taken: string[] = []): PathNote | null {
  const name = spelled(path);
  if (!files.length || name.split("/").some(part => UNSEEN.has(part))) return null;
  const found = files.find(file => file.path === name) ?? files.find(file => file.path.toLowerCase() === name.toLowerCase());
  if (found && found.kind !== wants) return { path, text: wants === "file" ? `${path} is a folder. Write the name of a file in it.` : `${path} is a file. Write the name of a folder.` };
  if (found) return found.path === name ? null : { path, instead: found.path, text: `In the project it is called ${found.path}. Tools in Linux tell capitals apart.` };
  const held = new Set(taken.map(spelled)), near = nearest(name, files.filter(file => file.kind === wants && !held.has(file.path)).map(file => file.path));
  return { path, missing: true, ...(near ? { instead: near } : {}), text: `There is no ${wants === "file" ? "file" : "folder"} ${path} in the project.${near ? ` Did you mean ${near}?` : ""}` };
}

/** The names in one line of a list. A comma or a semicolon parts them, unless the whole line is the name of a file. */
export function splitPaths(line: string, files: ProjectFile[]): string[] {
  const whole = line.trim();
  const one = !files.length || files.some(file => file.path === spelled(whole));
  return (one ? [whole] : whole.split(/[,;]/).map(part => part.trim())).filter(Boolean);
}
