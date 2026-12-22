import type { FileUse } from "../types";
import { useLines } from "../ide/fileUses";

/** Why a file matters to its project, above the question that would change or remove it. `uses` is null when nobody could say. */
export function FileUseNote({ uses, path }: { uses: FileUse[] | null; path: string }) {
  if (!uses) return <p role="status" className="file-uses">It could not be checked whether the project uses this file.</p>;
  return uses.length ? <div role="status" className="file-uses"><strong>The project uses {uses.every(use => use.path.toLowerCase() !== path.toLowerCase()) ? "files in this folder" : "this file"}.</strong>
    <ul>{useLines(uses, path).map(line => <li key={line}>{line}</li>)}</ul></div> : null;
}
