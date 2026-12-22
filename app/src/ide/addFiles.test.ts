import { describe, expect, it } from "vitest";
import type { ProjectInfo } from "../types";
import { NEW_FILE_TYPES, folderFor, kindOfFile, moduleIn, moduleNameProblem, newFilePath, newFileText, readText, withFiles } from "./addFiles";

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
  it("starts an empty project: the design first, then the testbench and the simulation", () => {
    const next = withFiles(empty, [{ path: "tb/adder_tb.sv", kind: "testbench", text: "module adder_tb; endmodule" }, { path: "src/adder.sv", kind: "rtl", text: "module adder; endmodule" }])!;
    expect(next.design).toEqual({ top: "adder", sources: ["src/adder.sv"], testbenches: ["tb/adder_tb.sv"] });
    expect(next.simulation).toEqual({ engine: "verilator", top: "adder_tb", trace: true });
    expect(withFiles(empty, [{ path: "tb/adder_tb.sv", kind: "testbench", text: "module adder_tb; endmodule" }])).toBeNull();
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
  });
  it("explains every kind in one sentence", () => {
    for (const type of NEW_FILE_TYPES) { expect(type.help, type.id).toMatch(/^[^.]*[^.](\.[a-z]+ [^.]*)?\.$/); expect(type.help.split(/\s+/).length, type.id).toBeLessThanOrEqual(24); }
  });
});
