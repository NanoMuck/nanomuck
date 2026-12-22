// @vitest-environment jsdom
/** INT-03 in the dock shell (W6): the tools of a wave document live in the tab strip, as far as the strip has room. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StripContext } from "../../components/PanelTools";
import { ROOM_MEDIUM, ROOM_MIN, ROOM_WIDE, compactLayout, stripRoom } from "../integration/useShellStrip";
import { createWaveStore } from "../state/store";
import { ContextMenu, fixedHolder } from "../ui/ContextMenu";
import { WaveDocument } from "../ui/WaveDocument";
import { S } from "../ui/strings";
import { VCD_2, click, installDom, uninstallDom, until } from "./doc-support";
import { fakeFrames } from "./render-support";

const width = (element: Element, name: "clientWidth" | "scrollWidth", value: number) => Object.defineProperty(element, name, { configurable: true, get: () => value });

/** A dock group header as the shell draws it: two tabs of 100 px each and the strip actions with 100 px of other items. */
function dockHeader(headerWidth: number) {
  const header = document.createElement("div");
  header.className = "dv-tabs-and-actions-container";
  header.innerHTML = '<div class="dv-tabs-container"><div class="dv-tab"></div><div class="dv-tab"></div></div><div class="strip-actions"><span></span></div>';
  width(header, "clientWidth", headerWidth);
  for (const tab of header.querySelectorAll(".dv-tab")) width(tab, "scrollWidth", 100);
  width(header.querySelector(".strip-actions")!, "scrollWidth", 100);
  document.body.append(header);
  return { header, slot: header.querySelector<HTMLElement>(".strip-actions > span")! };
}
/** The header width that leaves `room` px for the tools (two tabs, the other strip items and the 16 px reserve). */
const headerFor = (room: number) => room + 200 + 100 + 16;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => { await cleanup?.(); cleanup = null; vi.restoreAllMocks(); });

async function mountInDock(room: number) {
  installDom();
  const frames = fakeFrames();
  const { header, slot } = dockHeader(headerFor(room));
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  await act(async () => {
    root.render(
      <StripContext.Provider value={{ slot, panelId: "output:run:wave.vcd" }}>
        <WaveDocument source={VCD_2} onProbe={() => undefined} env={{ engine: { inline: true }, frame: frames.env, store: createWaveStore("digital") }} />
      </StripContext.Provider>,
    );
  });
  await until(() => host.querySelector('[role="slider"]') !== null);
  await act(async () => { frames.flush(); });
  cleanup = async () => { await act(async () => root.unmount()); host.remove(); header.remove(); uninstallDom(); };
  return { host, slot, frames };
}

const toolbars = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(".wave-toolbar")];
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')];
const named = (text: string) => menuItems().find((item) => item.textContent!.includes(text));

