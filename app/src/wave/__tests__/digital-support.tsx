/**
 * Helpers of the W4 component tests (not a test file): a small VCD builder, the status lines of a mounted document and the
 * keys and clicks the digital features use. Like doc-support.tsx it runs in jsdom, so it reads no file by Node URL.
 */
import { act } from "react";
import type { WaveStore } from "../state/store";
import { press } from "./doc-support";

export interface SimpleVar { id: string; name: string }

/** `steps` are `[time, raw VCD lines]`: `[5, ["1!", 'b0001 "']]`. The first step is the initial dump. */
export function makeSimpleVcd(vars: SimpleVar[], steps: [number, string[]][], timescale = "1ns"): string {
  const head = [`$timescale ${timescale} $end`, "$scope module top $end", ...vars.map((v) => `$var wire 1 ${v.id} ${v.name} $end`), "$upscope $end", "$enddefinitions $end"];
  return [...head, ...steps.flatMap(([time, lines]) => [`#${time}`, ...lines]), ""].join("\n");
}

/** A VCD with explicit declarations: `$var wire <width> <id> <name> $end` lines are given whole. */
export function makeVcdRaw(decls: string[], steps: [number, string[]][], timescale = "1ns"): string {
  return [`$timescale ${timescale} $end`, "$scope module top $end", ...decls, "$upscope $end", "$enddefinitions $end", ...steps.flatMap(([time, lines]) => [`#${time}`, ...lines]), ""].join("\n");
}

export const slider = (host: ParentNode): HTMLElement => host.querySelector<HTMLElement>('[role="slider"]')!;
export const cursorLine = (host: ParentNode): string => host.querySelector(".wave-cursor-text")?.textContent ?? "";
export const messageOf = (host: ParentNode): string => host.querySelector(".wave-message")?.textContent ?? "";
export const rowKeys = (host: ParentNode): string[] => [...host.querySelectorAll<HTMLElement>("[data-row].wave-row")].map((el) => el.dataset.row ?? "");

export async function dispatch(store: WaveStore, ...actions: Parameters<WaveStore["dispatch"]>[0][]): Promise<void> {
  await act(async () => { for (const action of actions) store.dispatch(action); });
}

export const selectKeys = (store: WaveStore, keys: string[]): Promise<void> => dispatch(store, { type: "select", keys, anchor: keys[0] ?? null });
export const setCursor = (store: WaveStore, time: number | null, which: "a" | "b" = "a"): Promise<void> => dispatch(store, { type: "cursor/set", time, which });

/** A key press on the cursor slider, where the viewer's keys are handled. */
export async function key(host: ParentNode, name: string, init: KeyboardEventInit = {}): Promise<void> {
  await press(slider(host), name, init);
}

/** Opens the context menu of a row and clicks the entry that starts with `label`. */
export async function rowMenu(host: ParentNode, rowKey: string, label: string): Promise<void> {
  const row = host.querySelector<HTMLElement>(`[data-row="${rowKey}"].wave-row`)!;
  await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  const entry = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].find((el) => (el.textContent ?? "").startsWith(label));
  if (!entry) throw new Error(`no menu entry "${label}"`);
  await act(async () => { entry.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
}

/** Lets real time pass inside `act` (the hover tooltip waits 150 ms). */
export const waits = (ms: number): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
