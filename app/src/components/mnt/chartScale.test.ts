import { describe, expect, it } from "vitest";
import { flat, logMarks, marks, percentTop, valueText } from "./chartScale";

const texts = (min: number, max: number, count?: number) => marks(min, max, count).at.map(mark => mark.text);

describe("the marks of an axis", () => {
  it.each([
    [0, 4.26, ["0", "1", "2", "3", "4"]],
    [0, 100, ["0", "20", "40", "60", "80", "100"]],
    [266, 1064, ["400", "600", "800", "1000"]],
    [531.78, 531.9, ["531.80", "531.85", "531.90"]],
    [1549.9999, 1550.0001, ["1549.99990", "1549.99995", "1550.00000", "1550.00005", "1550.00010"]],
    [-12.5, -2.4, ["-10", "-5"]],
    [0, 0.004, ["0", "0.001", "0.002", "0.003", "0.004"]],
    [-1e-9, 1e-9, ["-1e-9", "-5e-10", "0", "5e-10", "1e-9"]],
    [1e18, 3e18, ["1e18", "1.5e18", "2e18", "2.5e18", "3e18"]],
    [0, 12_000_000, ["0", "5e6", "1e7"]],
    [5, 5, ["5"]],
    [0, 0, ["0"]],
  ])("%d to %d", (min, max, expected) => expect(texts(min, max)).toEqual(expected));

  it("no two marks look alike and all lie between the ends, whatever the span", () => {
    for (const middle of [0, 1, 532, 1064, 1550, 2.4e18, 3e-9]) for (let power = -11; power <= 3; power += 1) {
      const half = (Math.abs(middle) || 1) * 3.7 * 10 ** power, at = marks(middle - half, middle + half).at;
      expect(new Set(at.map(mark => mark.text)).size, `${middle} ± ${half}`).toBe(at.length);
      expect(at.length).toBeGreaterThan(1); expect(at.length).toBeLessThan(7);
      for (const mark of at) { expect(Math.abs(mark.value - middle)).toBeLessThanOrEqual(half * 1.0001); expect(Math.abs(Number(mark.text) - mark.value)).toBeLessThan(half * 1e-3); }
    }
  });

  it("two ends that differ only by the rounding of the computer are one value", () => {
    expect([flat(0.1 + 0.2, 0.3), flat(0, 0), flat(531.78, 531.9), flat(0, 1e-30)]).toEqual([true, true, false, false]);
    expect(texts(0.3, 0.1 + 0.2)).toEqual(["0.3"]);
  });

  it("logarithmic: powers of ten, and 2 and 5 between them when the span is small", () => {
    expect(logMarks(1e14, 1e20).map(mark => mark.text)).toEqual(["1e14", "1e16", "1e18", "1e20"]);
    expect(logMarks(3, 400).map(mark => mark.text)).toEqual(["5", "10", "20", "50", "100", "200"]);
    expect(logMarks(6, 9).map(mark => mark.text)).toEqual(["6", "7", "8", "9"]);
  });
});

it("an axis of percent ends at the next round number, and never above 100 because of rounding", () => {
  expect([4.26, 5, 23, 99.2, 100.00000001, 0, 1e-31].map(percentTop)).toEqual([5, 5, 25, 100, 100, 1e-6, 1e-6]);
});

it("a value is written as fine as a hundredth of the step", () => {
  expect([valueText(531.84271, 0.05), valueText(1.2611, 1), valueText(0.0000001, 1), valueText(4.2612e18, 1e18), valueText(1064, 200), valueText(-2.4, 5)]).toEqual(["531.8427", "1.26", "0", "4.26e18", "1064", "-2.4"]);
});
