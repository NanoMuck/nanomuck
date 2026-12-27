// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { DesignHierarchy, HierarchyNode, ProjectInfo } from "../types";
import { DesignHierarchyPanel, matchingPaths, waferSpacePadLink } from "./DesignHierarchyPanel";

vi.mock("../api/client", () => ({ api: { designHierarchy: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const leaf = (path: string, module: string, extra: Partial<HierarchyNode> = {}): HierarchyNode => ({
  instance: path.split(".").at(-1)!, module, path, kind: "module", connections: {}, params: {}, generated: false,
  instantiatedAt: 12, children: [], ...extra });
const tree: HierarchyNode = leaf("chip_core", "chip_core", {
  file: "rtl/chip_core.sv", line: 18, instantiatedAt: null, ports: [{ name: "clk", direction: "input", range: "" }],
  children: [leaf("chip_core.u_soc", "asic_soc", { file: "rtl/asic_soc.sv", line: 40, connections: { clk: "clk", resetn: "resetn" },
    ports: [{ name: "clk", direction: "input", range: "" }, { name: "resetn", direction: "input", range: "" }, { name: "uart_rxd", direction: "input", range: "" }],
    children: [leaf("chip_core.u_soc.b0_0", "gf180mcu_fd_ip_sram__sram512x8m8wm1", { kind: "macro", connections: { CLK: "clk" }, placement: { location: [560, 2400], orientation: "N" } })] })],
});
const data: DesignHierarchy = { top: "chip_core", view: "synthesis", tree, modules: 2, instances: 3, unused: [], issues: [], warnings: [] };
const project = { root: "/p", descriptorPath: "/p/rv.sbproj", descriptor: { name: "RV", design: { top: "chip_core", sources: [], testbenches: [] } } } as unknown as ProjectInfo;

let root: Root | null = null;
async function mount(element: React.ReactElement) {
  const mountPoint = document.createElement("div"); document.body.append(mountPoint);
    const host = document.body; /* dialogs render in a portal on the body, so queries start there */
  root = createRoot(mountPoint);
  await act(async () => { root!.render(element); });
  await act(async () => { await Promise.resolve(); });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; vi.clearAllMocks(); document.body.innerHTML = ""; });
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;

describe("design hierarchy panel", () => {
  it("navigates instances, shows connections and opens definitions and instantiations", async () => {
    vi.mocked(api.designHierarchy).mockResolvedValue(data);
    const onOpenSource = vi.fn();
    const host = await mount(<DesignHierarchyPanel project={project} onOpenSource={onOpenSource} onClose={vi.fn()} />);
    expect(host.textContent).toContain("2 modules, 3 instances");
    expect(host.textContent).toContain("Every instance resolves");
    await act(async () => { button(host, "u_soc").click(); });
    const rows = [...host.querySelectorAll(".hier-ports tbody tr")].map((row) => row.textContent);
    expect(rows).toEqual(["clkinputclk", "resetninputresetn", "uart_rxdinputunconnected"]);
    await act(async () => { button(host, "Open definition").click(); });
    expect(onOpenSource).toHaveBeenCalledWith("rtl/asic_soc.sv", 40);
    await act(async () => { button(host, "Open instantiation").click(); });
    expect(onOpenSource).toHaveBeenCalledWith("rtl/chip_core.sv", 12);
  });

  it("knows of a port with a name that JavaScript has too only what the design says", async () => {
    const names = ["constructor", "toString", "__proto__"], ports = names.map((name) => ({ name, direction: "input", range: "" }));
    vi.mocked(api.designHierarchy).mockResolvedValue({ ...data, tree: { ...tree, ports, children: [leaf("chip_core.u_open", "part", { ports }), leaf("chip_core.u_wired", "part", { ports, connections: { constructor: "reset" } as unknown as Record<string, string> })] } });
    const host = await mount(<DesignHierarchyPanel project={{ ...project, descriptor: { ...project.descriptor, target: { profile: "wafer-space-gf180" } } } as unknown as ProjectInfo} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    const said = () => [...host.querySelectorAll(".hier-ports tbody tr")].map((row) => row.lastElementChild!.textContent);
    await act(async () => { button(host, "chip_core").click(); });
    expect(said()).toEqual(names.map(() => "top-level port"));
    await act(async () => { button(host, "u_open").click(); });
    expect(said()).toEqual(names.map(() => "unconnected"));
    expect(host.querySelectorAll(".hier-open")).toHaveLength(3);
    await act(async () => { button(host, "u_wired").click(); });
    expect(said()).toEqual(["reset", "unconnected", "unconnected"]);
  });

  it("starts the simulation view at the test, opens it there and says when there is none", async () => {
    const bench: DesignHierarchy = { ...data, top: "chip_tb", view: "simulation", instances: 4, tree: leaf("chip_tb", "chip_tb", { file: "tb/chip_tb.sv", line: 2, instantiatedAt: null, ports: [],
      children: [leaf("chip_tb.dut", "chip_core", { file: "rtl/chip_core.sv", line: 18 })] }) };
    vi.mocked(api.designHierarchy).mockImplementation(async (_, view) => view === "simulation" ? bench : data);
    const tested = { ...project, descriptor: { ...project.descriptor, simulation: { engine: "verilator", top: "chip_tb", trace: true } } } as ProjectInfo;
    const host = await mount(<DesignHierarchyPanel project={tested} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    expect(host.textContent).toContain("Indexed from your RTL sources (no tools run)");
    await act(async () => { button(host, "Simulation view").click(); });
    expect(host.querySelector(".dialog-bar strong")!.textContent).toBe("chip_tb");
    expect(host.textContent).toContain("Indexed from your RTL sources and test files (no tools run)");
    expect([...host.querySelectorAll(".hier-row")].map((row) => row.textContent)).toEqual(["▾chip_tb chip_tb1", "·dut chip_core"]);
    expect(host.querySelector(".hier-path")!.textContent).toBe("chip_tb");
    expect(host.textContent).not.toContain("No test is set");
    await act(async () => { button(host, "Synthesis view").click(); });
    expect(host.querySelector(".hier-path")!.textContent).toBe("chip_core");
    await act(async () => root!.unmount()); document.body.innerHTML = "";

    vi.mocked(api.designHierarchy).mockResolvedValue({ ...data, view: "simulation" });
    const bare = await mount(<DesignHierarchyPanel project={project} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    expect(bare.textContent).not.toContain("No test is set");
    await act(async () => { button(bare, "Simulation view").click(); });
    expect(bare.querySelector(".hier-no-test")!.textContent).toBe("No test is set in Project settings, so this view starts at the design.");
  });

  it("never tells anybody to remove modules: the one above the top is among them when the top is wrong", async () => {
    vi.mocked(api.designHierarchy).mockResolvedValue({ ...data, unused: ["manycore", "spare"] });
    const host = await mount(<DesignHierarchyPanel project={project} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    expect(host.querySelector(".hier-unused")!.textContent).toBe("chip_core does not use these modules, so they are not checked and not built: manycore, spare. If one of them is your whole design, choose it as Top module in Project settings. If not, you can leave them.");
    expect(host.textContent).not.toMatch(/remove them|instantiate them/i);
    const tested = { ...project, descriptor: { ...project.descriptor, simulation: { engine: "verilator", top: "chip_tb", trace: true } } } as ProjectInfo;
    await act(async () => { root!.render(<DesignHierarchyPanel project={tested} onOpenSource={vi.fn()} onClose={vi.fn()} />); });
    vi.mocked(api.designHierarchy).mockResolvedValue({ ...data, view: "simulation", top: "chip_tb", unused: ["manycore"] });
    await act(async () => { button(host, "Simulation view").click(); });
    expect(host.querySelector(".hier-unused")!.textContent).toBe("The test chip_tb does not use these modules, so this simulation does not test them: manycore. If you want them tested, choose another test in Project settings. If not, you can leave them.");
  });

  it("opens the copy that the simulation uses when two files have a module of one name, and says which", async () => {
    const twice = { ...project, descriptor: { ...project.descriptor, design: { top: "cpu", sources: ["src/cpu.v", "src/alu.v", "src/alu_new.v"], testbenches: [] } } } as ProjectInfo;
    const answer = (file: string, line: number): DesignHierarchy => ({ ...data, top: "cpu", warnings: ["Two files have alu."], // the words are for people: the names come from the field
      problems: [{ severity: "warning", message: "Two files have alu.", choose: { module: "alu", files: ["src/alu.v", "src/alu_new.v"], used: "src/alu.v", also: {} } }],
      tree: leaf("cpu", "cpu", { file: "src/cpu.v", line: 1, instantiatedAt: null, children: [leaf("cpu.u_alu", "alu", { file, line })] }) });
    for (const [file, line, at] of [["src/alu.v", 3, 3], ["src/alu_new.v", 9, 1]] as const) { // the index names the first copy, or another one as it once did
      vi.mocked(api.designHierarchy).mockResolvedValue(answer(file, line));
      const onOpenSource = vi.fn(), host = await mount(<DesignHierarchyPanel project={twice} onOpenSource={onOpenSource} onClose={vi.fn()} />);
      expect(host.querySelector(".hier-copies")).toBeNull(); // cpu itself stands in one file
      await act(async () => { button(host, "u_alu").click(); });
      expect(host.querySelector(".hier-copies")!.textContent).toBe("Two files have a module alu: src/alu.v, src/alu_new.v. Verilator uses the one in src/alu.v, the first in your list of files. Icarus Verilog and a chip build stop at this. Take the other file out of Circuit files in Project settings.");
      await act(async () => { button(host, "Open definition").click(); });
      expect(onOpenSource).toHaveBeenCalledWith("src/alu.v", at);
      await act(async () => root!.unmount()); document.body.innerHTML = "";
    }
    root = null;
  });

  it("is not green while a module above the top is left out, and says so", async () => {
    const said = "The top module is chip_core, but chip uses it.";
    vi.mocked(api.designHierarchy).mockResolvedValue({ ...data, unused: ["chip"], above: ["chip"], problems: [{ severity: "warning", message: said, useTop: { at: "design.top", names: ["chip"] } }] });
    const host = await mount(<DesignHierarchyPanel project={project} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    expect(host.querySelector(".hier-ok")).toBeNull();
    expect(host.querySelector(".hier-issues")!.textContent).toBe(said);
    expect(host.querySelector(".hier-unused"), "not said twice").toBeNull();
  });

  it("takes an answer only for the view that is chosen when it comes", async () => {
    const answers: { view: string; give: (next: DesignHierarchy) => void; fail: (reason: Error) => void }[] = [];
    vi.mocked(api.designHierarchy).mockImplementation((_, view) => new Promise((give, fail) => { answers.push({ view: view!, give, fail }); }));
    const host = await mount(<DesignHierarchyPanel project={project} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    await act(async () => { button(host, "Simulation view").click(); });
    await act(async () => { button(host, "Synthesis view").click(); });
    expect(answers.map((one) => one.view)).toEqual(["synthesis", "simulation", "synthesis"]);
    await act(async () => { answers[2].give(data); });
    await act(async () => { answers[1].give({ ...data, top: "chip_tb", view: "simulation", issues: ["chip_tb.x: missing"], tree: leaf("chip_tb", "chip_tb") }); });
    expect(host.querySelector(".dialog-bar strong")!.textContent).toBe("chip_core");
    expect(host.querySelector(".hier-path")!.textContent).toBe("chip_core");
    expect(host.querySelector(".hier-issues")).toBeNull();
    await act(async () => { answers[0].fail(new Error("too late")); });
    expect(host.querySelector(".flow-error")).toBeNull();
  });

  it("shows macro placement and integration issues, and filters the tree", async () => {
    vi.mocked(api.designHierarchy).mockResolvedValue({ ...data, issues: ["target.srams u_soc.b9_9: no such instance in chip_core"] });
    const host = await mount(<DesignHierarchyPanel project={project} onOpenSource={vi.fn()} onClose={vi.fn()} />);
    expect(host.querySelector(".hier-issues")!.textContent).toContain("b9_9: no such instance");
    await act(async () => { button(host, "Expand all").click(); });
    await act(async () => { button(host, "b0_0").click(); });
    expect(host.textContent).toContain("Placed at (560, 2400) µm, orientation N");
    expect(matchingPaths(tree, "sram")).toEqual(new Set(["chip_core", "chip_core.u_soc", "chip_core.u_soc.b0_0"]));
    expect(matchingPaths(tree, "")).toBeNull();
    expect(waferSpacePadLink("bidir_oe")).toBe("bidir_PAD[i]: output enable");
    expect(waferSpacePadLink("u_soc")).toBeUndefined();
  });
});
