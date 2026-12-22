import { expect, it } from "vitest";
import { usable } from "./TerminalPanel";

const host = (box: { offsetParent?: object | null; clientWidth: number; clientHeight: number }) => ({ offsetParent: {}, ...box }) as unknown as HTMLElement;

it("a terminal host is fitted only when it can hold a usable grid (a squeezed or hidden one garbles the prompt)", () => {
  expect(usable(null)).toBe(false);
  expect(usable(host({ clientWidth: 640, clientHeight: 240 }))).toBe(true);
  expect(usable(host({ clientWidth: 120, clientHeight: 48 }))).toBe(true);
  expect(usable(host({ clientWidth: 119, clientHeight: 240 }))).toBe(false);
  expect(usable(host({ clientWidth: 640, clientHeight: 47 }))).toBe(false);
  expect(usable(host({ clientWidth: 0, clientHeight: 0 }))).toBe(false); // collapsed to a rail
  expect(usable(host({ offsetParent: null, clientWidth: 640, clientHeight: 240 }))).toBe(false); // hidden
});
