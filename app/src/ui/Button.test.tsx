// @vitest-environment jsdom
import { Plus } from "lucide-react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button, IconButton } from "./Button";
import { advance, click, describedBy, hover, mount, nameOf, press, unhover } from "./testing";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const tip = () => document.querySelector(".ui-tip");

it("renders every variant and both sizes as data attributes, and is a plain button by default", async () => {
  const { host } = await mount(<>
    <Button variant="primary">Run</Button><Button>Cancel</Button><Button variant="ghost">Open</Button><Button variant="danger" size={36}>Delete</Button>
  </>);
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.map(button => button.dataset.variant)).toEqual(["primary", "secondary", "ghost", "danger"]);
  expect(buttons.map(button => button.dataset.size)).toEqual(["28", "28", "28", "36"]);
  expect(buttons.every(button => button.type === "button")).toBe(true);
  expect(buttons.map(nameOf)).toEqual(["Run", "Cancel", "Open", "Delete"]);
});

it("a disabled button says why: still focusable, described by the reason, tooltip on hover, and it never acts", async () => {
  const onClick = vi.fn();
  const { host } = await mount(<Button variant="primary" disabled disabledReason="Open a project first" onClick={onClick}>Run</Button>);
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.disabled).toBe(false); // not natively disabled: Tab reaches it and a screen reader can read the reason
  expect(nameOf(button)).toBe("Run"); // the reason is a description, not part of the name
  expect(describedBy(button)).toEqual(["Open a project first"]);
  await click(button);
  await press(button, "Enter");
  await press(button, " ");
  expect(onClick).not.toHaveBeenCalled();
  expect(tip()).toBeNull();
  await hover(button);
  await advance(600);
  expect(tip()?.textContent).toBe("Open a project first");
  expect(tip()?.getAttribute("aria-hidden")).toBe("true"); // the tooltip repeats the description: not announced twice
  await press(button, "Escape");
  expect(tip()).toBeNull();
});

it("shows the reason at once when the keyboard focuses a disabled button, and hides it on blur", async () => {
  const { host } = await mount(<Button disabled disabledReason="Nothing to save">Save</Button>);
  const button = host.querySelector("button")!;
  // jsdom cannot tell keyboard focus from pointer focus, so :focus-visible is answered here: keyboard first, then pointer.
  const matches = Element.prototype.matches;
  let keyboard = true;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) { return selector === ":focus-visible" ? keyboard : matches.call(this, selector); });
  button.focus();
  await advance(1);
  expect(tip()?.textContent).toBe("Nothing to save");
  button.blur();
  await advance(1);
  expect(tip()).toBeNull();
  keyboard = false; // focus that came from a click does not pop a tooltip over the pointer
  button.focus();
  await advance(1);
  expect(tip()).toBeNull();
  button.blur();
  await hover(button);
  await unhover(button);
  await advance(600);
  expect(tip()).toBeNull(); // leaving before the delay cancels the tooltip
});

it("keeps a consumer's own aria-describedby next to the reason", async () => {
  const { host } = await mount(<><p id="own">Needs a saved design</p><Button disabled disabledReason="Not yet" aria-describedby="own">Run</Button></>);
  expect(describedBy(host.querySelector("button")!)).toEqual(["Not yet", "Needs a saved design"]);
});

it("an enabled button calls onClick and is not described", async () => {
  const onClick = vi.fn();
  const { host } = await mount(<Button onClick={onClick}>Run</Button>);
  const button = host.querySelector("button")!;
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  expect(button.hasAttribute("aria-describedby")).toBe(false);
  await click(button);
  await press(button, "Enter");
  expect(onClick).toHaveBeenCalledTimes(2);
});

it("a busy button shows a spinner, says aria-busy and ignores clicks", async () => {
  const onClick = vi.fn();
  const { host } = await mount(<Button variant="primary" busy onClick={onClick}>Saving</Button>);
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.querySelector(".ui-spin")).not.toBeNull();
  await click(button);
  expect(onClick).not.toHaveBeenCalled();
});

it("an inactive submit button does not submit its form, an active one does", async () => {
  const submitted = vi.fn();
  const { host, rerender } = await mount(<form onSubmit={event => { event.preventDefault(); submitted(); }}><Button type="submit" disabled disabledReason="Name is empty">Save</Button></form>);
  await click(host.querySelector("button")!);
  expect(submitted).not.toHaveBeenCalled();
  await rerender(<form onSubmit={event => { event.preventDefault(); submitted(); }}><Button type="submit">Save</Button></form>);
  await click(host.querySelector("button")!);
  expect(submitted).toHaveBeenCalledTimes(1);
});

it("an icon-only button is named by its label, which is also its tooltip", async () => {
  const onClick = vi.fn();
  const { host } = await mount(<IconButton label="Add file" icon={<Plus size={16} aria-hidden="true" />} onClick={onClick} />);
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-label")).toBe("Add file");
  expect(nameOf(button)).toBe("Add file");
  expect(button.textContent).toBe("");
  expect(button.classList.contains("ui-btn--icon")).toBe(true);
  await hover(button);
  await advance(600);
  expect(tip()?.textContent).toBe("Add file");
  await click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
});

it("the types demand a reason for a disabled button and a label for an icon-only one", () => {
  // Each directive below fails the type check (tsc) if the line stops being an error.
  // @ts-expect-error a disabled button without a reason
  const noReason = <Button disabled>Run</Button>;
  // @ts-expect-error a reason without disabled
  const orphanReason = <Button disabledReason="Not yet">Run</Button>;
  // @ts-expect-error an icon-only button without an accessible name
  const noName = <IconButton icon={<Plus />} />;
  // @ts-expect-error a text button needs children
  const noText = <Button />;
  expect([noReason, orphanReason, noName, noText]).toHaveLength(4);
});

it("warns in development about a long label and an unnamed icon button", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await mount(<Button>Open project</Button>);
  expect(warn).not.toHaveBeenCalled();
  await mount(<Button>Open the project folder now</Button>);
  expect(warn.mock.calls.map(call => String(call[0]))).toEqual([expect.stringContaining("more than three words")]);
  await mount(<IconButton label="  " icon={<Plus />} />);
  expect(warn.mock.calls.some(call => String(call[0]).includes("needs a label"))).toBe(true);
});
