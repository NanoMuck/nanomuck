// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { PanelTools, StripContext } from "./PanelTools";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const undo of cleanup.reverse()) await undo(); cleanup = []; });

async function mount(node: ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanup.push(async () => { await act(async () => root.unmount()); host.remove(); });
  return host;
}

it("outside the dock the tools are a labelled toolbar in the panel, with the (i) as the kit popover", async () => {
  const host = await mount(<PanelTools info="What this panel shows." infoLabel="About this panel"><button type="button">Refresh</button></PanelTools>);
  const toolbar = host.querySelector('[role="toolbar"]')!;
  expect(toolbar.getAttribute("aria-label")).toBe("Panel tools");
  expect([...toolbar.querySelectorAll("button")].map(button => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Refresh", "About this panel"]);
  const info = toolbar.querySelector<HTMLButtonElement>('button[aria-label="About this panel"]')!;
  expect(info.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => { info.click(); });
  expect(info.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="dialog"]')?.textContent).toBe("What this panel shows.");
  expect(info.getAttribute("aria-controls")).toBe(document.querySelector('[role="dialog"]')!.id);
  await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(info.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(info);
});

it("in the dock the tools render in the strip slot of the group, and a background tab renders none", async () => {
  const slot = document.createElement("div"); slot.className = "strip-tools"; document.body.append(slot);
  cleanup.push(async () => slot.remove());
  const host = await mount(<StripContext.Provider value={{ slot, panelId: "results" }}><section aria-label="Panel body">body<PanelTools><button type="button">Refresh</button></PanelTools></section></StripContext.Provider>);
  expect(slot.querySelector("button")?.textContent).toBe("Refresh");
  expect(host.querySelector("button")).toBeNull();
  expect(host.querySelector('[role="toolbar"]')).toBeNull();
  await act(async () => { /* the same panel as a background tab: its group slot is not offered */ });
  const hidden = await mount(<StripContext.Provider value={{ slot: null, panelId: "results" }}><PanelTools><button type="button">Hidden tool</button></PanelTools></StripContext.Provider>);
  expect(hidden.querySelector("button")).toBeNull();
  expect(document.body.textContent).not.toContain("Hidden tool");
});
