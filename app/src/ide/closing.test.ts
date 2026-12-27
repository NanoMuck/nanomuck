import { describe, expect, it, vi } from "vitest";
import type { Answer, Question } from "./ask";
import { closer, runLines, runQuestion, type Closing } from "./closing";
import type { RunningWork } from "./runningWork";

const build: RunningWork = { kind: "job", id: "asic-7", summary: "Stopwatch: chip build is running", startedAt: "2026-12-22T10:00:00Z" };
const NOW = Date.parse("2026-12-22T10:22:30Z");
function window_(patch: Partial<Closing> = {}, ...answers: Answer[]) {
  const asked: Question[] = [];
  const deps: Closing = { file: () => null, forms: () => [], tool: () => null, ask: async question => { asked.push(question); return answers.shift() ?? "no"; }, askFile: async () => "cancel",
    save: vi.fn(async () => undefined), showTool: vi.fn(), close: vi.fn(async () => undefined), ...patch };
  return { deps, asked, press: closer(() => deps) };
}

describe("closing the window", () => {
  it("closes without a question when there is nothing to ask", async () => {
    const { deps, asked, press } = window_({ runs: async () => [] });
    expect(await press()).toBe("closed");
    expect(asked).toEqual([]);
    expect(deps.close).toHaveBeenCalledWith("finish");
  });

  it("asks about the tool, the run and last the unsaved things, and does nothing before the last answer", async () => {
    const all = { tool: () => "Magic", runs: async () => [build], forms: () => ["Project settings"], file: () => "rtl/a.v" };
    const { deps, asked, press } = window_(all, "other", "other", "yes");
    expect(await press()).toBe("closed");
    expect(asked.map(question => question.title)).toEqual(["Magic is still open", "A chip build is running", "Unsaved changes"]);
    expect(asked[2]!.list).toEqual(["Project settings", "rtl/a.v"]);
    expect(deps.close).toHaveBeenCalledWith("stop");
    for (const answers of [["no"], ["other", "no"], ["other", "yes", "no"]] as Answer[][]) {
      const held = window_(all, ...answers);
      expect(await held.press()).toBe("stayed");
      expect(held.asked).toHaveLength(answers.length);
      expect([held.deps.close, held.deps.save].map(call => vi.mocked(call).mock.calls.length)).toEqual([0, 0]);
    }
  });

  it("goes back to the tool, and lets a run go on", async () => {
    const back = window_({ tool: () => "Magic" }, "yes");
    expect(await back.press()).toBe("stayed");
    expect(back.deps.showTool).toHaveBeenCalledTimes(1);
    const on = window_({ runs: async () => [build] }, "yes");
    expect(await on.press()).toBe("closed");
    expect(on.deps.close).toHaveBeenCalledWith("finish");
  });

  it("saves the open file, and stays when that fails", async () => {
    const good = window_({ file: () => "rtl/a.v", askFile: async () => "save" });
    expect(await good.press()).toBe("closed");
    expect(good.deps.save).toHaveBeenCalledTimes(1);
    const full = window_({ file: () => "rtl/a.v", askFile: async () => "save", save: async () => { throw new Error("The disk is full."); } });
    expect(await full.press()).toBe("stayed");
    expect(full.deps.close).not.toHaveBeenCalled();
  });

  it("does nothing at a second press while it asks, and starts again while it waits", async () => {
    let answer: (value: Answer) => void = () => undefined;
    const slow = window_({ tool: () => "Magic", ask: vi.fn(() => new Promise<Answer>(done => { answer = done; })) });
    const first = slow.press();
    expect(await slow.press()).toBe("stayed");
    expect(slow.deps.ask).toHaveBeenCalledTimes(1);
    answer("other");
    expect(await first).toBe("closed");

    let hang = true;
    const stuck = window_({ file: () => "rtl/a.v", askFile: async () => hang ? "save" : "discard", save: () => new Promise<void>(() => undefined) });
    void stuck.press();
    await Promise.resolve(); await new Promise(done => setTimeout(done));
    hang = false;
    expect(await stuck.press()).toBe("closed");
    expect(stuck.deps.close).toHaveBeenCalledTimes(1);
  });
});

