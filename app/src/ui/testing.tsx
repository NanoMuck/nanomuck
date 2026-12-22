// Test support for the kit (imported by the *.test.tsx files only; not part of the barrel and never bundled).
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, vi } from "vitest";
import { focusableIn } from "./util";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: Array<{ root: Root; host: HTMLElement }> = [];
afterEach(async () => {
  for (const { root, host } of mounted.splice(0).reverse()) { await act(async () => root.unmount()); host.remove(); }
  document.body.innerHTML = "";
});

/** Render into the document (so focus, portals and ids behave) and unmount after the test. */
export async function mount(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  mounted.push({ root, host });
  return { host, rerender: (next: ReactNode) => act(async () => root.render(next)) };
}

const pointer = (type: string, init: MouseEventInit = {}): Event => typeof PointerEvent === "function"
  ? new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", ...init })
  : new MouseEvent(type, { bubbles: true, cancelable: true, ...init });

/** A mouse click as a browser delivers it: down (focusing a focusable target), up, click. */
export async function click(target: Element) {
  await act(async () => {
    if (target instanceof HTMLElement) target.focus();
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) target.dispatchEvent(pointer(type));
  });
}

export async function hover(target: Element) {
  await act(async () => { target.dispatchEvent(pointer("pointerover")); target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
}

export async function unhover(target: Element) {
  await act(async () => { target.dispatchEvent(pointer("pointerout")); target.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
}

/**
 * A key press on `target`. Enter and Space activate a button the way a browser does (jsdom does not do it).
 * Returns whether a handler called preventDefault on the keydown.
 */
export async function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  let prevented = false;
  await act(async () => {
    const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(down);
    prevented = down.defaultPrevented;
    target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, ...init }));
    if (!prevented && (key === "Enter" || key === " ") && target instanceof HTMLButtonElement) target.click();
  });
  return prevented;
}

/** Replace the value of an input the way typing does, so React sees an input event. */
export async function typeText(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
  await act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Move fake timers forward inside act (use with vi.useFakeTimers). */
export const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const textOf = (node: Node): string => node.nodeType === Node.TEXT_NODE
  ? node.textContent ?? ""
  : node instanceof Element && node.getAttribute("aria-hidden") === "true" ? "" : [...node.childNodes].map(textOf).join("");

/**
 * The accessible name of an element, simplified from the accname rules: aria-labelledby, aria-label, the label of a
 * form control, the content (without aria-hidden parts), the title attribute.
 */
export function nameOf(element: Element): string {
  const by = element.getAttribute("aria-labelledby");
  if (by) return by.split(/\s+/).map(id => document.getElementById(id)).filter((node): node is HTMLElement => node !== null).map(textOf).join(" ").trim();
  const label = element.getAttribute("aria-label")?.trim();
  if (label) return label;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName) && element.id) {
    const owner = [...document.querySelectorAll("label")].find(candidate => candidate.htmlFor === element.id);
    if (owner) return textOf(owner).trim();
  }
  return textOf(element).trim() || element.getAttribute("title")?.trim() || "";
}

/** The text of the element an aria-describedby (or similar) attribute points at. */
export const describedBy = (element: Element, attribute = "aria-describedby"): string[] =>
  (element.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent ?? "");

/** What a reader can reach in a component: its own text plus the text of every (i) opened in turn (each is closed again). */
export async function textWithInfo(host: Element | null | undefined): Promise<string> {
  if (!host) return "";
  let text = host.textContent ?? "";
  for (const button of Array.from(host.querySelectorAll<HTMLButtonElement>("button.ui-info"))) {
    await act(async () => { button.click(); });
    text += ` ${document.querySelector(".ui-pop-body")?.textContent ?? ""}`;
    await act(async () => { button.click(); });
  }
  return text.trim();
}

/** Mount `render` behind an opener button, click the opener and return the open dialog (the top ui/Modal). */
export async function openFromButton(render: (close: () => void) => ReactNode) {
  function Harness() {
    const [open, setOpen] = useState(false);
    return <><button id="dialog-opener" onClick={() => setOpen(true)}>Open it</button>{open && render(() => setOpen(false))}</>;
  }
  const { host } = await mount(<Harness />);
  const opener = host.querySelector<HTMLElement>("#dialog-opener")!;
  await click(opener);
  await act(async () => { await Promise.resolve(); });
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"].ui-modal')].at(-1)!;
  return { host, opener, dialog };
}

/**
 * What every dialog of the app keeps (docs/UI_DESIGN_V2.md, Dialog): one ui/Modal named `name`, one scrim, one of the
 * four widths, a named close button, focus inside on open, Tab wrapping both ways, Escape closing it and focus
 * going back to the opener.
 */
export async function expectDialogContract(name: string, render: (close: () => void) => ReactNode) {
  const { opener, dialog } = await openFromButton(render);
  expect(dialog, `${name} opens as a ui/Modal`).toBeTruthy();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(nameOf(dialog)).toBe(name);
  expect([480, 640, 880, 1200], `${name} has one of the four widths`).toContain(Number(dialog.dataset.size));
  expect(document.querySelectorAll(".ui-scrim"), `${name} has one scrim`).toHaveLength(1);
  expect([...dialog.querySelectorAll("button")].some(button => nameOf(button) === "Close dialog"), `${name} has a named close button`).toBe(true);
  expect(dialog.contains(document.activeElement), `${name} takes focus when it opens`).toBe(true);
  const items = focusableIn(dialog);
  const last = items.at(-1)!;
  last.focus();
  expect(await press(last, "Tab"), `${name}: Tab from the last control wraps`).toBe(true);
  expect(document.activeElement).toBe(items[0]);
  expect(await press(items[0]!, "Tab", { shiftKey: true }), `${name}: Shift+Tab from the first control wraps`).toBe(true);
  expect(document.activeElement).toBe(last);
  await press(document.activeElement!, "Escape");
  expect(document.querySelector('[role="dialog"].ui-modal'), `${name} closes on Escape`).toBeNull();
  expect(document.querySelectorAll(".ui-scrim")).toHaveLength(0);
  expect(document.activeElement, `${name} gives focus back to its opener`).toBe(opener);
}
