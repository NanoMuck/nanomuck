// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LearningJourney } from "./LearningJourney";
import { LearningExperiment } from "./LearningExperiment";
import { nandEngine, nandIntro } from "../learning/nandAdapter";
import { LESSONS } from "../learning/ideLessons";
import { plainFacts } from "../learning/tourFacts.fixture";
import type { TourFacts } from "../learning/tourFacts";
import { createTour } from "../learning/tourStore";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fresh = () => createTour(() => undefined);
async function show(tour = fresh(), onStart?: () => void) {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<LearningJourney from={tour} onStart={onStart} />));
  const button = (text: string) => [...host.querySelectorAll("button")].find(item => item.textContent === text || item.querySelector("span")?.textContent === text);
  const click = async (text: string) => act(async () => { button(text)!.click(); });
  return { host, button, click, end: async () => { await act(async () => root.unmount()); host.remove(); } };
}

it("gives every lesson original concepts, recovery guidance and primary-source references", async () => {
  for (const lesson of LESSONS) {
    expect(lesson.concept.length).toBeGreaterThan(30);
    expect(lesson.question).toBeTruthy(); expect(lesson.steps.every(step => step.stuck.length > 20)).toBe(true);
    expect(lesson.references.length).toBeGreaterThan(0);
    expect(lesson.references.every(reference => reference.url.startsWith("https://"))).toBe(true);
  }
  const { host, button, click, end } = await show();
  try {
    await click("Make a project and edit a file");
    expect(host.textContent).not.toContain("The trash is a folder inside the project");
    await click("Show the answer");
    expect(host.textContent).toContain("The trash is a folder inside the project, and Restore last trashed item brings the file back.");
    await click("Find your way");
    expect(button("Show the answer")).toBeDefined(); // another lesson hides its own answer again
    await click("Make a project and edit a file");
    expect(host.querySelector('nav[aria-label="Mission references"] a')?.getAttribute("href")).toBe("https://www.nand2tetris.org/project01");
    await click("Thin film: process, device, coupon");
    expect(host.textContent).toContain("fabricationApproved=false");
    // Its way into the dialog is the first step.
    expect(LESSONS.find(lesson => lesson.id === "film")!.steps[0].go).toBe("tools.microfabrication");
    expect(host.querySelector(".learn-mission ol li")?.textContent).toContain("Microfabrication process");
    await click("From a finished design to a hand-in");
    expect(host.textContent).toContain("not fabrication certification");
  } finally { await end(); }
});

it("starts a lesson, says what it needs, and never claims a graded pass", async () => {
  const tour = fresh(), execute = vi.fn(), onStart = vi.fn();
  tour.publish(plainFacts({ project: null, descriptor: null, files: [], file: null, runtime: false }), execute);
  const { host, button, click, end } = await show(tour, onStart);
  try {
    expect(host.textContent).toContain("not a scored pass");
    expect(host.querySelector('[role="note"]')).toBeNull();      // the first lesson needs nothing
    await click("Run a simulation, break it, repair it");
    expect(host.querySelector('[role="note"]')!.textContent).toBe("Needs a project with a testbench. Counter Lab fits: create it first.");
    expect(host.textContent).toContain("which are not ready on this PC. You can skip them.");
    await click("Examples");
    expect(execute).toHaveBeenCalledWith("file.examples"); expect(onStart).toHaveBeenCalledTimes(1);
    // The need is told, not enforced: the strip says it again at the step.
    await click("Start this lesson");
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(tour.view()).toMatchObject({ record: { open: true }, step: { id: "simulate.bench" } });
    await act(async () => { tour.pass(); tour.publish(plainFacts({ descriptor: { simulation: {} } as never }), execute); });
    expect(host.querySelector('[role="note"]')).toBeNull();
    expect(button("Run a simulation, break it, repair it")!.querySelector("small")!.textContent).toBe("0 of 10 steps done, 1 skipped");
    expect(host.querySelector(".learn-mission ol li")!.textContent).toContain("· skipped");
    await click("Continue this lesson");
    expect(tour.view().step?.id).toBe("simulate.run");
    await click("Start again from step 1");
    expect(tour.view().step?.id).toBe("simulate.bench");
    expect(button("Start again from step 1")).toBeUndefined();
  } finally { await end(); }
});

