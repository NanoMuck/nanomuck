import { describe, expect, it } from "vitest";
import { parseMagic } from "./LayoutEditor";

describe("parseMagic", () => {
  it("reads Magic layer sections and rectangles", () => {
    const layout = parseMagic("magic\ntech sky130A\n<< poly >>\nrect 10 20 30 40\n<< end >>\n");
    expect(layout.layers).toEqual(["poly"]);
    expect(layout.rectangles[0]).toMatchObject({ layer: "poly", x1: 10, y2: 40 });
  });
});
