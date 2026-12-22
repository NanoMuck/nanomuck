// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { CellChoices } from "../types";
import { CellPicker } from "./CellPicker";

vi.mock("../api/client", () => ({ api: { cellChoices: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const lib = "gf180mcu_fd_sc_mcu7t5v0";
const cell = (short: string, about: string, weak = false) => ({ name: `${lib}__${short}`, short, area: 20, function: "", about, inRow: weak ? 4 : 2, weak });
const choices: CellChoices & { build: { final?: boolean } } = {
  pdk: "gf180mcuD", library: lib, error: null,
  cells: [cell("nor4_1", "A NOR gate with 4 inputs in size 1.", true), cell("nor2_1", "A NOR gate with 2 inputs in size 1."), cell("dffrnq_1", "A flip-flop: it stores one bit on a clock edge in size 1.")],
  build: { run: "asic-1", step: "55-openroad-stapostpnr", final: true, corners: ["max_ss_125C_4v50"], slowest: [{ name: "gf180mcu_fd_io__bi_24t", short: "bi_24t", delayNs: 2.8, count: 38 }, { name: `${lib}__dffrnq_1`, short: "dffrnq_1", delayNs: 2.33, count: 788 }], counts: { [`${lib}__dffrnq_1`]: 788 } },
};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });
async function mount(element: React.ReactElement) {
  const point = document.createElement("div"); document.body.append(point);
  root = createRoot(point);
  await act(async () => { root!.render(element); });
  await act(async () => { await Promise.resolve(); });
  return document.body;
}
const button = (text: string) => [...document.body.querySelectorAll("button")].find(item => item.textContent?.startsWith(text))!;
const rows = () => [...document.body.querySelectorAll(".cell-picker-table tbody tr")].map(row => row.querySelector("code")!.textContent);
function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the list of cells to leave out", () => {
  it("lists the library with the slow cells of the last build first and keeps patterns", async () => {
    vi.mocked(api.cellChoices).mockResolvedValue(choices);
    const apply = vi.fn();
    const host = await mount(<CellPicker descriptorPath="demo/x.sbproj" value={[`${lib}__dly*`]} onClose={() => {}} onApply={apply} />);
    expect(api.cellChoices).toHaveBeenCalledWith("demo/x.sbproj");
    expect(host.textContent).toContain("· 3 cells. Times: newest build with timing after the layout asic-1, the longest single step of each cell on the slowest paths of 1 corner.");
    expect(rows()).toEqual(["dffrnq_1", "nor4_1", "nor2_1"]);
    expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(`${lib}__dly*`);
    expect(host.querySelector(".cell-picker-table tbody tr:nth-child(2)")!.textContent).toContain("weak");

    await act(async () => { button("Tick the weak gates (1)").click(); });
    expect(button("Tick the weak gates")).toBeUndefined();
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="Leave out nor2_1"]')!.click(); });
    expect(host.textContent).toContain("2 cells and 1 pattern left out.");
    await act(async () => { button("Use these").click(); });
    expect(apply).toHaveBeenCalledWith([`${lib}__dly*`, `${lib}__nor2_1`, `${lib}__nor4_1`]);
  });

  it("says that the times are an estimate when no build has got as far as the timing after its layout", async () => {
    vi.mocked(api.cellChoices).mockResolvedValue({ ...choices, build: { ...choices.build!, final: false, counts: {} } } as typeof choices);
    const host = await mount(<CellPicker descriptorPath="demo/x.sbproj" value={[]} onClose={() => {}} onApply={() => {}} />);
    expect(host.textContent).toContain("Times: newest build asic-1, the longest single step");
    expect(host.textContent).toContain("They are an early estimate from before the layout: build to the end before you choose cells by them.");
  });

  it("closes without saving when nothing changed, and keeps the order of the project", async () => {
    vi.mocked(api.cellChoices).mockResolvedValue(choices);
    const apply = vi.fn(), close = vi.fn();
    await mount(<CellPicker descriptorPath="demo/x.sbproj" value={[`${lib}__dly*`, `${lib}__nor4_1`]} onClose={close} onApply={apply} />);
    await act(async () => { button("Use these").click(); });
    expect(apply).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("finds cells by what they are and shows only the slow ones on request", async () => {
    vi.mocked(api.cellChoices).mockResolvedValue(choices);
    const host = await mount(<CellPicker descriptorPath="demo/x.sbproj" value={[]} onClose={() => {}} onApply={() => {}} />);
    await act(async () => { type(host.querySelector<HTMLInputElement>('input[placeholder^="nor4"]')!, "flip-flop"); });
    expect(rows()).toEqual(["dffrnq_1"]);
    await act(async () => { type(host.querySelector<HTMLInputElement>('input[placeholder^="nor4"]')!, ""); });
    await act(async () => { host.querySelector<HTMLInputElement>(".cell-picker-check input")!.click(); });
    expect(rows()).toEqual(["dffrnq_1"]);
  });

  it("still offers the build's cells and patterns when the library cannot be read", async () => {
    vi.mocked(api.cellChoices).mockResolvedValue({ ...choices, cells: [], error: "The cell library could not be read (exit code 2)." });
    const close = vi.fn();
    const host = await mount(<CellPicker descriptorPath="demo/x.sbproj" value={["my_cell", "a*", "b_cell"]} onClose={close} onApply={() => {}} />);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("could not be read");
    expect(rows()).toEqual(["bi_24t", "dffrnq_1", "b_cell", "my_cell"]);
    await act(async () => { button("Cancel").click(); });
    expect(document.body.textContent).not.toContain("Discard unsaved changes?");
    expect(close).toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Leave out my_cell"]')!.checked).toBe(true);
    expect(button("Tick the weak gates")).toBeUndefined();
  });
});
