import type { ProjectFile } from "../types";
import { RequestError } from "../api/requestError";

/** A project file that is there but does not open: a comma is missing, half of it was written, another program saved it in its own way. */
export interface DamagedProject {
  path: string;
  folder: string;
  file: string;
  /** The service's sentence. */
  reason: string;
  /** What is in the file; null: it is no text. */
  text: string | null;
  /** The settings as the service last read them and they were good (`_keep_last_good` in projects/service.py). */
  good: { text: string; savedAt: string } | null;
}

/** What can be done about a project that did not open. Null: nothing here, for example because the file is gone. */
export async function damagedProject(path: string, reason: unknown, read: (root: string, path: string) => Promise<string>): Promise<DamagedProject | null> {
  if (!(reason instanceof RequestError) || reason.status !== 400 || / is not there any more|^Choose a NanoMuck project/.test(reason.message)) return null;
  const file = path.split(/[\\/]/).at(-1)!, above = path.slice(0, -file.length - 1), folder = /^[a-z]:$/i.test(above) ? `${above}\\` : above;
  const [text, kept] = await Promise.all([read(folder, file).catch(() => null), read(folder, `.wafersmith/last-good/${file}.json`).then(copy => JSON.parse(copy) as unknown).catch(() => null)]);
  const { text: before, savedAt } = (kept ?? {}) as Record<string, unknown>;
  const good = typeof before === "string" && before && before !== text ? { text: before, savedAt: typeof savedAt === "string" ? savedAt : "" } : null;
  return text === null && !good ? null : { path, folder, file, reason: reason.message, text, good };
}

/** Writes the last good settings and answers the name under which the service has kept the damaged file. Not over a file that was
 * changed since it was shown: it can be repaired, and these settings are older. */
export async function putGoodSettings(damaged: DamagedProject, service: { readFile: (root: string, path: string) => Promise<string>; listFiles: (root: string) => Promise<ProjectFile[]>; writeFile: (root: string, path: string, content: string) => Promise<unknown> }): Promise<string | null> {
  const now = await service.readFile(damaged.folder, damaged.file).catch((reason: unknown) => { if (reason instanceof RequestError && reason.status === 400) return null; throw reason; });
  if (now !== damaged.text) throw new RequestError({ message: `${damaged.file} was changed by another program.`, status: 409, code: null, body: { detail: { code: "file_changed" } } });
  const names = async () => (await service.listFiles(damaged.folder)).map(item => item.path);
  const before = new Set(await names());
  await service.writeFile(damaged.folder, damaged.file, damaged.good!.text);
  return (await names()).find(name => !before.has(name) && name.includes(" damaged")) ?? null;
}

/** Where a setting begins in a good JSON text, by its path; as deep as the path can be followed. */
function placeOf(text: string, path: string[]): number | null {
  let at = 0;
  const space = () => { while (/\s/.test(text[at] ?? "")) at++; };
  const string = () => { const from = at++; while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1; return JSON.parse(text.slice(from, ++at)) as string; };
  const value = (left: string[]): number | null => {
    space();
    if (text[at] === '"') { string(); return null; }
    if (text[at] !== "{" && text[at] !== "[") { while (at < text.length && !/[\s,\]}]/.test(text[at]!)) at++; return null; }
    const list = text[at++] === "[";
    for (let index = 0; ; index++) {
      space(); if (text[at] === ",") { at++; space(); }
      if (text[at] === "}" || text[at] === "]") { at++; return null; }
      const here = at, name = list ? String(index) : string();
      if (!list) { space(); at++; }
      if (name === left[0]) return (left.length > 1 ? value(left.slice(1)) : null) ?? here;
      value([]);
    }
  };
  JSON.parse(text); // only a good text is walked through
  return value(path);
}

/** The line of the project file that a refusal of the service is about; null when it names none. */
export function wrongLine(message: string, text: string): number | null {
  const said = /\bline (\d+):/i.exec(message);
  if (said) return Number(said[1]);
  const setting = /^Invalid project descriptor at (.+?): /.exec(message);
  if (!setting) return null;
  // A name that is not known there, the first of several; the second form is that of an earlier service.
  const extra = /^"([^"]+)".* not known here\.|'([^']+)' was unexpected/.exec(message.slice(setting[0].length)), name = extra?.[1] ?? extra?.[2];
  const path = [...setting[1]!.replace(/ \([^)]*\)/g, "").split(".").filter(part => part !== "project"), ...(name ? [name] : [])];
  try { const at = path.length ? placeOf(text, path) : null; return at === null ? null : text.slice(0, at).split("\n").length; } catch { return null; }
}
