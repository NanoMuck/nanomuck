import { describe, expect, it } from "vitest";
import {
  CLICK_SLOP_PX, FIT_MARGIN, HISTORY_LIMIT, LINE_PX, MAX_SPAN_FACTOR, PAGE_PX, PAN_MARGIN, PINCH_GAIN, backView, centreOn, clampRange, emptyHistory,
  ensureVisible, fit, forwardView, limitsFor, looksLikePinch, panByFraction, panByPixels, panToEdge, pushView, regionRange, spanFactor, spanOf, timeToX,
  wheelDeltaPx, wheelPanPixels, wheelSpanFactor, xToTime, zoomAboutCursor, zoomAt, zoomAtTime, zoomToCursors, type TimeRange, type ViewBounds,
} from "../view/viewport";
import { mulberry32 } from "./support";

// W3a-A4: zoom at the pointer moves the time under it at most 0.5 px; ten wheel events of deltaY 10 equal one of 100 within
// 0.5 px; deltaMode lines and pages; the +-300 clamp; zoom out then in returns within 1 tick; clamps; history of 50.

const BOUNDS: ViewBounds = { start: 0, end: 120000 };
const WIDTH = 1000;
const px = (range: TimeRange, t: number) => timeToX(range, WIDTH, t);

function within(range: TimeRange): boolean {
  const limits = limitsFor(BOUNDS, WIDTH);
  return range.from >= limits.lo - 1e-6 && range.to <= limits.hi + 1e-6;
}

