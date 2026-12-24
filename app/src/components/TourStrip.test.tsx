// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkCardShown, useCheckWish } from "../ide/checkWish";
import { closeDoc, useDocRequest } from "../ide/docs";
import { LESSONS } from "../learning/ideLessons";
import { aResult, aRun, plainFacts } from "../learning/tourFacts.fixture";
import type { TourFacts } from "../learning/tourFacts";
import { createTour } from "../learning/tourStore";
import { TourStrip } from "./TourStrip";

// Vitest replaces CSS imports with an empty string, so the file is read from disk. Node built-ins have no types here.
// @ts-ignore
const { readFileSync } = await import("node:fs");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let end: (() => Promise<void>) | undefined;
afterEach(async () => { await end?.(); end = undefined; closeDoc(); checkCardShown(); });

async function strip(lesson: string | null, facts: Partial<TourFacts> = {}, around: (strip: ReactNode) => ReactNode = item => item) {
  const tour = createTour(() => undefined), execute = vi.fn();
  // The storage is refused here: keep that note out of the way of the tests that are not about it.
  tour.publish(plainFacts(facts), execute);
  if (lesson) tour.start(lesson);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(around(<TourStrip from={tour} />)));
  end = async () => { await act(async () => root.unmount()); host.remove(); };
  const button = (name: string) => [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name);
  return {
    host, tour, execute, button,
    click: async (name: string) => act(async () => { const found = button(name); if (!found) throw new Error(`no button ${name}`); found.focus(); found.click(); }),
    now: async (next: Partial<TourFacts>) => act(async () => tour.publish(plainFacts({ ...facts, ...next }), execute)),
    say: () => host.querySelector(".tour-say")?.textContent,
    state: () => host.querySelector(".tour-state")?.textContent,
    lines: () => host.querySelectorAll('[role="status"]').length,
    /** The button that goes on, whatever its word is. */
    primary: () => host.querySelector<HTMLButtonElement>(".tour-actions .tour-forward")!,
    /** The words of the buttons that stand out. */
    strong: () => [...host.querySelectorAll('.tour-actions [data-variant="primary"]')].map(item => item.textContent),
  };
}
const bench = { simulation: {} } as unknown as TourFacts["descriptor"];

