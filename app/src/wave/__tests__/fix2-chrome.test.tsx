// @vitest-environment jsdom
/**
 * FIX2, the rest of the second independent look (at 1184264): the status line cut messages in the middle of a word
 * (item 6), the row menu was 673 px tall with eight colours named but not shown and Revert view was only inside Export
 * (item 7), and the first open of a trace asked for a saved view that is not there and got an error (item 8). Each test
 * fails on that commit; e2e/wave-fix2.spec.ts looks at all of it in the app.
 */
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { projectViewStore } from "../integration/projectStore";
import { FileTools, TIGHT_MENU } from "../ui/common";
import type { CommandHost } from "../state/commands";
import { makeSimpleVcd } from "./digital-support";
import { click, mountDocument, press, type Mounted } from "./doc-support";
import { createRoot } from "react-dom/client";

// Vitest replaces CSS imports with an empty string, so the stylesheet is read from disk (see palette.test.ts).
// @ts-ignore
const { readFileSync } = await import("node:fs");
const waveCss = (readFileSync("src/wave/wave.css", "utf8") as string).split(String.fromCharCode(13)).join("");
const rule = (selector: string): string => {
  const start = waveCss.indexOf(`\n${selector} {`);
  expect(start, `the rule ${selector}`).toBeGreaterThanOrEqual(0);
  return waveCss.slice(waveCss.indexOf("{", start) + 1, waveCss.indexOf("}", start));
};

let mounted: Mounted | undefined;
afterEach(async () => { await mounted?.unmount(); mounted = undefined; vi.restoreAllMocks(); });

describe("FIX2-6 the status line never cuts a message", () => {
  it("FIX2-6 a message wraps or takes a line of its own; nothing of it is elided", () => {
    const message = rule(".wave-statusbar > .wave-message");
    expect(message).toContain("white-space: normal");
    expect(message).toContain("flex: 0 0 auto");
    expect(message).not.toMatch(/ellipsis|overflow: hidden/);
    expect(rule(".wave-statusbar")).toContain("flex-wrap: wrap");
    // No later rule shortens it again.
    expect(waveCss).not.toMatch(/\.wave-message[^{]*\{[^}]*(ellipsis|min-width: 14ch)/);
  });
});

describe("FIX2-7 the row menu is short and shows its colours", () => {
  const vcd = makeSimpleVcd([{ id: "!", name: "clk" }], [[0, ["0!"]], [5, ["1!"]], [10, ["0!"]]]);

  it("FIX2-7 the colours are one row of swatches with their names; Left and Right move along it", async () => {
    mounted = await mountDocument({ source: vcd });
    const row = mounted.host.querySelector<HTMLElement>('.wave-row[data-row]')!;
    await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); });
    const swatches = [...document.querySelectorAll<HTMLButtonElement>(".wave-row-menu [data-swatch]")];
    expect(swatches.map((b) => b.dataset.swatch)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8"]);
    expect(swatches.map((b) => b.querySelector(".ui-menu-label")!.textContent)).toEqual(["Default colour", ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Colour ${n}`)]);
    expect(swatches.every((b) => b.getAttribute("role") === "menuitemcheckbox" && b.title !== "")).toBe(true);
    expect(swatches.filter((b) => b.getAttribute("aria-checked") === "true").length).toBeLessThanOrEqual(1);
    await act(async () => { swatches[1]!.focus(); });
    await press(swatches[1]!, "ArrowRight");
    expect(document.activeElement).toBe(swatches[2]);
    await press(swatches[2]!, "ArrowLeft");
    expect(document.activeElement).toBe(swatches[1]);
    await press(swatches[1]!, "ArrowLeft");
    await press(swatches[1]!, "ArrowLeft");
    expect(document.activeElement).toBe(swatches[0]);
    await click(swatches[3]!);
    expect(mounted.host.querySelector('.wave-row .wave-swatch')!.getAttribute("data-color")).toBe("3");
  });

  it("FIX2-7 the stylesheet lays the swatches in one row, each with its colour, the label kept for screen readers", () => {
    expect(rule(".wave-row-menu .ui-menu-list > [data-swatch]")).toContain("flex: 0 0 26px");
    expect(rule(".wave-row-menu [data-swatch] > .ui-menu-label")).toContain("clip-path: inset(50%)");
    for (let n = 1; n <= 8; n++) expect(waveCss).toContain(`.wave-row-menu [data-swatch="${n}"]::after { background: var(--wave-trace-${n}); }`);
  });

  it("FIX2-7 Revert view stands beside Save view while there is something to take back", async () => {
    const revert = vi.fn();
    const files = { canSave: true, dirty: true, save: vi.fn(), revert, exportImage: vi.fn(), copyImage: vi.fn(), exportCsv: vi.fn(), copyValues: vi.fn(), canRevert: true };
    const host = { files } as unknown as CommandHost;
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    const tools = (dirty: boolean) => ({ caption: true, toggleCaption: () => undefined, follow: false, toggleFollow: () => undefined, dirty });
    const draw = (dirty: boolean) => act(async () => { root.render(<FileTools integration={tools(dirty)} host={host} run={(command) => command.run(host)} canProbe={false} />); });
    await draw(true);
    const names = () => [...element.querySelectorAll("button")].map((b) => b.textContent!.replace(/ •.*$/, ""));
    expect(names()).toEqual(["Save view", "Revert view", "Export"]);
    await click(element.querySelector<HTMLButtonElement>('[data-command="view.revert"]')!);
    expect(revert).toHaveBeenCalledOnce();
    await draw(false);
    expect(names()).toEqual(["Save view", "Export"]);
    expect(TIGHT_MENU.slice(0, 2)).toEqual(["view.save", "view.revert"]);
    await act(async () => root.unmount());
    element.remove();
  });
});

describe("FIX2-8 a view that was never saved", () => {
  it("FIX2-8 'no content' reads as no saved view, a saved file as its text", async () => {
    const read = vi.spyOn(api, "readFile").mockResolvedValueOnce("").mockResolvedValueOnce('{"version":1}');
    const store = projectViewStore("/p");
    await expect(store.read("waveform-views/wave.vcd.sbview.json")).rejects.toThrow("No saved view");
    await expect(store.read("waveform-views/wave.vcd.sbview.json")).resolves.toBe('{"version":1}');
    expect(read).toHaveBeenCalledTimes(2);
  });
});
