import { describe, expect, it } from "vitest";
import { buildStarter, renameStarter, starterPreset } from "./projectStarter";

const options = () => ({ top: "my_design", clockNs: 10, physical: false, files: starterPreset("digital") });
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
    expect(plan.settings.analog?.netlist).toBe("analog/circuit.cir");
    expect(plan.settings.analog?.schematic).toBeUndefined();
    expect(plan.settings.layout).toBeUndefined();
  });
  it("gives a drawing the symbols and models of the chosen process, when its kit is there", () => {
    const node = { id: "gf180mcuD", scl: "gf180mcu_fd_sc_mcu7t5v0" } as const, analog = (more: object) => buildStarter({ ...options(), files: starterPreset("analog"), node, ...more }).settings.analog;
    expect(analog({ nodeInstalled: true })).toMatchObject({ pdk: "gf180mcuD", corner: "tt", netlist: "analog/circuit.cir" });
    expect(analog({ nodeInstalled: false })?.pdk).toBeUndefined(); // the RC example must run without a kit
    expect(analog({ nodeInstalled: true, files: starterPreset("analog").map(file => file.kind === "schematic" ? { ...file, enabled: false } : file) })?.pdk).toBeUndefined();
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
    const layout = plan.files.find(file => file.path === "layout/cell.mag")!.content;
    expect(layout.split("\n").slice(0, 2)).toEqual(["magic", `tech ${id}`]); // the service reads the second line to choose Magic's layers
    expect(layout.endsWith("<< end >>\n")).toBe(true);
    if (id !== "sky130A") expect(JSON.stringify(plan).toLowerCase()).not.toContain("sky130");
  });
  it("keeps SKY130 as the standard process, with the same blank layout as before", () => {
    const plan = buildStarter({ ...options(), files: starterPreset("layout") });
    expect(plan.files[0]).toEqual({ path: "layout/cell.mag", content: "magic\ntech sky130A\nmagscale 1 2\ntimestamp 0\n<< end >>\n" });
    // The project knows its process and what the drawing is compared with, so it opens in the layout view with the right layers.
    expect(plan.settings.layout).toEqual({ engine: "magic", source: "layout/cell.mag", cell: "cell", pdk: "sky130A", reference: { spice: "reference/cell.spice", cell: "cell" } });
    expect(plan.files[1]).toMatchObject({ path: "reference/cell.spice", content: expect.stringContaining("\n.subckt cell\n.ends\n") });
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
});
