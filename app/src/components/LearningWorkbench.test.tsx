// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GateLesson, LearningEngine } from "../learning/contract";
import { nandEngine, nandIntro, nandLessons } from "../learning/nandAdapter";
import { STORAGE_KEY } from "../learning/progress";
import { OFFICIAL_LICENSE, OFFICIAL_SITE, OFFICIAL_WEB_IDE } from "../learning/roadmap";
import { LearningWorkbench, hdlFileName } from "./LearningWorkbench";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, storage: { getItem: (key: string) => data[key] ?? null, setItem: vi.fn((key: string, value: string) => { data[key] = value; }),
    removeItem: (key: string) => { delete data[key]; }, clear: () => undefined, key: () => null, length: 0 } as unknown as Storage };
}
let root: Root | null = null;
async function mount(element: React.ReactElement) {
  const host = document.createElement("div"); document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  return host;
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });
const button = (host: HTMLElement, text: string | RegExp) => [...host.querySelectorAll("button")].find(item => typeof text === "string" ? item.textContent === text : text.test(item.textContent ?? ""))!;
async function type(area: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("learning workbench (real engine)", () => {
  it("resumes an existing selected lab without replacing the learner's draft", async () => {
    const draft = "CHIP Not { IN in; OUT out; PARTS: } // my draft";
    const { storage, data } = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ schemaVersion: 1, selected: "not", drafts: { not: draft }, passes: {}, hintsShown: {} }) });
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
    expect(host.querySelector('[aria-label="Digital design orientation"]')).toBeNull();
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="HDL source"]')?.value).toBe(draft);
    expect(JSON.parse(data[STORAGE_KEY]).drafts.not).toBe(draft);
  });
  it("runs the NAND explorer live: toggles change the output and the gate trace", async () => {
    const { storage } = memoryStorage();
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
    expect(host.textContent).toContain("Learning only");
    expect(host.querySelector('[aria-label="Digital design orientation"]')).not.toBeNull();
    await act(async () => { host.querySelector<HTMLInputElement>('input[value="1"]')!.click(); });
    await act(async () => { button(host, "Check prediction").click(); });
    expect(host.textContent).toContain("Try again");
    await act(async () => { host.querySelector<HTMLInputElement>('input[value="0"]')!.click(); });
    await act(async () => { button(host, "Check prediction").click(); });
    expect(host.textContent).toContain("Correct. Both inputs");
    await act(async () => { button(host, "Start NAND explorer").click(); });
    const output = () => host.querySelector('[aria-label="Output out"]')!.textContent;
    expect(output()).toBe("?");                                      // a=0, b=0: first the prediction, then the answer
    await act(async () => { button(host, "Show the answer").click(); });
    expect(output()).toBe("1");
    const parts = [...host.querySelector(".learn-live")!.children].map(part => part.className);
    expect(parts.indexOf("learn-toggles")).toBeLessThan(parts.indexOf("learn-outputs"));        // switch and result stand first, beside the editor
    expect(parts.indexOf("learn-outputs")).toBeLessThan(parts.indexOf("learn-experiment"));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Input a is 0"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Input b is 0"]')!.click(); });
    expect(output()).toBe("?");
    await act(async () => { button(host, "Show the answer").click(); });
    expect(output()).toBe("0");                                      // only 1,1 gives 0
    expect(host.querySelector(".learn-trace")!.textContent).toContain("=");   // pin=net wiring shown
    expect(host.querySelectorAll(".learn-table tbody tr")).toHaveLength(4);
    expect(host.querySelector(".row-current")).not.toBeNull();
  });

  it("keeps the answer of the explorer back until the prediction is checked, in every place that shows it", async () => {
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={memoryStorage().storage} />);
    await act(async () => { button(host, "Start NAND explorer").click(); });
    const tile = () => host.querySelector(".learn-outputs > div")!;
    const rows = () => [...host.querySelectorAll(".learn-table tbody tr")].map(row => [...row.children].slice(0, 4).map(cell => cell.textContent).join(""));
    const picture = () => host.querySelector(".learn-gate-cards svg")!;
    const closed = () => {
      expect(tile().textContent).toBe("out?expected ?");
      expect(tile().className).toBe("");
      expect(picture().getAttribute("aria-label")).toMatch(/output \?$/);
      expect([...picture().querySelectorAll("text")].at(-1)!.textContent).toBe("?");
      expect(picture().querySelectorAll(".bit-high, .bit-low")).toHaveLength(2);      // the two inputs; the wire behind the gate tells nothing
      expect(host.querySelector(".learn-trace")).toBeNull();
    };
    const press = async (name: string) => { await act(async () => { (host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`) ?? button(host, name)).click(); }); };
    closed();
    expect(rows()).toEqual(["00??", "01??", "10??", "11??"]);
    expect(host.querySelector(".learn-table [aria-label='row matches']")).toBeNull();
    const wires = host.querySelector<HTMLSelectElement>('[aria-label="Inspect learning wire"]')!;
    await act(async () => { wires.value = "NandExplorer/out"; wires.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.querySelector('[aria-label="Selected wire connections"]')!.textContent).toContain("out=?");
    await press("Predict out 1");
    closed();
    await press("Check my prediction");
    expect(host.textContent).toContain("Your prediction matches your circuit.");
    expect(tile().textContent).toBe("out1expected 1");
    expect(picture().getAttribute("aria-label")).toMatch(/output 1$/);
    expect(host.querySelector('[aria-label="Selected wire connections"]')!.textContent).toContain("out=1");
    expect(host.querySelector(".learn-trace")).not.toBeNull();
    expect(rows()).toEqual(["0011", "01??", "10??", "11??"]);
    // Other inputs are a new question; a row that was checked stays open.
    await press("Input a is 0");
    closed();
    expect(rows()).toEqual(["0011", "01??", "10??", "11??"]);
    expect(button(host, "Show the answer")).toBeDefined();
    await press("Input a is 1");
    expect(tile().textContent).toBe("out1expected 1");
    expect(button(host, "Show the answer")).toBeUndefined();
    // The labs that are checked show what their circuit does at once, as before.
    await act(async () => { button(host, /^Turn a bit upside down/).click(); });
    expect(tile().textContent).toBe("out?expected 1");
    expect(button(host, "Show the answer")).toBeUndefined();
    const area = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HDL source"]')!;
    await type(area, area.value.replace("PARTS:", "PARTS:\n    Nand(a=in, b=false, out=out);"));
    expect(tile().textContent).toBe("out1expected 1");
    expect(host.querySelector(".learn-trace")).not.toBeNull();
  });

  it("shows a failing exercise row by row, with the engine's error for broken HDL", async () => {
    const { storage, data } = memoryStorage();
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
    await act(async () => { button(host, /^Turn a bit upside down/).click(); });
    expect(host.querySelector(".learn-status")!.textContent).toBe("Not started");
    const area = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HDL source"]')!;
    // A wrong circuit that gives nothing away: out is always 1, so the in=1 row differs.
    await type(area, area.value.replace("PARTS:", "PARTS:\n    Nand(a=in, b=false, out=out);"));
    expect(host.querySelector(".learn-status")!.textContent).toBe("Not passing yet");
    expect(host.querySelector(".learn-table h3")!.textContent).toContain("1 of 2 rows differ");
    expect(host.querySelectorAll(".row-bad")).toHaveLength(1);
    expect(JSON.parse(data[STORAGE_KEY]).drafts.not).toContain("Nand(a=in, b=false, out=out);");   // draft saved
    await type(area, "CHIP Not { IN in; OUT out PARTS: }");
    expect(host.querySelector(".learn-error")!.textContent).toMatch(/line \d+/i);
    // The line that the message names is marked, and the numbers stand beside a text that does not wrap.
    const numbers = () => [...host.querySelectorAll(".learn-lines > span")].map(line => line.textContent);
    const marked = () => [...host.querySelectorAll(".learn-lines > .wrong")].map(line => line.textContent);
    await type(area, "CHIP Not {\n    IN in;\n    OUT out;\n    PARTS:\n    Nand(a=in, b=in, out=out)\n}\n");
    expect(area.getAttribute("wrap")).toBe("off");
    expect(numbers()).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(host.querySelector(".learn-error")!.textContent).toBe('A ";" is missing at the end of line 5.');
    expect(marked()).toEqual(["5"]);
    area.scrollTop = 40;
    await act(async () => { area.dispatchEvent(new Event("scroll")); });
    expect(host.querySelector(".learn-lines")!.scrollTop).toBe(40);
    await type(area, area.value.replace("out=out)", "out=out);").replace("Nand", "nand"));
    expect(marked()).toEqual(["5"]);
    await type(area, area.value.replace("nand", "Nand"));
    expect(marked()).toEqual([]);
    await type(area, "CHIP Not { IN in; OUT out PARTS: }");
    expect(button(host, /^Show a hint \(1 of/)).toBeDefined();
    await act(async () => { button(host, /^Show a hint \(1 of/).click(); });
    expect(host.querySelectorAll(".learn-hints li")).toHaveLength(1);
  });

  it("shows no error before the first letter, and the advice fits what is wrong", async () => {
    const { storage } = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ schemaVersion: 1, selected: "not", drafts: {}, passes: { not: { at: "2026-01-01T00:00:00.000Z", hash: "1" } }, hintsShown: {} }) });
    const fresh = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ schemaVersion: 1, selected: "not", drafts: {}, passes: {}, hintsShown: {} }) });
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={fresh.storage} />);
    const area = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HDL source"]')!;
    const advice = () => host.querySelector('[aria-label="Next step"]')!.textContent!;
    expect(host.querySelector(".learn-error")).toBeNull();
    expect(host.querySelector('.learn-main [role="alert"]')).toBeNull();
    expect(host.querySelector(".learn-write")!.textContent).toBe("Write your circuit under PARTS.");
    expect(advice()).toContain("Add parts under PARTS");
    const starter = area().value;
    // A sign is missing: there is no table with rows to compare.
    await type(area(), starter.replace("PARTS:", "PARTS"));
    expect(host.querySelector(".learn-write")).toBeNull();
    expect(host.querySelector(".learn-error")!.getAttribute("role")).toBe("alert");
    expect(advice()).toContain("Correct the text first: the message above says what is wrong.");
    expect(advice()).not.toContain("red rows");
    // A circuit that runs but does the wrong thing has red rows.
    await type(area(), starter.replace("PARTS:", "PARTS:\n    Nand(a=in, b=false, out=out);"));
    expect(host.querySelector(".learn-error")).toBeNull();
    expect(advice()).toContain("Compare the red rows");
    await type(area(), starter);
    expect(host.querySelector(".learn-error")).toBeNull();
    expect(advice()).toContain("Add parts under PARTS");
    // A gate that waits for an earlier one asks for that one only.
    await act(async () => { button(host, /^Require both switches/).click(); });
    expect(host.querySelector(".learn-status")!.textContent).toBe("Needs an earlier chip");
    expect(host.querySelector(".learn-error, .learn-write")).toBeNull();
    // Passed once and set back to the starter: there is no message above to point to.
    await act(async () => { root!.unmount(); });
    const again = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
    expect(again.querySelector(".learn-status")!.textContent).toBe("Changed — check fails");
    expect(again.querySelector(".learn-error")).toBeNull();
    expect(again.querySelector('[aria-label="Next step"]')!.textContent).toContain("Add parts under PARTS");
  });

  it("keeps damaged saved data untouched until the learner chooses", async () => {
    const { storage, data } = memoryStorage({ [STORAGE_KEY]: "{damaged" });
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
    expect(host.textContent).toContain("could not be read");
    await act(async () => { button(host, "Start NAND explorer").click(); });
    const area = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HDL source"]')!;
    await type(area, area.value + "\n// note");
    expect(data[STORAGE_KEY]).toBe("{damaged");                       // not overwritten
    await act(async () => { button(host, "Start fresh (replace it)").click(); });
    expect(JSON.parse(data[STORAGE_KEY]).schemaVersion).toBe(1);
  });

  it("names the official Web IDE as the full course and loads it only on request", async () => {
    const { storage } = memoryStorage();
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
    expect(host.querySelectorAll(".learn-project")).toHaveLength(13);     // 12 projects + official tools
    // What runs here stands open; the ten projects of the website are folded under a name that says so.
    const map = host.querySelector(".learn-roadmap")!, elsewhere = map.querySelector("details")!;
    expect(map.querySelector("h3")!.textContent).toBe("In NanoMuck: 6 labs");
    expect(elsewhere.open).toBe(false);
    expect(elsewhere.querySelector("summary")!.textContent).toBe("Go on elsewhere (official course)");
    expect([...map.querySelectorAll(".learn-project")].filter(item => !elsewhere.contains(item)).map(item => item.querySelector("b")!.textContent)).toEqual(["1. Logic gates from NAND", "2. Arithmetic", "Official Web IDE"]);
    expect([...elsewhere.querySelectorAll(".learn-project b")].map(item => item.textContent!.split(".")[0])).toEqual(["3", "4", "5", "6", "7", "8", "9", "10", "11", "12"]);
    await act(async () => { button(host, /^3\. Memory/).click(); });
    expect(host.textContent).toContain("does not run in NanoMuck's local engine");
    await act(async () => { button(host, /^Official Web IDE/).click(); });
    expect(host.querySelector("iframe")).toBeNull();
    await act(async () => { button(host, "Open it here").click(); });
    const frame = host.querySelector("iframe")!;
    expect(frame.getAttribute("src")).toBe("https://nand2tetris.github.io/web-ide/");
    expect(frame.getAttribute("sandbox")).toContain("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  });
});

describe("where a chosen lesson opens", () => {
  const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 780, width: 780, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  /** The panel stands at 113 and is 340 high; the heading lies where `heading` says, moved by what was scrolled. */
  function places(heading: number) {
    return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const panel = this.closest(".learn-workbench");
      return this === panel ? box(113, 340) : this.tagName === "H2" ? box(heading - (panel?.scrollTop ?? 0), 24) : box(0, 0);
    });
  }
  const open = async (props: Partial<Parameters<typeof LearningWorkbench>[0]> = {}) => {
    const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={memoryStorage().storage} {...props} />);
    return { host, panel: host.querySelector<HTMLElement>(".learn-workbench")!, heading: () => host.querySelector("article h2") };
  };

  it("leaves the place and the keyboard alone when the course opens", async () => {
    const measured = places(569);
    try {
      const { panel } = await open();
      expect(panel.scrollTop).toBe(0);
      expect(document.activeElement).toBe(document.body);
    } finally { measured.mockRestore(); }
  });

  it("brings the heading of a lesson chosen in the map to the top, and gives it the keyboard", async () => {
    const measured = places(569);
    try {
      const { host, panel, heading } = await open();
      await act(async () => { button(host, /^Turn a bit upside down/).click(); });
      expect(heading()!.textContent).toBe("Turn a bit upside down");
      expect(document.activeElement).toBe(heading());
      const under = heading()!.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      expect(under).toBeGreaterThanOrEqual(0);
      expect(under).toBeLessThan(40);
      // The person read on, and presses the same lesson again: it shows its beginning again.
      panel.scrollTop = 1200;
      await act(async () => { button(host, /^Turn a bit upside down/).click(); });
      expect(heading()!.getBoundingClientRect().top - panel.getBoundingClientRect().top).toBeLessThan(40);
    } finally { measured.mockRestore(); }
  });

  it("goes up to the heading when the panel was scrolled down, also for the explorer, a project and the lessons about the window", async () => {
    const measured = places(160);
    try {
      const { host, panel, heading } = await open();
      for (const [press, title] of [["Start NAND explorer", nandIntro.title], [/^3\. Memory/, "Project 3: Memory"], ["Learn the IDE", "Learn the IDE"], ["Start here", "Start here: digital design"]] as const) {
        panel.scrollTop = 710;
        await act(async () => { button(host, press).click(); });
        expect(heading()!.textContent).toBe(title);
        expect(document.activeElement).toBe(heading());
        expect(heading()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(113);
      }
    } finally { measured.mockRestore(); }
  });

  it("does not move the page when the heading stands in sight already", async () => {
    const measured = places(200);
    try {
      const { host, panel, heading } = await open();
      await act(async () => { button(host, /^Turn a bit upside down/).click(); });
      expect(panel.scrollTop).toBe(0);
      expect(document.activeElement).toBe(heading());
    } finally { measured.mockRestore(); }
  });

  it("goes to the lessons about the window when the menu asks for them", async () => {
    const measured = places(160);
    try {
      const { storage } = memoryStorage();
      const course = (asked: number) => <LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} ide={{ ide: asked > 0, asked }} />;
      const host = await mount(course(0)), panel = host.querySelector(".learn-workbench")!;
      panel.scrollTop = 710;
      await act(async () => { root!.render(course(1)); });
      expect(host.querySelector("article h2")!.textContent).toBe("Learn the IDE");
      expect(document.activeElement).toBe(host.querySelector("article h2"));
      expect(panel.scrollTop).toBeLessThan(710);
    } finally { measured.mockRestore(); }
  });
});

describe("what the menu and the keys do with an open course", () => {
  const course = (storage: Storage, ide?: { ide: boolean; asked: number }, onClose?: () => void) =>
    <LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} ide={ide} onClose={onClose} />;
  const title = (host: HTMLElement) => host.querySelector("article h2")!.textContent;

  it("leaves the lessons about the window for the gates when the gates are asked for", async () => {
    const { storage } = memoryStorage();
    const host = await mount(course(storage, { ide: true, asked: 1 }));
    expect(title(host)).toBe("Learn the IDE");
    await act(async () => { root!.render(course(storage, { ide: false, asked: 2 })); });
    expect(title(host)).toBe("Start here: digital design");
    // A gate was chosen before: it comes back. Asked for once more, it stays.
    await act(async () => { button(host, /^Turn a bit upside down/).click(); });
    await act(async () => { root!.render(course(storage, { ide: true, asked: 3 })); });
    expect(title(host)).toBe("Learn the IDE");
    await act(async () => { root!.render(course(storage, { ide: false, asked: 4 })); });
    expect(title(host)).toBe("Turn a bit upside down");
    await act(async () => { button(host, /^3\. Memory/).click(); });
    await act(async () => { root!.render(course(storage, { ide: false, asked: 5 })); });
    expect(title(host)).toBe("Project 3: Memory");
    // The panel's owner may set the part back without being asked: nothing moves then.
    await act(async () => { button(host, "Learn the IDE").click(); });
    await act(async () => { root!.render(course(storage, { ide: false, asked: 5 })); });
    expect(title(host)).toBe("Learn the IDE");
  });

  it("closes the course of the whole window with Escape, and with a button that says so", async () => {
    const { storage } = memoryStorage(), close = vi.fn();
    const host = await mount(course(storage, undefined, close));
    const escape = async (on: Element = document.body, before?: (event: KeyboardEvent) => void) => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      before?.(event);
      await act(async () => { on.dispatchEvent(event); });
      return close.mock.calls.splice(0).length;
    };
    expect(host.querySelector(".learn-header strong")!.textContent).toBe("First gates from NAND (6 labs)");
    expect(await escape()).toBe(1);
    expect(await escape(document.body, event => event.preventDefault())).toBe(0);     // a popover or a menu had it
    await act(async () => { button(host, /^Turn a bit upside down/).click(); });
    const area = host.querySelector("textarea")!;
    expect(await escape(area)).toBe(0);                                               // while typing nothing goes away
    const behind = document.createElement("input"); document.body.append(behind);     // a field of the start page, which the course covers
    expect(await escape(behind)).toBe(1);
    await type(area, area.value + "// mine");
    await act(async () => { button(host, "Reset to starter…").click(); });
    expect(await escape()).toBe(0);                                                   // a question waits for its answer
    await act(async () => { button(host, "Keep my draft").click(); });
    expect(await escape()).toBe(1);
    await act(async () => { button(host, "Close the course").click(); });
    expect(close).toHaveBeenCalledOnce();
  });

  it("leaves Escape alone in a panel of the workbench", async () => {
    const host = await mount(course(memoryStorage().storage));
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => { document.body.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(button(host, "Close the course")).toBeUndefined();
  });
});

describe("learning workbench (dependencies, stand-in engine)", () => {
  // Passing is faked by a marker so no working solutions live in the repository.
  const fake: LearningEngine = {
    parseChip: source => ({ name: /CHIP (\w+)/.exec(source)?.[1] ?? "?", inputs: [], outputs: [], parts: [] }),
    evaluateChip: () => ({ chip: "?", outputs: { out: 0 }, signals: {}, trace: [] }),
    verifyTruthTable: source => ({ passed: source.includes("// works"), cases: [{ inputs: { a: 0 }, expected: { out: 0 }, actual: { out: 0 }, passed: source.includes("// works") }] }),
  };
  const make = (id: string, name: string, prerequisites: string[]): GateLesson => ({ id, title: name, goal: "g", concept: "c",
    starter: `CHIP ${name} { PARTS: }`, inputs: ["a"], outputs: ["out"], hints: [], prerequisites, expected: () => ({ out: 0 }) });
  const lessons = [make("not", "Not", []), make("and", "And", ["not"])];
  const intro = make("nand", "Nand", []);

  it("marks a chip as needing its earlier chip again when that chip stops passing", async () => {
    const drafts = { not: "CHIP Not { PARTS: } // works", and: "CHIP And { PARTS: } // works" };
    const { storage } = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ schemaVersion: 1, drafts, passes: {}, hintsShown: {}, selected: "and" }) });
    const host = await mount(<LearningWorkbench engine={fake} lessons={lessons} intro={intro} storage={storage} />);
    expect(host.querySelector(".learn-status")!.textContent).toBe("Passes");
    await act(async () => { button(host, /^Not/).click(); });
    await type(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HDL source"]')!, "CHIP Not { PARTS: }");
    expect(host.querySelector(".learn-status")!.textContent).toBe("Changed — check fails");
    await act(async () => { button(host, /^And/).click(); });
    expect(host.querySelector(".learn-status")!.textContent).toBe("Needs an earlier chip");
    expect(host.textContent).toContain("which does not pass yet");
  });

  it("says what the starter costs before it replaces a draft, and gives the draft back", async () => {
    const mine = "CHIP Not { PARTS: } // works";
    const { storage } = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ schemaVersion: 1, drafts: { not: mine, and: "CHIP And { PARTS: } // works" }, passes: {}, hintsShown: {}, selected: "not" }) });
    const host = await mount(<LearningWorkbench engine={fake} lessons={lessons} intro={intro} storage={storage} />);
    const area = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HDL source"]')!;
    const replace = async () => { await act(async () => { button(host, "Reset to starter…").click(); }); await act(async () => { button(host, "Replace").click(); }); };
    const back = () => button(host, "Bring my draft back");
    expect(back()).toBeUndefined();
    await act(async () => { button(host, "Reset to starter…").click(); });
    expect(host.querySelector('.learn-actions [role="alert"]')!.textContent).toContain("1 later gate that passes uses this one: it stops passing until this one passes again.");
    await act(async () => { button(host, "Keep my draft").click(); });
    expect(area().value).toBe(mine);

    await replace();
    expect(area().value).toBe("CHIP Not { PARTS: }");
    expect(button(host, /^And/).textContent).toContain("Needs an earlier chip");
    await act(async () => { back().click(); });
    expect(area().value).toBe(mine);
    expect(host.querySelector(".learn-status")!.textContent).toBe("Passes");
    expect(button(host, /^And/).textContent).toContain("Passes");
    expect(back()).toBeUndefined();

    // Ctrl+Z does the same, from the place where the keyboard is after the answer.
    await replace();
    expect(document.activeElement).toBe(area());
    await act(async () => { area().dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true })); });
    expect(area().value).toBe(mine);

    // A text begun in between is not lost either: the two change places.
    await replace();
    await type(area(), "CHIP Not { PARTS: } // second try");
    await act(async () => { back().click(); });
    expect(area().value).toBe(mine);
    await act(async () => { back().click(); });
    expect(area().value).toBe("CHIP Not { PARTS: } // second try");
  });

  it("does not speak of later gates when none is lost", async () => {
    const { storage } = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ schemaVersion: 1, drafts: { not: "CHIP Not { PARTS: } // open" }, passes: {}, hintsShown: {}, selected: "not" }) });
    const host = await mount(<LearningWorkbench engine={fake} lessons={lessons} intro={intro} storage={storage} />);
    await act(async () => { button(host, "Reset to starter…").click(); });
    expect(host.querySelector('.learn-actions [role="alert"]')!.textContent).not.toContain("later");
  });
});

describe("HDL download", () => {
  it("names the file after the learner's chip, safely", () => {
    expect(hdlFileName("CHIP Not {\n IN in; }", "not")).toBe("Not.hdl");
    expect(hdlFileName("no chip header here", "half-adder")).toBe("half-adder.hdl");
    expect(hdlFileName("", "../../x y")).toBe("______x_y.hdl");
  });

  it("downloads the current draft as plain-text HDL", async () => {
    const { storage } = memoryStorage();
    const created: Blob[] = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = ((blob: Blob) => { created.push(blob); return "blob:x"; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => undefined;
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
    try {
      const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
      await act(async () => { button(host, /^Turn a bit upside down/).click(); });
      await act(async () => { button(host, "Download HDL").click(); });
      expect(clicked).toEqual(["Not.hdl"]);
      expect(created[0].type).toBe("text/plain");
      const text = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(created[0]); });
      expect(text).toContain("CHIP Not");
      expect(host.textContent).toContain("nothing syncs automatically");
    } finally { click.mockRestore(); URL.createObjectURL = original; }
  });
});

describe("course map on narrow windows", () => {
  it("starts collapsed when narrow, keeps direct lesson navigation, and can be shown again", async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      const { storage } = memoryStorage();
      const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
      expect(host.querySelector('nav[aria-label="Course roadmap"]')).toBeNull();
      const toggle = button(host, "Show course map");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      const picker = host.querySelector<HTMLSelectElement>('select[aria-label="Go to lesson"]')!;
      picker.focus();
      await act(async () => { picker.value = "xor"; picker.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(host.querySelector("article h2")!.textContent).toBe(nandLessons.find(item => item.id === "xor")!.title);
      expect(host.querySelector('textarea[aria-label="HDL source"]')).not.toBeNull();
      expect(document.activeElement).toBe(picker);                 // the arrow keys go on through the list
      await act(async () => { toggle.click(); });
      expect(host.querySelector('nav[aria-label="Course roadmap"]')).not.toBeNull();
      expect(button(host, "Hide course map").getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector('select[aria-label="Go to lesson"]')).toBeNull();
    } finally { window.matchMedia = original; }
  });
});

describe("the course by its own width", () => {
  /** jsdom lays nothing out: the panel is `width` wide with the padding of the style sheet. */
  const openAt = async (width: number) => {
    const style = document.createElement("style"); style.textContent = ".learn-workbench { padding: 12px 16px; }"; document.head.append(style);
    const measured = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width, height: 340, top: 0, left: 0, right: width, bottom: 340, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    try {
      const { storage } = memoryStorage();
      const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
      return host.querySelector('nav[aria-label="Course roadmap"]') !== null;
    } finally { measured.mockRestore(); rect.mockRestore(); style.remove(); }
  };
  it("starts with the map away in the middle panel (780), where the style sheet has no column for it", async () => {
    expect(await openAt(780)).toBe(false);
  });
  it("shows the map where it has a column of its own", async () => {
    expect(await openAt(900)).toBe(false);
    expect(await openAt(932)).toBe(true);
  });
  it("sets the editor and Try it side by side from 640 px on, and says so with more weight than the rule for one column", async () => {
    // @ts-expect-error the window's own types know no files
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/components/learning-workbench.css", "utf8") as string;
    expect(css).toMatch(/@container learn \(min-width: 640px\) and \(max-width: 1100px\)/);
    expect(css).toMatch(/\.learn-workbench \.learn-grid\.map-hidden:has\(\.learn-live\)\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\) \d+px/);
  });
});

describe("learning workbench in the desktop window", () => {
  it("offers no link that the window would drop: each one opens in the person's browser", async () => {
    const invoke = vi.fn(async (..._: unknown[]) => undefined);
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
    try {
      const { storage } = memoryStorage();
      const host = await mount(<LearningWorkbench engine={nandEngine} lessons={nandLessons} intro={nandIntro} storage={storage} />);
      const dead = () => [...host.querySelectorAll('a[target="_blank"]')].map(link => link.textContent);
      const follow = async (name: string) => { await act(async () => { [...host.querySelectorAll("a")].find(link => link.textContent!.startsWith(name))!.click(); }); await vi.waitFor(() => expect(invoke).toHaveBeenCalled(), 5000); return (invoke.mock.calls.splice(0)[0] as unknown[]).slice(0, 2); };
      await act(async () => { button(host, /^Official Web IDE/).click(); });
      expect(dead()).toEqual([]);
      expect(host.textContent).toContain(OFFICIAL_WEB_IDE);
      expect(await follow("Open the Web IDE in your browser")).toEqual(["open_web", { address: OFFICIAL_WEB_IDE }]);
      expect(await follow("Course website")).toEqual(["open_web", { address: OFFICIAL_SITE }]);
      expect(await follow(OFFICIAL_LICENSE)).toEqual(["open_web", { address: OFFICIAL_LICENSE }]);
      await act(async () => { host.querySelector<HTMLButtonElement>(".learn-project")!.click(); });
      expect(dead()).toEqual([]);
      expect(await follow("Official project specification")).toEqual(["open_web", { address: "https://www.nand2tetris.org/project01" }]);
      await act(async () => { host.querySelector<HTMLButtonElement>(".learn-lesson:not(.selected)")!.click(); });
      expect(dead()).toEqual([]);
    } finally { delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; }
  });
});
