// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectInfo } from "../types";
import { CircuitChoice } from "./CircuitChoice";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root, host: HTMLElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const DRAWN = "v {}\nC {res.sym} 300 -100 1 0 {name=R1 value=1k}\n";
async function show(path: string, source: string, files: object = { netlist: "analog/a.cir", schematic: "schematic/a.sch" }, busy = false) {
  const use = vi.fn(), descriptor = { analog: { engine: "ngspice", analysis: {}, ...files } } as unknown as ProjectInfo["descriptor"];
  host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
  await act(async () => root.render(<CircuitChoice descriptor={descriptor} path={path} source={source} busy={busy} onUse={use} />));
  return { use, button: host.querySelector("button"), text: host.textContent };
}

it("a text circuit leads back from the drawing", async () => {
  const { use, button, text } = await show("analog/a.cir", "* a circuit");
  expect(text).toContain("Run SPICE simulates a.sch");
  expect(button!.textContent).toBe("Use this circuit");
  expect(button!.title).toBe("Run SPICE then simulates a.cir");
  await act(async () => button!.click());
  expect(use).toHaveBeenCalledWith("analog/a.cir");
});

it("a drawing can be chosen in the same way", async () => {
  const { use, button } = await show("schematic/b.sch", DRAWN);
  await act(async () => button!.click());
  expect(use).toHaveBeenCalledWith("schematic/b.sch");
});

it("says so when it is the chosen one", async () => {
  const { button, text } = await show("schematic/a.sch", DRAWN);
  expect(text).toBe("Run SPICE simulates this file");
  expect(button).toBeNull();
});

it("an empty drawing cannot be chosen, and says why", async () => {
  const { use, button } = await show("schematic/b.sch", "v {}\nG {}\nN 10 10 20 20 {lab=in}\n");
  expect(button!.disabled).toBe(true);
  expect(button!.title).toBe("This drawing is empty.");
  await act(async () => button!.click());
  expect(use).not.toHaveBeenCalled();
});

it("above another file it only names the circuit", async () => {
  const { button, text } = await show("README.md", "# text");
  expect(text).toBe("Run SPICE simulates a.sch");
  expect(button).toBeNull();
});

it("a project whose circuit is not set yet offers the open one", async () => {
  const { button, text } = await show("analog/a.cir", "* a", {});
  expect(text).toBe("Use this circuit");
  expect(button!.disabled).toBe(false);
});

it("waits while the program is busy", async () => {
  expect((await show("analog/a.cir", "* a", undefined, true)).button!.disabled).toBe(true);
});

it.each([".wafersmith/runs/x/simulation.cir", ".siliconbench/runs/x/simulation.cir", ".wafersmith/runs/x/a.sch"])("the copy of a run cannot be chosen: %s", async path => {
  const { button, text } = await show(path, DRAWN);
  expect(button).toBeNull();
  expect(text).toBe("This is the copy of a run. Change the drawing a.sch.");
});

it("the copy of a run leads to the circuit file of a project without a drawing", async () => {
  expect((await show(".wafersmith/runs/x/simulation.cir", "* a", { netlist: "analog/a.cir" })).text).toBe("This is the copy of a run. Change the circuit file a.cir.");
  await act(async () => root.unmount()); host.remove();
  expect((await show(".wafersmith/runs/x/simulation.cir", "* a", {})).text).toBe("This is the copy of a run.");
});
