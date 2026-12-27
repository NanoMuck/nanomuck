/**
 * The packed header: one UTF-8 name blob plus typed columns, built while `$var` and `$scope` are read and decoded on
 * demand (docs/WAVEFORM_V2.md 5.3, budget B20: 500,000 signals post in 12 ms packed against 196 to 805 ms as objects).
 *
 * No object is ever built for a whole header: `signalAt` decodes one declaration, `filterDecls` decodes none (it scans
 * the blob), the signal tree asks for the rows it shows. Signal and scope names are untrusted text: `cleanDisplayText`
 * is what a label goes through before it reaches the screen, the raw `path` and `key` stay exact for probing and for
 * matching saved views.
 */
import {
  HEADER_FLAG, SCOPE_KINDS, VAR_TYPES,
  type DigitalModel, type PackedHeader, type Scope, type ScopeKind, type SignalMeta, type VarType,
} from "./types";

/** `PackedHeader.store` of a declaration whose changes were not loaded (a subset load). */
export const NO_STORE = 0xffffffff;
/** `PackedHeader.scopeParent` of a top scope. */
export const NO_PARENT = 0xffffffff;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function grownBytes(array: Uint8Array, need: number): Uint8Array {
  if (need <= array.length) return array;
  let size = Math.max(array.length * 2, 64);
  while (size < need) size *= 2;
  const next = new Uint8Array(size);
  next.set(array);
  return next;
}
function grownWords<T extends Uint32Array | Int32Array>(array: T, need: number): T {
  if (need <= array.length) return array;
  let size = Math.max(array.length * 2, 16);
  while (size < need) size *= 2;
  const next = new (array.constructor as new (length: number) => T)(size);
  next.set(array);
  return next;
}

/** The kinds of `$scope`, as the index stored in `PackedHeader.scopeKind` (unknown kinds are `other`). */
export const SCOPE_KIND_INDEX: ReadonlyMap<string, number> = new Map(SCOPE_KINDS.map((kind, index) => [kind, index]));
export const VAR_TYPE_INDEX: ReadonlyMap<string, number> = new Map(VAR_TYPES.map((type, index) => [type, index]));
export const OTHER_SCOPE_KIND = SCOPE_KIND_INDEX.get("other")!;
export const OTHER_VAR_TYPE = VAR_TYPE_INDEX.get("other")!;

export class PackedHeaderBuilder {
  private names: Uint8Array = new Uint8Array(4096);
  private nameBytes = 0;
  private nameOff = new Uint32Array(256);
  private scopeCol = new Uint32Array(256);
  private widthCol = new Uint32Array(256);
  private storeCol = new Uint32Array(256);
  private flagCol: Uint8Array = new Uint8Array(256);
  private msbCol = new Int32Array(256);
  private lsbCol = new Int32Array(256);
  private scopeNameBlob: Uint8Array = new Uint8Array(1024);
  private scopeNameBytes = 0;
  private scopeOffCol = new Uint32Array(64);
  private scopeParentCol = new Uint32Array(64);
  private scopeKindCol: Uint8Array = new Uint8Array(64);
  /** Declarations added so far. */
  decls = 0;
  /** Scopes added so far. */
  scopes = 0;

  addScope(name: string, parent: number, kind: number): number {
    const id = this.scopes;
    this.scopeNameBlob = grownBytes(this.scopeNameBlob, this.scopeNameBytes + name.length * 3);
    this.scopeOffCol = grownWords(this.scopeOffCol, id + 2);
    this.scopeParentCol = grownWords(this.scopeParentCol, id + 1);
    this.scopeKindCol = grownBytes(this.scopeKindCol, id + 1);
    this.scopeOffCol[id] = this.scopeNameBytes;
    this.scopeNameBytes = this.writeName(this.scopeNameBlob, this.scopeNameBytes, name);
    this.scopeOffCol[id + 1] = this.scopeNameBytes;
    this.scopeParentCol[id] = parent < 0 ? NO_PARENT : parent;
    this.scopeKindCol[id] = kind;
    this.scopes = id + 1;
    return id;
  }

