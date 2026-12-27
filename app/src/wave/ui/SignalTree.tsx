/**
 * The signal browser (SIG-01 to SIG-03, PRF-05; docs/WAVEFORM_V2.md 3.1, 4.1): the scopes of the file as a virtualised tree
 * over the packed header, a filter (plain text, `*` and `?` globs, `/regex/`), the Hide constants toggle, adding signals,
 * scopes and subtrees, and the check boxes of the Choose signals dialog. Nothing is built per signal: the visible list is a
 * short array of runs (a scope row, or a run of a scope's signals) and a row is decoded only when it is drawn, at most 60
 * rows at a time (B10). Names are untrusted text: they only ever reach React text nodes and props, never markup.
 */
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode,
} from "react";
import { Box, Braces, ChevronDown, ChevronRight, Folder, Layers } from "lucide-react";
import { MenuList, type MenuEntry } from "../../ui/Menu";
import { ContextMenu } from "./ContextMenu";
import { signalOfDecl, toAnalogEntry } from "./toAnalog";
import { childrenOf, scopeTree, subtreeDeclCount, type ScopeIndex } from "../model/hierarchy";
import {
  NO_PARENT, NO_STORE, cleanDisplayText, declCount, filterDecls, isAlias, keyAt, nameAt, pathAt, rangeText, scopeNameAt, scopePathAt, scopesNamed, aliasTarget,
  type NamedScopes,
} from "../model/packed";
import { SCOPE_KINDS, type PackedHeader, type ViewRow } from "../model/types";
import { stateText } from "./StateViews";
import { ACTION_LABELS, S, fill } from "./strings";

export const ROW_PX = 28;
export const OVERSCAN = 6;
/** At most this many tree rows exist in the DOM, however large the scope (SIG-01, B10). */
export const MAX_DOM_ROWS = 60;
export const ADD_SCOPE_LIMIT = 200;
export const ADD_RECURSIVE_LIMIT = 500;
/** Above this many declarations a `*`, `?` or regular-expression filter runs in slices of 12 ms instead of one pass. */
export const SYNC_SCAN_DECLS = 50_000;
export const WAVE_SIGNAL_MIME = "application/x-nanomuck-wave-signals";
const HIDE_KEY = "nanomuck.wave.hideConstants";

export const formatCount = (n: number): string => n.toLocaleString("en-US");

// ---------------------------------------------------------------------------------------------------------------------
// The filter (SIG-02)

export type Query =
  | { kind: "none" }
  | { kind: "plain"; text: string }
  | { kind: "pattern"; text: string; regex: RegExp; target: "name" | "path" | "both" }
  | { kind: "invalid"; text: string };

/** Plain text matches the names of signals and scopes (and `scope.name` paths); `*` and `?` are glob wildcards; text between slashes is a regular expression. */
export function parseQuery(input: string): Query {
  const text = input.trim();
  if (!text) return { kind: "none" };
  if (text.length > 2 && text.startsWith("/") && text.endsWith("/")) {
    try { return { kind: "pattern", text, regex: new RegExp(text.slice(1, -1), "i"), target: "both" }; } catch { return { kind: "invalid", text }; }
  }
  if (/[*?]/.test(text)) {
    const body = text.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    try { return { kind: "pattern", text, regex: new RegExp(body, "i"), target: text.includes(".") ? "path" : "name" }; } catch { return { kind: "invalid", text }; }
  }
  return { kind: "plain", text };
}

/** The part of a label a query matched, for the mark (null when nothing can be marked). */
export function markRange(label: string, query: Query): [number, number] | null {
  if (query.kind === "plain") {
    const dot = query.text.lastIndexOf(".");
    const needle = (dot >= 0 ? query.text.slice(dot + 1) : query.text).toLowerCase();
    if (!needle) return null;
    const at = label.toLowerCase().indexOf(needle);
    return at < 0 ? null : [at, at + needle.length];
  }
  if (query.kind === "pattern") {
    const found = query.regex.exec(label);
    return found && found[0].length > 0 ? [found.index, found.index + found[0].length] : null;
  }
  return null;
}

/** The scopes a text finds by their own name, with all they hold. A text with a dot and a regular expression are matched against the path instead. */
function namedScopes(header: PackedHeader, query: Query): NamedScopes | null {
  if (query.kind === "plain" && !query.text.includes(".")) { const word = query.text.toLowerCase(); return scopesNamed(header, (name) => name.toLowerCase().includes(word)); }
  return query.kind === "pattern" && query.target === "name" ? scopesNamed(header, (name) => query.regex.test(name)) : null;
}

