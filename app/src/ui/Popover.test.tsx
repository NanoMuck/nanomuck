// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { POPOVER_MAX_WORDS, Popover } from "./Popover";
import { click, mount, nameOf, press } from "./testing";

beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

const popup = () => document.querySelector<HTMLElement>('[role="dialog"]');
const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(" ");

it("is closed with aria-expanded false and aria-controls; a click opens it and moves focus into it", async () => {
  const { host } = await mount(<Popover label="About clock period">The time between two rising edges.</Popover>);
  const trigger = host.querySelector("button")!;
  expect(nameOf(trigger)).toBe("About clock period");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  expect(popup()).toBeNull();
  await click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const open = popup()!;
  expect(open.id).toBe(trigger.getAttribute("aria-controls"));
  expect(nameOf(open)).toBe("About clock period");
  expect(open.textContent).toContain("rising edges");
  expect(document.activeElement).toBe(open);
});

it("opens with Enter and with Space from the keyboard, and a second press closes it", async () => {
  const { host } = await mount(<Popover label="About utilisation">How full the core is.</Popover>);
  const trigger = host.querySelector("button")!;
  trigger.focus();
  await press(trigger, "Enter");
  expect(popup()).not.toBeNull();
  trigger.focus();
  await press(trigger, " ");
  expect(popup()).toBeNull();
  await press(trigger, " ");
  expect(popup()).not.toBeNull();
});

it("Escape closes it, returns focus to the button and does not reach the parent", async () => {
  const parentKey = vi.fn();
  const { host } = await mount(<div onKeyDown={parentKey}><Popover label="About clock period">Short.</Popover></div>);
  const trigger = host.querySelector("button")!;
  await click(trigger);
  expect(document.activeElement).toBe(popup());
  await press(popup()!, "Escape");
  expect(popup()).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  expect(parentKey).not.toHaveBeenCalled(); // a dialog around it must not close on the same key
});

it("Escape on the trigger closes an open popover too", async () => {
  const { host } = await mount(<Popover label="About clock period">Short.</Popover>);
  const trigger = host.querySelector("button")!;
  await click(trigger);
  trigger.focus();
  await press(trigger, "Escape");
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("a press outside closes it and leaves focus where the user clicked", async () => {
  const { host } = await mount(<><Popover label="About clock period">Short.</Popover><button id="elsewhere">Elsewhere</button></>);
  await click(host.querySelector("button")!);
  expect(popup()).not.toBeNull();
  const elsewhere = host.querySelector<HTMLElement>("#elsewhere")!;
  await click(elsewhere);
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(elsewhere);
});

it("Read more is a button, never a link out: it closes the popover, focus is on the trigger, then the page is asked for", async () => {
  const focused: (Element | null)[] = [];
  const onDocs = vi.fn(() => { focused.push(document.activeElement); });
  const { host } = await mount(<Popover label="About clock period" onDocs={onDocs}>Short.</Popover>);
  const trigger = host.querySelector("button")!;
  await click(trigger);
  expect(popup()!.querySelector("a")).toBeNull();
  const more = popup()!.querySelector("button")!;
  expect(more.textContent).toBe("Read more");
  await press(more, "Enter");
  expect(onDocs).toHaveBeenCalledTimes(1);
  expect(focused).toEqual([trigger]); // so a dialog that opens for the page returns focus to the (i)
  expect(popup()).toBeNull();
});

it("Tab leaves it: through Read more first, then it closes and focus lands on the trigger", async () => {
  const { host } = await mount(<Popover label="About clock period" onDocs={() => undefined}>Short.</Popover>);
  const trigger = host.querySelector("button")!;
  await click(trigger);
  const more = popup()!.querySelector("button")!;
  expect(await press(popup()!, "Tab")).toBe(false); // the browser moves to Read more; the popover stays
  expect(popup()).not.toBeNull();
  more.focus();
  expect(await press(more, "Tab")).toBe(false); // last control: closes, and the browser continues from the trigger
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(trigger);
  await click(trigger);
  expect(await press(popup()!, "Tab", { shiftKey: true })).toBe(true); // back from the top: stays on the trigger
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("warns in development when the explanation is longer than 40 words, and not at 40", async () => {
  const warn = vi.mocked(console.warn);
  await mount(<Popover label="About a">{words(POPOVER_MAX_WORDS)}</Popover>);
  expect(warn).not.toHaveBeenCalled();
  await mount(<Popover label="About b">{words(POPOVER_MAX_WORDS + 1)}</Popover>);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![0])).toContain("41 words");
});

it("counts the words of a rich explanation when it opens", async () => {
  const warn = vi.mocked(console.warn);
  const { host } = await mount(<Popover label="About rich"><p>{words(30)}</p>{" "}<p>{words(15)}</p></Popover>);
  expect(warn).not.toHaveBeenCalled();
  await click(host.querySelector("button")!);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]![0])).toContain("45 words");
});

