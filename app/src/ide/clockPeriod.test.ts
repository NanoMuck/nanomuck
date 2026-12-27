import { describe, expect, it } from "vitest";
import { clockNote, clockWords, followClock, usualPeriod, withUsualClock } from "./clockPeriod";

describe("the clock period of a chip", () => {
  it("starts with what the examples of each process use, and with that of SKY130 for one that is not known", () => {
    expect(["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l", "asap7", "", "my_kit"].map(usualPeriod)).toEqual([10, 25, 20, 20, 0.5, 10, 10]);
  });

  it("says the period as a frequency", () => {
    expect([10, 1, 12.9, 25, 3, 0.5, 0.025, 2000].map(period => clockWords(period))).toEqual(["100 MHz", "1 GHz", "77.5 MHz", "40 MHz", "333 MHz", "2 GHz", "far too fast for any chip here", "0.5 MHz"]);
    for (const nothing of [0, -1, NaN, null, undefined]) expect(clockWords(nothing)).toBe("");
    // Just below 1 GHz it was "1000 MHz", and a very slow clock was "3.33e-7 MHz".
    expect([1000 / 999.96, 1000 / 999.4, 1.004, 1e6, 3e9].map(period => clockWords(period))).toEqual(["1 GHz", "999 MHz", "996 MHz", "1 kHz", "0.000333 kHz"]);
  });

  it("never says a clock that a chip has to keep too fast", () => {
    expect([12.9, 0.54, 1000 / 999.96, 0.9999, 1250, 10].map(period => clockWords(period, "down"))).toEqual(["77.5 MHz", "1.85 GHz", "999 MHz", "1 GHz", "0.8 MHz", "100 MHz"]);
  });

  it("warns before a wish that is far beyond the process, and refuses nothing", () => {
    expect(clockNote("sky130A", 1)).toBe("1 GHz is very fast for sky130A. A usual clock there is 100 MHz (10 ns), so the build will probably not reach this one. Check the timing before layout: it needs much less time than a build.");
    expect(clockNote("sky130A", 0.025)).toContain("This clock is very fast for sky130A.");
    expect(clockNote("gf180mcuD", 8)).toContain("40 MHz (25 ns)");
    expect(clockNote("asap7", 0.1)).toBe("10 GHz is very fast for asap7. A usual clock there is 2 GHz (0.5 ns), so the build will probably not reach this one."); // this flow has no timing check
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
