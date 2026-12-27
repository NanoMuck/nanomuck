// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MonteCarloViewer } from "./MonteCarloViewer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLElement;
afterEach(() => host.remove());
const show = async (source: string) => {
  host = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(host).render(<MonteCarloViewer source={source} />));
};
const choose = (value: string) => act(async () => {
  const list = host.querySelector("select")!;
  list.value = value;
  list.dispatchEvent(new Event("change", { bubbles: true }));
});

const one = (signal: string, extra: object = {}) =>
  ({ mean: 0.3, stddev: 0.01, minimum: 0.289, maximum: 0.304, signal, statistic: "maximum", ...extra });
const records = [
  { sample: 1, seed: 11, passed: false, measurements: { top: 0.289, average: 0.2224 } },
  { sample: 2, seed: 12, passed: true, measurements: { top: 0.304, average: 0.1 } },
];
const report = (summary: object) => JSON.stringify({
  seed: 7, variation: "tolerance", samples: 2, passed: 1, note: "Only an estimate.", summary, records,
});
const LIMITED = report({
  top: one("v(in)", { unit: "V", limits: { minimum: 0.1, maximum: 0.306 }, inside: 2, where: "highest value of the whole run" }),
  average: one("v(in)", { unit: "V", limits: { minimum: null, maximum: 0.2 }, inside: 1, where: "mean of the whole run" }),
});
const row = (sample: number) => [...host.querySelectorAll("tr")[sample].children].map(cell => cell.textContent);

describe("the Monte Carlo report", () => {
  it("the word belongs to the shown value, and the whole sample has a word of its own", async () => {
    await show(LIMITED);
    expect(row(0)).toEqual(["Sample", "Seed", "top", "Its limits", "Whole sample"]);
    expect(row(1)).toEqual(["1", "11", "0.289000 V", "inside", "outside: average"]);
    expect(row(2)).toEqual(["2", "12", "0.304000 V", "inside", "passed"]);
    await choose("average");
    expect(row(1)).toEqual(["1", "11", "0.222400 V", "outside", "outside: average"]);
    expect(row(2)).toEqual(["2", "12", "0.100000 V", "inside", "passed"]);
  });

  it("without any limit it says measured and not passed", async () => {
    const none = { limits: { minimum: null, maximum: null } };
    await show(report({ top: one("v(in)", none), average: one("v(in)", none) }));
    expect(host.querySelector(".mc-summary")!.textContent).toContain("2 measured, no limits set");
    expect(host.textContent).not.toContain("Pass fraction");
    expect(row(2)).toEqual(["2", "12", "0.304000", "no limit", "not checked"]);
  });

  it("a limit of zero is a limit", async () => {
    await show(report({ top: one("v(in)", { limits: { minimum: 0, maximum: null } }), average: one("v(in)", { limits: { minimum: null, maximum: null } }) }));
    expect(host.textContent).toContain("Pass fraction: 1/2");
  });

  it("a near limit is a line in the picture, a far one stands at the edge", async () => {
    await show(LIMITED);
    expect(host.textContent).toContain("highest value of the whole run");
    expect([...host.querySelectorAll("svg text")].map(text => text.textContent)).toEqual(
      expect.arrayContaining(["← at least 0.1 V", "at most 0.306 V"]));
    expect(host.querySelectorAll("line.mc-limit")).toHaveLength(1);
    // The words of the limits stand above the bars and their numbers, and inside the picture.
    const texts = [...host.querySelectorAll<SVGTextElement>("svg text")], y = (text: SVGTextElement) => Number(text.getAttribute("y"));
    const words = texts.filter(text => /at (least|most)/.test(text.textContent!)).map(y), top = Number(host.querySelector("svg")!.getAttribute("viewBox")!.split(" ")[1]);
    expect(Math.max(...words)).toBeLessThan(Math.min(...texts.filter(text => /^\d+$/.test(text.textContent!)).map(y)) - 12);
    expect(Math.min(...words)).toBeGreaterThan(top + 9);
  });

  it("a report from before the limits were kept says only what it knows", async () => {
    await show(report({ top: one("v(in)"), average: one("v(in)") }));
    expect(row(0)).toEqual(["Sample", "Seed", "top", "Whole sample"]);
    expect(row(1)).toEqual(["1", "11", "0.289000", "outside the limits"]);
    expect(row(2)).toEqual(["2", "12", "0.304000", "passed"]);
  });

  it("a value without limits is not called inside", async () => {
    await show(report({
      top: one("v(in)", { unit: "V", limits: { minimum: null, maximum: null } }),
      average: one("v(in)", { unit: "V", limits: { minimum: null, maximum: 0.2 } }),
    }));
    expect(row(1)).toEqual(["1", "11", "0.289000 V", "no limit", "outside: average"]);
  });
});
