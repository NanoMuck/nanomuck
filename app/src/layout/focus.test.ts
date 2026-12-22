// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { FOCUS_FRAMES, createFocusRequester } from "./focus";

/** Frames are run by hand, so "the content arrives three frames late" is exact. */
function frames() {
  let queue: Array<() => void> = [];
  const run = (count = 1) => {
    for (let index = 0; index < count; index += 1) { const due = queue; queue = []; due.forEach(callback => callback()); }
  };
  return { next: (callback: () => void) => { queue.push(callback); }, run, pending: () => queue.length };
}
const element = (tag: string, id: string) => {
  const node = document.createElement(tag);
  node.id = id; node.tabIndex = -1; document.body.appendChild(node);
  return node;
};
const find = (id: string) => () => document.getElementById(id) ?? undefined;

describe("focus for a panel whose content may not be there yet", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  /** An open dialog of the kit with one field, as the command palette is. */
  const openDialog = () => {
    const dialog = element("div", "dialog"); dialog.setAttribute("aria-modal", "true");
    const field = document.createElement("input"); dialog.appendChild(field);
    return { dialog, field };
  };

  it("leaves the focus in an open dialog: a later frame does not take it from the field being typed in", () => {
    const clock = frames();
    element("div", "panel");
    createFocusRequester(clock.next)(find("panel"));
    const { field } = openDialog();
    field.focus(); // a dialog opened before the next frame (the command palette, typed ahead)
    clock.run(FOCUS_FRAMES + 1);
    expect(document.activeElement).toBe(field);
    expect(clock.pending()).toBe(0);
  });

  it("focuses the panel on the next frame when the dialog that held the focus is gone by then", () => {
    const clock = frames();
    element("div", "panel");
    const { dialog, field } = openDialog();
    field.focus();
    createFocusRequester(clock.next)(find("panel"));
    expect(document.activeElement).toBe(field);
    dialog.remove();
    clock.run();
    expect(document.activeElement?.id).toBe("panel");
  });

  it("focuses content that is there at once, and looks only once more", () => {
    const clock = frames();
    element("div", "panel");
    createFocusRequester(clock.next)(find("panel"));
    expect(document.activeElement?.id).toBe("panel");
    clock.run();
    expect(clock.pending()).toBe(0);
  });

  it("leaves the focus in the text of the panel when it is there before the next frame", () => {
    const clock = frames();
    const panel = element("div", "panel");
    const text = document.createElement("textarea"); panel.appendChild(text);
    createFocusRequester(clock.next)(find("panel"));
    expect(document.activeElement).toBe(panel);
    text.focus(); // a click, or keys typed ahead
    clock.run(FOCUS_FRAMES + 1);
    expect(document.activeElement).toBe(text);
    expect(clock.pending()).toBe(0);
  });

  it("does not take the focus out of the panel it is asked to show", () => {
    const clock = frames();
    const text = document.createElement("textarea"); element("div", "panel").appendChild(text);
    text.focus(); // a person was in the text before the command of the closed palette ran
    createFocusRequester(clock.next)(find("panel"));
    expect(document.activeElement).toBe(text);
    clock.run(FOCUS_FRAMES + 1);
    expect(document.activeElement).toBe(text);
  });

  it("waits for content that arrives frames later, while the focus is where the request found it or on the body", () => {
    const clock = frames();
    const button = element("button", "button");
    button.focus();
    createFocusRequester(clock.next)(find("panel"));
    clock.run(3);
    expect(document.activeElement).toBe(button);
    button.remove(); // the region the click was in is gone: the focus is on the body
    clock.run(3);
    element("div", "panel");
    clock.run();
    expect(document.activeElement?.id).toBe("panel");
    expect(clock.pending()).toBe(0);
  });

  it("leaves the focus alone once something else has taken it", () => {
    const clock = frames();
    createFocusRequester(clock.next)(find("panel"));
    clock.run(2);
    element("input", "elsewhere").focus();
    element("div", "panel");
    clock.run(3);
    expect(document.activeElement?.id).toBe("elsewhere");
    expect(clock.pending()).toBe(0);
  });

  it("leaves the focus on a control inside the content", () => {
    const clock = frames();
    const request = createFocusRequester(clock.next);
    request(find("panel"));
    clock.run(2);
    const panel = element("div", "panel");
    const inner = document.createElement("input");
    panel.appendChild(inner); inner.focus();
    clock.run(3);
    expect(document.activeElement).toBe(inner);
    expect(clock.pending()).toBe(0);
  });

  it("lets a newer request end the older one", () => {
    const clock = frames();
    const request = createFocusRequester(clock.next);
    request(find("first"));
    request(find("second"));
    clock.run(2);
    element("div", "first");
    clock.run();
    expect(document.activeElement).toBe(document.body);
    element("div", "second");
    clock.run();
    expect(document.activeElement?.id).toBe("second");
    expect(clock.pending()).toBe(0);
  });

  it("gives up after its frames", () => {
    const clock = frames();
    createFocusRequester(clock.next)(find("never"));
    clock.run(FOCUS_FRAMES);
    expect(clock.pending()).toBe(0);
  });
});
