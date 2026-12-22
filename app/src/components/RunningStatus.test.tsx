// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RunningWork } from "../ide/runningWork";
import { RunningStatus } from "./RunningStatus";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLElement, root: Root;
beforeEach(() => { vi.useFakeTimers({ now: Date.parse("2026-12-22T10:22:30Z") }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
const build = (patch: Partial<RunningWork> = {}): RunningWork => ({ kind: "job", id: "asic-1", summary: "Stopwatch: chip build is running", projectRoot: "C:/p/stopwatch", descriptorPath: "C:/p/stopwatch/s.nanomuck", startedAt: "2026-12-22T10:00:00Z", ...patch });
const runs = vi.fn(), project = vi.fn();
const show = (work: RunningWork[], open: string | null) => act(async () => root.render(<RunningStatus work={work} root={open} onRuns={runs} onProject={project} />));

it("leads to the runs of the open project, and back to another project", async () => {
  await show([build()], "c:\\P\\Stopwatch");
  expect(host.textContent).toBe("● running");
  await act(async () => host.querySelector("button")!.click());
  expect([runs.mock.calls.length, project.mock.calls.length]).toEqual([1, 0]);
  await show([build()], null);
  expect(host.textContent).toBe("● Stopwatch: chip build is running, 22 min so far");
  await act(async () => host.querySelector("button")!.click());
  expect(project).toHaveBeenCalledWith("C:/p/stopwatch/s.nanomuck");
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(host.textContent).toContain("23 min so far");
});

it("counts what else runs, is only text without a way back, and is gone when nothing runs", async () => {
  await show([build(), build({ id: "sim-2", summary: "Light: simulation is running" }), { kind: "native_tool", id: "embed-1", summary: "Magic is open" }], null);
  expect(host.textContent).toContain("and 1 more");
  expect(host.querySelector("button")!.getAttribute("aria-label")).toContain("Light: simulation is running");
  await show([build({ descriptorPath: undefined })], null);
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).toContain("Stopwatch");
  await show([{ kind: "native_tool", id: "embed-1", summary: "Magic is open" }], null);
  expect(host.textContent).toBe("");
});
