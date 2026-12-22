/**
 * Typed access to the routes behind sharing a project (docs/user-guide/PROJECTS.md). Both only read:
 *   GET /api/v1/projects/declared-files?descriptorPath=   the files a project needs and its other files
 *   GET /api/v1/projects/default-folder                   the folder suggested for new and imported projects
 * Making and importing the ZIP are `exportSuite` and `importSuite` of client.ts.
 */
import type { ShareList } from "../ide/sharing";
import { HTTP_BASE } from "./client";
import { connectionFailure } from "./endpoints";
import { RequestError, readRefusal } from "./requestError";

async function read<T>(path: string): Promise<T> {
  let response: Response;
  try { response = await fetch(`${HTTP_BASE}${path}`); }
  catch (error) { throw new Error(connectionFailure(HTTP_BASE, false), { cause: error }); }
  if (!response.ok) throw new RequestError(await readRefusal(response));
  return response.json() as Promise<T>;
}

export const declaredFiles = (descriptorPath: string) => read<ShareList>(`/api/v1/projects/declared-files?descriptorPath=${encodeURIComponent(descriptorPath)}`);
export const defaultFolder = () => read<{ path: string; exists: boolean }>("/api/v1/projects/default-folder");
