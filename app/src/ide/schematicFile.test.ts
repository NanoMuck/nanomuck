import { describe, expect, it } from "vitest";
import { edited, onlyShown, partTo, propertyTo, readSheet, wireTo, withEntries } from "./schematicFile";

// @ts-ignore Node built-ins have no types here.
const { readFileSync, readdirSync } = await import("node:fs");
/** As Xschem 3.4.6 writes a sheet with parts from its own menu. */
const SPREAD = String.raw`v {xschem version=3.4.6 file_version=1.2}
G {}
K {}
V {}
S {.param text=\{a\}
N 1 1 2 2 \{name=no\}
}
E {}
B 2 600 0 900 200 {flags=graph
y1=0}
L 4 0 0 100 50 {}
P 4 3 0 0 10 10 0 0 {}
A 4 5 5 20 0 360 {}
T {Two
lines \{x\}} 10 20 0 0 0.4 0.4 {}
N 100 -200 100 -170 {
lab=IN}
C {devices/res.sym} 100 -140 0 0 {name=R1
value=1k
footprint=1206
device="a \\"b\\" c"
m=1}
C {devices/lab_pin.sym} 100 -200 0 0 {name=p1 sig_type=std_logic lab=IN}
[
v {xschem version=3.4.6 file_version=1.2}
C {res.sym} 1 1 0 0 {name=no}
]
C {devices/code_shown.sym} 300 0 0 0 {name=s1 only_toplevel=false value="
.tran 1n 1u
"}
`;

describe("an Xschem file", () => {
  it("is read whole, also over several lines", () => {
    const sheet = readSheet(SPREAD);
    expect(sheet.unread).toBeNull();
    expect(sheet.components.map(({ properties }) => properties.name)).toEqual(["R1", "p1", "s1"]);
    expect(sheet.components[0]).toMatchObject({ symbol: "devices/res.sym", x: 100, y: -140, line: 17, properties: { value: "1k", device: 'a "b" c', m: "1" } });
    expect(sheet.components[1].line).toBe(22);
    expect(SPREAD.slice(sheet.components[1].start, sheet.components[1].end)).toMatch(/^C \{devices\/lab_pin[\s\S]*\]\n$/); // with the symbol that belongs to it
    expect(sheet.components[2].properties.value).toBe("\n.tran 1n 1u\n");
    expect(sheet.wires).toEqual([expect.objectContaining({ a: { x: 100, y: -200 }, b: { x: 100, y: -170 }, properties: { lab: "IN" } })]);
    expect(sheet.drawn.map((item) => item.kind)).toEqual(["graph", "line", "line", "arc", "text"]);
    expect(sheet.drawn[4]).toMatchObject({ text: "Two\nlines {x}", points: [{ x: 10, y: 20 }] });
    const windows = readSheet(SPREAD.replaceAll("\n", "\r\n"));
    expect(windows.components.map(({ line }) => line)).toEqual(sheet.components.map(({ line }) => line));
    expect(readSheet("")).toEqual({ components: [], wires: [], drawn: [], unread: null });
  });

  it("every shipped drawing is read without a rest", () => {
    const files = (readdirSync("../examples", { recursive: true }) as string[]).filter((name) => name.endsWith(".sch"));
    expect(files.length).toBeGreaterThan(4);
    for (const name of files) {
      const text = readFileSync(`../examples/${name}`, "utf8") as string, sheet = readSheet(text);
      expect([name, sheet.unread]).toEqual([name, null]);
      expect(sheet.components.length + sheet.wires.length).toBe(text.match(/^[CN] /gm)?.length ?? 0);
    }
  });

  it("a change touches only its own place", () => {
    const { components: [r1], wires: [wire] } = readSheet(SPREAD);
    expect(edited(SPREAD, [...partTo(r1, { x: 110, y: -140 }), ...wireTo(wire, wire.a, { x: 110, y: -170 })]))
      .toBe(SPREAD.replace("res.sym} 100 -140", "res.sym} 110 -140").replace("N 100 -200 100 -170", "N 100 -200 110 -170"));
    expect(edited(SPREAD, [propertyTo(r1, "value", "2k")])).toBe(SPREAD.replace("value=1k", "value=2k"));
    expect(edited(SPREAD, [propertyTo(r1, "m", "4")])).toBe(SPREAD.replace("m=1}\n", "m=4}\n")); // behind a text with backslashes
    expect(edited(SPREAD, [propertyTo(r1, "lab", "x")])).toBe(SPREAD.replace("m=1}\n", "m=1 lab=x}\n"));
  });

  it("what is typed is read again as it was typed", () => {
    for (const value of ["", "10k", "PULSE(0 1 0 1n)", 'say "hi"', "{W*2}", "a\\b", "}", '"']) for (const name of ["value", "device", "note"]) {
      const next = edited(SPREAD, [propertyTo(readSheet(SPREAD).components[0], name, value)]), sheet = readSheet(next);
      expect(sheet.components[0].properties).toMatchObject({ name: "R1", m: "1", [name]: value });
      expect([sheet.unread, sheet.components.length]).toEqual([null, 3]);
    }
  });

  it("new entries stand at the end, with the line ends of the file", () => {
    expect(withEntries("a\r\nb", ["N"])).toBe("a\r\nb\r\nN\r\n");
    expect(withEntries("", ["N"])).toBe("N\n");
    expect(withEntries("a", [])).toBe("a");
  });
});

describe("a sheet is only shown", () => {
  const why = (text: string) => onlyShown(readSheet(text));
  it("when it has a part whose pins nobody knows here, or a line that is no Xschem", () => {
    expect(why(SPREAD)).toBeNull();
    expect(why("")).toBeNull();
    expect(why("C {sky130_fd_pr/nfet_01v8.sym} 0 0 0 0 {name=M1}\nC {sky130_fd_pr/pfet_01v8.sym} 0 0 0 0 {name=M2}\nC {sky130_fd_pr/nfet_01v8.sym} 0 0 0 0 {name=M3}\n")).toContain("change: nfet_01v8 and pfet_01v8. ");
    expect(why("C {mine/res.sym} 0 0 0 0 {name=R1}\n")).toContain("change: res. "); // a symbol of the project can have other pins
    expect(why("v {}\nEESchema Schematic File Version 4\n")).toContain("Line 2 ");
    expect(why("C {res.sym} 0 0 0 0 {name=R1\n")).toContain("Line 1 "); // the brace is never closed
  });
});
