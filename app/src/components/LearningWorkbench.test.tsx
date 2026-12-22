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
    expect(output()).toBe("1");                                      // a=0, b=0
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Input a is 0"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Input b is 0"]')!.click(); });
    expect(output()).toBe("0");                                      // only 1,1 gives 0
    expect(host.querySelector(".learn-trace")!.textContent).toContain("=");   // pin=net wiring shown
    expect(host.querySelectorAll(".learn-table tbody tr")).toHaveLength(4);
    expect(host.querySelector(".row-current")).not.toBeNull();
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
    expect(button(host, /^Show a hint \(1 of/)).toBeDefined();
    await act(async () => { button(host, /^Show a hint \(1 of/).click(); });
    expect(host.querySelectorAll(".learn-hints li")).toHaveLength(1);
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
      await act(async () => { picker.value = "xor"; picker.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(host.querySelector("article h2")!.textContent).toBe(nandLessons.find(item => item.id === "xor")!.title);
      expect(host.querySelector('textarea[aria-label="HDL source"]')).not.toBeNull();
      await act(async () => { toggle.click(); });
      expect(host.querySelector('nav[aria-label="Course roadmap"]')).not.toBeNull();
      expect(button(host, "Hide course map").getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector('select[aria-label="Go to lesson"]')).toBeNull();
    } finally { window.matchMedia = original; }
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
      const follow = async (name: string) => { await act(async () => { [...host.querySelectorAll("a")].find(link => link.textContent!.startsWith(name))!.click(); }); await vi.waitFor(() => expect(invoke).toHaveBeenCalled()); return (invoke.mock.calls.splice(0)[0] as unknown[]).slice(0, 2); };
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