it("says what to do in the open project when no new sample would help", async () => {
  const tour = fresh(), descriptor = (more: object) => ({ schemaVersion: 1, name: "One", ...more }) as unknown as TourFacts["descriptor"];
  tour.publish(plainFacts({ runs: [], descriptor: descriptor({ simulation: {} }) }), vi.fn());
  const { host, button, click, end } = await show(tour, vi.fn());
  try {
    await click("Find, compare and review results");
    expect(host.querySelector('[role="note"]')!.textContent).toBe("Needs a project with a finished run. Run a simulation or a build in this project first. The lesson Run a simulation, break it, repair it shows how.");
    expect(button("Examples") ?? button("New project")).toBeUndefined();
    // A project with nothing to run cannot do that: there the way is a new project.
    await act(async () => { tour.publish(plainFacts({ runs: [], descriptor: descriptor({}) }), vi.fn()); });
    expect(host.querySelector('[role="note"]')!.textContent).not.toContain("in this project first");
    expect(button("Examples")).toBeDefined();
    await act(async () => { tour.publish(plainFacts({ project: null, runs: null }), vi.fn()); });
    expect(host.querySelector('[role="note"]')!.textContent).toContain("create it first, then run it.");
    expect(button("Examples")).toBeDefined();
  } finally { await end(); }
});

it("names the samples of a lesson that New project offers, and no other", async () => {
  const { host, click, end } = await show();
  try {
    await click("Digital and analog together"); // the lesson also knows "pwm-analog-chip", which is in the source only
    expect([...host.querySelectorAll(".tour-samples li")].map(row => row.textContent)).toEqual(["PWM to Analog Lab", "Sine DAC Lab"]);
  } finally { await end(); }
});

it("checks actual predictions, invalidates stale feedback and inspects real net connections", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const render = async (a: 0 | 1, b: 0 | 1) => act(async () => root.render(<LearningExperiment lesson={nandIntro} source={nandIntro.starter} pins={{ a, b }} live={nandEngine.evaluateChip(nandIntro.starter, { a, b })} />));
  const click = async (text: string) => act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === text)!.click(); });
  try {
    await render(0, 0);
    expect([...host.querySelectorAll("button")].find(button => button.textContent === "Check my prediction")!.disabled).toBe(true);
    await click("1"); await click("Check my prediction");
    expect(host.querySelector('[role="status"]')!.textContent).toContain("matches your circuit");
    await render(1, 1); expect(host.querySelector('[role="status"]')).toBeNull();
    await click("Check my prediction"); expect(host.querySelector('[role="status"]')!.textContent).toContain("different");
    const picker = host.querySelector("select")!;
    const outputNet = nandEngine.evaluateChip(nandIntro.starter, { a: 1, b: 1 }).trace[0].connections!.out;
    await act(async () => { picker.value = outputNet; picker.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelector('[aria-label="Selected wire connections"]')!.textContent).toContain("out=0");
    await act(async () => root.render(<LearningExperiment lesson={nandIntro} source="broken" pins={{ a: 1, b: 1 }} live={null} />));
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.textContent).toContain("Fix the circuit");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("in the desktop window each reference opens in the person's browser", async () => {
  const invoke = vi.fn(async (..._: unknown[]) => undefined);
  Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
  const { host, click, end } = await show();
  try {
    for (const lesson of LESSONS) {
      await click(lesson.title);
      const links = [...host.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Mission references"] a')];
      expect(links.map(link => link.getAttribute("href"))).toEqual(lesson.references.map(reference => reference.url));
      for (const link of links) {
        invoke.mockClear();
        await act(async () => link.click());
        await vi.waitFor(() => expect(invoke.mock.calls[0]?.slice(0, 2)).toEqual(["open_web", { address: link.getAttribute("href") }]));
      }
    }
  } finally { await end(); delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; }
});
