// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FileGone } from "./FileGone";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it("offers both ways and nothing else", async () => {
  const host = document.createElement("div"), root = createRoot(host), save = vi.fn(), close = vi.fn();
  await act(async () => root.render(<FileGone path="rtl/counter.v" onSave={save} onClose={close} />));
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("rtl/counter.v was deleted or moved outside NanoMuck.");
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.map(button => button.textContent)).toEqual(["Save it again", "Close it"]);
  buttons[0]!.click(); expect([save, close].map(call => call.mock.calls.length)).toEqual([1, 0]);
  buttons[1]!.click(); expect([save, close].map(call => call.mock.calls.length)).toEqual([1, 1]);
  await act(async () => root.unmount());
});

it("a file that has another name now is offered under that name, before a second copy is made", async () => {
  const host = document.createElement("div"), root = createRoot(host), save = vi.fn(), go = vi.fn();
  await act(async () => root.render(<FileGone path="rtl/counter.v" now="rtl/other.v" onGo={go} onSave={save} onClose={() => undefined} />));
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("rtl/counter.v is called rtl/other.v now: the project has a file with the same text.");
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.map(button => button.textContent)).toEqual(["Go on in rtl/other.v", "Save it again as rtl/counter.v", "Close it"]);
  buttons[0]!.click(); expect([go, save].map(call => call.mock.calls.length)).toEqual([1, 0]);
  await act(async () => root.unmount());
});
