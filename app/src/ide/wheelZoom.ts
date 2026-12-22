/** Ctrl and the mouse wheel change the size of the whole window. A picture that has a wheel of its own carries the mark `data-own-zoom` and keeps it. */
const NOTCH = 40, TOUCH_STEP = 100, FORGET_MS = 300, PAUSE_MS = 60;

/** `step(1)` is larger, `step(-1)` smaller. Returns the end of the watch. */
export function watchWheelZoom(target: Window, step: (direction: 1 | -1) => void): () => void {
  let sum = 0, last = -Infinity, stepped = -Infinity;
  const turn = (event: WheelEvent) => {
    if (!event.ctrlKey || (event.target as Element | null)?.closest?.("[data-own-zoom]")) return;
    // Before the text editor or a list under the pointer moves at the same time.
    event.preventDefault(); event.stopPropagation();
    const now = event.timeStamp, delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1);
    if (now - last > FORGET_MS || Math.sign(delta) !== Math.sign(sum)) sum = 0;
    last = now; sum += delta;
    // One notch of a wheel is one step, whatever the size of the window makes of its number; a finger on a touchpad sends many small ones, and they add up.
    if (Math.abs(delta) < NOTCH && Math.abs(sum) < TOUCH_STEP) return;
    sum = 0;
    if (now - stepped < PAUSE_MS) return;
    stepped = now; step(delta < 0 ? 1 : -1);
  };
  target.addEventListener("wheel", turn, { capture: true, passive: false });
  return () => target.removeEventListener("wheel", turn, { capture: true });
}
