import { describe, expect, it } from "vitest";
import { clockNote, clockWords, followClock, usualPeriod, withUsualClock } from "./clockPeriod";

describe("the clock period of a chip", () => {
  it("starts with what the examples of each process use, and with that of SKY130 for one that is not known", () => {
    expect(["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l", "asap7", "", "my_kit"].map(usualPeriod)).toEqual([10, 25, 20, 20, 0.5, 10, 10]);
  });

  it("says the period as a frequency", () => {
    expect([10, 1, 12.9, 25, 3, 0.5].map(clockWords)).toEqual(["100 MHz", "1000 MHz", "77.5 MHz", "40 MHz", "333 MHz", "2000 MHz"]);
    for (const nothing of [0, -1, NaN, null, undefined]) expect(clockWords(nothing)).toBe("");
  });

  it("warns before a wish that is far beyond the process, and refuses nothing", () => {
    expect(clockNote("sky130A", 1)).toBe("1000 MHz is very fast for sky130A. A usual clock there is 100 MHz (10 ns), so the build will probably not reach this one. Check the timing before layout: it takes seconds.");
    expect(clockNote("gf180mcuD", 8)).toContain("40 MHz (25 ns)");
    expect(clockNote("asap7", 0.1)).toBe("10000 MHz is very fast for asap7. A usual clock there is 2000 MHz (0.5 ns), so the build will probably not reach this one."); // this flow has no timing check
    for (const [kit, ns] of [["sky130A", 10], ["sky130A", 5], ["gf180mcuD", 25], ["ihp-sg13g2", 20], ["asap7", 0.5], ["my_kit", 1], ["", 1]] as const) expect(clockNote(kit, ns), `${kit} ${ns}`).toBeNull();
    expect(clockNote("sky130A", null)).toBeNull();
  });

  it("gives a new part for the chip the period of its process, not the smallest number that is allowed", () => {
    expect(withUsualClock({ flow: "librelane", pdk: "", clock: { port: "", periodNs: 1 } })).toEqual({ flow: "librelane", pdk: "", clock: { port: "", periodNs: 10 } });
    expect(withUsualClock({ pdk: "gf180mcuD", clock: { port: "clk", periodNs: 1 } }).clock).toEqual({ port: "clk", periodNs: 25 });
  });

  it("follows the process while nobody has typed a period", () => {
    const at = (pdk: string, periodNs: number) => ({ pdk, clock: { port: "clk", periodNs } });
    expect(followClock(at("", 10), at("gf180mcuD", 10)).clock.periodNs).toBe(25);
    expect(followClock(at("gf180mcuD", 25), at("asap7", 25)).clock.periodNs).toBe(0.5);
    expect(followClock(at("sky130A", 12), at("gf180mcuD", 12)).clock.periodNs).toBe(12); // typed
    const typed = at("sky130A", 7);
    expect(followClock(at("sky130A", 10), typed)).toBe(typed); // the period itself was changed
    expect(followClock(undefined, typed)).toBe(typed);
  });

  it("keeps a typed period, also when it is the usual one of the process before", () => {
    const at = (pdk: string, periodNs: number) => ({ pdk, clock: { port: "clk", periodNs } }), typed = { current: false };
    expect(followClock(at("", 10), at("", 25), typed).clock.periodNs).toBe(25); // typed, before the process was chosen
    expect(followClock(at("", 25), at("gf180mcuD", 25), typed).clock.periodNs).toBe(25);
    expect(followClock(at("gf180mcuD", 25), at("sky130A", 25), typed).clock.periodNs).toBe(25); // it became 10
    const nobody = { current: false };
    expect(followClock(at("", 10), at("gf180mcuD", 10), nobody).clock.periodNs).toBe(25);
    expect(followClock(at("gf180mcuD", 25), at("sky130A", 25), nobody).clock.periodNs).toBe(10);
    expect(nobody.current).toBe(false); // what the process brought was not typed
  });
});
