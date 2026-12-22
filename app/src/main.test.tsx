// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { normalizePreferences, savePreferences } from "./ide/preferences";

const first = vi.hoisted(() => ({ look: null as null | [string | undefined, string | undefined] }));
vi.mock("./App", () => ({ default: () => { first.look ??= [document.documentElement.dataset.theme, document.documentElement.dataset.palette]; return null; } }));
vi.mock("./editor/monaco", () => ({}));

beforeEach(() => {
  vi.resetModules();
  first.look = null; window.localStorage.clear(); document.body.innerHTML = '<div id="root"></div>';
  delete document.documentElement.dataset.theme; delete document.documentElement.dataset.palette;
});
const start = async () => { await import("./main"); await vi.waitFor(() => expect(first.look).not.toBeNull()); return first.look; };

it("the first picture of the window has the saved colours already", async () => {
  savePreferences(normalizePreferences({ theme: "soft", palette: "rose" }));
  expect(await start()).toEqual(["soft", "rose"]);
});

it("starts dark and in Mint when nothing readable is saved", async () => {
  window.localStorage.setItem("nanomuck.preferences.v1", "{broken");
  expect(await start()).toEqual(["dark", undefined]);
});
