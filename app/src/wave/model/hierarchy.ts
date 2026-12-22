/**
 * The scope tree over the packed header (docs/WAVEFORM_V2.md 5.2): compressed-sparse-row lists of the child scopes and
 * of the declarations of every scope, built in one pass and cached per header. Nothing here allocates an object per
 * signal; the signal tree asks for the children of the scope it expands and decodes only those rows.
 */
import type { PackedHeader } from "./types";
import { NO_PARENT, declCount, scopeCount, scopePathAt } from "./packed";

export interface ScopeIndex {
  scopeCount: number;
  /** Top scopes, in declaration order. */
  roots: Uint32Array;
  /** Child scopes of scope `s` are `children[childStart[s] .. childStart[s + 1])`. */
  childStart: Uint32Array;
  children: Uint32Array;
  /** Declarations directly in scope `s` are `decls[declStart[s] .. declStart[s + 1])`, in declaration order. */
  declStart: Uint32Array;
  decls: Uint32Array;
  /** Declarations that sit in no scope (a signal declared before any `$scope`). */
  unscoped: Uint32Array;
  /** Depth of each scope, 0 for a top scope. */
  depth: Uint8Array;
}

const cache = new WeakMap<PackedHeader, ScopeIndex>();

export function scopeTree(header: PackedHeader): ScopeIndex {
  const hit = cache.get(header);
  if (hit) return hit;
  const scopes = scopeCount(header);
  const decls = declCount(header);
  const childCount = new Uint32Array(scopes + 1);
  const declCountPer = new Uint32Array(scopes + 1);
  let roots = 0;
  let unscoped = 0;
  const depth = new Uint8Array(scopes);
  for (let s = 0; s < scopes; s++) {
    const parent = header.scopeParent[s]!;
    if (parent === NO_PARENT) roots++;
    else { childCount[parent]!++; depth[s] = Math.min(255, depth[parent]! + 1); }
  }
  for (let d = 0; d < decls; d++) {
    const scope = header.scope[d]!;
    if (scope === NO_PARENT) unscoped++;
    else declCountPer[scope]!++;
  }
  const childStart = new Uint32Array(scopes + 1);
  const declStart = new Uint32Array(scopes + 1);
  for (let s = 0; s < scopes; s++) {
    childStart[s + 1] = childStart[s]! + childCount[s]!;
    declStart[s + 1] = declStart[s]! + declCountPer[s]!;
  }
  const children = new Uint32Array(childStart[scopes]!);
  const members = new Uint32Array(declStart[scopes]!);
  const rootList = new Uint32Array(roots);
  const unscopedList = new Uint32Array(unscoped);
  const childFill = childStart.slice(0, scopes);
  const declFill = declStart.slice(0, scopes);
  let r = 0;
  for (let s = 0; s < scopes; s++) {
    const parent = header.scopeParent[s]!;
    if (parent === NO_PARENT) rootList[r++] = s;
    else children[childFill[parent]!++] = s;
  }
  let u = 0;
  for (let d = 0; d < decls; d++) {
    const scope = header.scope[d]!;
    if (scope === NO_PARENT) unscopedList[u++] = d;
    else members[declFill[scope]!++] = d;
  }
  const index: ScopeIndex = { scopeCount: scopes, roots: rootList, childStart, children, declStart, decls: members, unscoped: unscopedList, depth };
  cache.set(header, index);
  return index;
}

export function childrenOf(index: ScopeIndex, scope: number): Uint32Array {
  return index.children.subarray(index.childStart[scope]!, index.childStart[scope + 1]!);
}

export function declsOf(index: ScopeIndex, scope: number): Uint32Array {
  return index.decls.subarray(index.declStart[scope]!, index.declStart[scope + 1]!);
}

const subtreeCounts = new WeakMap<ScopeIndex, Uint32Array>();

/** Declarations in a scope and everything below it (the count a collapsed tree row shows). */
export function subtreeDeclCount(index: ScopeIndex, scope: number): number {
  let counts = subtreeCounts.get(index);
  if (!counts) {
    // A scope is declared inside its parent, so children have higher ids: one backward pass sees every child first.
    counts = new Uint32Array(index.scopeCount);
    for (let s = index.scopeCount - 1; s >= 0; s--) {
      let total = index.declStart[s + 1]! - index.declStart[s]!;
      const kids = childrenOf(index, s);
      for (let k = 0; k < kids.length; k++) total += counts[kids[k]!]!;
      counts[s] = total;
    }
    subtreeCounts.set(index, counts);
  }
  return counts[scope]!;
}

/** Scope id of a dotted path (`TOP.tb.dut`), or -1. Built lazily, one entry per scope (never per signal). */
const pathMaps = new WeakMap<PackedHeader, Map<string, number>>();
export function scopeOfPath(header: PackedHeader, path: string): number {
  let map = pathMaps.get(header);
  if (!map) {
    map = new Map();
    for (let s = 0; s < scopeCount(header); s++) if (!map.has(scopePathAt(header, s))) map.set(scopePathAt(header, s), s);
    pathMaps.set(header, map);
  }
  return map.get(path) ?? -1;
}
