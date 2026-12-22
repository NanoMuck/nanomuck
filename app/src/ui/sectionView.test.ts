// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { holdInView } from "./sectionView";

const watched: Element[] = [];
let grow: () => void = () => undefined, connected = false;
class Observer { constructor(callback: () => void) { grow = () => { if (connected) callback(); }; connected = true; } observe(element: Element) { watched.push(element); } disconnect() { connected = false; } }
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; watched.length = 0; });

const section = () => {
  document.body.innerHTML = '<div role="dialog"><div class="box"><div class="page"><p>above</p><details></details></div></div></div>';
  const element = document.querySelector("details")!, shown: unknown[] = [];
  element.scrollIntoView = options => { shown.push(options); };
  return { element, shown };
};

it("puts the section at the top at once, and again when what stands above it grows", () => {
  vi.stubGlobal("ResizeObserver", Observer);
  const { element, shown } = section(), end = holdInView(element);
  expect(shown).toEqual([{ block: "start" }]);
  expect(watched.map(item => item.className)).toEqual(["page", "box"]);
  grow();
  expect(shown).toHaveLength(2);
  end(); grow();
  expect(shown).toHaveLength(2);
});

it.each(["wheel", "pointerdown", "keydown"])("lets go at the first %s, so that nobody is scrolled back", name => {
  vi.stubGlobal("ResizeObserver", Observer);
  const { element, shown } = section(); holdInView(element);
  window.dispatchEvent(new Event(name)); grow();
  expect(shown).toHaveLength(1);
});

it("lets go after three seconds", () => {
  vi.useFakeTimers(); vi.stubGlobal("ResizeObserver", Observer);
  const { element, shown } = section(); holdInView(element);
  vi.advanceTimersByTime(3000); const before = shown.length; grow();
  expect(shown).toHaveLength(before);
});
