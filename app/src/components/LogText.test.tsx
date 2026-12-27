// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LogText } from "./LogText";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("shows the last lines, which come together with the end of the run, and leaves the place of a reader", async () => {
  const host = document.createElement("div"), root = createRoot(host);
  const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
  const show = (text: string, live: boolean, key = "run") => act(async () => root.render(<LogText key={key} text={text} live={live} />));
  const log = () => host.querySelector("pre")!;
  await show("one", true);
  expect(log().scrollTop).toBe(900);
  height.mockReturnValue(1500);
  await show("one\nProven.", false);
  expect(log().scrollTop).toBe(1500);
  // A run that is opened after its end begins at its first line, and one that somebody reads stays where it is.
  await show("one\nProven.", false, "later");
  expect(log().scrollTop).toBe(0);
  await show("one", true, "read");
  await act(async () => { log().scrollTop = 200; log().dispatchEvent(new Event("scroll", { bubbles: true })); });
  await show("one\nProven.", false, "read");
  expect(log().scrollTop).toBe(200);
  await act(async () => root.unmount());
  height.mockRestore();
});