describe("W3a-A4 zoom at the pointer", () => {
  it("W3a-A4: the time under the pointer moves by at most 0.5 px for zooms in and out (500 random cases)", () => {
    const random = mulberry32(7);
    let checked = 0;
    for (let n = 0; n < 500; n++) {
      const span = 100 + random() * 30000;
      const from = random() * (BOUNDS.end - span);
      const range = { from, to: from + span };
      const anchorPx = random() * WIDTH;
      const factor = 0.4 + random() * 1.4;
      const anchor = xToTime(range, WIDTH, anchorPx);
      const next = zoomAt(range, factor, anchorPx, WIDTH, BOUNDS);
      const limits = limitsFor(BOUNDS, WIDTH);
      const unshiftedFrom = anchor - (anchorPx / WIDTH) * spanOf(range) * factor;
      // A window the pan margin pushes back inside, or a span at its limit, is the limits' test, not this one.
      if (unshiftedFrom < limits.lo || unshiftedFrom + spanOf(range) * factor > limits.hi) continue;
      checked++;
      expect(Math.abs(px(next, anchor) - anchorPx), `case ${n}`).toBeLessThanOrEqual(0.5);
      expect(spanOf(next)).toBeCloseTo(spanOf(range) * factor, 6);
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("W3a-A4: ten wheel events of deltaY 10 equal one of 100 within 0.5 px, at any pointer position", () => {
    const random = mulberry32(11);
    for (let n = 0; n < 60; n++) {
      const range = { from: 20000 + random() * 20000, to: 60000 + random() * 20000 };
      const anchorPx = random() * WIDTH;
      let stream = range;
      for (let k = 0; k < 10; k++) stream = zoomAt(stream, wheelSpanFactor({ deltaY: 10, ctrlKey: true }), anchorPx, WIDTH, BOUNDS);
      const single = zoomAt(range, wheelSpanFactor({ deltaY: 100, ctrlKey: true }), anchorPx, WIDTH, BOUNDS);
      expect(Math.abs(px(single, stream.from) - 0), `case ${n}`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(px(single, stream.to) - WIDTH), `case ${n}`).toBeLessThanOrEqual(0.5);
      expect(spanOf(stream) / spanOf(range)).toBeCloseTo(1.25, 9);
      const opposite = zoomAt(range, wheelSpanFactor({ deltaY: -100 }), anchorPx, WIDTH, BOUNDS);
      expect(spanOf(opposite) / spanOf(range)).toBeCloseTo(0.8, 9);
    }
  });

  it("W3a-A4: a notch of 100 is x1.25 and the mapping is 1.25^(d / 100)", () => {
    expect(spanFactor(100)).toBeCloseTo(1.25, 12);
    expect(spanFactor(-100)).toBeCloseTo(0.8, 12);
    expect(spanFactor(50)).toBeCloseTo(Math.sqrt(1.25), 12);
    expect(spanFactor(0)).toBe(1);
    expect(spanFactor(Number.NaN)).toBe(1);
  });

  it("W3a-A4: deltaMode lines and pages are converted to px and then clamped", () => {
    expect(wheelDeltaPx({ deltaY: 3, deltaMode: 1 })).toBe(3 * LINE_PX);
    expect(wheelDeltaPx({ deltaY: 1, deltaMode: 2 })).toBe(PAGE_PX);
    expect(wheelDeltaPx({ deltaY: 1, deltaMode: 2 }, 500)).toBe(500);
    expect(wheelDeltaPx({ deltaY: 7, deltaMode: 0 })).toBe(7);
    expect(wheelSpanFactor({ deltaY: 3, deltaMode: 1 })).toBeCloseTo(Math.pow(1.25, (3 * LINE_PX) / 100), 12);
    expect(wheelSpanFactor({ deltaY: 1, deltaMode: 2 }, { pagePx: 200 })).toBeCloseTo(Math.pow(1.25, 2), 12);
    // One page is 800 px, far over the clamp.
    expect(wheelSpanFactor({ deltaY: 1, deltaMode: 2 })).toBeCloseTo(Math.pow(1.25, 3), 12);
  });

  it("W3a-A4: the factor of one event is clamped to +-300 px (1.25^3 and 1.25^-3)", () => {
    for (const deltaY of [300, 301, 1000, 1e9]) expect(wheelSpanFactor({ deltaY })).toBeCloseTo(Math.pow(1.25, 3), 12);
    for (const deltaY of [-300, -301, -1000, -1e9]) expect(wheelSpanFactor({ deltaY })).toBeCloseTo(Math.pow(1.25, -3), 12);
    expect(wheelSpanFactor({ deltaY: 299 })).toBeLessThan(Math.pow(1.25, 3));
  });

  it("W3a-A4: a pinch (ctrlKey, fractional deltaY) is multiplied by the pinch gain; a mouse notch and a whole-number stream are not", () => {
    expect(looksLikePinch({ ctrlKey: true, deltaY: -4.4999, deltaMode: 0 })).toBe(true);
    expect(looksLikePinch({ ctrlKey: true, deltaY: -100 })).toBe(false);
    expect(looksLikePinch({ ctrlKey: false, deltaY: -4.5 })).toBe(false);
    expect(looksLikePinch({ ctrlKey: true, deltaY: -4.5, deltaMode: 1 })).toBe(false);
    expect(wheelSpanFactor({ ctrlKey: true, deltaY: -4.5 })).toBeCloseTo(spanFactor(-4.5 * PINCH_GAIN), 12);
    expect(wheelSpanFactor({ ctrlKey: true, deltaY: -4.5 }, { pinch: false })).toBeCloseTo(spanFactor(-4.5), 12);
    expect(wheelSpanFactor({ ctrlKey: true, deltaY: 10 })).toBeCloseTo(spanFactor(10), 12);
  });

  it("W3a-A4: zoom out then in (and in then out) by the same factor returns the view within 1 tick", () => {
    const random = mulberry32(3);
    for (let n = 0; n < 200; n++) {
      const span = 500 + random() * 20000;
      const from = 2000 + random() * (BOUNDS.end - span - 4000);
      const range = { from, to: from + span };
      const anchorPx = random() * WIDTH;
      const factor = 1.05 + random() * 0.9;
      for (const [first, second] of [[factor, 1 / factor], [1 / factor, factor]] as const) {
        const back = zoomAt(zoomAt(range, first, anchorPx, WIDTH, BOUNDS), second, anchorPx, WIDTH, BOUNDS);
        expect(Math.abs(back.from - range.from), `case ${n}`).toBeLessThanOrEqual(1);
        expect(Math.abs(back.to - range.to), `case ${n}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("W3a-A4: zooming about a time, and the Zoom buttons about the cursor or the view centre", () => {
    const range = { from: 1000, to: 5000 };
    const a = zoomAtTime(range, 0.5, 2000, WIDTH, BOUNDS);
    expect(px(a, 2000)).toBeCloseTo(px(range, 2000), 6);
    const about = zoomAboutCursor(range, 0.5, 2000, WIDTH, BOUNDS);
    expect(about).toEqual(a);
    const centre = zoomAboutCursor(range, 0.5, 9000, WIDTH, BOUNDS);
    expect(centre.from + spanOf(centre) / 2).toBeCloseTo(3000, 6);
    expect(zoomAboutCursor(range, 0.5, null, WIDTH, BOUNDS)).toEqual(centre);
  });
});

describe("W3a-A4 limits", () => {
  it("W3a-A4: zoom in stops at 1 tick = 100 px and zoom out at 4 times the trace length", () => {
    const limits = limitsFor(BOUNDS, WIDTH);
    expect(limits.minSpan).toBe(WIDTH / 100);
    expect(limits.maxSpan).toBe(MAX_SPAN_FACTOR * 120000);
    let range = { from: 50000, to: 60000 };
    for (let k = 0; k < 60; k++) range = zoomAt(range, 0.5, 400, WIDTH, BOUNDS);
    expect(spanOf(range)).toBeCloseTo(10, 9);
    expect(WIDTH / spanOf(range)).toBeCloseTo(100, 9);
    for (let k = 0; k < 60; k++) range = zoomAt(range, 3, 400, WIDTH, BOUNDS);
    expect(spanOf(range)).toBeCloseTo(MAX_SPAN_FACTOR * 120000, 3);
    // A window wider than the trace plus its margins is centred on the trace.
    expect(range.from + spanOf(range) / 2).toBeCloseTo(60000, 3);
  });

  it("W3a-A4: the view stays inside the trace plus a 5 % margin when it is panned or zoomed at an edge", () => {
    const range = { from: 10000, to: 20000 };
    const left = panByPixels(range, 1e9, WIDTH, BOUNDS);
    expect(left.from).toBeCloseTo(-PAN_MARGIN * 120000, 6);
    expect(spanOf(left)).toBeCloseTo(10000, 9);
    const right = panByPixels(range, -1e9, WIDTH, BOUNDS);
    expect(right.to).toBeCloseTo(120000 * (1 + PAN_MARGIN), 6);
    expect(spanOf(right)).toBeCloseTo(10000, 9);
    const edgeZoom = zoomAt({ from: -6000, to: 4000 }, 3, 0, WIDTH, BOUNDS);
    expect(edgeZoom.from).toBeGreaterThanOrEqual(-6000 - 1e-9);
    expect(within(edgeZoom)).toBe(true);
  });

  it("W3a-A4: clampRange forces the span into the limits around the centre and the position into the extent", () => {
    const tiny = clampRange({ from: 5000, to: 5001 }, BOUNDS, WIDTH);
    expect(spanOf(tiny)).toBeCloseTo(10, 9);
    expect(tiny.from + spanOf(tiny) / 2).toBeCloseTo(5000.5, 9);
    expect(within(clampRange({ from: -1e9, to: -1e9 + 100 }, BOUNDS, WIDTH))).toBe(true);
    expect(within(clampRange({ from: 1e9, to: 1e9 + 100 }, BOUNDS, WIDTH))).toBe(true);
  });

  it("W3a-A4: a one-timestamp trace and a degenerate width still give a usable view", () => {
    const point: ViewBounds = { start: 0, end: 0 };
    const view = fit(point, 800);
    expect(spanOf(view)).toBeGreaterThan(0);
    expect(Number.isFinite(view.from) && Number.isFinite(view.to)).toBe(true);
    const range = { from: 0, to: 100 };
    expect(zoomAt(range, 2, 10, 0, BOUNDS)).toBe(range);
    expect(zoomAt(range, 0, 10, WIDTH, BOUNDS)).toBe(range);
    expect(zoomAt(range, Number.NaN, 10, WIDTH, BOUNDS)).toBe(range);
    expect(panByPixels(range, Number.NaN, WIDTH, BOUNDS)).toBe(range);
  });
});

describe("W3a-A4 pan, fit, region and cursors", () => {
  it("W3a-A4: a drag moves the content with the pointer: the time under the pointer at the start stays under it", () => {
    const range = { from: 20000, to: 30000 };
    const grabbed = xToTime(range, WIDTH, 400);
    const dragged = panByPixels(range, 150, WIDTH, BOUNDS);
    expect(px(dragged, grabbed)).toBeCloseTo(550, 6);
    expect(spanOf(dragged)).toBeCloseTo(10000, 9);
    expect(CLICK_SLOP_PX).toBe(4);
  });

  it("W3a-A4: Shift+wheel and a horizontal wheel pan by the larger delta; a positive delta shows later times", () => {
    expect(wheelPanPixels({ deltaY: 100 })).toBe(-100);
    expect(wheelPanPixels({ deltaX: 60, deltaY: 10 })).toBe(-60);
    expect(wheelPanPixels({ deltaX: -60, deltaY: 10 })).toBe(60);
    expect(wheelPanPixels({ deltaY: 2, deltaMode: 1 })).toBe(-2 * LINE_PX);
    const range = { from: 20000, to: 30000 };
    expect(panByPixels(range, wheelPanPixels({ deltaY: 100 }), WIDTH, BOUNDS).from).toBeGreaterThan(range.from);
  });

  it("W3a-A4: PageUp and PageDown move by 90 % of the window; Home and End show the ends at the current zoom", () => {
    const range = { from: 20000, to: 30000 };
    expect(panByFraction(range, 0.9, WIDTH, BOUNDS).from).toBeCloseTo(29000, 6);
    expect(panByFraction(range, -0.9, WIDTH, BOUNDS).from).toBeCloseTo(11000, 6);
    expect(panToEdge(range, "start", WIDTH, BOUNDS)).toEqual({ from: 0, to: 10000 });
    expect(panToEdge(range, "end", WIDTH, BOUNDS)).toEqual({ from: 110000, to: 120000 });
  });

  it("W3a-A4: Fit shows the whole trace with 2 % margins; Region shows exactly the box unless it is below the zoom limit", () => {
    const whole = fit(BOUNDS, WIDTH);
    expect(whole.from).toBeCloseTo(-FIT_MARGIN * 120000, 6);
    expect(whole.to).toBeCloseTo(120000 * (1 + FIT_MARGIN), 6);
    expect(regionRange(30000, 10000, WIDTH, BOUNDS)).toEqual({ from: 10000, to: 30000 });
    const narrow = regionRange(5000, 5002, WIDTH, BOUNDS);
    expect(spanOf(narrow)).toBeCloseTo(10, 9);
    expect(narrow.from + spanOf(narrow) / 2).toBeCloseTo(5001, 9);
  });

  it("W3a-A4: Z zooms to the span between the cursors, or to 10 % of the span around a single cursor", () => {
    const range = { from: 0, to: 40000 };
    const between = zoomToCursors(range, 10000, 20000, WIDTH, BOUNDS);
    expect(between.from).toBeCloseTo(10000 - 0.02 * 10000, 6);
    expect(between.to).toBeCloseTo(20000 + 0.02 * 10000, 6);
    expect(zoomToCursors(range, 20000, 10000, WIDTH, BOUNDS)).toEqual(between);
    const single = zoomToCursors(range, 15000, null, WIDTH, BOUNDS);
    expect(spanOf(single)).toBeCloseTo(4000, 6);
    expect(single.from + spanOf(single) / 2).toBeCloseTo(15000, 6);
    expect(zoomToCursors(range, null, 15000, WIDTH, BOUNDS)).toEqual(single);
    expect(zoomToCursors(range, 15000, 15000, WIDTH, BOUNDS)).toEqual(single);
    expect(zoomToCursors(range, null, null, WIDTH, BOUNDS)).toBe(range);
  });

  it("W3a-A4: stepping to a change keeps the cursor inside the view with a 10 % margin, and leaves a visible time alone", () => {
    const range = { from: 10000, to: 20000 };
    expect(ensureVisible(range, 15000, WIDTH, BOUNDS)).toBe(range);
    const right = ensureVisible(range, 19800, WIDTH, BOUNDS);
    expect(right.to - 19800).toBeCloseTo(1000, 6);
    expect(spanOf(right)).toBeCloseTo(10000, 9);
    const left = ensureVisible(range, 9000, WIDTH, BOUNDS);
    expect(9000 - left.from).toBeCloseTo(1000, 6);
    const far = ensureVisible(range, 90000, WIDTH, BOUNDS);
    expect(far.to - 90000).toBeCloseTo(1000, 6);
    const centred = centreOn(range, 60000, WIDTH, BOUNDS);
    expect(centred.from + spanOf(centred) / 2).toBeCloseTo(60000, 6);
  });
});

describe("W3a-A4 history", () => {
  const view = (i: number): TimeRange => ({ from: i, to: i + 10 });

  it("W3a-A4: the history holds 50 views: the 51st push drops the oldest, and Backspace walks back through all 50", () => {
    let history = emptyHistory();
    for (let i = 0; i < 60; i++) history = pushView(history, view(i));
    expect(history.past.length).toBe(HISTORY_LIMIT);
    expect(history.past[0]).toEqual(view(10));
    let current = view(100);
    const seen: number[] = [];
    for (;;) {
      const step = backView(history, current);
      if (!step) break;
      history = step.history;
      current = step.view;
      seen.push(current.from);
    }
    expect(seen.length).toBe(50);
    expect(seen[0]).toBe(59);
    expect(seen[49]).toBe(10);
    expect(history.future.length).toBe(50);
  });

  it("W3a-A4: Shift+Backspace walks forward again, and a new view after going back drops the redo stack", () => {
    let history = emptyHistory();
    history = pushView(history, view(1));
    history = pushView(history, view(2));
    const back = backView(history, view(3))!;
    expect(back.view).toEqual(view(2));
    const forward = forwardView(back.history, back.view)!;
    expect(forward.view).toEqual(view(3));
    expect(forwardView(forward.history, forward.view)).toBeNull();
    const again = backView(forward.history, forward.view)!;
    const branched = pushView(again.history, view(9));
    expect(branched.future).toEqual([]);
    expect(backView(emptyHistory(), view(0))).toBeNull();
    expect(forwardView(emptyHistory(), view(0))).toBeNull();
  });

  it("W3a-A4: pushing the view that is already on top does not grow the history", () => {
    let history = pushView(emptyHistory(), view(5));
    history = pushView(history, view(5));
    expect(history.past.length).toBe(1);
  });

  it("W3a-A4: a smaller limit is honoured", () => {
    let history = emptyHistory();
    for (let i = 0; i < 10; i++) history = pushView(history, view(i), 3);
    expect(history.past.map((v) => v.from)).toEqual([7, 8, 9]);
  });
});
