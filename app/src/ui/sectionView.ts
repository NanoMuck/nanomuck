const HELD_MS = 3000;
/**
 * Puts the head of a section at the top of its scrolling box (`block`: another place, for one field), and holds it there while the parts above it still grow (a list that loads,
 * a note that comes). It ends with the first thing the person does, or after three seconds. At once and not gliding: a glide stops
 * where the section was when it began. Returns what ends it.
 */
export function holdInView(section: HTMLElement, block: ScrollLogicalPosition = "start"): () => void {
  const show = () => section.scrollIntoView?.({ block });
  show();
  const frame = window.requestAnimationFrame(show);
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(show);
  for (let around = section.parentElement; around && around.getAttribute("role") !== "dialog" && around !== document.body; around = around.parentElement) observer?.observe(around);
  const acts = ["pointerdown", "wheel", "keydown"] as const;
  const end = () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); observer?.disconnect(); for (const act of acts) window.removeEventListener(act, end, true); };
  const timer = window.setTimeout(end, HELD_MS);
  for (const act of acts) window.addEventListener(act, end, true);
  return end;
}
