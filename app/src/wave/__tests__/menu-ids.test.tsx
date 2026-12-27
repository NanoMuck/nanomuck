// @vitest-environment jsdom
/** Every menu of the waveform viewer has one id for one row: with two, one row could take the place of the other. React names a double id on the console. */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MenuList } from "../../ui/Menu";
import { mount } from "../../ui/testing";
import { NARROW, RC_AC, RC_TRAN, click, mountAnalog } from "./analog-doc-support";
import { makeVcdRaw, selectKeys } from "./digital-support";
import { mountDocument, press } from "./doc-support";

const VCD = makeVcdRaw(["$var wire 1 ! clk $end", "$var wire 4 # count [3:0] $end"], [[0, ["0!", "b0000 #"]], [5, ["1!", "b0001 #"]], [10, ["0!", "b0010 #"]]]);
let done: (() => Promise<void>) | null = null;
afterEach(async () => { await done?.(); done = null; vi.restoreAllMocks(); });
const listen = () => { const said = vi.spyOn(console, "error").mockImplementation(() => undefined); return () => said.mock.calls.map(call => call.map(String).join(" ")).filter(line => line.includes("same key")); };
const rows = () => [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map(row => row.querySelector(".ui-menu-label")!.textContent!);

it("a double id is heard", async () => {
  const twice = listen();
  await mount(<MenuList label="Menu" onDismiss={() => undefined} entries={[{ kind: "heading", id: "a", label: "A" }, { kind: "separator", id: "a" }]} />);
  expect(twice()).toHaveLength(1);
});

it("the menus of a digital document: a bus drawn as a curve, the tools and the export", async () => {
  const twice = listen();
  const m = await mountDocument({ source: VCD, onUseInAnalog: () => undefined }, { sizes: NARROW }); done = m.unmount;
  const count = '.wave-row[data-row^="top.count"]', key = m.host.querySelector<HTMLElement>(count)!.dataset.row!;
  await selectKeys(m.store, [key]); await press(m.host.querySelector('[role="slider"]')!, "d");
  const open = (row: string) => act(async () => { m.host.querySelector(row)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
  await open(count);
  expect(rows()).toEqual(expect.arrayContaining(["Use in an analog circuit…", "Copy path", "Remove from view"]));
  await press(document.querySelector('[role="menu"]')!, "Escape");
  await click(m.host.querySelector('[data-tool="more"]')!);
  expect(rows().length).toBeGreaterThan(5);
  await m.unmount(); done = null;
  const wide = await mountDocument({ source: VCD }); done = wide.unmount;
  await click(wide.host.querySelector('[data-tool="export"]')!);
  expect(rows().length).toBeGreaterThan(5);
  expect(twice()).toEqual([]);
});

it.each([["the times of a circuit", RC_TRAN], ["its frequencies", RC_AC]])("the menus of an analog document with %s: the long menu and the lane of a trace", async (_what, source) => {
  const twice = listen();
  const m = await mountAnalog({ source }, { sizes: NARROW }); done = m.unmount;
  await click(m.host.querySelector('[data-tool="more"]')!);
  expect(rows().length).toBeGreaterThan(5);
  await press(document.querySelector('[role="menu"]')!, "Escape");
  await m.unmount(); done = null;
  const wide = await mountAnalog({ source }); done = wide.unmount;
  await click(wide.host.querySelector('[data-menu="0"]')!);
  expect(rows().length).toBeGreaterThan(3);
  expect(twice()).toEqual([]);
});
