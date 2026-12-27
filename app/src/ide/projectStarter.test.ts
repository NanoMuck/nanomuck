import { describe, expect, it } from "vitest";
import type { PdkNode } from "../types";
import { buildStarter, nameLabel, renameStarter, setupFields, starterPreset, StarterError, WORKFLOWS, type StarterOptions } from "./projectStarter";

const options = () => ({ top: "my_design", clockNs: 10, physical: false, files: starterPreset("digital") });
/** The timing file of a new project in each process. test_starter_timing.py compares the same texts with the file that the service writes. */
const timing: { pdk: PdkNode; scl: string; clockNs: number; sdc: string[] }[] = JSON.parse(Object.values(import.meta.glob("../../../tests/starter-timing-cases.json", { query: "?raw", import: "default", eager: true }))[0] as string);
describe("new-project starter plans", () => {
  it("connects renamed host sources and headers to CMake, never to RTL", () => {
    const files = starterPreset("software");
    files.find(file => file.kind === "c")!.path = "software/demo.c";
    files.find(file => file.kind === "cpp")!.path = "tools/driver.cpp";
    files.find(file => file.kind === "cHeader")!.path = "software/api/platform.h";
    files.find(file => file.kind === "python")!.path = "tools/analyze results.py";
    const plan = buildStarter({ ...options(), files });
    expect(plan.settings.design).toBeUndefined();
    const cmake = plan.files.find(file => file.path === "CMakeLists.txt")!.content;
    expect(cmake).toContain('add_executable(sb_c "software/demo.c")');
    expect(cmake).toContain('add_executable(sb_cpp "tools/driver.cpp")');
    expect(cmake).toContain('PRIVATE "software/api"');
    expect(cmake).toContain("add_test");
    const guide = plan.files.find(file => file.path === "docs/platform.md")!.content;
    expect(guide).toContain("python3 'tools/analyze results.py'");
    expect(guide).toContain("ctest --test-dir build/host");
  });
  it("keeps firmware unconfigured instead of guessing an ISA or memory map", () => {
    const plan = buildStarter({ ...options(), files: starterPreset("firmware") });
    expect(plan.settings.design).toBeUndefined();
    expect(plan.files.find(file => file.path === "sw/link.ld")!.content).toContain("ASSERT(0");
    expect(plan.files.find(file => file.path === "sw/startup.S")!.content).toContain("no _start implementation");
    expect(plan.files.some(file => file.path === "CMakeLists.txt")).toBe(false);
  });
  it("rejects orphan host build and unsafe CMake references", () => {
    const files = starterPreset("custom"); files.find(file => file.kind === "cmake")!.enabled = true;
    expect(() => buildStarter({ ...options(), files })).toThrow("C or C++");
    files.find(file => file.kind === "c")!.enabled = true;
    files.find(file => file.kind === "c")!.path = "sw/$injected.c";
    expect(() => buildStarter({ ...options(), files })).toThrow("CMake source/header");
  });
  it("registers actual design and bench paths without automatically enabling ASIC builds", () => {
    const plan = buildStarter(options());
    expect(plan.settings.design).toEqual({ top: "my_design", sources: ["src/my_design.sv"], testbenches: ["tb/my_design_tb.sv"] });
    expect(plan.settings.simulation?.top).toBe("my_design_tb");
    expect(plan.settings.asic).toBeUndefined();
    expect(plan.files.find(file => file.path.endsWith("_tb.sv"))?.content).toContain("$fatal");
  });
  it("names the circuit files after the module, and keeps a path that the person wrote", () => {
    const files = starterPreset("digital", "blink");
    expect(files.filter(file => file.enabled).map(file => file.path)).toEqual(["src/blink.sv", "tb/blink_tb.sv", "constraints/blink.sdc", "docs/design.md"]);
    files.find(file => file.kind === "testbench")!.path = "sim/mine.sv";
    expect(renameStarter(files, "blink", "lamp").filter(file => file.enabled).map(file => file.path)).toEqual(["src/lamp.sv", "sim/mine.sv", "constraints/lamp.sdc", "docs/design.md"]);
    // While the name is being typed it is empty for a moment.
    expect(renameStarter(renameStarter(files, "blink", ""), "", "lamp").find(file => file.kind === "rtl")!.path).toBe("src/lamp.sv");
  });
  it("keeps mixed-signal starters independent and blank drawings unqualified", () => {
    const plan = buildStarter({ ...options(), files: starterPreset("mixed") });
    expect(plan.settings.analog?.netlist).toBe("analog/my_design_rc.cir");
    expect(plan.settings.analog?.schematic).toBeUndefined();
    expect(plan.settings.layout).toBeUndefined();
  });
  it("gives a drawing the symbols and models of the chosen process, when its kit is there", () => {
    const node = { id: "gf180mcuD", scl: "gf180mcu_fd_sc_mcu7t5v0" } as const, analog = (more: object) => buildStarter({ ...options(), files: starterPreset("analog"), node, ...more }).settings.analog;
    expect(analog({ nodeInstalled: true })).toMatchObject({ pdk: "gf180mcuD", corner: "tt", netlist: "analog/my_design_rc.cir" });
    expect(analog({ nodeInstalled: false })?.pdk).toBeUndefined(); // the RC example must run without a kit
    expect(analog({ nodeInstalled: true, files: starterPreset("analog").map(file => file.kind === "schematic" ? { ...file, enabled: false } : file) })?.pdk).toBeUndefined();
    // Only a drawing, no example: the drawing is the circuit, with the transistors of the process.
    const alone = analog({ nodeInstalled: true, files: starterPreset("analog").map(file => file.kind === "spice" ? { ...file, enabled: false } : file) });
    expect(alone).toMatchObject({ pdk: "gf180mcuD", corner: "tt", schematic: "schematic/my_design.sch" });
    expect(alone?.netlist).toBeUndefined();
  });
  it("supports a Verilog DUT and retains a single unambiguous top when both languages are selected", () => {
    const input = options();
    input.files.find(file => file.kind === "rtl")!.enabled = false;
    input.files.find(file => file.kind === "verilog")!.enabled = true;
    let plan = buildStarter(input);
    expect(plan.settings.design?.sources).toEqual(["src/my_design.v"]);
    expect(plan.files.find(file => file.path === "src/my_design.v")?.content).toContain("module my_design(");
    input.files.find(file => file.kind === "rtl")!.enabled = true;
    input.files = renameStarter(input.files, "my_design");
    plan = buildStarter(input);
    expect(plan.settings.design?.sources).toEqual(["src/my_design.sv", "src/my_design_verilog.v"]);
    expect(plan.files.find(file => file.path === "src/my_design_verilog.v")?.content).toContain("module my_design_verilog(");
    const lamp = renameStarter(input.files, "my_design", "lamp");
    expect(lamp.find(file => file.kind === "verilog")!.path).toBe("src/lamp_verilog.v");
    lamp.find(file => file.kind === "rtl")!.enabled = false;
    expect(renameStarter(lamp, "lamp").find(file => file.kind === "verilog")!.path).toBe("src/lamp.v");
  });
  it("says that the module name is the problem when Windows keeps it for a device", () => {
    const input = options(); input.top = "aux"; input.files = renameStarter(input.files, "my_design", "aux");
    expect(() => buildStarter(input)).toThrow("Windows keeps the name aux for itself.");
    expect(() => buildStarter({ ...options(), top: "auxiliary" })).not.toThrow();
  });
  it("supports explicit ASIC clock/SDC setup and renamed source paths", () => {
    const input = options(); input.physical = true; input.clockNs = 20;
    input.files[0].path = "rtl/core.sv";
    const plan = buildStarter(input);
    expect(plan.settings.design?.sources).toEqual(["rtl/core.sv"]);
    expect(plan.settings.asic?.sdc).toBe("constraints/my_design.sdc");
    expect(plan.settings.asic?.clock.periodNs).toBe(20);
  });
  it.each([["sky130A", "sky130_fd_sc_hd"], ["gf180mcuD", "gf180mcu_fd_sc_mcu7t5v0"], ["ihp-sg13g2", "sg13g2_stdcell"], ["ihp-sg13cmos5l", "sg13cmos5l_stdcell"]] as const)("writes the chosen process into the ASIC build and the blank layout: %s", (id, scl) => {
    const files = starterPreset("digital"); files.find(file => file.kind === "layout")!.enabled = true;
    const plan = buildStarter({ ...options(), files, physical: true, node: { id, scl } });
    expect(plan.settings.asic).toMatchObject({ pdk: id, scl });
    const layout = plan.files.find(file => file.path === "layout/my_design.mag")!.content;
    expect(layout.split("\n").slice(0, 2)).toEqual(["magic", `tech ${id}`]); // the service reads the second line to choose Magic's layers
    expect(layout.endsWith("<< end >>\n")).toBe(true);
    if (id !== "sky130A") expect(JSON.stringify(plan).toLowerCase()).not.toContain("sky130");
  });
  it("keeps SKY130 as the standard process, with the same blank layout as before", () => {
    const plan = buildStarter({ ...options(), files: starterPreset("layout") });
    expect(plan.files[0]).toEqual({ kind: "layout", path: "layout/my_design.mag", content: "magic\ntech sky130A\nmagscale 1 2\ntimestamp 0\n<< end >>\n" });
    // The project knows its process and what the drawing is compared with, so it opens in the layout view with the right layers.
    expect(plan.settings.layout).toEqual({ engine: "magic", source: "layout/my_design.mag", cell: "my_design", pdk: "sky130A", reference: { spice: "reference/my_design.spice", cell: "my_design" } });
    expect(plan.files[1]).toMatchObject({ path: "reference/my_design.spice", content: expect.stringContaining("\n.subckt my_design\n.ends\n") });
  });
  it("gives a drawing the name of its file as cell, and refuses a name that no circuit can have", () => {
    const files = starterPreset("layout"), of = (path: string) => { files.find(file => file.kind === "layout")!.path = path; return () => buildStarter({ ...options(), files, node: { id: "gf180mcuD", scl: "gf180mcu_fd_sc_mcu7t5v0" } }); };
    expect(of("layout/ring_osc.mag")().settings.layout).toMatchObject({ cell: "ring_osc", pdk: "gf180mcuD", reference: { cell: "ring_osc" } });
    expect(of("layout/ring-osc.mag")).toThrow("Give the drawing a name of letters, digits and _.");
    files.find(file => file.kind === "layout")!.enabled = false;
    expect(() => buildStarter({ ...options(), files })).toThrow("Select a Magic layout");
  });
  it.each(["../escape.sv", "C:/escape.sv", "src/CON.sv", "src//top.sv", ".wafersmith/top.sv", "src/my_design.v", "src/trailing /top.sv"])("rejects invalid paths: %s", path => {
    const input = options(); input.files[0].path = path;
    expect(() => buildStarter(input)).toThrow();
  });
  it("gives the chip a size and every input and output a time, so that the first build has no open warning", () => {
    const plan = buildStarter({ ...options(), physical: true, node: { id: "gf180mcuD", scl: "gf180mcu_fd_sc_mcu7t5v0" } });
    expect(plan.settings.asic).toMatchObject({ pdk: "gf180mcuD", dieArea: [0, 0, 150, 150] });
    const sdc = plan.files.find(file => file.path.endsWith(".sdc"))!.content, rtl = plan.files.find(file => file.path.endsWith("my_design.sv"))!.content;
    const inputs = /input logic ([^;[]*?), output/.exec(rtl)![1]!.split(", ");
    expect(inputs).toEqual(["clk", "rst_n", "enable"]);
    expect(sdc).toContain(`set_input_delay 2 -clock clk [get_ports {${inputs.filter(name => name !== "clk").join(" ")}}]`);
    expect(sdc).toContain("set_output_delay 2 -clock clk [all_outputs]");
  });
  it.each(timing)("writes the usual limits of the process into the timing file: $pdk at $clockNs ns", ({ pdk, scl, clockNs, sdc }) => {
    const made = (physical: boolean) => buildStarter({ ...options(), clockNs, physical, node: { id: pdk, scl } }).files.find(file => file.kind === "sdc")!.content.split("\n");
    expect(made(true)).toEqual(sdc);
    expect(made(false)).toEqual(sdc);
  });
  it("names no gate of a cell library whose limits are not known", () => {
    const { content } = buildStarter({ ...options(), node: { id: "sky130A", scl: "sky130_fd_sc_hs" } }).files.find(file => file.kind === "sdc")!;
    expect(content).toContain("\nset_input_transition 0.15 [all_inputs -no_clocks]\n");
    expect(content).not.toMatch(/set_driving_cell|set_max_transition|set_max_capacitance/);
  });
  it("rejects duplicate file paths and missing DUT", () => {
    const input = options(); input.files.find(file => file.kind === "testbench")!.path = "SRC/MY_DESIGN.SV";
    expect(() => buildStarter(input)).toThrow("Duplicate");
    input.files[0].enabled = false;
    expect(() => buildStarter(input)).toThrow("design source");
  });
  it("supports a truly empty project, rejecting invalid clock/module settings", () => {
    expect(buildStarter({ ...options(), files: starterPreset("custom") }).files).toEqual([]);
    expect(() => buildStarter({ ...options(), top: "module" })).toThrow();
    expect(() => buildStarter({ ...options(), clockNs: NaN })).toThrow();
  });
  it("gives the typed name to the drawing, its circuit, the schematic and the netlist", () => {
    const paths = (domain: string, name: string) => starterPreset(domain, name).filter(file => file.enabled).map(file => file.path);
    expect(paths("layout", "inv")).toEqual(["layout/inv.mag", "reference/inv.spice", "docs/design.md"]);
    // Run SPICE simulates the netlist, a finished example, and not the empty drawing: with one name for both nobody saw which one ran.
    expect(paths("analog", "bias")).toEqual(["analog/bias_rc.cir", "schematic/bias.sch", "docs/design.md"]);
    expect(paths("mixed", "adc")).toEqual(expect.arrayContaining(["analog/adc_rc.cir", "schematic/adc.sch"]));
    expect(renameStarter(starterPreset("analog", "bias"), "bias", "amp").filter(file => file.enabled).map(file => file.path)).toEqual(["analog/amp_rc.cir", "schematic/amp.sch", "docs/design.md"]);
    expect(renameStarter(starterPreset("layout", "inv"), "inv", "nand2").find(file => file.kind === "layout")!.path).toBe("layout/nand2.mag");
  });
  it("asks for a name and a clock only when a file uses them", () => {
    const asked = (domain: string) => [...setupFields(starterPreset(domain))].join(" ");
    expect(Object.fromEntries(Object.keys(WORKFLOWS).map(id => [id, asked(id)]))).toEqual({
      digital: "process name clock asic", analog: "process name", mixed: "process name clock asic", layout: "process name", micro: "", software: "", firmware: "", custom: "" });
    expect(["digital", "analog", "mixed", "layout"].map(id => nameLabel(starterPreset(id)))).toEqual(["Top module name", "Circuit name", "Top module name", "Cell name"]);
    // A clock or a module name that only a circuit has does not stop a drawing or a program.
    expect(buildStarter({ ...options(), clockNs: 0, top: "buf", files: starterPreset("layout", "buf") }).settings.layout?.cell).toBe("buf");
    expect(buildStarter({ ...options(), clockNs: 0, top: "", files: starterPreset("software") }).files.length).toBe(6);
  });
  it.each(["comparator.cir", "comparator.spice", "comparator.sp", "comparator.spi"])("takes a SPICE netlist with every usual ending: %s", name => {
    const files = starterPreset("analog"); files.find(file => file.kind === "spice")!.path = `analog/${name}`;
    expect(buildStarter({ ...options(), files }).settings.analog?.netlist).toBe(`analog/${name}`);
  });
  it("names the field that a problem belongs to", () => {
    const said = (change: (input: StarterOptions) => void, domain = "digital") => {
      const input: StarterOptions = { ...options(), files: starterPreset(domain) }; change(input);
      try { buildStarter(input); } catch (reason) { if (reason instanceof StarterError) return [reason.field, reason.message]; throw reason; }
      return null;
    };
    const path = (kind: string, value: string) => (input: StarterOptions) => { input.files.find(file => file.kind === kind)!.path = value; };
    expect(said(input => { input.top = "traffic light"; })).toEqual(["name", "Use a valid, non-keyword module name, such as my_design."]);
    expect(said(input => { input.top = "ring osc"; }, "layout")).toEqual(["name", "Give the drawing a name of letters, digits and _."]);
    expect(said(input => { input.top = "aux"; }, "analog")).toEqual(["name", "Windows keeps the name aux for itself. Choose another name."]);
    expect(said(input => { input.clockNs = 0; })?.[0]).toBe("clock");
    expect(said(path("spice", "analog/comparator.txt"), "analog")).toEqual(["spice", "The name of this file must end in .cir, .spice, .sp or .spi."]);
    expect(said(path("rtl", "../bad.sv"))?.[0]).toBe("rtl");
    expect(said(path("testbench", "SRC/MY_DESIGN.SV"))?.[0]).toBe("testbench");
    expect(said(path("layout", "layout/ring-osc.mag"), "layout")?.[0]).toBe("layout");
    expect(said(input => { input.files.find(file => file.kind === "rtl")!.enabled = false; })?.[0]).toBe("testbench");
    expect(said(input => { input.files.find(file => file.kind === "layout")!.enabled = false; }, "layout")?.[0]).toBe("reference");
    expect(said(path("c", "sw/$injected.c"), "software")?.[0]).toBe("c");
  });
  it("starts a thin film with the process profile that the service knows, and with no chip settings", () => {
    const plan = buildStarter({ ...options(), files: starterPreset("micro") });
    expect(plan.settings).toEqual({ microfabrication: { profile: "process/process-profile.json" } });
    expect(plan.files.map(file => file.path)).toEqual(["process/process-profile.json"]);
    expect(JSON.parse(plan.files[0]!.content)).toMatchObject({ schemaVersion: 1, laboratory: null });
    expect(plan.opens).toBe("microfabrication");
    expect(buildStarter(options()).opens).toBeUndefined();
  });
});
