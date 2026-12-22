// @vitest-environment jsdom
import { act, useEffect, useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { unsavedWork } from "../ide/unsaved";
import { Field, Input } from "./Field";
import { Menu } from "./Menu";
import { Modal, type ModalProps } from "./Modal";
import { Popover } from "./Popover";
import { click, mount, nameOf, press } from "./testing";

beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"].ui-modal')];
const dialog = () => dialogs().at(-1)!;
const byText = (text: string) => [...document.querySelectorAll<HTMLElement>("button")].find(button => nameOf(button) === text)!;

function Harness(props: Partial<ModalProps> & { onClosed?: () => void }) {
  const [open, setOpen] = useState(false);
  const { onClosed, ...rest } = props;
  return <>
    <button id="opener" onClick={() => setOpen(true)}>Open settings</button>
    <Modal open={open} title="Project settings" onClose={() => { setOpen(false); onClosed?.(); }} secondary="Cancel" primary={{ label: "Save", onSelect: () => undefined }} {...rest}>
      <Field label="Design name"><Input id="name" defaultValue="counter" /></Field>
    </Modal>
  </>;
}
const open = async () => { const result = await mount(<Harness />); await click(result.host.querySelector("#opener")!); return result; };

it("is a modal dialog named by its title, with one scrim and a named close button", async () => {
  await open();
  const box = dialog();
  expect(box.getAttribute("aria-modal")).toBe("true");
  expect(nameOf(box)).toBe("Project settings");
  expect(document.querySelectorAll(".ui-scrim")).toHaveLength(1);
  expect(box.closest(".ui-scrim")).not.toBeNull();
  const close = byText("Close dialog");
  expect(close.getAttribute("aria-label")).toBe("Close dialog");
  expect(close.closest(".ui-modal-head")).not.toBeNull();
});

it("has the widths 480, 640, 880 and 1200 (640 by default)", async () => {
  const widths: number[] = [];
  const { rerender } = await mount(<Modal open title="Default" onClose={() => undefined}>Body</Modal>);
  expect(dialog().style.width).toBe("640px");
  for (const size of [480, 640, 880, 1200] as const) {
    await rerender(<Modal open title={`Dialog ${size}`} size={size} onClose={() => undefined}>Body</Modal>);
    widths.push(Number.parseInt(dialog().style.width, 10));
    expect(dialog().dataset.size).toBe(String(size));
  }
  expect(widths).toEqual([480, 640, 880, 1200]);
});

it("moves focus into the dialog, and Escape closes it and returns focus to the opener", async () => {
  const onClosed = vi.fn();
  const { host } = await mount(<Harness onClosed={onClosed} />);
  const opener = host.querySelector<HTMLElement>("#opener")!;
  await click(opener);
  expect(document.activeElement).toBe(document.getElementById("name")); // first control of the body, not the close button
  await press(document.activeElement!, "Escape");
  expect(onClosed).toHaveBeenCalledTimes(1);
  expect(dialogs()).toHaveLength(0);
  expect(document.querySelectorAll(".ui-scrim")).toHaveLength(0);
  expect(document.activeElement).toBe(opener);
});

it("a form dialog starts in its first field even when an (i) button comes before it", async () => {
  await mount(<Modal open title="Settings" onClose={() => undefined}><Field label="Clock period" info="Short."><Input /></Field></Modal>);
  expect(document.activeElement).toBe(document.querySelector("input"));
});

it("focus the dialog itself when the body has nothing to focus", async () => {
  await mount(<Modal open title="Delete project" onClose={() => undefined} primary={{ label: "Delete", onSelect: () => undefined, danger: true }}>This cannot be undone.</Modal>);
  expect(document.activeElement).toBe(dialog());
});

it("traps Tab: from the last control to the first and back", async () => {
  await open();
  const controls = [byText("Close dialog"), document.getElementById("name")!, byText("Cancel"), byText("Save")];
  controls[3]!.focus();
  expect(await press(controls[3]!, "Tab")).toBe(true);
  expect(document.activeElement).toBe(controls[0]);
  expect(await press(controls[0]!, "Tab", { shiftKey: true })).toBe(true);
  expect(document.activeElement).toBe(controls[3]);
  controls[1]!.focus();
  expect(await press(controls[1]!, "Tab")).toBe(false); // inside: the browser moves on by itself
});

it("pulls focus back when something outside the dialog takes it", async () => {
  const { host } = await mount(<><button id="behind">Behind</button><Modal open title="Settings" onClose={() => undefined} secondary="Cancel">Body</Modal></>);
  const behind = host.querySelector<HTMLElement>("#behind")!;
  await click(behind);
  expect(dialog().contains(document.activeElement)).toBe(true);
});

it("returns pulled-back focus to the control that had it, not to the close button (the next Enter would close the dialog)", async () => {
  const { host } = await mount(<><button id="behind">Behind</button><Modal open title="Command palette" onClose={() => undefined}><input aria-label="Command" /><button>Other</button></Modal></>);
  const input = dialog().querySelector<HTMLInputElement>("input")!;
  const other = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Other")!;
  for (const control of [input, other]) {
    await act(async () => control.focus());
    await act(async () => host.querySelector<HTMLElement>("#behind")!.focus());
    expect(document.activeElement).toBe(control);
  }
});

it("a click on the scrim closes it; a drag that starts inside and ends on the scrim does not", async () => {
  const onClosed = vi.fn();
  await mount(<Harness onClosed={onClosed} />);
  await click(document.getElementById("opener")!);
  const scrim = document.querySelector<HTMLElement>(".ui-scrim")!;
  await click(dialog()); // inside
  expect(onClosed).not.toHaveBeenCalled();
  await act(async () => { dialog().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); scrim.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  expect(onClosed).not.toHaveBeenCalled();
  await click(scrim);
  expect(onClosed).toHaveBeenCalledTimes(1);
});

it("keeps open on the second click of a double-click: the first one may be what opened it", async () => {
  const onClosed = vi.fn();
  await mount(<Harness onClosed={onClosed} />);
  await click(document.getElementById("opener")!);
  const scrim = document.querySelector<HTMLElement>(".ui-scrim")!;
  await act(async () => { scrim.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, detail: 2 })); scrim.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); });
  expect(onClosed).not.toHaveBeenCalled();
  await act(async () => { scrim.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, detail: 1 })); scrim.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })); });
  expect(onClosed).toHaveBeenCalledTimes(1);
});

