import type { ProjectFile, ProjectInfo } from "../types";
import { newLayoutPart } from "./newLayoutPart";

/** What a list of files says; null: no layout. The window asks at every drawing, and with many layouts the search takes long. */
const known = new WeakMap<readonly ProjectFile[], string | null>();

/** For the next step: the Magic layout of a project that has no settings to check one. It is the one that the new settings would take, "" when nobody can say which of several. */
export function uncheckedLayout(descriptor: Partial<ProjectInfo["descriptor"]>, files: readonly ProjectFile[]): { uncheckedLayout?: string } {
  if (descriptor.layout) return {};
  let source = known.get(files);
  if (source === undefined) {
    const paths = files.map(file => file.path), some = paths.some(path => /\.mag$/i.test(path) && !/(^|\/)\./.test(path)); // none of a recorded run
    source = some ? (newLayoutPart({}, descriptor, paths) as { source: string }).source : null;
    known.set(files, source);
  }
  return source === null ? {} : { uncheckedLayout: source };
}
