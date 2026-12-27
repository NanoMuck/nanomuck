/**
 * The smart default view (docs/WAVEFORM_V2.md 3.1 SIG-13): which rows a file opens with, the same on every run.
 *
 * 1. Scope S: the shallowest scope that directly contains a clock. Ties go to the scope with the most signals that
 *    change, then to the path in alphabetical order. With no clock, the shallowest scope with signals. A "clock" here is
 *    a clock-named signal that actually toggles (at least twice after the initial dump); a clock-named constant such as
 *    `clk_div_ratio` does not pick the scope. Only when no scope has a toggling clock do clock names decide by name.
 *    The same wire under another name counts, too: a test that calls its clock `tick` holds the clock of the block below it.
 * 2. Rows: clock rows (clock names that change at least twice), reset rows (reset names that change at least once), then
 *    the other direct signals of S that change at least twice after the initial dump, in declaration order, skipping
 *    aliases of rows already shown and `parameter` variables, at most 24. When nothing qualifies the canvas is never
 *    empty: the direct signals of S fill the view (clock names first).
 * 3. Names are matched by tokens of the lower-cased leaf split at `_`, digits and case changes; the direction and
 *    polarity tokens `i`, `o`, `n` and `ni` are ignored. A token that ends in `clk` or `clock` is a clock (`wclk`, `rclk`).
 */
import type { DigitalModel } from "../model/types";
import { NO_STORE, declCount, keyAt, nameAt, scopePathAt, varTypeAt } from "../model/packed";
import { declsOf, scopeTree } from "../model/hierarchy";
import { activityCounts } from "./digital";

export const MAX_DEFAULT_ROWS = 24;

const isClockToken = (token: string): boolean => token === "ck" || token.endsWith("clk") || token.endsWith("clock");
const RESET_TOKENS = new Set(["rst", "reset", "rstn", "resetn", "nrst", "nreset", "aresetn", "areset", "presetn", "hresetn"]);
const IGNORED_TOKENS = new Set(["i", "o", "n", "ni"]);

export type NameClass = "clock" | "reset" | null;

/** Tokens of a name: split at `_`, at digits, at a lower-to-upper case change and before the last capital of an acronym. */
export function nameTokens(leaf: string): string[] {
  const tokens: string[] = [];
  let current = "";
  const flush = () => { if (current) tokens.push(current.toLowerCase()); current = ""; };
  for (let i = 0; i < leaf.length; i++) {
    const ch = leaf.charAt(i);
    const isUpper = ch !== ch.toLowerCase() && ch === ch.toUpperCase();
    const isLower = ch !== ch.toUpperCase();
    if (ch === "_" || (ch >= "0" && ch <= "9") || (!isUpper && !isLower)) { flush(); continue; }
    if (current) {
      const prev = current.charAt(current.length - 1);
      const prevLower = prev !== prev.toUpperCase();
      const prevUpper = prev !== prev.toLowerCase() && prev === prev.toUpperCase();
      const next = leaf.charAt(i + 1);
      const nextLower = next !== "" && next !== next.toUpperCase();
      if ((prevLower && isUpper) || (prevUpper && isUpper && nextLower)) flush();
    }
    current += ch;
  }
  flush();
  return tokens.filter((token) => !IGNORED_TOKENS.has(token));
}

/** Is this signal name a clock or a reset (by tokens only; activity decides whether it becomes a row)? */
export function classifyName(leaf: string): NameClass {
  const tokens = nameTokens(leaf);
  if (tokens.some(isClockToken)) return "clock";
  if (tokens.some((token) => RESET_TOKENS.has(token))) return "reset";
  return null;
}

/** Cheap byte test before a name is decoded: every clock token has `ck` or `clk` in it, every reset token `rst` or `reset`. */
function mayBeClockOrReset(names: Uint8Array, from: number, to: number): boolean {
  for (let k = from; k < to; k++) {
    const c = names[k]! | 32;
    if (c === 99) {
      if (k + 1 < to && (names[k + 1]! | 32) === 107) return true;
      if (k + 2 < to && (names[k + 1]! | 32) === 108 && (names[k + 2]! | 32) === 107) return true;
    } else if (c === 114) {
      if (k + 2 < to && (names[k + 1]! | 32) === 115 && (names[k + 2]! | 32) === 116) return true;
      if (k + 4 < to && (names[k + 1]! | 32) === 101 && (names[k + 2]! | 32) === 115 && (names[k + 3]! | 32) === 101 && (names[k + 4]! | 32) === 116) return true;
    }
  }
  return false;
}

export interface DefaultRows {
  /** The scope S (-1 when the file declares signals outside any scope, or none at all). */
  scope: number;
  scopePath: string;
  /** Declaration ids of the rows, in display order. */
  rows: number[];
  /** `SignalMeta.key` of each row (path plus range text). */
  keys: string[];
  /** Signals declared directly in S. */
  directSignals: number;
  /** Direct signals of S that are not shown (constants, idle signals, aliases). */
  hidden: number;
  /** Declaration id of the clock the cursor readouts use (the first clock row), or -1. */
  clock: number;
}