/** What the browser sends for the n-th click of one run of clicks on an element. */
const nthClick = (element: Element, detail: number) => act(async () => {
  element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail }));
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
});

it("takes no button with the second click of a double-click that began before the dialog was open", async () => {
  const discard = vi.fn(), save = vi.fn(), onClosed = vi.fn();
  await mount(<Harness onClosed={onClosed} alternate={{ label: "Discard changes", danger: true, onSelect: discard }} primary={{ label: "Save", onSelect: save }} />);
  await nthClick(document.getElementById("opener")!, 1);
  for (const name of ["Discard changes", "Save", "Cancel", "Close dialog"]) await nthClick(byText(name), 2);
  await nthClick(byText("Discard changes"), 3);
  expect([discard.mock.calls.length, save.mock.calls.length, onClosed.mock.calls.length]).toEqual([0, 0, 0]);
  await click(byText("Discard changes")); // a key press (detail 0)
  expect(discard).toHaveBeenCalledTimes(1);
  await nthClick(byText("Discard changes"), 1); // seen, then clicked
  expect(discard).toHaveBeenCalledTimes(2);
  await nthClick(byText("Discard changes"), 2); // a double-click that began on this button
  expect(discard).toHaveBeenCalledTimes(3);
});

it("takes no other button with the second click of a double-click that began inside it", async () => {
  const discard = vi.fn(), save = vi.fn(), onClosed = vi.fn();
  await mount(<Harness onClosed={onClosed} alternate={{ label: "Discard changes", danger: true, onSelect: discard }} primary={{ label: "Save", onSelect: save }} />);
  await click(document.getElementById("opener")!);
  await nthClick(document.getElementById("name")!, 1);
  await nthClick(byText("Discard changes"), 2);
  await nthClick(byText("Save"), 1);
  await nthClick(byText("Discard changes"), 2);
  expect([discard.mock.calls.length, save.mock.calls.length]).toEqual([0, 1]);
});

it("does not answer its discard question with the rest of the double-click that asked it", async () => {
  const onClosed = vi.fn();
  await mount(<Harness onClosed={onClosed} dirty />);
  await click(document.getElementById("opener")!);
  await nthClick(byText("Cancel"), 1);
  await nthClick(byText("Discard changes"), 2);
  expect(onClosed).not.toHaveBeenCalled();
  await nthClick(byText("Discard changes"), 1);
  expect(onClosed).toHaveBeenCalledTimes(1);
});

