import type { Page } from "@playwright/test";

// The measuring rules of the redesign (docs/UI_DESIGN_V2.md) that more than one browser spec applies to the built UI:
// the four regions and their minimums, the 12-word rule and the share of the window that is chrome.

// ------------------------------------------------------------------------------------ regions (section 1)
export const RIGHT = ["Project overview", "Results", "ASIC flow", "RTL to GDS pipeline", "Setup and health"];
export const BOTTOM = ["Run output", "Problems", "Terminal"];
export const regionOfTabs = (tabs: string[]) => tabs.some(tab => tab.startsWith("Explorer")) ? "left"
  : tabs.some(tab => RIGHT.some(name => tab.startsWith(name))) ? "right" : tabs.some(tab => BOTTOM.some(name => tab.startsWith(name))) ? "bottom" : "centre";
export const paneCap = (width: number) => width >= 1252 ? 5 : width >= 892 ? 4 : width >= 608 ? 3 : 1;
export const MINIMUM = { left: 200, right: 320, bottom: 120, centre: 360 } as const;

export interface Measured { workspace: { x: number; y: number; w: number; h: number; right: number; bottom: number }; scrollWidth: number; innerWidth: number; groups: Array<{ region: string; tabs: string[]; x: number; y: number; w: number; h: number; right: number; bottom: number; rail: boolean }>; tabWidths: number[]; stripHeights: number[] }
export async function measure(page: Page): Promise<Measured> {
  return page.evaluate(() => {
    const box = (element: Element) => { const r = element.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
    const groups = [...document.querySelectorAll(".tile-workspace .dv-groupview")].map(element => ({
      region: "", tabs: [...element.querySelectorAll(".dv-tab")].map(tab => tab.textContent?.trim() ?? ""), ...box(element),
      rail: element.classList.contains("dv-edge-collapsed") || element.classList.contains("dv-groupview-header-vertical"),
    })).filter(group => group.w > 0 && group.h > 0);
    const strips = [...document.querySelectorAll(".tile-workspace .dv-groupview:not(.dv-edge-collapsed):not(.dv-groupview-header-vertical) .dv-tabs-and-actions-container")];
    const tabs = [...document.querySelectorAll(".tile-workspace .dv-groupview:not(.dv-edge-collapsed):not(.dv-groupview-header-vertical) .dv-tab")];
    return { workspace: box(document.querySelector(".tile-workspace")!), scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, groups,
      tabWidths: tabs.map(tab => Math.round(tab.getBoundingClientRect().width)), stripHeights: strips.map(strip => Math.round(strip.getBoundingClientRect().height)) };
  }).then(measured => ({ ...measured, groups: measured.groups.map(group => ({ ...group, region: regionOfTabs(group.tabs) })) }));
}

// ------------------------------------------------------------------------------------ words (section 3, P03)
/** The longest text a person meets without asking for it. */
export const MAX_VISIBLE_WORDS = 12;
export const EXEMPT = [
  '[data-workspace-panel="design"]', '[data-workspace-panel="terminal"]', '[data-workspace-panel="simulation"]',
  '[data-workspace-panel="native"]', '[data-workspace-panel^="output:"]', ".monaco-editor", ".xterm", "pre",
  // What is wrong with this PC, and what a fix does: these sentences come from the service and are never cut in the middle.
  ".rd-summary", ".dg-problem", ".dg-safe", ".dg-steps",
].join(", ");

/**
 * Panels whose prose has not moved behind (i) yet. They are on-demand documents in the new layout (UI_DESIGN_V2.md section 4,
 * "documents opened on demand"), not in the kill list of this step. The list can only shrink: a panel that is clean fails the
 * test until it is removed here. `only` keeps part of a panel under guard (the rest is course text or a later step).
 */
export const DEFERRED: Record<string, { why: string; only?: string }> = {
  suite: { why: "Design suite: long help paragraphs in every tab; the documents step rewrites them" },
  "design-health": { why: "Improve design: a four-step explainer; the documents step rewrites it" },
  learning: { why: "Learn: lesson and course text is reading material; only the scope line is chrome", only: "learn-scope" },
};

export interface Offender { where: string; at: string; words: number; text: string }

/** Runs in the page: the blocks of visible text over `limit` words. */
export function longBlocks({ limit, exempt }: { limit: number; exempt: string }): Offender[] {
  const isWord = (token: string) => /[\p{L}\p{N}]/u.test(token);
  const countWords = (text: string) => text.split(/\s+/).filter(isWord).length;
  const hidden = (element: Element) => {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return true;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) return true; // a closed <details>, an ancestor with display:none
    const box = element.getBoundingClientRect();
    return box.width <= 1 || box.height <= 1; // an empty or screen-reader-only element shows nothing
  };
  const control = 'button, select, summary, input, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="option"]';
  const inline = (element: Element) => /^(inline|contents|inline-block|inline-flex|inline-grid)$/.test(getComputedStyle(element).display);
  const ownText = (element: Element): string => {
    let text = "";
    for (const node of Array.from(element.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
      else if (node instanceof Element && !node.matches(control) && !(node instanceof SVGElement) && !hidden(node) && inline(node)) text += ` ${ownText(node)}`;
    }
    return text;
  };
  const out: Offender[] = [];
  const add = (element: Element, text: string) => {
    const words = countWords(text);
    if (words <= limit) return;
    const where = element.closest("[data-workspace-panel]")?.getAttribute("data-workspace-panel") ?? element.closest("dialog, [role=dialog]")?.getAttribute("aria-label") ?? "shell";
    const at = element.tagName.toLowerCase() + (typeof element.className === "string" && element.className ? `.${element.className.split(" ")[0]}` : "");
    out.push({ where, at, words, text: text.trim().replace(/\s+/g, " ").slice(0, 120) });
  };
  for (const element of Array.from(document.body.querySelectorAll("*"))) {
    if (element instanceof SVGElement || element.closest(exempt) || hidden(element)) continue;
    if (element.closest("select") && element.tagName !== "SELECT") continue; // the options of a closed list are not on screen
    if (element instanceof HTMLSelectElement) add(element, element.selectedOptions[0]?.text ?? "");
    else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) continue; // typed values and placeholders are the person's own
    else if (element.matches(control) || !inline(element)) add(element, ownText(element));
  }
  return out;
}

// ------------------------------------------------------------------------------------ chrome (audit method)
/** The chrome share as the audit defines it: the union of the top bar, the status bar, the visible tab strips and the sashes of 2 px or more, over the window. */
export async function chromeShare(page: Page) {
  return page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const grid = new Uint8Array(vw * vh);
    for (const el of document.querySelectorAll(".topbar, .statusbar, .dv-tabs-and-actions-container, .dv-sash")) {
      const style = getComputedStyle(el), r = el.getBoundingClientRect();
      if (style.display === "none" || style.visibility !== "visible" || r.width < 2 || r.height < 2) continue;
      const x0 = Math.max(0, Math.floor(r.left)), x1 = Math.min(vw, Math.ceil(r.right)), y0 = Math.max(0, Math.floor(r.top)), y1 = Math.min(vh, Math.ceil(r.bottom));
      for (let y = y0; y < y1; y++) grid.fill(1, y * vw + x0, y * vw + x1);
    }
    let covered = 0;
    for (let i = 0; i < grid.length; i++) covered += grid[i];
    return Math.round(1000 * covered / (vw * vh)) / 10;
  });
}
