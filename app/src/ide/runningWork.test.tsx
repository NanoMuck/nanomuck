// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionState } from "../types";
import type { Activity } from "./updates";
import { isInstall, isRun, isTool, sameFolder, useRunningWork, wholeWork, type RunningWork } from "./runningWork";

const build: RunningWork = { kind: "job", id: "asic-7", summary: "Counter Lab: chip build is running" };
const pipeline: RunningWork = { kind: "pipeline", id: "pl-1", summary: "RTL-to-GDS run for Counter Lab", includes: ["asic-7"] };
const answer = (...reasons: RunningWork[]): Activity => ({ idle: !reasons.length, reasons, checkedAt: null });

describe("what runs now", () => {
  it("lists a build inside a pipeline run once", () => {
    expect(wholeWork([build, pipeline])).toEqual([pipeline]);
    expect(wholeWork([build])).toEqual([build]);
  });

  it("knows a run, an installation and a tool apart", () => {
    const kinds = ["job", "pipeline", "terminal", "native_tool", "toolchain_install", "runtime_setup", "unknown"].map(kind => ({ kind, id: "x", summary: "" }) as RunningWork);
    expect(kinds.filter(isRun).map(item => item.kind)).toEqual(["job", "pipeline"]);
    expect(kinds.filter(isInstall).map(item => item.kind)).toEqual(["toolchain_install", "runtime_setup"]);
    expect(kinds.filter(isTool).map(item => item.kind)).toEqual(["native_tool"]);
  });

  it("reads one folder in every way it can be written", () => {
    expect(sameFolder("C:\\work\\Counter Lab", "c:/Work/counter lab/")).toBe(true);
    expect(sameFolder("//server/Share/a", "\\\\SERVER\\share\\A")).toBe(true);
    expect(sameFolder("/home/me/Chip", "/home/me/chip")).toBe(false); // Linux keeps them apart
    expect(sameFolder("C:/work/a", "C:/work/ab")).toBe(false);
    expect(sameFolder(undefined, undefined)).toBe(false);
  });
});

describe("the list in the window", () => {
  let root: Root; let seen: RunningWork[]; let ask: ReturnType<typeof vi.fn<() => Promise<Activity | null>>>;
  const Probe = ({ connection, changed }: { connection: ConnectionState; changed: number }) => { seen = useRunningWork(connection, changed, ask); return null; };
  const draw = (connection: ConnectionState, changed: number) => act(async () => root.render(<Probe connection={connection} changed={changed} />));
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); vi.useFakeTimers(); root = createRoot(document.createElement("div")); seen = []; ask = vi.fn(async () => answer(build)); });
  afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });

  it("asks once it is connected, and once after several changes", async () => {
    await draw("connecting", 0); await wait(1000);
    expect(ask).not.toHaveBeenCalled();
    await draw("connected", 0); await wait(0);
    expect(seen).toEqual([build]);
    await draw("connected", 1); await draw("connected", 2); await draw("connected", 3); await wait(300);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("keeps the list when an answer fails or cannot be read, and empties it when nothing runs", async () => {
    await draw("connected", 0); await wait(0);
    ask.mockRejectedValueOnce(new Error("no answer"));
    await draw("connected", 1); await wait(300);
    ask.mockResolvedValueOnce(null);
    await draw("connected", 2); await wait(300);
    expect(seen).toEqual([build]);
    ask.mockResolvedValueOnce(answer());
    await draw("connected", 3); await wait(300);
    expect(seen).toEqual([]);
  });
});