function matchPatternRange(header: PackedHeader, query: Extract<Query, { kind: "pattern" }>, scopes: NamedScopes | null, from: number, to: number, out: number[]): void {
  const decoder = new TextDecoder("utf-8");
  for (let decl = from; decl < to; decl++) {
    const name = decoder.decode(header.names.subarray(header.nameOff[decl]!, header.nameOff[decl + 1]!));
    let hit = query.target !== "path" && query.regex.test(name);
    if (!hit && query.target !== "name") hit = query.regex.test(pathAt(header, decl));
    const scope = header.scope[decl]!;
    if (hit && scopes && scope !== NO_PARENT) scopes.own[scope] = 1;
    if (hit || scopes?.inside[scope]) out.push(decl);
  }
}
const patternHits = (header: PackedHeader, scopes: NamedScopes | null, out: number[]): Uint32Array | null => (out.length === 0 && scopes?.whole ? null : Uint32Array.from(out));

export interface Visible {
  /** Declaration ids in declaration order; null means every declaration. */
  decls: Uint32Array | null;
  /** How many declarations the text matched, before Hide constants. */
  matched: number;
  /** How many are shown. */
  shown: number;
  /** Matched but hidden by Hide constants. */
  hidden: number;
  /** The scopes that were found by name. */
  scopes: NamedScopes | null;
}

/** Signals that never change after the initial dump (the store is unknown for a signal that was not loaded: never hidden). */
function isConstant(header: PackedHeader, activity: Uint32Array, decl: number): boolean {
  const store = header.store[decl]!;
  return store !== NO_STORE && activity[store] === 0;
}

function finishVisible(header: PackedHeader, hits: Uint32Array | null, scopes: NamedScopes | null, activity: Uint32Array | null, hide: boolean): Visible {
  const total = declCount(header);
  const matched = hits ? hits.length : total;
  if (!hide || !activity) return { decls: hits, matched, shown: matched, hidden: 0, scopes };
  const keep = new Uint32Array(matched);
  let n = 0;
  if (hits) { for (let i = 0; i < hits.length; i++) { const d = hits[i]!; if (!isConstant(header, activity, d)) keep[n++] = d; } }
  else { for (let d = 0; d < total; d++) if (!isConstant(header, activity, d)) keep[n++] = d; }
  return { decls: keep.subarray(0, n), matched, shown: n, hidden: matched - n, scopes };
}

/** One synchronous pass: the declarations the filter and Hide constants leave (B18: one pass over the names). */
export function computeVisible(header: PackedHeader, query: Query, activity: Uint32Array | null, hide: boolean): Visible {
  const total = declCount(header);
  const scopes = namedScopes(header, query);
  let hits: Uint32Array | null = null;
  if (query.kind === "plain") hits = filterDecls(header, query.text, { path: true, limit: Math.max(1, total), scopes });
  else if (query.kind === "pattern") { const out: number[] = []; matchPatternRange(header, query, scopes, 0, total, out); hits = patternHits(header, scopes, out); }
  return finishVisible(header, hits, scopes, activity, hide);
}