interface Candidate { scope: number; depth: number; path: string; changing: number; live: boolean; named: boolean }

export function defaultRows(model: DigitalModel, maxRows = MAX_DEFAULT_ROWS): DefaultRows {
  const header = model.header;
  const count = declCount(header);
  const empty: DefaultRows = { scope: -1, scopePath: "", rows: [], keys: [], directSignals: 0, hidden: 0, clock: -1 };
  if (count === 0) return empty;
  const activity = activityCounts(model);
  const tree = scopeTree(header);
  const activityOf = (decl: number): number => { const store = header.store[decl]!; return store === NO_STORE ? 0 : activity[store]!; };
  const classOf = (decl: number): NameClass =>
    mayBeClockOrReset(header.names, header.nameOff[decl]!, header.nameOff[decl + 1]!) ? classifyName(nameAt(header, decl)) : null;

  const groups: { scope: number; decls: ArrayLike<number> }[] = [];
  for (let s = 0; s < tree.scopeCount; s++) { const decls = declsOf(tree, s); if (decls.length > 0) groups.push({ scope: s, decls }); }
  if (tree.unscoped.length > 0) groups.push({ scope: -1, decls: tree.unscoped });
  if (groups.length === 0) return empty;

  const clockWires = new Set<number>();
  for (let decl = 0; decl < count; decl++) if (header.width[decl] === 1 && activityOf(decl) >= 2 && classOf(decl) === "clock") clockWires.add(header.store[decl]!);

  const candidates: Candidate[] = groups.map(({ scope, decls }) => {
    let changing = 0;
    let live = false;
    let named = false;
    for (let k = 0; k < decls.length; k++) {
      const decl = decls[k]!;
      const act = activityOf(decl);
      if (act >= 1) changing++;
      if (classOf(decl) === "clock") { named = true; if (act >= 2) live = true; } else if (clockWires.has(header.store[decl]!)) live = true;
    }
    return { scope, depth: scope < 0 ? -1 : tree.depth[scope]!, path: scope < 0 ? "" : scopePathAt(header, scope), changing, live, named };
  });
  const better = (a: Candidate, b: Candidate) => a.depth - b.depth || b.changing - a.changing || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const pool = candidates.some((c) => c.live) ? candidates.filter((c) => c.live)
    : candidates.some((c) => c.named) ? candidates.filter((c) => c.named) : candidates;
  const chosen = [...pool].sort(better)[0]!;

  const direct = chosen.scope < 0 ? tree.unscoped : declsOf(tree, chosen.scope);
  // The clock of a scope that gives it no clock name is the wire that has one deeper down.
  const byWire = !Array.from(direct as ArrayLike<number>).some((decl) => activityOf(decl) >= 2 && classOf(decl) === "clock");
  const clocks: number[] = [];
  const resets: number[] = [];
  const others: number[] = [];
  /** Changes a single time, like done or a reset under another name: after the busier ones, but never left out as constant. */
  const once: number[] = [];
  const classes = new Map<number, NameClass>();
  for (let k = 0; k < direct.length; k++) {
    const decl = direct[k]!;
    const cls = byWire && clockWires.has(header.store[decl]!) ? "clock" : classOf(decl);
    classes.set(decl, cls);
    const act = activityOf(decl);
    if (cls === "clock" && act >= 2) clocks.push(decl);
    else if (cls === "reset" && act >= 1) resets.push(decl);
    else if (act >= 1 && varTypeAt(header, decl) !== "parameter") (act >= 2 ? others : once).push(decl);
  }
  let ordered = [...clocks, ...resets, ...others, ...once];
  if (ordered.length === 0) {
    // Nothing qualifies: the view is never empty, so the direct signals fill it, clock and reset names first.
    const byClass = (cls: NameClass) => Array.from(direct as ArrayLike<number>).filter((decl) => classes.get(decl) === cls);
    const rest = Array.from(direct as ArrayLike<number>).filter((decl) => classes.get(decl) === null);
    ordered = [...byClass("clock"), ...byClass("reset"), ...rest];
  }
  const rows: number[] = [];
  const used = new Set<number>();
  for (const decl of ordered) {
    if (rows.length >= maxRows) break;
    const store = header.store[decl]!;
    if (store !== NO_STORE) { if (used.has(store)) continue; used.add(store); }
    rows.push(decl);
  }
  return {
    scope: chosen.scope,
    scopePath: chosen.path,
    rows,
    keys: rows.map((decl) => keyAt(header, decl)),
    directSignals: direct.length,
    hidden: Array.from(direct as ArrayLike<number>).filter((decl) => !rows.includes(decl) && activityOf(decl) === 0).length,
    clock: rows.find((decl) => classes.get(decl) === "clock") ?? -1,
  };
}
