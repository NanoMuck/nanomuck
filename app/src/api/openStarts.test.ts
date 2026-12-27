import { beforeEach, describe, expect, it } from "vitest";
import { countStart, forgetStarts, mayBeStarting } from "./openStarts";

beforeEach(forgetStarts);

describe("a request that may start something", () => {
  it("counts from the press until a moment after the answer", async () => {
    expect(mayBeStarting()).toBe(false);
    let answer = (_: string) => {};
    const sent = countStart({ method: "POST" }, () => new Promise<string>(done => { answer = done; }));
    expect(mayBeStarting()).toBe(true);
    expect(mayBeStarting(performance.now() + 600_000)).toBe(true); // Linux can take its time
    answer("started");
    expect(await sent).toBe("started");
    expect(mayBeStarting()).toBe(true); // the list of running work is only asked for now
    expect(mayBeStarting(performance.now() + 5001)).toBe(false);
  });

  it("one that failed counts no longer than one that worked", async () => {
    await expect(countStart({ method: "POST" }, () => Promise.reject(new Error("no answer")))).rejects.toThrow("no answer");
    expect(mayBeStarting(performance.now() + 5001)).toBe(false);
  });

  it("one that opens or saves something holds no window: nothing can run after it", async () => {
    for (const path of ["/api/v1/projects/open", "/api/v1/projects/file", "/api/v1/projects/file-ops", "/api/v1/projects/settings", "/api/v1/chip/plan", "/api/v1/updates/last-check", "/api/v1/projects/open?again=1"])
      void countStart({ method: "POST" }, () => new Promise<void>(() => undefined), path);
    expect(mayBeStarting()).toBe(false);
  });

  it("every other one counts, also one that nobody has thought of", async () => {
    for (const path of ["/api/v1/simulations", "/api/v1/flows/asic", "/api/v1/projects/openlane", "/api/v1/something/new", undefined]) {
      forgetStarts(); void countStart({ method: "POST" }, () => new Promise<void>(() => undefined), path);
      expect(mayBeStarting(), String(path)).toBe(true);
    }
  });

  it("one that only reads starts nothing", async () => {
    await countStart(undefined, async () => 1);
    await countStart({ method: "get" }, async () => 1);
    expect(mayBeStarting()).toBe(false);
  });
});
