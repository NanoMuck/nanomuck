import { describe, expect, it } from "vitest";
// @ts-ignore Node built-ins have no types in this app's tsconfig (see ui/ui.tokens.test.ts); the tests run in Node.
import { readFileSync } from "node:fs";
// @ts-ignore
import { fileURLToPath } from "node:url";

// jsdom has no layout: these read the rules that keep things whole when the room is small.
const CSS = (readFileSync(fileURLToPath(new URL("../wave.css", import.meta.url)), "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "");
/** What the last rule with exactly this selector says about a property. */
function value(selector: string, property: string): string | undefined {
  let found: string | undefined;
  for (const [, selectors, body] of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors!.split(",").some((s) => s.trim() === selector)) continue;
    const hit = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(body!);
    if (hit) found = hit[1]!.trim();
  }
  return found;
}
const SHEET = '.wave-panel[data-layout="sheet"]';

describe("the signal browser", () => {
  it("the found word can be read under forced colours, where its band has the colour of a selection", () => {
    expect(value(".wave-match", "color")).toBe("HighlightText");
  });
});

describe("the signal browser in a low panel", () => {
  it("the list gives way down to one row, not its search field and its buttons", () => {
    expect(parseFloat(value(".wave-tree-list", "min-height") ?? "0")).toBeLessThanOrEqual(28);
    for (const part of [".wave-tree-head", ".wave-tree-opts", ".wave-tree-foot"]) expect(value(part, "flex"), part).toBe("none");
  });
  it("in less room than that the browser scrolls, so its buttons can always be reached", () => {
    expect(value(".wave-panel", "overflow")).toBe("hidden auto");
  });
  it("a sheet over the waves is high enough for a list, and never higher than the waves", () => {
    expect(value(SHEET, "height")).toMatch(/^max\(60%, min\(100%, (2[2-9]\d|3\d\d)px\)\)$/);
  });
});

describe("the word about the saved view", () => {
  it("takes what is left of a line, not a line of its own", () => {
    for (const [selector, flex] of [[".wave-statusbar > .wave-chip[data-chip]", "10000 1 12ch"], [".wave-analog-files > .wave-chip[data-chip]", "1 1 12ch"]] as const) {
      expect(value(selector, "flex"), selector).toBe(flex);
      expect(value(selector, "max-width"), selector).toBe("max-content");
      expect(value(selector, "text-overflow"), selector).toBe("ellipsis");
    }
  });
  it("in the status line it comes before the signal count", () => {
    expect(value(".wave-statusbar > .wave-status-fit:has(~ .wave-chip[data-chip])", "flex")).toBe("100 1 0");
  });
});
