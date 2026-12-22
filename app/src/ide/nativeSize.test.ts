// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { nativeSize } from "./nativeSize";

afterEach(() => { document.body.innerHTML = ""; });
function place(html: string, ...sizes: [number, number][]) {
  document.body.innerHTML = html;
  [...document.body.querySelectorAll("[data-size]")].forEach((element, index) => {
    Object.defineProperty(element, "clientWidth", { value: sizes[index]![0] });
    Object.defineProperty(element, "clientHeight", { value: sizes[index]![1] });
  });
}
const documentOf = (region: string) => `<div data-size class="tile-content" data-region="${region}"></div>`;

it("is as large as the place of the documents, in real pixels", () => {
  place(documentOf("left") + documentOf("centre") + documentOf("centre"), [2000, 1500], [0, 0], [1201, 701]);
  expect(nativeSize(document, 1)).toEqual({ width: 1202, height: 702 });
  expect(nativeSize(document, 1.5)).toEqual({ width: 1802, height: 1052 });
});

it("takes the open native document first", () => {
  place(`${documentOf("centre")}<div data-size class="embedded-tool"></div>`, [1600, 1000], [1300, 800]);
  expect(nativeSize(document, 1)).toEqual({ width: 1300, height: 800 });
});

it("keeps the shape of a small and of a very large place, within the limits", () => {
  place(documentOf("centre"), [600, 500]);
  expect(nativeSize(document, 1)).toEqual({ width: 1024, height: 854 });
  place(documentOf("centre"), [2560, 1300]);
  expect(nativeSize(document, 2)).toEqual({ width: 3840, height: 1950 });
  place(documentOf("centre"), [4000, 100]);
  const wide = nativeSize(document, 1)!;
  expect(wide.width).toBeLessThanOrEqual(3840); expect(wide.height).toBeGreaterThanOrEqual(640);
});

it("leaves the size to the service while no document is drawn", () => {
  place(documentOf("centre"), [0, 0]);
  expect(nativeSize(document, 1)).toBeUndefined();
});
