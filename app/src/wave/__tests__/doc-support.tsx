/**
 * Helpers of the W3b-1 component tests (not a test file): jsdom has no `ResizeObserver`, no canvas 2D context and no
 * `Worker`, so the tests stub the first two, use the inline engine and drive animation frames by hand (docs/WAVEFORM_V2.md 7.3).
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createWaveStore, type WaveStore } from "../state/store";
import { WaveDocument, type WaveDocumentProps } from "../ui/WaveDocument";
import { RecordingContext, fakeFrames } from "./render-support";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Two signals over 10 ns: a clock and a 4-bit counter; the first change after the initial dump is at 5 ns. */
export const VCD_2 = `$timescale 1ns $end
$scope module top $end
$var wire 1 ! clk $end
$var wire 4 " count [3:0] $end
$upscope $end
$enddefinitions $end
#0
0!
b0000 "
#5
1!
b0001 "
#10
0!
b0010 "
#15
1!
b0011 "
#20
0!
b0100 "
`;

/** The state `x` and `z` in a scalar and a bus. */
export const VCD_XZ = `$timescale 1ns $end
$scope module top $end
$var wire 1 ! sig $end
$var wire 4 " bus [3:0] $end
$upscope $end
$enddefinitions $end
#0
0!
b0001 "
#5
x!
bxxxx "
#10
z!
bzzzz "
#15
1!
b1010 "
#20
0!
b0101 "
`;

export interface Sizes { doc: { w: number; h: number }; pane: { w: number; h: number } }
export const WIDE: Sizes = { doc: { w: 760, h: 420 }, pane: { w: 440, h: 300 } };

let installed: { restore(): void; contexts: Map<Element, RecordingContext> } | null = null;

/** Stubs `ResizeObserver` (the sizes above, delivered in a microtask) and the canvas context (one recording context per canvas). */
export function installDom(sizes: Sizes = WIDE): { contexts: Map<Element, RecordingContext> } {
  installed?.restore();
  const contexts = new Map<Element, RecordingContext>();
  const sizeOf = (target: Element) => (target.classList.contains("wave-doc") ? sizes.doc : target.classList.contains("wave-pane") ? sizes.pane : { w: 100, h: 100 });
  class StubObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      const size = sizeOf(target);
      queueMicrotask(() => this.callback([{ target, contentRect: { width: size.w, height: size.h } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver));
    }
    unobserve(): void { /* nothing */ }
    disconnect(): void { /* nothing */ }
  }
  const previousObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  const previousContext = HTMLCanvasElement.prototype.getContext;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = StubObserver;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    let ctx = contexts.get(this);
    if (!ctx) {
      ctx = new RecordingContext();
      (ctx as unknown as { setTransform: () => void }).setTransform = () => undefined;
      contexts.set(this, ctx);
    }
    return ctx as unknown as CanvasRenderingContext2D;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext;
  installed = {
    contexts,
    restore() {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previousObserver;
      HTMLCanvasElement.prototype.getContext = previousContext;
    },
  };
  return { contexts };
}

export function uninstallDom(): void {
  installed?.restore();
  installed = null;
}

export interface Mounted {
  host: HTMLElement;
  store: WaveStore;
  frames: ReturnType<typeof fakeFrames>;
  contexts: Map<Element, RecordingContext>;
  props: WaveDocumentProps;
  rerender(props: Partial<WaveDocumentProps>): Promise<void>;
  unmount(): Promise<void>;
}

export async function until(predicate: () => boolean, limitMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > limitMs) throw new Error("until: the condition did not hold in time");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}

/** Mounts a wave document on the inline engine with hand-driven frames and waits for the rows (or `wait: false` for a state). */
export async function mountDocument(props: WaveDocumentProps, options: { sizes?: Sizes; wait?: boolean | (() => boolean) } = {}): Promise<Mounted> {
  const { contexts } = installDom(options.sizes ?? WIDE);
  const frames = fakeFrames();
  const store = createWaveStore("digital");
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  let current: WaveDocumentProps = { ...props, env: { engine: { inline: true }, frame: frames.env, store, ...(props.env ?? {}) } };
  const render = (next: WaveDocumentProps): ReactElement => <WaveDocument {...next} />;
  await act(async () => { root.render(render(current)); });
  const wait = options.wait ?? true;
  if (wait === true) await until(() => host.querySelector('[role="slider"]') !== null);
  else if (typeof wait === "function") await until(wait);
  await act(async () => { frames.flush(); });
  return {
    host, store, frames, contexts, props: current,
    async rerender(next) { current = { ...current, ...next, env: current.env }; await act(async () => { root.render(render(current)); }); },
    async unmount() { await act(async () => root.unmount()); host.remove(); uninstallDom(); },
  };
}

export async function press(target: Element, key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

export async function click(target: Element, init: MouseEventInit = {}): Promise<void> {
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })); });
}

/** A pointer event (jsdom has no `PointerEvent`: a mouse event of that type reaches React's pointer handlers). */
export async function pointer(target: Element, type: "pointerdown" | "pointermove" | "pointerup" | "pointerleave", init: MouseEventInit = {}): Promise<void> {
  await act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: type !== "pointerleave", cancelable: true, button: 0, ...init })); });
}

export const texts = (host: ParentNode, selector: string): string[] => [...host.querySelectorAll(selector)].map((element) => element.textContent ?? "");
