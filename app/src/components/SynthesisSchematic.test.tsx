// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_DRAWN } from "../synthesis/netlist";
import { fitZoom, stepZoom, SynthesisSchematic } from "./SynthesisSchematic";

const viz = vi.hoisted(() => ({ renderString: vi.fn((_graph: { nodes: { name: string }[] }, _options: unknown) => '<svg width="90pt" height="60pt"></svg>'), instance: vi.fn() }));
vi.mock("@viz-js/viz", () => ({ instance: viz.instance }));
beforeEach(() => { viz.renderString.mockClear(); viz.instance.mockReset().mockReturnValue(new Promise(() => undefined)); });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("Fit shows the whole drawing", () => {
  const view = { offsetWidth: 724, offsetHeight: 378 };
  const fits = (drawing: { width: number; height: number }) => {
    const zoom = fitZoom(view, drawing);
    expect(drawing.width * zoom + 32).toBeLessThanOrEqual(view.offsetWidth);
    expect(drawing.height * zoom + 32).toBeLessThanOrEqual(view.offsetHeight);
    return zoom;
  };
  it("is limited by the height when the drawing is tall, and by the width when it is wide", () => {
    expect(fits({ width: 4375, height: 3000 })).toBeCloseTo((378 - 33) / 3000);
    expect(fits({ width: 4375, height: 300 })).toBeCloseTo((724 - 33) / 4375);
  });
  it("never enlarges, goes under the old 8 % floor for a big design, and takes a hidden view as an ordinary one", () => {
    expect(fits({ width: 200, height: 100 })).toBe(1);
    expect(fits({ width: 12000, height: 3000 })).toBeLessThan(0.08);
    expect(fitZoom({ offsetWidth: 0, offsetHeight: 0 }, { width: 2000, height: 100 })).toBeCloseTo((1000 - 33) / 2000);
  });
});

describe("the zoom buttons", () => {
  it("work below 5 %, where Fit can put a big design, and keep their two ends", () => {
    expect(stepZoom(0.04, 0.75)).toBeCloseTo(0.03);
    expect(stepZoom(0.02, 0.75)).toBe(0.02);
    expect(stepZoom(0.03, 1.333)).toBeCloseTo(0.04);
    expect(stepZoom(3.9, 1.333)).toBe(4);
  });
});

describe("the schematic's header and zoom-out button", () => {
  const ONE = "module m(a, y);\n  input a;\n  output y;\n  sky130_fd_sc_hd__dfxtp_2 _1_ (.CLK(clk), .D(a), .Q(y));\nendmodule\n";
  let host: HTMLElement | null = null;
  afterEach(() => { host?.remove(); host = null; });
  const show = async (source = ONE) => {
    host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<SynthesisSchematic source={source} />));
    return host;
  };

  it("counts one cell and one register as one", async () => {
    const view = await show();
    expect(view.querySelector(".synthesis-toolbar span")!.textContent).toBe("1 cell · 1 register · 2 visible connections");
  });

  it("counts the registers of an IHP netlist, whose names have one underscore after the library", async () => {
    const view = await show(ONE.replace("sky130_fd_sc_hd__dfxtp_2", "sg13cmos5l_dfrbpq_1"));
    expect(view.querySelector(".synthesis-toolbar span")!.textContent).toContain("1 cell · 1 register ·");
  });

  it("disables zoom out at the smallest zoom, and zoom in at the largest", async () => {
    const view = await show();
    const out = view.querySelector<HTMLButtonElement>('[aria-label="Zoom out schematic"]')!, into = view.querySelector<HTMLButtonElement>('[aria-label="Zoom in schematic"]')!;
    expect(out.disabled).toBe(false);
    for (let press = 0; press < 20; press++) await act(async () => out.click());
    expect(view.textContent).toContain("2%");
    expect(out.disabled).toBe(true);
    expect(into.disabled).toBe(false);
    for (let press = 0; press < 30; press++) await act(async () => into.click());
    expect(view.textContent).toContain("400%");
    expect(into.disabled).toBe(true);
    expect(out.disabled).toBe(false);
  });
});

