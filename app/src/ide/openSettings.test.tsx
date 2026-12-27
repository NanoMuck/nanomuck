// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mount } from "../ui/testing";
import { answer, openQuestion, withdraw } from "./ask";
import { fieldOf, leadTo, settingsBeforeBuild } from "./openSettings";
import { openForms, unsavedWork, useUnsaved, withSaved, type OpenForm } from "./unsaved";

afterEach(() => { withdraw(); vi.useRealTimers(); });
const turns = () => act(async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setTimeout(resolve)); });
const log: string[] = [];
const quiet = { open: () => undefined, add: () => undefined };
/** A page with two forms that save the same project: each one writes what it saw of the project when it was drawn last. */
function Page({ first = {}, second = {} }: { first?: Partial<OpenForm>; second?: Partial<OpenForm> }) {
  const [project, save] = useState({ clock: 10, density: 40 });
  const form = (key: "clock" | "density", typed: number, more: Partial<OpenForm>): OpenForm => ({
    changes: [`${key}: ${typed} instead of ${project[key]}`], show: () => log.push(`show ${key}`),
    ...(key === "clock" && { asks: true }), ...(key === "density" && { block: true }),
    apply: async () => { log.push(`save ${JSON.stringify({ ...project, [key]: typed })}`); save({ ...project, [key]: typed }); return true; }, ...more });
  useUnsaved("ASIC flow settings", project.density !== 45, "flow", form("density", 45, second)); // changed first
  useUnsaved("ASIC flow settings", project.clock !== 12, "flow", form("clock", 12, first));
  useUnsaved("Design suite: tool choices", true, "suite", form("clock", 99, {}));
  return null;
}
/** Asks, answers, and says what came of it. */
const press = async (given: Parameters<typeof answer>[0], start: Partial<Parameters<typeof settingsBeforeBuild>[0]> = {}) => {
  log.length = 0;
  const said = settingsBeforeBuild({ open: () => log.push("open"), add: sentence => log.push(sentence), ...start })!().catch((reason: Error) => reason.message);
  const question = openQuestion()!;
  await act(async () => answer(given)); await turns();
  return { question, started: await said };
};

it("has nothing to ask while the project holds every setting, whatever another panel holds", async () => {
  function Other() { useUnsaved("Design suite: tool choices", true, "suite", { changes: ["x"], apply: async () => true, show: () => undefined }); useUnsaved("Notes", true, "flow"); return null; }
  await mount(<Other />);
  expect(settingsBeforeBuild(quiet)).toBeNull();
});

it("puts one form after the other into the project, first the one that can still ask, each with what the one before it saved, and then lets the build start", async () => {
  await mount(<Page />);
  const { question, started } = await press("yes");
  expect(question).toMatchObject({ title: "Use your changes in this build?", list: ["density: 45 instead of 40", "clock: 12 instead of 10"], yes: "Apply and build", other: "Build without them", no: "Go back",
    message: "In ASIC flow, these settings are changed but not applied. The build would use the old values." });
  expect(log).toEqual(['save {"clock":12,"density":40}', 'save {"clock":12,"density":45}']);
  expect(started).toBe(true);
  expect(unsavedWork("flow")).toEqual([]);
});

it("starts without the changes, or not at all, and changes nothing then", async () => {
  await mount(<Page />);
  expect((await press("other")).started).toBe(true);
  expect((await press("no")).started).toBe(false);
  expect(log).toEqual([]); expect(openForms("flow")).toHaveLength(2);
});

it("starts nothing when a form was not saved, leaves the forms after it alone, and says so", async () => {
  await mount(<Page first={{ apply: async () => false }} />);
  expect((await press("yes")).started).toBe(false);
  expect(log).toEqual(["No build was started."]);
  expect((await press("yes", { what: "check" })).started).toBe(false);
  expect(log).toEqual(["No check was started."]);
});

it("says what is in the project already when a later form was not saved", async () => {
  await mount(<Page second={{ apply: async () => false }} />);
  expect((await press("yes")).started).toBe(false);
  expect(log).toEqual(['save {"clock":12,"density":40}', "Already in the project: clock. The rest is not, and no build was started."]);
});

