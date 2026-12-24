// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { newUndo, SourceEditor } from "./SourceEditor";

const monaco = vi.hoisted(() => ({ model: [] as (() => void)[], cursor: [] as ((event: { position: { lineNumber: number } }) => void)[],
  typed: [] as ((event: { changes: { range: { startLineNumber: number; endLineNumber: number }; text: string }[] }) => void)[], marked: [] as string[], set: [] as string[] }));
const model = { getLineCount: () => 9, getLineFirstNonWhitespaceColumn: () => 3, getLineMaxColumn: () => 20, isAttachedToEditor: () => true, setValue: (text: string) => { monaco.set.push(text); } };
const library = { Uri: { parse: (uri: string) => uri }, MarkerSeverity: { Error: 8, Warning: 4 }, editor: { getModel: () => model,
  setModelMarkers: (_model: unknown, owner: string, marks: { startLineNumber: number; severity: number; message: string }[]) => monaco.marked.push(`${owner} ${marks.map(mark => `${mark.startLineNumber}/${mark.severity}/${mark.message}`).join(" ")}`) } };
vi.mock("@monaco-editor/react", () => ({ default: function FakeEditor({ onMount, beforeMount }: { onMount: (editor: unknown) => void; beforeMount: (monaco: unknown) => void }) {
  useEffect(() => { beforeMount(library); onMount({ onDidChangeModelContent: (listener: () => void) => monaco.typed.push(listener), getModel: () => null, onDidChangeModel: (listener: () => void) => monaco.model.push(listener), onDidChangeCursorPosition: (listener: () => void) => monaco.cursor.push(listener) }); }, []);
  return null;
} }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("says each new line of the cursor once, and the line of another file also when it is the same", async () => {
  const seen: string[] = [], root = createRoot(document.createElement("div"));
  const show = (path: string) => act(async () => root.render(<SourceEditor path={path} value="" onChange={() => undefined} onLine={line => seen.push(`${path}:${line}`)} />));
  const cursor = (lineNumber: number) => monaco.cursor.forEach(listener => listener({ position: { lineNumber } }));
  await show("a.v");
  for (const line of [4, 4, 5]) cursor(line);
  await show("b.v");
  monaco.model.forEach(listener => listener());
  cursor(5);
  expect(seen).toEqual(["a.v:4", "a.v:5", "b.v:5"]);
  await act(async () => root.unmount());
});

it("marks the lines that the run complains about, until they are changed", async () => {
  const root = createRoot(document.createElement("div")), marks = [{ line: 4, severity: "error" as const, text: "no ;" }, { line: 7, severity: "warning" as const, text: "unused" }, { line: 40, severity: "error" as const, text: "gone" }];
  const show = (now: typeof marks) => act(async () => root.render(<SourceEditor path="a.v" value="" onChange={() => undefined} marks={now} />));
  await show(marks);
  expect(monaco.marked.at(-1)).toBe("nanomuck-run 4/8/no ; 7/4/unused");
  monaco.typed.at(-1)!({ changes: [{ range: { startLineNumber: 4, endLineNumber: 4 }, text: ";\n" }] });
  expect(monaco.marked.at(-1)).toBe("nanomuck-run 8/4/unused");
  await show(marks.map(mark => ({ ...mark }))); // drawn again with the same marks: the changed line stays without
  expect(monaco.marked.at(-1)).toBe("nanomuck-run 8/4/unused");
  await show([]);
  expect(monaco.marked.at(-1)).toBe("nanomuck-run ");
  await act(async () => root.unmount());
});

it("begins a new Undo history for the text on screen", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<SourceEditor path="a.v" value="new" onChange={() => undefined} />));
  newUndo("a.v", "new");
  expect(monaco.set).toEqual(["new"]); // setValue is the one way of Monaco that forgets the steps before it
  await act(async () => root.unmount());
});
