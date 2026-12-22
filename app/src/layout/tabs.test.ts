// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { revealActiveTab, tabScroll, toolsGoBelow } from "./tabs";

/** A group whose tab list shows 100..300 and whose front tab sits where the test says. */
function group(left: number, width: number) {
  const host = document.createElement("div");
  host.innerHTML = '<div class="dv-tabs-container"><div class="dv-tab"></div><div class="dv-tab dv-active-tab"></div></div>';
  const list = host.querySelector<HTMLElement>(".dv-tabs-container")!;
  list.getBoundingClientRect = () => ({ left: 100, right: 300, width: 200 }) as DOMRect;
  host.querySelector<HTMLElement>(".dv-active-tab")!.getBoundingClientRect = () => ({ left, right: left + width, width }) as DOMRect;
  list.scrollLeft = 50;
  return { host, list };
}

describe("keeping the front tab in view", () => {
  it("scrolls the list by as much as the tab is cut off, on either side, and not at all when it is whole", () => {
    const left = group(70, 96); revealActiveTab(left.host); expect(left.list.scrollLeft).toBe(20);
    const right = group(260, 96); revealActiveTab(right.host); expect(right.list.scrollLeft).toBe(106);
    const whole = group(150, 96); revealActiveTab(whole.host); expect(whole.list.scrollLeft).toBe(50);
  });
  it("shows the start of a tab wider than the list, and ignores a group without tabs", () => {
    const wide = group(180, 260); revealActiveTab(wide.host); expect(wide.list.scrollLeft).toBe(130);
    expect(() => revealActiveTab(document.createElement("div"))).not.toThrow();
  });
});

describe("no cut titles, and where a panel's tools go", () => {
  const tabs = [{ start: 0, end: 150 }, { start: 150, end: 300 }, { start: 300, end: 520 }];
  it("starts the list at a tab's edge instead of in the middle of its title, adding room after the last tab for it", () => {
    expect(tabScroll(tabs, tabs[2]!, 0, 300)).toEqual({ scroll: 300, tail: 80 });
    expect(tabScroll(tabs, tabs[1]!, 0, 300)).toEqual({ scroll: 0, tail: 0 });
    // No later edge keeps the front tab whole: it starts the list.
    expect(tabScroll(tabs, tabs[2]!, 0, 220).scroll).toBe(300);
  });

  it("moves tools below only when tabs, tools and buttons do not fit, and never a lone icon", () => {
    expect(toolsGoBelow({ strip: 840, tabs: 421, tools: 340, fixed: 72 })).toBe(false);
    expect(toolsGoBelow({ strip: 840, tabs: 900, tools: 340, fixed: 72 })).toBe(true);
    expect(toolsGoBelow({ strip: 380, tabs: 600, tools: 28, fixed: 72 })).toBe(false);
  });
});
