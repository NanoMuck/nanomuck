import { describe, expect, it } from "vitest";
import type { ProjectInfo } from "../types";
import { NEW_FILE_TYPES, addedWords, folderFor, isListed, kindOfFile, leftOut, moduleIn, moduleNameProblem, newFilePath, newFileText, newTop, ownTests, readText, rowState, withFiles, withUsedFile, type PickedRow } from "./addFiles";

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
  it("takes the module that no other one has inside, and for a test the one without ports", () => {
    const rom = "module rom (input [2:0] a, output [7:0] d);\nendmodule\n", cpu = "module cpu #(parameter W = 8) (input clk);\n  rom #(.D(8)) u_rom (.a(1), .d(q));\nendmodule\n";
    for (const text of [rom + cpu, cpu + rom]) expect(moduleIn(text)).toBe("cpu");
    expect(moduleIn("module watch (input a);\nendmodule\nmodule cpu_tb;\n  cpu dut (.clk(c));\nendmodule", true)).toBe("cpu_tb");
    expect(moduleIn("module a; b u (); endmodule\nmodule b; a u (); endmodule")).toBe("a"); // no way out of a circle
  });
  it("a circuit of several files begins with the module that has the others inside", () => {
    const next = withFiles(empty, [{ path: "src/alu.v", kind: "verilog", text: "module alu (input a);\nendmodule\n" }, { path: "src/cpu.v", kind: "verilog", text: "module cpu (input a);\n  alu u_alu (.a(a));\nendmodule\n" }])!;
    expect(next.design).toEqual({ top: "cpu", sources: ["src/alu.v", "src/cpu.v"], testbenches: [] });
  });
  describe("the module at the top is asked for anew when files come in", () => {
    const own = (name: string, inside = "") => ({ path: `src/${name}.v`, kind: "verilog" as const, text: `module ${name} (input a);\n${inside && `  ${inside} u_${inside} (.a(a));\n`}endmodule\n` });
    const test = (name: string, inside: string) => ({ path: `tb/${name}.sv`, kind: "testbench" as const, text: `module ${name};\n  ${inside} dut (.a(a));\nendmodule\n` });
    const starter: Descriptor = { ...empty, design: { top: "counter", sources: ["src/counter.sv"], testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "verilator", top: "counter_tb", trace: true } };
    it("files that come one after the other end with the same top as all at once", () => {
      const files = [own("vga_timing"), own("vga_pattern"), { ...own("vga_top", "vga_timing"), text: "module vga_top (input a);\n  vga_timing t (.a(a));\n  vga_pattern p (.a(a));\nendmodule\n" }];
      const one = files.reduce<Descriptor>((project, file) => withFiles(project, [file])!, empty);
      expect([one.design!.top, withFiles(empty, files)!.design!.top]).toEqual(["vga_top", "vga_top"]);
      expect(one.design!.sources).toEqual(files.map(file => file.path));
      // Two steps up in one go, and a helper that has nothing to do with it stands first.
      expect(newTop(withFiles(empty, [own("alu")])!, [own("pll"), own("cpu", "alu"), own("soc", "cpu")])).toEqual({ top: "soc", because: "holds" });
    });
    it("an own circuit with its own test takes the place of the example", () => {
      const next = withFiles(starter, [own("cpu"), test("cpu_tb", "cpu")])!;
      expect([next.design, next.simulation]).toEqual([{ top: "cpu", sources: ["src/counter.sv", "src/cpu.v"], testbenches: ["tb/counter_tb.sv", "tb/cpu_tb.sv"] }, { engine: "verilator", top: "cpu_tb", trace: true }]);
      expect(newTop(starter, [own("cpu"), test("cpu_tb", "cpu")])).toEqual({ top: "cpu", test: "cpu_tb", because: "tested" });
      // A test on one line is a test as well.
      expect(newTop(starter, [own("cpu"), { ...test("cpu_tb", "cpu"), text: "module cpu_tb; cpu c(); endmodule" }])).toEqual({ top: "cpu", test: "cpu_tb", because: "tested" });
      const grown = withFiles(withFiles(starter, [own("cpu")])!, [test("cpu_tb", "cpu")])!;
      expect(grown.design!.top).toBe("counter"); // the test alone does not say which circuit is the whole one
    });
    it("a circuit alone is a question for the person, and the answer counts", () => {
      expect(newTop(starter, [own("cpu")])).toEqual({ top: "cpu", because: "unknown" });
      expect(withFiles(starter, [own("cpu")])!.design!.top).toBe("counter");
      expect(withFiles(starter, [{ ...own("cpu"), top: true }])!.design!.top).toBe("cpu");
      for (const files of [[own("cpu"), test("cpu_tb", "cpu")], [own("chip", "counter")]]) {
        const kept = withFiles(starter, files.map(file => ({ ...file, top: false })))!;
        expect([kept.design!.top, kept.simulation!.top]).toEqual(["counter", "counter_tb"]);
      }
    });
    it("a block that joins a design of several files asks nothing and changes nothing", () => {
      const cpu = withFiles(empty, [own("alu"), own("cpu", "alu")])!;
      expect(newTop(cpu, [own("shifter")])).toBeNull();
      expect(withFiles(cpu, [own("shifter"), test("shifter_tb", "shifter")])!.design!.top).toBe("cpu");
      expect(newTop(starter, [test("other_tb", "counter")])).toBeNull();
      // A module without ports is a test, whatever its file is called: it never becomes the chip.
      for (const inside of ["counter", "cpu"]) expect(newTop(starter, [{ ...test("check", inside), path: "src/check.v", kind: "verilog" }]), inside).toBeNull();
      expect(newTop(starter, [own("counter")])).toBeNull();
      expect(newTop(empty, [own("cpu")])).toBeNull(); // the first file of a project needs no question
    });
    it("the size of the starting chip goes with the starting circuit, and another size stays", () => {
      const chip = (dieArea?: number[]) => ({ ...starter, asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 }, ...(dieArea ? { dieArea } : {}) } }) as Descriptor;
      const files = [own("cpu"), test("cpu_tb", "cpu")];
      expect(withFiles(chip([0, 0, 100, 100]), files)!.asic).toEqual(chip().asic);
      expect(withFiles(chip([0, 0, 150, 150]), files)!.asic).toEqual(chip().asic); // GF180 starts with this one
      expect(withFiles(chip([0, 0, 400, 300]), files)!.asic!.dieArea).toEqual([0, 0, 400, 300]);
      expect(withFiles(chip([0, 0, 100, 100]), [own("cpu")])!.asic!.dieArea).toEqual([0, 0, 100, 100]);
    });
  });
  it("puts a data file, a folder with included files and a file of the proof on the lists of their own", () => {
    const proven: Descriptor = { ...design, digitalVerification: { formal: { sources: ["formal/top.sv"], top: "top", depth: 8 } } };
    expect(withUsedFile(design, "data/program.mem", "data")!.design).toEqual({ ...design.design, dependencies: ["data/program.mem"] });
    expect(withUsedFile(design, "headers", "headers")!.design).toEqual({ ...design.design, includeDirs: ["headers"] });
    expect(withUsedFile(proven, "rtl/counter.sv", "proof")!.digitalVerification!.formal!.sources).toEqual(["formal/top.sv", "rtl/counter.sv"]);
    expect(withUsedFile(design, "rtl/counter.sv", "proof")).toBeNull(); // no proof to add it to
    expect(withUsedFile(withUsedFile(design, "data/program.mem", "data")!, "data/program.mem", "data")).toBeNull();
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
  describe("a new test file beside a test", () => {
    const tested: Descriptor = { ...design, design: { ...design.design!, testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "icarus", top: "counter_tb", trace: false } };
    const bench = (name: string, ports = "", inside = "counter") => ({ path: `tb/${name}.sv`, kind: "testbench" as const, text: `// A test for counter.\nmodule ${name}${ports};\n  ${inside} dut (.clk(clk));\nendmodule\n` });
    const own = (file: ReturnType<typeof bench>) => ({ ...file, own: true as const });
    it("becomes a test of its own when that was said, and the test that was there stays as it is", () => {
      const file = bench("my_test"), next = withFiles(tested, [own(file)])!;
      expect(ownTests(tested, [file])).toEqual([{ path: "tb/my_test.sv", top: "my_test" }]);
      expect(next).toEqual({ ...tested, design: { ...tested.design!, testbenches: ["tb/counter_tb.sv", "tb/my_test.sv"] },
        simulation: { ...tested.simulation!, files: ["tb/counter_tb.sv"], moreTests: [{ name: "my_test", top: "my_test", files: ["tb/my_test.sv"] }] } });
      expect(withFiles(tested, [file])!.simulation).toEqual(tested.simulation); // not said
      const two = withFiles(next, [own(bench("a_tb")), own({ ...bench("MY_TEST"), path: "tb/again.sv" })])!;
      expect(two.simulation!.moreTests!.map(test => [test.name, test.top])).toEqual([["my_test", "my_test"], ["a_tb", "a_tb"], ["MY_TEST 2", "MY_TEST"]]);
      expect(withFiles(empty, [own(file)])).toBeNull();
    });
    it("does not when it is a model with ports, a file that the project has, or the first test", () => {
      expect(ownTests(tested, [bench("flash_model", " (input clk)")])).toEqual([]);
      expect(withFiles(tested, [own(bench("flash_model", " (input clk)"))])!.simulation).toEqual(tested.simulation);
      expect(ownTests(tested, [{ ...bench("counter_tb"), path: "./tb/counter_tb.sv" }])).toEqual([]);
      expect(ownTests(tested, [{ path: "rtl/check.sv", kind: "rtl", text: bench("check").text }])).toEqual([]);
      expect(ownTests({ ...tested, simulation: undefined }, [bench("my_test")])).toEqual([]);
      const full = { ...tested, simulation: { ...tested.simulation!, moreTests: Array.from({ length: 62 }, (_, n) => ({ name: `T${n}`, top: "t" })) } };
      expect(ownTests(full, [bench("a_tb"), bench("b_tb")]).map(test => test.top)).toEqual(["a_tb"]); // 64 is the limit
    });
    it("an own circuit with its own test leaves one test in the starter, and in a project with several tests all of them stay", () => {
      const starter: Descriptor = { ...tested, simulation: { ...tested.simulation!, engine: "verilator" }, design: { ...tested.design!, sources: ["src/counter.sv"] } };
      const files = [{ path: "src/cpu.v", kind: "verilog" as const, text: "module cpu (input clk);\nendmodule\n" }, bench("cpu_tb", "", "cpu")];
      expect([ownTests(starter, files, true), ownTests(starter, files, false)]).toEqual([[], [{ path: "tb/cpu_tb.sv", top: "cpu_tb" }]]);
      expect(withFiles(starter, files)!.simulation).toEqual({ ...starter.simulation, top: "cpu_tb" });
      expect(ownTests(starter, [...files, bench("other_tb", "", "cpu")], true).map(test => test.top)).toEqual(["other_tb"]);
      const several = withFiles(starter, [own(bench("reset_tb"))])!, chip = [{ path: "src/chip.v", kind: "verilog" as const, text: "module chip (input clk);\n  counter u (.clk(clk));\nendmodule\n" }, bench("chip_tb", "", "chip")];
      expect(newTop(several, chip)).toEqual({ top: "chip", test: "chip_tb", because: "holds" });
      expect(ownTests(several, chip, true)).toEqual([{ path: "tb/chip_tb.sv", top: "chip_tb" }]);
      const next = withFiles(several, [chip[0]!, own(chip[1] as ReturnType<typeof bench>)])!;
      expect([next.design!.top, next.simulation!.top, next.simulation!.moreTests!.map(test => test.name)]).toEqual(["chip", "counter_tb", ["reset_tb", "chip_tb"]]);
      expect(withFiles(several, chip)!.simulation).toEqual(several.simulation);
    });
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
    for (const bad of [file("tables.xyz", [0x50, 0]), file("top.v", [0x41], 6 * 1024 * 1024), file("chip.gds", [0], 257 * 1024 * 1024)])
      expect(await readText(bad, true), bad.name).toEqual({ problem: expect.stringContaining("Windows Explorer") });
    expect(await readText(file("vref.gds", [0, 6]))).toHaveProperty("problem"); // nobody there who can store it
  });
  it("a ZIP is explained, and only a data file gets the way through Windows Explorer", async () => {
    const file = (name: string, bytes: number[], size = bytes.length) => ({ name, size, arrayBuffer: async () => new Uint8Array(bytes).buffer });
    const said = async (...args: Parameters<typeof file>) => ((await readText(file(...args), true)) as { problem: string }).problem, pack = [0x50, 0x4b, 3, 4, 0];
    const unpack = "Unpack it first and add the files that were in it. A whole project that somebody shared opens with Open a shared project (ZIP) in the File menu.";
    expect(await said("design.zip", pack)).toBe(`design.zip is not a text file, it is a ZIP. ${unpack}`);
    expect(await said("DESIGN.ZIP", [], 40 * 1024 * 1024)).toBe(`DESIGN.ZIP is not a text file, it is a ZIP. ${unpack}`); // the size changes nothing
    expect(await said("design_zip.v", pack)).toBe(`design_zip.v is no Verilog text, it is a ZIP. ${unpack}`);
    expect(await said("top.sv", [0x7f, 0x45, 0])).toBe("top.sv is no Verilog text. Save it again as text (UTF-8) in the program that made it, and choose it once more.");
    expect(await said("notes.txt", [0x41, 0])).toBe("notes.txt is no text. Save it again as text (UTF-8) in the program that made it, and choose it once more.");
    expect(await said("table.dat", [0x41, 0])).toContain("Windows Explorer");
    // Many other files are a ZIP inside. To unpack a table or a text of an office program helps nobody.
    for (const name of ["table.dat", "pin list.xlsx", "exercise.docx"]) expect(await said(name, pack)).toBe(`${name} is not a text file. Copy it into the project folder with Windows Explorer; it then appears here by itself.`);
  });
  it("an ending is looked for in the list of endings, and nowhere else", () => {
    for (const name of ["notes.constructor", "a.toString", "b.valueOf"]) expect(kindOfFile(name)).toBeUndefined();
  });
  it("says in one short sentence why a file of the list stayed out", async () => {
    const zip = { name: "tools.zip", size: 5, arrayBuffer: async () => new Uint8Array([0x50, 0x4b, 3, 4, 0]).buffer }, row = (more: Partial<PickedRow>): PickedRow => ({ name: "a.v", path: "src/a.v", text: "", ...more });
    const why = (one: PickedRow, taken: string[] = []) => leftOut(one, rowState(one, [one], taken, path => path.includes("..") ? "Stay inside the project folder." : null)).why;
    expect(why(row({ name: "tools.zip", why: ((await readText(zip)) as { problem: string }).problem }))).toBe("It is not a text file, it is a ZIP.");
    expect(why(row({ why: ((await readText({ ...zip, name: "a.v", size: 6 * 1024 * 1024 })) as { problem: string }).problem }))).toBe("It is larger than 5 MB.");
    expect(why(row({}), ["src/A.v"])).toBe("The project has a file with this name.");
    expect(why(row({ path: "../a.v" }))).toBe("Stay inside the project folder.");
    expect(why(row({ encoding: "windows-1252" }))).toBe("It is not UTF-8.");
    expect(why(row({ encoding: "windows-1252", replace: true }), ["src/a.v"])).toBe("It is not UTF-8.");
    expect(leftOut(row({}), { state: "exists", words: "x" }).name).toBe("a.v");
  });
  it("lists a data file that an added circuit or test reads, and no other one", () => {
    const rom = { path: "src/rom.v", kind: "verilog" as const, text: "module rom;\n  initial $readmemh(\"inst_data.mem\", rom);\n  // $readmemh(\"old.mem\", rom);\nendmodule\n" };
    const table = (path: string) => ({ path, text: "00\n" }), files = [table("inst_data.mem"), rom, table("old.mem")];
    const next = withFiles(design, files)!;
    expect(next.design).toMatchObject({ sources: ["rtl/counter.sv", "src/rom.v"], dependencies: ["inst_data.mem"] });
    expect(withFiles(empty, files)!.design!.dependencies).toEqual(["inst_data.mem"]);
    const test = { path: "tb/rom_tb.sv", kind: "testbench" as const, text: "module rom_tb;\n  initial $readmemb ( \"tables/good.mem\", g);\nendmodule\n" };
    expect(withFiles({ ...design, design: { ...design.design!, dependencies: ["a.mem"] } }, [test, table("tables/good.mem")])!.design!.dependencies).toEqual(["a.mem", "tables/good.mem"]);
    expect(withFiles(design, [table("inst_data.mem")])).toBeNull(); // nobody reads it here: the start check of a run knows the other files
    // A table can also have the ending of a note.
    const notes = (path: string) => ({ ...table(path), kind: "notes" as const }), named = { ...rom, text: rom.text.replace("inst_data.mem", "rom.txt") };
    expect(withFiles(design, [named, notes("docs/rom.txt"), notes("docs/plan.txt")])!.design!.dependencies).toEqual(["docs/rom.txt"]);
  });
  it("says which files the settings name now, which are only copied, and why one was left out", () => {
    const row = (path: string, kind?: PickedRow["kind"]) => ({ path, kind, text: kind === "verilog" ? "module a (input b); endmodule" : "" });
    const files = [row("src/a.v", "verilog"), row("include/a.svh", "header"), row("inst_data.mem")];
    expect(addedWords(files, withFiles(design, files), 0)).toBe("Added src/a.v, include/a.svh and listed in the project settings. Only copied, not listed: inst_data.mem");
    expect(addedWords(files.slice(0, 1), withFiles(design, files), 2)).toBe("Added src/a.v and listed in the project settings. 2 files left out");
    expect(addedWords(files, null, [{ name: "b.v", why: "The project has a file with this name." }])).toBe("Added src/a.v, include/a.svh, inst_data.mem. Left out: b.v (The project has a file with this name.)");
    // The browser test of the dialog waits for these words (app/e2e/add-files.spec.ts).
    const two = [row("src/mul.v", "verilog"), row("src/div.v", "verilog")];
    expect(addedWords(two, withFiles(design, two), [{ name: "adder.sv", why: "The project has a file with this name." }])).toBe("Added src/mul.v, src/div.v and listed in the project settings. Left out: adder.sv (The project has a file with this name.)");
    const many = ["1", "2", "3", "4", "5"].map(name => row(`src/${name}.v`, "verilog")), notes = many.map(file => ({ ...file, path: file.path.replace(".v", ".mem"), kind: undefined }));
    expect(addedWords([...many, ...notes], withFiles(design, many), 1)).toBe("Added 5 files and listed in the project settings. Only copied, not listed: src/1.mem, src/2.mem, src/3.mem and 2 more. 1 file left out");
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
