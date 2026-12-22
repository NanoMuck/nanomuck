// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { watchWheelZoom } from "./wheelZoom";

let steps: number[] = [], stop = () => {};
const start = () => { steps = []; stop = watchWheelZoom(window, direction => { steps.push(direction); }); };
afterEach(() => { stop(); document.body.replaceChildren(); });

function turn(on: Element, deltaY: number, at: number, more: WheelEventInit = {}) {
  const event = new WheelEvent("wheel", { deltaY, ctrlKey: true, bubbles: true, cancelable: true, ...more });
  Object.defineProperty(event, "timeStamp", { value: at });
  on.dispatchEvent(event);
  return event;
}

it("one notch is one step, away from you is larger, also when the window is large already", () => {
  start();
  expect(turn(document.body, -100, 0).defaultPrevented).toBe(true);
  turn(document.body, 100, 500);
  turn(document.body, -66.7, 1000); // the same notch in a window at 150 %
  turn(document.body, 3, 1500, { deltaMode: 1 }); // a mouse that counts in lines
  expect(steps).toEqual([1, -1, 1, -1]);
});

it("a finger on a touchpad does not race", () => {
  start();
  for (let n = 0; n < 30; n += 1) turn(document.body, -10, n * 16);
  expect(steps).toEqual([1, 1, 1]);
  turn(document.body, -30, 5000); // a rest of long ago does not count
  expect(steps).toHaveLength(3);
});

it("without Ctrl the page scrolls, and over a picture with its own zoom only the picture gets the wheel", () => {
  start();
  const picture = document.createElement("div"), inside = document.createElement("canvas");
  picture.dataset.ownZoom = ""; picture.append(inside); document.body.append(picture);
  let seen = 0; inside.addEventListener("wheel", () => { seen += 1; });
  expect(turn(document.body, -100, 0, { ctrlKey: false }).defaultPrevented).toBe(false);
  expect(turn(inside, -100, 500).defaultPrevented).toBe(false);
  expect([steps, seen]).toEqual([[], 1]);
});

it("every file that listens to the wheel itself carries the mark", () => {
  const files = import.meta.glob<string>("../**/*.{ts,tsx}", { eager: true, query: "?raw", import: "default" });
  const own = Object.entries(files).filter(([name, text]) => !/\.test\.|__tests__|wheelZoom/.test(name) && /addEventListener\("wheel"/.test(text));
  expect(own.length).toBeGreaterThan(3);
  expect(own.filter(([, text]) => !text.includes("data-own-zoom")).map(([name]) => name)).toEqual([]);
});
