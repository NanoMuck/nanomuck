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
