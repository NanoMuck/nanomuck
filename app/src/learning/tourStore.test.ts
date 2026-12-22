import { describe, expect, it, vi } from "vitest";
import { LESSONS, lessonOf } from "./ideLessons";
import { aResult, aRun, plainFacts } from "./tourFacts.fixture";
import { countLesson, createTour, emptyTour, lessonAfter, loadTour, TOUR_DAMAGED_KEY, TOUR_KEY } from "./tourStore";

function shelf(first: Record<string, string> = {}) {
  const kept = new Map(Object.entries(first));
  const setItem = vi.fn((key: string, value: string) => { kept.set(key, value); });
  return { getItem: (key: string) => kept.get(key) ?? null, setItem, read: () => JSON.parse(kept.get(TOUR_KEY)!), kept };
}
const made = (storage = shelf()) => { let tick = 0; return { storage, tour: createTour(() => storage, () => `t${++tick}`) }; };
const nothing = () => undefined;

describe("the saved place", () => {
  it("is empty without storage, and a damaged or newer text is reported and handed back", () => {
    expect(loadTour(undefined)).toEqual({ record: emptyTour() });
    for (const raw of ["{", "[]", JSON.stringify({ schemaVersion: 2, steps: {} }), JSON.stringify({ schemaVersion: 1 })]) {
      const found = loadTour({ getItem: () => raw });
      expect(found.record).toEqual(emptyTour());
      expect(found.damaged).toBe(raw);
      expect(found.problem).toMatch(/A copy is kept/);
    }
    expect(loadTour({ getItem: () => { throw new Error("denied"); } }).problem).toMatch(/could not be read/);
  });
  it("keeps the names of steps this version does not know, and drops entries that are none", () => {
    const steps = { "future.step": { state: "seen", at: "t" }, "window.palette": { state: "said", at: "t" }, broken: { state: "passed" }, other: 3 };
    const { record } = loadTour({ getItem: () => JSON.stringify({ schemaVersion: 1, open: true, lesson: "window", step: "window.keys", steps }) });
    expect(Object.keys(record.steps)).toEqual(["future.step", "window.palette"]);
    expect(record).toMatchObject({ open: true, lesson: "window", step: "window.keys" });
  });
  it("a lesson that is gone closes the strip, a step that is gone starts the lesson at its first one", () => {
    expect(loadTour({ getItem: () => JSON.stringify({ schemaVersion: 1, open: true, lesson: "gone", step: "gone.one", steps: {} }) }).record).toMatchObject({ open: false, lesson: null });
    expect(loadTour({ getItem: () => JSON.stringify({ schemaVersion: 1, open: true, lesson: "window", step: "window.gone", steps: {} }) }).record.step).toBe("window.palette");
  });
  it("copies a damaged text to a second place before anything is written over it", () => {
    const { tour, storage } = made(shelf({ [TOUR_KEY]: "{broken" }));
    expect(tour.view().problem).toMatch(/A copy is kept/);
    expect(storage.setItem).not.toHaveBeenCalled();
    tour.start("window");
    expect(storage.kept.get(TOUR_DAMAGED_KEY)).toBe("{broken");
    expect(storage.read().lesson).toBe("window");
  });
  it("a refused storage costs the memory and not the lesson", () => {
    for (const storage of [() => undefined, () => { throw new Error("denied"); }, () => ({ getItem: () => null, setItem: () => { throw new Error("quota"); } })]) {
      const tour = createTour(storage);
      tour.start("window"); tour.pass();
      expect(tour.view().step?.id).toBe("window.menu");
      expect(tour.view().problem).toMatch(/not kept on this PC/);
    }
  });
});

