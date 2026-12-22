/**
 * Helpers of the W5a component tests (not a test file): the analog document on the inline engine with hand-driven frames, the
 * stubs of doc-support (sizes, recording canvas), synthetic CSVs with known values, and readers of what was drawn.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { analogActions } from "../state/slices/analog";
import { createWaveStore, type WaveStore } from "../state/store";
import { AnalogDocument, type AnalogDocumentProps } from "../ui/analog";
import { installDom, uninstallDom, until, type Sizes } from "./doc-support";
import { fakeFrames, type Call, type RecordingContext } from "./render-support";

export { press, pointer, click, until } from "./doc-support";

export const SIZES: Sizes = { doc: { w: 760, h: 520 }, pane: { w: 572, h: 360 } };
export const NARROW: Sizes = { doc: { w: 360, h: 400 }, pane: { w: 360, h: 250 } };

export const csv = (header: string, rows: readonly (readonly number[])[]): string => `${header}\n${rows.map((row) => row.join(",")).join("\n")}\n`;

/** 101 samples over 1 ms: a 2 V input step and an RC output with tau = 0.1 ms. */
export const RC_TRAN = csv("time,v(in),v(out)", Array.from({ length: 101 }, (_, i) => [i * 1e-5, i === 0 ? 0 : 2, 1 - Math.exp(-i / 10)]));

export const F3DB = 1000;
const AC_F = Array.from({ length: 241 }, (_, i) => (i === 120 ? F3DB : Math.pow(10, i / 40)));
/** One pole at 1 kHz from 1 Hz to 1 MHz, 40 points per decade, with its phase file. */
export const RC_AC = csv("frequency_hz,mag(v(out))", AC_F.map((f) => [f, 1 / Math.hypot(1, f / F3DB)]));
export const RC_PHASE = csv("frequency_hz,phase_deg(v(out))", AC_F.map((f) => [f, (-Math.atan(f / F3DB) * 180) / Math.PI]));

/** `n` samples of the named columns, every value given by `value(column, sample)`. */
export const table = (names: readonly string[], n: number, value: (c: number, i: number) => number = (c, i) => c + i / n, axis = "time"): string =>
  csv([axis, ...names].join(","), Array.from({ length: n }, (_, i) => [i * 1e-6, ...names.map((_name, c) => value(c, i))]));

export interface Mounted {
  host: HTMLElement;
  store: WaveStore;
  /** Runs the queued animation frames. */
  frame(): Promise<void>;
  /** The recording context of the plot canvas (0) or of the overlay (1). */
  canvas(index?: number): RecordingContext;
  /** The calls of the next full repaint of the plot canvas. */
  repaint(): Promise<Call[]>;
  plot(): HTMLElement;
  wheel(init: WheelEventInit): Promise<void>;
  rerender(props: AnalogDocumentProps): Promise<void>;
  unmount(): Promise<void>;
}

export async function mountAnalog(
  props: AnalogDocumentProps,
  options: { sizes?: Sizes; wait?: boolean | (() => boolean); component?: (props: AnalogDocumentProps) => ReactElement } = {},
): Promise<Mounted> {
  const { contexts } = installDom(options.sizes ?? SIZES);
  const frames = fakeFrames();
  const store = createWaveStore("analog");
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  const env = { engine: { inline: true }, frame: frames.env, store };
  const render = (next: AnalogDocumentProps) => (options.component ? options.component({ ...next, env }) : <AnalogDocument {...next} env={env} />);
  await act(async () => { root.render(render(props)); });
  const wait = options.wait ?? true;
  if (wait === true) await until(() => store.getState().analog.traces.length > 0 && host.querySelector('[role="slider"]') !== null);
  else if (typeof wait === "function") await until(wait);
  const frame = async () => { await act(async () => { await Promise.resolve(); frames.flush(); }); };
  await frame();
  const canvas = (index = 0) => contexts.get(host.querySelectorAll("canvas")[index]!)!;
  const plot = () => host.querySelector<HTMLElement>(".wave-plot")!;
  return {
    host, store, frame, canvas, plot,
    async repaint() {
      const from = canvas().calls.length;
      // A theme change repaints everything.
      await act(async () => { document.documentElement.setAttribute("data-theme", `t${from}`); await Promise.resolve(); });
      await frame();
      return canvas().calls.slice(from);
    },
    async wheel(init) { await act(async () => { plot().dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })); }); await frame(); },
    async rerender(next) { await act(async () => { root.render(render(next)); }); },
    async unmount() { await act(async () => root.unmount()); host.remove(); uninstallDom(); window.localStorage.clear(); },
  };
}

export async function dispatch(m: Mounted, ...actions: Parameters<WaveStore["dispatch"]>[0][]): Promise<void> {
  await act(async () => { for (const action of actions) m.store.dispatch(action); });
  await m.frame();
}

export async function cursors(m: Mounted, a: number, b: number | null = null): Promise<void> {
  await dispatch(m, analogActions.cursor("a", a), analogActions.cursor("b", b));
}

export const labels = (calls: readonly Call[]): string[] => calls.filter((c) => c.op === "fillText").map((c) => String(c.args[0]));

export async function select(element: Element | null, label: string): Promise<void> {
  const item = [...(element ?? document.body).querySelectorAll<HTMLElement>('[role="menuitem"], button')].find((e) => e.textContent?.startsWith(label));
  if (!item) throw new Error(`no entry ${label}`);
  await act(async () => { item.click(); });
}

export async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