function useVisible(header: PackedHeader, query: Query, activity: Uint32Array | null, hide: boolean): { visible: Visible; busy: boolean } {
  const total = declCount(header);
  const sliced = query.kind === "pattern" && total > SYNC_SCAN_DECLS;
  const direct = useMemo(() => (sliced ? null : computeVisible(header, query, activity, hide)), [sliced, header, query, activity, hide]);
  const [later, setLater] = useState<{ query: Query; visible: Visible } | null>(null);
  useEffect(() => {
    if (!sliced || query.kind !== "pattern") return undefined;
    let cancelled = false;
    let at = 0;
    const out: number[] = [];
    const scopes = namedScopes(header, query);
    let timer = 0 as unknown as ReturnType<typeof setTimeout>;
    const step = () => {
      if (cancelled) return;
      const t0 = performance.now();
      while (at < total && performance.now() - t0 < 12) { const to = Math.min(total, at + 2000); matchPatternRange(header, query, scopes, at, to, out); at = to; }
      if (at < total) { timer = setTimeout(step, 0); return; }
      setLater({ query, visible: finishVisible(header, patternHits(header, scopes, out), scopes, activity, hide) });
    };
    timer = setTimeout(step, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [sliced, header, query, activity, hide, total]);
  if (direct) return { visible: direct, busy: false };
  if (later && later.query === query) return { visible: later.visible, busy: false };
  return { visible: later?.visible ?? { decls: null, matched: total, shown: total, hidden: 0, scopes: null }, busy: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// The tree over the visible declarations

export interface TreeData {
  header: PackedHeader;
  index: ScopeIndex;
  /** The visible declarations of scope `s` are `decls[declStart[s] .. declStart[s + 1])`, in declaration order. */
  declStart: Uint32Array;
  decls: Uint32Array;
  unscoped: Uint32Array;
  /** Per scope: its subtree has a visible declaration. Null when nothing is filtered. */
  show: Uint8Array | null;
  /** Visible declarations in the subtree of each scope. */
  below: Uint32Array;
}

export function buildTreeData(header: PackedHeader, decls: Uint32Array | null): TreeData {
  const index = scopeTree(header);
  const n = index.scopeCount;
  if (!decls) {
    const below = new Uint32Array(n);
    for (let s = 0; s < n; s++) below[s] = subtreeDeclCount(index, s);
    return { header, index, declStart: index.declStart, decls: index.decls, unscoped: index.unscoped, show: null, below };
  }
  const count = new Uint32Array(n + 1);
  let unscopedCount = 0;
  for (let i = 0; i < decls.length; i++) { const s = header.scope[decls[i]!]!; if (s === NO_PARENT) unscopedCount++; else count[s]!++; }
  const declStart = new Uint32Array(n + 1);
  for (let s = 0; s < n; s++) declStart[s + 1] = declStart[s]! + count[s]!;
  const members = new Uint32Array(declStart[n]!);
  const cursor = declStart.slice(0, n);
  const unscoped = new Uint32Array(unscopedCount);
  let u = 0;
  for (let i = 0; i < decls.length; i++) {
    const d = decls[i]!;
    const s = header.scope[d]!;
    if (s === NO_PARENT) unscoped[u++] = d; else members[cursor[s]!++] = d;
  }
  const show = new Uint8Array(n);
  const below = new Uint32Array(n);
  // A scope is declared inside its parent, so children have higher ids: one backward pass sees every child first.
  for (let s = n - 1; s >= 0; s--) {
    below[s] = below[s]! + count[s]!;
    if (below[s]! > 0) { show[s] = 1; const p = header.scopeParent[s]!; if (p !== NO_PARENT) below[p] = below[p]! + below[s]!; }
  }
  return { header, index, declStart, decls: members, unscoped, show, below };
}

const visibleKids = (data: TreeData, scope: number): number[] => {
  const kids = childrenOf(data.index, scope);
  const out: number[] = [];
  for (let i = 0; i < kids.length; i++) if (!data.show || data.show[kids[i]!]) out.push(kids[i]!);
  return out;
};

/** The scopes that start open: breadth first, while the rows they add keep the list within `budget` rows. What lies inside a scope that was
 *  found by name stays closed, but for the way to a signal that has the name itself. */
export function defaultOpen(data: TreeData, budget: number, scopes: NamedScopes | null = null): Set<number> {
  const open = new Set<number>();
  const parent = data.header.scopeParent;
  const own = scopes ? scopes.own.slice() : null;
  if (own) for (let s = own.length - 1; s >= 0; s--) if (own[s] && parent[s] !== NO_PARENT) own[parent[s]!] = 1;
  const roots = Array.from(data.index.roots).filter((s) => !data.show || data.show[s]);
  let rows = roots.length + data.unscoped.length;
  const queue = roots.slice();
  for (let q = 0; q < queue.length; q++) {
    const s = queue[q]!;
    if (scopes && !own![s] && parent[s] !== NO_PARENT && scopes.inside[parent[s]!]) continue;
    const kids = visibleKids(data, s);
    const here = data.declStart[s + 1]! - data.declStart[s]! + kids.length;
    if (rows + here > budget) continue;
    rows += here;
    open.add(s);
    for (const k of kids) queue.push(k);
  }
  return open;
}

export interface Flat {
  /** Per entry: 0 a scope row, 1 a run of that scope's signals (scope -1: signals outside any scope). */
  kinds: number[];
  scopes: number[];
  counts: number[];
  depths: number[];
  /** Row index at which each entry starts. */
  starts: number[];
  total: number;
  scopeRow: Map<number, number>;
  runRow: Map<number, number>;
}

export function flatten(data: TreeData, isOpen: (scope: number) => boolean): Flat {
  const flat: Flat = { kinds: [], scopes: [], counts: [], depths: [], starts: [], total: 0, scopeRow: new Map(), runRow: new Map() };
  const push = (kind: number, scope: number, count: number, depth: number) => {
    flat.kinds.push(kind); flat.scopes.push(scope); flat.counts.push(count); flat.depths.push(depth); flat.starts.push(flat.total);
    (kind === 0 ? flat.scopeRow : flat.runRow).set(scope, flat.total);
    flat.total += count;
  };
  const visit = (s: number, depth: number) => {
    push(0, s, 1, depth);
    if (!isOpen(s)) return;
    for (const kid of visibleKids(data, s)) visit(kid, depth + 1);
    const here = data.declStart[s + 1]! - data.declStart[s]!;
    if (here > 0) push(1, s, here, depth + 1);
  };
  for (const root of Array.from(data.index.roots)) if (!data.show || data.show[root]) visit(root, 0);
  if (data.unscoped.length > 0) push(1, -1, data.unscoped.length, 0);
  return flat;
}

export type TreeRow = { kind: "scope"; scope: number; depth: number } | { kind: "signal"; decl: number; scope: number; depth: number };

export function rowOf(data: TreeData, flat: Flat, row: number): TreeRow | null {
  if (row < 0 || row >= flat.total || flat.starts.length === 0) return null;
  let lo = 0;
  let hi = flat.starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >>> 1; if (flat.starts[mid]! <= row) lo = mid; else hi = mid - 1; }
  const scope = flat.scopes[lo]!;
  if (flat.kinds[lo] === 0) return { kind: "scope", scope, depth: flat.depths[lo]! };
  const k = row - flat.starts[lo]!;
  const decl = scope < 0 ? data.unscoped[k]! : data.decls[data.declStart[scope]! + k]!;
  return { kind: "signal", decl, scope, depth: flat.depths[lo]! };
}

/** The row of a declaration, or -1 when it is not in the visible list (its scope is closed or it is filtered out). */
export function declRow(data: TreeData, flat: Flat, decl: number): number {
  const scope = data.header.scope[decl]! === NO_PARENT ? -1 : data.header.scope[decl]!;
  const base = flat.runRow.get(scope);
  if (base === undefined) return -1;
  const list = scope < 0 ? data.unscoped : data.decls.subarray(data.declStart[scope]!, data.declStart[scope + 1]!);
  let lo = 0;
  let hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid]! < decl) lo = mid + 1; else hi = mid; }
  return list[lo] === decl ? base + lo : -1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Adding (SIG-03)

/** The declarations Add scope and Add recursively take, in declaration order, how many there were in all, and whether the limit left some behind. */
export function collectScope(data: TreeData, scope: number, recursive: boolean, limit: number, skip?: (decl: number) => boolean): { decls: number[]; total: number; more: boolean } {
  const out: number[] = [];
  let total = 0;
  let more = false;
  const take = (s: number) => {
    const list = s < 0 ? data.unscoped : data.decls.subarray(data.declStart[s]!, data.declStart[s + 1]!);
    total += list.length;
    for (let i = 0; i < list.length && !more; i++) {
      if (skip && skip(list[i]!)) continue;
      if (out.length < limit) out.push(list[i]!); else more = true;
    }
  };
  take(scope);
  if (recursive) {
    const walk = (s: number) => { for (const kid of visibleKids(data, s)) { take(kid); walk(kid); } };
    walk(scope);
  }
  return { decls: out, total, more };
}

/** The view row of a declaration: its path, and its key when a range text makes it distinct (`q [5]`). */
export function rowForDecl(header: PackedHeader, decl: number): ViewRow {
  const key = keyAt(header, decl);
  const path = pathAt(header, decl);
  return key === path ? { type: "signal", path } : { type: "signal", path, key };
}

export interface AddInfo {
  kind: "signal" | "scope" | "recursive";
  total: number;
  /** The limit of one step when it left signals behind. */
  limit?: number;
}

export function encodeDrag(decls: readonly number[]): string {
  return JSON.stringify({ decls });
}

/** Declarations from a drop, validated: only integers inside the header. */
export function decodeDrag(text: string, count: number, limit = ADD_RECURSIVE_LIMIT): number[] {
  try {
    const value = JSON.parse(text) as { decls?: unknown };
    if (!value || !Array.isArray(value.decls)) return [];
    return value.decls.filter((d): d is number => Number.isInteger(d) && d >= 0 && d < count).slice(0, limit);
  } catch { return []; }
}

// ---------------------------------------------------------------------------------------------------------------------
// Preferences (per viewer, never needed to render)

function readHidePreference(): boolean {
  try { return window.localStorage.getItem(HIDE_KEY) !== "off"; } catch { return true; }
}
function writeHidePreference(on: boolean): void {
  try { window.localStorage.setItem(HIDE_KEY, on ? "on" : "off"); } catch { /* a private window: the choice lasts for this view */ }
}

// ---------------------------------------------------------------------------------------------------------------------
// The component

export interface SignalTreeProps {
  header: PackedHeader;
  /** Changes after the initial dump per store; null while the values are still loading (nothing can be hidden yet). */
  activity: Uint32Array | null;
  /** Keys of the rows in the view: marked as shown. */
  shown?: ReadonlySet<string> | undefined;
  mode?: "browse" | "choose" | undefined;
  /** Choose mode: one byte per declaration, 1 for a chosen signal. The dialog owns it. */
  choose?: { selected: Uint8Array; onChange(next: Uint8Array): void } | undefined;
  /** A signal whose changes were not loaded (a subset load): adding it offers Load n more signals instead of a row. */
  notLoaded?: ((decl: number) => boolean) | undefined;
  onAdd?: ((decls: number[], info: AddInfo) => void) | undefined;
  onLoadMore?: ((decls: number[]) => void) | undefined;
  onClose?: (() => void) | undefined;
  /** The menu of a signal then has "Use in an analog circuit…". */
  onUseInAnalog?: ((signal: { path: string; width: number }) => void) | undefined;
  /** Moves focus into the browser: the filter field or the list. A new `n` asks again. */
  focusRequest?: { target: "filter" | "list"; n: number } | undefined;
  /** The height of the list in px (the container's own height when absent). */
  height?: number | undefined;
  initialHideConstants?: boolean | undefined;
  label?: string | undefined;
}

const marked = (label: string, at: [number, number] | null): ReactNode =>
  at ? <>{label.slice(0, at[0])}<mark className="wave-match">{label.slice(at[0], at[1])}</mark>{label.slice(at[1])}</> : label;

type Active = { kind: "scope" | "signal"; id: number } | null;

const KIND_ICON: Record<string, typeof Folder> = { module: Box, function: Braces, task: Braces, begin: Layers, fork: Layers, generate: Layers };

export function SignalTree(props: SignalTreeProps) {
  const { header, activity } = props;
  const mode = props.mode ?? "browse";
  const choosing = mode === "choose";
  const [text, setText] = useState("");
  const [hide, setHide] = useState<boolean>(() => props.initialHideConstants ?? readHidePreference());
  const query = useMemo(() => parseQuery(text), [text]);
  const { visible, busy } = useVisible(header, query, activity, hide && !choosing);
  const data = useMemo(() => buildTreeData(header, visible.decls), [header, visible.decls]);
  const defaults = useMemo(() => defaultOpen(data, query.kind === "none" || query.kind === "invalid" ? 400 : 2000, visible.scopes), [data, query.kind, visible.scopes]);
  const [overrides, setOverrides] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const isOpen = useCallback((s: number) => overrides.get(s) ?? defaults.has(s), [overrides, defaults]);
  const flat = useMemo(() => flatten(data, isOpen), [data, isOpen]);
  const [active, setActive] = useState<Active>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [measured, setMeasured] = useState(0);
  const [menu, setMenu] = useState<{ row: TreeRow; x: number; y: number } | null>(null);
  const [pending, setPending] = useState<number[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  const errorId = useId();
  const viewport = props.height ?? (measured > 0 ? measured : 280);

  // The list measures itself where the browser can; tests pass `height`.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || props.height !== undefined || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => { const h = entries[0]?.contentRect.height ?? 0; if (h > 0) setMeasured(Math.round(h)); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.height]);

  const activeRow = useMemo(() => {
    if (!active) return 0;
    const row = active.kind === "scope" ? flat.scopeRow.get(active.id) : declRow(data, flat, active.id);
    return row === undefined || row < 0 ? 0 : row;
  }, [active, flat, data]);

  const reveal = useCallback((row: number) => {
    const top = row * ROW_PX;
    let next = scrollTop;
    if (top < scrollTop) next = top; else if (top + ROW_PX > scrollTop + viewport) next = top + ROW_PX - viewport;
    if (next !== scrollTop) { setScrollTop(next); if (list.current) list.current.scrollTop = next; }
  }, [scrollTop, viewport]);

  const focusRow = useRef(false);
  useEffect(() => {
    if (!focusRow.current) return;
    focusRow.current = false;
    list.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  });
  const request = props.focusRequest;
  useEffect(() => {
    if (!request) return;
    if (request.target === "filter") field.current?.focus(); else list.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [request?.n]); // eslint-disable-line react-hooks/exhaustive-deps -- a new request number is the trigger
  useEffect(() => {
    if (!menu) return undefined;
    const close = (event: Event) => { if (!(event.target as Element | null)?.closest?.(".wave-tree-menu")) setMenu(null); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [menu]);

  const toggleOpen = (scope: number) => setOverrides((previous) => new Map(previous).set(scope, !isOpen(scope)));
  const setScopeOpen = (scope: number, open: boolean) => setOverrides((previous) => new Map(previous).set(scope, open));

  const offer = (decls: number[], info: AddInfo) => {
    const unloaded = props.notLoaded ? decls.filter((d) => props.notLoaded!(d)) : [];
    const loaded = unloaded.length > 0 ? decls.filter((d) => !props.notLoaded!(d)) : decls;
    if (unloaded.length > 0) setPending((previous) => [...new Set([...previous, ...unloaded])]);
    if (loaded.length > 0 || unloaded.length === 0) props.onAdd?.(loaded, info);
  };
  const addRow = (row: TreeRow, recursive: boolean) => {
    if (choosing) return;
    if (row.kind === "signal") { offer([row.decl], { kind: "signal", total: 1 }); return; }
    const shownKeys = props.shown;
    const limit = recursive ? ADD_RECURSIVE_LIMIT : ADD_SCOPE_LIMIT;
    const found = collectScope(data, row.scope, recursive, limit, shownKeys ? (d) => shownKeys.has(keyAt(header, d)) : undefined);
    offer(found.decls, { kind: recursive ? "recursive" : "scope", total: found.total, ...(found.more ? { limit } : {}) });
  };

  // ------------------------------------------------------------------------------------------------ choose mode
  const selectedBelow = useMemo(() => {
    const selected = props.choose?.selected;
    if (!selected) return null;
    const n = data.index.scopeCount;
    const out = new Uint32Array(n);
    const total = declCount(header);
    for (let d = 0; d < total; d++) if (selected[d]) { const s = header.scope[d]!; if (s !== NO_PARENT) out[s] = out[s]! + 1; }
    for (let s = n - 1; s >= 0; s--) { const p = header.scopeParent[s]!; if (p !== NO_PARENT) out[p] = out[p]! + out[s]!; }
    return out;
  }, [props.choose?.selected, header, data.index.scopeCount]);
  const toggleChoice = (row: TreeRow) => {
    const choose = props.choose;
    if (!choose) return;
    const next = choose.selected.slice();
    if (row.kind === "signal") next[row.decl] = next[row.decl] ? 0 : 1;
    else {
      const all = subtreeDeclCount(data.index, row.scope);
      const on = (selectedBelow?.[row.scope] ?? 0) < all;
      for (const d of collectScope(data, row.scope, true, Number.MAX_SAFE_INTEGER).decls) next[d] = on ? 1 : 0;
    }
    choose.onChange(next);
  };

  // ------------------------------------------------------------------------------------------------ keyboard
  const select = (row: TreeRow | null) => { if (row) setActive(row.kind === "scope" ? { kind: "scope", id: row.scope } : { kind: "signal", id: row.decl }); };
  const move = (to: number) => {
    const target = Math.max(0, Math.min(flat.total - 1, to));
    select(rowOf(data, flat, target));
    reveal(target);
    focusRow.current = true;
  };
  const openMenu = (row: TreeRow, x: number, y: number) => { select(row); setMenu({ row, x, y }); };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (text) { setText(""); field.current?.focus(); } else props.onClose?.(); return; }
    if (!(event.target as Element).closest?.('[role="treeitem"]')) return;
    const row = rowOf(data, flat, activeRow);
    if (!row) return;
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    switch (event.key) {
      case "ArrowDown": handled(); move(activeRow + 1); break;
      case "ArrowUp": handled(); move(activeRow - 1); break;
      case "PageDown": handled(); move(activeRow + Math.max(1, Math.floor(viewport / ROW_PX) - 1)); break;
      case "PageUp": handled(); move(activeRow - Math.max(1, Math.floor(viewport / ROW_PX) - 1)); break;
      case "Home": handled(); move(0); break;
      case "End": handled(); move(flat.total - 1); break;
      case "ArrowRight":
        handled();
        if (row.kind === "scope") { if (!isOpen(row.scope)) setScopeOpen(row.scope, true); else move(activeRow + 1); }
        break;
      case "ArrowLeft":
        handled();
        if (row.kind === "scope" && isOpen(row.scope)) setScopeOpen(row.scope, false);
        else {
          const parent = row.kind === "scope" ? data.header.scopeParent[row.scope]! : row.scope;
          const at = parent === NO_PARENT || parent < 0 ? undefined : flat.scopeRow.get(parent);
          if (at !== undefined) move(at);
        }
        break;
      case "Enter":
        handled();
        if (choosing) toggleChoice(row); else if (row.kind === "scope") toggleOpen(row.scope); else addRow(row, false);
        break;
      case " ":
        if (choosing) { handled(); toggleChoice(row); }
        break;
      case "a": case "A":
        if (!choosing && !event.ctrlKey && !event.altKey && !event.metaKey) { handled(); addRow(row, event.shiftKey); }
        break;
      case "ContextMenu": {
        handled();
        const box = (event.target as HTMLElement).getBoundingClientRect();
        openMenu(row, box.left + 16, box.bottom);
        break;
      }
      case "F10":
        if (event.shiftKey) { handled(); const box = (event.target as HTMLElement).getBoundingClientRect(); openMenu(row, box.left + 16, box.bottom); }
        break;
      default: break;
    }
  };

  // ------------------------------------------------------------------------------------------------ rendering
  const first = Math.max(0, Math.floor(scrollTop / ROW_PX) - OVERSCAN);
  const last = Math.min(flat.total, first + Math.min(MAX_DOM_ROWS, Math.ceil(viewport / ROW_PX) + 2 * OVERSCAN));
  const indexes: number[] = [];
  for (let i = first; i < last; i++) indexes.push(i);
  if (flat.total > 0 && (activeRow < first || activeRow >= last) && indexes.length < MAX_DOM_ROWS) indexes.push(activeRow);
  let decoded = 0;
  const kindOf = (scope: number) => SCOPE_KINDS[header.scopeKind[scope]!] ?? "other";
  const rows: ReactNode[] = [];
  for (const i of indexes) {
    const row = rowOf(data, flat, i);
    if (!row) continue;
    const isActive = i === activeRow;
    const style = { top: i * ROW_PX, height: ROW_PX, paddingLeft: 8 + row.depth * 14 };
    if (row.kind === "scope") {
      decoded++;
      const open = isOpen(row.scope);
      const Icon = KIND_ICON[kindOf(row.scope)] ?? Folder;
      const name = cleanDisplayText(scopeNameAt(header, row.scope));
      const direct = data.declStart[row.scope + 1]! - data.declStart[row.scope]!;
      const total = data.below[row.scope]!;
      const all = subtreeDeclCount(data.index, row.scope);
      const checked = choosing && selectedBelow ? (selectedBelow[row.scope]! === 0 ? "false" : selectedBelow[row.scope]! >= all ? "true" : "mixed") : undefined;
      rows.push(
        <div
          key={`s${row.scope}`} role="treeitem" aria-level={row.depth + 1} aria-expanded={open} aria-selected={isActive} aria-checked={checked}
          tabIndex={isActive ? 0 : -1} data-row={i} data-scope={row.scope} className={`wave-tree-row wave-tree-scope${isActive ? " is-active" : ""}`} style={style}
          title={`${scopePathAt(header, row.scope)}\n${fill(S.tree.scopeCounts, { direct, total })}`}
          onClick={() => { select(row); if (choosing) toggleChoice(row); else toggleOpen(row.scope); }}
          onContextMenu={(event: MouseEvent) => { event.preventDefault(); openMenu(row, event.clientX, event.clientY); }}
        >
          {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          {checked !== undefined ? <span className="wave-tree-check" data-state={checked} aria-hidden="true" /> : null}
          <Icon size={14} aria-hidden="true" data-kind={kindOf(row.scope)} />
          <span className="wave-tree-name">{marked(name, query.kind === "plain" && query.text.includes(".") ? null : markRange(name, query))}</span>
          <span className="wave-tree-counts">{direct} · {total}</span>
        </div>,
      );
      continue;
    }
    decoded++;
    const decl = row.decl;
    const leaf = cleanDisplayText(nameAt(header, decl));
    const range = rangeText(header, decl);
    const label = range ? `${leaf} ${range}` : leaf;
    const alias = isAlias(header, decl);
    const target = alias ? aliasTarget(header, decl) : -1;
    const store = header.store[decl]!;
    const changes = activity && store !== NO_STORE ? activity[store]! : null;
    const unloaded = props.notLoaded?.(decl) === true;
    const key = props.shown ? keyAt(header, decl) : "";
    const isShown = props.shown?.has(key) === true;
    const tips = [pathAt(header, decl)];
    if (alias && target >= 0 && target !== decl) tips.push(fill(S.aliasOf, { path: pathAt(header, target) }));
    if (changes !== null) tips.push(fill(changes === 1 ? S.tree.changeOne : S.tree.changes, { n: formatCount(changes) }));
    if (unloaded) tips.push(S.tree.notLoaded);
    const checked = choosing && props.choose ? (props.choose.selected[decl] ? "true" : "false") : undefined;
    rows.push(
      <div
        key={`d${decl}`} role="treeitem" aria-level={row.depth + 1} aria-selected={isActive} aria-checked={checked} tabIndex={isActive ? 0 : -1} data-row={i} data-decl={decl}
        className={`wave-tree-row wave-tree-signal${isActive ? " is-active" : ""}${isShown ? " is-shown" : ""}${unloaded ? " is-unloaded" : ""}`}
        style={style} title={tips.join("\n")} draggable={!choosing && !unloaded}
        onClick={() => { select(row); if (choosing) toggleChoice(row); }}
        onDoubleClick={() => { if (!choosing) addRow(row, false); }}
        onContextMenu={(event: MouseEvent) => { event.preventDefault(); openMenu(row, event.clientX, event.clientY); }}
        onDragStart={(event: DragEvent) => { event.dataTransfer.setData(WAVE_SIGNAL_MIME, encodeDrag([decl])); event.dataTransfer.effectAllowed = "copy"; }}
      >
        {checked !== undefined ? <span className="wave-tree-check" data-state={checked} aria-hidden="true" /> : null}
        <span className="wave-tree-name wave-mono">
          {marked(label, markRange(label, query))}
        </span>
        {alias ? <span className="wave-tree-note" data-alias="true">{S.tree.alias}</span> : null}
        {isShown ? <span className="wave-tree-note">{S.tree.shown}</span> : null}
        {unloaded ? <span className="wave-tree-note">{S.tree.notLoaded}</span> : null}
      </div>,
    );
  }

  const noMatch = (query.kind === "plain" || query.kind === "pattern") && visible.shown === 0 && !busy;
  const menuEntries = (row: TreeRow): MenuEntry[] => (choosing
    ? [{ id: "toggle", label: S.tree.toggleChoice, shortcut: "Space", onSelect: () => { toggleChoice(row); setMenu(null); } }]
    : row.kind === "signal"
      ? [{ id: "add", label: S.tree.addSignal, shortcut: "Enter", onSelect: () => { addRow(row, false); setMenu(null); } },
        ...toAnalogEntry(props.onUseInAnalog && (signal => { setMenu(null); props.onUseInAnalog!(signal); }), () => signalOfDecl(header, row.decl))]
      : [
        { id: "scope", label: S.tree.addScope, shortcut: "A", onSelect: () => { addRow(row, false); setMenu(null); } },
        { id: "recursive", label: S.tree.addRecursively, shortcut: "Shift+A", onSelect: () => { addRow(row, true); setMenu(null); } },
      ]);
  const activeTree = rowOf(data, flat, activeRow);
  const countText = query.kind === "none" || query.kind === "invalid" ? "" : fill(S.tree.count, { k: formatCount(visible.shown), n: formatCount(declCount(header)) });
  const status = busy ? S.tree.filtering : hide && !choosing && visible.hidden > 0 ? fill(S.tree.hidden, { n: formatCount(visible.hidden) }) : "";

  return (
    <section ref={root} className="wave-tree" aria-label={props.label ?? S.tree.browser} data-mode={mode} aria-busy={busy ? true : undefined} onKeyDown={onKeyDown}>
      <div className="wave-tree-head">
        <input
          ref={field} type="text" className="wave-tree-field" aria-label={S.tree.filter} placeholder={S.tree.placeholder} value={text} spellCheck={false} autoComplete="off"
          aria-invalid={query.kind === "invalid" ? true : undefined} aria-describedby={query.kind === "invalid" ? errorId : undefined}
          onChange={(event) => { setText(event.target.value); setScrollTop(0); if (list.current) list.current.scrollTop = 0; }}
        />
        <span className="wave-tree-matches" aria-live="polite">{countText}</span>
      </div>
      {query.kind === "invalid" ? <p id={errorId} className="wave-tree-error" role="alert">{S.tree.invalid}</p> : null}
      <div className="wave-tree-opts">
        {choosing ? null : (
          <label className="wave-tree-toggle">
            <input type="checkbox" checked={hide} onChange={(event) => { setHide(event.target.checked); writeHidePreference(event.target.checked); }} />
            <span>{S.tree.hideConstants}</span>
          </label>
        )}
        <span className="wave-tree-status" role="status">{status}</span>
      </div>
      {noMatch ? (
        <div className="wave-tree-empty" data-state="E6">
          <p className="wave-state-title">{visible.hidden > 0 ? fill(S.tree.onlyConstants, { q: text.trim() }) : stateText("E6", { q: text.trim() }).title}</p>
          {visible.hidden > 0 ? <button type="button" className="wave-button" data-action="showConstants" onClick={() => { setHide(false); writeHidePreference(false); }}>{S.tree.showConstants}</button> : null}
          <button type="button" className="wave-button" data-action="clearFilter" onClick={() => { setText(""); field.current?.focus(); }}>{ACTION_LABELS.clearFilter}</button>
        </div>
      ) : (
        <div
          ref={list} role="tree" aria-label={S.tree.treeName} aria-multiselectable={choosing ? true : undefined} className="wave-tree-list"
          style={props.height !== undefined ? { height: props.height } : undefined} data-total={flat.total} data-decoded={decoded}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        >
          <div className="wave-tree-space" style={{ height: flat.total * ROW_PX }}>{rows}</div>
        </div>
      )}
      {menu ? (
        <ContextMenu x={menu.x} y={menu.y} className="wave-tree-menu" onClose={() => setMenu(null)}>
          <MenuList
            entries={menuEntries(menu.row)} label={S.tree.rowMenu}
            onDismiss={() => { setMenu(null); focusRow.current = true; }}
          />
        </ContextMenu>
      ) : null}
      {choosing ? null : (
        <div className="wave-tree-foot">
          {activeTree?.kind === "scope" ? (
            <>
              <button type="button" className="wave-button" data-action="add-scope" onClick={() => addRow(activeTree, false)}>{S.tree.addScope}</button>
              <button type="button" className="wave-button" data-action="add-recursively" onClick={() => addRow(activeTree, true)}>{S.tree.addRecursively}</button>
            </>
          ) : (
            <button
              type="button" className="wave-button" data-action="add-signal" aria-disabled={activeTree ? undefined : true} title={activeTree ? undefined : S.tree.nothingToAdd}
              onClick={() => { if (activeTree) addRow(activeTree, false); }}
            >
              {S.tree.addSignal}
            </button>
          )}
          {pending.length > 0 ? (
            <button
              type="button" className="wave-button" data-action="load-more"
              onClick={() => { const decls = pending; setPending([]); props.onLoadMore?.(decls); }}
            >
              {fill(S.tree.loadMore, { n: formatCount(pending.length) })}
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}
