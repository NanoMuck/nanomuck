import { describe, expect, it } from "vitest";
import { parseSchematic } from "./SchematicCanvas";

describe("parseSchematic", () => {
  it("reads Xschem components, values, and wires", () => {
    const parsed = parseSchematic([
      "v {xschem version=3.4.6 file_version=1.2}",
      "C {res.sym} 300 -100 1 0 {name=R1 value=1k m=1}",
      "N 270 -100 160 -100 {lab=in}",
    ].join("\n"));
    expect(parsed.components).toHaveLength(1);
    expect(parsed.components[0].properties).toMatchObject({ name: "R1", value: "1k" });
    expect(parsed.wires[0].a).toEqual({ x: 270, y: -100 });
  });
});
