export interface Point { x: number; y: number }
/** The part of the sheet that is shown, as the viewBox of the drawing. */
export interface View { x: number; y: number; w: number; h: number }
export interface Line { a: Point; b: Point }
export const GRID = 10;
const PAGE: View = { x: 0, y: -220, w: 760, h: 560 };

/** Whether a wire goes through the square of 80 around a place. */
function crosses({ a, b }: Line, at: Point): boolean {
  let from = 0, to = 1;
  for (const [start, length, low] of [[a.x, b.x - a.x, at.x - 40], [a.y, b.y - a.y, at.y - 40]]) {
    if (!length) { if (start < low || start > low + 80) return false; continue; }
    const one = (low - start) / length, two = (low + 80 - start) / length;
    from = Math.max(from, Math.min(one, two)); to = Math.min(to, Math.max(one, two));
  }
  return from <= to;
}

/** A place on the grid for one more part: row by row in the shown part of the sheet, left of the panel with the values, else below it.
 *  Two parts never stand 60 above each other, because their pins would meet there and be connected; the same for a wire. */
export function freePlace(parts: readonly Point[], wires: readonly Line[], view: View): Point {
  const onGrid = (value: number) => Math.ceil(value / GRID) * GRID;
  const left = onGrid(view.x + 80), top = onGrid(view.y + 80), right = Math.max(left, view.x + view.w * 0.7);
  for (let row = 0; row < 400; row += 1) for (let x = left; x <= right; x += 2 * GRID) {
    const place = { x, y: top + row * 2 * GRID };
    if (parts.every((part) => Math.abs(part.x - x) >= 100 || Math.abs(part.y - place.y) >= 80) && !wires.some((wire) => crosses(wire, place))) return place;
  }
  return { x: left, y: onGrid([...parts, ...wires.flatMap(({ a, b }) => [a, b])].reduce((low, point) => Math.max(low, point.y), top) + 100) };
}

/** The whole sheet: the usual page, larger when something stands outside of it. When all of it stands elsewhere, only that. */
export function sheetView(points: readonly Point[]): View {
  if (!points.length) return PAGE;
  const near = points.some(({ x, y }) => x >= PAGE.x && x <= PAGE.x + PAGE.w && y >= PAGE.y && y <= PAGE.y + PAGE.h);
  const edges = (values: number[], low: number, size: number) => {
    let from = Infinity, to = -Infinity;
    for (const value of values) { from = Math.min(from, value - 60); to = Math.max(to, value + 60); }
    if (near) { from = Math.min(from, low); to = Math.max(to, low + size); }
    const more = Math.max(0, size - (to - from)) / 2;
    return [from - more, to - from + 2 * more];
  };
  const [x, w] = edges(points.map((point) => point.x), PAGE.x, PAGE.w), [y, h] = edges(points.map((point) => point.y), PAGE.y, PAGE.h);
  return { x, y, w, h };
}

/** The view `factor` times as wide and high; the place `at` stays where it is on the screen. */
export const zoomView = (view: View, factor: number, at: Point): View =>
  ({ x: at.x - (at.x - view.x) * factor, y: at.y - (at.y - view.y) * factor, w: view.w * factor, h: view.h * factor });

const same = (one: Point, two: Point) => one.x === two.x && one.y === two.y;
/** Whether a point lies on a wire, its two ends included. */
const lies = (at: Point, { a, b }: Line) => (b.x - a.x) * (at.y - a.y) === (b.y - a.y) * (at.x - a.x)
  && at.x >= Math.min(a.x, b.x) && at.x <= Math.max(a.x, b.x) && at.y >= Math.min(a.y, b.y) && at.y <= Math.max(a.y, b.y);
const between = (at: Point, wire: Line) => lies(at, wire) && !same(at, wire.a) && !same(at, wire.b);

/** The wires after a part with these pins has moved by `by`. What was connected stays connected: the wire ends at a pin come along, but where
 *  that would tear them off something else (the pin of another part, a wire that goes on there) they stay, and `more` leads to the pin. */
export function followPins<W extends Line>(wires: readonly W[], pins: readonly Point[], others: readonly Point[], by: Point): { wires: W[]; more: Line[] } {
  const next = wires.map((wire) => ({ ...wire })), more: Line[] = [], points = [...others, ...pins, ...wires.flatMap(({ a, b }) => [a, b])];
  for (const pin of pins) {
    const to = { x: pin.x + by.x, y: pin.y + by.y };
    const stay = others.some((point) => same(point, pin)) || wires.some((wire) => between(pin, wire) || (same(wire.a, pin) || same(wire.b, pin)) && points.some((point) => between(point, wire)));
    if (!stay) { wires.forEach(({ a, b }, index) => { if (same(a, pin)) next[index].a = to; if (same(b, pin)) next[index].b = to; }); continue; }
    const dot = wires.findIndex(({ a, b }) => same(a, pin) && same(b, pin)); // a wire that an earlier move has left without a length
    if (dot < 0) more.push({ a: pin, b: to }); else next[dot].b = to;
  }
  return { wires: next, more };
}

/** Which net each pin and then each wire belongs to, as the number of the first one in it. Wires meet at their ends, and a pin or an end lies
 *  anywhere on a wire; two wires that only cross are not connected. Pins with the same net name need no wire. */
export function nets(pins: readonly (Point & { net?: string })[], wires: readonly Line[]): number[] {
  const first = [...pins, ...wires].map((_, index) => index), named = new Map<string, number>();
  const root = (index: number) => { while (first[index] !== index) index = first[index]; return index; };
  const join = (one: number, two: number) => { const [a, b] = [root(one), root(two)]; first[Math.max(a, b)] = Math.min(a, b); };
  pins.forEach((pin, index) => {
    if (pin.net) { if (named.has(pin.net)) join(index, named.get(pin.net)!); else named.set(pin.net, index); }
    for (let other = 0; other < index; other += 1) if (same(pin, pins[other])) join(index, other);
    wires.forEach((wire, other) => { if (lies(pin, wire)) join(index, pins.length + other); });
  });
  wires.forEach(({ a, b }, index) => wires.forEach((wire, other) => { if (index !== other && (lies(a, wire) || lies(b, wire))) join(pins.length + index, pins.length + other); }));
  return first.map((_, index) => root(index));
}

/** The nets of `before` that are one net in `after`, side by side. */
export function joined(before: readonly number[], after: readonly number[]): number[][] {
  const groups = new Map<number, Set<number>>();
  before.slice(0, after.length).forEach((net, index) => groups.set(after[index], (groups.get(after[index]) ?? new Set()).add(net)));
  return [...groups.values()].filter((group) => group.size > 1).map((group) => [...group]);
}
