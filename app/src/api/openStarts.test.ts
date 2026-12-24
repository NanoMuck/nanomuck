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

  it("one that only reads starts nothing", async () => {
    await countStart(undefined, async () => 1);
    await countStart({ method: "get" }, async () => 1);
    expect(mayBeStarting()).toBe(false);
  });
});