it("has one primary action, in the footer, as the last button; a destructive one is a danger button", async () => {
  const { rerender } = await open();
  const footer = dialog().querySelector(".ui-modal-foot")!;
  expect([...footer.querySelectorAll("button")].map(nameOf)).toEqual(["Cancel", "Save"]);
  expect(dialog().querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  await rerender(<Modal open title="Delete" onClose={() => undefined} secondary="Cancel" primary={{ label: "Delete", onSelect: () => undefined, danger: true }}>Sure?</Modal>);
  expect(dialog().querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  expect(dialog().querySelectorAll('[data-variant="danger"]')).toHaveLength(1);
});

it("the primary action runs, or says why it cannot", async () => {
  const onSelect = vi.fn();
  const { rerender } = await mount(<Modal open title="Save" onClose={() => undefined} primary={{ label: "Save", onSelect }}>Body</Modal>);
  await click(byText("Save"));
  expect(onSelect).toHaveBeenCalledTimes(1);
  await rerender(<Modal open title="Save" onClose={() => undefined} primary={{ label: "Save", onSelect, disabledReason: "Name is empty" }}>Body</Modal>);
  const save = byText("Save");
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(save.getAttribute("aria-describedby")!)?.textContent).toBe("Name is empty");
  await click(save);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it("warns in development about a second primary button in the body", async () => {
  const warn = vi.mocked(console.warn);
  await mount(<Modal open title="Two" onClose={() => undefined} primary={{ label: "Save", onSelect: () => undefined }}><button data-variant="primary">Also primary</button></Modal>);
  expect(warn.mock.calls.some(call => String(call[0]).includes("primary button in its body"))).toBe(true);
});

it("asks before it discards unsaved changes: Keep editing goes back, Discard closes", async () => {
  const onClosed = vi.fn();
  const { host } = await mount(<Harness dirty onClosed={onClosed} />);
  await click(host.querySelector("#opener")!);
  await click(byText("Close dialog"));
  expect(onClosed).not.toHaveBeenCalled();
  expect(dialog().querySelector(".ui-modal-foot")!.textContent).toContain("Discard unsaved changes?");
  expect(document.activeElement).toBe(byText("Keep editing")); // the safe choice has focus
  expect(dialog().querySelector('[data-variant="primary"]')).toBeNull(); // still one emphasised action at most: none while asking
  await press(document.activeElement!, "Escape"); // Escape answers "keep editing" first
  expect(onClosed).not.toHaveBeenCalled();
  expect(byText("Save")).toBeTruthy();
  expect(dialog().contains(document.activeElement)).toBe(true);
  await press(document.activeElement!, "Escape"); // ask again
  await click(byText("Keep editing"));
  expect(byText("Save")).toBeTruthy();
  await click(byText("Cancel")); // the secondary button asks as well
  expect(onClosed).not.toHaveBeenCalled();
  await click(byText("Discard changes"));
  expect(onClosed).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(host.querySelector("#opener"));
});

it("a clean dialog closes at once", async () => {
  const onClosed = vi.fn();
  await mount(<Harness onClosed={onClosed} />);
  await click(document.getElementById("opener")!);
  await click(byText("Cancel"));
  expect(onClosed).toHaveBeenCalledTimes(1);
});

it("stacked dialogs share one scrim, and Escape closes only the top one", async () => {
  const closedOuter = vi.fn();
  const closedInner = vi.fn();
  function Stack() {
    const [inner, setInner] = useState(false);
    return <Modal open title="Outer" onClose={closedOuter}>
      <button id="second" onClick={() => setInner(true)}>Open second</button>
      <Modal open={inner} title="Inner" size={480} onClose={() => { closedInner(); setInner(false); }}>Inner body</Modal>
    </Modal>;
  }
  await mount(<Stack />);
  await click(document.getElementById("second")!);
  expect(dialogs().map(box => nameOf(box))).toEqual(["Outer", "Inner"]);
  const scrims = [...document.querySelectorAll<HTMLElement>(".ui-scrim")];
  expect(scrims).toHaveLength(2);
  expect(scrims.filter(scrim => !scrim.hasAttribute("data-clear"))).toHaveLength(1); // the window is dimmed once
  await press(dialog(), "Escape");
  expect(closedInner).toHaveBeenCalledTimes(1);
  expect(closedOuter).not.toHaveBeenCalled();
  expect(dialogs().map(box => nameOf(box))).toEqual(["Outer"]);
  expect(document.activeElement).toBe(document.getElementById("second"));
});

it("a popover or a menu inside the dialog takes Escape first and the dialog stays open", async () => {
  const onClosed = vi.fn();
  await mount(<Modal open title="Settings" onClose={onClosed} secondary="Cancel">
    <Popover label="About name">Short.</Popover>
    <Menu label="More" trigger="More" entries={[{ id: "a", label: "Reset", onSelect: () => undefined }]} />
  </Modal>);
  await click(byText("About name"));
  expect(document.querySelector('[role="dialog"]:not(.ui-modal)')).not.toBeNull();
  await press(document.activeElement!, "Escape");
  expect(document.querySelector('[role="dialog"]:not(.ui-modal)')).toBeNull();
  expect(onClosed).not.toHaveBeenCalled();
  await click(byText("More"));
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  await press(document.activeElement!, "Escape");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(onClosed).not.toHaveBeenCalled();
  await press(document.activeElement!, "Escape"); // now nothing floats: the dialog closes
  expect(onClosed).toHaveBeenCalledTimes(1);
});

it("lets focus move into a popover opened from the dialog without pulling it back", async () => {
  await mount(<Modal open title="Settings" onClose={() => undefined}><Popover label="About name">Short.</Popover></Modal>);
  await click(byText("About name"));
  const popup = document.querySelector<HTMLElement>('[role="dialog"]:not(.ui-modal)')!;
  expect(document.activeElement).toBe(popup);
});

it("returns focus to the opener even when a field of the body has autoFocus (the opener is read before the body takes focus)", async () => {
  function Auto() {
    const [shown, setShown] = useState(false);
    return <><button id="opener" onClick={() => setShown(true)}>Open search</button>
      <Modal open={shown} title="Search" onClose={() => setShown(false)}><input autoFocus aria-label="Search text" /></Modal></>;
  }
  const { host } = await mount(<Auto />);
  const opener = host.querySelector<HTMLElement>("#opener")!;
  await click(opener);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Search text");
  await press(document.activeElement!, "Escape");
  expect(document.activeElement).toBe(opener);
});

it("keeps focus that something inside already took, and does not steal it again on a later render", async () => {
  function Panel() {
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => { field.current?.focus(); }, []);
    return <><input aria-label="First" /><input aria-label="Asked for" ref={field} /></>;
  }
  const { rerender } = await mount(<Modal open title="Settings" onClose={() => undefined}><Panel /></Modal>);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Asked for");
  await rerender(<Modal open title="Settings" onClose={() => undefined}><Panel /></Modal>);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Asked for");
});

it("Escape still closes the top dialog when focus has fallen to the page, and nothing behind it hears that Escape", async () => {
  const closedOuter = vi.fn();
  const closedInner = vi.fn();
  const behind = vi.fn();
  document.addEventListener("keydown", behind);
  try {
    await mount(<><Modal open title="Outer" onClose={closedOuter}>Outer body</Modal><Modal open title="Inner" onClose={closedInner}>Inner body</Modal></>);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(await press(document.body, "Escape")).toBe(true);
    expect(closedInner).toHaveBeenCalledTimes(1);
    expect(closedOuter).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
    await press(document.body, "a");
    expect(closedInner).toHaveBeenCalledTimes(1); // any other key is left alone
  } finally { document.removeEventListener("keydown", behind); }
});

it("a blocked dialog does nothing on Escape, the scrim or the buttons, and says why on the close button", async () => {
  const onClosed = vi.fn();
  await mount(<Modal open title="Importing" onClose={onClosed} secondary="Cancel" blockedReason="Verifying the bundle">Body</Modal>);
  await press(dialog(), "Escape");
  await click(document.querySelector<HTMLElement>(".ui-scrim")!);
  await click(byText("Cancel"));
  await click(byText("Close dialog"));
  expect(onClosed).not.toHaveBeenCalled();
  expect(dialogs()).toHaveLength(1);
  const close = byText("Close dialog");
  expect(close.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(close.getAttribute("aria-describedby")!)?.textContent).toBe("Verifying the bundle");
});

it("a message stands beside the buttons, outside what scrolls, and is read aloud", async () => {
  const said = () => dialog().querySelector<HTMLElement>(".ui-modal-message");
  const draw = (props: Partial<ModalProps>) => <Modal open title="Import" onClose={() => undefined} primary={{ label: "Import", onSelect: () => undefined }} {...props}>Body</Modal>;
  const { rerender } = await mount(draw({}));
  expect(said()).toBeNull();
  await rerender(draw({ message: { tone: "error", text: "There is no such file." } }));
  expect(said()!.getAttribute("role")).toBe("alert");
  expect(said()!.textContent).toBe("There is no such file.");
  expect(said()!.querySelector("svg")).not.toBeNull(); // colour is not the only sign
  expect(said()!.closest(".ui-modal-body")).toBeNull();
  expect(said()!.nextElementSibling?.className).toBe("ui-modal-foot");
  await rerender(draw({ message: { tone: "done", text: "Imported." } }));
  expect(said()!.getAttribute("role")).toBe("status");
  await rerender(draw({ message: { tone: "done", text: "Imported." }, primary: undefined }));
  expect(said()!.textContent).toBe("Imported."); // also without a button
});

it("a message stays while the dialog asks about unsaved changes and while it cannot be closed, and is not read again", async () => {
  const draw = (props: Partial<ModalProps>) => <Modal open title="Import" onClose={() => undefined} message={{ tone: "error", text: "Not saved." }} {...props}>Body</Modal>;
  const { rerender } = await mount(draw({ dirty: true }));
  const said = dialog().querySelector(".ui-modal-message")!;
  expect(said.textContent).toBe("Not saved.");
  await press(dialog(), "Escape");
  expect(dialog().textContent).toContain("Discard unsaved changes?");
  expect(dialog().querySelector(".ui-modal-message")).toBe(said); // the same element: nothing new for a screen reader
  await click(byText("Keep editing"));
  await rerender(draw({ blockedReason: "Importing" }));
  expect(dialog().querySelector(".ui-modal-message")).toBe(said);
});

it("keepMounted: closed, the dialog and its contents stay in the page but hidden, and reopening shows the same elements", async () => {
  const Keep = ({ open }: { open: boolean }) => <Modal open={open} keepMounted title="Experiments" onClose={() => undefined}><input id="typed" defaultValue="draft" /></Modal>;
  const { rerender } = await mount(<Keep open />);
  const field = document.getElementById("typed") as HTMLInputElement;
  field.value = "kept";
  await rerender(<Keep open={false} />);
  const scrim = field.closest<HTMLElement>(".ui-scrim")!;
  expect(scrim.hidden).toBe(true);
  expect(field.isConnected).toBe(true);
  await rerender(<Keep open />);
  expect(scrim.hidden).toBe(false);
  expect(document.getElementById("typed")).toBe(field);
  expect((document.getElementById("typed") as HTMLInputElement).value).toBe("kept");
});

it("without keepMounted a closed dialog leaves nothing behind", async () => {
  const { rerender } = await mount(<Modal open title="Gone" onClose={() => undefined}>Body</Modal>);
  await rerender(<Modal open={false} title="Gone" onClose={() => undefined}>Body</Modal>);
  expect(document.querySelectorAll(".ui-scrim")).toHaveLength(0);
});

it("says what is lost when it asks about unsaved changes, and a <summary> is part of the Tab trap", async () => {
  await mount(<Modal open title="Settings" dirty discardQuestion="Discard the pending configuration?" secondary="Close" onClose={() => undefined}>
    <details><summary>More options</summary><input aria-label="Hidden until open" /></details>
  </Modal>);
  const summary = document.querySelector<HTMLElement>("summary")!;
  summary.focus();
  await press(summary, "Tab");
  expect(dialog().contains(document.activeElement)).toBe(true);
  await click(byText("Close"));
  expect(dialog().querySelector(".ui-modal-foot")!.textContent).toContain("Discard the pending configuration?");
});

it("stands on the list of unsaved work while it is open and changed, not when it is clean or closed", async () => {
  const page = (open: boolean, dirty: boolean) => <Modal open={open} title="Chip & pads" dirty={dirty} keepMounted onClose={() => undefined}>Body</Modal>;
  const { rerender } = await mount(page(true, false));
  expect(unsavedWork()).toEqual([]);
  await rerender(page(true, true));
  expect(unsavedWork()).toEqual(["Chip & pads"]);
  await rerender(page(false, true));
  expect(unsavedWork()).toEqual([]);
});
