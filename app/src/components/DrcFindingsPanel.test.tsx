// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DrcFindingsList } from "./DrcFindingsPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let findings: object[] = [];
vi.mock("../api/client", async importOriginal => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { drcFindings: async () => ({ gds: "final/chip.gds", findings, truncated: false }) },
}));

let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = async (...given: object[]) => {
  findings = given;
  const open = vi.fn();
  await act(async () => root.render(<DrcFindingsList descriptorPath="/p/a.nanomuck" job="asic-1" onOpen={open} />));
  return open;
};
const rows = () => [...host.querySelectorAll("li")];
const inPad = { tool: "KLayout", rule: "m2.3ab", cell: "pad_vddio_cell", box: [-0.049, -1.235, 0.1, -1.1], markers: "drc.lyrdb" };

it("gives a finding inside a cell its place in the layout, and KLayout goes there", async () => {
  const open = await show({ ...inPad, chipBox: [539.9, 205.065, 540.049, 205.2] });
  expect(rows()[0].querySelector("code")!.textContent).toBe("(539.900, 205.065) – (540.049, 205.200) µm");
  expect(rows()[0].textContent).toContain("Inside its cell: (-0.049, -1.235) – (0.100, -1.100) µm.");
  act(() => rows()[0].querySelector("button")!.click());
  expect(open.mock.calls[0][0]).toBe("final/chip.gds");
  expect(open.mock.calls[0][1]).toMatchObject({ box: [539.9, 205.065, 540.049, 205.2], markers: "drc.lyrdb" });
});

it("does not go to a wrong place when the place of the cell is not known", async () => {
  await show({ ...inPad, chipBox: null });
  expect(rows()[0].textContent).toContain("These numbers count inside the cell.");
  expect(rows()[0].querySelector("button")!.disabled).toBe(true);
});

it("shows what is not a fault last, and a finding of the top cell as it is", async () => {
  const open = await show({ ...inPad, tool: "Magic", rule: "met4.2", cell: "chip", verdict: "explained", reason: "not in the real layout" }, { ...inPad, cell: "chip", box: [1, 2, 3, 4] });
  expect(rows().map(row => row.querySelector("b")!.textContent)).toEqual(["KLayout m2.3ab", "Magic met4.2"]);
  expect(rows()[0].textContent).not.toContain("Inside its cell");
  act(() => rows()[0].querySelector("button")!.click());
  expect(open.mock.calls[0][1]).toMatchObject({ box: [1, 2, 3, 4] });
});