describe("the question about what runs", () => {
  it("names each run with its time, at most five", () => {
    expect(runLines([build], NOW)).toEqual(["Stopwatch: chip build is running, 22 min so far"]);
    expect(runLines([{ ...build, startedAt: "2026-12-22T08:17:00Z" }], NOW)).toEqual(["Stopwatch: chip build is running, 2 h 5 min so far"]);
    expect(runLines([{ ...build, startedAt: undefined }], NOW)).toEqual(["Stopwatch: chip build is running"]);
    expect(runLines(Array.from({ length: 8 }, () => build), NOW)).toHaveLength(6);
    expect(runLines(Array.from({ length: 8 }, () => build), NOW).at(-1)).toBe("And 3 more");
  });
  it("puts the time behind a sentence that has a full stop, without the full stop in the middle", () => {
    expect(runLines([{ kind: "job", id: "t", summary: "The tests of Demo are running.", startedAt: build.startedAt }], NOW)).toEqual(["The tests of Demo are running, 22 min so far"]);
    expect(runLines([{ kind: "job", id: "t", summary: "The tests of Demo are running." }], NOW)).toEqual(["The tests of Demo are running."]);
  });
  it("does not call a run running that only waits for Linux to start", () => {
    const starting: RunningWork = { kind: "job", id: "start-1", summary: "alpha: RTL simulation is starting" }, chip = { ...starting, id: "start-2", summary: "alpha: chip build is starting" };
    const asked = runQuestion([starting])!;
    expect(asked).toMatchObject({ yes: "finish", other: "stop", question: { title: "A run is just starting", list: ["alpha: RTL simulation is starting"], yes: "Continue in the background", other: "Stop the run and close", danger: "other" } });
    expect(asked.question.message).toBe("Nothing has run yet: NanoMuck still asks Linux for the tools. In the background it waits for the answer, also when that takes long, and then does the run.");
    expect(runQuestion([starting, chip])!.question).toMatchObject({ title: "A chip build is just starting", other: "Stop the build and close" });
    for (const other of [{ ...starting, id: "sim-1", summary: "alpha: RTL simulation is running" }, build]) expect(runQuestion([starting, other])!.question.title).toMatch(/ is running$/);
    expect(runQuestion([starting], true)!.question).toMatchObject({ title: "A run is just starting", message: "Closing the window stops the run.", yes: "Stop the run and close" });
  });
  it("uses the word that fits, and offers no background when the service ends with the window", () => {
    expect(runQuestion([build])!.question.message).toMatch(/^Stop the build, or let it continue in the background\?/);
    expect(runQuestion([{ kind: "job", id: "sim-1", summary: "alpha: simulation is running" }])!.question.other).toBe("Stop the run and close");
    const only = runQuestion([build], true)!;
    expect([only.yes, only.other, only.question.yes]).toEqual(["stop", undefined, "Stop the build and close"]);
  });
  it("cannot stop an installation, and says when nobody knows; a tool and a terminal do not count here", () => {
    expect(runQuestion([{ kind: "toolchain_install", id: "t", summary: "Installing the tools" }])).toMatchObject({ yes: "finish", question: { yes: "Close" } });
    expect(runQuestion([{ kind: "toolchain_install", id: "t", summary: "Installing the tools" }])!.other).toBeUndefined();
    expect(runQuestion([{ kind: "toolchain_install", id: "t", summary: "Installing the tools" }])!.question.message).toBe("It finishes this in the background and then ends.");
    expect(runQuestion([{ kind: "toolchain_install", id: "t", summary: "Installing the tools" }], true)!.question.message).toBe("Closing the window stops this. You can go on with it at the next start.");
    expect(runQuestion([{ kind: "unknown", id: "u", summary: "" }])!.question.title).toBe("Something may still run");
    expect(runQuestion([{ kind: "native_tool", id: "n", summary: "" }, { kind: "terminal", id: "x", summary: "" }])).toBeNull();
  });
});
