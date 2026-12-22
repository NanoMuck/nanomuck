// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tooltip } from "./Tooltip";
import { advance, hover, mount } from "./testing";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const tip = () => document.querySelector(".ui-tip");
const send = (target: EventTarget, type: string) => act(async () => { target.dispatchEvent(new Event(type)); });

it("goes when its element is scrolled away or the window changes size, and stays when the element did not move", async () => {
  const { host } = await mount(<><div id="pane"><Tooltip text="Zoom in"><button>+</button></Tooltip></div><div id="console">log</div></>);
  const button = host.querySelector("button")!;
  let top = 100;
  button.getBoundingClientRect = () => new DOMRect(40, top, 24, 24);
  const show = async () => { await hover(button); await advance(500); expect(tip()?.textContent).toBe("Zoom in"); };
  await show();
  await send(host.querySelector("#console")!, "scroll"); // a console that keeps streaming
  await send(host.querySelector("#pane")!, "scroll"); // the scroll that brought the button into view, heard late
  expect(tip()).not.toBeNull();
  top = 60;
  await send(host.querySelector("#pane")!, "scroll");
  expect(tip()).toBeNull();
  await show();
  await send(window, "resize");
  expect(tip()).toBeNull();
});
