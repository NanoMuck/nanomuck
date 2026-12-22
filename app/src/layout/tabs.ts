export interface Span { start: number; end: number }

/**
 * Where to scroll a tab list of `width` so the front tab is whole (or, when it is wider, starts at the left edge) and no
 * tab at the left edge shows only the end of its title. `tail` is the room needed after the last tab to scroll that far.
 */
export function tabScroll(tabs: Span[], front: Span, from: number, width: number): { scroll: number; tail: number } {
  let scroll = from;
  if (front.start < scroll || front.end - front.start > width) scroll = front.start;
  else if (front.end > scroll + width) scroll = front.end - width;
  const cut = tabs.find(tab => tab.start < scroll - 0.5 && tab.end > scroll + 0.5);
  if (cut && cut.end <= front.start + 0.5) scroll = cut.end;
  const room = Math.max(0, tabs.reduce((end, tab) => Math.max(end, tab.end), 0) - width);
  return { scroll, tail: Math.max(0, scroll - room) };
}

/**
 * A strip that is too narrow for its tabs scrolls them (dockview adds a chevron menu). The front tab must stay in view:
 * when the strip's tools appear or the group is resized, the list is scrolled so the front tab is whole. Only the list
 * scrolls; nothing else on the page moves. The scroll event at the end makes dockview count its hidden tabs again, which
 * it otherwise does only when the list is resized or scrolled.
 */
export function revealActiveTab(group: HTMLElement): void {
  const tab = group.querySelector<HTMLElement>(".dv-tabs-container .dv-tab.dv-active-tab");
  const list = tab?.closest<HTMLElement>(".dv-tabs-container");
  if (!tab || !list) return;
  list.style.removeProperty("--tab-tail");
  const shown = list.getBoundingClientRect();
  const span = (element: Element): Span => {
    const box = element.getBoundingClientRect(), start = box.left - shown.left + list.scrollLeft;
    return { start, end: start + box.width };
  };
  const front = span(tab);
  const { scroll, tail } = tabScroll([...list.querySelectorAll(".dv-tab")].map(span), front, list.scrollLeft, shown.width);
  if (tail > 0) list.style.setProperty("--tab-tail", `${Math.ceil(tail) + 1}px`);
  if (scroll !== list.scrollLeft) {
    // Whole pixels, rounded to the side that keeps both ends of the front tab inside the list.
    const down = Math.floor(scroll);
    list.scrollLeft = front.end > down + shown.width ? Math.ceil(scroll) : down;
  }
  list.dispatchEvent(new Event("scroll"));
}

/** Tools no wider than this (one icon button) stay in the strip: a row of their own would cost more than they take. */
export const SMALL_TOOLS = 40;

/**
 * Whether a panel's tools move below the strip: they do when the tabs at their natural width, the tools and the strip's
 * own buttons do not fit side by side. All four widths are the same wherever the tools are drawn, so the answer is stable.
 */
export function toolsGoBelow({ strip, tabs, tools, fixed }: { strip: number; tabs: number; tools: number; fixed: number }): boolean {
  return tools > SMALL_TOOLS && tabs + tools + fixed > strip;
}
