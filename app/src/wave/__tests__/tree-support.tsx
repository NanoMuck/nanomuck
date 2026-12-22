/**
 * Helpers of the W3b-2 component tests (not a test file): a small VCD generator, a mounted signal tree, typing into a React
 * input and scrolling the virtual list. jsdom has no layout, so the tree gets its height as a prop and tests scroll it by hand.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SignalTree, type SignalTreeProps } from "../ui/SignalTree";
import type { DigitalModel, ParseOutcome, VcdParserOptions } from "../model/types";
import { createVcdParser } from "../parse/vcd";
import { LIMITS } from "../parse/limits";

//  reads fixtures with Node's file URLs and cannot be imported in a jsdom file: the little it gives is here.
const ALPHABET: string[] = [];
for (let c = 33; c <= 126; c++) ALPHABET.push(String.fromCharCode(c));
export function idCode(index: number): string {
  let id = "";
  let n = index;
  do { id += ALPHABET[n % 94]; n = Math.floor(n / 94); } while (n > 0);
  return id;
}

export function parseText(text: string, options: Partial<VcdParserOptions> = {}): ParseOutcome {
  const parser = createVcdParser({ maxModelBytes: Number.MAX_SAFE_INTEGER, limits: LIMITS, ...options });
  parser.push(new TextEncoder().encode(text));
  return parser.finish();
}

export function mustModel(outcome: ParseOutcome): DigitalModel {
  const model = outcome.ok ? outcome.model : outcome.partial;
  if (!model) throw new Error("no model");
  return model;
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export interface ScopeSpec { name: string; signals?: string[]; children?: ScopeSpec[] }

export interface VcdSpec {
  scopes: ScopeSpec[];
  steps?: number;
  /** Signals (by full path) that never change after the initial dump. */
  constants?: string[];
  /** Signals that change exactly once. */
  once?: string[];
  /** Alias path to the path whose id code it shares. */
  aliases?: Record<string, string>;
}

/** A VCD whose signals each toggle at every step (so none is a constant), unless the spec says otherwise. */
export function makeVcd(spec: VcdSpec): string {
  const steps = spec.steps ?? 4;
  const ids = new Map<string, string>();
  const order: string[] = [];
  const lines: string[] = ["$timescale 1ns $end"];
  const walk = (scope: ScopeSpec, prefix: string) => {
    const path = prefix ? `${prefix}.${scope.name}` : scope.name;
    lines.push(`$scope module ${scope.name} $end`);
    for (const name of scope.signals ?? []) {
      const full = `${path}.${name}`;
      const target = spec.aliases?.[full];
      let id = target ? ids.get(target) : undefined;
      if (!id) { id = idCode(order.length); order.push(full); }
      ids.set(full, id);
      lines.push(`$var wire 1 ${id} ${name} $end`);
    }
    for (const child of scope.children ?? []) walk(child, path);
    lines.push("$upscope $end");
  };
  for (const scope of spec.scopes) walk(scope, "");
  lines.push("$enddefinitions $end");
  for (let t = 0; t <= steps; t++) {
    lines.push(`#${t * 5}`);
    order.forEach((full, k) => {
      const id = ids.get(full)!;
      const value = spec.constants?.includes(full) ? 0 : spec.once?.includes(full) ? (t >= 1 ? 1 : 0) : (t + k) & 1;
      lines.push(`${value}${id}`);
    });
  }
  return `${lines.join("\n")}\n`;
}

/** `count` signal names with a prefix: `s0 s1 s2 ...`. */
export const names = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

export async function mountTree(props: SignalTreeProps): Promise<{ host: HTMLElement; unmount(): Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(<SignalTree {...props} />); });
  return { host, async unmount() { await act(async () => root.unmount()); host.remove(); } };
}

export async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

export const treeRows = (host: ParentNode): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];

export async function scrollList(host: ParentNode, top: number): Promise<void> {
  const list = host.querySelector<HTMLElement>('[role="tree"]')!;
  await act(async () => { list.scrollTop = top; list.dispatchEvent(new Event("scroll")); });
}

export interface SeenRow { decl: number; alias: boolean; title: string; text: string }

/** Scrolls the virtual list from top to bottom and returns every signal row that was in the DOM at some point, once. */
export async function collectRows(host: ParentNode, rowPx = 28, window = 400): Promise<SeenRow[]> {
  const total = Number(host.querySelector('[role="tree"]')!.getAttribute("data-total"));
  const seen = new Map<number, SeenRow>();
  for (let top = 0; top < total * rowPx + window; top += window) {
    await scrollList(host, top);
    for (const row of treeRows(host)) {
      if (row.dataset.decl === undefined) continue;
      seen.set(Number(row.dataset.decl), { decl: Number(row.dataset.decl), alias: row.querySelector('[data-alias="true"]') !== null, title: row.title, text: row.querySelector(".wave-tree-name")?.textContent ?? "" });
    }
  }
  await scrollList(host, 0);
  return [...seen.values()];
}
