import Editor, { type EditorProps } from "@monaco-editor/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { registerHdlLanguages } from "../editor/registerHdl";
import { EmptyState } from "../ui";
import { languageForPath } from "../project/tree";
import { isViewOnlyPath } from "./FileViewers";

/** Text that can stand beside the open file. Drawings, waves, pictures and the netlist of a build have viewers of their own. */
export const canStandBeside = (path: string): boolean => !isViewOnlyPath(path) && !/\.(sch|sym|mag|gds|oas|lyrdb)$|\.nl\.v$/i.test(path);

/**
 * A second file of the project beside the one that is being written, to read. It has a text of its own: nothing here can change the
 * file or the text in the editor. `live` is the text in the editor when both sides show the same file, so what is typed is seen here too.
 */
export function SideFile({ root, path, live, look, read, theme, options }: {
  root: string; path: string; live?: string; /** Raised when the file may be newer on the disk. */ look: number;
  read: (root: string, path: string) => Promise<string>; theme: string; options?: EditorProps["options"];
}) {
  const [found, setFound] = useState<{ path: string; text: string } | { path: string; problem: string } | null>(null);
  const editing = live !== undefined;
  useEffect(() => {
    if (editing) return;
    let left = false;
    void read(root, path).then(text => { if (!left) setFound({ path, text }); },
      (reason: unknown) => { if (!left) setFound({ path, problem: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { left = true; };
  }, [root, path, editing, look, read]);
  const answer = found?.path === path ? found : null;
  const text = live ?? (answer && "text" in answer ? answer.text : undefined);

  // Newer text puts the lines on screen back to the top: the place is kept.
  const editor = useRef<Parameters<NonNullable<EditorProps["onMount"]>>[0] | null>(null);
  const place = useRef<ReturnType<NonNullable<typeof editor.current>["saveViewState"]> | null>(null);
  useLayoutEffect(() => { place.current = editor.current?.saveViewState() ?? null; }, [text]);
  useEffect(() => { if (place.current) editor.current?.restoreViewState(place.current); }, [text]);

  if (text === undefined) return answer && "problem" in answer
    ? <EmptyState title="This file cannot be shown" line={answer.problem} />
    : <EmptyState title="Reading the file" line={path} />;
  return <div className="editor-wrap"><Editor
    key={path}
    path={`side:/${path.split("/").map(encodeURIComponent).join("/")}`}
    language={languageForPath(path)}
    value={text}
    theme={theme}
    beforeMount={registerHdlLanguages}
    onMount={mounted => { editor.current = mounted; }}
    options={{ ...options, readOnly: true, domReadOnly: true, tabFocusMode: true, unusualLineTerminators: "off", ariaLabel: `${path}, to read` }}
  /></div>;
}
