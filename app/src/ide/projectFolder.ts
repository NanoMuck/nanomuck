import { HTTP_BASE } from "../api/client";
import { readRefusal, RequestError } from "../api/requestError";

/** The folder the service suggests for new projects (daemon/nanomuckd/default_folder.py) and whether it is there already. */
export interface ProjectsFolder { path: string; exists: boolean }

/** The suggestion, or null when the service has none to give: the field then stays empty and says what it needs. */
export async function suggestedProjectsFolder(): Promise<ProjectsFolder | null> {
  try {
    const response = await fetch(`${HTTP_BASE}/api/v1/projects/default-folder`);
    const folder = response.ok ? await response.json() as Partial<ProjectsFolder> | null : null;
    return folder && typeof folder.path === "string" && folder.path ? { path: folder.path, exists: folder.exists === true } : null;
  } catch { return null; }
}

/** Makes this one folder, after the person asked for it. Throws the service's sentence when that is not possible. */
export async function makeProjectsFolder(path: string): Promise<void> {
  const response = await fetch(`${HTTP_BASE}/api/v1/projects/folder`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
  if (!response.ok) throw new RequestError(await readRefusal(response));
}

/** The refusal of a project whose parent folder is not there: the sentence, and the folder when making it alone would be enough. */
export function missingFolder(reason: unknown): { message: string; create?: string } | null {
  if (!(reason instanceof RequestError)) return null;
  const detail = (reason.body as { detail?: { code?: unknown; folder?: unknown; canCreate?: unknown } } | null)?.detail;
  if (detail?.code !== "folder_missing") return null;
  return detail.canCreate === true && typeof detail.folder === "string" ? { message: reason.message, create: detail.folder } : { message: `${reason.message} Choose another parent folder.` };
}

/** What the form of a new project says about a refusal of the service, or null for anything else that went wrong. */
export const refusedPlace = (reason: unknown, name: string): { message: string; create?: string; rename?: string } | null =>
  missingFolder(reason) ?? nameTaken(reason, name) ?? (reason instanceof RequestError && reason.status === 400 ? { message: reason.message } : null);

/** The refusal of a project whose folder is there already, with the next name to try: "My project" → "My project 2". */
export function nameTaken(reason: unknown, name: string): { message: string; rename: string } | null {
  const message = reason instanceof Error ? reason.message : "";
  if (!/ already exists\. Choose another project name/.test(message)) return null;
  const [, stem, number] = /^(.*?)(?: (\d{1,6}))?$/.exec(name.trim())!;
  return { message, rename: `${stem} ${Number(number ?? 1) + 1}` };
}
