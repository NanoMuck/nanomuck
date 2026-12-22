// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteWrite } from "../api/written";
import type { ProjectFile } from "../types";
import { LONGEST_MS, LOOK_MS, sameFiles, useProjectFiles } from "./projectFiles";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const file = (path: string): ProjectFile => ({ path, kind: "file" });
let root: Root, disk: ProjectFile[], read: ReturnType<typeof vi.fn<(root: string) => Promise<ProjectFile[]>>>, opened: string[], hook: ReturnType<typeof useProjectFiles>, shown: ProjectFile[], drawn: number;
function Probe({ at, busy, changed }: { at: string | null; busy: boolean; changed?: number }) {
  const [files, setFiles] = useState<ProjectFile[]>([]);
  hook = useProjectFiles({ root: at, busy, changed, read, onFiles: setFiles, onLook: where => opened.push(where) });
  shown = files; drawn++;
  return null;
}
const show = (props: { at?: string | null; busy?: boolean; changed?: number } = {}) => act(async () => root.render(<Probe at={props.at === undefined ? "/a" : props.at} busy={props.busy ?? false} changed={props.changed} />));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const visible = (yes: boolean) => vi.spyOn(document, "visibilityState", "get").mockReturnValue(yes ? "visible" : "hidden");
const wrote = (method: string, ok = true) => noteWrite({ ok } as Response, { method });

describe("the list of the project's files", () => {
  beforeEach(() => { vi.useFakeTimers(); disk = [file("a.v")]; opened = []; drawn = 0; read = vi.fn(async () => [...disk]); visible(true); root = createRoot(document.createElement("div")); });
  afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); vi.useRealTimers(); });

  it("looks every 3 seconds only while something that writes files is open and the window can be seen", async () => {
    await show();
    await pass(20_000);
    expect(read).not.toHaveBeenCalled(); // nothing open: no work at all
    await show({ busy: true });
    await pass(LOOK_MS); await pass(LOOK_MS);
    expect(read).toHaveBeenCalledTimes(2);
    expect(shown).toEqual(disk);
    visible(false);
    await pass(20_000);
    expect(read).toHaveBeenCalledTimes(2);
    visible(true);
    disk.push(file("b.v"));
    await pass(LOOK_MS);
    expect(shown.map(item => item.path)).toEqual(["a.v", "b.v"]);
    await show({ busy: false });
    const before = read.mock.calls.length;
    await pass(20_000);
    expect(read).toHaveBeenCalledTimes(before);
  });

  it("draws nothing again when the folder is the same", async () => {
    await show({ busy: true });
    await pass(LOOK_MS); await pass(LOOK_MS); // React itself runs the component once more at the first state that is the same as before
    const before = drawn;
    for (let i = 0; i < 5; i++) await pass(LOOK_MS);
    expect(read.mock.calls.length).toBeGreaterThan(4);
    expect(drawn).toBe(before);
    expect(sameFiles([file("a")], [{ path: "a", kind: "directory" }])).toBe(false);
  });

  it("looks when the window comes to the front, when a run ended and shortly after this window wrote something", async () => {
    await show({ changed: 0 });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect([read.mock.calls.length, opened]).toEqual([1, ["/a"]]);
    await show({ changed: 1 });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { wrote("PUT"); wrote("POST"); wrote("GET"); wrote("PUT", false); });
    await pass(300);
    expect(read).toHaveBeenCalledTimes(3); // one look for a burst; a question and a refusal are no change
    await act(async () => { wrote("GET"); wrote("PUT", false); });
    await pass(1000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("asks a slow folder less often, and never twice at the same time", async () => {
    let at = 0;
    const starts: number[] = [];
    read.mockImplementation(async () => { expect(at).toBe(0); at++; starts.push(Date.now()); await new Promise(done => setTimeout(done, 600)); at--; return [...disk]; });
    await show({ busy: true });
    for (let i = 0; i < 120; i++) await pass(1000);
    const pauses = starts.slice(1).map((start, i) => start - starts[i]! - 600);
    expect(pauses.slice(0, 5)).toEqual([6000, 12_000, 24_000, LONGEST_MS, LONGEST_MS]);
  });

  it("answers a caller with a look that began after the call", async () => {
    await show();
    let finish: () => void = () => undefined;
    read.mockImplementationOnce(() => { const old = [...disk]; return new Promise(done => { finish = () => done(old); }); });
    const first = hook.look();
    disk.push(file("new.v"));
    let done = false;
    const second = hook.look().then(() => { done = true; });
    expect(hook.look()).not.toBe(first);
    await act(async () => { finish(); await first; });
    await act(async () => { await second; });
    expect([done, shown.map(item => item.path), read.mock.calls.length]).toEqual([true, ["a.v", "new.v"], 2]);
  });

  it("says that the folder cannot be read after two failed looks, keeps the list, and takes it back", async () => {
    await show({ busy: true });
    await pass(LOOK_MS);
    read.mockRejectedValue(new Error("gone"));
    await pass(LOOK_MS);
    expect(hook.problem).toBe(false);
    await pass(LOOK_MS);
    expect([hook.problem, shown.length]).toEqual([true, 1]);
    read.mockImplementation(async () => [...disk]);
    await pass(LOOK_MS);
    expect(hook.problem).toBe(false);
  });

  it("forgets what a project answers after another one was opened", async () => {
    let finish: () => void = () => undefined;
    await show();
    read.mockImplementationOnce(() => new Promise(done => { finish = () => done([file("old.v")]); }));
    void hook.look();
    await show({ at: "/b" });
    await act(async () => finish());
    expect(shown).toEqual([]);
  });
});
