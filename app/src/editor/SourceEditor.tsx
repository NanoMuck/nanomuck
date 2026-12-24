import Editor, { type EditorProps, type Monaco } from "@monaco-editor/react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useTabLeaves, useTextOnScreen } from "./editorKeys";
import { modelUri } from "./hdlIndex";
import { marksAfter, type LineMark } from "./marks";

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

/** Begins a new Undo history for a file on screen whose text another program changed: a step back would show the text from before. */
export function newUndo(path: string, text: string) {
  loaded?.editor.getModel(loaded.Uri.parse(modelUri(path)))?.setValue(text);
}

/** A kept model is shown again only when it holds the text to show, from this showing of the project. */
function dropStale(monaco: Monaco, path: string, load: number, text: string) {
  const model = monaco.editor.getModel(monaco.Uri.parse(modelUri(path)));
  if (model && !model.isAttachedToEditor() && (shownIn.get(model) !== load || model.getValue() !== text)) model.dispose();
}

/** `path` is the file: without one, files would share a model, and Undo in one would bring another's text. */
type Props = Omit<EditorProps, "value" | "onChange" | "path"> & { path: string; value: string; onChange: (value: string) => void; /** The cursor came to another line. */ onLine?: (line: number) => void; /** Lines that the last run complains about. */ marks?: readonly LineMark[] };

const MARKS = "nanomuck-run"; // the owner: the marks that Monaco makes itself stay
/** Red or yellow under the whole line, a sign in the scroll bar, F8 goes from one to the next, and the text comes with the mouse. */
function showMarks(monaco: Monaco, path: string, marks: readonly LineMark[]) {
  const model = monaco.editor.getModel(monaco.Uri.parse(modelUri(path)));
  if (model) monaco.editor.setModelMarkers(model, MARKS, marks.filter(mark => mark.line <= model.getLineCount()).map(mark => ({ startLineNumber: mark.line, endLineNumber: mark.line,
    startColumn: model.getLineFirstNonWhitespaceColumn(mark.line) || 1, endColumn: model.getLineMaxColumn(mark.line), message: mark.text, severity: monaco.MarkerSeverity[mark.severity === "error" ? "Error" : "Warning"] })));
}

/**
 * Monaco for a text that the app holds and may save.
 * - Typing reaches the app before the next key. Monaco types through EditContext, and React does not count its `textupdate`
 *   event as typing: the render came late, and the wrapper put that older text back over the whole file.
 * - A model kept from earlier can hold discarded or outdated text. The wrapper would show it, or Undo would bring it back.
 * - Monaco never asks about unusual line terminators: it asks with `window.confirm`, which the desktop window reads as yes,
 *   and the characters are then removed from the text.
 */
export function SourceEditor({ value, onChange, onLine, marks, path, options, beforeMount, onMount, ...rest }: Props) {
  const load = useContext(EditorLoad);
  const tabFocusMode = useTabLeaves();
  useTextOnScreen();
  const monacoRef = useRef<Monaco | null>(null);
  const latest = useRef({ value, onChange, onLine, path });
  latest.current = { value, onChange, onLine, path };
  const report = useCallback((text?: string) => flushSync(() => latest.current.onChange(text ?? "")), []);
  // Another file in the same editor: this runs before the wrapper picks the model for it.
  useLayoutEffect(() => { if (monacoRef.current) dropStale(monacoRef.current, path, load, latest.current.value); }, [path]);
  const shown = useRef<readonly LineMark[]>([]), wanted = JSON.stringify(marks ?? []);
  const mark = useCallback((next: readonly LineMark[]) => { shown.current = next; if (monacoRef.current) showMarks(monacoRef.current, latest.current.path, next); }, []);
  useEffect(() => mark(JSON.parse(wanted) as LineMark[]), [mark, wanted, path, load]);
  return <Editor
    {...rest}
    key={load}
    path={modelUri(path)}
    value={value}
    onChange={report}
    options={{ ...options, unusualLineTerminators: "off", tabFocusMode }}
    beforeMount={monaco => {
      monacoRef.current = loaded = monaco;
      dropStale(monaco, latest.current.path, load, latest.current.value);
      beforeMount?.(monaco);
    }}
    onMount={(editor, monaco) => {
      const note = () => { const model = editor.getModel(); if (model) shownIn.set(model, load); };
      note();
      editor.onDidChangeModel(note);
      mark(shown.current);
      editor.onDidChangeModelContent(({ changes }) => { if (shown.current.length) mark(marksAfter(shown.current, changes)); });
      if (onLine) {
        let line = 0;
        editor.onDidChangeModel(() => { line = 0; });
        editor.onDidChangeCursorPosition(({ position }) => { if (position.lineNumber !== line) { line = position.lineNumber; latest.current.onLine?.(line); } });
      }
      onMount?.(editor, monaco);
    }}
  />;
}
