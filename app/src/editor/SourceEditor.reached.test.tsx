// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReachedSpan } from "../ide/reachedLines";
import { EditorLoad, SourceEditor } from "./SourceEditor";

const seen = vi.hoisted(() => ({ bars: new Set<{ lines: string[]; hover: string[] }>(), markers: [] as unknown[], made: 0, mounted: 0 }));
type Sign = { range: { from: number; to: number }; options: { isWholeLine: boolean; linesDecorationsClassName: string; hoverMessage: { value: string } } };
const model = { getLineCount: () => 20, getLineFirstNonWhitespaceColumn: () => 1, getLineMaxColumn: () => 9, isAttachedToEditor: () => true };
const editor = { getModel: () => model, onDidChangeModel: () => undefined, onDidChangeModelContent: () => undefined, onDidChangeCursorPosition: () => undefined,
  createDecorationsCollection: (signs: Sign[]) => {
    const bars = { lines: signs.map(({ range, options }) => `${options.linesDecorationsClassName} ${range.from}-${range.to}${options.isWholeLine ? "" : " part"}`), hover: signs.map(({ options }) => options.hoverMessage.value) };
    seen.made++; seen.bars.add(bars);
    return { clear: () => { seen.bars.delete(bars); } };
  } };
const library = { Uri: { parse: (uri: string) => uri }, Range: class { constructor(public from: number, _c: number, public to: number) {} }, MarkerSeverity: {},
  editor: { getModel: () => model, OverviewRulerLane: { Left: 1 }, setModelMarkers: (_model: unknown, _owner: string, marks: unknown[]) => seen.markers.push(...marks) } };
vi.mock("@monaco-editor/react", () => ({ default: function FakeEditor({ onMount, beforeMount }: { onMount: (editor: unknown, monaco: unknown) => void; beforeMount: (monaco: unknown) => void }) {
  useEffect(() => { seen.mounted++; seen.bars.clear(); beforeMount(library); onMount(editor, library); }, []);
  return null;
} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
beforeEach(() => { root = createRoot(document.createElement("div")); seen.bars.clear(); seen.markers.length = 0; seen.made = 0; });
afterEach(async () => { await act(async () => root.unmount()); });
const NEVER = "The test never reached this line.";
const show = (reached?: ReachedSpan[], path = "src/counter.sv", load = 1) => act(async () => root.render(<EditorLoad.Provider value={load}><SourceEditor path={path} value="" onChange={() => undefined} reached={reached} /></EditorLoad.Provider>));
const bars = () => [...seen.bars].flatMap(one => one.lines);

it("shows a whole bar beside lines that were never reached and a broken one beside those reached in part, and no mark", async () => {
  await show([{ line: 14, last: 14, text: "The condition was never true.", part: true }, { line: 15, last: 16, text: NEVER, part: false }, { line: 19, last: 30, text: NEVER, part: false }, { line: 25, last: 25, text: NEVER, part: false }]);
  expect(bars()).toEqual(["partly-reached-gutter 14-14", "never-reached-gutter 15-16", "never-reached-gutter 19-20"]);
  expect([...seen.bars][0]!.hover).toEqual(["The condition was never true.", NEVER, NEVER]);
  expect(seen.markers).toEqual([]);
});

it("the bars go with another file, with an empty list and with another project, and new ones take their place", async () => {
  await show([{ line: 3, last: 3, text: NEVER, part: false }]);
  await show([{ line: 5, last: 5, text: NEVER, part: false }]);
  expect(bars()).toEqual(["never-reached-gutter 5-5"]);
  await show([], "tb/counter_tb.sv");
  expect(bars()).toEqual([]);
  await show([{ line: 7, last: 7, text: NEVER, part: false }], "src/other.sv");
  expect(bars()).toEqual(["never-reached-gutter 7-7"]);
  const mounted = seen.mounted;
  await show([{ line: 7, last: 7, text: NEVER, part: false }], "src/other.sv", 2);
  expect([seen.mounted, bars()]).toEqual([mounted + 1, ["never-reached-gutter 7-7"]]); // a new editor has them, too
  await show([]);
  expect(bars()).toEqual([]);
});

it("without the list the editor is as before", async () => {
  await show();
  await show(undefined, "tb/counter_tb.sv");
  expect(seen.made).toBe(0);
});
