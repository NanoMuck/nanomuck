import { describe, expect, it } from "vitest";
import { aboutLayout, addRectangle, parseMagic, withLines } from "./magicFile";

const PARTS = `magic
tech sky130A
magscale 1 2
timestamp 1
<< metal1 >>
rect 0 0 100 40
tri 0 0 10 10 ne
use nfet  nfet_0
timestamp 1
transform 1 0 5438 0 1 377
box -211 -410 211 410
use pfet  pfet_0
timestamp 1
transform 0 -1 1000 1 0 2000
box 0 0 10 30
use res  res_0
array 0 3 200 0 1 500
timestamp 1
transform 1 0 0 0 -1 0
box 0 0 100 300
<< labels >>
rlabel metal1 0 0 0 0 1 out
<< end >>
`;

describe("a Magic layout", () => {
  it("has its parts at their place, also turned, mirrored and repeated ones", () => {
    const layout = parseMagic(PARTS);
    expect(layout.parts).toEqual([
      { line: 7, cell: "nfet", name: "nfet_0", count: 1, x1: 5227, y1: -33, x2: 5649, y2: 787 },
      { line: 11, cell: "pfet", name: "pfet_0", count: 1, x1: 970, y1: 2000, x2: 1000, y2: 2010 },
      { line: 15, cell: "res", name: "res_0", count: 8, x1: 0, y1: -800, x2: 700, y2: 0 },
    ]);
    expect(layout.rectangles).toHaveLength(1); // a part is no shape that could be chosen
    expect(layout.micrometres).toBe(0.005);
    expect(aboutLayout(layout)).toBe("10 parts inside: their outlines and names are drawn here. Open in native Magic to see and change them. Not drawn here: 1 slanted shape and 1 label.");
    expect(aboutLayout(parseMagic("magic\ntech sky130A\n<< metal1 >>\nrect 0 0 1 1\n<< end >>\n"))).toBe("");
  });

  it("the unit is only said for a technology that is known", () => {
    expect(parseMagic("magic\ntech gf180mcuD\nmagscale 1 10\n").micrometres).toBeCloseTo(0.005);
    expect(parseMagic("magic\ntech sky130A\n").micrometres).toBe(0.01);
    expect(parseMagic("magic\ntech scmos\nmagscale 1 2\n").micrometres).toBeNull();
  });

  it("a new shape stands with the shapes, never between the lines of a part", () => {
    const shape = { x1: 1, y1: 2, x2: 3, y2: 4 };
    expect(withLines(PARTS, (lines) => { expect(addRectangle(lines, "metal1", shape)).toBe(7); })).toBe(PARTS.replace("10 10 ne\n", "10 10 ne\nrect 1 2 3 4\n"));
    expect(withLines(PARTS, (lines) => { addRectangle(lines, "metal2", shape); })).toBe(PARTS.replace("use nfet", "<< metal2 >>\nrect 1 2 3 4\nuse nfet"));
    expect(withLines("magic\r\ntech t\r\n", (lines) => { addRectangle(lines, "poly", shape); })).toBe("magic\r\ntech t\r\n<< poly >>\r\nrect 1 2 3 4\r\n");
  });
});