describe("INT-03 the tools of a wave document in the dock strip", () => {
  it("INT-03 which set the strip shows follows its room and the width of the document", () => {
    expect(compactLayout(null, "wide")).toBe("wide");
    expect(compactLayout(ROOM_WIDE, "wide")).toBe("wide");
    expect(compactLayout(ROOM_WIDE, "medium")).toBe("medium");
    expect(compactLayout(ROOM_WIDE - 1, "wide")).toBe("medium");
    expect(compactLayout(ROOM_MEDIUM, "wide")).toBe("medium");
    expect(compactLayout(ROOM_MEDIUM - 1, "wide")).toBe("tight");
    expect(compactLayout(ROOM_MIN, "medium")).toBe("tight");
    expect(compactLayout(ROOM_WIDE, "narrow")).toBe("tight");
  });

  it("INT-03 the room is the header less the tabs, the other strip items and a reserve", () => {
    const { header, slot } = dockHeader(900);
    expect(stripRoom(slot, null)).toBe(900 - 200 - 100 - 16);
    width(header, "clientWidth", 200);
    expect(stripRoom(slot, null)).toBe(0);
    width(header, "clientWidth", 0);
    expect(stripRoom(slot, null)).toBeNull();
    header.remove();
    expect(stripRoom(document.createElement("span"), null)).toBeNull();
  });

  it("INT-03 with room the toolbar is in the strip, with a zoom group, and not in the document", async () => {
    const { host, slot } = await mountInDock(ROOM_WIDE + 40);
    await until(() => toolbars(slot).length === 1);
    expect(toolbars(host)).toHaveLength(0);
    const bar = toolbars(slot)[0]!;
    expect(bar.dataset.layout).toBe("wide");
    const zoom = bar.querySelector('[role="group"][aria-label="Zoom"]')!;
    const buttons = [...zoom.querySelectorAll("button")];
    expect(buttons.map((button) => button.querySelector(".wave-sr-only")!.textContent)).toEqual(["Zoom out", "Zoom in"]);
    expect(buttons.map((button) => button.querySelector('[aria-hidden="true"]')!.textContent)).toEqual([S.strip.zoomOutMark, S.strip.zoomInMark]);
    expect(bar.querySelector('[data-tool="table"]')).not.toBeNull();
    // Closing the signal browser returns focus to its button, which is in the strip.
    const signals = bar.querySelector<HTMLButtonElement>('[data-tool="signals"]')!;
    await click(signals);
    expect(signals.getAttribute("aria-expanded")).toBe("true");
    await click(signals);
    await until(() => document.activeElement === signals);
  });

  it("INT-03 with little room the strip shows the tight set and the ... menu keeps every other tool", async () => {
    const { host, slot } = await mountInDock(ROOM_MIN + 20);
    await until(() => toolbars(slot)[0]?.dataset.layout === "tight");
    const bar = toolbars(slot)[0]!;
    expect(toolbars(host)).toHaveLength(0);
    const shown = [...bar.querySelectorAll<HTMLElement>("button")].map((button) => button.dataset.command ?? button.dataset.tool ?? "info");
    expect(shown).toEqual(["time.fit", "time.zoomOut", "time.zoomIn", "signals", "export", "info", "more"]);

    const more = bar.querySelector<HTMLButtonElement>('[data-tool="more"]')!;
    await click(more);
    const menu = document.querySelector('[role="menu"]')!.closest(".ui-menu-pop");
    expect(menu).not.toBeNull();                                          // the kit surface, not text over the waves
    for (const label of [S.strip.table, "Find value", "Marker table", "Save view", S.follow.toggle]) expect(named(label), label).toBeDefined();
    expect(named(S.follow.toggle)!.getAttribute("role")).toBe("menuitemcheckbox");
    expect(named(S.strip.table)!.getAttribute("aria-checked")).toBe("false");
    await click(named(S.strip.table)!);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(host.querySelector(".wave-doc table")).not.toBeNull();

    await click(bar.querySelector('[data-tool="export"]')!);
    expect(document.querySelector('[role="menu"]')!.closest(".ui-menu-pop")).not.toBeNull();
    expect(named("Image (PNG)")).toBeDefined();
  });

  it("INT-03 with hardly any room the document draws its own toolbar, so nothing is cut off", async () => {
    const { host, slot } = await mountInDock(ROOM_MIN - 1);
    await until(() => toolbars(host).length === 1);
    expect(toolbars(slot)).toHaveLength(0);
    expect(toolbars(host)[0]!.dataset.layout).toBe("wide");                // the width of the document decides, as outside the dock
    expect(toolbars(host)[0]!.querySelector('[data-tool="table"]')).not.toBeNull();
  });
});

describe("the menus of the tools inside a dock panel", () => {
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, x: left, y: top, width, height, toJSON: () => ({}) }) as DOMRect;

  it("INT-03 a menu under a transformed panel overlay opens at its point and stays inside the overlay", async () => {
    const overlay = document.createElement("div");
    overlay.style.transform = "translate(0px, 0px)";
    document.body.append(overlay);
    const root = createRoot(overlay);
    cleanup = async () => { await act(async () => root.unmount()); overlay.remove(); };
    // The window is 1024 x 768 here; the panel is 600 x 400 at (300, 100), and a fixed box at 0, 0 lands on its corner.
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(768);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => rect(300, 100, 600, 400));
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(220);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    const menu = () => overlay.querySelector<HTMLElement>(".wave-context-menu")!;

    await act(async () => root.render(<ContextMenu x={400} y={150} className="a" onClose={() => undefined}>rows</ContextMenu>));
    expect(fixedHolder(menu())).toBe(overlay);
    expect([menu().style.left, menu().style.top]).toEqual(["100px", "50px"]);           // 400, 150 on screen
    // Near the right edge of the panel (900), not of the window, the menu flips to the other side of the point.
    await act(async () => root.render(<ContextMenu x={850} y={150} className="a" onClose={() => undefined}>rows</ContextMenu>));
    expect(menu().style.left).toBe("330px");                                            // 630 on screen: 850 - 220
    expect(menu().style.maxHeight).toBe("384px");

    overlay.style.transform = "";
    expect(fixedHolder(menu())).toBeNull();
    await act(async () => root.render(<ContextMenu x={400} y={150} className="b" onClose={() => undefined}>rows</ContextMenu>));
    expect([menu().style.left, menu().style.top, menu().style.maxHeight]).toEqual(["400px", "150px", ""]);
  });
});