describe("a design that is too large for one picture", () => {
  /** A chain of gates: each one is connected to the one before and the one after. */
  const chain = (cells: number) => `module chip(a, y);\n  input a;\n  output y;\n${Array.from({ length: cells }, (_, n) => `  sky130_fd_sc_hd__inv_2 _g${n}_ (.A(${n ? `n${n - 1}` : "a"}), .Y(${n === cells - 1 ? "y" : `n${n}`}));\n`).join("")}endmodule\n`;
  let host: HTMLElement, root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    vi.useFakeTimers();
    viz.instance.mockResolvedValue({ renderString: viz.renderString });
    URL.createObjectURL = vi.fn(() => "blob:drawing"); URL.revokeObjectURL = vi.fn();
    host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
  const show = (source: string, onOnePart?: () => void) => act(async () => { root.render(<SynthesisSchematic source={source} onOnePart={onOnePart} />); });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const type = (text: string) => act(async () => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const drawn = () => viz.renderString.mock.calls.map(([graph]) => graph.nodes.map((node) => node.name));

  it("is not laid out: the page says what to type, and the header still counts the whole design", async () => {
    const one = vi.fn();
    await show(chain(1138), one);
    await wait(2000);
    expect(viz.renderString).not.toHaveBeenCalled();
    expect(host.textContent).toContain("1,138 cells are too many for one picture");
    expect(host.textContent).toContain("Type the name of a cell or a net above");
    expect(host.querySelector(".synthesis-toolbar span")!.textContent).toBe("1138 cells · 0 registers · 1139 visible connections");
    await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Drawing of one part")!.click());
    expect(one).toHaveBeenCalledTimes(1);
  });

  it("is drawn after a name was typed, once, with the neighbours only", async () => {
    await show(chain(200));
    for (const text of ["_", "_g", "_g7", "_g70", "_g70_"]) { await type(text); await wait(50); }
    expect(viz.renderString).not.toHaveBeenCalled();
    await wait(300);
    expect(drawn()).toEqual([["cell:_g69_", "cell:_g70_", "cell:_g71_"]]);
    expect(host.querySelector("img")).not.toBeNull();
  });

  it("asks for more of the name while too many cells match", async () => {
    await show(chain(400));
    await type("inv_2");
    await wait(2000);
    expect(viz.renderString).not.toHaveBeenCalled();
    expect(host.textContent).toContain("400 cells match. Type more of the name.");
  });

  /** Buffers whose output drives many registers, and one input for each of them. */
  const fan = (nets: [cell: string, net: string, registers: number][]) => `module chip(${nets.map((_, n) => `a${n}`).join(", ")});\n${nets.map((_, n) => `  input a${n};\n`).join("")}${nets.map(([cell, net, registers], n) =>
    `  sky130_fd_sc_hd__buf_2 ${cell} (.A(a${n}), .X(${net}));\n${Array.from({ length: registers }, (_, r) => `  sky130_fd_sc_hd__dfxtp_2 r${n}_${r} (.D(${net}), .Q(q${n}_${r}));\n`).join("")}`).join("")}endmodule\n`;
  const said = async (text: string) => { await type(text); await wait(400); return host.querySelector(".ui-empty")?.textContent ?? ""; };

  it("says how much hangs on one name, instead of asking for more of a name that is complete", async () => {
    await show(fan([["_900_", "en", 200]]));
    expect(await said("_900_")).toContain("_900_ is connected to 201 cells, inputs and outputs, too many for one picture");
    expect(await said("_900")).toContain("_900_ is connected to 201 cells, inputs and outputs");
    expect(await said("EN")).toContain("en is connected to 201 cells, too many for one picture");
    expect(await said("en")).toContain("Type a cell or a net with fewer connections.");
    expect(host.textContent).not.toContain("Type more of the name");
    expect(viz.renderString).not.toHaveBeenCalled();
  });

  it("counts only the names that match, and draws the one whose full name was typed", async () => {
    await show(fan([["u1", "s1", 60], ["u12", "s12", 60], ["u13", "s13", 60]]));
    expect(await said("u1")).toBe("");
    expect(drawn().at(-1)).toHaveLength(62); // u1, its input and its registers
    expect(await said("s1")).toBe("");
    expect(drawn().at(-1)).toHaveLength(61); // the net s1: its driver and its registers
    expect(await said("s")).toContain("3 nets match. Type more of the name.");
    expect(await said("u")).toContain("3 cells match. Type more of the name.");
    await show(chain(400));
    expect(await said("n")).toContain("799 cells and nets match. Type more of the name.");
  });

  it("does no work for a page that was left, and draws a small design at once", async () => {
    await show(chain(60));
    await wait(0);
    expect(drawn().map((nodes) => nodes.length)).toEqual([62]);
    await type("_g5");
    await act(async () => root.unmount());
    await wait(2000);
    expect(viz.renderString).toHaveBeenCalledTimes(1);
    // Left while the layout program was still loading: its work is not begun.
    let ready!: (value: unknown) => void;
    viz.instance.mockReturnValue(new Promise((resolve) => { ready = resolve; }));
    root = createRoot(host);
    await show(chain(MAX_DRAWN - 2));
    await wait(0);
    expect(host.textContent).toContain(`Drawing ${MAX_DRAWN - 2} cells`);
    await act(async () => root.unmount());
    await act(async () => { ready({ renderString: viz.renderString }); });
    await wait(2000);
    expect(viz.renderString).toHaveBeenCalledTimes(1);
    root = createRoot(host);
  });
});