  /** `flags` is laid out by HEADER_FLAG: type index, alias bit, range kind. The store column starts as NO_STORE. */
  addDecl(name: string, scope: number, width: number, flags: number, msb: number, lsb: number): number {
    const id = this.decls;
    this.names = grownBytes(this.names, this.nameBytes + name.length * 3);
    this.nameOff = grownWords(this.nameOff, id + 2);
    this.scopeCol = grownWords(this.scopeCol, id + 1);
    this.widthCol = grownWords(this.widthCol, id + 1);
    this.storeCol = grownWords(this.storeCol, id + 1);
    this.flagCol = grownBytes(this.flagCol, id + 1);
    this.msbCol = grownWords(this.msbCol, id + 1);
    this.lsbCol = grownWords(this.lsbCol, id + 1);
    this.nameOff[id] = this.nameBytes;
    this.nameBytes = this.writeName(this.names, this.nameBytes, name);
    this.nameOff[id + 1] = this.nameBytes;
    this.scopeCol[id] = scope < 0 ? NO_PARENT : scope;
    this.widthCol[id] = width;
    this.storeCol[id] = NO_STORE;
    this.flagCol[id] = flags;
    this.msbCol[id] = msb;
    this.lsbCol[id] = lsb;
    this.decls = id + 1;
    return id;
  }

  /** UTF-8 of `name` at `at` (room for three bytes per UTF-16 unit is already made); ASCII, nearly every name, skips the encoder. */
  private writeName(target: Uint8Array, at: number, name: string): number {
    let end = at;
    for (let k = 0; k < name.length; k++) {
      const code = name.charCodeAt(k);
      if (code > 127) return at + encoder.encodeInto(name, target.subarray(at)).written;
      target[end++] = code;
    }
    return end;
  }

  setStore(decl: number, store: number): void {
    this.storeCol[decl] = store;
  }

  /** Exact-size columns: what the worker transfers. The builder must not be used afterwards. */
  finish(): PackedHeader {
    const d = this.decls;
    const s = this.scopes;
    const nameOff = this.nameOff.slice(0, d + 1);
    if (d === 0) nameOff[0] = 0;
    const scopeOff = this.scopeOffCol.slice(0, s + 1);
    if (s === 0) scopeOff[0] = 0;
    return {
      names: this.names.slice(0, this.nameBytes),
      nameOff,
      scope: this.scopeCol.slice(0, d),
      width: this.widthCol.slice(0, d),
      store: this.storeCol.slice(0, d),
      flags: this.flagCol.slice(0, d),
      rangeMsb: this.msbCol.slice(0, d),
      rangeLsb: this.lsbCol.slice(0, d),
      scopeNames: this.scopeNameBlob.slice(0, this.scopeNameBytes),
      scopeOff,
      scopeParent: this.scopeParentCol.slice(0, s),
      scopeKind: this.scopeKindCol.slice(0, s),
    };
  }
}

export function emptyHeader(): PackedHeader {
  return new PackedHeaderBuilder().finish();
}

// ---------------------------------------------------------------------------------------------------------------------
// Decoding (visible rows and filter hits only)

export function declCount(header: PackedHeader): number {
  return header.width.length;
}

export function scopeCount(header: PackedHeader): number {
  return header.scopeParent.length;
}

/** The declared name of declaration `index`, without the range. */
export function nameAt(header: PackedHeader, index: number): string {
  return decoder.decode(header.names.subarray(header.nameOff[index]!, header.nameOff[index + 1]!));
}

export function scopeNameAt(header: PackedHeader, scope: number): string {
  return decoder.decode(header.scopeNames.subarray(header.scopeOff[scope]!, header.scopeOff[scope + 1]!));
}

export function varTypeAt(header: PackedHeader, index: number): VarType {
  return VAR_TYPES[header.flags[index]! & HEADER_FLAG.typeMask] ?? "other";
}

export function isAlias(header: PackedHeader, index: number): boolean {
  return (header.flags[index]! & HEADER_FLAG.alias) !== 0;
}

/** `[7:0]`, `[5]` or "" for a declaration without a range. */
export function rangeText(header: PackedHeader, index: number): string {
  const kind = header.flags[index]! >> HEADER_FLAG.rangeShift;
  if (kind === HEADER_FLAG.rangeBus) return `[${header.rangeMsb[index]}:${header.rangeLsb[index]}]`;
  if (kind === HEADER_FLAG.rangeBit) return `[${header.rangeMsb[index]}]`;
  return "";
}

const scopePaths = new WeakMap<PackedHeader, Map<number, string>>();