describe("the strip", () => {
  it("is not there without a lesson, and goes when it is closed", async () => {
    const none = await strip(null);
    expect(none.host.textContent).toBe("");
    await end!();
    const { host, click, tour } = await strip("window");
    expect(host.querySelector('section[aria-label="Current lesson"]')).not.toBeNull();
    expect(host.textContent).toContain("Step 1 of 7");
    await click("Close the lesson");
    expect(host.textContent).toBe("");
    expect(tour.view().record).toMatchObject({ open: false, lesson: "window", step: "window.palette" });
  });
  it("has one live line, and recognises a step without moving the focus", async () => {
    const { host, lines, now, state, primary } = await strip("window");
    const field = document.createElement("input"); document.body.append(field); field.focus();
    expect(lines()).toBe(1);
    expect(host.querySelector('[role="status"]')!.getAttribute("aria-atomic")).toBe("false");
    expect(state()).toBe("Not done yet.");
    const button = primary();
    expect(button.textContent).toBe("Skip step");
    await now({ dialogs: ["palette"] });
    expect(state()).toBe("Done.");
    await now({});
    expect(state()).toBe("Done.");
    expect(primary()).toBe(button);                // the same button, with another word
    expect(button.textContent).toBe("Continue");
    expect(document.activeElement).toBe(field);
    expect(lines()).toBe(1);
    field.remove();
  });
  it("goes on with one button and keeps the focus on it; a button that goes away hands the focus over", async () => {
    const { click, primary, say, button, state } = await strip("window");
    await click("Skip step");
    expect(say()).toBe("Open Main menu at the top left and read Help.");
    expect(document.activeElement).toBe(primary());
    expect(state()).toBe("The window cannot see this. Tell it when you are done.");
    expect(primary().textContent).toBe("I did this");
    await click("Skip step");                       // the second button of a step that only the person can judge
    expect(button("Skip step")).toBe(primary());
    expect(document.activeElement).toBe(primary());
    await click("Go back"); await click("Go back");
    expect(button("Go back")).toBeUndefined();      // the first step has nothing before it
    expect(document.activeElement).toBe(primary());
  });
  it("the button that helps stands out, and skipping stays quiet until there is something to say", async () => {
    const { click, now, strong, button, primary } = await strip("window");
    expect(strong()).toEqual(["Show me"]);
    expect(button("Skip step")!.dataset.variant).toBe("ghost");
    await now({ dialogs: ["palette"] });
    expect(strong()).toEqual(["Continue"]);
    await click("Continue");
    expect(strong()).toEqual(["I did this"]);
    await click("I did this"); await click("Skip step");
    expect(primary().textContent).toBe("Skip step");  // the zoom keys, in a browser: nothing here can help
    expect(strong()).toEqual([]);
    expect(document.activeElement).toBe(primary());
    await end!();
    const without = await strip("simulate", { simulator: false });
    expect(without.strong()).toEqual(["Examples"]);
    await without.now({ simulator: false, descriptor: bench }); await without.click("Skip step");
    expect(without.strong()).toEqual(["Set up tools"]);
  });
  it("keeps its height: every note stands in the line of the state, and the rows depend on the width alone", async () => {
    const { host, click, now } = await strip("simulate");
    const line = () => host.querySelector(".tour-now .tour-line")!.textContent;
    expect(line()).toMatch(/^This step needs a project with RTL code\.A sample that fits: Counter Lab\./);
    await now({ descriptor: bench });
    while (host.textContent!.includes("Step ")) await click(host.querySelector(".tour-forward")!.textContent!);
    expect(line()).toMatch(/^This is guided practice, not a scored pass\./);
    expect([...host.querySelectorAll(".tour-note")].filter(note => !note.closest(".tour-line"))).toEqual([]);
    const css = (readFileSync("src/components/tour-strip.css", "utf8") as string).replace(/\r/g, "");
    expect(css).toMatch(/\.tour-now \{[^}]*min-height: calc\(1\.4 \* \(var\(--fs-body\) \+ var\(--fs-caption\)\)\)/);
    expect(css).toMatch(/@container [^{]*\(max-width: \d+px\) \{ \.tour-actions \{ flex: 1 1 100%/);
    expect(css).not.toMatch(/\.tour-note \{[^}]*flex/);
  });
  it("a name in a text is drawn bold and not with stars", async () => {
    const { host, click } = await strip("window");
    await click("Skip step");
    expect(host.querySelector(".tour-say b")!.textContent).toBe("Main menu");
    expect(host.textContent).not.toContain("**");
  });
  it("Show me runs the command behind it; it is missing where there is none", async () => {
    const { click, execute, button } = await strip("window");
    await click("Show me");
    expect(execute).toHaveBeenCalledWith("palette.open");
    await click("Skip step");
    expect(button("Show me")).toBeUndefined();
    await click("All lessons");
    expect(execute).toHaveBeenLastCalledWith("help.learn");
  });
  it("Show me names the card of the checks panel that the step is about, and nothing for the other steps", async () => {
    function Wish() { return <output>{useCheckWish()?.card ?? "none"}</output>; }
    const { host, click, execute, tour } = await strip("check", { project: "p", descriptor: { design: {} } as unknown as TourFacts["descriptor"] }, item => <><Wish />{item}</>);
    await click("Show me");
    expect(host.querySelector("output")!.textContent).toBe("none");
    while (tour.view().step!.id !== "check.reset") await click("Skip step");
    await click("Show me");
    expect(execute).toHaveBeenLastCalledWith("tools.characterization");
    expect(host.querySelector("output")!.textContent).toBe("cdc");
  });
  it("explains a step and what to do when it does not work, and opens the help page in the window", async () => {
    function Page() { return <output>{useDocRequest()?.page ?? "none"}</output>; }
    const { host, click } = await strip("window", {}, item => <><Page />{item}</>);
    await click("If it does not work");
    const popup = document.querySelector('[role="dialog"][aria-label="If it does not work"]')!;
    expect(popup.textContent).toContain("A dialog in front keeps the keys");
    expect(popup.querySelector("b")!.textContent).toBe("Find an action");
    await click("Read more");
    expect(host.querySelector("output")!.textContent).toBe("workspace");
  });
});

describe("a step that cannot be done now", () => {
  it("names what the project must have, a sample that fits, and the way to it", async () => {
    const { host, state, click, execute, button, primary } = await strip("simulate");
    expect(state()).toBe("This step needs a project with RTL code.");
    expect(host.textContent).toContain("A sample that fits: Counter Lab.");
    expect(button("Show me")).toBeUndefined();
    await click("Examples");
    expect(execute).toHaveBeenCalledWith("file.examples");
    expect(primary().textContent).toBe("Skip step");
    await click("Skip step");
    expect(state()).toBe("This step needs a project with a testbench.");
  });
  it("says when the chip tools are missing, checked or out of reach; every other button still works", async () => {
    const { state, now, click, execute, button, say } = await strip("simulate", { descriptor: bench, simulator: false });
    await click("Skip step");
    expect(state()).toBe("This step needs the chip tools. They are not ready here.");
    expect(button("Show me")).toBeUndefined();
    await click("Set up tools");
    expect(execute).toHaveBeenCalledWith("tools.readiness");
    for (const name of ["About this step", "If it does not work", "Go back", "All lessons", "Close the lesson"]) expect(button(name)!.getAttribute("aria-disabled"), name).toBeNull();
    await now({ simulator: null }); expect(state()).toBe("Checking the tools…");
    await now({ simulator: null, online: false }); expect(state()).toBe("The service does not answer. Read the bar at the bottom.");
    await now({ simulator: true }); expect(state()).toBe("Not done yet.");
    await click("Skip step");
    expect(say()).toBe("Open Run output and read the last lines.");
  });
  it("follows a run: going, failed, passed", async () => {
    const { state, now, click, primary } = await strip("simulate", { descriptor: bench });
    await click("Skip step");
    await now({ runs: [aRun("s-1", "simulation", "running")] }); expect(state()).toBe("The run is going. You can go on working.");
    await now({ runs: [aRun("s-1", "simulation", "failed")], results: [aResult("simulation", "failed", { job: "s-1" })] }); expect(state()).toBe("The run failed.");
    await now({ runs: [aRun("s-0", "simulation", "succeeded")], results: [aResult("simulation", "passed", { job: "s-0", checked: false })] }); expect(state()).toBe("The run ended, but the test did not say whether it passed. This does not count.");
    expect(primary().textContent).toBe("Skip step");
    await now({ runs: [aRun("s-2", "simulation", "succeeded"), aRun("s-1", "simulation", "failed")], results: [aResult("simulation", "passed", { job: "s-2" })] }); expect(state()).toBe("Done.");
  });
  it("a browser cannot do the steps of the installed app", async () => {
    const { state, click } = await strip("window");
    for (let step = 0; step < 3; step++) await click("Skip step");
    expect(state()).toBe("This works only in the installed app.");
  });
});

describe("the end of a lesson", () => {
  it("counts, asks one question, claims no pass, and offers the next lesson on the same button", async () => {
    const { host, click, primary, lines, tour } = await strip("setup");
    await click("I did this");
    for (let step = 1; step < 5; step++) await click("Skip step");
    expect(primary().textContent).toBe("Skip step");
    await click("Skip step");
    expect(host.textContent).toContain("End of this lesson");
    expect(host.querySelector('[role="status"]')!.textContent).toMatch(/^1 of 6 steps done, 5 skipped\.This is guided practice, not a scored pass\./);
    expect(lines()).toBe(1);
    expect(document.activeElement).toBe(primary());
    await click("One question");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(LESSONS.find(lesson => lesson.id === "setup")!.question);
    // The answer comes only when it is asked for, and the question stays beside it.
    const setup = LESSONS.find(lesson => lesson.id === "setup")!, popup = () => document.querySelector('[role="dialog"]')!.textContent;
    expect(popup()).not.toContain(setup.answer);
    await click("Show the answer");
    expect(popup()).toContain(setup.question); expect(popup()).toContain(setup.answer);
    await click("Hide the answer");
    expect(popup()).not.toContain(setup.answer);
    await click("Next lesson");
    expect(tour.view().lesson?.id).toBe(LESSONS[LESSONS.findIndex(lesson => lesson.id === "setup") + 1].id);
  });
  it("the last step says Finish lesson when it is done, and the last lesson leads to the list", async () => {
    const { click, now, primary, execute } = await strip(LESSONS.at(-1)!.id);
    for (const _ of LESSONS.at(-1)!.steps.slice(1)) await click("Skip step");
    await now({ page: "firstChip" });
    expect(primary().textContent).toBe("Finish lesson");
    await click("Finish lesson");
    expect(primary().textContent).toBe("All lessons");
    await click("All lessons");
    expect(execute).toHaveBeenLastCalledWith("help.learn");
  });
});

describe("inside a dialog", () => {
  it("only one strip is drawn: the one of the window steps aside while the dialog is open", async () => {
    const tour = createTour(() => undefined), execute = vi.fn();
    tour.publish(plainFacts(), execute); tour.start("film");
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    end = async () => { await act(async () => root.unmount()); host.remove(); };
    const draw = async (open: boolean) => act(async () => { tour.publish(plainFacts({ dialogs: open ? ["microfabrication"] : [] }), execute);
      root.render(<><main><TourStrip from={tour} /></main>{open && <div className="dialog"><TourStrip inside="microfabrication" from={tour} /></div>}</>); });
    await draw(false);
    expect(host.querySelectorAll(".tour-strip")).toHaveLength(1);
    expect(host.querySelector("main .tour-strip")).not.toBeNull();
    await draw(true);
    expect(host.querySelectorAll(".tour-strip")).toHaveLength(1);
    expect(host.querySelector(".dialog .tour-strip .tour-state")!.textContent).toBe("Done.");
    // Nothing there opens something behind the dialog.
    const names = [...host.querySelectorAll(".dialog button")].map(item => item.textContent);
    for (const name of ["Show me", "New project", "Examples", "Set up tools", "All lessons"]) expect(names).not.toContain(name);
    await act(async () => tour.start("window"));
    expect(host.querySelector(".dialog .tour-strip")).toBeNull();
    expect(host.querySelector("main .tour-strip")).not.toBeNull();
  });
});

describe("where the focus goes", () => {
  it("Go to the current lesson step takes it in, also when the strip was closed; closing brings it back", async () => {
    const { host, tour, click } = await strip("window", {}, item => <><button>outside</button>{item}</>);
    const before = [...host.querySelectorAll("button")].find(item => item.textContent === "outside")!;
    await act(async () => before.focus());
    await act(async () => tour.focus());
    await vi.waitFor(() => expect(document.activeElement?.className).toBe("tour-strip"));
    await click("Close the lesson");
    expect(document.activeElement).toBe(before);
    await act(async () => tour.focus());
    await vi.waitFor(() => expect(document.activeElement?.className).toBe("tour-strip"));
  });
});

it("says once that the progress is not kept", async () => {
  const { host } = await strip("window");
  expect(host.querySelector(".tour-note")!.textContent).toBe("Your progress is not kept on this PC. The lessons still work.");
});
