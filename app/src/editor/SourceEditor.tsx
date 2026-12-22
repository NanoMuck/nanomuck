import Editor, { type EditorProps, type Monaco } from "@monaco-editor/react";
import { createContext, useCallback, useContext, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { modelUri } from "./hdlIndex";

/** Which showing of a project the editors belong to: the app raises it each time it puts a project on screen. */
export const EditorLoad = createContext(0);

/** The showing each model was last on screen in. @monaco-editor/react keeps a model for every path it has shown. */
const shownIn = new WeakMap<object, number>();
/** Monaco, once an editor has asked for it: before that there is no model. */
let loaded: Monaco | null = null;

/** Puts the saved text back into the model of a file whose changes were discarded: Peek Definition would go on showing them.
 * This also ends the model's Undo history. A model on screen is left alone. */
export function revertModel(path: string, saved: string) {
  const model = loaded?.editor.getModel(loaded.Uri.parse(modelUri(path)));
  if (model && !model.isAttachedToEditor()) model.setValue(saved);
}

/** A kept model is shown again only when it holds the text to show, from this showing of the project. */
function dropStale(monaco: Monaco, path: string, load: number, text: string) {
  const model = monaco.editor.getModel(monaco.Uri.parse(modelUri(path)));
  if (model && !model.isAttachedToEditor() && (shownIn.get(model) !== load || model.getValue() !== text)) model.dispose();
}

/** `path` is the file: without one, files would share a model, and Undo in one would bring another's text. */
type Props = Omit<EditorProps, "value" | "onChange" | "path"> & { path: string; value: string; onChange: (value: string) => void };

/**
 * Monaco for a text that the app holds and may save.
 * - Typing reaches the app before the next key. Monaco types through EditContext, and React does not count its `textupdate`
 *   event as typing: the render came late, and the wrapper put that older text back over the whole file.
 * - A model kept from earlier can hold discarded or outdated text. The wrapper would show it, or Undo would bring it back.
 * - Monaco never asks about unusual line terminators: it asks with `window.confirm`, which the desktop window reads as yes,
 *   and the characters are then removed from the text.
 */
export function SourceEditor({ value, onChange, path, options, beforeMount, onMount, ...rest }: Props) {
  const load = useContext(EditorLoad);
  const monacoRef = useRef<Monaco | null>(null);
  const latest = useRef({ value, onChange, path });
  latest.current = { value, onChange, path };
  const report = useCallback((text?: string) => flushSync(() => latest.current.onChange(text ?? "")), []);
  // Another file in the same editor: this runs before the wrapper picks the model for it.
  useLayoutEffect(() => { if (monacoRef.current) dropStale(monacoRef.current, path, load, latest.current.value); }, [path]);
  return <Editor
    {...rest}
    key={load}
    path={modelUri(path)}
    value={value}
    onChange={report}
    options={{ ...options, unusualLineTerminators: "off" }}
    beforeMount={monaco => {
      monacoRef.current = loaded = monaco;
      dropStale(monaco, latest.current.path, load, latest.current.value);
      beforeMount?.(monaco);
    }}
    onMount={(editor, monaco) => {
      const note = () => { const model = editor.getModel(); if (model) shownIn.set(model, load); };
      note();
      editor.onDidChangeModel(note);
      onMount?.(editor, monaco);
    }}
  />;
}
