/** The size of the screen that a native tool draws on, in real pixels. */
export interface NativeSize { width: number; height: number }

/** The service refuses a screen outside of these limits (`ToolLaunchRequest`). */
const LEAST: NativeSize = { width: 1024, height: 640 }, MOST: NativeSize = { width: 3840, height: 2160 };
/** The native document when it is open, else the documents: one of them is where the tool will appear. */
const PLACES = [".embedded-tool", '.tile-content[data-region="centre"]'];
const even = (value: number, least: number, most: number) => Math.min(most, Math.max(least, 2 * Math.round(value / 2)));

/**
 * As large as the place the tool opens in, so that its menus are not shrunk. A place below the least size gets a larger screen of
 * the same shape. Undefined while no document is drawn: the service then takes its own size.
 */
export function nativeSize(page: ParentNode | undefined = globalThis.document, ratio: number = globalThis.devicePixelRatio || 1): NativeSize | undefined {
  for (const place of page ? PLACES : []) {
    const [largest] = [...page!.querySelectorAll(place)].map(({ clientWidth: width, clientHeight: height }) => ({ width, height }))
      .filter(({ width, height }) => width > 0 && height > 0).sort((a, b) => b.width * b.height - a.width * a.height);
    if (!largest) continue;
    const width = largest.width * ratio, height = largest.height * ratio;
    const scale = Math.max(1, LEAST.width / width, LEAST.height / height) * Math.min(1, MOST.width / width, MOST.height / height);
    return { width: even(width * scale, LEAST.width, MOST.width), height: even(height * scale, LEAST.height, MOST.height) };
  }
  return undefined;
}
