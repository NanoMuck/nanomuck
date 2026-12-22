// @vitest-environment jsdom
/**
 * FIX2, the analog measure panel (items 2 and 3 of the second independent look, at 1184264): its lists were the
 * platform's light ones in the dark theme and its controls took three rows with the close button on a row of its own;
 * a trace that had been inside the 2 % settling band for more than 100 us read `No settled level in the span`, because
 * the top asked for a tail flat to 1 %. Each test fails on that commit; e2e/wave-fix2.spec.ts measures the layout.
 */
import { afterEach, describe, expect, it } from "vitest";
import { edgeMetrics, levels } from "../query/measure-analog";
import { analogActions } from "../state/slices/analog";
import { measureActions } from "../state/slices/analog-measure";
import { csv, cursors, dispatch, mountAnalog, type Mounted } from "./analog-doc-support";
import { sample, secondOrderStep, uniform } from "./analog-support";
import { click } from "./doc-support";

// Vitest replaces CSS imports with an empty string, so the stylesheet is read from disk (see palette.test.ts).
// @ts-ignore
const { readFileSync } = await import("node:fs");
const waveCss = (readFileSync("src/wave/wave.css", "utf8") as string).split(String.fromCharCode(13)).join("");
/** The declarations of the first rule whose selector starts a line and begins with `selector`. */
const rule = (selector: string): string => {
  const start = waveCss.indexOf(`\n${selector}`);
  expect(start, `the rule ${selector}`).toBeGreaterThanOrEqual(0);
  return waveCss.slice(waveCss.indexOf("{", start) + 1, waveCss.indexOf("}", start));
};

/** The step of the RLC example: 52.7 % overshoot, inside 2 % of its final value from about 0.3 ms on. */
const WN = 60500;
const X = uniform(10001, 0, 500e-6);
const Y = sample(X, secondOrderStep(0.2, WN));

describe("FIX2-3 the settled level and the settling band are one criterion", () => {
  it("FIX2-3 a span that ends at 450 us has a top: the whole tail is inside the 2 % band", () => {
    const r = edgeMetrics(X, Y, { from: 0, to: 450e-6 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Math.abs(r.top - 1)).toBeLessThan(0.01);
    expect(r.settling!).toBeGreaterThan(270e-6);
    expect(r.settling!).toBeLessThan(340e-6);
    // The tail still moves by more than 1 % in all: that was the old, stricter test, and the other levels keep it.
    expect(levels(X, Y, { from: 0, to: 450e-6 })).toMatchObject({ ok: false, reason: "no-settled-level" });
  });

  it("FIX2-3 the chosen band decides both: 1 % refuses that tail, 5 % accepts an earlier one", () => {
    expect(edgeMetrics(X, Y, { from: 0, to: 450e-6, settlePercent: 1 })).toMatchObject({ ok: false, reason: "no-settled-level" });
    expect(edgeMetrics(X, Y, { from: 0, to: 300e-6 })).toMatchObject({ ok: false, reason: "no-settled-level" });
    expect(edgeMetrics(X, Y, { from: 0, to: 300e-6, settlePercent: 5 }).ok).toBe(true);
    // A tail that moves one-sidedly out of the band is refused too: the band is on either side of the top.
    const x = uniform(101, 0, 1);
    const late = sample(x, (t) => (t < 0.05 ? 0 : t < 0.95 ? 1 : 1.03));
    expect(edgeMetrics(x, late, {})).toMatchObject({ ok: false, reason: "no-settled-level" });
  });

  it("FIX2-3 the panel prints the criterion with the chosen band, and says why when there is no level", async () => {
    mounted = await mountAnalog({ source: csv("time,v(out)", Array.from(X, (t, i) => [t, Y[i]!])), sourceName: "rlc.csv" });
    const m = mounted;
    await dispatch(m, analogActions.select("v(out)"), measureActions.open("edge"));
    await cursors(m, 0, 450e-6);
    const value = (id: string) => m.host.querySelector(`.wave-measure tr[data-reading="${id}"] .wave-measure-value`)!.textContent;
    const definition = () => m.host.querySelector(".wave-measure-definition")!.textContent!;
    expect(value("settling")).toMatch(/^[0-9.]+ µs$/);
    expect(definition()).toContain("Settled when that tail stays within top ± 2 % (settling band).");
    await dispatch(m, measureActions.params({ settle: 1 }));
    expect(value("settling")).toBe("No settled level in the span");
    expect(definition()).toContain("within top ± 1 % (settling band)");
    expect(m.host.querySelector('.wave-measure tr[data-reading="top"]')!.textContent).toContain("The tail leaves top ± 1 %. Move cursor B later or widen the band.");
  });
});

let mounted: Mounted | undefined;
afterEach(async () => { await mounted?.unmount(); mounted = undefined; });

describe("FIX2-2 the measure panel is compact and follows the theme", () => {
  it("FIX2-2 the close button stands beside the controls, not on a row of its own, and keeps its name", async () => {
    mounted = await mountAnalog({ source: csv("time,v(out)", Array.from(X, (t, i) => [t, Y[i]!])), sourceName: "rlc.csv" });
    const m = mounted;
    await dispatch(m, analogActions.select("v(out)"), measureActions.open("edge"));
    const head = m.host.querySelector(".wave-measure-head")!;
    expect([...head.children].map((child) => child.className)).toEqual(["wave-measure-fields", "wave-tool wave-measure-close"]);
    expect(head.querySelectorAll(".wave-measure-fields select")).toHaveLength(5);
    const close = head.querySelector<HTMLButtonElement>(".wave-measure-close")!;
    expect(close.getAttribute("aria-label")).toBe("Close measure panel");
    expect(close.title).toBe("Close measure panel");
    // The span and the definition share one block.
    expect(m.host.querySelectorAll(".wave-measure-about > p")).toHaveLength(2);
    await click(close);
    expect(m.host.querySelector(".wave-measure")).toBeNull();
  });

  it("FIX2-2 the head keeps one row in view and the lists and fields take the theme's colours", () => {
    expect(rule(".wave-measure-head {\n  position: sticky")).toContain("flex-wrap: nowrap");
    for (const selector of [".wave-root :where(select, input:not([type])", ".wave-root :where(select option"]) {
      expect(rule(selector)).toContain("background: var(--wave-ruler)");
      expect(rule(selector)).toContain("color: var(--wave-text)");
    }
  });
});
