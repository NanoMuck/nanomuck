import { afterEach, describe, expect, it } from "vitest";
import { answer, openQuestion, withdraw } from "./ask";
import { askToStop, lasted } from "./askToStop";

const now = Date.parse("2026-12-22T12:00:00Z"), ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
afterEach(() => withdraw());

describe("stopping a run", () => {
  it("asks nothing for a run that has just begun, waits or has no time", async () => {
    for (const startedAt of [ago(0.5), null, undefined, "soon"]) expect(await askToStop({ label: "chip build", startedAt }, now)).toBe(true);
    expect(openQuestion()).toBeNull();
  });
  it("asks once for a long one and says how long it has run", async () => {
    const first = askToStop({ label: "chip build", startedAt: ago(20) }, now);
    expect(openQuestion()).toMatchObject({ title: "Stop the chip build?", message: "It has run for 20 minutes. Its result is lost and it cannot go on from here.", yes: "Stop it", no: "Keep it running" });
    answer("no");
    expect(await first).toBe(false);
    const second = askToStop({ label: "chip build", startedAt: ago(20) }, now);
    answer("yes");
    expect(await second).toBe(true);
  });
  it("says the time in words that are read at once", () => {
    expect([1, 59, 60, 125].map(minutes => lasted(minutes * 60_000))).toEqual(["1 minute", "59 minutes", "1 h", "2 h 5 min"]);
  });
});
