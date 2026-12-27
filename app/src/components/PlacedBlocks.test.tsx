// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { OwnBlockForm, PlaceForm, SramForm } from "./PlacedBlocks";

vi.mock("../api/client", () => ({ api: { readFile: vi.fn(async () => "") } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => { document.body.innerHTML = ""; });
const said = vi.fn();
type Form = (props: { value: unknown; change: (value: unknown) => void }) => React.ReactNode;
const forms: [name: string, remove: string, add: string, value: unknown, form: Form][] = [
  ["Own memories", "Remove SRAM 1", "Add SRAM macro", [{ instance: "u_ram", location: [500, 500] }], (props) => <SramForm {...props} onProblem={said} examples />],
  ["Own blocks", "Remove block 1", "Add own block", [{ instance: "u_dac", cell: "dac", gds: "ip/dac.gds", lef: "ip/dac.lef", verilog: "ip/dac.v", location: [900, 900] }], (props) => <OwnBlockForm {...props} onProblem={said} examples root="demo" files={[]} />],
  ["Places of finished blocks", "Remove place 1", "Add a place", { u_a: { block: "count4", location: [30, 50] } }, (props) => <PlaceForm {...props} onProblem={said} blocks={[]} />],
];
async function mount(first: unknown, form: Form) {
  const Page = () => { const [value, change] = useState(first); return form({ value, change }); };
  const host = document.createElement("div"); document.body.append(host);
  await act(async () => createRoot(host).render(<Page />));
  return host;
}

it.each(forms)("%s: the cursor goes to a box with this name when the last row goes and none can be added", async (name, remove, add, value, form) => {
  const host = await mount(value, form), button = host.querySelector<HTMLButtonElement>(`[aria-label="${remove}"]`)!;
  await act(async () => { button.focus(); button.click(); });
  expect(button.isConnected).toBe(false);
  expect([...host.querySelectorAll("button")].find(item => item.textContent === add)!.disabled).toBe(true);
  const here = document.activeElement!;
  expect([here.getAttribute("role"), here.getAttribute("aria-label")]).toEqual(["group", name]);
});

it("the list Turn is as wide as its longest choice, so no choice is cut off", async () => {
  // @ts-ignore Node built-ins have no types here.
  const { readFileSync } = await import("node:fs"), css = readFileSync("src/components/wafer-space.css", "utf8") as string;
  const host = await mount(forms[2]![3], forms[2]![4]), rule = /^(\.placed-blocks \.ws-table select\S+) \{ min-width: max-content; \}/m.exec(css);
  expect(rule && [...host.querySelectorAll(rule[1]!)].map(item => item.getAttribute("aria-label"))).toEqual(["Place 1 turn"]);
});