/** Dotted path of a scope from its top scope (`TOP.tb.dut`); "" for no scope. */
export function scopePathAt(header: PackedHeader, scope: number): string {
  if (scope < 0 || scope === NO_PARENT || scope >= scopeCount(header)) return "";
  let cache = scopePaths.get(header);
  if (!cache) { cache = new Map(); scopePaths.set(header, cache); }
  const hit = cache.get(scope);
  if (hit !== undefined) return hit;
  const parent = header.scopeParent[scope]!;
  const own = scopeNameAt(header, scope);
  const path = parent === NO_PARENT ? own : `${scopePathAt(header, parent)}.${own}`;
  cache.set(scope, path);
  return path;
}

export function scopeDepthAt(header: PackedHeader, scope: number): number {
  let depth = 0;
  for (let at = header.scopeParent[scope]!; at !== NO_PARENT && depth < 1024; at = header.scopeParent[at]!) depth++;
  return depth;
}

export function decodeScope(header: PackedHeader, scope: number): Scope {
  const parent = header.scopeParent[scope]!;
  return {
    id: scope,
    name: scopeNameAt(header, scope),
    parent: parent === NO_PARENT ? -1 : parent,
    kind: (SCOPE_KINDS[header.scopeKind[scope]!] ?? "other") as ScopeKind,
    path: scopePathAt(header, scope),
  };
}

/** Hierarchical path of a declaration without the range: what `onProbe` receives. */
export function pathAt(header: PackedHeader, index: number): string {
  const scope = scopePathAt(header, header.scope[index]!);
  const leaf = nameAt(header, index);
  return scope ? `${scope}.${leaf}` : leaf;
}

/** `path` plus the range text: unique per declaration (per-bit declarations stay distinct). */
export function keyAt(header: PackedHeader, index: number): string {
  const range = rangeText(header, index);
  const path = pathAt(header, index);
  return range ? `${path} ${range}` : path;
}

const firstOfStore = new WeakMap<PackedHeader, Map<number, number>>();

/** The first declaration that uses the store of declaration `index` (itself unless it is an alias), -1 without a store. */
export function aliasTarget(header: PackedHeader, index: number): number {
  const store = header.store[index]!;
  if (store === NO_STORE) return -1;
  let map = firstOfStore.get(header);
  if (!map) {
    map = new Map();
    for (let i = 0; i < header.store.length; i++) {
      const s = header.store[i]!;
      if (s !== NO_STORE && !map.has(s)) map.set(s, i);
    }
    firstOfStore.set(header, map);
  }
  return map.get(store) ?? index;
}

/** C0 and C1 controls and the bidirectional override and isolate characters, which a name could use to reorder text. */
const UNSAFE_DISPLAY = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;

/** Display text of an untrusted name: unsafe characters become a visible placeholder (U+FFFD). Not for `path` or `key`. */
export function cleanDisplayText(text: string): string {
  return text.replace(UNSAFE_DISPLAY, "�");
}

/** One declaration as the object the UI uses. `model` only needs the header and the stores. */
export function signalAt(model: Pick<DigitalModel, "header" | "stores">, index: number): SignalMeta {
  const header = model.header;
  const leaf = nameAt(header, index);
  const scopeId = header.scope[index]!;
  const scopePath = scopePathAt(header, scopeId);
  const range = rangeText(header, index);
  const path = scopePath ? `${scopePath}.${leaf}` : leaf;
  const store = header.store[index]!;
  const alias = isAlias(header, index);
  const meta: SignalMeta = {
    id: index,
    path,
    key: range ? `${path} ${range}` : path,
    leaf,
    scope: scopeId === NO_PARENT ? -1 : scopeId,
    type: varTypeAt(header, index),
    width: header.width[index]!,
    label: cleanDisplayText(range ? `${leaf} ${range}` : leaf),
    store: store === NO_STORE ? -1 : store,
    alias,
    changes: store === NO_STORE ? 0 : model.stores[store]?.n ?? 0,
  };
  if (range) meta.range = [header.rangeMsb[index]!, header.rangeLsb[index]!];
  if (alias) {
    const target = aliasTarget(header, index);
    if (target >= 0 && target !== index) meta.aliasOf = target;
  }
  return meta;
}

// ---------------------------------------------------------------------------------------------------------------------
// Filter: one pass over the name blob, nothing decoded

function lowerAscii(byte: number): number {
  return byte >= 65 && byte <= 90 ? byte + 32 : byte;
}