it("a custom trigger keeps its own visible name", async () => {
  const { host } = await mount(<Popover label="Panel help" trigger="Help">Short.</Popover>);
  const trigger = host.querySelector("button")!;
  expect(nameOf(trigger)).toBe("Help");
  await click(trigger);
  expect(nameOf(popup()!)).toBe("Panel help");
});

it("closes when something that moves the trigger scrolls, not when unrelated content does (a console that keeps streaming)", async () => {
  const { host } = await mount(<><div id="pane"><Popover label="About clock period">Short.</Popover></div><div id="console">log</div></>);
  await click(host.querySelector("button")!);
  expect(popup()).not.toBeNull();
  await act(async () => { host.querySelector("#console")!.dispatchEvent(new Event("scroll")); });
  expect(popup()).not.toBeNull();
  await act(async () => { host.querySelector("#pane")!.dispatchEvent(new Event("scroll")); });
  expect(popup()).toBeNull();
  await click(host.querySelector("button")!);
  await act(async () => { window.dispatchEvent(new Event("resize")); });
  expect(popup()).toBeNull();
});

it("closed by a scroll or a new window size, it gives the focus back to its (i) and does not scroll to it", async () => {
  const { host } = await mount(<div id="pane"><Popover label="About clock period" onDocs={() => undefined}>Short.</Popover></div>);
  const trigger = host.querySelector("button")!;
  for (const [target, type] of [[host.querySelector("#pane")!, "scroll"], [window, "resize"]] as const) {
    await click(trigger);
    popup()!.querySelector<HTMLElement>(".ui-pop-docs")!.focus(); // anywhere inside the box
    const focus = vi.spyOn(trigger, "focus");
    await act(async () => { target.dispatchEvent(new Event(type)); });
    expect(popup(), type).toBeNull();
    expect(document.activeElement, type).toBe(trigger);
    expect(focus.mock.calls, type).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
  }
});

it("in a dialog that is scrolled the focus stays in the dialog, on the (i), so the next Escape is meant for the dialog", async () => {
  const onClose = vi.fn();
  await mount(<Modal open title="Project settings" onClose={onClose}><Popover label="About clock period">Short.</Popover></Modal>);
  const dialog = document.querySelector<HTMLElement>(".ui-modal")!;
  const trigger = dialog.querySelector<HTMLElement>(".ui-info")!;
  await click(trigger);
  await act(async () => { dialog.querySelector(".ui-modal-body")!.dispatchEvent(new Event("scroll")); });
  expect(document.querySelector(".ui-pop")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(onClose).not.toHaveBeenCalled();
  await press(document.activeElement!, "Escape");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("closed by a scroll while the focus is somewhere else, it leaves the focus there", async () => {
  const { host } = await mount(<div id="pane"><Popover label="About clock period" defaultOpen>Short.</Popover><input /></div>);
  const field = host.querySelector("input")!;
  field.focus();
  await act(async () => { host.querySelector("#pane")!.dispatchEvent(new Event("scroll")); });
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(field);
});

it("stays open when its own text scrolls", async () => {
  const { host } = await mount(<div id="pane"><Popover label="Layers" trigger="Layers" panel>A long list.</Popover></div>);
  await click(host.querySelector("button")!);
  for (const inside of [popup()!, popup()!.querySelector(".ui-pop-body")!]) await act(async () => { inside.dispatchEvent(new Event("scroll")); });
  expect(popup()).not.toBeNull();
  expect(document.activeElement).toBe(popup());
});
