// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../ide/preferences";
import { SettingsDialog } from "./SettingsDialog";
import type { UpdatesHandle } from "./UpdateSettings";

vi.mock("./UpdateSettings", () => ({ UpdateSettings: () => <fieldset className="upd"><input aria-label="Off" type="radio" /></fieldset> }));

it("begins at the updates when they were asked for by name", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const seen: Element[] = [], grown: (() => void)[] = [];
  Element.prototype.scrollIntoView = function (this: Element) { seen.push(this); };
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { grown.push(callback); } observe() {} disconnect() {} });
  const show = async (part?: "updates") => {
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    await act(async () => root.render(<SettingsDialog preferences={DEFAULT_PREFERENCES} onSave={() => {}} onClose={() => {}} updates={{} as UpdatesHandle} part={part} />));
    return async () => { await act(async () => root.unmount()); host.remove(); };
  };
  const close = await show();
  expect(seen).toEqual([]);
  expect(document.activeElement?.getAttribute("aria-label")).not.toBe("Off");
  await close();
  await show("updates");
  expect(seen.at(-1)!.querySelector(".upd")).not.toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Off");
  // What stands above it is drawn a moment later: the part stays at the top.
  const before = seen.length;
  grown.forEach(callback => callback());
  expect(seen.length).toBeGreaterThan(before);
  expect(seen.at(-1)!.querySelector(".upd")).not.toBeNull();
});
