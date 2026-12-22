// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { keepDroppedFilesOut } from "./fileDrop";

vi.mock("../App", () => ({ default: () => null }));
vi.mock("../editor/monaco", () => ({}));

/** jsdom has no DragEvent: an event that carries what a drag's dataTransfer would say. */
const drag = (type: "dragover" | "drop", types: string[], on: EventTarget = document.body) => {
  const dataTransfer = { types, dropEffect: "copy" };
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
  on.dispatchEvent(event);
  return { held: event.defaultPrevented, effect: dataTransfer.dropEffect };
};

it("is installed by the app's entry point, so a dropped file cannot replace the IDE", async () => {
  const host = document.createElement("div"); host.id = "root"; document.body.append(host);
  expect(drag("drop", ["Files"]).held).toBe(false);
  await import("../main");
  expect(drag("dragover", ["Files"])).toEqual({ held: true, effect: "none" });
  expect(drag("drop", ["Files"]).held).toBe(true);
}, 60_000); // it loads the whole app, which takes long on a busy PC

it("leaves the app's own drags alone", () => {
  const release = keepDroppedFilesOut(window);
  for (const types of [["text/plain"], ["application/x-nanomuck-signal"], []]) {
    expect(drag("dragover", types)).toEqual({ held: false, effect: "copy" });
    expect(drag("drop", types).held).toBe(false);
  }
  release();
});

it("holds a file drop even where an element stops the event", () => {
  const release = keepDroppedFilesOut(window);
  const inner = document.createElement("div"); document.body.append(inner);
  inner.addEventListener("drop", event => event.stopPropagation());
  expect(drag("drop", ["Files"], inner).held).toBe(true);
  release(); inner.remove();
});
