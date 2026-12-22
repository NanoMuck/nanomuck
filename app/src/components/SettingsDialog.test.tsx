// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../ide/preferences";
import { click, describedBy, mount, press, typeText } from "../ui/testing";
import { AskDialog } from "./AskDialog";
import { SettingsDialog } from "./SettingsDialog";

const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find(item => item.textContent === text)!;

it("says the range of a number that does not fit, in place of saving another one", async () => {
  const save = vi.fn(), close = vi.fn();
  await mount(<SettingsDialog preferences={DEFAULT_PREFERENCES} onSave={save} onClose={close} />);
  await typeText(field("Editor font size"), "200");
  expect(field("Editor font size").value).toBe("200");
  expect(describedBy(field("Editor font size"))).toContain("Between 8 and 32.");
  expect(describedBy(button("Save settings"))).toEqual(["Editor font size: Between 8 and 32."]);
  await click(button("Save settings"));
  expect(save).not.toHaveBeenCalled();
  await typeText(field("Editor font size"), "");
  expect(field("Editor font size").value).toBe("");
  await press(document.querySelector('[role="dialog"]')!, "Escape");
  expect(close).not.toHaveBeenCalled();
  await click(button("Keep editing"));
  expect(button("Open Project settings")).toBeUndefined(); // no project is open
  await typeText(field("Editor font size"), "14");
  await click(button("Save settings"));
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_PREFERENCES, editorFontSize: 14 });
});

it("leads to the settings of the project, and asks before it drops what was typed here", async () => {
  const project = vi.fn(), close = vi.fn(), save = vi.fn();
  await mount(<><SettingsDialog preferences={DEFAULT_PREFERENCES} onSave={save} onClose={close} onProjectSettings={project} /><AskDialog /></>);
  expect(document.body.textContent).toContain("These settings belong to this PC.");
  await typeText(field("Tab size"), "4");
  await click(button("Open Project settings"));
  expect(project).not.toHaveBeenCalled();
  await click(button("Go back"));
  expect(close).not.toHaveBeenCalled();
  await click(button("Open Project settings"));
  await click(button("Discard and open"));
  expect(close).toHaveBeenCalledOnce(); expect(project).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled();
});

it("puts the default in place of a wrong text, also when that is the value from before", async () => {
  const save = vi.fn();
  await mount(<SettingsDialog preferences={DEFAULT_PREFERENCES} onSave={save} onClose={() => undefined} />);
  await typeText(field("Tab size"), "1,000");
  await click(button("Restore defaults"));
  expect(field("Tab size").value).toBe(String(DEFAULT_PREFERENCES.tabSize));
  await click(button("Save settings"));
  expect(save).toHaveBeenCalledExactlyOnceWith(DEFAULT_PREFERENCES);
});

it("a wrong delay does not block Save after automatic saving is switched off", async () => {
  const save = vi.fn();
  await mount(<SettingsDialog preferences={{ ...DEFAULT_PREFERENCES, autoSave: "afterDelay" }} onSave={save} onClose={() => undefined} />);
  await typeText(field("Auto save delay (ms)"), "5");
  expect(describedBy(button("Save settings"))).toEqual(["Auto save delay (ms): Between 300 and 60000."]);
  const choice = document.querySelector<HTMLSelectElement>('[aria-label="Auto save"]')!;
  await act(async () => { choice.value = "off"; choice.dispatchEvent(new Event("change", { bubbles: true })); });
  await click(button("Save settings"));
  expect(save).toHaveBeenCalledOnce();
});
