// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { COMMANDS, commandsFor } from "../state/commands";
import { ShortcutSheet, keyLabel } from "../ui/ShortcutSheet";
import { S } from "../ui/strings";
import { VCD_2, click, mountDocument, press, texts, type Mounted } from "./doc-support";

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');

describe("W3b2-NAV-06 the shortcut sheet", () => {
  it("W3b2-NAV-06 ? opens the sheet with every command, its keys and the pointer map; Esc closes it and focus returns", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    const slider = mounted.host.querySelector<HTMLElement>('[role="slider"]')!;
    slider.focus();
    await press(slider, "?");
    const sheet = dialog()!;
    expect(sheet.querySelector("h2")!.textContent).toBe("Keyboard and pointer");
    const rowOf = (id: string) => sheet.querySelector(`[data-command="${id}"] dd`)!.textContent;
    expect(rowOf("time.fit")).toBe("F");
    expect(rowOf("rows.moveUp")).toBe("Alt+Up");
    expect(rowOf("rows.add")).toBe("A");
    expect(rowOf("view.table")).toBe("T");
    expect(rowOf("view.redo")).toBe("Ctrl+Shift+Z or Ctrl+Y");
    // Every command of the digital registry is on the sheet, once.
    const ids = [...sheet.querySelectorAll("[data-command]")].map((el) => (el as HTMLElement).dataset.command);
    expect(ids.sort()).toEqual(commandsFor("digital").map((c) => c.id).sort());
    expect(texts(sheet, '[data-list="pointer"] dt')).toEqual(S.sheet.pointerMap.map(([gesture]) => gesture));
    await press(sheet, "Escape");
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(slider);
  });

  it("W3b2-NAV-06 a key found by its position shows the character of the current layout (de-DE)", async () => {
    const filter = COMMANDS.find((c) => c.id === "rows.filter")!;
    const spec = filter.keys[0]!;
    expect(keyLabel(spec, null)).toBe("/");
    const german = new Map([["Slash", "-"], ["BracketLeft", "ü"]]);
    expect(keyLabel(spec, german)).toBe("-");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(<ShortcutSheet open commands={[filter]} layout={german} onClose={() => undefined} />); });
    expect(dialog()!.querySelector('[data-command="rows.filter"] kbd')!.textContent).toBe("-");
    await act(async () => root.unmount());
  });
});

describe("W3b2-INT-03 the strip", () => {
  it("W3b2-INT-03 with a toolsHost the tools render into the host's strip, without one the viewer draws its own", async () => {
    const toolsHost = document.createElement("div");
    document.body.append(toolsHost);
    mounted = await mountDocument({ source: VCD_2, toolsHost });
    expect(toolsHost.querySelector('.wave-toolbar [data-command="time.fit"]')).not.toBeNull();
    expect(mounted.host.querySelector(".wave-toolbar")).toBeNull();
    await mounted.unmount();
    mounted = await mountDocument({ source: VCD_2 });
    expect(mounted.host.querySelector('.wave-toolbar[data-layout="wide"] [data-command="time.fit"]')).not.toBeNull();
  });

  it("W3b2-INT-03 at a narrow width the strip keeps Fit and Signals (n) and the rest is in the ... menu", async () => {
    mounted = await mountDocument({ source: VCD_2 }, { sizes: { doc: { w: 400, h: 420 }, pane: { w: 200, h: 300 } } });
    const bar = mounted.host.querySelector<HTMLElement>(".wave-toolbar")!;
    expect(bar.dataset.layout).toBe("narrow");
    expect([...bar.querySelectorAll(".wave-tool")].map((b) => b.textContent)).toEqual(["Fit", "Signals (2)", "Table", "..."]);
    await click(bar.querySelector('[data-tool="more"]')!);
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent ?? "");
    expect(items.some((t) => t.startsWith("Zoom out"))).toBe(true);
    expect(items.some((t) => t.startsWith("Undo (Nothing to undo)"))).toBe(true);
    const shortcuts = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent!.startsWith("Shortcuts"))!;
    await click(shortcuts);
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Keyboard and pointer");
  });
});
