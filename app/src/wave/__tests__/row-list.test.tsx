// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { click, mountDocument, press, VCD_2, type Mounted } from "./doc-support";
import { key, selectKeys } from "./digital-support";

// @ts-ignore
const { readFileSync } = await import("node:fs");
const waveCss = (readFileSync("src/wave/wave.css", "utf8") as string).split(String.fromCharCode(13)).join("");
const rule = (selector: string): string => {
  const start = waveCss.indexOf(`\n${selector} {`);
  expect(start, `the rule ${selector}`).toBeGreaterThanOrEqual(0);
  return waveCss.slice(waveCss.indexOf("{", start) + 1, waveCss.indexOf("}", start));
};
const px = (selector: string, name: string): number => Number(new RegExp(`(?:^|\\s)${name}: (\\d+)(?:px)?;`).exec(rule(selector))?.[1]);

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; document.body.replaceChildren(); });
const dbl = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
const row = (key: string) => mounted!.host.querySelector<HTMLElement>(`[data-row="${key}"]`)!;
const field = () => mounted!.host.querySelector<HTMLInputElement>('input[aria-label="Name"]');

describe("the list of signals", () => {
  it("a double click on the name of a group starts the renaming; its triangle and a signal do not", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    await selectKeys(mounted.store, ["top.clk"]);
    await key(mounted.host, "g", { ctrlKey: true });
    await dbl(row("group:Group 1").querySelector(".wave-chevron")!);
    await dbl(row("top.clk").querySelector(".wave-row-name")!);
    expect(field()).toBeNull();
    await click(row("group:Group 1").querySelector(".wave-row-name")!);
    await dbl(row("group:Group 1").querySelector(".wave-row-name")!);
    expect(field()!.value).toBe("Group 1");
    // A double click in the field marks a word and does not start again.
    field()!.value = "Clocks";
    await dbl(field()!);
    expect(field()!.value).toBe("Clocks");
    await press(field()!, "Enter");
    expect(row("group:Clocks")).not.toBeNull();
  });

  it("the bits of a bus stand further right than the name square of their bus, in a group too", async () => {
    mounted = await mountDocument({ source: VCD_2 });
    await click(row("top.count [3:0]").querySelector(".wave-chevron")!);
    const rows = [...mounted.host.querySelectorAll(".wave-row")];
    expect(rows.map((el) => el.classList.contains("is-bit"))).toEqual([false, false, true, true, true, true]);
    // The square of a bus: the padding of its row, the 24 px of the triangle and the gap.
    const square = (left: number) => left + px(".wave-chevron", "width") + px(".wave-row", "gap");
    expect(px(".wave-row.is-bit", "padding-left")).toBeGreaterThan(square(8));
    expect(px('.wave-row.is-bit[data-depth="2"]', "padding-left")).toBeGreaterThan(square(px(".wave-row.is-nested", "padding-left")));
  });

  it("the open triangle turns on the spot, dragging marks no text, and the ring stands round its colour", () => {
    expect(rule(".wave-chevron::before")).toContain("width: 0;");
    expect(rule(".wave-row")).toContain("user-select: none;");
    const swatch = rule(".wave-row-menu .ui-menu-list > [data-swatch]");
    expect(swatch).toContain("display: flex;");
    expect(swatch).toContain("align-items: center;");
    expect(swatch).toContain("justify-content: center;");
  });
});
