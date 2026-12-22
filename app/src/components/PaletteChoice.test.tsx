// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../ide/preferences";
import { PALETTE_LABELS } from "../ide/theme";
import { click, describedBy, mount, nameOf, press } from "../ui/testing";
import { SettingsDialog } from "./SettingsDialog";

const page = document.documentElement;
const look = () => [page.dataset.theme, page.dataset.palette];
const radios = () => [...document.querySelectorAll<HTMLInputElement>('[role="radiogroup"] input[name="palette"]')];
const family = (name: string) => radios().find(item => item.value === name)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;
const chooseTheme = (value: string) => act(async () => {
  const choice = document.querySelector<HTMLSelectElement>('[aria-label="Theme"]')!;
  choice.value = value; choice.dispatchEvent(new Event("change", { bubbles: true }));
});
const saved = { ...DEFAULT_PREFERENCES, theme: "light", palette: "violet" } as const;
const open = async (preferences: Parameters<typeof SettingsDialog>[0]["preferences"] = DEFAULT_PREFERENCES) => {
  page.dataset.theme = preferences.theme; if (preferences.palette === "mint") delete page.dataset.palette; else page.dataset.palette = preferences.palette;
  const save = vi.fn(), close = vi.fn();
  await mount(<SettingsDialog preferences={preferences} onSave={save} onClose={close} />);
  return { save, close };
};
beforeEach(() => { delete page.dataset.theme; delete page.dataset.palette; });

it("offers the seven families by name, as one group of radio buttons with the saved one chosen", async () => {
  await open(saved);
  expect(nameOf(document.querySelector('[role="radiogroup"]')!)).toBe("Colours");
  expect(radios().map(item => item.closest("label")!.textContent)).toEqual(Object.values(PALETTE_LABELS));
  expect(radios().filter(item => item.checked).map(item => item.value)).toEqual(["violet"]);
  // Each sample takes the colours of its own family from the theme in force.
  expect(family("ocean").closest("label")!.querySelector<HTMLElement>(".palette-sample")!.style.getPropertyValue("--sample-accent")).toBe("var(--sample-ocean-accent)");
});

it("shows a family at once and keeps it with Save settings", async () => {
  const { save } = await open();
  await click(family("ocean"));
  expect(look()).toEqual(["dark", "ocean"]);
  await chooseTheme("soft");
  expect(look()).toEqual(["soft", "ocean"]);
  expect(save).not.toHaveBeenCalled();
  await click(button("Save settings"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_PREFERENCES, theme: "soft", palette: "ocean" });
  expect(look()).toEqual(["soft", "ocean"]);
});

it("Cancel brings back the theme and the family from before", async () => {
  const { save, close } = await open(saved);
  await click(family("christmas"));
  await chooseTheme("dark");
  expect(look()).toEqual(["dark", "christmas"]);
  await press(document.querySelector('[role="dialog"]')!, "Escape");
  await click(button("Discard changes"));
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(look()).toEqual(["light", "violet"]);
});

it("Restore defaults shows the default colours at once, so that the window and the saved settings agree", async () => {
  const { save } = await open(saved);
  await click(button("Restore defaults"));
  expect(look()).toEqual(["dark", undefined]);
  expect(family("mint").checked).toBe(true);
  await click(button("Save settings"));
  expect(save).toHaveBeenCalledExactlyOnceWith(DEFAULT_PREFERENCES);
  expect(look()).toEqual(["dark", undefined]);
});

it("in high contrast the families wait and say why; the chosen one is kept", async () => {
  const { save } = await open(saved);
  await chooseTheme("contrast");
  expect(radios().every(item => item.disabled)).toBe(true);
  expect(describedBy(document.querySelector('[role="radiogroup"]')!)).toEqual(["High contrast has its own colours."]);
  await click(button("Save settings"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...saved, theme: "contrast" });
});
