// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { nameOf, textWithInfo } from "../ui/testing";
import { MappedNetlistViewer } from "./MappedNetlistViewer";

vi.mock("@monaco-editor/react", () => ({ default: ({ value }: { value: string }) => createElement("pre", { "data-testid": "verilog" }, value) }));
vi.mock("./SynthesisSchematic", () => ({ SynthesisSchematic: () => createElement("div", { "data-testid": "overview" }) }));
vi.mock("../api/client", () => ({ api: { yosysStatus: vi.fn() } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const yosys = (available: boolean) => ({ name: "yosys", available, version: null, detail: "" });
beforeEach(() => { vi.mocked(api.yosysStatus).mockReset().mockResolvedValue(yosys(true)); });

const COUNTER = `module counter(clk, q);
  input clk;
  output q;
  sky130_fd_sc_hd__dfxtp_2 _36_ (.CLK(clk), .D(n1), .Q(q));
  sky130_fd_sc_hd__inv_2 _22_ (.A(q), .Y(n1));
endmodule
`;

let root: Root | undefined;
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ""; });

async function mount(onOpenNative?: (focus?: string) => void, source = COUNTER) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(<MappedNetlistViewer source={source} onOpenNative={onOpenNative} />));
  return host;
}
const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")].map(button => button.textContent);

it("without a native opener (an earlier run) opens on the Verilog and offers no native view or control", async () => {
  const host = await mount();
  expect(buttons(host)).toEqual(["Text of the netlist", "Browser overview"]);
  expect(host.querySelector('[data-testid="verilog"]')?.textContent).toBe(COUNTER);
  expect(host.querySelector("button.active")?.textContent).toBe("Text of the netlist");
  expect(host.textContent).not.toMatch(/Drawing of one part|Start at this gate|Yosys/);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Browser overview")!.click());
  expect(host.querySelector('[data-testid="overview"]')).not.toBeNull();
});

it("with a native opener opens on the native view, and words it for any design", async () => {
  const open = vi.fn();
  const host = await mount(open);
  expect(host.querySelector("button.active")?.textContent).toBe("Drawing of one part");
  expect(host.querySelector("option")?.textContent).toBe("Whole design (dense)");
  expect(host.textContent).toContain("The whole design view is available");
  expect(host.textContent).not.toMatch(/CPU|processor/i);
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Open focused native schematic")!.click());
  expect(open).toHaveBeenCalledWith("_36_");
});

it("starts at a register of an IHP netlist, not at the first buffer", async () => {
  const open = vi.fn();
  const host = await mount(open, "module m(clk, q);\n  input clk;\n  output q;\n  sg13g2_buf_1 _01_ (.A(clk), .X(c));\n  sg13g2_dfrbpq_1 _64_ (.CLK(c), .D(q), .Q(q));\nendmodule\n");
  expect(host.querySelector("select")!.value).toBe("_64_");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Open native Yosys view")!.click());
  expect(open).toHaveBeenCalledWith("_64_");
});

it("names its views, its field and the (i) in plain words", async () => {
  const host = await mount(vi.fn());
  expect(buttons(host).slice(0, 3)).toEqual(["Drawing of one part", "Text of the netlist", "Browser overview"]);
  expect(host.querySelector("select")!.closest("label")!.firstChild!.textContent!.trim()).toBe("Start at this gate");
  expect([...host.querySelectorAll("button.ui-info")].map(nameOf)).toEqual(["About Start at this gate"]);
  expect(await textWithInfo(host)).not.toMatch(/Native gate view|Mapped Verilog|Native focus|xdot/i);
});

describe("the native view's buttons", () => {
  const NATIVE = ["Open native Yosys view", "Open focused native schematic"];
  const named = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find(button => button.textContent === text)!;
  const press = async (host: HTMLElement, text: string) => act(async () => named(host, text).click());

  it("are usable when Yosys is there, and the question is the launcher's own (not scoped to a project)", async () => {
    const open = vi.fn();
    const host = await mount(open);
    expect(api.yosysStatus).toHaveBeenCalledWith();
    for (const name of NATIVE) expect(named(host, name).disabled).toBe(false);
    expect(host.textContent).not.toContain("not ready");
    for (const name of NATIVE) await press(host, name);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("say why they cannot run when Yosys is not there, in either view, and Check again unblocks them", async () => {
    vi.mocked(api.yosysStatus).mockResolvedValue(yosys(false));
    const open = vi.fn();
    const host = await mount(open);
    for (const name of NATIVE) {
      expect(named(host, name).disabled).toBe(true);
      expect(named(host, name).title).toBe("Yosys is not ready.");
      expect(host.querySelector(`[id="${named(host, name).getAttribute("aria-describedby")}"]`)?.textContent).toBe("Yosys is not ready.");
      await press(host, name);
    }
    expect(open).not.toHaveBeenCalled();
    await press(host, "Text of the netlist");
    expect(named(host, "Open native Yosys view").disabled).toBe(true);
    expect(host.querySelector(".native-gate-controls")?.textContent).toContain("Yosys is not ready. Check again");
    vi.mocked(api.yosysStatus).mockResolvedValue(yosys(true));
    await press(host, "Check again");
    expect(named(host, "Open native Yosys view").disabled).toBe(false);
    expect(host.textContent).not.toContain("not ready");
  });

  it.each([
    ["is still being asked", () => new Promise<never>(() => undefined)],
    ["failed", () => Promise.reject(new Error("404"))],
    ["comes from an older service without the field", () => Promise.resolve({} as ReturnType<typeof yosys>)],
  ])("stay usable when the answer %s", async (_what, answer) => {
    vi.mocked(api.yosysStatus).mockImplementation(answer);
    const host = await mount(vi.fn());
    for (const name of NATIVE) expect(named(host, name).disabled).toBe(false);
    expect(host.textContent).not.toContain("not ready");
  });

  it("are not asked about for an earlier run, which has no native view", async () => {
    await mount();
    expect(api.yosysStatus).not.toHaveBeenCalled();
  });
});

it("says '1 standard-cell instance', not '1 standard-cell instances'", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const one = "module m(a, y);\n  input a;\n  output y;\n  sky130_fd_sc_hd__inv_2 _1_ (.A(a), .Y(y));\nendmodule\n";
  await act(async () => root!.render(<MappedNetlistViewer source={one} onOpenNative={() => undefined} />));
  expect(host.textContent).toContain("1 standard-cell instance found.");
  expect(host.textContent).not.toContain("1 standard-cell instances");
});
