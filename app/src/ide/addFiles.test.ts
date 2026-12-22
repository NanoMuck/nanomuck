import { describe, expect, it } from "vitest";
import type { ProjectInfo } from "../types";
import { NEW_FILE_TYPES, folderFor, isListed, kindOfFile, moduleIn, moduleNameProblem, newFilePath, newFileText, readText, rowState, withFiles, withUsedFile, type PickedRow } from "./addFiles";

type Descriptor = ProjectInfo["descriptor"];
const empty: Descriptor = { schemaVersion: 1, name: "demo" };
const design: Descriptor = { ...empty, design: { top: "counter", sources: ["rtl/counter.sv"], testbenches: [] } };
const typeOf = (id: string) => NEW_FILE_TYPES.find(type => type.id === id)!;

describe("adding files from the Explorer", () => {
  it("adds the folder and the ending that were not typed, and keeps the ones that were", () => {
    expect(newFilePath(typeOf("rtl"), "adder", "src")).toBe("src/adder.sv");
    expect(newFilePath(typeOf("rtl"), "adder.sv", "src")).toBe("src/adder.sv");
    expect(newFilePath(typeOf("rtl"), "blocks\\adder", "src")).toBe("blocks/adder.sv");
    expect(newFilePath(typeOf("other"), "data/table.hex", "")).toBe("data/table.hex");
    expect(newFilePath(typeOf("rtl"), "  ", "src")).toBe("");
    expect(newFilePath(typeOf("verilog"), "adder.txt", "src")).toBe("src/adder.v");
    expect(newFilePath(typeOf("testbench"), "adder_tb.v", "tb")).toBe("tb/adder_tb.v");
    expect(newFilePath(typeOf("rtl"), "adder.rev2", "src")).toBe("src/adder.rev2.sv");
  });
  it("puts a file beside the files of its kind, else into the usual folder", () => {
    expect(folderFor("rtl", design)).toBe("rtl");
    expect(folderFor("rtl", empty)).toBe("src");
    expect(folderFor("testbench", design)).toBe("tb");
    expect(folderFor(undefined, design)).toBe("");
    expect(folderFor("rtl", { ...empty, design: { top: "a", sources: ["a.sv"], testbenches: [] } })).toBe("");
  });
  it("tells a testbench from a design by its name", () => {
    expect([kindOfFile("adder.sv"), kindOfFile("adder_tb.sv"), kindOfFile("tb_adder.v"), kindOfFile("stub.sv"), kindOfFile("chip.sdc"), kindOfFile("table.hex")])
      .toEqual(["rtl", "testbench", "testbench", "rtl", "sdc", undefined]);
  });
  it("names the module after its file, so that lint has nothing to say", () => {
    for (const kind of ["rtl", "verilog", "testbench"] as const) expect(moduleIn(newFileText(kind, "src/my-block.sv", design))).toBe("my_block");
    expect(newFileText("testbench", "tb/counter_tb.sv", design)).toContain("counter dut");
    expect(newFileText("layout", "layout/a.mag", { ...empty, asic: { flow: "librelane", pdk: "gf180mcuD", scl: "x", clock: { port: "clk", periodNs: 10 } } })).toContain("tech gf180mcuD");
  });
  it("does not make a module with a word of the language as its name", () => {
    expect(moduleNameProblem("verilog", "rtl/module.v")).toBe("'module' is a word of the language. Choose another name.");
    expect(moduleNameProblem("vhdl", "rtl/entity.vhd")).toContain("a word of the language");
    expect(moduleNameProblem("verilog", "rtl/entity.v")).toBeNull();
    expect(moduleNameProblem("notes", "docs/module.md")).toBeNull();
  });
  it("finds the first module and not one in a comment", () => {
    expect(moduleIn("// module wrong;\n/* module also_wrong; */\nmodule right (input a);")).toBe("right");
    expect(moduleIn("package p; endpackage")).toBeUndefined();
  });
  it("lists a new design file once, and leaves what was there alone", () => {
    const next = withFiles(design, [{ path: "rtl/adder.sv", kind: "rtl", text: "module adder; endmodule" }])!;
    expect(next.design).toEqual({ top: "counter", sources: ["rtl/counter.sv", "rtl/adder.sv"], testbenches: [] });
    expect(design.design!.sources).toHaveLength(1);
    expect(withFiles(next, [{ path: "rtl/adder.sv", kind: "rtl", text: "" }])).toBeNull();
  });
  it("puts a file that lies in the project on the list of its neighbours: a model beside the test never reaches the chip", () => {
    const tested = { ...design, design: { top: "counter", sources: ["rtl/counter.sv"], testbenches: ["tb/counter_tb.sv"] } };
    expect(withUsedFile(tested, "rtl/debounce.sv")!.design).toMatchObject({ sources: ["rtl/counter.sv", "rtl/debounce.sv"], testbenches: ["tb/counter_tb.sv"] });
    expect(withUsedFile(tested, "tb/uart_model.sv")!.design).toMatchObject({ sources: ["rtl/counter.sv"], testbenches: ["tb/counter_tb.sv", "tb/uart_model.sv"] });
    expect(withUsedFile(tested, "tb/debounce.sv", true)!.design).toMatchObject({ sources: ["rtl/counter.sv", "tb/debounce.sv"], testbenches: ["tb/counter_tb.sv"] }); // the design itself needs it
    expect(withUsedFile(tested, "tb/debounce.sv", "design")!.design).toMatchObject({ sources: ["rtl/counter.sv", "tb/debounce.sv"], testbenches: ["tb/counter_tb.sv"] });
    // Only the test needs it: the folder is not asked, also when the file lies beside the design.
    for (const model of ["models/flash_model.v", "rtl/flash_model.v"]) expect(withUsedFile(tested, model, "test")!.design).toMatchObject({ sources: ["rtl/counter.sv"], testbenches: ["tb/counter_tb.sv", model] });
    expect(withUsedFile(tested, "src/new/debounce.v")!.design!.sources).toContain("src/new/debounce.v");
    const together = { ...design, design: { top: "counter", sources: ["counter.sv"], testbenches: ["counter_tb.sv"] } };
    expect(withUsedFile(together, "debounce.sv")!.design!.sources).toEqual(["counter.sv", "debounce.sv"]);
    expect(withUsedFile(tested, "rtl/counter.sv")).toBeNull();
    expect(withUsedFile(empty, "rtl/counter.sv")).toBeNull(); // no design yet: Add files asks for its top
  });
  it("starts an empty project: the design first, then the testbench and the simulation", () => {
    const next = withFiles(empty, [{ path: "tb/adder_tb.sv", kind: "testbench", text: "module adder_tb; endmodule" }, { path: "src/adder.sv", kind: "rtl", text: "module adder; endmodule" }])!;
    expect(next.design).toEqual({ top: "adder", sources: ["src/adder.sv"], testbenches: ["tb/adder_tb.sv"] });
    expect(next.simulation).toEqual({ engine: "verilator", top: "adder_tb", trace: true });
    expect(withFiles(empty, [{ path: "tb/adder_tb.sv", kind: "testbench", text: "module adder_tb; endmodule" }])).toBeNull();
  });
  it("makes the first circuit of a project the one that is simulated, and leaves the next one alone", () => {
    const drawn = withFiles(empty, [{ path: "schematic/filter.sch", kind: "schematic", text: "" }])!;
    expect(drawn.analog).toMatchObject({ engine: "ngspice", schematic: "schematic/filter.sch", analysis: { type: "transient", signals: ["v(in)", "v(out)"] } });
    expect(withFiles(empty, [{ path: "analog/filter.cir", kind: "spice", text: "" }])!.analog).toMatchObject({ netlist: "analog/filter.cir" });
    expect(withFiles(drawn, [{ path: "schematic/other.sch", kind: "schematic", text: "" }])).toBeNull();
    expect(withFiles(empty, [{ path: "schematic/part.sym", kind: "schematic", text: "" }])).toBeNull(); // a symbol is no circuit
    expect(isListed("schematic", empty)).toBe(true);
    expect(isListed("schematic", drawn)).toBe(false);
  });
  it("gives an include folder and a missing timing file to the project, and lists no notes", () => {
    const asic = { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 } };
    const next = withFiles({ ...design, asic }, [{ path: "include/a.svh", kind: "header", text: "" }, { path: "constraints/a.sdc", kind: "sdc", text: "" }, { path: "docs/a.md", kind: "notes", text: "" }])!;
    expect(next.design!.includeDirs).toEqual(["include"]);
    expect(next.asic!.sdc).toBe("constraints/a.sdc");
    expect(withFiles({ ...design, asic: { ...asic, sdc: "old.sdc" } }, [{ path: "constraints/a.sdc", kind: "sdc", text: "" }])).toBeNull();
  });
  it("reads text and refuses what is not text or too large, with the way out", async () => {
    const file = (name: string, bytes: number[], size = bytes.length) => ({ name, size, arrayBuffer: async () => new Uint8Array(bytes).buffer });
    expect(await readText(file("a.sv", [0x6d, 0x0a]))).toEqual({ text: "m\n" });
    for (const bad of [file("a.gds", [0xff, 0xfe, 0x00]), file("b.bin", [0x00, 0x41]), file("c.sv", [0x41], 6 * 1024 * 1024)])
      expect(await readText(bad)).toEqual({ problem: expect.stringContaining("Windows Explorer") });
    // Other ways to write a text: known by their mark, or guessed and said.
    expect(await readText(file("a.csv", [0xff, 0xfe, 0x61, 0x00, 0xfc, 0x00]))).toEqual({ text: "a\u00fc", encoding: "utf-16le" });
    expect(await readText(file("a.txt", [0x47, 0xfc]))).toEqual({ text: "G\u00fc", encoding: "windows-1252" });
    expect(await readText(file("b.sv", [0xef, 0xbb, 0xbf, 0x61]))).toEqual({ text: "a" });
  });
  it("takes a layout, a picture or a large table as it is, for the service that can store it", async () => {
    const file = (name: string, bytes: number[], size = bytes.length) => ({ name, size, arrayBuffer: async () => new Uint8Array(bytes).buffer });
    // A small PDF or GDS without a zero byte is not taken for a text in an old encoding.
    for (const one of [file("vref.gds", [0, 6, 0, 2]), file("VREF.GDS", [0x47, 0xfc]), file("sheet.pdf", [0x25, 0xe2]), file("cells.lib", [0x41], 40 * 1024 * 1024), file("rom.hex", [0x41, 0])])
      expect(await readText(one, true), one.name).toEqual({ data: true });
    expect(await readText(file("vref.lef", [0x6d, 0x0a]), true)).toEqual({ text: "m\n" });
    expect(await readText(file("t.csv", [0x47, 0xfc]), true)).toEqual({ text: "G\u00fc", encoding: "windows-1252" });
    for (const bad of [file("all.zip", [0x50, 0]), file("top.v", [0x41], 6 * 1024 * 1024), file("chip.gds", [0], 257 * 1024 * 1024)])
      expect(await readText(bad, true), bad.name).toEqual({ problem: expect.stringContaining("Windows Explorer") });
    expect(await readText(file("vref.gds", [0, 6]))).toHaveProperty("problem"); // nobody there who can store it
  });
  it("puts the files of a finished layout to the layouts, and into no list of the project", () => {
    for (const name of ["vref.gds", "vref.GDS2", "vref.oas", "vref.lef", "vref.lib", "vref.def"]) expect(folderFor(kindOfFile(name), empty), name).toBe("layout");
    expect(folderFor(kindOfFile("vref.lef"), { ...empty, layout: { source: "analog/cells/vref.mag", top: "vref" } as never })).toBe("analog/cells");
    expect(withFiles(design, [{ path: "layout/vref.gds", kind: kindOfFile("vref.gds"), text: "", data: new Blob() }])).toBeNull();
    const row: PickedRow = { name: "vref.gds", path: "layout/vref.gds", text: "", data: new Blob() };
    expect(rowState(row, [row], [], () => null)).toEqual({ state: "ready", words: "", goes: true });
    const renamed = { ...row, path: "layout/vref.v" };
    expect(rowState(renamed, [renamed], [], () => null)).toMatchObject({ state: "wrong", words: "Keep the ending .gds: it says what the file is." });
  });
  it("says for each chosen file what stands in its way", () => {
    const row = (path: string, more: Partial<PickedRow> = {}): PickedRow => ({ name: path, path, text: "", ...more });
    const rows = [row("rtl/a.v"), row("rtl/B.v"), row("rtl/b2.v", { replace: true }), row("rtl/A.v"), row("n.txt", { encoding: "windows-1252" }), row("m.txt", { encoding: "windows-1252", agreed: true }), row("x.gds", { why: "no text" }), row("../x.v")];
    const states = rows.map(one => rowState(one, rows, ["rtl/b.v", "rtl/b2.v"], path => path.startsWith("..") ? "Stay in the project." : null));
    expect(states.map(({ state, goes }) => [state, goes])).toEqual([["ready", true], ["exists", false], ["exists", true], ["wrong", false], ["encoding", false], ["encoding", true], ["refused", false], ["wrong", false]]);
  });
  it("explains every kind in one sentence", () => {
    for (const type of NEW_FILE_TYPES) { expect(type.help, type.id).toMatch(/^[^.]*[^.](\.[a-z]+ [^.]*)?\.$/); expect(type.help.split(/\s+/).length, type.id).toBeLessThanOrEqual(24); }
  });
});