it("asks for a block only about what its build reads, and leaves the rest alone", async () => {
  await mount(<Page />);
  const { question, started } = await press("yes", { block: true });
  expect(question).toMatchObject({ list: ["density: 45 instead of 40"], message: "In ASIC flow, this setting is changed but not applied. The build would use the old value." });
  expect(started).toBe(true);
  expect(log).toEqual(['save {"clock":10,"density":45}']);
  expect(settingsBeforeBuild({ ...quiet, block: true })).toBeNull();
  expect(settingsBeforeBuild(quiet)).not.toBeNull();
});

it("does not believe a form that says it is saved while the project still differs", async () => {
  await mount(<Page first={{ apply: async () => true }} />);
  vi.useFakeTimers();
  const said = settingsBeforeBuild(quiet)!().catch((reason: Error) => reason.message);
  await act(async () => answer("yes"));
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  expect(await said).toBe("The changes in ASIC flow are not in the project, so nothing was started. Look at them there.");
});

it("offers the field instead of the build when something in it is wrong", async () => {
  await mount(<Page second={{ mistake: "Density: Write a number.", changes: [] }} />);
  const { question, started } = await press("yes");
  expect(question).toMatchObject({ yes: "Show the field", other: "Build without them", list: ["Density: Write a number.", "clock: 12 instead of 10"] });
  expect(question.message).toContain("A field has a mistake. Correct it first, then you can apply the changes.");
  expect(started).toBe(false);
  expect(log).toEqual(["open", "show density"]);
});

it("says of a field with a mistake only the mistake, not the number that the form still has", async () => {
  await mount(<Page second={{ mistake: "density: Write a number." }} />);
  expect((await press("no")).question.list).toEqual(["density: Write a number.", "clock: 12 instead of 10"]);
});

it("does not offer to apply what has to wait for a build that runs", async () => {
  await mount(<Page first={{ wait: "A build is running" }} second={{ wait: "A build is running" }} />);
  const { question, started } = await press("yes");
  expect(question.yes).toBe("Build without them"); expect(question.other).toBeUndefined();
  expect(question.message).toContain("A build is running. You can apply them when it has ended.");
  expect(started).toBe(true); expect(log).toEqual([]);
});

it("uses the words of a timing check, and says when the chip with the old value is there already", async () => {
  function One() { useUnsaved("ASIC flow settings", true, "flow", { changes: ["Clock period: 12 ns instead of 10 ns"], apply: async () => true, show: () => undefined }); return null; }
  await mount(<One />);
  expect((await press("no", { what: "check" })).question).toMatchObject({ title: "Use your changes in this check?", yes: "Apply and check", other: "Check without it" });
  expect((await press("no", { what: "experiment" })).question).toMatchObject({ title: "Use your changes in this experiment?", yes: "Apply and start", other: "Start without it",
    message: "In ASIC flow, this setting is changed but not applied. The experiment would use the old value." });
  const { question } = await press("no", { built: true });
  expect(question.other).toBe("Build without it");
  expect(question.message).toBe("In ASIC flow, this setting is changed but not applied. The build would use the old value. The chip with the old value is built already.");
});

it("knows the forms of a panel whose page is taken out of the window, as behind another tab, and puts the cursor in when it is back", async () => {
  const { host } = await mount(<><Page /><details><input aria-label="Clock period" /></details></>);
  host.remove();
  expect(settingsBeforeBuild(quiet)).not.toBeNull();
  const field = fieldOf(host, "Clock period: Write a number, for example 10.")!;
  leadTo(field);
  expect(document.activeElement).toBe(document.body);
  document.body.append(host);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
  expect(document.activeElement).toBe(field);
  expect(field.closest("details")!.open).toBe(true);
});

it("takes what the project changed into a form and leaves the rest of it as typed", () => {
  expect(withSaved({ A: 1, B: 45, C: 7 }, { A: 1, B: 40 }, { A: 2, B: 40, D: 5 })).toEqual({ A: 2, B: 45, C: 7, D: 5 });
  expect(withSaved({ A: 3, B: 45 }, { A: 1, B: 40 }, { B: 40 })).toEqual({ B: 45 });
});
