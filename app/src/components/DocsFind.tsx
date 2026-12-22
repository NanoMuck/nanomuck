import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { IconButton } from "../ui";

const BLOCK = "p, li, th, td, pre, h1, h2, h3, h4, h5, h6";
/** Names of the marks in docs-reader.css: every place, and the one that is shown. */
const ALL = "docs-find", NOW = "docs-find-now";

/** Every place of `query` in the text on screen, small and capital letters alike, also across a bold or a code word, never across two paragraphs. */
export function findPlaces(view: HTMLElement, query: string): Range[] {
  const wanted = query.trim().replace(/\s+/g, " ").toLowerCase();
  if (wanted.length < 2) return [];
  const nodes: { node: Text; from: number }[] = [];
  let all = "", block: Element | null = null;
  const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement!.closest(".docs-open")) continue; // the name of a button of the reader, not a word of the page
    const own = node.parentElement!.closest(BLOCK);
    if (own !== block) all += "\n";
    block = own;
    nodes.push({ node, from: all.length });
    const small = node.data.toLowerCase();
    all += small.length === node.data.length ? small : node.data;
  }
  const places: Range[] = [];
  let first = 0;
  for (let at = all.indexOf(wanted); at >= 0; at = all.indexOf(wanted, at + wanted.length)) {
    while (first + 1 < nodes.length && nodes[first + 1]!.from <= at) first += 1;
    let last = first;
    while (last + 1 < nodes.length && nodes[last + 1]!.from < at + wanted.length) last += 1;
    const range = document.createRange();
    range.setStart(nodes[first]!.node, at - nodes[first]!.from);
    range.setEnd(nodes[last]!.node, at + wanted.length - nodes[last]!.from);
    places.push(range);
  }
  return places;
}

/** The marks are drawn over the page and change nothing in it. A window that cannot draw them still counts and goes there. */
function mark(name: string, places: Range[]): void {
  if (typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights) return;
  if (places.length) CSS.highlights.set(name, new Highlight(...places)); else CSS.highlights.delete(name);
}

/** "Find on this page" of the documentation reader, also with Ctrl+F: counts the places, marks them and goes from one to the next. */
export function DocsFind({ page, text, onSearch }: { page: RefObject<HTMLElement | null>; /** The page on screen; undefined while it loads. */ text?: string; /** Somebody searches: what lies over the page is in the way. */ onSearch?: () => void }) {
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const show = (list: Range[], index: number) => { setAt(index); list[index]?.startContainer.parentElement?.scrollIntoView?.({ block: "center" }); };

  useEffect(() => {
    const view = page.current?.querySelector<HTMLElement>(".markdown-view");
    const found = view && text !== undefined ? findPlaces(view, query) : [];
    setPlaces(found);
    show(found, 0);
  }, [page, query, text]);
  useEffect(() => {
    mark(ALL, places);
    mark(NOW, places.slice(at, at + 1));
    return () => { mark(ALL, []); mark(NOW, []); };
  }, [places, at]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      event.stopPropagation(); // the editor behind the page has a search of its own
      field.current?.focus();
      field.current?.select();
    };
    document.addEventListener("keydown", keys, true);
    return () => document.removeEventListener("keydown", keys, true);
  }, []);

  const go = (step: number) => { onSearch?.(); if (places.length) show(places, (at + step + places.length) % places.length); };
  const asked = query.trim().length > 1;
  return <span className="docs-find" role="search">
    <input ref={field} type="search" aria-label="Find on this page" placeholder="Find on this page" value={query} onChange={event => { setQuery(event.target.value); onSearch?.(); }}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); go(event.shiftKey ? -1 : 1); }
        if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
      }} />
    <span role="status">{!asked || text === undefined ? "" : places.length ? `${at + 1} of ${places.length}` : "Not on this page"}</span>
    {places.length > 1 && <>
      <IconButton label="Previous place" icon={<ChevronUp size={14} aria-hidden="true" />} onClick={() => go(-1)} />
      <IconButton label="Next place" icon={<ChevronDown size={14} aria-hidden="true" />} onClick={() => go(1)} />
    </>}
  </span>;
}