/** Does `bytes[from, to)` contain `needle` (already lower-cased), comparing ASCII letters without case? */
function containsFolded(bytes: Uint8Array, from: number, to: number, needle: Uint8Array): boolean {
  const length = needle.length;
  if (length === 0) return true;
  const last = to - length;
  const first = needle[0]!;
  for (let at = from; at <= last; at++) {
    if (lowerAscii(bytes[at]!) !== first) continue;
    let k = 1;
    while (k < length && lowerAscii(bytes[at + k]!) === needle[k]) k++;
    if (k === length) return true;
  }
  return false;
}

function foldedBytes(text: string): Uint8Array {
  return encoder.encode(text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()));
}

export interface FilterOptions {
  /** At most this many hits (default 2000), in declaration order. */
  limit?: number;
  /** Only declarations directly in this scope. */
  scope?: number;
  /**
   * Match the text before the last dot against the scope path and the rest against the name (`tb.clk`); without it the
   * whole query is matched against the name.
   */
  path?: boolean;
  /** Everything inside these scopes is found as well. */
  scopes?: NamedScopes | null;
}

export interface NamedScopes {
  /** Per scope: 1 when the scope or one around it has the name. */
  inside: Uint8Array;
  /** Per scope: 1 when a signal directly in it was found by its own name (filled by the search). */
  own: Uint8Array;
  /** A scope that holds every signal of the file has the name. It would undo a search, so it counts only when nothing else is found. */
  whole: boolean;
}

/** The scopes whose name passes the test, each name read once; null when there are none. */
export function scopesNamed(header: PackedHeader, test: (name: string) => boolean): NamedScopes | null {
  const count = scopeCount(header);
  const named: number[] = [];
  for (let scope = 0; scope < count; scope++) if (test(scopeNameAt(header, scope))) named.push(scope);
  if (named.length === 0) return null;
  const total = declCount(header);
  const below = new Uint32Array(count);
  for (let index = 0; index < total; index++) { const scope = header.scope[index]!; if (scope !== NO_PARENT) below[scope]!++; }
  // A scope is declared inside its parent, so children have higher ids.
  for (let scope = count - 1; scope >= 0; scope--) { const parent = header.scopeParent[scope]!; if (parent !== NO_PARENT) below[parent] = below[parent]! + below[scope]!; }
  const inside = new Uint8Array(count);
  let whole = false;
  for (const scope of named) if (below[scope] === total) whole = true; else inside[scope] = 1;
  for (let scope = 0; scope < count; scope++) { const parent = header.scopeParent[scope]!; if (parent !== NO_PARENT && inside[parent]) inside[scope] = 1; }
  return { inside, own: new Uint8Array(count), whole };
}

/** Declaration ids whose name contains `query` (ASCII letters match without case), in declaration order. */
export function filterDecls(header: PackedHeader, query: string, options: FilterOptions = {}): Uint32Array {
  const limit = options.limit ?? 2000;
  const count = declCount(header);
  const hits: number[] = [];
  let scopePart: string | null = null;
  let namePart = query;
  if (options.path) {
    const dot = query.lastIndexOf(".");
    if (dot >= 0) { scopePart = query.slice(0, dot).toLowerCase(); namePart = query.slice(dot + 1); }
  }
  const needle = foldedBytes(namePart);
  const scopeMatches = new Map<number, boolean>();
  const scopes = options.scopes ?? null;
  for (let index = 0; index < count && hits.length < limit; index++) {
    if (options.scope !== undefined && header.scope[index] !== options.scope) continue;
    if (!containsFolded(header.names, header.nameOff[index]!, header.nameOff[index + 1]!, needle)) {
      if (scopes?.inside[header.scope[index]!]) hits.push(index);
      continue;
    }
    if (scopes && header.scope[index] !== NO_PARENT) scopes.own[header.scope[index]!] = 1;
    if (scopePart !== null) {
      const scope = header.scope[index]!;
      let ok = scopeMatches.get(scope);
      if (ok === undefined) { ok = scopePathAt(header, scope).toLowerCase().includes(scopePart); scopeMatches.set(scope, ok); }
      if (!ok) continue;
    }
    hits.push(index);
  }
  if (hits.length === 0 && scopes?.whole) return Uint32Array.from({ length: Math.min(limit, count) }, (_, index) => index);
  return Uint32Array.from(hits);
}
