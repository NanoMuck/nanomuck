import { describe, expect, it } from "vitest";
import { followPins, freePlace, GRID, joined, nets, sheetView, zoomView, type Line, type Point } from "./schematicParts";

const view = { x: 0, y: -220, w: 760, h: 560 };
/** The part takes 30 to each side; its words stand above or beside it. */
const apart = (a: Point, b: Point) => Math.abs(a.x - b.x) >= 100 || Math.abs(a.y - b.y) > 60;

describe("the place of a new part", () => {
  it("is free, on the grid and beside the last one", () => {
    const parts: Point[] = [];
    for (let count = 0; count < 40; count += 1) {
      const next = freePlace(parts, [], view);
      expect([Math.abs(next.x % GRID), Math.abs(next.y % GRID)]).toEqual([0, 0]);
      expect(parts.every((part) => apart(part, next)), `part ${count}`).toBe(true); // at 60 the pins of two parts would meet, and that connects them
      parts.push(next);
    }
    expect(new Set(parts.slice(0, 5).map((part) => part.y)).size).toBe(1);
  });

  it("is not on a wire, also not in the middle of a long one", () => {
    const wires = [{ a: { x: -500, y: -150 }, b: { x: 2000, y: -150 } }, { a: { x: 90, y: -400 }, b: { x: 90, y: 400 } }];
    const { x, y } = freePlace([], wires, view);
    expect(Math.abs(y + 150)).toBeGreaterThan(30);
    expect(Math.abs(x - 90)).toBeGreaterThan(30);
  });
});

describe("the part of the sheet that is shown", () => {
  it("is the usual page, and larger when parts stand outside of it", () => {
    expect(sheetView([])).toEqual(view);
    expect(sheetView([{ x: 300, y: 0 }])).toEqual(view);
    const large = sheetView([{ x: 300, y: 0 }, { x: 1500, y: 600 }]);
    expect([large.x, large.y]).toEqual([0, -220]);
    expect(large.x + large.w).toBeGreaterThan(1530);
    expect(large.y + large.h).toBeGreaterThan(630);
  });
  it("does not hold an empty page when all parts stand far away", () => {
    const far = sheetView([{ x: 5000, y: 5000 }]);
    expect(far).toEqual({ x: 4620, y: 4720, w: 760, h: 560 });
  });
  it("keeps the place under the mouse while it gets larger or smaller", () => {
    const near = zoomView(view, 0.5, { x: 190, y: -80 });
    expect(near).toEqual({ x: 95, y: -150, w: 380, h: 280 });
  });
});

const at = (x: number, y: number): Point => ({ x, y });
const wire = (ax: number, ay: number, bx: number, by: number): Line => ({ a: at(ax, ay), b: at(bx, by) });

describe("what is connected", () => {
  it("wires meet at their ends and at a pin or an end that lies on them, not where they only cross", () => {
    expect(nets([at(0, 0), at(50, 0), at(100, 0), at(50, 80), at(300, 0)], [wire(0, 0, 100, 0), wire(50, 40, 50, 80), wire(20, -20, 20, 20)])).toEqual([0, 0, 0, 3, 4, 0, 3, 7]);
    expect(nets([at(0, 0)], [wire(0, 0, 100, 0), wire(50, 0, 50, 80)])).toEqual([0, 0, 0]);
    expect(nets([{ ...at(0, 0), net: "GND" }, at(10, 0), { ...at(500, 0), net: "GND" }], [])).toEqual([0, 1, 0]);
  });

  it("finds the nets that became one, also when wires were added since", () => {
    expect(joined([0, 1, 2, 0], [0, 0, 2, 0, 2])).toEqual([[0, 1]]);
    expect(joined([0, 1, 2], [0, 1, 2])).toEqual([]);
  });
});

describe("the wires at a part that moves", () => {
  const by = at(0, 50);
  it("come along with their ends", () => {
    expect(followPins([wire(0, 0, 100, 0), wire(200, 0, 100, 0)], [at(100, 0)], [at(0, 0)], by)).toEqual({ wires: [wire(0, 0, 100, 50), wire(200, 0, 100, 50)], more: [] });
  });
  it("stay where something else would lose them, and one more leads to the pin", () => {
    const line = [wire(0, 0, 100, 0)], more = [wire(100, 0, 100, 50)];
    expect(followPins(line, [at(100, 0)], [at(100, 0)], by)).toEqual({ wires: line, more }); // the pin of another part at the same place
    expect(followPins(line, [at(100, 0)], [at(60, 0)], by)).toEqual({ wires: line, more }); // one on the way
    expect(followPins(line, [at(60, 0)], [], by)).toEqual({ wires: line, more: [wire(60, 0, 60, 50)] }); // the wire goes on at both sides
    expect(followPins([wire(100, 0, 100, 0)], [at(100, 0)], [at(100, 0)], by)).toEqual({ wires: more, more: [] });
  });
});