describe("a lesson", () => {
  it("recognises a step once, keeps it when the window goes on, and writes only then", () => {
    const { tour, storage } = made();
    tour.publish(plainFacts(), nothing);
    tour.start("window");
    const writes = storage.setItem.mock.calls.length;
    expect(tour.view().state).toEqual({ is: "open" });
    tour.publish(plainFacts({ stage: "simulate" }), nothing);
    expect(storage.setItem).toHaveBeenCalledTimes(writes);
    tour.publish(plainFacts({ dialogs: ["palette"] }), nothing);
    expect(tour.view().state).toEqual({ is: "done", how: "now" });
    expect(storage.read().steps["window.palette"]).toEqual({ state: "seen", at: "t1" });
    tour.publish(plainFacts(), nothing);
    expect(tour.view().state).toEqual({ is: "done", how: "now" });
    expect(storage.setItem).toHaveBeenCalledTimes(writes + 1);
  });
  it("notes how each step ended: seen, said, skipped", () => {
    const { tour, storage } = made();
    tour.publish(plainFacts(), nothing);
    tour.start("window");
    tour.publish(plainFacts({ dialogs: ["palette"] }), nothing);
    tour.pass();            // palette: seen
    tour.pass("said");      // menu: the person says so
    tour.pass();            // look: passed over
    expect(tour.view().step?.id).toBe("window.zoom");
    expect(Object.fromEntries(Object.entries(storage.read().steps).map(([id, step]) => [id, (step as { state: string }).state]))).toEqual({ "window.palette": "seen", "window.menu": "said", "window.look": "skipped" });
    expect(countLesson(lessonOf("window")!, tour.view().record)).toEqual({ seen: 1, said: 1, skipped: 1, left: 4, total: 7 });
    tour.back();
    expect(tour.view().step?.id).toBe("window.look");
    expect(tour.view().state).toEqual({ is: "open" });
  });
  it("a second visit remembers; doing it after it was skipped counts", () => {
    const { tour } = made();
    tour.publish(plainFacts(), nothing);
    tour.start("window"); tour.pass("said"); tour.back();
    expect(tour.view().state).toEqual({ is: "done", how: "before" });
    tour.pass(); tour.pass(); tour.back();      // menu was skipped
    tour.pass("said");
    expect(tour.view().record.steps["window.menu"].state).toBe("said");
  });
  it("what was so already is called so, and is seen when the person goes on", () => {
    const { tour } = made();
    tour.publish(plainFacts({ panels: ["overview"] }), nothing);
    tour.start("panels"); tour.pass();
    expect(tour.view()).toMatchObject({ step: { id: "panels.overview" }, state: { is: "done", how: "already" } });
    expect(tour.view().record.steps["panels.overview"]).toBeUndefined();
    tour.pass();
    expect(tour.view().record.steps["panels.overview"].state).toBe("seen");
  });
  it("ends after its last step, goes back from the end, and starts again without the other lessons' steps", () => {
    const { tour, storage } = made();
    tour.start("window"); tour.pass("said");
    tour.start("setup");
    const steps = lessonOf("setup")!.steps;
    for (const _ of steps) tour.pass();
    expect(tour.view()).toMatchObject({ lesson: { id: "setup" }, step: null });
    expect(storage.read()).toMatchObject({ open: true, lesson: "setup", step: null });
    tour.pass();
    expect(tour.view().step).toBeNull();
    tour.back();
    expect(tour.view().step?.id).toBe(steps.at(-1)!.id);
    tour.again("setup");
    expect(tour.view().step?.id).toBe("setup.status");
    expect(Object.keys(tour.view().record.steps)).toEqual(["window.palette"]);
  });
  it("opens where it was left; another lesson opens at its first step that is not done", () => {
    const { tour } = made();
    tour.start("window"); tour.pass(); tour.pass();
    tour.close();
    expect(tour.view().record.open).toBe(false);
    tour.start("window");
    expect(tour.view().step?.id).toBe("window.look");
    tour.start("setup"); tour.start("window");
    expect(tour.view().step?.id).toBe("window.look");
    tour.start("no-such-lesson");
    expect(tour.view().lesson?.id).toBe("window");
  });
  it("after a restart the place is back, and the first settled window is the starting point", () => {
    const storage = shelf();
    const first = createTour(() => storage);
    first.start("simulate"); first.pass();
    const second = createTour(() => storage);
    const passed = plainFacts({ descriptor: { simulation: {} } as never, runs: [aRun("s-1", "simulation", "succeeded")], results: [aResult("simulation", "passed")] });
    second.publish({ ...passed, settled: false, project: null, descriptor: null }, nothing);
    expect(second.view()).toMatchObject({ record: { open: true }, step: { id: "simulate.run" }, state: { is: "waiting" } });
    second.publish(passed, nothing);
    expect(second.view().state).toEqual({ is: "done", how: "already" });
    // The same step, with the run that ended while the app was closed told one moment after the project.
    const third = createTour(() => storage);
    third.publish({ ...passed, runs: null, results: null }, nothing);
    expect(third.view().state).toEqual({ is: "open" });
    third.publish(passed, nothing);
    expect(third.view().state).toEqual({ is: "done", how: "already" });
  });
  it("runs a command through the window, and asks for the focus when told", () => {
    const { tour } = made(), execute = vi.fn();
    tour.publish(plainFacts(), execute); tour.execute("help.tools");
    expect(execute).toHaveBeenCalledWith("help.tools");
    const before = tour.focusAsked();
    expect(tour.focus()).toBe(false);
    tour.start("window"); tour.close();
    expect(tour.focus()).toBe(true);
    expect(tour.focusAsked()).toBe(before + 1);
    expect(tour.view().record.open).toBe(true);
  });
  it("tells its listeners only when something changed", () => {
    const { tour } = made(), listener = vi.fn();
    tour.publish(plainFacts(), nothing);
    const stop = tour.subscribe(listener), view = tour.view();
    const same = plainFacts();
    tour.publish({ ...tour.view().facts! }, nothing);
    expect(listener).not.toHaveBeenCalled();
    expect(tour.view()).toBe(view);
    tour.publish({ ...same, stage: "review" }, nothing);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    tour.publish({ ...same, stage: "write" }, nothing);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

it("stores nothing about the project", () => {
  const { tour, storage } = made();
  tour.publish(plainFacts({ project: "C:/secret/plan/plan.sbproj", file: "src/secret.sv" }), nothing);
  for (const lesson of LESSONS) { tour.start(lesson.id); tour.publish(plainFacts({ project: "C:/secret/plan/plan.sbproj", file: "src/secret.sv", dialogs: ["palette"], output: "secret.vcd" }), nothing); for (const _ of lesson.steps) tour.pass(); }
  expect([...storage.kept.keys()]).toEqual([TOUR_KEY]);
  expect(storage.kept.get(TOUR_KEY)).not.toMatch(/secret/);
  expect(Object.keys(storage.read()).sort()).toEqual(["lesson", "open", "schemaVersion", "step", "steps"]);
});

it("the next lesson is the next one of the list", () => {
  expect(lessonAfter(LESSONS[0])).toBe(LESSONS[1]);
  expect(lessonAfter(LESSONS.at(-1)!)).toBeNull();
});
