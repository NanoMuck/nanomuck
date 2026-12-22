import { describe, expect, it } from "vitest";
import { makeLibrary } from "./library";
import { Machine } from "./simulate";

describe("smoke", () => {
  it("builds and runs a gate from Nand", () => {
    const lib = makeLibrary({});
    const built = Machine.build("CHIP Imply { IN a, b; OUT out; PARTS: Nand(a=a, b=b, out=n); Nand(a=a, b=n, out=out); }", lib);
    expect(built.diagnostics).toEqual([]);
    const m = built.machine!;
    for (const [a, b, out] of [[0, 0, 1], [0, 1, 1], [1, 0, 0], [1, 1, 1]]) {
      m.set("a", a); m.set("b", b); m.eval();
      expect(m.get("out"), `${a} implies ${b}`).toBe(out);
    }
  });
  it("runs a toggler", () => {
    const lib = makeLibrary({});
    const built = Machine.build("CHIP Toggle { IN ; OUT out; PARTS: DFF(in=next, out=out); Not(in=out, out=next); }", lib);
    expect(built.diagnostics).toEqual([]);
    const m = built.machine!;
    expect(m.get("out")).toBe(0);
    m.step();
    expect(m.get("out")).toBe(1);
    m.step();
    expect(m.get("out")).toBe(0);
  });
  it("uses reference chips", () => {
    const lib = makeLibrary({});
    const built = Machine.build("CHIP Z { IN a[16], b[16]; OUT s[16]; PARTS: Add16(a=a, b=b, out=s); }", lib);
    expect(built.diagnostics).toEqual([]);
    const m = built.machine!;
    m.set("a", 40000); m.set("b", 30000); m.eval();
    expect(m.get("s")).toBe(70000 - 65536);
  });
});
