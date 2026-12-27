// @vitest-environment jsdom
// Defects of the shell (App.tsx and what it holds), checked on the whole App with its service, editor, dock and terminal replaced:
// the user's unsaved text, the project switch, the terminal request, runs that end or are already running, the primary button.
import { layoutKey, PRESET_IDS } from "./layout/regions";
import { useUnsaved } from "./ide/unsaved";
import { act, useEffect, useReducer, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { AREAS, PROJECT_EXAMPLES } from "./templates";
import lockMismatch from "./ide/fixtures/toolchain-lock-mismatch.json";
import pipelineRecord from "./ide/fixtures/pipelineCounter.json";
import { saveStage } from "./ide/stages";
import { savePreferences, loadPreferences } from "./ide/preferences";
import { countStart, forgetStarts } from "./api/openStarts";
import { RequestError } from "./api/requestError";
import { answerAfterQuestion } from "./ide/startQuestion";
import { unsavedText } from "./ide/unsavedCopy";
import { GONE_MS } from "./ide/projectFiles";
import projectSchema from "../../schemas/project.schema.json";
import type { Job, ProjectOverview, ProjectInfo } from "./types";

type Call = (...args: any[]) => any;
const h = vi.hoisted(() => {
  const calls: Record<string, any[][]> = {};
  const impl: Record<string, (...args: any[]) => any> = {};
  // Every service call is recorded; one without an answer stays pending, like a slow service.
  const api = new Proxy({} as Record<string, any>, {
    get: (_target, name: string) => (...args: any[]) => { (calls[name] ??= []).push(args); return impl[name] ? impl[name](...args) : new Promise(() => undefined); },
  });
  return {
    calls, impl, api,
    daemon: { connection: "connected" as string, lastEvent: null as unknown, runsEnded: 0, endedRuns: {} as Record<string, string>, retry: vi.fn(), rerender: () => undefined as void },
    mounts: [] as { key: string; preset: string; tiles: string[] }[],
    focus: [] as { id: string; passive?: boolean }[],
    /** What the workspace answers; null: the window has no workspace to ask. */ handle: null as null | Record<string, (...args: any[]) => any>,
    // Where the editor was told to put its cursor.
    positions: [] as { lineNumber: number }[],
    /** The files whose Undo history was begun anew, with the text it begins with. */
    fresh: [] as [string, string][],
    /** Moves the cursor of the editor on the screen. */
    cursor: (_lineNumber: number) => undefined as void,
    next: null as null | { label: string; command: string; reason: true | string; onNext: () => void; run: (command: string, args?: Record<string, unknown>) => void; notReady: Record<string, string | undefined>; checkTools: () => void },
    // The desktop window's close listeners as Tauri keeps them, and the page that is loaded (a reload starts the next one).
    listeners: [] as { handler: (event: { preventDefault(): void }) => void | Promise<void>; page: number }[],
    page: 1,
    destroy: vi.fn(async () => undefined),
    /** The project file that Windows handed to the desktop program, and what the page listens to there. */
    handed: null as string | null, shellEvents: {} as Record<string, (event?: unknown) => void>,
  };
});

vi.mock("./api/client", async importOriginal => ({ ...(await importOriginal<Record<string, unknown>>()), api: h.api }));
vi.mock("./runtime/useDaemon", async () => {
  const React = await import("react");
  return { useDaemon: () => { const [, tick] = React.useReducer((n: number) => n + 1, 0); h.daemon.rerender = tick;
    return { connection: h.daemon.connection, health: null, lastEvent: h.daemon.lastEvent, runsEnded: h.daemon.runsEnded, endedRuns: h.daemon.endedRuns, runsChanged: h.daemon.runsEnded, runsRevision: () => String(h.daemon.runsEnded), retry: h.daemon.retry, refreshHealth: async () => null }; } };
});
vi.mock("@monaco-editor/react", () => ({
  default: function FakeEditor({ value, onChange, path, onMount }: { value: string; onChange?: (value: string) => void; path?: string; onMount?: (editor: unknown) => void }) {
    const area = useRef<HTMLTextAreaElement>(null);
    useEffect(() => { onMount?.({ getModel: () => null, onDidChangeModelContent: () => undefined, onDidChangeModel: () => undefined, onDidChangeCursorPosition: (listener: Call) => { h.cursor = lineNumber => listener({ position: { lineNumber } }); }, setPosition: (position: { lineNumber: number }) => h.positions.push(position), revealLineInCenter: () => undefined, trigger: () => undefined, focus: () => area.current?.focus(), saveViewState: () => null, restoreViewState: () => undefined }); }, []);
    return <div className="monaco-editor"><textarea ref={area} aria-label="Editor text" data-path={path?.replace(/^file:\/\/\//, "").split("/").map(decodeURIComponent).join("/")} value={value} onChange={event => onChange?.(event.target.value)} /></div>;
  },
}));
vi.mock("./editor/SourceEditor", async importOriginal => ({ ...(await importOriginal<Record<string, unknown>>()), newUndo: (path: string, text: string) => { h.fresh.push([path, text]); } }));
vi.mock("./components/TileWorkspace", async () => {
  const React = await import("react");
  function TileWorkspace({ children, preset, storageKey, focusRequest, ref }: any) {
    React.useImperativeHandle(ref, () => h.handle && new Proxy(h.handle, { get: (own: any, name: string) => own[name] ?? (() => undefined) }));
    React.useEffect(() => { h.mounts.push({ key: storageKey, preset, tiles: React.Children.toArray(children).filter(React.isValidElement).map((tile: any) => tile.props.id) }); }, []);
    React.useEffect(() => { if (focusRequest) h.focus.push(focusRequest); }, [focusRequest]);
    return <div>{React.Children.toArray(children).filter(React.isValidElement).map((tile: any) => <section key={tile.props.id} data-tile={tile.props.id} data-workspace-panel={tile.props.id} data-background={tile.props.background ? "true" : undefined} tabIndex={-1}>
      <button type="button" aria-label={`Close tab ${tile.props.id}`} onClick={async () => { if (await (tile.props.mayClose?.() ?? true)) tile.props.onClose?.(); }}>x</button>{tile.props.children}</section>)}</div>;
  }
  return { TileWorkspace, WorkspaceTile: () => null };
});
vi.mock("./components/Dashboard", () => ({
  resultChip: () => ({ status: "needs-review", label: "Needs review" }),
  Dashboard: ({ next, nextReason, onNext, onAction, notReady, onCheckTools }: any) => { h.next = { label: next.label, command: next.command, reason: nextReason, onNext, run: onAction, notReady, checkTools: onCheckTools }; return <div data-testid="overview">Overview</div>; },
}));
vi.mock("./components/OutputViewer", () => ({
  OutputViewer: ({ target }: any) => <div data-testid="output" data-path={target.artifact.path} data-focus={target.focus ? JSON.stringify(target.focus) : undefined}>{target.artifact.name}</div>,
}));
vi.mock("./components/StepInspector", () => ({
  StepInspector: ({ onOpenTerminal }: any) => <button type="button" onClick={() => onOpenTerminal("runs/asic-1", "make eject")}>Run in terminal</button>,
}));
vi.mock("@xterm/xterm", () => ({ Terminal: class { options = {}; cols = 80; rows = 24; loadAddon() {} open() {} write() {} focus() {} dispose() {} onData() { return { dispose() {} }; } } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({
  // As in Tauri 2: a listener belongs to the webview until it is unlistened, and a page reload unlistens nothing.
  onCloseRequested: async (handler: Call) => {
    const entry = { handler, page: h.page }; h.listeners.push(entry);
    return () => { const at = h.listeners.indexOf(entry); if (entry.page === h.page && at >= 0) h.listeners.splice(at, 1); };
  },
  destroy: h.destroy, setFullscreen: async () => undefined,
}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (name: string, args: { work: string }) => name === "close_window" ? (h.destroy as Call)(args.work) : name === "project_to_open" ? Promise.resolve(h.handed).finally(() => { h.handed = null; }) : new Promise(() => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, handler: (event?: unknown) => void) => { h.shellEvents[name] = handler; return () => undefined; } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => (window as unknown as { pywebview: { api: { select_path: () => Promise<string | null> } } }).pywebview.api.select_path() }));

/* ---- a service with two projects ---- */
const project = (name: string, descriptor: Record<string, unknown> = {}) => ({ root: `C:/p/${name}`, descriptorPath: `C:/p/${name}/${name}.sbproj`,
  descriptor: { schemaVersion: 1, name, design: { top: "counter", sources: ["rtl/counter.v"], testbenches: [], includeDirs: [], defines: {} }, simulation: { top: "counter_tb", testbench: "tb/counter_tb.v" }, ...descriptor } });
const A = project("alpha");
const B = project("beta");
let disk: Record<string, string>;
let jobs: Record<string, Job>;
let overview: Partial<ProjectOverview>;
const job = (id: string, patch: Partial<Job> = {}): Job => ({ id, kind: "simulation", projectRoot: A.root, projectName: "alpha", status: "succeeded", stage: "done", progress: 1,
  createdAt: "2026-11-30T10:00:00Z", startedAt: null, completedAt: null, commands: [], toolVersions: {}, logs: [], stages: [], metrics: null, generatedConfig: null, error: null, errorDetails: null,
  artifacts: [{ name: "wave.vcd", path: `.wafersmith/runs/${id}/wave.vcd`, mediaType: "application/vnd.vcd", size: 10 } as Job["artifacts"][number]], ...patch });

function service() {
  disk = {};
  for (const found of [A, B]) {
    disk[`${found.root}/rtl/counter.v`] = `// ${found.descriptor.name} counter\n`;
    disk[`${found.root}/constraints/counter.sdc`] = `# ${found.descriptor.name} clock\n`;
    disk[`${found.root}/${found.descriptor.name}.sbproj`] = `{"name":"${found.descriptor.name}"}\n`;
  }
  jobs = {};
  overview = {};
  Object.assign(h.impl, {
    openProject: async (path: string) => [A, B].find(found => found.descriptorPath === path)!,
    fileUses: async () => [],
    checkNewProject: async (parent: string, name: string) => ({ path: `${parent}\\${name}` }),
    listFiles: async (root: string) => Object.keys(disk).filter(key => key.startsWith(`${root}/`)).map(key => ({ path: key.slice(root.length + 1), kind: "file", size: 1 })),
    readFile: async (root: string, path: string) => { const text = disk[`${root}/${path}`]; if (text === undefined) throw new Error(`No file ${path}`); return text; },
    writeFile: async (root: string, path: string, content: string, expected?: string) => {
      const now = disk[`${root}/${path}`];
      if (expected !== undefined && now !== undefined && now !== expected) throw new RequestError({ status: 409, code: null, message: "changed elsewhere", body: { detail: { code: "file_changed" } } });
      disk[`${root}/${path}`] = content; return {};
    },
    earlierRuns: async () => ({ runs: [], notShown: 0 }),
    projectOverview: async () => ({ name: "x", root: A.root, target: { kind: "none", title: "" }, technology: {}, results: [], problems: [], counts: { error: 0, warning: 0, info: 0 }, guide: [], next: null, waivers: [], runs: [], ...overview }),
    verilatorStatus: async () => ({ available: true, detail: "ready", version: "Verilator 5" }),
    getJob: async (id: string) => { if (!jobs[id]) throw new Error(`No job ${id}`); return jobs[id]; },
    createTerminal: async (_descriptor: string, cwd: string) => ({ id: `term-${(h.calls.createTerminal ?? []).length}`, token: "t", title: "Shell", cwd, running: true }),
    closeTerminal: async () => ({ closed: true }),
  });
}

/* ---- the window ---- */
let root: Root; let host: HTMLElement; let picked: string | null;
const settle = async (turns = 6) => { for (let turn = 0; turn < turns; turn++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); };
const start = async () => {
  localStorage.setItem("nanomuck.lastProject", A.descriptorPath);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<App />));
  await settle();
};
const editor = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Editor text"]');
const type = async (text: string) => act(async () => {
  const area = editor()!;
  area.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
  area.dispatchEvent(new Event("input", { bubbles: true }));
});
const key = async (init: KeyboardEventInit) => { await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); }); await settle(2); };
const command = async (id: string, args?: Record<string, unknown>) => { await act(async () => { h.next!.run(id, args); }); await settle(); };
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const click = async (name: string, within?: ParentNode) => { const found = button(name, within); expect(found, `button ${name}`).toBeDefined(); await act(async () => found!.click()); await settle(); };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
const openOther = async (path = B.descriptorPath) => { picked = path; await command("file.open"); };
const writes = () => (h.calls.writeFile ?? []).map(([where, path, content]) => ({ where, path, content }));
/** A message of the service. The count of ended runs goes up with it, as the hook does it. */
const emit = async (event: any) => { h.daemon.lastEvent = event; if (["succeeded", "failed", "cancelled"].includes(event.payload?.job?.status)) { h.daemon.runsEnded++; h.daemon.endedRuns = { ...h.daemon.endedRuns, [event.payload.job.id]: event.payload.job.status }; } await act(async () => h.daemon.rerender()); await settle(); };
const toast = () => document.querySelector(".toast")?.textContent ?? "";
const fill = async (label: string, value: string, within: ParentNode) => act(async () => {
  const field = [...within.querySelectorAll("label")].find(item => item.textContent?.trim() === label)!.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
/** Holds the next matching service calls until the returned function is called; the last one held is then answered as before. */
const hold = (name: string, when: (...args: any[]) => boolean = () => true) => {
  const answer = h.impl[name]!; let release: (() => void) | undefined;
  h.impl[name] = async (...args: any[]) => { if (when(...args)) await new Promise<void>(resolve => { release = resolve; }); return answer(...args); };
  return async () => { expect(release, `a held ${name} call`).toBeDefined(); await act(async () => release!()); await settle(); };
};

beforeEach(() => {
  forgetStarts();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never;
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; send() {} close() {} });
  // As tauri-plugin-dialog injects it into the desktop window: asynchronous, so its answer reads as yes before anything was asked.
  vi.spyOn(window, "confirm").mockImplementation((async () => false) as never);
  Object.assign(window, { pywebview: { api: { select_path: async () => picked } } });
  localStorage.clear(); picked = null; h.daemon.connection = "connected"; h.daemon.lastEvent = null; h.daemon.runsEnded = 0; h.daemon.endedRuns = {}; h.next = null; h.listeners.length = 0; h.page = 1; h.handed = null;
  h.mounts.length = 0; h.fresh.length = 0; h.focus.length = 0; h.positions.length = 0;
  for (const name of Object.keys(h.calls)) delete h.calls[name];
  for (const name of Object.keys(h.impl)) delete h.impl[name];
  service();
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); document.body.innerHTML = "";
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks();
});

describe("the create card says what it needs before the click", () => {
  const SUGGESTED = "C:\\Users\\Jürgen\\NanoMuck";
  const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, statusText: "", json: async () => body });
  let made: string[];
  const suggests = (exists: boolean) => { made = []; vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/v1/projects/default-folder")) return Promise.resolve(answer({ path: SUGGESTED, exists }));
    if (url.endsWith("/api/v1/projects/folder")) { made.push(JSON.parse(String(init!.body)).path); return Promise.resolve(answer({ path: made[0], exists: true }, 201)); }
    return new Promise(() => undefined);
  }); };
  const startScreen = async () => {
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => root.render(<App />));
    await settle();
  };
  const card = () => document.querySelector<HTMLElement>(".create-card")!;
  const folder = () => card().querySelector<HTMLInputElement>(".path-input input")!;
  const name = () => [...card().querySelectorAll("label")].find(item => item.textContent === "Project name")!.querySelector("input")!;
  const put = async (field: HTMLInputElement, value: string) => { await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }); await settle(2); };
  const create = () => button("Create project")!;
  const examples = () => [...card().querySelectorAll<HTMLInputElement>(".example-list input")];
  const choose = async (value: string) => { await act(async () => { examples().find(item => item.value === value)!.click(); }); };
  const start = (label: string) => [...card().querySelectorAll<HTMLButtonElement>(".start-choice button")].find(item => item.querySelector("b")!.textContent === label)!;
  const startWith = async (label: "Create new project" | "Examples") => { await act(async () => start(label).click()); };
  const reason = () => document.getElementById(create().getAttribute("aria-describedby")!)!.textContent;

  it("starts with the suggested folder, and creates there", async () => {
    suggests(false);
    await startScreen();
    expect(folder().value).toBe(SUGGESTED);
    expect(card().textContent).toContain("NanoMuck makes this folder with your first project.");
    await startWith("Examples");
    expect(create().disabled).toBe(false);
    await click("Create project");
    expect(h.calls.createProject).toEqual([[SUGGESTED, "Counter Lab", "counter"]]);
  });

  it("keeps the remembered folder, and what the person typed, whenever the suggestion arrives", async () => {
    savePreferences({ ...loadPreferences(), projectsFolder: "D:\\chips" });
    suggests(true);
    await startScreen();
    expect(folder().value).toBe("D:\\chips");
    await act(async () => root.unmount());
    savePreferences({ ...loadPreferences(), projectsFolder: "" });
    let arrive: () => void = () => undefined;
    vi.stubGlobal("fetch", (url: string) => new Promise(resolve => { if (url.endsWith("/default-folder")) arrive = () => resolve(answer({ path: SUGGESTED, exists: true })); }));
    await startScreen();
    await put(folder(), "E:\\mine");
    await put(folder(), "");
    await act(async () => arrive()); await settle();
    expect(folder().value).toBe(""); // cleared by the person: it stays so, and the card says what is missing
    expect(create().disabled).toBe(true);
    expect(reason()).toBe("Choose a parent folder");
  });

  it("says the rule for a project name at the field and keeps Create off until the name fits", async () => {
    suggests(true);
    await startScreen();
    await put(name(), "Zähler");
    expect(create().disabled).toBe(true);
    expect(reason()).toContain("Use English letters, digits, spaces");
    expect(name().getAttribute("aria-invalid")).toBe("true");
    await put(name(), "Counter "); // in the middle of typing "Counter Lab"
    expect(create().disabled).toBe(false);
  });

  it("offers every example under a name that a project can have", async () => {
    suggests(true);
    await startScreen();
    await startWith("Examples");
    for (const value of examples().map(item => item.value)) {
      await choose(value);
      expect(create().disabled, `${value}: ${name().value}`).toBe(false);
    }
  });

  it("keeps a new project and the examples apart, shows the examples by area, and brings the name of the chosen one", async () => {
    suggests(true);
    await startScreen();
    expect([start("Create new project").getAttribute("aria-pressed"), start("Examples").getAttribute("aria-pressed"), name().value]).toEqual(["true", "false", "My project"]);
    expect(examples()).toEqual([]);
    await startWith("Examples");
    expect([...card().querySelectorAll(".example-list section")].map(group => [group.getAttribute("aria-label"), group.querySelectorAll("input").length]))
      .toEqual(AREAS.filter(area => area !== "Start").map(area => [area, 2]));
    expect([...card().querySelectorAll(".example-list label")].map(item => [item.querySelector("b")!.textContent, item.querySelector("small")!.textContent]))
      .toEqual(PROJECT_EXAMPLES.filter(example => example.id !== "empty").map(example => [example.name, example.type]));
    expect([examples().find(item => item.checked)!.value, name().value]).toEqual(["counter", "Counter Lab"]);
    await startWith("Create new project");
    expect(name().value).toBe("My project");
    await startWith("Examples");
    await choose("rc-transient");
    expect(name().value).toBe("RC low-pass");
    await choose("ttihp-mcu");
    expect(name().value).toBe("Tiny RISC-V Microcontroller");
    await put(name(), "My chip");
    await choose("counter");
    expect(name().value).toBe("My chip"); // typed by the person: it stays
  });

  it("greets somebody without a project with the lessons, and somebody with projects as before", async () => {
    suggests(true);
    await startScreen();
    const strong = () => [...document.querySelectorAll(".welcome-copy button.primary")].map(item => item.textContent!.trim());
    expect(strong()).toEqual(["Learn the IDE"]);
    expect([...document.querySelectorAll(".welcome-copy button")].filter(item => item.textContent!.trim() === "Learn the IDE")).toHaveLength(1);
    expect(document.querySelector(".welcome-copy")!.textContent).toContain("New here? Start with a short lesson.");
    expect(document.querySelector(".welcome-copy")!.textContent).not.toMatch(/RTL|EDA/);
    h.impl.createProject = async () => A;
    await startWith("Examples");
    await click("Create project");
    await command("file.close-project");
    expect(strong()).toEqual(["Open project"]);
  });

  it("shows the examples with the button that makes the project in sight", async () => {
    suggests(true);
    const scrolled: { text: string | null; how: unknown }[] = [], real = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, how?: unknown) { scrolled.push({ text: this.textContent, how }); };
    try {
      h.impl.createProject = async () => A;
      await startScreen(); await startWith("Examples"); await click("Create project"); scrolled.length = 0;
      await command("file.examples"); await settle(30);
      expect(scrolled).toContainEqual({ text: "Create project", how: { block: "nearest" } });
    } finally { Element.prototype.scrollIntoView = real; }
  });

  it("names a folder that does not exist and makes it only after the click", async () => {
    suggests(true);
    h.impl.createProject = async () => { throw new RequestError({ message: "The folder D:\\chips does not exist.", status: 400, code: null,
      body: { detail: { code: "folder_missing", folder: "D:\\chips", canCreate: true } } }); };
    await startScreen();
    await startWith("Examples");
    await put(folder(), "D:\\chips");
    await click("Create project");
    expect(card().textContent).toContain("The folder D:\\chips does not exist.");
    expect(toast()).toBe("");
    expect(made).toEqual([]);
    await click("Create this folder");
    expect(made).toEqual(["D:\\chips"]);
    expect(h.calls.createProject).toHaveLength(1); // the project is another click
    expect(card().textContent).toContain("The folder was created. Now create the project.");
    h.impl.createProject = async () => A;
    await click("Create project");
    expect(editor()).not.toBeNull();
    await command("file.new-project");
    expect(card().textContent).not.toContain("The folder was created"); // that was for the project before
    expect(start("Create new project").getAttribute("aria-pressed")).toBe("true");
    await command("file.examples");
    expect(start("Examples").getAttribute("aria-pressed")).toBe("true");
  });

  const inSettings = async (path: string) => {
    await key({ key: ",", ctrlKey: true });
    await put(dialog()!.querySelector<HTMLInputElement>('input[aria-label="Projects folder"]')!, path);
    await click("Save settings");
    expect(loadPreferences().projectsFolder).toBe(path);
  };

  it("follows a projects folder saved in Settings, but not over one the person typed", async () => {
    suggests(true);
    h.impl.createProject = async () => { throw new RequestError({ message: "The folder D:\\chips does not exist.", status: 400, code: null,
      body: { detail: { code: "folder_missing", folder: "D:\\chips", canCreate: true } } }); };
    await startScreen();
    await startWith("Examples");
    expect(folder().value).toBe(SUGGESTED);
    await inSettings("D:\\chips");
    expect(folder().value).toBe("D:\\chips");
    await click("Create project");
    expect(h.calls.createProject!.at(-1)![0]).toBe("D:\\chips");
    expect(button("Create this folder")).toBeDefined();
    await inSettings("E:\\lab");
    expect(folder().value).toBe("E:\\lab");
    expect(button("Create this folder")).toBeUndefined(); // the offer was for the folder before
    await put(folder(), "F:\\mine");
    await inSettings("D:\\chips");
    expect(folder().value).toBe("F:\\mine");
  });

  it("says in the first form that a folder or a name cannot work, and opens the setup only when both do", async () => {
    suggests(true);
    const refused = (message: string) => { h.impl.checkNewProject = async () => { throw new RequestError({ message, status: 400, code: null, body: { detail: message } }); }; };
    const enter = async () => { await act(async () => card().closest("form")!.requestSubmit()); await settle(); };
    refused("Z:\\ is not available. Connect that drive, or choose another folder.");
    await startScreen();
    await put(folder(), "Z:\\chips");
    await click("Create project");
    expect(dialog()).toBeNull();
    expect(card().textContent).toContain("Z:\\ is not available.");
    expect(toast()).toBe("");
    refused("D:\\chips\\My project already exists. Choose another project name, or another parent folder.");
    await put(folder(), "D:\\chips");
    await enter();
    expect(dialog()).toBeNull();
    await click("Use the name My project 2");
    h.impl.checkNewProject = async () => ({ path: "" });
    await enter();
    expect(h.calls.checkNewProject!.at(-1)).toEqual(["D:\\chips", "My project 2"]);
    expect(dialog()!.textContent).toContain("Set up My project 2");
    expect(h.calls.createProject).toBeUndefined();
  });

  it("starts every new project under a fresh name, not under the one of the project before", async () => {
    suggests(true);
    h.impl.createProject = async () => A;
    await startScreen();
    await startWith("Examples");
    await put(name(), "Stopwatch");
    await click("Create project");
    expect(editor()).not.toBeNull();
    await command("file.new-project");
    expect(name().value).toBe("My project");
    await put(name(), "Stopwatch");
    await command("file.examples");
    expect(name().value).toBe("Counter Lab");
  });

  it("offers the next name when a project with this name is there, and keeps the choices of the setup", async () => {
    suggests(true);
    const names: string[] = [], files: string[] = [];
    h.impl.createProject = async (...args: unknown[]) => {
      names.push(String(args[1]));
      if (names.length === 1) throw new RequestError({ message: "D:\\chips\\My project already exists. Choose another project name, or open the project that is there.", status: 400, code: null, body: null });
      return A;
    };
    h.impl.fileOperation = async (...args: unknown[]) => { files.push(String(args[2])); return {}; };
    h.impl.saveSettings = async () => A;
    await startScreen();
    await click("Create project");
    await fill("Top module name", "blinker", dialog()!);
    await click("Create project and files", dialog()!);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain("already exists");
    await click("Use the name My project 2", dialog()!);
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
    await click("Create project and files", dialog()!);
    expect(names).toEqual(["My project", "My project 2"]);
    expect(files.some(path => path.includes("blinker"))).toBe(true);
    // The two texts of the template speak about an example; the ones of this project carry its name and its files.
    const text = (name: string) => String((h.calls.writeFile as unknown[][]).find(call => call[1] === name)?.[2]);
    expect(text("README.md")).toMatch(/^# My project 2\n[^]*blinker/);
    expect(text("GUIDE.md")).toContain("**Run simulation**");
  });

  it("says it in the setup of an empty project as well, where the folder can be made without losing the choices", async () => {
    suggests(true);
    let canCreate = false;
    h.impl.createProject = async () => { throw new RequestError({ message: "The folder D:\\chips does not exist.", status: 400, code: null,
      body: { detail: { code: "folder_missing", folder: "D:\\chips", canCreate } } }); };
    await startScreen();
    await click("Create project");
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
    await fill("Top module name", "blinker", dialog()!);
    await click("Create project and files", dialog()!);
    const said = () => dialog()!.querySelector('[role="alert"]')!.textContent;
    expect(said()).toContain("The folder D:\\chips does not exist. Choose another parent folder.");
    expect(button("Create this folder", dialog()!)).toBeUndefined();
    canCreate = true;
    await click("Create project and files", dialog()!);
    expect(toast()).toBe("");
    await click("Create this folder", dialog()!);
    expect(made).toEqual(["D:\\chips"]);
    expect(said()).toContain("The folder was created. Now create the project.");
    h.impl.createProject = async () => A;
    h.impl.fileOperation = async () => ({});
    h.impl.saveSettings = async () => A;
    await click("Create project and files", dialog()!);
    expect(dialog()).toBeNull();
    expect(h.calls.saveSettings![0]![1]).toMatchObject({ design: { top: "blinker" } }); // what was chosen before
  });
});

describe("the colours of the window", () => {
  const page = document.documentElement;
  const look = () => [page.dataset.theme, page.dataset.palette];
  afterEach(() => { delete page.dataset.theme; delete page.dataset.palette; });

  it("opens in the saved theme and family, and a command changes one of them and saves it", async () => {
    savePreferences({ ...loadPreferences(), theme: "light", palette: "rose" });
    await start();
    expect(look()).toEqual(["light", "rose"]);
    await command("view.colours.ocean");
    expect(look()).toEqual(["light", "ocean"]);
    await command("view.theme.soft");
    expect(look()).toEqual(["soft", "ocean"]);
    expect(loadPreferences()).toMatchObject({ theme: "soft", palette: "ocean" });
    await command("view.colours.mint");
    expect(look()).toEqual(["soft", undefined]);
  });

  it("the button at the bottom goes through the four themes and keeps the family", async () => {
    savePreferences({ ...loadPreferences(), palette: "christmas" });
    await start();
    const seen: unknown[] = [look()];
    for (let turn = 0; turn < 4; turn++) { await act(async () => document.querySelector<HTMLButtonElement>(".status-theme")!.click()); seen.push(look()); }
    expect(seen).toEqual(["dark", "soft", "light", "contrast", "dark"].map(theme => [theme, "christmas"]));
  });
});

describe("the copy of the unsaved text that outlives a fault in the window", () => {
  it("is the latest text of the open file, and is gone when it was saved or another file is open", async () => {
    await start();
    expect(unsavedText()).toBeNull();
    await type("// alpha, typed\n");
    expect(unsavedText()).toEqual({ path: "rtl/counter.v", text: "// alpha, typed\n" });
    await key({ key: "s", ctrlKey: true });
    expect(unsavedText()).toBeNull();
    await type("// alpha, typed again\n");
    await openOther();
    await click("Discard changes");
    expect(editor()!.value).toBe("// beta counter\n");
    expect(unsavedText()).toBeNull();
  });
});

describe("a finished chip build shows its layout first", () => {
  const file = (name: string, path: string, mediaType = "text/plain") => ({ name, path, mediaType, size: 10 }) as Job["artifacts"][number];
  /** In the order a run records them: the netlist of synthesis, then the final views. The blocks of a project are runs of their own. */
  const views = [file("synthesis-counter.nl.v", "runs/a/06-yosys-synthesis/counter.nl.v"), file("metrics.json", "runs/a/final/metrics.json", "application/json"),
    file("counter.gds", "runs/a/final/gds/counter.gds", "application/octet-stream"), file("layout-preview.png", "runs/a/final/layout-preview.png", "image/png")];
  const build = async (patch: Partial<Job>, typing = false) => {
    h.impl.openProject = async () => project("alpha", { asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } } });
    h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "" });
    h.impl.startAsicFlow = async () => jobs["asic-1"]!;
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "running", artifacts: [] });
    await start();
    await command("run.asic");
    await act(async () => typing ? editor()!.focus() : (document.activeElement as HTMLElement | null)?.blur());
    await emit({ type: "job.completed", payload: { job: job("asic-1", { kind: "asic_flow", artifacts: views, ...patch }) } });
  };
  const shown = () => [...document.querySelectorAll<HTMLElement>('[data-testid="output"]')].map(item => item.textContent);

  it("shows the progress of a build that starts, and the page with Start now for one that waits in line", async () => {
    const front = () => [...document.querySelectorAll<HTMLElement>('[data-tile="pipeline"], [data-tile="flow"]')].filter(tile => !tile.closest("[hidden]")).map(tile => tile.dataset.tile);
    await build({ status: "running" });
    expect(front()).toContain("pipeline");
    expect(front()).not.toContain("flow");
    await emit({ type: "job.updated", payload: { job: job("asic-1", { kind: "asic_flow", status: "queued", artifacts: [], logs: ["[nanomuck] Waits for the build of Stopwatch to end."] }) } });
    expect(front()).toContain("flow");
  });

  it("opens the layout of a build that finished, also of one assembled from blocks", async () => {
    await build({ runOptions: { block: null } as never });
    expect(shown()).toEqual(["counter.gds"]);
    expect(h.focus.at(-1)?.id).toBe("output:asic-1:runs/a/final/gds/counter.gds");
  });
  it("a build that failed brings Problems to the front and says why; none of its files opens by itself", async () => {
    await build({ status: "failed", errorDetails: { stage: "setup", tool: "LibreLane", errorCode: null, category: "configuration", confirmed: true, rawLogReference: null, message: "PDK_ROOT is not set. Open Runtime setup." } });
    expect(shown()).toEqual([]);
    expect(h.focus.at(-1)?.id).toBe("problems");
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("The build failed: PDK_ROOT is not set.");
    expect(document.querySelector('[role="alert"]')!.textContent).not.toContain("Runtime setup");
    expect(button("Open evidence")).toBeDefined();
  });
  it("Review workspace asks for Results and Problems in one step, and the next command asks for its own panel only", async () => {
    await build({ status: "succeeded", artifacts: [] });
    await command("view.review-workspace");
    expect(h.focus.at(-1)).toMatchObject({ id: "problems", before: ["results"] });
    await command("panel.go.results");
    expect(h.focus.at(-1)?.id).toBe("results"); expect(h.focus.at(-1)).not.toHaveProperty("before");
  });
  it("a project with a saved layout is asked nothing that was asked in the project before it", async () => {
    await build({ status: "succeeded", artifacts: [] });
    await command("view.review-workspace");
    const side = { tabs: [], mode: "open", size: 300 };
    for (const stage of PRESET_IDS) localStorage.setItem(layoutKey(B.descriptorPath, stage), JSON.stringify({ v: 2, regions: { left: side, right: side, bottom: side }, centre: [{ tabs: ["design"] }], recent: [], pinned: [] }));
    const before = h.focus.length;
    h.impl.openProject = async () => B;
    await openOther(); await settle();
    expect(document.body.textContent).toContain("beta");
    expect(h.focus.slice(before)).toEqual([]);
  });
  it("a timing check starts by its own command, shows its times, and is never taken for a chip", async () => {
    await build({ status: "running" });
    await emit({ type: "job.completed", payload: { job: job("asic-1", { kind: "asic_flow", status: "cancelled" }) } });
    h.impl.startAsicFlow = async () => jobs["asic-2"] = job("asic-2", { kind: "asic_flow", status: "running", artifacts: [], runOptions: { toStep: "OpenROAD.STAPrePNR" } });
    await command("run.timing");
    expect(h.calls.startAsicFlow!.at(-1)![1]).toEqual({ toStep: "OpenROAD.STAPrePNR" });
    await act(async () => (document.activeElement as HTMLElement | null)?.blur());
    await emit({ type: "job.completed", payload: { job: job("asic-2", { kind: "asic_flow", stage: "partial", runOptions: { toStep: "OpenROAD.STAPrePNR" }, artifacts: views.slice(0, 1) }) } });
    expect(h.focus.at(-1)?.id).toBe("characterization");
    expect(shown()).toEqual([]);
  });
  it("a build that ended while the project was closed says nothing", async () => {
    await build({ status: "succeeded", artifacts: [] });
    await emit({ type: "job.completed", payload: { job: job("asic-0", { kind: "asic_flow", status: "failed", artifacts: views }) } });
    expect(toast()).toBe(""); expect(shown()).toEqual([]);
  });
  it("moves nothing while the person is typing: a note offers the layout", async () => {
    await build({}, true);
    expect(h.focus.some(request => request.id.startsWith("output:"))).toBe(false);
    expect(toast()).toContain("The build finished.");
    await click("Open the layout");
    expect(h.focus.at(-1)?.id).toBe("output:asic-1:runs/a/final/gds/counter.gds");
  });
  it("a failure does not move the person who is typing, and its message goes when the next run starts", async () => {
    await build({ status: "failed", error: "Routing failed." }, true);
    expect(h.focus.some(request => request.id === "problems")).toBe(false);
    expect(toast()).toContain("The build failed: Routing failed.");
    h.impl.startAsicFlow = async () => jobs["asic-2"] = job("asic-2", { kind: "asic_flow", status: "running", artifacts: [] });
    await command("run.asic");
    expect(toast()).toBe("");
  });
  it("keeps the words of every other output that a run opens", async () => {
    await build({ artifacts: views.slice(0, 2) }, true);
    expect(toast()).toContain("The run finished. synthesis-counter.nl.v is in a new tab.");
    expect(button("Open synthesis-counter.nl.v")).toBeDefined();
  });
});

describe("shell-6: a project switch never leaves one project's buffer under another", () => {
  it("opens a project whose first source is gone on its project file, and nothing is written there", async () => {
    await start();
    expect(editor()!.value).toBe("// alpha counter\n");
    await type("// alpha, an edit to throw away\n");
    delete disk[`${B.root}/rtl/counter.v`];
    await openOther();
    await click("Discard changes");
    expect(document.querySelector(".toast")?.textContent).toContain("rtl/counter.v");
    expect(editor()!.dataset.path).toBe("beta.sbproj");
    expect(editor()!.value).toBe(`{"name":"beta"}\n`);
    await key({ key: "s", ctrlKey: true });
    expect(writes()).toEqual([]);
  });

  it("makes the editor anew for an opened project, without the line a link of the one before asked for", async () => {
    await start();
    await command("open.file", { file: "rtl/counter.v", line: 1 });
    await vi.waitFor(() => expect(h.positions.length).toBeGreaterThan(0));
    const before = editor();
    h.positions.length = 0;
    await openOther(A.descriptorPath);
    expect(editor()).not.toBe(before);
    expect(h.positions).toEqual([]);
  });

  it("stays on the open project, with its buffer, when the other one cannot be read", async () => {
    await start();
    await type("// alpha, unsaved\n");
    h.impl.listFiles = async (where: string) => { if (where === B.root) throw new Error("The folder cannot be read."); return [{ path: "rtl/counter.v", kind: "file", size: 1 }]; };
    await openOther();
    await click("Discard changes");
    expect(document.querySelector(".toast")?.textContent).toContain("The folder cannot be read.");
    expect(localStorage.getItem("nanomuck.lastProject")).toBe(A.descriptorPath); // a reload comes back to the one on screen
    expect(editor()!.value).toBe("// alpha, unsaved\n");
    await key({ key: "s", ctrlKey: true });
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// alpha, unsaved\n" }]);
  });

  it("keeps what is typed while a slow project is opening: the switch stops and says so", async () => {
    await start();
    let finish!: () => void;
    const list = h.impl.listFiles!;
    h.impl.listFiles = async (where: string) => { if (where === B.root) await new Promise<void>(resolve => { finish = resolve; }); return list(where); };
    await openOther();
    await type("// alpha, typed while beta was opening\n");
    await act(async () => finish());
    await settle();
    expect(editor()!.value).toBe("// alpha, typed while beta was opening\n");
    expect(document.querySelector(".toast")?.textContent).toContain("beta was not opened");
    await key({ key: "s", ctrlKey: true });
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// alpha, typed while beta was opening\n" }]);
  });

  it("does not auto save text the user chose to discard while the project is switching", async () => {
    savePreferences({ ...loadPreferences(), autoSave: "afterDelay", autoSaveDelayMs: 200 });
    await start();
    await type("// alpha, thrown away\n");
    picked = B.descriptorPath;
    const open = h.impl.openProject!;
    h.impl.openProject = async (path: string) => { await new Promise(resolve => setTimeout(resolve, 400)); return open(path); };
    await command("file.open");
    await click("Discard changes");
    await settle(100);
    expect(editor()!.value).toBe("// beta counter\n");
    expect(writes()).toEqual([]);
  });

  it("the answer to a save that comes after another project was opened does not put the old project back", async () => {
    const profile = { schemaVersion: 1, id: "p", revision: "0.1.0", name: "Film", laboratory: null, substrate: { value: null, status: "unknown", source: null, note: "" }, materials: [], masks: [], rules: [], notes: [] };
    h.impl.processProfile = async () => ({ configured: false, fabricationApproved: false });
    h.impl.initializeProcessProfile = async () => ({ configured: true, fabricationApproved: false, profile, path: "p.json", sha256: "s", counts: {} });
    await start();
    await command("tools.microfabrication");
    const answer = hold("openProject", path => path === A.descriptorPath);
    await click("Create exploratory profile", dialog()!);
    await openOther();
    expect(editor()!.value).toBe("// beta counter\n");
    const looks = h.calls.projectOverview!.length;
    await answer();
    expect(h.calls.projectOverview!.length).toBe(looks);
    await type("// beta, changed\n");
    await command("file.save");
    expect(writes()).toEqual([{ where: B.root, path: "rtl/counter.v", content: "// beta, changed\n" }]); // with the old project back this text was sent to its file
  });

  it("keeps what is typed while the service is still opening the other project", async () => {
    await start();
    const finish = hold("openProject", path => path === B.descriptorPath);
    await openOther();
    await type("// alpha, typed during the open call\n");
    await finish();
    expect(editor()!.value).toBe("// alpha, typed during the open call\n");
    expect(toast()).toContain("beta was not opened");
    expect(localStorage.getItem("nanomuck.lastProject")).toBe(A.descriptorPath);
    await key({ key: "s", ctrlKey: true });
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// alpha, typed during the open call\n" }]);
  });

  it("keeps what is typed while a shared project is imported, and opens it once nothing would be lost", async () => {
    h.impl.importSuite = async () => B;
    await start();
    await command("file.import-bundle");
    await fill("ZIP file", "C:/bundles/beta.zip", dialog()!);
    await fill("Put it in this folder", "C:/p", dialog()!);
    const finish = hold("importSuite");
    await click("Import and open", dialog()!);
    await type("// alpha, typed during the import\n");
    await finish();
    expect(h.calls.importSuite).toEqual([["C:/bundles/beta.zip", "C:/p/beta"]]);
    expect(editor()!.value).toBe("// alpha, typed during the import\n");
    expect(dialog()!.textContent).toContain("The project was imported to C:/p/beta, but it is not open yet. beta was not opened");
    expect(writes()).toEqual([]);
    await click("Close", dialog()!);
    // The folder is there now, so it opens like any other project: first the text is saved or thrown away.
    await openOther();
    await click("Save", dialog()!);
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// alpha, typed during the import\n" }]);
    expect(editor()!.value).toBe("// beta counter\n");
  });

  it.each(["openProject", "listFiles"])("never shows or remembers a project that New project overtook (held at %s)", async held => {
    await start();
    const finish = hold(held, where => where === B.descriptorPath || where === B.root);
    await openOther();
    await command("file.new-project");
    await finish();
    expect(editor()).toBeNull();
    expect(localStorage.getItem("nanomuck.lastProject")).toBe(A.descriptorPath);
  });

  it("auto saves in the new project as soon as it is on screen, while its tools are still being asked", async () => {
    savePreferences({ ...loadPreferences(), autoSave: "afterDelay", autoSaveDelayMs: 200 });
    await start();
    h.impl.verilatorStatus = () => new Promise(() => undefined);
    await openOther();
    expect(editor()!.value).toBe("// beta counter\n");
    await type("// beta, typed while the tools are checked\n");
    await settle(80);
    expect(writes()).toEqual([{ where: B.root, path: "rtl/counter.v", content: "// beta, typed while the tools are checked\n" }]);
  });
});

describe("sharing: another person's tool versions and the share tab", () => {
  const refusal = () => Object.assign(new Error(lockMismatch.message), { status: 409 });
  /** A project with an ASIC flow (the runs a lock can refuse), its lock state and one allowed custom run. */
  const lockRoutes = () => {
    const posted: string[] = [];
    h.impl.openProject = async () => project("alpha", { asic: { pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } } });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      if (!url.includes("/api/v1/projects/lock")) return new Promise(() => undefined);
      if (init?.method === "POST") posted.push(new URL(url).pathname);
      return Promise.resolve(new Response(JSON.stringify(init?.method === "POST" ? { allowed: true, scope: "next run", expiresInSeconds: 300 } : lockMismatch)));
    });
    return posted;
  };

  it("a refused start opens the dialog instead of a toast, and run once starts exactly one job", async () => {
    const posted = lockRoutes();
    const started: string[] = [];
    h.impl.startAsicFlow = async () => {
      if (posted.length === 0) throw refusal();
      started.push("asic-1"); jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "running" }); return jobs["asic-1"];
    };
    await start();
    await command("run.build");
    expect(toast()).toBe("");
    expect(dialog()!.textContent).toContain("This project records other tool versions");
    expect(posted).toEqual([]); expect(started).toEqual([]);
    await click("Run once with this PC's tools", dialog()!);
    expect(posted).toEqual(["/api/v1/projects/lock/custom-run"]);
    expect(started).toEqual(["asic-1"]);
    expect(h.calls.startAsicFlow).toHaveLength(2);
    expect(dialog()).toBeNull();
  });

  it("Cancel leaves it at that, and any other failure is still a toast", async () => {
    const posted = lockRoutes();
    h.impl.startAsicFlow = async () => { throw refusal(); };
    await start();
    await command("run.build");
    await click("Cancel", dialog()!);
    expect(dialog()).toBeNull(); expect(posted).toEqual([]); expect(h.calls.startAsicFlow).toHaveLength(1);
    h.impl.startAsicFlow = async () => { throw new Error("The PDK is missing."); };
    await command("run.build");
    expect(dialog()).toBeNull(); expect(toast()).toContain("The PDK is missing.");
  });

  it("run once starts the run with the file as it is on disk, not with the text saved before the refusal", async () => {
    const posted = lockRoutes();
    h.impl.startAsicFlow = async () => { if (posted.length === 0) throw refusal(); jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "running" }); return jobs["asic-1"]; };
    await start();
    await type("// typed in the window\n");
    await command("run.build");
    expect(writes().map(item => item.content)).toEqual(["// typed in the window\n"]); // Build saves the open file first
    disk[`${A.root}/rtl/counter.v`] = "// restored from version control\n"; // as the dialog for an unreadable lock advises
    await click("Run once with this PC's tools", dialog()!);
    expect(h.calls.startAsicFlow).toHaveLength(2);
    expect(writes()).toHaveLength(1);
    expect(disk[`${A.root}/rtl/counter.v`]).toBe("// restored from version control\n");
  });

  it("a start refused after another project was opened is a message with the project's name, and asks nothing later", async () => {
    lockRoutes();
    const alpha = await h.impl.openProject!();
    h.impl.openProject = async (path: string) => path === B.descriptorPath ? B : alpha;
    await start();
    h.impl.startAsicFlow = async () => { throw refusal(); };
    const refuse = hold("startAsicFlow");
    await command("run.build");
    await openOther();
    await refuse();
    expect(dialog()).toBeNull();
    expect(toast()).toContain("alpha: This project is pinned to toolchain bundle");
    expect(toast()).toContain("the run was not started"); expect(toast()).not.toContain("Options:");
    await openOther(A.descriptorPath);
    expect(editor()!.value).toBe("// alpha counter\n");
    expect(dialog()).toBeNull();
  });

  it("a question about a start that is open when another project arrives is gone, also when the project comes back", async () => {
    lockRoutes();
    const alpha = await h.impl.openProject!();
    h.impl.openProject = async (path: string) => path === B.descriptorPath ? B : alpha;
    h.impl.startAsicFlow = async () => { throw refusal(); };
    await start();
    const arrive = hold("openProject", path => path === B.descriptorPath);
    await openOther();
    await command("run.build");
    expect(dialog()!.textContent).toContain("This project records other tool versions");
    await arrive();
    expect(editor()!.value).toBe("// beta counter\n"); expect(dialog()).toBeNull();
    await openOther(A.descriptorPath);
    expect(editor()!.value).toBe("// alpha counter\n"); expect(dialog()).toBeNull();
  });

  /** A suite whose share tab lists two files, and a service that makes the ZIP. */
  const shareRoutes = () => {
    const file = (path: string, why: string) => ({ path, why, state: "present", reason: null });
    h.impl.suiteState = async () => ({ manifest: { schemaVersion: 1, name: "suite", tools: {} }, sha256: "s", bindings: {}, catalogue: [], presets: {}, limits: "" });
    h.impl.exportSuite = async () => ({ path: ".wafersmith/exports/alpha-0123456789ab.zip", files: 2, sha256: "ab".repeat(32) });
    vi.stubGlobal("fetch", (url: string) => url.includes("declared-files")
      ? Promise.resolve(new Response(JSON.stringify({ files: [file("alpha.sbproj", "project file"), file("rtl/counter.v", "design source"), file("nanomuck.lock.json", "tool versions")], others: [] })))
      : new Promise(() => undefined));
  };

  it("saves the open file and makes the ZIP with the first click", async () => {
    shareRoutes();
    await start();
    await type("// alpha edited\n");
    await command("file.share");
    const tile = document.querySelector<HTMLElement>('[data-tile="suite"]')!;
    await act(async () => [...tile.querySelectorAll("label")].find(item => item.textContent!.includes("I reviewed"))!.querySelector("input")!.click());
    await click("Create the ZIP", tile);
    expect(tile.querySelector('[role="alert"]')).toBeNull();
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// alpha edited\n" }]);
    expect(h.calls.exportSuite).toHaveLength(1);
    expect(h.calls.writeFile).toHaveLength(1);
    expect(tile.textContent).toContain("The ZIP is ready.");
  });

  it("asks before a shared ZIP takes the place of a file with unsaved text", async () => {
    shareRoutes();
    h.impl.importSuite = async () => B;
    await start();
    await type("// alpha edited\n");
    await command("file.import-bundle");
    await fill("ZIP file", "C:/bundles/beta.zip", dialog()!);
    await fill("Put it in this folder", "C:/p", dialog()!);
    await click("Import and open", dialog()!);
    const question = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].find(box => box.textContent!.includes("has unsaved changes"))!;
    expect(question().textContent).toContain("rtl/counter.v has unsaved changes. Opening a shared project closes it.");
    await click("Cancel", question());
    expect([writes(), h.calls.importSuite]).toEqual([[], undefined]);
    expect(editor()!.value).toBe("// alpha edited\n");
    await click("Import and open", dialog()!); // the ZIP dialog is still there with what was filled in
    await click("Save", question());
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// alpha edited\n" }]);
    expect(h.calls.importSuite).toHaveLength(1);
    expect(dialog()).toBeNull();
    expect(editor()!.value).toBe("// beta counter\n");
  });

  it("says that a text is not saved while the service does not answer, and keeps it", async () => {
    h.impl.writeFile = async () => { throw new Error("NanoMuck's service does not answer. What you asked for may have been done already: look before you repeat it."); };
    await start();
    await type("// alpha edited\n");
    await command("file.save");
    expect(toast()).toContain("Not saved: NanoMuck's service does not answer. Your text stays in the window. Try again in a moment.");
    expect(document.body.textContent).not.toContain("folder is gone");
  });

  it("says that the folder of the project is gone, with its ways out, and looks again", async () => {
    await start();
    await type("// alpha edited\n");
    const open = h.impl.openProject!;
    h.impl.writeFile = async () => { throw new Error("This file or folder is not there any more: p/alpha."); };
    h.impl.openProject = async () => { throw new Error("C:/p/alpha/alpha.sbproj is not there any more. It was moved, renamed or deleted. Press Open project and choose it again."); };
    await command("file.save"); await settle(30);
    const box = () => [...document.querySelectorAll('[role="alert"]')].find(item => item.textContent!.includes("folder is gone"));
    expect(box()!.textContent).toContain("Your text that is not saved is still in the editor");
    expect([...box()!.querySelectorAll("button")].map(item => item.textContent)).toEqual(["Find project…", "Look again", "Close project"]);
    await click("Look again", box()!); await settle(30);
    expect(box()).toBeDefined();
    h.impl.openProject = open; // the folder has its old name again
    await click("Look again", box()!); await settle(30);
    expect(box()).toBeUndefined();
  });

  it("makes no ZIP when the open file cannot be saved", async () => {
    shareRoutes();
    h.impl.writeFile = async () => { throw new Error("The disk is full."); };
    await start();
    await type("// alpha edited\n");
    await command("file.share");
    const tile = document.querySelector<HTMLElement>('[data-tile="suite"]')!;
    await act(async () => [...tile.querySelectorAll("label")].find(item => item.textContent!.includes("I reviewed"))!.querySelector("input")!.click());
    await click("Create the ZIP", tile);
    expect(tile.querySelector('[role="alert"]')!.textContent).toBe("The disk is full.");
    expect(h.calls.exportSuite).toBeUndefined();
  });

  it("Share project opens the Design suite on its share tab, also when the suite was open on another one", async () => {
    h.impl.suiteState = async () => ({ manifest: { schemaVersion: 1, name: "suite", tools: {} }, sha256: "s", bindings: {}, catalogue: [], presets: {}, limits: "" });
    await start();
    const pressed = () => document.querySelector('[data-tile="suite"] nav button[aria-pressed="true"]')?.textContent;
    await command("tools.suite");
    expect(pressed()).toBe("Tools & workflow");
    await command("file.share");
    expect(pressed()).toBe("Share / import");
    await click("AI assistant");
    await command("file.share");
    expect(pressed()).toBe("Share / import");
    await click("Tool versions");
    await command("tools.suite"); // "Choose the tools" and "Open the project's tools" run it
    expect(pressed()).toBe("Tools & workflow");
  });
});

describe("shell-2: the other project opens in its own stage", () => {
  it("mounts the new project's workspace in that project's stage, never in the previous one", async () => {
    saveStage(B.descriptorPath, "review");
    await start();
    const list = h.impl.listFiles!;
    h.impl.listFiles = async (where: string) => { await new Promise(resolve => setTimeout(resolve, 20)); return list(where); }; // as slow as a request: the window draws in between
    await openOther();
    await settle(10);
    expect(h.mounts.filter(mount => mount.key.includes("beta")).map(mount => mount.preset)).toEqual(["review"]);
  });
});

describe("a project's workspace mounts with what it saved", () => {
  it("has its saved output tabs and Results at the first mount, so they keep their places and their front", async () => {
    jobs["sim-7"] = job("sim-7", { projectRoot: B.root });
    localStorage.setItem(`nanomuck.workspace.${B.descriptorPath}`, JSON.stringify({ resultsOpen: true, resultsView: "review" }));
    localStorage.setItem(`nanomuck.workspace.${B.descriptorPath}.outputs`, JSON.stringify([{ job: "sim-7", path: ".wafersmith/runs/sim-7/wave.vcd" }]));
    await start();
    await openOther();
    const mounted = h.mounts.find(mount => mount.key.includes("beta"))!;
    expect(mounted.tiles).toEqual(expect.arrayContaining(["results", "output:sim-7:.wafersmith/runs/sim-7/wave.vcd"]));
    expect(document.querySelectorAll('[data-testid="output"]')).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(`nanomuck.workspace.${B.descriptorPath}.outputs`)!)).toHaveLength(1);
  });
});

describe("shell-1: closing with unsaved changes asks", () => {
  const leave = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

  it("holds a reload or a closed browser window back only while the file is unsaved", async () => {
    await start();
    expect(leave()).toBe(false);
    await type("// unsaved\n");
    expect(leave()).toBe(true);
    await key({ key: "s", ctrlKey: true });
    expect(leave()).toBe(false);
  });

  /** The title-bar close as Tauri 2 handles it: with no listener at all the window just closes. Otherwise it is held back and the loaded
   * page's listeners answer; each destroys the window unless its handler prevented that. */
  const requestClose = async () => {
    const event = { preventDefault: vi.fn() };
    await act(async () => {
      if (!h.listeners.length) { await (h.destroy as Call)(); return; }
      for (const { handler } of h.listeners.filter(entry => entry.page === h.page)) { await handler(event); if (!event.preventDefault.mock.calls.length) await (h.destroy as Call)(); }
    });
    await settle(); return event;
  };
  const desktop = async () => { Object.assign(window, { __TAURI_INTERNALS__: {} }); await start(); await type("// unsaved\n"); await settle(); };

  it("asks Save, Discard or Cancel before the desktop window closes", async () => {
    await desktop();
    const event = await requestClose();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("rtl/counter.v");
    await click("Cancel");
    expect(dialog()).toBeNull();
    expect(h.destroy).not.toHaveBeenCalled();
    expect(editor()!.value).toBe("// unsaved\n");

    await requestClose();
    await click("Save and close");
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// unsaved\n" }]);
    expect(h.destroy).toHaveBeenCalledTimes(1);
  });

  it("closes without writing after Discard, and stays open when the save fails", async () => {
    await desktop();
    h.impl.writeFile = async () => { throw new Error("The disk is full."); };
    await requestClose();
    await click("Save and close");
    expect(h.destroy).not.toHaveBeenCalled();
    expect(editor()!.value).toBe("// unsaved\n");
    await requestClose();
    await click("Discard and close");
    expect(h.destroy).toHaveBeenCalledTimes(1);
  });

  it("asks before the tab of a file with unsaved text goes, and leaves nothing unsaved out of sight", async () => {
    await start();
    await type("// alpha edited\n");
    await click("Close tab design");
    expect(dialog()!.textContent).toContain("Closing its tab takes it off the screen.");
    await click("Cancel", dialog()!);
    expect(editor()!.value).toBe("// alpha edited\n");
    await click("Close tab design");
    await click("Discard changes", dialog()!);
    expect(editor()).toBeNull();
    expect(leave()).toBe(false); // nothing is unsaved any more
    await act(async () => document.querySelector<HTMLButtonElement>('.tree-row[title="rtl/counter.v"]')!.click()); await settle();
    expect(editor()!.value).toBe("// alpha counter\n");
    await click("Close tab design");
    expect(dialog()).toBeNull(); // nothing to ask
    expect([editor(), writes()]).toEqual([null, []]);
  });

  it("asks about an open drawing tool, and closes at the answer; a tool that has ended does not hold the window", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    let status = "running";
    const tool = () => ({ id: "embed-7", tool: "magic", status, command: [], projectRoot: A.root, path: "layout/top.mag", logs: [], error: null });
    h.impl.launchEmbeddedTool = async () => tool();
    h.impl.getEmbeddedTool = async () => tool();
    await start();
    await command("tools.magic");
    await settle(80);
    const event = await requestClose();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("Magic is still open");
    await requestClose(); // a second press of X
    expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).toHaveLength(1);
    await click("Back to Magic");
    expect(h.destroy).not.toHaveBeenCalled();
    await requestClose();
    await click("Close anyway");
    expect(h.destroy).toHaveBeenCalledTimes(1);
  });

  it.each([["Continue in the background", "finish"], ["Stop the build and close", "stop"]])("asks what happens to a running build: %s", async (label, work) => {
    vi.stubGlobal("fetch", async (url: string) => String(url).endsWith("/api/v1/activity") ? { ok: true, json: async () => ({ idle: false, checkedAt: null, reasons: [
      { kind: "pipeline", id: "pipe-1", summary: "beta: chip build is running", projectRoot: B.root, startedAt: "2026-12-22T10:00:00Z" }] }) } : new Promise(() => undefined));
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await start(); await settle(400);
    expect((await requestClose()).preventDefault).toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("beta: chip build is running");
    await click("Cancel");
    expect(h.destroy).not.toHaveBeenCalled();
    await requestClose();
    await click(label);
    expect(h.destroy.mock.calls).toEqual([[work]]);
  });

  const activity = (reasons: unknown[]) => vi.stubGlobal("fetch", async (url: string) => String(url).endsWith("/api/v1/activity") ? { ok: true, json: async () => ({ idle: !reasons.length, checkedAt: null, reasons }) } : new Promise(() => undefined));
  it("asks about a build that is only starting: Linux still tells which tools there are", async () => {
    const reasons: unknown[] = []; activity(reasons);
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await start(); await settle(400);
    let answer = () => {};
    const sent = countStart({ method: "POST" }, () => new Promise<void>(done => { answer = done; }));
    reasons.push({ kind: "job", id: "asic-1", summary: "alpha: chip build is starting", projectRoot: A.root, projectName: "alpha", startedAt: null });
    expect((await requestClose()).preventDefault).toHaveBeenCalled(); await settle();
    expect(dialog()!.textContent).toContain("alpha: chip build is starting");
    await click("Cancel");
    expect(h.destroy).not.toHaveBeenCalled();
    answer(); await sent; // also in the moment after the answer, when the list of running work is only asked for
    await requestClose(); await settle();
    await click("Stop the build and close");
    expect(h.destroy.mock.calls).toEqual([["stop"]]);
  });

  it("closes without a question when what was sent starts nothing", async () => {
    activity([]);
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await start(); await settle(400);
    void countStart({ method: "POST" }, () => new Promise<void>(() => undefined));
    await requestClose(); await settle();
    expect(dialog()).toBeNull();
    expect(h.destroy.mock.calls).toEqual([["finish"]]);
  });

  it("Ctrl and the mouse wheel make the whole window larger, but not in a browser, which has its own zoom", async () => {
    const turn = () => act(async () => { document.body.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true })); });
    const zoom = () => JSON.parse(localStorage.getItem("nanomuck.preferences.v1") ?? "{}").zoom ?? 100;
    await start(); await turn(); await settle();
    expect(zoom()).toBe(100);
    await act(async () => root.unmount()); host.remove();
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await start(); await turn(); await settle();
    expect(zoom()).toBeGreaterThan(100);
  });

  it("lets a window without unsaved changes close, through one listener for the app's lifetime", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    await start();
    expect(h.listeners).toHaveLength(1);
    const [listener] = h.listeners;
    expect((await requestClose()).preventDefault).not.toHaveBeenCalled();
    expect(h.destroy).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    await type("// unsaved\n"); await key({ key: "s", ctrlKey: true }); await type("// again\n"); await settle();
    expect(h.listeners).toEqual([listener]);
    await key({ key: "s", ctrlKey: true });
    expect((await requestClose()).preventDefault).not.toHaveBeenCalled();
    expect(h.destroy).toHaveBeenCalledTimes(2);
  });

  it("can still be closed after a reload that left unsaved text behind", async () => {
    await desktop();
    expect(leave()).toBe(true); // the page asks; the user leaves anyway
    h.page += 1; // the old page's script is gone: nothing of it unlistens or answers, and Tauri still holds its listener
    await act(async () => root.unmount()); host.remove();
    await start();
    await requestClose();
    expect(dialog()).toBeNull();
    expect(h.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("a drawing tool that runs on", () => {
  const entry = (patch: Record<string, unknown> = {}) => ({ kind: "native_tool", id: "embed-7", summary: "xschem is open", tool: "xschem", path: "sch/top.sch", projectRoot: A.root.toUpperCase(), projectName: "alpha", descriptorPath: A.descriptorPath, ...patch });
  const runs = (...reasons: unknown[]) => vi.stubGlobal("fetch", async (url: string) => String(url).endsWith("/api/v1/activity")
    ? { ok: true, json: async () => ({ idle: !reasons.length, reasons, checkedAt: null }) } : new Promise(() => undefined));
  const launch = (patch: Record<string, unknown> = {}) => ({ id: "embed-7", tool: "xschem", status: "running", command: [], projectRoot: A.root, path: "sch/top.sch", logs: [], viewerUrl: null, selectedNets: [], ...patch });
  const tile = () => document.querySelector('[data-tile="native"]');
  beforeEach(() => { h.impl.getEmbeddedTool = async () => launch(); h.impl.stopEmbeddedTool = async () => launch({ status: "cancelled" }); h.impl.launchEmbeddedTool = async (tool: string) => launch({ id: "embed-8", tool }); });

  it("comes back in its tab after a reload, without a new start, and stays closed when the person closes it", async () => {
    runs(entry());
    await start(); await settle(80);
    expect(tile()).not.toBeNull();
    expect(h.calls.launchEmbeddedTool).toBeUndefined();
    await click("Close tab native");
    await emit({ type: "job.updated", payload: { job: job("sim-1") } });
    await settle(80);
    expect(tile()).toBeNull();
  });

  it("goes back to the sheet it was opened from when it is stopped", async () => {
    runs(entry());
    await start(); await settle(80);
    const before = h.focus.length;
    await command("tools.klayout"); await click("Stop Xschem"); // KLayout opens from the file in the editor
    await settle(30);
    await click("Stop session"); await click("Confirm stop"); await settle(30);
    expect(tile()).toBeNull();
    expect(h.focus.slice(before).at(-1)).toMatchObject({ id: "design", quiet: true, passive: true });
  });

  describe("while it is being stopped", () => {
    const CLOCK = "constraints/counter.sdc", DRAWING = "sch/cell.sym", there = (file: string) => `${A.root}/${file}`;
    /** Xschem has the open drawing; "Stop session" is pressed, and the answer of the service comes when the returned function is called. */
    const stopping = async () => {
      disk[there(DRAWING)] = "v {drawn}\n";
      runs(entry({ path: DRAWING })); h.impl.getEmbeddedTool = async () => launch({ path: DRAWING });
      await start(); await settle(80);
      await command("open.file", { file: DRAWING, line: 1 });
      const finish = hold("stopEmbeddedTool");
      await click("Stop session"); await click("Confirm stop");
      return async () => { await finish(); await settle(30); expect(tile()).toBeNull(); };
    };

    it("a file that is opened meanwhile is saved without a question", async () => {
      const finish = await stopping();
      await command("open.file", { file: CLOCK, line: 1 });
      await finish();
      await type("# faster clock\n");
      await key({ key: "s", code: "KeyS", ctrlKey: true });
      expect(dialog()?.textContent ?? "no question").toBe("no question");
      expect(h.calls.writeFile).toEqual([[A.root, CLOCK, "# faster clock\n", "# alpha clock\n"]]);
      expect(disk[there(CLOCK)]).toBe("# faster clock\n");
    });

    it.each([["as it was read", "# alpha clock\n"], ["as it was typed", "# faster clock\n"]])("a file that is opened meanwhile keeps its text %s", async (_how, text) => {
      const finish = await stopping();
      await command("open.file", { file: CLOCK, line: 1 });
      if (text !== editor()!.value) await type(text);
      await finish();
      expect(editor()!.dataset.path).toBe(CLOCK);
      expect(editor()!.value).toBe(text);
    });

    it("the drawing is shown as the tool saved it last", async () => {
      const finish = await stopping();
      disk[there(DRAWING)] = "v {drawn last}\n";
      await finish();
      expect(editor()!.value).toBe("v {drawn last}\n");
      expect(unsavedText()).toBeNull();
    });

    it("what is typed into the drawing meanwhile stays", async () => {
      const finish = await stopping();
      await type("v {typed}\n");
      await finish();
      expect(editor()!.value).toBe("v {typed}\n");
    });
  });

  it("asks before another tool takes its place", async () => {
    runs(entry());
    await start(); await settle(80);
    await command("tools.klayout");
    expect(dialog()?.textContent).toContain("Xschem is open on sch/top.sch. One drawing tool can be open at a time.");
    await click("Back to Xschem");
    expect(h.calls.launchEmbeddedTool).toBeUndefined();
    await command("tools.klayout");
    await click("Stop Xschem");
    expect(h.calls.stopEmbeddedTool).toEqual([["embed-7"]]);
    expect(h.calls.launchEmbeddedTool).toHaveLength(1);
  });

  const chip = (patch: Partial<ProjectOverview["runs"][number]> = {}) => ({ id: "asic-1", kind: "asic_flow", label: "Chip build", status: "succeeded", createdAt: "2026-12-20T10:00:00Z", accepted: true, ...patch }) as ProjectOverview["runs"][number];
  it("Open openroad and Open klayout show the last finished chip", async () => {
    runs();
    overview = { runs: [chip({ id: "asic-2", createdAt: "2026-12-21T10:00:00Z", block: "adder" }), chip()] };
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow", artifacts: ["gds", "odb"].map(kind => ({ name: `top.${kind}`, path: `.wafersmith/runs/asic-1/final/${kind}/top.${kind}`, mediaType: "application/octet-stream" }) as Job["artifacts"][number]) });
    await start(); await settle(80);
    await command("tools.openroad"); await settle(30);
    expect(h.calls.launchEmbeddedTool!.at(-1)!.slice(0, 3)).toEqual(["openroad", A.root, ".wafersmith/runs/asic-1/final/odb/top.odb"]);
    await command("tools.klayout"); await click("Stop OpenROAD"); await settle(30);
    expect(h.calls.launchEmbeddedTool!.at(-1)!.slice(0, 3)).toEqual(["klayout", A.root, ".wafersmith/runs/asic-1/final/gds/top.gds"]);
  });

  it("Open openroad starts nothing without a finished chip, and says so", async () => {
    runs();
    overview = { runs: [chip({ status: "failed" })] };
    await start(); await settle(80);
    await command("tools.openroad"); await settle(30);
    expect(h.calls.launchEmbeddedTool).toBeUndefined();
    expect(document.body.textContent).toContain("No finished chip yet. Build the chip first");
  });

  it("Open openroad says that the build could not be read, and does not ask for a new one", async () => {
    runs();
    overview = { runs: [chip()] };
    await start(); await settle(80);
    await command("tools.openroad"); await settle(30);
    expect(h.calls.launchEmbeddedTool).toBeUndefined();
    expect(document.body.textContent).toContain("No job asic-1");
    expect(document.body.textContent).not.toContain("Build the chip again");
  });

  it("is not shown in another project, and names the project it is in", async () => {
    runs(entry({ projectRoot: B.root, projectName: "beta", descriptorPath: B.descriptorPath }));
    await start(); await settle(80);
    expect(tile()).toBeNull();
    await command("tools.magic");
    expect(dialog()?.textContent).toContain("Xschem is open on sch/top.sch in beta.");
    await click("Open that project");
    expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("// beta counter\n");
  });
});

describe("what the window waits for", () => {
  const sign = () => document.querySelector(".toast.busy")?.textContent?.trim() ?? null;
  it("says that a simulation is starting while Linux has not answered, and stops saying it when the run is there", async () => {
    await start();
    h.impl.startSimulation = async () => { jobs["sim-1"] = job("sim-1", { status: "running", stage: "compiling", artifacts: [] }); return jobs["sim-1"]!; };
    const answer = hold("startSimulation");
    await command("run.simulate");
    await settle(120);
    expect(sign()).toBe("Starting the simulation. Waiting for Linux.");
    await answer();
    expect(sign()).toBeNull();
  });

  it("calls a timing check by its name while it starts", async () => {
    h.impl.openProject = async () => project("alpha", { asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 } } });
    await start();
    const answer = hold("startAsicFlow");
    await command("run.timing");
    await settle(120);
    expect(sign()).toBe("Starting the timing check. Waiting for Linux.");
    await answer();
  });

  it("shows a stopped service in red words, not the green of its last answer", async () => {
    await start();
    h.daemon.connection = "offline";
    await act(async () => h.daemon.rerender());
    expect(document.querySelector(".status-daemon")?.textContent).toBe("Service stopped");
    expect(document.querySelector(".status-daemon [data-status]")?.getAttribute("data-status")).toBe("failed");
  });
});

describe("one way out of a project", () => {
  const tool = (status: string) => ({ id: "embed-1", tool: "magic", status, command: [], projectRoot: A.root, path: "layout/top.mag", logs: [], viewerUrl: null, selectedNets: [] });
  const openMagic = async (status = "running") => {
    h.impl.launchEmbeddedTool = async () => tool(status); h.impl.getEmbeddedTool = async () => tool(status); h.impl.stopEmbeddedTool = async () => tool("cancelled");
    await command("tools.magic");
    expect(document.querySelector('[data-tile="native"]')).not.toBeNull();
  };
  const shown = () => editor()?.value;
  const leave = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
  const Form = ({ name }: { name: string }) => { useUnsaved(name, true); return null; };
  const form = async (name: string) => { const box = document.createElement("div"); const inner = createRoot(box); await act(async () => inner.render(<Form name={name} />)); return () => act(async () => inner.unmount()); };

  it("asks about a drawing tool that works, and ends it only when the other project is there", async () => {
    await start();
    await openMagic();
    await openOther();
    expect(dialog()?.textContent).toContain("Magic is still open");
    expect(h.calls.openProject).toHaveLength(1);
    await click("Cancel");
    expect(h.calls.stopEmbeddedTool).toBeUndefined();
    await openOther(null as never); // the file window is closed without a choice
    await click("Stop Magic");
    expect(h.calls.stopEmbeddedTool).toBeUndefined();
    expect(document.querySelector('[data-tile="native"]')).not.toBeNull();
    await openOther();
    await click("Stop Magic");
    expect(h.calls.stopEmbeddedTool).toEqual([["embed-1"]]);
    expect(shown()).toBe("// beta counter\n");
  });

  it("goes back to the tool, and a tool that has ended holds nobody", async () => {
    await start();
    await openMagic();
    await click("Close tab native");
    await openOther();
    await click("Back to Magic");
    expect(document.querySelector('[data-tile="native"]')).not.toBeNull();
    expect(shown()).toBe("// alpha counter\n");
    h.impl.launchEmbeddedTool = h.impl.getEmbeddedTool = async () => tool("exited");
    await command("tools.magic"); // it was closed in its own window a moment ago: the service knows, so it starts anew
    expect(h.calls.launchEmbeddedTool).toHaveLength(2);
    await openOther();
    expect(dialog()).toBeNull();
    expect(shown()).toBe("// beta counter\n");
  });

  it("names the forms with changes before the open file is asked about, and Go back changes nothing", async () => {
    await start();
    const close = await form("Chip & pads");
    expect(leave()).toBe(true);
    await type("// typed\n");
    await openOther();
    expect([...dialog()!.querySelectorAll("li")].map(item => item.textContent)).toEqual(["Chip & pads"]);
    await click("Go back");
    expect(h.calls.openProject).toHaveLength(1);
    expect(shown()).toBe("// typed\n");
    await openOther();
    await click("Discard changes");
    expect(dialog()?.textContent).toContain("rtl/counter.v has unsaved changes.");
    await click("Discard changes");
    expect(shown()).toBe("// beta counter\n");
    expect(writes()).toEqual([]);
    await close();
    expect(leave()).toBe(false);
  });

  it("asks before a new project is started, too", async () => {
    await start();
    await openMagic();
    await command("file.new-project");
    await click("Stop Magic");
    expect(h.calls.stopEmbeddedTool).toEqual([["embed-1"]]);
    expect(document.querySelector(".create-card")).not.toBeNull();
  });
});

describe("shell-4: opening another file never saves or drops the unsaved one on its own", () => {
  const toConstraint = () => command("open.file", { file: "constraints/counter.sdc", line: 1 });

  it("asks first; Cancel changes nothing, Discard opens without writing, Save writes then opens", async () => {
    await start();
    await type("// experiment\n");
    await toConstraint();
    expect(dialog()?.textContent).toContain("rtl/counter.v");
    await click("Cancel");
    expect(editor()!.value).toBe("// experiment\n");
    expect(writes()).toEqual([]);

    await toConstraint();
    await click("Discard changes");
    expect(editor()!.value).toBe("# alpha clock\n");
    expect(writes()).toEqual([]);

    await command("open.file", { file: "rtl/counter.v", line: 1 });
    await type("// kept\n");
    await toConstraint();
    await click("Save", dialog()!);
    expect(dialog()).toBeNull();
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// kept\n" }]);
    expect(editor()!.value).toBe("# alpha clock\n");
  });

  it("does not mark the file opened while a save was on its way as unsaved when the write returns", async () => {
    await start();
    await type("// experiment\n");
    const finish = hold("writeFile");
    await key({ key: "s", code: "KeyS", ctrlKey: true });   // the write is held
    await toConstraint();
    await click("Discard changes");
    expect(editor()!.value).toBe("# alpha clock\n");
    await finish();
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// experiment\n" }]);
    expect(editor()!.value).toBe("# alpha clock\n");
    await command("open.file", { file: "rtl/counter.v", line: 1 });
    expect(dialog()).toBeNull();                              // nothing unsaved to ask about
    expect(editor()!.value).toBe("// experiment\n");
  });

  const slowLink = async () => {
    await start();
    const finish = hold("readFile", (_root, path) => path.endsWith(".sdc"));
    return { finish, open: () => command("open.file", { file: "constraints/counter.sdc", line: 1 }) };
  };

  it("keeps text typed into a clean file while the link is still reading the other one", async () => {
    const { finish, open } = await slowLink();
    await open();
    await type("// alpha, typed while the constraint was read\n");
    await finish();
    expect(editor()!.value).toBe("// alpha, typed while the constraint was read\n");
    expect(editor()!.dataset.path).toBe("rtl/counter.v");
    expect(toast()).toContain("constraints/counter.sdc was not opened");
    expect(writes()).toEqual([]);
  });

  it("keeps text typed after the Discard answer while the other file is read, and honours the answer otherwise", async () => {
    const { finish, open } = await slowLink();
    await type("// first\n");
    await open();
    await click("Discard changes");
    await type("// second, typed after the answer\n");
    await finish();
    expect(editor()!.value).toBe("// second, typed after the answer\n");
    expect(editor()!.dataset.path).toBe("rtl/counter.v");
    await open();
    await click("Discard changes");
    await finish();
    expect(editor()!.value).toBe("# alpha clock\n");
    expect(writes()).toEqual([]);
  });

  it("only moves to the line when the user types in the very file the link is still reading", async () => {
    await start();
    const finish = hold("readFile", (_root, path) => path.endsWith("counter.v"));
    await command("open.file", { file: "rtl/counter.v", line: 1 });
    await type("// typed while its own link was read\n");
    await finish();
    expect(editor()!.value).toBe("// typed while its own link was read\n");
    expect(toast()).toBe("");
    expect(dialog()).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("only moves to the line when the target is the file already open", async () => {
    await start();
    await type("// still unsaved\n");
    await command("open.file", { file: "rtl/counter.v", line: 1 });
    expect(dialog()).toBeNull();
    expect(editor()!.value).toBe("// still unsaved\n");
    expect(writes()).toEqual([]);
  });
});

describe("shell-7: a terminal command runs once", () => {
  it("reopening the terminal or switching projects does not run it again", async () => {
    await start();
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow" });
    await command("run.steps", { job: "asic-1", step: "x" });
    await click("Run in terminal");
    expect(h.calls.createTerminal).toEqual([[A.descriptorPath, "runs/asic-1", "make eject"]]);
    await click("Close tab terminal");
    await key({ key: "`", code: "Backquote", ctrlKey: true });
    expect(h.calls.createTerminal).toHaveLength(2);
    expect(h.calls.createTerminal![1]![2]).toBe("");
    await openOther();
    expect(h.calls.createTerminal!.at(-1)).toEqual([B.descriptorPath, "", ""]);
    expect(h.calls.createTerminal!.filter(call => call[2] === "make eject")).toHaveLength(1);
  });
});

describe("shell-3: a run that ends does not take the editor", () => {
  const running = () => { jobs["sim-1"] = job("sim-1", { status: "running", artifacts: [] }); h.impl.startSimulation = async () => jobs["sim-1"]!; };
  const finish = async () => { jobs["sim-1"] = job("sim-1"); await emit({ type: "job.completed", timestamp: "t1", payload: { job: jobs["sim-1"] } }); };

  it("adds the waveform behind the editor while the user types, and offers to open it", async () => {
    await start();
    running();
    await command("run.simulate");
    editor()!.focus();
    const before = h.focus.length;
    await finish();
    const tab = document.querySelector<HTMLElement>('[data-tile="output:sim-1:.wafersmith/runs/sim-1/wave.vcd"]');
    expect(tab?.dataset.background).toBe("true");
    expect(h.focus.slice(before)).toEqual([]);
    expect(document.activeElement).toBe(editor());
    await click("Open wave.vcd");
    expect(h.focus.at(-1)).toMatchObject({ id: "output:sim-1:.wafersmith/runs/sim-1/wave.vcd" });
    expect(h.focus.at(-1)!.passive).toBeFalsy();
    expect(button("Open wave.vcd")).toBeUndefined();
    // The user asked for it: it is their tab now, which the next run's output does not replace.
    expect(document.querySelector<HTMLElement>('[data-tile="output:sim-1:.wafersmith/runs/sim-1/wave.vcd"]')!.dataset.background).toBeUndefined();
  });

  const says = (patch: object) => { overview = { results: [{ kind: "simulation", label: "RTL simulation", state: "passed", status: "succeeded", checked: true, detail: "", job: "sim-1", ...patch } as never] }; };
  it("says that the test failed when it printed FAIL, although the simulator ended well, and shows it", async () => {
    await start();
    running();
    await command("run.simulate");
    editor()!.focus();
    says({ state: "failed", detail: "The test says that it failed: FAIL: got 3." });
    await finish(); await settle(30);
    expect(toast()).toContain("The test says that it failed: FAIL: got 3.");
    expect(toast()).not.toContain("The run finished");
    expect(document.querySelector(".toast")!.className).not.toContain("arrival");
    await click("Open Run output"); await settle(30);
    const card = document.querySelector('[data-tile="simulation"] .simulation-result')!;
    expect(card.className).toContain("failed");
    expect(card.textContent).toContain("FAIL: got 3");
    // Read again and again, it is said once.
    await emit({ type: "project.changed", timestamp: "t2", payload: {} }); await settle(30);
    expect(toast()).toBe("");
  });
  it("a test that did not say whether it passed is no failure and no pass in the message", async () => {
    await start();
    running();
    await command("run.simulate");
    editor()!.focus();
    says({ checked: false, detail: "Finished. The test did not say whether it passed." });
    await finish(); await settle(30);
    expect(toast()).toContain("The run finished. wave.vcd is in a new tab.");
    expect(toast()).not.toMatch(/passed|failed/i);
  });

  it("brings the waveform to the front without moving the focus when nothing is being typed", async () => {
    await start();
    running();
    await command("run.simulate");
    (document.activeElement as HTMLElement | null)?.blur();
    const before = h.focus.length;
    await finish();
    expect(h.focus.slice(before)).toEqual([expect.objectContaining({ id: "output:sim-1:.wafersmith/runs/sim-1/wave.vcd", passive: true })]);
  });
});

describe("a stage shows the run that counts now", () => {
  const wave = (id: string) => `output:${id}:.wafersmith/runs/${id}/wave.vcd`;
  const result = (kind: string, id: string, patch = {}) => ({ kind, label: kind, state: "passed", detail: "", job: id, status: "succeeded", createdAt: "2026-12-22T10:00:00Z", ...patch }) as never;
  const press = (name: string) => { (document.activeElement as HTMLElement | null)?.blur(); return click(name); };

  it("Simulate brings the last waveform to the front, and names the output of a run before it", async () => {
    for (const id of ["sim-1", "sim-2"]) jobs[id] = job(id, { createdAt: id === "sim-1" ? "2026-12-22T09:00:00Z" : "2026-12-22T10:00:00Z" });
    overview = { results: [result("simulation", "sim-2")] };
    await start();
    await command("run.outputs", { job: "sim-1" });
    await act(async () => h.focus.splice(0));
    await press("Simulate, passed");
    await settle(30);
    expect(h.focus.at(-1)).toMatchObject({ id: wave("sim-2"), passive: true });
    // Pressed again it is open already: the same tab, read from nothing.
    const reads = h.calls.getJob?.length ?? 0;
    await press("Simulate, passed");
    expect(h.focus.at(-1)).toMatchObject({ id: wave("sim-2") });
    expect(h.calls.getJob?.length ?? 0).toBe(reads);
  });

  it("the steps of a finished build open after a new start", async () => {
    h.impl.openProject = async () => project("alpha", { asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 } } });
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow", artifacts: [] });
    overview = { results: [result("asic_flow", "asic-1")] };
    await start();
    await settle(30);
    await command("run.steps");
    await settle(30);
    expect(h.calls.getJob?.at(-1)?.[0]).toBe("asic-1");
    expect(document.body.textContent).not.toContain("there are no run steps yet");
    expect(button("Run in terminal")).toBeDefined();
  });
});

describe("the stage Build of a project without a chip flow", () => {
  it("says what is missing and leads to the settings of the build", async () => {
    h.impl.settingsSchema = async () => projectSchema;
    await start();
    await settle(30);
    await command("stage.build");
    await settle(30);
    const empty = document.querySelector('[aria-label="No chip build"]')!;
    expect(empty.textContent).toContain("This project has no chip build yet");
    await act(async () => [...empty.querySelectorAll("button")].find(item => item.textContent === "Set up build")!.click());
    await settle(30);
    expect(dialog()?.textContent).toContain("Digital ASIC build");
  });
});

describe("what the window says about a run follows the run", () => {
  const run = (status: string) => { jobs["sim-1"] = job("sim-1", { status: status as Job["status"], artifacts: [] });
    const state = status === "succeeded" ? "passed" : status;
    overview = { runs: [{ id: "sim-1", kind: "simulation", status, label: "Simulation", createdAt: "2026-11-30T10:00:00Z" } as never],
      results: [{ kind: "simulation", label: "Simulation", state, detail: "", job: "sim-1", status } as never, { kind: "asic_flow", label: "Build", state: "not_run", detail: "" } as never] }; };
  const begin = async () => {
    h.impl.openProject = async () => project("alpha", { asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 } } });
    h.impl.startSimulation = async () => jobs["sim-1"]!;
    await start();
    await settle(30);
    run("running");
    await command("run.simulate");
    await settle(30);
    await emit({ type: "job.updated", timestamp: "t1", payload: { job: jobs["sim-1"] } });
    expect(h.next!.label).toBe("Watch simulation");
  };

  it("reads the result when a run ends soon after it started, also when only a line of another run was seen after that", async () => {
    await begin();
    run("failed");
    h.daemon.runsEnded++; // the run's own last two messages came together with the line that hid them
    await emit({ type: "job.log", timestamp: "t2", payload: { jobId: "asic-1", line: "placing" } });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_700)); }); // the window asks for the run it follows every 1.5 s
    expect(h.next!.label).toBe("Open failing check");
    expect(document.querySelector(".status-running")).toBeNull();
  });

  it("says at once that a build has ended which another window started, while the overview is still being read", async () => {
    h.impl.openProject = async () => project("alpha", { asic: { flow: "librelane", pdk: "sky130A", scl: "x", clock: { port: "clk", periodNs: 10 } } });
    overview = { runs: [{ id: "asic-9", kind: "asic_flow", status: "running", label: "ASIC build", createdAt: "2026-11-30T10:00:00Z" } as never] };
    h.impl.getJob = async () => new Promise(() => undefined); // the service is busy with the files of the chip
    await start(); await settle(30);
    expect(h.next!.label).toBe("Watch build");
    const answer = hold("projectOverview");
    await emit({ type: "job.updated", timestamp: "t1", payload: { job: job("asic-9", { kind: "asic_flow", status: "succeeded" }) } });
    expect(h.next!.label).not.toBe("Watch build");
    await answer();
  });

  it("reads an update that comes soon after the last one once the ten seconds are over", async () => {
    await begin();
    const read = () => h.calls.projectOverview!.length;
    // Opening the project left a real timer of 800 ms that reads once. It must be over before the count starts; on a busy PC it fired in the middle of it.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); });
    vi.useFakeTimers();
    const before = read();
    const updated = (timestamp: string) => act(async () => { h.daemon.lastEvent = { type: "job.updated", timestamp, payload: { job: { ...jobs["sim-1"]!, timestamp } } }; h.daemon.rerender(); });
    await updated("t2"); await updated("t3");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(read()).toBe(before);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    expect(read()).toBe(before + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(read()).toBe(before + 1);
  });
});

describe("a file that another program or window changed", () => {
  const FILE = `${A.root}/rtl/counter.v`;
  const theirs = "// an hour of work elsewhere\n", mine = "// typed here\n";
  const save = () => key({ key: "s", code: "KeyS", ctrlKey: true });
  const back = async () => { await act(async () => { window.dispatchEvent(new Event("focus")); }); await settle(); };
  const conflict = async () => { await start(); disk[FILE] = theirs; await type(mine); };

  it("is not overwritten by a save until the person says so", async () => {
    await conflict();
    await save();
    expect(dialog()!.textContent).toContain("rtl/counter.v was changed by another program or window");
    expect(disk[FILE]).toBe(theirs);
    await click("Cancel", dialog()!);
    expect(disk[FILE]).toBe(theirs);
    expect(editor()!.value).toBe(mine);
    expect(toast()).toContain("rtl/counter.v is not saved");
    await save();
    await click("Keep my text", dialog()!);
    expect(disk[FILE]).toBe(mine);
    await type("// and more\n");
    await save(); // the file holds what this window wrote: no question
    expect(dialog()).toBeNull();
    expect(disk[FILE]).toBe("// and more\n");
  });

  it("can be loaded instead, and nothing is started with it", async () => {
    await conflict();
    await command("run.simulate");
    await click("Load the file", dialog()!);
    expect(editor()!.value).toBe(theirs);
    expect(disk[FILE]).toBe(theirs);
    expect(h.calls.startSimulation).toBeUndefined();
    const said = document.querySelector(".toast")!;
    expect(said.textContent).toContain("rtl/counter.v shows the text of the file now.");
    expect(said.getAttribute("role")).toBe("status"); // a good end, not an error
    await type("// on top\n");
    await save();
    expect(dialog()).toBeNull();
    expect(disk[FILE]).toBe("// on top\n");
  });

  it("is not written over by a save that was waiting when the person loaded the file", async () => {
    await conflict();
    let calls = 0;
    const finish = hold("writeFile", () => ++calls === 1);
    await save();
    await save(); // pressed twice, or auto save came due meanwhile
    await finish();
    await click("Load the file", dialog()!);
    await settle();
    expect(disk[FILE]).toBe(theirs);
    expect(editor()!.value).toBe(theirs);
    expect(dialog()).toBeNull();
    await type("// on top\n");
    await save();
    expect(disk[FILE]).toBe("// on top\n");
  });

  it("is left alone by auto save, which asks nothing", async () => {
    savePreferences({ ...loadPreferences(), autoSave: "afterDelay", autoSaveDelayMs: 300 });
    await conflict();
    await settle(100);
    expect(disk[FILE]).toBe(theirs);
    expect(dialog()).toBeNull();
    expect(editor()!.value).toBe(mine);
    expect(toast()).toContain("not saved automatically");
  });

  it("is no conflict when the window's own earlier save has only just been written", async () => {
    await start();
    await type("// one\n");
    const finish = hold("writeFile", (_root, _path, text) => text === "// one\n");
    await save();
    await type("// one\n// two\n");
    await save();
    await finish();
    expect(dialog()).toBeNull();
    expect(disk[FILE]).toBe("// one\n// two\n");
  });

  it("is said quietly when it is read again, and Undo begins with the new text", async () => {
    await start();
    await type(mine); await save();
    await back();
    expect([h.fresh, toast()]).toEqual([[], ""]); // the window's own save is no change by somebody else
    disk[FILE] = theirs;
    await back();
    expect(editor()!.value).toBe(theirs);
    expect(h.fresh).toEqual([["rtl/counter.v", theirs]]);
    const said = document.querySelector(".toast")!;
    expect(said.textContent).toContain("rtl/counter.v was changed outside this window. You see the file as it is now, and Undo starts from here.");
    expect(said.getAttribute("role")).toBe("status");
    await type(mine);
    disk[FILE] = "// again\n";
    await save();
    await click("Load the file", dialog()!);
    expect(h.fresh.at(-1)).toEqual(["rtl/counter.v", "// again\n"]);
  });

  it("is not put under another file when the test's waveform went into the open bench", async () => {
    const bench = "analog/bench.cir", mixed = project("alpha", { analog: { engine: "ngspice", netlist: bench, analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
    disk[`${A.root}/${bench}`] = "* bench\n";
    h.impl.openProject = async () => mixed;
    h.impl.startSimulation = async () => job("sim-1");
    h.impl.bridgePwm = async () => { disk[`${A.root}/${bench}`] = "* bench with edges\n"; return { edges: 4, paths: [bench] }; };
    await start();
    await command("run.simulate");
    await command("open.file", { file: bench, line: 1 });
    const press = () => act(async () => { document.querySelector<HTMLButtonElement>('button[title^="Use the latest RTL waveform"]')!.click(); });
    await press(); await settle(20);
    expect(editor()!.value).toBe("* bench with edges\n");
    const finish = hold("bridgePwm");
    await press(); await settle();
    await command("open.file", { file: "rtl/counter.v", line: 1 });
    await finish();
    expect(editor()!.dataset.path).toBe("rtl/counter.v");
    expect(editor()!.value).toBe("// alpha counter\n");
  });

  it("RTL to SPICE takes the last simulation that passed, also when this window ran none, and says why when there is none", async () => {
    const bench = "analog/bench.cir";
    disk[`${A.root}/${bench}`] = "* bench\n";
    h.impl.openProject = async () => project("alpha", { analog: { engine: "ngspice", netlist: bench, analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
    h.impl.bridgePwm = async () => { throw new Error("Run the digital simulation first. It must pass."); };
    await start();
    await command("open.file", { file: bench, line: 1 });
    const transfer = button("RTL → SPICE")!;
    expect(transfer.disabled).toBe(false);
    await act(async () => transfer.click()); await settle(20);
    expect(document.body.textContent).toContain("Run the digital simulation first. It must pass.");
  });

  it("RTL to SPICE says which test the waveform is of, when there are several", async () => {
    const bench = "analog/bench.cir";
    disk[`${A.root}/${bench}`] = "* bench\n";
    h.impl.openProject = async () => project("alpha", { analog: { engine: "ngspice", netlist: bench, analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
    h.impl.bridgePwm = async () => ({ edges: 4, paths: [bench], sourceJob: "sim-1", test: "Counts up" });
    await start();
    await command("open.file", { file: bench, line: 1 });
    await act(async () => button("RTL → SPICE")!.click()); await settle(20);
    expect(toast()).toContain("Transferred 4 signal edges from the RTL waveform of the test Counts up into the analog");
  });

  it.each([[true, "* bench with edges\n"], [false, "* bench\n"]])("keeps what is typed in the open bench while the test's waveform goes into it, and says so when the file is another one now (%s)", async (other, written) => {
    const bench = "analog/bench.cir", mixed = project("alpha", { analog: { engine: "ngspice", netlist: bench, analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
    disk[`${A.root}/${bench}`] = "* bench\n";
    h.impl.openProject = async () => mixed;
    h.impl.startSimulation = async () => job("sim-1");
    h.impl.bridgePwm = async () => { disk[`${A.root}/${bench}`] = written; return { edges: 4, paths: [bench] }; };
    await start();
    await command("run.simulate");
    await command("open.file", { file: bench, line: 1 });
    const finish = hold("bridgePwm");
    await act(async () => { document.querySelector<HTMLButtonElement>('button[title^="Use the latest RTL waveform"]')!.click(); }); await settle();
    await type("* bench\n* typed\n");
    await finish();
    expect(editor()!.value).toBe("* bench\n* typed\n");
    expect(toast()).toContain("Transferred 4 signal edges");
    expect(toast()).toContain(other ? `${bench} changed on disk. Your unsaved text is kept: when you save it, you are asked which one stays.` : "Run SPICE next.");
    expect(toast()?.includes("changed on disk")).toBe(other);
  });

  describe("and a save of this window whose answer was lost", () => {
    /** The real client between the window and the disk. "lost": the next save is written, and its answer never comes. */
    const wire = async () => {
      const { api: real } = await vi.importActual<typeof import("./api/client")>("./api/client"), fate: "lost"[] = [];
      const answer = (status: number, body: unknown) => ({ ok: status < 400, status, statusText: "", json: async () => body, text: async () => body });
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (init?.method !== "PUT") { const asked = new URL(url).searchParams; return answer(200, disk[`${asked.get("root")}/${asked.get("path")}`]); }
        const { root: where, path, content, expected } = JSON.parse(String(init.body)), at = `${where}/${path}`;
        if (expected !== undefined && disk[at] !== expected) return answer(409, { detail: { code: "file_changed", message: "changed" } });
        disk[at] = content;
        if (fate.shift()) throw new TypeError("Failed to fetch");
        return answer(204, null);
      });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      h.impl.writeFile = real.writeFile; h.impl.readFile = real.readFile;
      await start();
      fate.push("lost"); await type(mine); await save();
      expect(disk[FILE]).toBe(mine);
      expect(toast()).toContain("Not saved: NanoMuck's service does not answer.");
      await act(async () => { document.querySelector<HTMLButtonElement>(".toast button")!.click(); });
    };

    it("the text that the person took back stays on the screen and counts as not saved", async () => {
      await wire();
      await type("// alpha counter\n"); // as it was before
      expect(unsavedText()).toBeNull();
      await back();
      expect(editor()!.value).toBe("// alpha counter\n");
      expect(unsavedText()).not.toBeNull();
      expect(toast()).toContain("rtl/counter.v on the disk has the text of an earlier save from this window. What you see here is not saved: press Ctrl+S to save it.");
      await save();
      expect(dialog()?.textContent ?? "no question").toBe("no question");
      expect([disk[FILE], unsavedText()]).toEqual(["// alpha counter\n", null]);
    });

    it("nothing is said about a file whose tab was closed without its text", async () => {
      await wire();
      await type("// not wanted\n");
      await click("Close tab design"); await click("Discard changes", dialog()!);
      expect(editor()).toBeNull();
      const before = toast();
      await back();
      expect([editor(), unsavedText(), toast()]).toEqual([null, null, before]);
    });

    it("a change by another program is asked about, also when it brings the text of that save back", async () => {
      await wire();
      await command("open.file", { file: "constraints/counter.sdc", line: 1 });
      await click("Discard changes", dialog()!);
      await command("open.file", { file: "rtl/counter.v", line: 1 });
      expect(editor()!.value).toBe(mine);
      disk[FILE] = theirs;
      await back();
      expect(editor()!.value).toBe(theirs);
      await type("// on top of theirs\n");
      disk[FILE] = mine;
      await save();
      expect(dialog()?.textContent ?? "no question").toContain("rtl/counter.v was changed by another program or window");
      expect(disk[FILE]).toBe(mine);
      await click("Cancel", dialog()!);
    });
  });

  it("does not take away a message that is on the screen", async () => {
    await start();
    h.impl.startSimulation = async () => { throw new Error("Icarus is not installed."); };
    await command("run.simulate");
    const before = toast();
    expect(before).not.toBe("");
    disk[FILE] = theirs;
    await back();
    expect(editor()!.value).toBe(theirs);
    expect(toast()).toBe(before);
  });

  it("is read again when the window is used again, but never over unsaved text", async () => {
    await start();
    disk[FILE] = theirs;
    await back();
    expect(editor()!.value).toBe(theirs);
    await type(mine);
    disk[FILE] = "// newer still\n";
    await back();
    expect(editor()!.value).toBe(mine);
    await save();
    await click("Load the file", dialog()!);
    const finish = hold("readFile");
    disk[FILE] = "// the last one\n";
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await type("// typed while it was read\n");
    await finish();
    expect(editor()!.value).toBe("// typed while it was read\n");
  });

  it.each([["magic", "Magic", "layout/top.mag", "layout/top.mag"], ["xschem", "Xschem", "schematic/cell.sym", "schematic/top.sch"]])(
    "is no outside change when %s in this window saved it", async (tool, name, file, opened) => {
      const launch = (status = "running") => ({ id: "embed-7", tool, status, command: [], projectRoot: A.root, path: opened, logs: [], error: null });
      h.impl.launchEmbeddedTool = async () => launch(); h.impl.getEmbeddedTool = async () => launch(); h.impl.stopEmbeddedTool = async () => launch("cancelled");
      disk[`${A.root}/${file}`] = "first\n"; disk[`${A.root}/${opened}`] ??= "first\n";
      await start();
      await command("open.file", { file, line: 1 }); await settle(30);
      await command(`tools.${tool}`); await settle(80);
      expect(h.calls.launchEmbeddedTool).toHaveLength(1);
      disk[`${A.root}/${file}`] = "drawn\n";
      await back();
      expect(toast()).toContain(`Saved from ${name}: ${file}.`);
      expect(toast()).not.toContain("outside this window");
      expect(h.fresh.at(-1)).toEqual([file, "drawn\n"]);
    });

  it("stays an outside change for a file that the open drawing tool does not write", async () => {
    const launch = () => ({ id: "embed-7", tool: "magic", status: "running", command: [], projectRoot: A.root, path: "layout/top.mag", logs: [], error: null });
    h.impl.launchEmbeddedTool = async () => launch(); h.impl.getEmbeddedTool = async () => launch();
    await start();
    await command("tools.magic"); await settle(80);
    disk[FILE] = theirs;
    await back();
    expect(toast()).toContain("rtl/counter.v was changed outside this window.");
  });
});

describe("shell-5: a run still in progress is taken up after a reload or a project switch", () => {
  it("shows the running simulation with Stop, keeps Run off and follows it to its end", async () => {
    jobs["sim-9"] = job("sim-9", { status: "running", stage: "compiling", artifacts: [] });
    overview = { runs: [{ id: "sim-9", kind: "simulation", status: "running", label: "Simulation", createdAt: "2026-11-30T10:00:00Z" } as never] };
    h.impl.cancelJob = async () => ({ ...jobs["sim-9"]!, status: "cancelled" });
    await start();
    await settle(30);
    await command("panel.go.simulation");
    const panel = document.querySelector<HTMLElement>('[data-tile="simulation"]')!;
    expect(panel.querySelector('[aria-label="Current run"]')?.textContent).toContain("compiling");
    expect([...panel.querySelectorAll("button")].find(item => item.textContent?.trim() === "Simulate")!.disabled).toBe(true);
    expect(button("Stop", panel)).toBeDefined();
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: { ...jobs["sim-9"]!, stage: "running the testbench" } } });
    expect(panel.textContent).toContain("running the testbench");
    await click("Stop", panel);
    expect(h.calls.cancelJob).toEqual([["sim-9"]]);
  });
});

describe("a chip build that has failed its timing already", () => {
  const found = { id: "early-asic-9-hold", source: "build", severity: "error", job: "asic-9", message: "Hold timing has failed already: 9 pins change too early. The build goes on with the other checks." } as never;
  const box = () => document.querySelector<HTMLElement>(".early-finding");
  const going = async () => {
    jobs["asic-9"] = job("asic-9", { kind: "asic_flow", status: "running", stage: "routing", artifacts: [] });
    overview = { runs: [{ id: "asic-9", kind: "asic_flow", status: "running", label: "ASIC build", createdAt: "2026-11-30T09:00:00Z", startedAt: "2026-11-30T10:00:00Z" } as never] };
    h.impl.cancelJob = async () => { jobs["asic-9"] = { ...jobs["asic-9"]!, status: "cancelled" }; overview = { runs: [{ ...overview.runs![0]!, status: "cancelled" }] }; return jobs["asic-9"]; };
    await start();
    await settle(30);
    expect(box()).toBeNull();
    overview = { ...overview, problems: [found] };
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: { ...jobs["asic-9"]!, stage: "timing" } } });
    await settle(30);
    expect(box()?.textContent).toContain("9 pins change too early");
  };
  it("says so while it runs, and Stop now asks once and stops this build", async () => {
    await going();
    await click("Stop now", box()!);
    expect(h.calls.cancelJob).toBeUndefined();
    expect(dialog()!.textContent).toMatch(/Stop the chip build\?/);
    await click("Stop it", dialog()!);
    await settle(30);
    expect(dialog()).toBeNull();
    expect(h.calls.cancelJob).toEqual([["asic-9"]]);
    expect(box()).toBeNull();
  });
  it("asks nothing more while a build that was told to stop copies its finished steps", async () => {
    await going();
    h.impl.cancelJob = async () => { overview = { ...overview, runs: [{ ...overview.runs![0]!, stopping: true }] }; return jobs["asic-9"]!; };
    await click("Stop now", box()!);
    await click("Stop it", dialog()!);
    await settle(30);
    expect(h.calls.cancelJob).toEqual([["asic-9"]]);
    expect(overview.runs![0]!.status).toBe("running");
    expect(box()).toBeNull();
  });
  it("Go on leaves the build alone and does not ask again", async () => {
    await going();
    await click("Go on", box()!);
    await emit({ type: "job.updated", timestamp: "t3", payload: { job: { ...jobs["asic-9"]!, stage: "drc" } } });
    await settle(30);
    expect(box()).toBeNull();
    expect(h.calls.cancelJob).toBeUndefined();
  });
});

describe("a project with several tests", () => {
  const simulation = (A.descriptor as Record<string, unknown>).simulation;
  const list = (first: string, second: string, patch: object = {}) => ({ id: "tl-1", projectRoot: A.root, createdAt: "2026-11-30T10:00:00Z", completedAt: null, status: "running", pipeline: null,
    tests: [{ name: "Main", jobId: "sim-1", state: first, error: null }, { name: "Reset", jobId: second === "waiting" || second === "left_out" ? null : "sim-2", state: second, error: null }], ...patch });
  const row = (state: string, detail: string, main: object, reset: object) => ({ results: [{ kind: "simulation", label: "RTL simulation", state, detail, job: "sim-1",
    parts: [{ label: "Main", state: "passed", detail: "", ...main }, { label: "Reset", state: "not_run", detail: "", ...reset }] }] }) as never;
  const tests = () => document.querySelector<HTMLElement>('[data-tile="simulation"]')!;
  const menu = () => [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent);
  beforeEach(() => {
    (A.descriptor as Record<string, unknown>).simulation = { ...simulation as object, name: "Main", moreTests: [{ name: "Reset", top: "reset_tb", files: ["tb/reset_tb.v"] }] };
    overview = row("not_run", "None of the 2 tests was run.", { state: "not_run" }, {});
    let now: unknown = null;
    h.impl.testList = async () => now;
    h.impl.startTests = async () => { jobs["sim-1"] = job("sim-1", { status: "running", artifacts: [], logs: ["log of Main"], test: { name: "Main" } }); return now = list("running", "waiting"); };
    h.impl.cancelTests = async () => now = list("ended", "left_out", { status: "cancelled" });
    h.impl.startSimulation = async () => job("sim-9", { status: "running" });
    h.impl.cancelJob = async (id: string) => ({ ...job(id), status: "cancelled" });
  });
  afterEach(() => { (A.descriptor as Record<string, unknown>).simulation = simulation; });

  it("F5 runs all of them, and Run output shows the one at work", async () => {
    await start(); await settle(30);
    await key({ key: "F5" }); await settle(30);
    expect(h.calls.startTests).toEqual([[A.descriptorPath, "all"]]);
    expect(h.calls.startSimulation).toBeUndefined();
    expect(tests().textContent).toContain("log of Main");
    expect(tests().textContent).toContain("Test 1 of 2 is running: Main.");
    jobs["sim-2"] = job("sim-2", { status: "running", artifacts: [], logs: ["log of Reset"], test: { name: "Reset" } });
    await emit({ type: "tests.updated", timestamp: "t2", payload: { tests: list("ended", "running") } }); await settle(30);
    expect(tests().textContent).toContain("log of Reset");
    expect(tests().textContent).toContain("Test 2 of 2 is running: Reset.");
  });
  it("the button above the editor says what F5 does, and waits between two tests, too", async () => {
    await start(); await settle(30);
    const above = () => [...document.querySelectorAll<HTMLButtonElement>("button")].filter(item => /^(Simulate|Run all tests)$/.test(item.textContent!.trim()) && !tests()?.contains(item) && !item.closest(".run-split, .topbar, header"));
    expect(above().map(item => [item.textContent!.trim(), item.disabled])).toEqual([["Run all tests", false]]);
    await key({ key: "F5" }); await settle(30);
    jobs["sim-1"] = job("sim-1", { status: "succeeded", artifacts: [], test: { name: "Main" } });
    await emit({ type: "tests.updated", timestamp: "t2", payload: { tests: list("ended", "waiting") } });
    await emit({ type: "job.updated", timestamp: "t3", payload: { job: jobs["sim-1"] } }); await settle(30);
    expect(above().map(item => item.disabled)).toEqual([true]);
  });
  it("Change… beside a test opens its window, and a removed test can come back with Undo", async () => {
    h.impl.saveSettings = async (held: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...held, descriptor });
    h.impl.projectModules = async () => null;
    await start(); await settle(30);
    await command("panel.go.simulation"); await settle(10);
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Change Reset…"]')!.click(); }); await settle(10);
    expect([dialog()!.textContent!.includes("Change the test"), dialog()!.querySelector<HTMLInputElement>('[aria-label="Name of the test"]')!.value]).toEqual([true, "Reset"]);
    await click("Remove this test", dialog()!); await settle(20);
    const written = () => (h.calls.saveSettings!.at(-1)![1] as ProjectInfo["descriptor"]).simulation;
    expect([dialog(), written()]).toEqual([null, simulation]);
    expect(toast()).toContain("Removed the test Reset.");
    await click("Undo"); await settle(20);
    expect(written()).toEqual(A.descriptor.simulation);
    await command("run.addTest"); await settle(10);
    expect(dialog()!.textContent).toContain("Add another test");
  });
  it("a list of another project changes nothing here", async () => {
    await start(); await settle(30);
    await emit({ type: "tests.updated", timestamp: "t2", payload: { tests: { ...list("running", "waiting"), projectRoot: B.root } } }); await settle(30);
    await click("More runs");
    expect(menu().filter(text => text?.startsWith("Stop"))).toEqual([]);
  });
  it("one row of the menu stops the whole list", async () => {
    await start(); await settle(30);
    await key({ key: "F5" }); await settle(30);
    await click("More runs");
    expect(menu().filter(text => text?.startsWith("Stop"))).toEqual(["Stop the tests"]);
    await click("Stop the tests");
    expect(dialog()!.textContent).toContain("Stop the tests?");
    await click("Keep them running", dialog()!);
    expect(h.calls.cancelTests).toBeUndefined();
    await click("More runs"); await click("Stop the tests"); await click("Stop them", dialog()!); await settle(30);
    expect([h.calls.cancelTests, h.calls.cancelJob]).toEqual([[["tl-1"]], undefined]);
    await click("More runs");
    expect(menu().filter(text => text === "Stop the tests")).toEqual([]);
  });
  it("Stop in the list of runs and Stop in Run output end the whole list, also between two tests", async () => {
    await start(); await settle(30);
    overview = { ...overview, runs: [{ id: "sim-1", kind: "simulation", status: "running", label: "RTL simulation", createdAt: "2026-11-30T10:00:00Z", startedAt: "2026-11-30T10:00:00Z", test: { name: "Main" } }] as never };
    await key({ key: "F5" }); await settle(30);
    await command("view.runs");
    await click("Stop", document.querySelector<HTMLElement>(".run-table")!);
    expect(dialog()!.textContent).toContain("Stop the tests?");
    await click("Keep them running", dialog()!);
    jobs["sim-1"] = { ...jobs["sim-1"]!, status: "succeeded" };
    await emit({ type: "tests.updated", timestamp: "t2", payload: { tests: list("ended", "waiting") } });
    await emit({ type: "job.updated", timestamp: "t3", payload: { job: jobs["sim-1"] } }); await settle(30);
    await click("Stop", tests());
    expect(dialog()!.textContent).toContain("Stop the tests?");
    await click("Stop them", dialog()!); await settle(30);
    expect([h.calls.cancelTests, h.calls.cancelJob]).toEqual([[["tl-1"]], undefined]);
  });
  it("runs one alone and the failed ones again from the list", async () => {
    overview = row("failed", "1 of 2 tests failed: Reset.", { job: "sim-1" }, { state: "failed", failed: true, detail: "FAIL: count is 3", job: "sim-2" });
    jobs["sim-1"] = job("sim-1", { artifacts: [], logs: [], test: { name: "Main" } });
    await start(); await command("run.log"); await settle(30);
    await click("Run Reset", tests());
    expect(h.calls.startSimulation).toEqual([[A.descriptorPath, undefined, "Reset"]]);
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: job("sim-9", { artifacts: [], test: { name: "Reset" } }) } }); await settle(30);
    await click("Run failed tests again", tests());
    expect(h.calls.startTests).toEqual([[A.descriptorPath, "failed"]]);
  });
  it("with the box ticked, every start of these tests measures, but none in Icarus", async () => {
    localStorage.setItem("nanomuck.measureLines", JSON.stringify([A.descriptorPath]));
    overview = row("failed", "1 of 2 tests failed: Reset.", { job: "sim-1" }, { state: "failed", failed: true, detail: "FAIL: count is 3", job: "sim-2", seed: 48213, engine: "iverilog" });
    jobs["sim-1"] = job("sim-1", { artifacts: [], logs: [], test: { name: "Main" } });
    (A as unknown as ProjectInfo).descriptor.simulation!.moreTests![0]!.seed = "new";
    await start(); await command("run.log"); await settle(30);
    expect(tests().querySelector<HTMLInputElement>(".rl-box input")!.checked).toBe(true);
    const ended = async (id: string) => { await emit({ type: "job.updated", timestamp: id, payload: { job: job("sim-9", { artifacts: [], test: { name: "Reset" } }) } }); await settle(30); };
    await click("Run Reset", tests()); await ended("t2");
    await click("Run again with this number: Reset", tests()); await ended("t3");
    await click("Run failed tests again", tests());
    expect([h.calls.startSimulation, h.calls.startTests]).toEqual([[[A.descriptorPath, undefined, "Reset", undefined, true], [A.descriptorPath, "iverilog", "Reset", 48213]], [[A.descriptorPath, "failed", true]]]);
  });
  it("runs a failed test again with the random number and the simulator that it had", async () => {
    overview = row("failed", "1 of 2 tests failed: Reset.", { job: "sim-1" }, { state: "failed", failed: true, detail: "FAIL: count is 3", job: "sim-2", seed: 48213, engine: "iverilog" });
    jobs["sim-1"] = job("sim-1", { artifacts: [], logs: [], test: { name: "Main" } });
    (A as unknown as ProjectInfo).descriptor.simulation!.moreTests![0]!.seed = "new";
    await start(); await command("run.log"); await settle(30);
    await click("Run again with this number: Reset", tests());
    expect(h.calls.startSimulation).toEqual([[A.descriptorPath, "iverilog", "Reset", 48213]]);
  });
  it("names the test that ran alone and failed", async () => {
    await start(); await command("run.log"); await settle(30);
    await click("Run Reset", tests());
    overview = { ...row("failed", "1 of 2 tests failed: Reset.", { state: "not_run" }, { state: "failed", failed: true, detail: "FAIL: count is 3", job: "sim-9" }) as object, runs: [{ id: "sim-9", kind: "simulation", status: "succeeded", state: "failed", label: "RTL simulation", createdAt: "2026-11-30T10:00:00Z" }] as never };
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: job("sim-9", { artifacts: [], test: { name: "Reset" } }) } }); await settle(40);
    expect(toast()).toContain("The test Reset failed: FAIL: count is 3");
  });
  it("says once that tests failed, when the last one has ended", async () => {
    await start(); await settle(30);
    await key({ key: "F5" }); await settle(30);
    overview = row("failed", "1 of 2 tests failed: Reset.", { job: "sim-1" }, { state: "failed", failed: true, detail: "FAIL", job: "sim-2" });
    jobs["sim-1"] = { ...jobs["sim-1"]!, status: "succeeded" }; jobs["sim-2"] = job("sim-2", { artifacts: [], test: { name: "Reset" } });
    await emit({ type: "tests.completed", timestamp: "t4", payload: { tests: list("ended", "ended", { status: "done", completedAt: "2026-11-30T10:01:00Z" }) } }); await settle(40);
    expect(toast()).toContain("1 of 2 tests failed: Reset.");
  });
  describe("when the project file on the screen is not saved yet", () => {
    const own = "alpha.sbproj", one = { ...simulation as object }, two = { ...one, name: "Main", moreTests: [{ name: "Reset", top: "reset_tb", files: ["tb/reset_tb.v"] }] };
    const write = async (now: object, then: object) => {
      (A.descriptor as Record<string, unknown>).simulation = now;
      await start(); await command("open.file", { file: own }); await settle(30);
      await type(JSON.stringify({ ...A.descriptor, simulation: then }));
      await key({ key: "F5" }); await settle(30);
      expect(JSON.parse(disk[`${A.root}/${own}`]!).simulation).toEqual(then);
      return [h.calls.startSimulation, h.calls.startTests];
    };
    it("F5 saves it and runs all tests that it names now", async () => {
      expect(await write(one, two)).toEqual([undefined, [[A.descriptorPath, "all"]]]);
    });
    it("F5 saves it and runs the one test that is left", async () => {
      expect(await write(two, one)).toEqual([[[A.descriptorPath]], undefined]);
    });
  });
  it("the box of a project with one test is off, and ticked it goes with the next start", async () => {
    (A.descriptor as Record<string, unknown>).simulation = simulation;
    await start(); await command("run.log"); await settle(30);
    const box = () => document.querySelector<HTMLInputElement>(".rl-box input")!;
    expect(box().checked).toBe(false);
    await act(async () => box().click());
    expect(box().checked).toBe(true);
    await key({ key: "F5" }); await settle(30);
    expect(h.calls.startSimulation).toEqual([[A.descriptorPath, undefined, undefined, undefined, true]]);
  });
  it("one test starts, stops and is named as before", async () => {
    (A.descriptor as Record<string, unknown>).simulation = simulation;
    await start(); await settle(30);
    await key({ key: "F5" }); await settle(30);
    expect(h.calls.startSimulation).toEqual([[A.descriptorPath]]);
    expect([h.calls.startTests, h.calls.testList]).toEqual([undefined, undefined]);
    await click("More runs");
    expect(menu()).toContain("Stop the simulation");
  });
});

describe("Stop stands where one looks for it", () => {
  const long = { status: "running", createdAt: "2026-11-30T09:00:00Z", startedAt: "2026-11-30T09:00:00Z" };
  const rows = () => [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent);
  const going = async (...runs: object[]) => {
    overview = { runs: runs.map(run => ({ ...long, label: "", ...run })) as never };
    h.impl.cancelJob = async (id: string) => ({ ...job(id), status: "cancelled" });
    await start(); await settle(30);
  };
  it("is first in the menu of the big button, for each run with its name", async () => {
    await going({ id: "asic-1", kind: "asic_flow", toStep: "OpenROAD.STAPrePNR" }, { id: "asic-2", kind: "asic_flow", status: "queued", startedAt: null }, { id: "sim-1", kind: "simulation" });
    await click("More runs");
    expect(rows().slice(0, 3)).toEqual(["Stop the timing check", "Stop the chip build", "Stop the simulation"]);
    await click("Stop the timing check");
    expect(dialog()!.textContent).toContain("Stop the timing check?");
    await click("Keep it running", dialog()!);
    expect(h.calls.cancelJob).toBeUndefined();
    await click("More runs"); await click("Stop the timing check"); await click("Stop it", dialog()!); await settle(30);
    expect(h.calls.cancelJob).toEqual([["asic-1"]]);
  });
  it("is not in that menu while nothing runs", async () => {
    await start();
    await click("More runs");
    expect(rows().filter(text => text?.startsWith("Stop"))).toEqual([]);
    expect(rows().length).toBeGreaterThan(2);
  });
  it("stands in the run history, and the question says what runs", async () => {
    await going({ id: "sim-1", kind: "simulation" });
    await command("view.runs");
    await click("Stop", document.querySelector<HTMLElement>(".run-table")!);
    expect(dialog()!.textContent).toContain("Stop the simulation?");
    await click("Stop it", dialog()!); await settle(30);
    expect(h.calls.cancelJob).toEqual([["sim-1"]]);
  });
  it("keeps every row of the open menu in its place when a run ends: the mouse does not start something else", async () => {
    await going({ id: "sim-1", kind: "simulation" });
    await click("More runs");
    const before = rows(), first = () => document.querySelector<HTMLElement>('[role="menuitem"]')!;
    expect(before[0]).toBe("Stop the simulation");
    overview = {};
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: job("sim-1") } }); await settle(30);
    expect(rows().slice(0, before.length)).toEqual(before);
    expect([first().getAttribute("aria-disabled"), first().title]).toEqual(["true", "This run has ended, or it is stopping already."]);
    await act(async () => first().click()); await settle();
    expect([dialog(), h.calls.cancelJob, h.calls.runSimulation]).toEqual([null, undefined, undefined]);
  });
  it("gives the build of a block one name, in the menu and on its page", async () => {
    h.impl.openProject = async () => project("alpha", { asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } } });
    const block = jobs["asic-9"] = job("asic-9", { ...long, kind: "asic_flow", status: "running", artifacts: [], runOptions: { block: "adder" } } as unknown as Partial<Job>);
    await going({ id: "asic-9", kind: "asic_flow", block: "adder" });
    await click("More runs");
    expect(rows()[0]).toBe("Stop the build of the block adder");
    await click("Stop the build of the block adder");
    expect(dialog()!.textContent).toContain("Stop the build of the block adder?");
    await click("Keep it running", dialog()!);
    await command("panel.go.flow"); await settle(30);
    expect(document.querySelector<HTMLElement>(".flow-panel .flow-stop")!.title).toBe("Stop the build of the block adder");
    overview = {}; // a build that has just begun is not in the list of the service yet
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: block } }); await settle(30);
    await click("More runs");
    expect(rows()[0]).toBe("Stop the build of the block adder");
  });
});

describe("what follows the project without a new run", () => {
  const asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } };
  const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
  it("the pipeline page reads its run again when the project was read again, so it is not out of date after an undo", async () => {
    h.impl.openProject = async () => project("alpha", { asic });
    const record = (stale: string | null) => ({ ...structuredClone(pipelineRecord), status: stale ? "stale" : "review", stale });
    h.impl.listPipelines = async () => ({ runs: [] });
    h.impl.getPipeline = async () => record("design files changed since");
    await start();
    await command("panel.go.pipeline"); await settle(30);
    const page = () => document.querySelector('[data-tile="pipeline"]')!.textContent!;
    expect(page()).toContain("Out of date");
    h.impl.getPipeline = async () => record(null);
    await type("// alpha counter\n// a note\n"); await key({ key: "s", code: "KeyS", ctrlKey: true }); // no run, so no event of the service
    await wait(3200);
    expect(page()).not.toContain("Out of date");
  }, 15_000);
  it("the pipeline page knows a timing check that ended before the window was opened", async () => {
    h.impl.openProject = async () => project("alpha", { asic });
    const base = structuredClone(pipelineRecord) as unknown as { outcomes: { id: string; state: string }[] };
    // The button "Check the timing" writes no manifest, and nothing runs in this window.
    const record = { ...base, id: "asic-7", source: "build", manifest: null, status: "incomplete", buildStatus: "succeeded", stale: null, jobs: { simulation: null, build: "asic-7" }, outcomes: base.outcomes.map(item => item.id === "build" ? { ...item, state: "not_run" } : item) };
    const ended = { kind: "asic_flow", status: "succeeded", label: "", createdAt: "2026-11-30T09:00:00Z", startedAt: "2026-11-30T09:00:00Z" };
    overview = { runs: [{ ...ended, id: "asic-8" }, { ...ended, id: "asic-7", partial: true, toStep: "OpenROAD.STAPrePNR" }] as never };
    h.impl.listPipelines = async () => ({ runs: [{ id: "asic-7", source: "build", createdAt: ended.createdAt, status: "succeeded", buildJobId: "asic-7", simulationJobId: null, partial: true }] });
    h.impl.getPipeline = async () => record;
    await start();
    await command("panel.go.pipeline"); await settle(30);
    const summary = document.querySelector('[data-tile="pipeline"] .pl-summary')!;
    expect(summary.querySelector(".pl-chip-big")!.textContent).toBe("Finished");
    expect(summary.textContent).toContain("Timing check"); expect(summary.textContent).not.toMatch(/ASIC build|Incomplete/);
  });
  it("the list of open findings goes on to the next build, as the big button does", async () => {
    const build = (id: string) => ({ results: [{ kind: "simulation", label: "Simulation", state: "passed", detail: "", job: "sim-1", status: "succeeded" }, { kind: "asic_flow", label: "Chip build", state: "review", detail: "", job: id, status: "succeeded" }],
      problems: [{ id: `f-${id}`, source: "build", severity: "warning", job: id, message: `Finding of ${id}`, scope: "current" }, { id: "note", source: "build", severity: "info", job: "asic-0", message: "An old note", scope: "historical" }] }) as never;
    h.impl.openProject = async () => project("alpha", { asic });
    overview = build("asic-1");
    await start(); await settle(30);
    expect(h.next!.label).toBe("Review 1 finding");
    await act(async () => h.next!.onNext()); await settle();
    const list = () => document.querySelector('[data-tile="problems"]')!;
    expect(list().querySelector(".dock-shown")!.textContent).toContain("Shown: the 1 open finding");
    expect(list().textContent).toContain("Finding of asic-1");
    overview = build("asic-2");
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: job("asic-2", { kind: "asic_flow", status: "succeeded" }) } });
    await settle(30);
    expect(list().querySelector(".dock-shown")!.textContent).toContain("Shown: the 1 open finding");
    expect(list().textContent).toContain("Finding of asic-2");
    expect(list().textContent).not.toContain("No problems match");
  });
  it("the list of open findings does not say that nothing is open while the next build runs", async () => {
    const chip = (job: string, status: string, state: string) => ({ kind: "asic_flow", label: "Chip build", state, detail: "", job, status }), rtl = { kind: "simulation", label: "Simulation", state: "passed", detail: "", job: "sim-1", status: "succeeded" };
    h.impl.openProject = async () => project("alpha", { asic });
    overview = { results: [rtl, chip("asic-1", "succeeded", "review")], problems: [{ id: "f-1", source: "build", severity: "warning", job: "asic-1", message: "Hold is late", scope: "current" }] } as never;
    await start(); await settle(30);
    await act(async () => h.next!.onNext()); await settle();
    const list = () => document.querySelector('[data-tile="problems"]')!;
    expect(list().textContent).toContain("Hold is late");
    // What the service sends then: the finding is a note about an earlier build. Nobody has repaired it.
    overview = { results: [rtl, chip("asic-2", "running", "running")], runs: [{ id: "asic-2", kind: "asic_flow", label: "Chip build", status: "running", createdAt: "2026-11-30T09:00:00Z", startedAt: "2026-11-30T09:00:00Z" }],
      problems: [{ id: "f-1", source: "build", severity: "info", job: "asic-1", message: "Earlier build asic-1: Hold is late", scope: "historical" }] } as never;
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: job("asic-2", { kind: "asic_flow", status: "running", artifacts: [] }) } }); await settle(30);
    expect(list().textContent).toContain("The next build has not ended yet. Its findings appear here when it has ended.");
    expect(list().textContent).not.toMatch(/No open finding is left|0 open findings|No problems match/);
  });
  it("the list of open findings does not say that nothing is open while a proof runs again", async () => {
    const results = [{ kind: "simulation", label: "Simulation", state: "passed", detail: "", job: "sim-1", status: "succeeded" }, { kind: "asic_flow", label: "Chip build", state: "passed", detail: "", job: "asic-1", status: "succeeded" }];
    const open = (job: string) => ({ id: "p-1", source: "simulation", severity: "warning", kind: "undecided", job, message: "The proof is not decided", scope: "current" });
    const proof = (id: string, status: string) => ({ id, kind: "digital_verification", label: "Proof", status, createdAt: "2026-11-30T09:00:00Z", startedAt: "2026-11-30T09:00:00Z" });
    h.impl.openProject = async () => project("alpha", { asic });
    overview = { results, runs: [proof("formal-1", "succeeded")], problems: [open("formal-1")] } as never;
    await start(); await settle(30);
    expect(h.next!.label).toBe("Review 1 finding");
    await act(async () => h.next!.onNext()); await settle();
    const list = () => document.querySelector('[data-tile="problems"]')!;
    expect(list().textContent).toContain("The proof is not decided");
    overview = { results, runs: [proof("formal-2", "running"), proof("formal-1", "succeeded")], problems: [] } as never; // the service lists nothing of a check that runs
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: job("formal-2", { kind: "digital_verification", status: "running", artifacts: [] }) } }); await settle(30);
    expect(list().textContent).toContain("A run has not ended yet. If it leaves an open finding, it appears here.");
    expect(list().textContent).not.toMatch(/No open finding is left|0 open findings|No known problems/);
    overview = { results, runs: [proof("formal-2", "succeeded")], problems: [open("formal-2")] } as never;
    await emit({ type: "job.updated", timestamp: "t3", payload: { job: job("formal-2", { kind: "digital_verification", status: "succeeded" }) } }); await settle(30);
    expect(list().querySelector(".dock-shown")!.textContent).toContain("Shown: the 1 open finding");
    expect(list().textContent).toContain("The proof is not decided");
  });
});

describe("a digital signal for the circuit", () => {
  const line = '.include ".wafersmith/handoffs/ab/signals.cir"';
  /** The dialog has made the source of a signal and offers its line. */
  const made = async () => {
    vi.stubGlobal("fetch", (url: string) => url.includes("/api/v1/mixed/defaults") ? Promise.resolve({ ok: true, status: 200, statusText: "", json: async () => ({ highVolts: 5, run: { job: "sim-1", artifactPath: "t.vcd", name: "t.vcd" }, signals: [{ name: "top.clk", width: 1 }], more: 0 }) }) : new Promise(() => undefined));
    h.impl.openProject = async () => ({ ...A, descriptor: { ...A.descriptor, analog: { engine: "ngspice", netlist: "analog/rc.cir", analysis: { type: "transient", stop: "1u", step: "1n", signals: [] } } } });
    h.impl.exportSignalHandoff = async () => ({ includePath: ".wafersmith/handoffs/ab/signals.cir", manifestPath: "x", nodes: ["CLK"] });
    disk[`${A.root}/analog/rc.cir`] = "* rc\nR1 CLK 0 1k\n.end\n";
    await start();
    await command("tools.signal-to-analog");
    const signal = document.getElementById([...dialog()!.querySelectorAll("label")].find(item => item.textContent === "Signal")!.htmlFor) as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(signal, "top.clk"); signal.dispatchEvent(new Event("input", { bubbles: true })); });
    await click("Make the source", dialog()!);
  };

  it("the command opens the dialog, and Add the line writes into the circuit and shows it", async () => {
    await made();
    expect(h.calls.exportSignalHandoff!.at(-1)![0]).toMatchObject({ sourceJob: "sim-1", mappings: [{ signal: "top.clk", node: "CLK", low: 0, high: 5 }] });
    await click("Add the line", dialog()!);
    expect(disk[`${A.root}/analog/rc.cir`]).toBe(`* rc\nR1 CLK 0 1k\n${line}\n.end\n`);
    expect(dialog()).toBeNull();
    expect(editor()!.value).toContain(line);
    expect(toast()).toContain("Added the digital source to analog/rc.cir");
  });

  it("keeps what is typed in the circuit while the line is written, and says that the file has it", async () => {
    await made();
    await command("open.file", { file: "analog/rc.cir", line: 1 });
    const finish = hold("writeFile");
    await click("Add the line", dialog()!);
    await type("* typed meanwhile\n");
    await finish();
    expect(disk[`${A.root}/analog/rc.cir`]).toContain(line);
    expect(editor()!.value).toBe("* typed meanwhile\n");
    expect(unsavedText()).not.toBeNull();
    expect(toast()).toContain("Added the digital source to analog/rc.cir. analog/rc.cir changed on disk. Your unsaved text is kept: when you save it, you are asked which one stays.");
  });

  it("does not open the circuit in another project that was opened while the line was written", async () => {
    await made();
    const finish = hold("writeFile");
    await click("Add the line", dialog()!);
    h.impl.openProject = async () => B;
    disk[`${B.root}/analog/rc.cir`] = "* of beta\n";
    await openOther();
    const before = editor()!.dataset.path;
    await finish();
    expect(document.title).toContain("beta");
    expect(editor()!.dataset.path).toBe(before);
  });
});

describe("a project that is double-clicked in Windows", () => {
  const opened = () => (h.calls.openProject ?? []).map(([path]) => path);
  const doubleClick = async (path: string) => { h.handed = path; await act(async () => h.shellEvents["nanomuck://open-project"]!()); await settle(); };
  beforeEach(() => { Object.assign(window, { __TAURI_INTERNALS__: {} }); });

  it("a start with a project opens it and not the last one", async () => {
    h.handed = B.descriptorPath;
    await start();
    expect(opened()).toEqual([B.descriptorPath]);
    expect(document.title).toContain("beta");
  });

  it("a start with a file that does not open says why, and does not show the last project instead", async () => {
    h.handed = "C:/gone/gone.nanomuck";
    h.impl.openProject = async () => { throw new Error("This file is not there any more."); };
    await start();
    expect(opened()).toEqual(["C:/gone/gone.nanomuck"]);
    expect(toast()).toContain("C:/gone/gone.nanomuck did not open: This file is not there any more.");
  });

  it("asks for unsaved text first; Cancel changes nothing, and the same project is not loaded again", async () => {
    await start();
    await doubleClick(A.descriptorPath.replaceAll("/", "\\").toUpperCase());
    expect(opened()).toEqual([A.descriptorPath]);
    await type("// unsaved\n");
    await doubleClick(B.descriptorPath);
    expect(dialog()!.textContent).toContain("rtl/counter.v");
    await doubleClick(B.descriptorPath); // once more, with the question open
    expect(toast()).toContain("Finish the open dialog, then open beta.sbproj again.");
    await click("Cancel");
    expect(opened()).toEqual([A.descriptorPath]);
    expect(editor()!.value).toBe("// unsaved\n");
    await doubleClick(B.descriptorPath);
    await click("Discard changes");
    expect(opened()).toEqual([A.descriptorPath, B.descriptorPath]);
  });
});

it("a file that an export saved is said in words, with its folder", async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  await start();
  const saved = (patch: object) => act(async () => h.shellEvents["nanomuck://saved"]!({ payload: { number: 1, name: "work.zip", folder: "Downloads", ok: true, ...patch } }));
  await saved({});
  expect(toast()).toContain("Saved work.zip in Downloads.");
  expect(button("Show in folder")).toBeDefined();
  await saved({ ok: false });
  expect(toast()).toContain("work.zip could not be saved. Try again.");
});

describe("a project file that another program damaged", () => {
  const name = "alpha.sbproj", reason = `The project file ${name} cannot be read. Line 2: a comma is missing.`;
  const good = '{\n  "name": "alpha",\n  "schemaVersion": 1\n}\n', broken = good.replace(",", "");
  const refused = (message: string) => new RequestError({ message, status: 400, code: null, body: { detail: message } });
  const field = () => dialog()?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
  const put = async (text: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field()!, text); field()!.dispatchEvent(new Event("input", { bubbles: true })); }); };
  beforeEach(() => {
    const open = h.impl.openProject!, write = h.impl.writeFile!;
    disk[`${A.root}/${name}`] = broken;
    h.impl.openProject = async (path: string) => { if (path === A.descriptorPath && disk[`${A.root}/${name}`] !== good) throw refused(reason); return open(path); };
    // As the service: a text with a mistake is not written, and without a text to expect a damaged file is kept under another name.
    h.impl.writeFile = async (root: string, path: string, content: string, expected?: string) => {
      if (path === name && content !== good) throw refused("Not saved. Project file, line 3: a value is missing.");
      if (path === name && expected === undefined) disk[`${root}/alpha damaged.txt`] = disk[`${root}/${path}`]!;
      return write(root, path, content, expected);
    };
  });

  it("is shown at the start with the line, is checked before it is written, and then opens", async () => {
    await start();
    expect(dialog()!.textContent).toContain("alpha did not open");
    expect(dialog()!.textContent).toContain(reason);
    expect(toast()).toBe("");
    expect(field()!.value).toBe(broken);
    expect(dialog()!.querySelector(".wrong")!.textContent).toBe("2");
    expect(field()!.selectionStart).toBe(broken.indexOf("\n", 3)); // the end of the second line, where the comma belongs
    expect(button("Use good settings")).toBeUndefined(); // there is no copy
    await put("{");
    await click("Save and open", dialog()!);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Not saved. Project file, line 3: a value is missing.");
    expect(dialog()!.querySelector(".wrong")).toBeNull(); // the text has no third line
    expect(disk[`${A.root}/${name}`]).toBe(broken);
    await put(good);
    await click("Save and open", dialog()!);
    expect(h.calls.writeFile!.at(-1)).toEqual([A.root, name, good, broken]);
    expect([dialog(), document.title]).toEqual([null, "alpha - NanoMuck"]);
  });

  it("gets its last good settings back, and says where the damaged file is", async () => {
    disk[`${A.root}/.wafersmith/last-good/${name}.json`] = JSON.stringify({ savedAt: new Date(2026, 11, 22, 20, 14).toISOString(), text: good });
    await start();
    expect(dialog()!.textContent).toContain("22 Dec 20:14");
    await click("Use good settings", dialog()!);
    expect([dialog(), document.title, disk[`${A.root}/${name}`], disk[`${A.root}/alpha damaged.txt`]]).toEqual([null, "alpha - NanoMuck", good, broken]);
    expect(toast()).toContain("alpha has its settings of 22 Dec 20:14 again. The damaged file is in the project folder as alpha damaged.txt.");
  });

  it("is never put back over a file that another program has repaired meanwhile", async () => {
    disk[`${A.root}/.wafersmith/last-good/${name}.json`] = JSON.stringify({ savedAt: new Date(2026, 11, 22, 20, 14).toISOString(), text: '{ "name": "alpha", "schemaVersion": 1 }' });
    await start();
    disk[`${A.root}/${name}`] = good;
    await click("Use good settings", dialog()!);
    expect(h.calls.writeFile).toBeUndefined();
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain("Another program changed the file after it was read here. Nothing was written.");
    await click("Read it again", dialog()!);
    expect([dialog(), document.title, disk[`${A.root}/${name}`]]).toEqual([null, "alpha - NanoMuck", good]);
  });

  it("is offered the same way from the list, from Open project and from Windows, over a project that stays open", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    disk[`${A.root}/${name}`] = good;
    await start();
    await openOther();
    disk[`${A.root}/${name}`] = broken;
    for (const open of [() => command("file.recent.0"), () => openOther(A.descriptorPath), async () => { h.handed = A.descriptorPath; await act(async () => h.shellEvents["nanomuck://open-project"]!()); await settle(); }]) {
      await open();
      expect(field()!.value).toBe(broken);
      expect(document.title).toBe("beta - NanoMuck");
      await click("Cancel", dialog()!);
      expect(dialog()).toBeNull();
    }
    await command("file.recent.0");
    await click("Remove from list", dialog()!);
    expect(dialog()).toBeNull();
    expect(JSON.parse(localStorage.getItem("nanomuck.recentProjects")!).map((item: { name: string }) => item.name)).toEqual(["beta"]);
  });

  it("is not replaced when it changed once more meanwhile", async () => {
    await start();
    disk[`${A.root}/${name}`] = "{ newer";
    await put(good);
    await click("Save and open", dialog()!);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain("Another program changed the file");
    expect(disk[`${A.root}/${name}`]).toBe("{ newer");
    await click("Read it again", dialog()!);
    expect(field()!.value).toBe("{ newer");
  });
});

describe("the same chip is not built twice by accident", () => {
  const chip = () => { h.impl.openProject = async () => project("alpha", { asic: { pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } } }); };
  const options = () => h.calls.startAsicFlow!.map(call => call[1]);

  it("a build that runs already is asked about: watching starts nothing, another one is started on purpose", async () => {
    chip();
    const { RequestError } = await import("./api/requestError");
    h.impl.startAsicFlow = async (_path: string, asked: { again?: boolean }) => {
      if (!asked.again) throw new RequestError({ message: "This chip is being built already.", status: 409, code: null, body: { detail: { code: "already_building", message: "This chip is being built already.", job: "asic-1", startedAt: new Date(Date.now() - 65.5 * 60_000).toISOString() } } });
      return jobs["asic-2"] = job("asic-2", { kind: "asic_flow", status: "running" });
    };
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "running" });
    await start();
    await command("run.build");
    expect(toast()).toBe("");
    expect(dialog()!.textContent).toContain("The build runs for 1 h 5 min so far.");
    await click("Watch it", dialog()!);
    expect(dialog()).toBeNull(); expect(options()).toEqual([{}]);
    expect(h.calls.getJob!.map(call => call[0])).toContain("asic-1");
    await command("run.build");
    await click("Start another", dialog()!);
    expect(options()).toEqual([{}, {}, { again: true }]);
    expect(dialog()).toBeNull();
  });

  it("two quick presses start one build, also when the file has to be saved first", async () => {
    chip();
    const builds = async () => jobs["asic-2"] = job("asic-2", { kind: "asic_flow", status: "running" });
    h.impl.startAsicFlow = builds;
    await start();
    const answer = hold("startAsicFlow");
    await act(async () => { h.next!.run("run.build"); h.next!.run("run.build"); }); await settle();
    expect(options()).toEqual([{}]);
    await answer();
    await emit({ type: "job.updated", timestamp: "t2", payload: { job: { ...jobs["asic-2"]!, status: "failed" } } });
    await type("// changed\n");
    h.impl.startAsicFlow = builds;
    const later = hold("startAsicFlow");
    await command("run.build");
    expect(writes()).toHaveLength(1);
    const waits = () => button("Simulate")!.disabled;
    expect(waits(), "the buttons wait after the save, too").toBe(true);
    await command("run.build");
    expect(options()).toEqual([{}, {}]);
    await later();
    expect(waits()).toBe(false);
  });

  it("a build that waits in line is not said to run", async () => {
    chip();
    const { RequestError } = await import("./api/requestError");
    h.impl.startAsicFlow = async () => { throw new RequestError({ message: "In line", status: 409, code: null, body: { detail: { code: "already_building", job: "asic-1", startedAt: null, status: "queued" } } }); };
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "queued" });
    await start();
    await command("run.build");
    expect(dialog()!.textContent).toContain("This chip is in line to be built");
    expect(dialog()!.textContent).toContain("That build has not started yet. It starts by itself when the build before it has ended.");
    expect(dialog()!.textContent).not.toContain("runs for");
    await click("Show it", dialog()!);
    expect(dialog()).toBeNull();
    expect(h.calls.getJob!.map(call => call[0])).toContain("asic-1");
  });

  it("a chip that is built and unchanged is asked about, and only after the service has said so again", async () => {
    chip();
    const real = h.impl.projectOverview, results = (state: string) => [{ kind: "asic_flow", label: "Chip build", state, detail: "", job: "asic-1", status: "succeeded" }];
    let state = "passed";
    const read = async (...args: unknown[]) => ({ ...await (real as (...given: unknown[]) => Promise<object>)(...args), results: results(state) });
    h.impl.projectOverview = read as typeof real;
    h.impl.startAsicFlow = async () => jobs["asic-2"] = job("asic-2", { kind: "asic_flow", status: "running" });
    jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "succeeded" });
    await start();
    await command("run.build");
    expect(dialog()!.textContent).toContain("Nothing has changed since the last build.");
    await click("Show the result", dialog()!);
    expect(h.calls.startAsicFlow ?? []).toEqual([]);
    state = "stale"; // a file was saved, and the list on the screen is still the old one
    await command("run.build");
    expect(dialog()).toBeNull(); expect(options()).toEqual([{}]);
  });
});

describe("a build start with settings that are changed and not applied", () => {
  const asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 }, overrides: { FP_CORE_UTIL: 40 } };
  const variable = (name: string, type: string, value: unknown) => ({ name, type, default: value, description: `${name}.`, units: null, pdk: false, steps: [], editable: true, ownedBy: null });
  const setting = (name: string) => document.querySelector<HTMLInputElement>(`[data-tile="flow"] input[aria-label="${name}"]`)!;
  const put = (name: string, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(setting(name), value);
    setting(name).dispatchEvent(new Event("input", { bubbles: true }));
  });
  const lines = () => [...dialog()!.querySelectorAll("li")].map(item => item.textContent);
  const answers = () => [...dialog()!.querySelectorAll(".ui-modal-foot button")].map(item => item.textContent);
  /** The settings of every save, and the options of every build, in the order they came. */
  let done: unknown[];
  const saved = () => done.filter(item => Array.isArray(item)), started = () => done.filter(item => !Array.isArray(item));
  const open = async (built = false, more: object = {}, beside: object = {}) => {
    done = [];
    h.impl.openProject = async () => project("alpha", { asic: { ...asic, ...more }, ...beside });
    h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "" });
    h.impl.librelaneCatalogue = async () => ({ version: "3", flows: { Classic: { steps: [], variables: [variable("FP_CORE_UTIL", "Decimal", 50), variable("DRT_OPT_ITERS", "int", 64)] } } });
    let held: unknown = { ...asic, ...more };
    h.impl.saveSettings = async (owner: typeof A, descriptor: any) => {
      expect((owner.descriptor as any).asic, "the settings that the file holds").toEqual(held);
      held = descriptor.asic; done.push([descriptor.asic.clock.periodNs, descriptor.asic.overrides, descriptor.asic.resources]);
      return { ...owner, descriptor };
    };
    h.impl.startAsicFlow = async (_path: string, options: object) => { done.push(options); return jobs["asic-2"] = job("asic-2", { kind: "asic_flow", status: "running", artifacts: [] }); };
    if (built) {
      const real = h.impl.projectOverview!;
      h.impl.projectOverview = async (...args) => ({ ...await real(...args), results: [{ kind: "asic_flow", label: "Chip build", state: "passed", detail: "", job: "asic-1", status: "succeeded" }] });
      jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "succeeded" });
    }
    await start();
    await command("view.flow");
  };

  it("asks with the names, puts every form in one after the other, and then builds", async () => {
    await open();
    await put("Clock period", "12"); await put("FP_CORE_UTIL", "45"); await put("Build thread limit", "4");
    await command("run.asic");
    expect(done).toEqual([]);
    expect(lines().sort()).toEqual(["Build thread limit: 4 instead of the default", "Clock period: 12 ns instead of 10 ns", "FP_CORE_UTIL: 45 instead of 40"]);
    expect(answers()).toEqual(["Go back", "Build without them", "Apply and build"]);
    await click("Apply and build", dialog()!); await settle();
    expect(saved()).toHaveLength(3);
    expect(done.slice(-2)).toEqual([[12, { FP_CORE_UTIL: 45 }, { threads: 4 }], {}]);
    expect(dialog()).toBeNull();
  });

  it("builds without them when the person says so, and goes back without a change", async () => {
    await open();
    await put("FP_CORE_UTIL", "45");
    await command("run.asic");
    expect(dialog()!.textContent).toContain("this setting is changed but not applied");
    await click("Go back", dialog()!);
    expect(done).toEqual([]); expect(setting("FP_CORE_UTIL").value).toBe("45");
    await command("run.asic");
    await click("Build without it", dialog()!);
    expect(done).toEqual([{}]); expect(dialog()).toBeNull();
    expect(setting("FP_CORE_UTIL").value).toBe("45");
  });

  it("does not say that nothing has changed while a change is open, and asks once", async () => {
    await open(true);
    await put("FP_CORE_UTIL", "45");
    await command("run.asic");
    expect(dialog()!.textContent).not.toContain("Nothing has changed");
    expect(dialog()!.textContent).toContain("The chip with the old value is built already.");
    await click("Build without it", dialog()!);
    expect(done).toEqual([{}]); expect(dialog()).toBeNull();
  });

  it("asks before the timing check, too", async () => {
    await open();
    await put("FP_CORE_UTIL", "45");
    await command("run.timing");
    expect(answers()).toEqual(["Go back", "Check without it", "Apply and check"]);
    await click("Apply and check", dialog()!); await settle();
    expect(done).toEqual([[10, { FP_CORE_UTIL: 45 }, undefined], { toStep: "OpenROAD.STAPrePNR" }]);
  });

  it("builds nothing when the changes cannot be saved, and the window says why", async () => {
    await open();
    h.impl.saveSettings = async () => { throw new Error("A run of this project is active."); };
    await put("Clock period", "12"); await put("FP_CORE_UTIL", "45");
    await command("run.asic");
    await click("Apply and build", dialog()!); await settle();
    expect(done).toEqual([]);
    expect(h.calls.saveSettings).toHaveLength(1);
    expect(toast()).toContain("A run of this project is active. No build was started.");
    expect(setting("FP_CORE_UTIL").value).toBe("45");
  });

  it("leaves everything as it is when the change of the clock is cancelled, whatever was typed first", async () => {
    const sdc = "constraints/counter.sdc", line = (ns: number) => `create_clock -period ${ns} [get_ports clk]\n`;
    h.impl.timingFile = async (_path: string, wanted?: number) => ({ file: sdc, used: true, clock: { periodNs: 10, source: "sdc", file: sdc, line: 1 }, settingsNs: 10, two: null, which: "The file counts.", why: null, lineText: line(10), limits: [],
      change: wanted === undefined ? null : { line: 1, text: line(wanted), rows: [{ now: line(10), new: line(wanted) }], outside: false } });
    await open(false, { sdc });
    disk[`${A.root}/${sdc}`] = line(10);
    await put("FP_CORE_UTIL", "45"); await put("Clock period", "12");
    await command("run.asic");
    await click("Apply and build", dialog()!); await settle();
    expect(dialog()!.textContent).toContain("Change the clock to 12 ns?");
    await click("Cancel", dialog()!); await settle();
    expect(done).toEqual([]);
    expect(toast()).toContain("Nothing was saved. The clock stays as it is: 10 ns in the settings. No build was started.");
    expect([setting("Clock period").value, setting("FP_CORE_UTIL").value]).toEqual(["12", "45"]);
  });

  it("says what is in the project already, and that no build was started, when a later save is refused", async () => {
    await open();
    await put("FP_CORE_UTIL", "45"); await put("Clock period", "12");
    const save = h.impl.saveSettings!;
    h.impl.saveSettings = async (...args) => { if (done.length) throw new Error("Wait for this project's active runs before changing settings."); return save(...args); };
    await command("run.asic");
    await click("Apply and build", dialog()!); await settle(12);
    expect(done).toEqual([[12, { FP_CORE_UTIL: 40 }, undefined]]);
    expect(toast()).toContain("Wait for this project's active runs before changing settings. Already in the project: Clock period. The rest is not, and no build was started.");
    expect(setting("FP_CORE_UTIL").value).toBe("45");
  });

  it.each([[false, [{ block: "core" }]], [true, [[10, { FP_CORE_UTIL: 40 }, { threads: 4 }], { block: "core" }]]])("asks before the build of a block only about the settings that it reads (one of them is changed: %s)", async (changed, expected) => {
    await open(false, {}, { blocks: { core: { sources: ["rtl/core.v"], clock: { port: "clk", periodNs: 20 }, dieArea: [0, 0, 100, 100] } } });
    await put("Clock period", "12"); await put("FP_CORE_UTIL", "45");
    if (changed) await put("Build thread limit", "4");
    await command("run.block.core");
    if (changed) {
      expect(lines()).toEqual(["Build thread limit: 4 instead of the default"]);
      await click("Apply and build", dialog()!); await settle();
    }
    expect(dialog()).toBeNull();
    expect(done).toEqual(expected);
    expect(setting("Clock period").value).toBe("12");
  });

  describe("for an experiment", () => {
    const parameter = { id: "asic.tuning.PL_TARGET_DENSITY_PCT", label: "Placement density", unit: "%", kind: "number", description: "Placement density.", consumedBy: "x", applicable: true, note: null, caution: null, baseline: null };
    const plan = (patch: object = {}) => ({ runCount: 2, maxRuns: 8, errors: [], warnings: [], inputs: [], candidates: [], ...patch });
    /** A plan of two runs is on the screen; `after`: the plan once the project has other settings. */
    const planned = async (after = plan()) => {
      h.impl.experimentCatalogue = async () => ({ hardMaxRuns: 64, defaultMaxRuns: 8, execution: "sequential", workflows: [{ id: "asic", label: "Digital ASIC", supported: true, reason: "One build for each run.", measurementSignals: [], analysisType: null, parameters: [parameter] }] });
      h.impl.listExperiments = async () => [];
      h.impl.previewExperiment = async () => saved().length ? after : plan();
      h.impl.createExperiment = async () => { done.push("experiment"); return new Promise(() => undefined); };
      await command("run.experiments");
      await act(async () => { document.querySelector<HTMLInputElement>('[aria-label="Vary Placement density"]')!.click(); });
      await act(async () => {
        const field = document.querySelector<HTMLInputElement>('[aria-label="Placement density candidates"]')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "40, 60");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle(70);
    };
    /** The question is the dialog in front. */
    const question = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].at(-1)!;

    it("asks before it starts, puts the changes in and starts it", async () => {
      await open();
      await put("FP_CORE_UTIL", "45");
      await planned();
      await click("Start 2 runs");
      expect(question().textContent).toContain("Use your changes in this experiment?");
      expect(question().textContent).toContain("FP_CORE_UTIL: 45 instead of 40");
      await click("Go back", question());
      expect(done).toEqual([]); expect(document.querySelector(".experiment-preview")!.textContent).not.toContain("Nothing was started");
      await click("Start 2 runs");
      await click("Apply and start", question()); await settle(12);
      expect(done).toEqual([[10, { FP_CORE_UTIL: 45 }, undefined], "experiment"]);
    });

    it("shows the new plan instead of starting when the changes make another one", async () => {
      await open();
      await put("FP_CORE_UTIL", "45");
      await planned(plan({ warnings: ["The density is lower than the utilization in one run."] }));
      await click("Start 2 runs");
      await click("Apply and start", question()); await settle(80);
      expect(done).toEqual([[10, { FP_CORE_UTIL: 45 }, undefined]]);
      const page = document.querySelector(".experiment-preview")!;
      expect(page.textContent).toContain("Nothing was started. Look at the new plan, then start again.");
      expect(page.textContent).toContain("The density is lower than the utilization in one run.");
      await click("Start 2 runs"); await settle(12);
      expect(done.at(-1)).toBe("experiment");
    });

    it("leads to a field with a mistake, behind the dialog of the experiments", async () => {
      await open();
      await put("DRT_OPT_ITERS", "10,5");
      await planned();
      await click("Start 2 runs");
      await click("Show the field", question()); await settle(12);
      expect(done).toEqual([]);
      expect(question().closest("[hidden]")).not.toBeNull(); // the page of the experiments is kept, and closed
      expect(document.activeElement).toBe(setting("DRT_OPT_ITERS"));
    });
  });

  it("leads to the field with a mistake, which cannot be applied", async () => {
    await open();
    await put("FP_CORE_UTIL", "45"); await put("DRT_OPT_ITERS", "10,5");
    await command("panel.go.problems");
    await command("run.asic");
    expect(answers()).toEqual(["Go back", "Build without them", "Show the field"]);
    expect(lines()).toContain("DRT_OPT_ITERS: Write a whole number, for example 4.");
    await click("Show the field", dialog()!); await settle();
    expect(done).toEqual([]);
    expect(h.focus.at(-1)?.id).toBe("flow");
    expect(document.activeElement).toBe(setting("DRT_OPT_ITERS"));
  });

  it("saves the open file first, so that the changes can go in with it", async () => {
    await open();
    await type("// typed\n");
    await put("FP_CORE_UTIL", "45");
    await command("run.asic");
    await click("Apply and build", dialog()!); await settle();
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// typed\n" }]);
    expect(done).toEqual([[10, { FP_CORE_UTIL: 45 }, undefined], {}]);
  });

  it("asks before the run of the pipeline, which starts the build itself", async () => {
    await open();
    h.impl.startPipeline = async () => { done.push("pipeline"); return new Promise(() => undefined); };
    await put("FP_CORE_UTIL", "45");
    await command("panel.go.pipeline");
    await click("Run RTL to GDS");
    await click("Go back", dialog()!);
    expect(done).toEqual([]); expect(document.querySelector('[data-tile="pipeline"]')!.textContent).not.toContain("Could not start");
    await click("Run RTL to GDS");
    await click("Apply and build", dialog()!); await settle();
    expect(done).toEqual([[10, { FP_CORE_UTIL: 45 }, undefined], "pipeline"]);
  });

  it("keeps the other open changes when an advice in Problems changes a setting", async () => {
    overview = { problems: [{ id: "size", source: "design", severity: "error", message: "The chip has no size.", useSize: [120, 100] }] as never, counts: { error: 1, warning: 0, info: 0 } as never };
    await open();
    await put("Clock period", "12"); await put("FP_CORE_UTIL", "45");
    await command("view.problems");
    await click("Use 120×100 µm: The chip has no size."); await settle();
    expect(saved()).toEqual([[10, { FP_CORE_UTIL: 40 }, undefined]]);
    expect([setting("Clock period").value, setting("FP_CORE_UTIL").value, setting("X max").value]).toEqual(["12", "45", "120"]);
  });
});

it("the circuit on the screen becomes the one that Run SPICE simulates, and the drawing is let go", async () => {
  const analog = { engine: "ngspice", netlist: "analog/old.cir", schematic: "schematic/a.sch", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } };
  disk[`${A.root}/analog/new.cir`] = "* new\nR1 out 0 1k\n";
  h.impl.openProject = async () => project("alpha", { simulation: undefined, analog });
  h.impl.saveSettings = async (_project: unknown, descriptor: Record<string, unknown>) => project("alpha", descriptor);
  await start();
  await command("open.file", { file: "analog/new.cir" });
  await click("Use this circuit");
  const saved = h.calls.saveSettings!.at(-1)![1] as { analog: { netlist?: string; schematic?: string } };
  expect(saved.analog.netlist).toBe("analog/new.cir");
  expect(saved.analog.schematic).toBeUndefined();
});

describe("Run SPICE beside a drawing that is not the circuit of the project", () => {
  const analog = { engine: "ngspice", netlist: "analog/top_rc.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } };
  const sheet = "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n", drawn = `${sheet}C {devices/res.sym} 0 0 0 0 {name=R1 value=1k}\n`;
  const spice = () => h.calls.startSpiceSimulation?.length ?? 0;
  const press = async () => { await key({ key: "F5" }); await settle(); };
  const again = async () => { await act(async () => root.unmount()); host.remove(); await start(); await command("open.file", { file: "schematic/top.sch" }); };
  beforeEach(async () => {
    let settings: Record<string, unknown> = { simulation: undefined, analog };
    disk[`${A.root}/analog/top_rc.cir`] = "* rc\nR1 out 0 1k\n"; disk[`${A.root}/schematic/top.sch`] = drawn;
    h.impl.openProject = async () => project("alpha", settings);
    h.impl.saveSettings = async (_project: unknown, descriptor: Record<string, unknown>) => project("alpha", settings = descriptor);
    h.impl.startSpiceSimulation = async () => job(`spice-${spice()}`, { kind: "analog_simulation", status: "succeeded" });
    await start();
    await command("open.file", { file: "schematic/top.sch" });
  });

  it("asks which one is meant, and the drawing is the circuit from then on", async () => {
    await press();
    expect(dialog()!.textContent).toContain("Simulate the drawing or top_rc.cir?");
    expect(spice()).toBe(0);
    await click("Cancel", dialog()!);
    expect([spice(), h.calls.saveSettings]).toEqual([0, undefined]);
    await press();
    await click("Simulate top.sch", dialog()!);
    expect((h.calls.saveSettings!.at(-1)![1] as { analog: object }).analog).toMatchObject({ schematic: "schematic/top.sch", netlist: "analog/top_rc.cir" });
    expect(spice()).toBe(1);
    expect(toast()).toContain("Run SPICE now simulates top.sch.");
    expect(toast()).toContain("Check the signals in Analysis settings: V(out) is not in this circuit.");
    await press();
    expect([dialog(), spice()]).toEqual([null, 2]);
  });

  it("remembers the answer for the circuit file, also after a new start", async () => {
    await press();
    await click("Simulate top_rc.cir", dialog()!);
    expect([spice(), h.calls.saveSettings]).toEqual([1, undefined]);
    await press();
    expect([dialog(), spice()]).toEqual([null, 2]);
    await again();
    await press();
    expect([dialog(), spice()]).toEqual([null, 3]);
    disk[`${A.root}/schematic/other.sch`] = drawn;
    await command("open.file", { file: "schematic/other.sch" });
    await press();
    await click("Cancel", dialog()!); // another drawing is another question
  });

  it("does not ask when the simulated test sheet has the drawing in it, and still asks about another one", async () => {
    disk[`${A.root}/schematic/test.sch`] = `${sheet}C {top.sym} 0 0 0 0 {name=x1}\nC {devices/vsource.sym} 0 0 0 0 {name=V1 value=5}\n`;
    disk[`${A.root}/schematic/other.sch`] = drawn;
    h.impl.openProject = async () => project("alpha", { simulation: undefined, analog: { ...analog, schematic: "schematic/test.sch" } });
    await again();
    await press();
    expect([dialog(), spice(), h.calls.saveSettings]).toEqual([null, 1, undefined]);
    await command("open.file", { file: "schematic/other.sch" });
    await press();
    expect(dialog()!.textContent).toContain("Simulate the drawing or test.sch?");
    await click("Cancel", dialog()!);
    expect(spice()).toBe(1);
  });

  it("does not ask about an empty drawing or a circuit file", async () => {
    disk[`${A.root}/schematic/empty.sch`] = sheet; disk[`${A.root}/analog/part.cir`] = "* part\n";
    for (const file of ["schematic/empty.sch", "analog/part.cir"]) { await command("open.file", { file }); await press(); }
    expect([dialog(), spice()]).toEqual([null, 2]);
  });
});

it("a layout file of the project is drawn, not called a binary file", async () => {
  await start();
  await command("open.file", { file: "layout/x.gds" });
  expect(document.querySelector('section[aria-label="Layout viewer: x.gds"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain("is a binary file");
});

it("opens a project again on the file and the line that were open last, and on its first file when that one is gone", async () => {
  const sdc = "constraints/counter.sdc", again = async () => { await act(async () => root.unmount()); host.remove(); h.positions.length = 0; await start(); };
  await start();
  expect(editor()!.dataset.path).toBe("rtl/counter.v");
  await command("open.file", { file: sdc });
  await act(async () => h.cursor(7));
  await openOther(); // each project has its own
  expect(editor()!.dataset.path).toBe("rtl/counter.v");
  await again();
  expect(editor()!.dataset.path).toBe(sdc);
  expect(h.positions.map(position => position.lineNumber)).toEqual([7]);
  expect(document.activeElement?.closest("textarea")).toBeNull(); // the focus is not taken
  delete disk[`${A.root}/${sdc}`];
  await again();
  expect(editor()!.dataset.path).toBe("rtl/counter.v");
  expect(h.positions).toEqual([]);
  expect(localStorage.getItem("nanomuck.lastFiles")).not.toContain("alpha counter"); // names and lines, never the text
});

it("opens a project with a circuit and RTL again in the view of its last file", async () => {
  const circuit = { engine: "ngspice", netlist: "analog/rc.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } };
  h.impl.openProject = async () => project("alpha", { analog: circuit });
  disk[`${A.root}/analog/rc.cir`] = "* rc";
  const view = () => document.querySelector('[aria-label="Design view"] .active')?.textContent;
  await start();
  expect(editor()!.dataset.path).toBe("rtl/counter.v");
  expect(view()).toBe("RTL");
  await command("open.file", { file: "analog/rc.cir" });
  expect(view()).toBe("Analog");
  await act(async () => root.unmount()); host.remove();
  await start();
  expect(editor()!.dataset.path).toBe("analog/rc.cir");
  expect(view()).toBe("Analog");
});

it("the key for Format document says that there is no formatter, in a file that has none", async () => {
  await start(); // alpha opens on its Verilog file
  await key({ key: "F", altKey: true, shiftKey: true });
  expect(toast()).toContain("There is no formatter for Verilog files yet.");
  expect(document.querySelector(".statusbar .status-tab")!.textContent).toBe("");
});

it("Undo of the menu goes to the drawing on the screen, and never to the text file behind it", async () => {
  disk[`${A.root}/layout/ring.mag`] = "magic\ntech sky130A\n<< metal1 >>\nrect 0 0 40 40\nrect 60 0 90 40\n<< end >>\n";
  await start();
  await command("open.file", { file: "layout/ring.mag" });
  const canvas = () => document.querySelector("svg.layout-edit-canvas")!;
  const before = canvas().querySelectorAll("rect").length;
  await act(async () => { canvas().querySelector("rect[stroke]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await click("Delete", canvas().closest<HTMLElement>(".layout-editor")!);
  expect(canvas().querySelectorAll("rect")).toHaveLength(before - 1);
  await command("edit.undo");
  expect(canvas().querySelectorAll("rect")).toHaveLength(before);
  await command("edit.redo");
  expect(canvas().querySelectorAll("rect")).toHaveLength(before - 1);
});

describe("a failed layout check", () => {
  const failed = (action: string) => {
    h.impl.openProject = async () => project("alpha", { simulation: undefined, layout: { engine: "magic", source: "layout/ring.mag", cell: "ring", pdk: "sky130A" } });
    const errorDetails = { stage: "check", tool: "magic", errorCode: null, category: "check", confirmed: true, rawLogReference: null, message: "2 findings" };
    jobs["layout-0123456789ab"] = job("layout-0123456789ab", { kind: "layout_verification", status: "failed", artifacts: [], error: "2 findings", errorDetails });
    overview = { results: [{ kind: "layout_verification", label: "Layout check (DRC, LVS)", state: "failed", detail: "", job: "layout-0123456789ab", status: "failed" } as never],
      problems: [{ id: "p", source: "simulation", severity: "error", job: "layout-0123456789ab", message: "2 findings", action } as never] };
    h.impl.drcFindings = async () => ({ gds: "layout.gds", truncated: false, leftOut: 1, findings: [{ tool: "KLayout", rule: "m1.1", cell: "ring", box: [1, 2, 1.05, 3], markers: "drc.lyrdb" }] });
  };
  it("opens the list of the places that break a rule", async () => {
    failed("drc.locations");
    await start();
    await command("run.failure", { job: "layout-0123456789ab" });
    await settle(30);
    expect(dialog()!.textContent).toMatch(/Rule findings.*KLayout m1\.1.*Open in KLayout/);
    expect(dialog()!.textContent).toContain("1 more has no place in the layout.");
  });
  it("opens the log when only the comparison with the circuit failed", async () => {
    failed("run.open");
    await start();
    await command("run.failure", { job: "layout-0123456789ab" });
    await settle(30);
    expect(dialog()).toBeNull();
    expect(h.calls.drcFindings ?? []).toEqual([]);
  });
});

it("the project settings close again after Build experiments was open, and what was set there stays", async () => {
  h.impl.experimentCatalogue = async () => ({ defaultMaxRuns: 8, workflows: [{ id: "asic", label: "Chip build", supported: false, reason: "No chip build is set up.", parameters: [] }] }); h.impl.listExperiments = async () => [];
  const shown = () => [...document.querySelectorAll('[role="dialog"]')].filter(item => !item.closest("[hidden]")).map(item => item.querySelector("h2")?.textContent);
  await start();
  for (const place of ["run.experiments", "project.settings", "run.experiments"]) {
    await command(place); await settle(30);
    expect(shown()).toEqual([place === "project.settings" ? "Project settings" : "Build experiments"]);
    await click("Close dialog", [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(item => !item.closest("[hidden]"))!); await settle(30);
    expect(shown()).toEqual([]);
  }
});

it("IDE settings lead to the settings of the open project", async () => {
  await start();
  await command("ide.settings");
  await click("Open Project settings", dialog()!);
  await settle();
  expect(dialog()!.textContent).toMatch(/Project (build )?settings/);
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
});

it("a saved project setting is said once, in the form", async () => {
  h.impl.settingsSchema = async () => ({ type: "object", properties: Object.fromEntries(Object.keys(A.descriptor).map(name => [name, { type: "object", properties: {} }])) });
  h.impl.saveSettings = async () => A;
  await start();
  await command("project.settings"); await settle();
  await click("Validate & apply", dialog()!); await settle();
  expect(dialog()!.textContent).toContain("Settings saved.");
  expect(toast()).toBe("");
});

it("the lessons of the gates come up in place of the lessons about the window, and the other way", async () => {
  await start();
  const page = () => document.querySelector('[aria-label="Learning workbench"] button[aria-pressed="true"]')?.textContent;
  await command("help.learn"); await settle(30);
  expect(page()).toBe("Learn the IDE");
  await command("tools.learning"); await settle();
  expect(page()).toBe("Start here");
  await command("help.learn"); await settle();
  expect(page()).toBe("Learn the IDE");
});

it("the chip guide opens the part of the project settings in which the missing field stands", async () => {
  h.impl.settingsSchema = async () => ({ type: "object", properties: Object.fromEntries(["design", "simulation", "asic"].map(name => [name, { type: "object", properties: {} }])) });
  h.impl.chipGuide = async () => ({ stages: [{ number: 4, title: "Build", status: "todo", detail: "No build settings.", action: "tools.settings", evidence: null, section: "asic" }], next: 4, readyToSubmit: false });
  await start();
  await command("tools.guide"); await settle();
  await click("Project settings", dialog()!); await settle();
  expect(dialog()!.querySelector<HTMLDetailsElement>('[data-settings-section="asic"]')!.open).toBe(true);
  expect(dialog()!.querySelector<HTMLDetailsElement>('[data-settings-section="asic"]')!.closest<HTMLDetailsElement>("[data-settings-more]")?.open ?? true).toBe(true);
});

it("an experiment window that can run nothing leads to the project settings", async () => {
  h.impl.settingsSchema = async () => ({ type: "object", properties: Object.fromEntries(Object.keys(A.descriptor).map(name => [name, { type: "object", properties: {} }])) });
  h.impl.experimentCatalogue = async () => ({ defaultMaxRuns: 8, workflows: [{ id: "asic", label: "Chip build", supported: false, reason: "No chip build is set up.", parameters: [] }] });
  h.impl.listExperiments = async () => [];
  await start();
  await command("run.experiments"); await settle();
  await click("Open Project settings", dialog()!); await settle();
  expect(dialog()!.textContent).toMatch(/Project (build )?settings/);
  expect(document.querySelector<HTMLElement>(".experiments-none")!.closest("[hidden]")).not.toBeNull(); // the window stays, out of sight
});

it("the inference lab opens in a project with a digital design and says how to get one", async () => {
  vi.stubGlobal("fetch", (url: string) => String(url).includes("/inference/lab?") ? Promise.resolve(new Response(JSON.stringify({ present: false }), { status: 200 })) : new Promise(() => undefined));
  await start();
  await command("view.inference-open"); await settle(30);
  const lab = document.querySelector<HTMLElement>('[data-tile="inference"]')!;
  expect(lab.textContent).toContain("This project has no inference lab yet.");
  await click("Show the samples", lab); await settle();
  expect(document.querySelector('.start-choice button[aria-pressed="true"]')!.textContent).toContain("Examples");
});

describe("the clock in the settings and in the timing file", () => {
  const path = "constraints/counter.sdc", file = `${A.root}/${path}`, line = (ns: number) => `create_clock -period ${ns} [get_ports clk]`;
  let saved: ProjectInfo;
  const made = (descriptor: object) => project("alpha", descriptor as Record<string, unknown>) as unknown as ProjectInfo;
  const open = async (settingsNs: number) => {
    saved = made({ asic: { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", sdc: path, clock: { port: "clk", periodNs: settingsNs } } });
    h.impl.openProject = async () => saved;
    h.impl.saveSettings = async (_owner: unknown, descriptor: object) => saved = made(descriptor);
    h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "" });
    h.impl.timingFile = async (_path: string, wanted?: number, text = disk[file]!) => {
      const fileNs = Number(/-period (\S+)/.exec(text)![1]), now = period(), clock = { periodNs: fileNs, source: "sdc", file: path, line: 1 };
      return { file: path, used: true, clock, settingsNs: now, two: now === fileNs ? null : { settingsNs: now, fileNs, file: path, line: 1 }, which: "The file counts.", why: null, lineText: line(fileNs), limits: [],
        change: wanted === undefined ? null : { line: 1, text: text.replace(line(fileNs), line(wanted)), rows: [{ now: line(fileNs), new: line(wanted) }], outside: false } };
    };
    await start();
    disk[file] = `${line(10)}\n`;
    await command("open.file", { file: path });
  };
  const period = () => saved.descriptor.asic!.clock.periodNs;
  const enter = async (label: string, ns: string) => {
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, ns); field.dispatchEvent(new Event("input", { bubbles: true })); });
  };
  const apply = async (ns: string) => { await command("panel.go.flow"); await enter("Clock period", ns); await click("Apply constraints"); };
  it("above the text of the file, and of no other file, stands which clock counts", async () => {
    await open(12); await settle(90); // the note waits until the typing stops
    const note = document.querySelector(".timing-file-note")!;
    expect(note.textContent).toContain("from this file: 10 ns (100 MHz), line 1."); expect(note.nextElementSibling!.className).toBe("editor-wrap");
    await command("open.file", { file: "rtl/counter.v" });
    expect(editor()!.value).toContain("alpha counter"); expect(document.querySelector(".timing-file-note")).toBeNull();
  });
  it("'Change the clock' at a problem ends in the same question", async () => {
    const finding = "Setup timing: Worst setup slack -2.897 ns";
    overview = { ...overview, problems: [{ id: "check-0", source: "build", severity: "error", message: finding, check: "setup", job: "asic-1", scope: "current", action: "open.evidence" }] } as never;
    h.impl.settingsSchema = async () => projectSchema;
    await open(10);
    await command("panel.go.problems"); await settle(30);
    await click(`Change the clock: ${finding}`); await settle(30);
    expect(document.activeElement!.getAttribute("aria-label")).toBe("asic.clock.periodNs"); // not at the head of a long section
    await enter("asic.clock.periodNs", "12.9");
    await click("Validate & apply", dialog()!); await settle();
    const question = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1)!;
    expect(question.textContent).toContain(`${path}, line 1, new: ${line(12.9)}`);
    await click("Change both", question);
    expect([disk[file], period()]).toEqual([`${line(12.9)}\n`, 12.9]);
  });
  it("registers without a clock: the button beside the timing check does what the one in Problems does", async () => {
    const timingCheck = { kind: "timing_check", label: "Timing before layout", state: "review", detail: "26 registers have no clock.", job: "asic-2", status: "succeeded", checked: false };
    overview = { ...overview, timingCheck, problems: [{ id: "timing-gaps", source: "build", severity: "warning", message: "Timing before layout: 26 registers have no clock.", check: "constraints", job: "asic-2", scope: "current", action: "tools.timing" }] } as never;
    await open(10);
    await command("open.file", { file: "rtl/counter.v" });
    await command("panel.go.flow"); await settle(30);
    const card = document.querySelector<HTMLElement>('.flow-panel section[aria-label="Timing before layout"]')!;
    await click("Open the constraints file", card); await settle(30);
    expect(editor()!.value).toBe(`${line(10)}\n`);
  });
  it("a chip that is too small for the gates: the size stands beside the timing check, too", async () => {
    const timingCheck = { kind: "timing_check", label: "Timing before layout", state: "review", detail: "In time.", job: "asic-2", status: "succeeded", checked: false, size: { text: "The gates need more room than the chip has.", small: true } };
    const problems = [{ id: "gate-size", source: "design", severity: "warning", message: "The gates hardly fit.", useSize: [500, 500], action: "settings.asic", scope: "current" }];
    overview = { ...overview, timingCheck, problems } as never;
    await open(10);
    await command("panel.go.flow"); await settle(30);
    const card = () => document.querySelector<HTMLElement>('.flow-panel section[aria-label="Timing before layout"]')!;
    await click("Use 500×500 µm", card()); await settle(30);
    expect((h.calls.saveSettings!.at(-1)![1] as { asic: { dieArea?: number[] } }).asic.dieArea).toEqual([0, 0, 500, 500]);
  });
  it("offers no size beside the timing check while the gates fit", async () => {
    const timingCheck = { kind: "timing_check", label: "Timing before layout", state: "passed", detail: "In time.", job: "asic-2", status: "succeeded", checked: true, size: { text: "The gates fit.", small: false } };
    overview = { ...overview, timingCheck, problems: [{ id: "gate-size", source: "design", severity: "warning", message: "Most of the chip stays empty.", useSize: [60, 60], action: "settings.asic", scope: "current" }] } as never;
    await open(10);
    await command("panel.go.flow"); await settle(30);
    expect(button("Use 60×60 µm", document.querySelector('.flow-panel section[aria-label="Timing before layout"]')!)).toBeUndefined();
  });
  it("both change with the text that is not saved yet, and Undo takes both back", async () => {
    await open(10);
    await type(`${line(10)}\n# typed\n`);
    await apply("12");
    expect(dialog()!.textContent).toContain(`${path}, line 1, new: ${line(12)}`);
    expect(disk[file]).toBe(`${line(10)}\n`); // nothing is written before the answer
    await click("Change both", dialog()!);
    expect([disk[file], period(), editor()!.value]).toEqual([`${line(12)}\n# typed\n`, 12, `${line(12)}\n# typed\n`]);
    expect(toast()).toContain("The clock is 12 ns in the settings and in constraints/counter.sdc.");
    await click("Undo", document.querySelector<HTMLElement>(".toast")!);
    expect([disk[file], period(), editor()!.value]).toEqual([`${line(10)}\n# typed\n`, 10, `${line(10)}\n# typed\n`]);
  });
  it("a build with two clocks asks first, and starts after the choice", async () => {
    await open(12);
    h.impl.startAsicFlow = async () => jobs["asic-1"] = job("asic-1", { kind: "asic_flow", status: "running", artifacts: [] });
    await command("run.asic");
    expect(dialog()!.textContent).toContain("Two different clocks");
    await click("Cancel", dialog()!);
    expect(h.calls.startAsicFlow).toBeUndefined();
    await command("run.asic");
    await click("Make the clocks equal", dialog()!); await click("Take 12 ns", dialog()!);
    expect(disk[file]).toBe(`${line(12)}\n`);
    expect(h.calls.startAsicFlow).toEqual([[A.descriptorPath, {}]]);
  });
});

describe("Undo of new timing constraints", () => {
  const path = "constraints/counter.sdc", asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd" };
  const made = async (note = "") => {
    h.impl.openProject = async () => project("alpha", { asic });
    h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "" });
    h.impl.createSdcTemplate = async () => ({ project: project("alpha", { asic: { ...asic, sdc: path } }), path, ports: 2, note });
    h.impl.saveSettings = async (_owner: unknown, descriptor: Record<string, unknown>) => project("alpha", descriptor);
    h.impl.fileOperation = async (_project: string, action: string) => ({ trashed: ".wafersmith/trash/1/constraints/counter.sdc", path, ...(action === "trash" ? { project: project("alpha", { asic }), left: [] } : {}) });
    await start();
    await command("tools.sdc"); await settle();
    expect(toast()).toContain(`Created ${path}`);
  };
  it("says at once that a second clock still needs its period", async () => {
    const note = "rclk is a clock too. NanoMuck does not know its period: write it in the file, in the line create_clock that is prepared there.";
    await made(note);
    expect(toast()).toContain(note);
  });
  it("moves the file to the project trash and takes it out of the settings", async () => {
    await made();
    await click("Undo", document.querySelector<HTMLElement>(".toast")!); await settle();
    expect(h.calls.fileOperation).toEqual([[A.descriptorPath, "trash", path, undefined, true]]);
    expect(toast()).toContain(`Moved ${path} to the project trash. The project settings no longer name it.`);
  });
  it("leaves a file that was changed since, and takes only the setting back", async () => {
    await made();
    disk[`${A.root}/${path}`] = "# my own times\n";
    await click("Undo", document.querySelector<HTMLElement>(".toast")!); await settle();
    expect(h.calls.fileOperation ?? []).toEqual([]);
    expect(h.calls.saveSettings!.at(-1)![1]).toMatchObject({ asic });
    expect((h.calls.saveSettings!.at(-1)![1] as { asic: object }).asic).not.toHaveProperty("sdc");
    expect(toast()).toContain("The file was changed. It stays.");
  });
  it("says nothing about a file that is not there any more", async () => {
    await made();
    h.impl.readFile = async () => { throw new Error("File not found"); };
    await click("Undo", document.querySelector<HTMLElement>(".toast")!); await settle();
    expect(h.calls.fileOperation ?? []).toEqual([]);
    expect(toast()).toContain(`The project does not use ${path} any more.`);
    expect(toast()).not.toContain("It stays");
  });
});

it("typed circuit settings are still there after a look at another view", async () => {
  h.impl.openProject = async () => project("alpha", { analog: { engine: "ngspice", netlist: "analog/rc.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
  await start();
  const views = document.querySelector<HTMLElement>('[aria-label="Design view"]')!;
  await click("Analog", views);
  const stop = () => [...document.querySelectorAll<HTMLLabelElement>(".analog-workbench label")].find(label => label.textContent!.startsWith("Stop"))!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(stop(), "20m");
    stop().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("RTL", document.querySelector<HTMLElement>('[aria-label="Design view"]')!);
  await click("Analog", document.querySelector<HTMLElement>('[aria-label="Design view"]')!);
  expect(stop().value).toBe("20m");
});

it("the card of the test in every corner opens from the settings, and its voltages follow a circuit that was saved", async () => {
  const circuit = "analog/rc.cir", NAME = "Test hot, cold, slow, fast…";
  disk[`${A.root}/${circuit}`] = "* rc\nVdd vdd 0 1.8\n";
  Object.assign(h.impl, { settingsSchema: async () => projectSchema, listJobs: async () => [], ngspiceStatus: async () => ({ name: "ngspice", available: true, detail: "ready", version: "44" }),
    openProject: async () => project("alpha", { analog: { engine: "ngspice", netlist: circuit, analysis: { type: "transient", step: "1u", stop: "1m", signals: ["v(out)"] }, checks: [{ name: "Level", signal: "v(out)", at: "1m", minimum: 1 }] } }),
    conditions: async () => ({ corners: [], temperatures: [-40, 27, 125], factors: [0.9, 1, 1.1], most: 200, supply: "source:vdd", supplies: [{ id: "source:vdd", name: "Vdd", value: Number(/vdd 0 ([\d.]+)/.exec(disk[`${A.root}/${circuit}`]!)![1]) }] }) });
  await start();
  await command("open.file", { file: circuit, line: 1 });
  await command("project.settings"); await settle(30);
  await click(NAME, dialog()!); await settle(30);
  const card = () => document.querySelector<HTMLElement>('[data-check="conditions"]')!;
  expect([dialog(), h.focus.at(-1)?.id, card().contains(document.activeElement)]).toEqual([null, "characterization", true]);
  expect(card().textContent).toContain("Vdd, 1.8 V");
  await type("* rc\nVdd vdd 0 3.3\n"); await settle();
  expect(card().textContent).toContain("Vdd, 1.8 V"); // a run would take the file
  await key({ key: "s", code: "KeyS", ctrlKey: true }); await settle();
  expect(card().textContent).toContain("Vdd, 3.3 V");
});

describe("the three runs of a layout project", () => {
  const drawing = () => project("alpha", { simulation: undefined, layout: { engine: "magic", source: "layout/ring.mag", cell: "ring", pdk: "sky130A", postLayout: { rcThresholdMilliohms: 0 } } });
  const ready = (name: string) => async () => ({ name, available: true, detail: "ready", version: "1" });

  it("the button of the tab starts the run of the tab, and a saved check that passed is enough for it", async () => {
    h.impl.openProject = async () => drawing();
    for (const status of ["layoutStatus", "postLayoutStatus", "rcTransientStatus"]) h.impl[status] = ready("magic");
    overview = { results: [{ kind: "layout_verification", label: "Layout check (DRC, LVS)", state: "passed", detail: "", job: "lay-1", status: "succeeded" } as never] };
    jobs["lay-1"] = job("lay-1", { kind: "layout_verification", status: "succeeded", artifacts: [] });
    h.impl.startRcTransient = async () => jobs["rc-1"] = job("rc-1", { kind: "rc_transient", status: "running", artifacts: [] });
    await start();
    await command("tools.layout", { layoutRun: "rc" });
    const panel = document.querySelector<HTMLElement>(".layout-run-panel")!;
    expect(panel.querySelector(".layout-run-tabs .active")!.textContent).toBe("RC transient");
    await click("RC transient", panel.querySelector<HTMLElement>(".ro-actions")!);
    expect(h.calls.startRcTransient).toHaveLength(1);
    expect(h.calls.startLayoutVerification ?? []).toEqual([]);
  });
});

it("a layout check that passed makes the files for a chip, and the Explorer has them at once", async () => {
  h.impl.openProject = async () => project("alpha", { simulation: undefined, layout: { engine: "magic", source: "layout/ring.mag", cell: "ring", pdk: "gf180mcuD" } });
  overview = { results: [{ kind: "layout_verification", label: "Layout check (DRC, LVS)", state: "passed", detail: "", job: "layout-0123456789ab", status: "succeeded" } as never] };
  jobs["layout-0123456789ab"] = job("layout-0123456789ab", { kind: "layout_verification", status: "succeeded", artifacts: [] });
  h.impl.makeBlockFiles = async () => { disk[`${A.root}/layout/ring.lef`] = "MACRO ring"; return { state: "made", files: ["layout/ring.lef"], message: "layout/ring.lef is made from this check." }; };
  await start();
  await command("tools.layout", { layoutRun: "verification" });
  const panel = document.querySelector<HTMLElement>(".layout-run-panel")!, listed = h.calls.listFiles!.length, looked = h.calls.projectOverview!.length;
  await click("Make block files (GDS, LEF, Verilog)", panel);
  await settle();
  expect(h.calls.makeBlockFiles).toEqual([[A.descriptorPath, "layout-0123456789ab", false]]);
  expect(panel.textContent).toContain("layout/ring.lef is made from this check.");
  expect(h.calls.listFiles!.length).toBeGreaterThan(listed);
  expect(h.calls.projectOverview!.length).toBeGreaterThan(looked);
});

describe("a failed simulation leads to its cause", () => {
  const failed = (details: Partial<NonNullable<Job["errorDetails"]>>, problem: object) => {
    const errorDetails = { stage: "compile", tool: "verilator", errorCode: null, category: "runtime", confirmed: true, rawLogReference: null, message: "It stopped", ...details };
    jobs["sim-f"] = job("sim-f", { status: "failed", artifacts: [], error: "It stopped", errorDetails });
    overview = { results: [{ kind: "simulation", label: "Simulation", status: "failed", state: "failed", detail: "", job: "sim-f" } as never],
      problems: [{ id: "p", source: "simulation", severity: "error", job: "sim-f", message: "It stopped", ...problem } as never] };
  };
  const box = () => document.querySelector<HTMLElement>('[data-tile="simulation"] .simulation-result')!;

  it("from the box in Run output to the line", async () => {
    failed({ file: "constraints/counter.sdc", line: 1 }, { file: "constraints/counter.sdc", line: 1, action: "open.file" });
    await start();
    await command("panel.go.simulation");
    await settle(30);
    await click("Open constraints/counter.sdc, line 1", box());
    await settle();
    expect(editor()!.dataset.path).toBe("constraints/counter.sdc");
  });

  it.each([["Run output", "simulation"], ["Problems", "problems"]])("from %s to the list of files, when a file on it is missing", async (_, panel) => {
    failed({ file: "src/gone.sv", action: "settings.design" }, { action: "settings.design" });
    h.impl.settingsSchema = async () => ({ type: "object", properties: Object.fromEntries(Object.keys(A.descriptor).map(name => [name, { type: "object", properties: {} }])) });
    await start();
    await command(`panel.go.${panel}`);
    await settle(30);
    if (panel === "simulation") await click("Open the list of files", box());
    else await act(async () => document.querySelector<HTMLButtonElement>(".problem-main")!.click());
    await settle();
    expect(document.querySelector<HTMLDetailsElement>('[data-settings-section="design"]')?.open).toBe(true);
  });
  it("from Problems straight to the setting of the chip build that a finding is about", async () => {
    const name = "RUN_POST_GRT_DESIGN_REPAIR", finding = "Max slew: 12 pins";
    h.impl.openProject = async () => project("alpha", { asic: { pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } } });
    overview = { ...overview, problems: [{ id: "check-0", source: "check", severity: "error", message: finding, check: "max_slew", job: "asic-1", scope: "current", action: "open.evidence" }] } as never;
    h.impl.librelaneCatalogue = async () => ({ version: "3", flows: { Classic: { variables: [{ name, type: "bool", default: false, description: "Repairs.", units: null, pdk: false, steps: [], editable: true, ownedBy: null }] } } });
    await start();
    await command("panel.go.problems");
    await settle(30);
    await click(`Open repair switch: ${finding}`);
    await settle(30);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(name);
  });

  it.each([["Run output", "simulation"], ["Problems", "problems"]])("from %s one press puts a file on the list that the project does not use yet", async (_, panel) => {
    const message = "Cannot find file containing module: 'debounce'";
    failed({ message, file: "rtl/counter.v", line: 3 }, { message, file: "rtl/counter.v", line: 3, useFile: "rtl/debounce.sv", hint: "The module debounce is in rtl/debounce.sv, which the project does not use yet. Add it and run again." });
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => { overview = { ...overview, problems: [] }; return { ...project, descriptor }; };
    await start();
    await command(`panel.go.${panel}`);
    await settle(30);
    const use = panel === "simulation" ? "Use rtl/debounce.sv" : `Use rtl/debounce.sv: ${message}`;
    await click(use);
    expect((h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"]).design!.sources).toEqual(["rtl/counter.v", "rtl/debounce.sv"]);
    expect(toast()).toContain("The project uses rtl/debounce.sv now. Run again.");
    expect(button(use)).toBeUndefined();
  });

  it.each([["Run output", "simulation"], ["Problems", "problems"]])("from %s a file that the design needs goes to its sources, also when it lies beside the tests", async (_, panel) => {
    const message = "Cannot find file containing module: 'debounce'";
    h.impl.openProject = async () => project("alpha", { design: { top: "counter", sources: ["rtl/counter.v"], testbenches: ["tb/counter_tb.sv"] } });
    failed({ message, file: "rtl/counter.v", line: 3 }, { message, file: "rtl/counter.v", line: 3, useFile: "tb/debounce.sv", useFor: "design" });
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    await start();
    await command(`panel.go.${panel}`);
    await settle(30);
    await click(panel === "simulation" ? "Use tb/debounce.sv" : `Use tb/debounce.sv: ${message}`);
    expect((h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"]).design).toMatchObject({ sources: ["rtl/counter.v", "tb/debounce.sv"], testbenches: ["tb/counter_tb.sv"] });
  });

  it.each([["Run output", "simulation"], ["Problems", "problems"]])("from %s one press makes a module of the project the top of the simulation", async (_, panel) => {
    const message = "No file of the simulation has the module cpu_tb.";
    h.impl.openProject = async () => project("alpha", { design: { top: "counter", sources: ["rtl/counter.v"], testbenches: ["tb/counter_tb.sv"] }, simulation: { engine: "verilator", top: "cpu_tb", trace: true } });
    failed({ message, action: "settings.simulation" }, { message, action: "settings.simulation", useTop: { at: "simulation.top", names: ["counter_tb"] } });
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    await start();
    await command(`panel.go.${panel}`);
    await settle(30);
    await click(panel === "simulation" ? "Use counter_tb as top" : `Use counter_tb as top: ${message}`);
    expect((h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"]).simulation!.top).toBe("counter_tb");
    expect(toast()).toContain("The simulation starts with counter_tb now. Run again.");
  });

  it.each([["Run output", "simulation"], ["Problems", "problems"]])("from %s a model that only the test needs goes to the tests, wherever it lies", async (_, panel) => {
    const message = "Cannot find file containing module: 'flash_model'";
    h.impl.openProject = async () => project("alpha", { design: { top: "counter", sources: ["rtl/counter.v"], testbenches: ["tb/counter_tb.sv"] } });
    failed({ message, file: "tb/counter_tb.sv", line: 3 }, { message, file: "tb/counter_tb.sv", line: 3, useFile: "models/flash_model.v", useFor: "test" });
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    await start();
    await command(`panel.go.${panel}`);
    await settle(30);
    await click(panel === "simulation" ? "Use models/flash_model.v" : `Use models/flash_model.v: ${message}`);
    expect((h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"]).design).toMatchObject({ sources: ["rtl/counter.v"], testbenches: ["tb/counter_tb.sv", "models/flash_model.v"] });
  });
});

describe("an experiment's candidate runs are not taken up as the user's own", () => {
  const experiment = { experimentId: "exp-1", candidateId: "c1" };
  it.each([["the run list says so", true], ["only the job says so", false]])("leaves a candidate alone when %s", async (_, listed) => {
    jobs["cand-1"] = job("cand-1", { status: "running", artifacts: [], experiment });
    overview = { runs: [{ id: "cand-1", kind: "simulation", status: "running", label: "Simulation", createdAt: "2026-11-30T10:00:00Z", ...(listed ? { experiment } : {}) } as never] };
    await start();
    await settle(30);
    await command("panel.go.simulation");
    const panel = document.querySelector<HTMLElement>('[data-tile="simulation"]')!;
    expect(button("Stop", panel)).toBeUndefined();
    expect([...panel.querySelectorAll("button")].find(item => item.textContent?.trim() === "Simulate")!.disabled).toBe(false);
    if (listed) {
      expect(h.calls.getJob ?? []).toEqual([]);
      expect(h.next!.label).toBe("Watch run"); // Run output does not show it: it is watched in the run history
    }
    jobs["cand-1"] = job("cand-1", { experiment });
    await emit({ type: "job.completed", timestamp: "t3", payload: { job: jobs["cand-1"] } });
    await settle(30);
    expect(document.querySelector('[data-testid="output"]')).toBeNull();
  });
});

describe("the tool shown is the one of the view on screen", () => {
  it("drops a late answer for the first view once a run taken up in another view has asked for its own tool", async () => {
    const mixed = project("alpha", { analog: { engine: "ngspice", netlist: "analog/rc.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
    h.impl.openProject = async () => mixed;
    let verilator!: (value: unknown) => void;
    h.impl.verilatorStatus = () => new Promise(resolve => { verilator = resolve; });
    h.impl.ngspiceStatus = async () => ({ available: true, detail: "ready", version: "ngspice 44" });
    jobs["spice-1"] = job("spice-1", { kind: "analog_simulation", status: "running", artifacts: [] });
    overview = { runs: [{ id: "spice-1", kind: "analog_simulation", status: "running", label: "SPICE", createdAt: "2026-11-30T10:00:00Z" } as never] };
    await start();
    await settle(30);
    await act(async () => verilator({ available: true, detail: "ready", version: "Verilator 5" }));
    await settle();
    await command("panel.go.simulation");
    const panel = document.querySelector<HTMLElement>('[data-tile="simulation"]')!;
    expect(panel.textContent).toContain("ngspice 44");
    expect(panel.textContent).not.toContain("Verilator 5");
  });
});

it("an environment without the settings for large builds: the message fits the button that reads Repair / verify or Repair (re-run setup)", async () => {
  h.impl.toolchainStatus = async () => ({ ready: true, runtime: { type: "wsl", status: "available", detail: "" }, tools: [], checks: [{ id: "swap", label: "Extra swap for large builds", ok: false, detail: "" }] });
  await start();
  expect(toast()).toContain("extra swap for large builds. Open Runtime Setup and choose Repair.");
});

describe("the Overview's run buttons are blocked only by a definite not-ready answer", () => {
  const asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } };
  const answers = (simulator?: () => Promise<unknown>, build?: () => Promise<unknown>, descriptor: Record<string, unknown> = {}) => {
    h.impl.openProject = async () => project("alpha", { asic, ...descriptor });
    if (simulator) h.impl.verilatorStatus = simulator; else delete h.impl.verilatorStatus;
    if (build) h.impl.flowStatus = build;
  };
  const verilator = (available: boolean) => async () => ({ name: "verilator", available, detail: "", version: null });
  const librelane = (available: boolean) => async () => ({ id: "librelane", name: "LibreLane", available, detail: "" });
  const blocked = () => Object.values(h.next!.notReady).filter(Boolean);
  const BOTH = ["The simulator is not ready.", "The build tools are not ready."];

  it("blocks both when the service says they are not ready, and neither when it says they are", async () => {
    answers(verilator(false), librelane(false));
    await start();
    expect(blocked()).toEqual(BOTH);
    answers(verilator(true), librelane(true));
    await act(async () => h.next!.checkTools());
    await settle();
    expect(blocked()).toEqual([]);
  });

  it.each([
    ["is still being asked", undefined, undefined],
    ["failed", async () => { throw new Error("no answer"); }, async () => { throw new Error("no answer"); }],
    ["comes from an older service without the field", async () => ({ name: "verilator", detail: "" }), async () => ({ id: "librelane" })],
    ["is about another tool or flow", async () => ({ name: "ngspice", available: false, detail: "" }), async () => ({ id: "orfs", available: false, detail: "" })],
  ])("blocks nothing when the answer %s", async (_what, simulator, build) => {
    answers(simulator, build);
    await start();
    await settle();
    expect(blocked()).toEqual([]);
  });

  it("does not take the analog view's tool for the simulator", async () => {
    answers(verilator(true), librelane(true), { design: undefined, analog: { engine: "ngspice", netlist: "analog/rc.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } } });
    h.impl.ngspiceStatus = async () => ({ name: "ngspice", available: false, detail: "" });
    await start();
    expect(blocked()).toEqual([]);
  });

  it("asks again when Runtime Setup closes, so tools installed there unblock without reopening the project", async () => {
    answers(verilator(false), librelane(false));
    await start();
    await command("tools.runtime");
    expect(dialog()?.textContent).toContain("Runtime setup");
    answers(verilator(true), librelane(true));
    expect(blocked()).toEqual(BOTH);
    await click("Close dialog", dialog()!);
    expect(dialog()).toBeNull();
    expect(blocked()).toEqual([]);
  });

  it("asks again when the setup report changes", async () => {
    answers(verilator(false), librelane(false));
    await start();
    answers(verilator(true), librelane(true));
    expect(blocked()).toEqual(BOTH);
    h.daemon.connection = "offline";   // the one report this window makes itself: overall "blocked"
    await act(async () => h.daemon.rerender());
    await settle();
    expect(blocked()).toEqual([]);
  });

  // A question that fails says nothing about the tool: it must not take away what was ready.
  const failing = async () => { throw new Error("the runtime did not answer in time"); };

  it("keeps a ready simulator when asking again fails, and drops what was not ready", async () => {
    answers(verilator(true), librelane(false));
    await start();
    answers(failing, failing);
    await act(async () => h.next!.checkTools());
    await settle();
    expect(blocked()).toEqual([]);
    expect(h.next!.reason).toBe(true);   // the top bar's button and the Next row
  });

  it("keeps a ready build answer when asking again fails", async () => {
    answers(verilator(false), librelane(true));
    await start();
    answers(failing, failing);
    await act(async () => h.next!.checkTools());
    await settle();
    await command("view.flow");
    expect(document.querySelector('[data-tile="flow"]')!.textContent).toContain("Runtime ready");
  });

  it("drops a late answer about the build once a settings change has asked for its own", async () => {
    answers(verilator(true), librelane(false));
    h.impl.createSdcTemplate = async () => ({ project: project("alpha", { asic }), path: "constraints/counter.sdc", ports: 2 });
    await start();
    let late!: (value: unknown) => void;
    h.impl.flowStatus = () => new Promise(resolve => { late = resolve; });
    await act(async () => h.next!.checkTools());
    h.impl.flowStatus = librelane(true);
    await command("tools.sdc");
    expect(blocked()).toEqual([]);
    await act(async () => late({ id: "librelane", name: "LibreLane", available: false, detail: "" }));
    await settle();
    expect(blocked()).toEqual([]);
  });

  it("asks again for an open netlist when Runtime Setup closes, so Yosys installed there unblocks its buttons", async () => {
    answers(verilator(true), librelane(true));
    await start();
    disk[`${A.root}/runs/counter.nl.v`] = "module counter(input a, output y);\n  sky130_fd_sc_hd__inv_1 _0_ (.A(a), .Y(y));\nendmodule\n";
    h.impl.yosysStatus = async () => ({ name: "yosys", available: false, detail: "" });
    await command("open.file", { file: "runs/counter.nl.v", line: 1 });
    const native = () => button("Open native Yosys view")!;
    expect(native().disabled).toBe(true);
    await command("tools.runtime");
    h.impl.yosysStatus = async () => ({ name: "yosys", available: true, detail: "" });
    await click("Close dialog", dialog()!);
    expect(native().disabled).toBe(false);
  });
});

describe("the editor's Simulate, F5 and the top bar are blocked only by a definite not-ready answer", () => {
  const simulateIn = (tile: string) => [...document.querySelector<HTMLElement>(`[data-tile="${tile}"]`)!.querySelectorAll("button")].find(item => item.textContent?.trim() === "Simulate")!;
  /** The editor bar's button (the design tile) and the run panel's, which both start a simulation. */
  const simulate = async () => {
    await command("panel.go.simulation");
    const [bar, panel] = [simulateIn("design"), simulateIn("simulation")];
    expect(bar.disabled, "the editor bar and the run panel agree").toBe(panel.disabled);
    return bar;
  };
  const answer = (value: () => Promise<unknown>) => { h.impl.verilatorStatus = value; };

  it("blocks them all when the service says the simulator is not ready, and none when it says ready", async () => {
    answer(async () => ({ name: "verilator", available: false, detail: "Verilator is not installed." }));
    await start();
    expect((await simulate()).disabled).toBe(true);
    expect(h.next!.label).toBe("Set up tools");
    await key({ key: "F5", code: "F5" });
    expect(h.calls.startSimulation ?? []).toEqual([]);
    answer(async () => ({ name: "verilator", available: true, detail: "ready" }));
    await act(async () => h.next!.checkTools());
    await settle();
    expect((await simulate()).disabled).toBe(false);
    expect(h.next!.label).toBe("Run simulation");
    await key({ key: "F5", code: "F5" });
    expect(h.calls.startSimulation).toHaveLength(1);
  });

  it.each([
    ["is still being asked", () => new Promise(() => undefined)],
    ["failed", async () => { throw new Error("the runtime did not answer"); }],
    ["came without the field", async () => ({})],
  ])("leaves them on when the answer %s", async (_what, value) => {
    answer(value);
    await start();
    await settle();
    expect((await simulate()).disabled).toBe(false);
    expect(h.next!.label).toBe("Run simulation");
    await key({ key: "F5", code: "F5" });
    expect(h.calls.startSimulation).toHaveLength(1);
  });

  it.each([
    ["failed", async () => { throw new Error("the runtime did not answer"); }],
    ["came without the field", async () => ({})],
    ["is still being asked", () => new Promise(() => undefined)],
  ])("asks again when Runtime Setup closes after an answer that %s", async (_what, value) => {
    answer(value);
    await start();
    const asked = () => (h.calls.verilatorStatus ?? []).length;
    const before = asked();
    answer(async () => ({ name: "verilator", available: false, detail: "Verilator is not installed." }));
    await command("tools.runtime");
    await click("Close dialog", dialog()!);
    expect(asked()).toBeGreaterThan(before);
    expect((await simulate()).disabled).toBe(true); // and now it says so
  });
});

describe("shell-8: a dropped connection says so", () => {
  it("is Reconnecting while the socket is retried and Retry connection once it gave up", async () => {
    await start();
    h.daemon.connection = "reconnecting";
    await act(async () => h.daemon.rerender()); await settle();
    expect(h.next!.label).toBe("Reconnecting");
    expect(h.next!.reason).toContain("service");
    h.daemon.connection = "offline";
    await act(async () => h.daemon.rerender()); await settle();
    expect(h.next!.label).toBe("Retry connection");
    expect(h.next!.reason).toBe(true);
    await act(async () => h.next!.onNext());
    expect(h.daemon.retry).toHaveBeenCalled();
    expect(h.calls.runtimeSetupStatus).toBeUndefined();
  });
});

describe("Open failing check", () => {
  const failed = (problems: unknown[] = []) => {
    jobs["sim-f"] = job("sim-f", { status: "failed" });
    overview = { results: [{ kind: "simulation", status: "failed", state: "failed", job: "sim-f" } as never], problems: problems as never };
  };
  const press = async () => { await settle(30); expect(h.next!.label).toBe("Open failing check"); await act(async () => h.next!.onNext()); await settle(); };
  const output = () => document.querySelector<HTMLElement>('[data-testid="output"]');

  it("opens the waveform at the failure time when the run names one", async () => {
    failed([{ id: "p", source: "simulation", severity: "error", job: "sim-f", file: "constraints/counter.sdc", line: 1, message: "bad" }]);
    h.impl.simEvents = async () => ({ time: { value: "200", unit: "ns" }, message: "count mismatch", signals: ["TOP.count"] });
    await start();
    await press();
    expect(output()?.dataset.path).toBe(".wafersmith/runs/sim-f/wave.vcd");
    expect(JSON.parse(output()!.dataset.focus!)).toMatchObject({ time: { value: "200", unit: "ns" }, rows: ["TOP.count"] });
    expect(editor()!.dataset.path).toBe("rtl/counter.v");
  });

  it("opens the located source line when the log names no time", async () => {
    failed([{ id: "p", source: "simulation", severity: "error", job: "sim-f", file: "constraints/counter.sdc", line: 1, message: "bad" }]);
    h.impl.simEvents = async () => ({ time: null, message: "count mismatch", signals: [] });
    const uncovered: string[] = []; h.handle = { uncover: id => uncovered.push(id) };
    try {
      await start();
      await press();
      expect(editor()!.dataset.path).toBe("constraints/counter.sdc");
      expect(output()).toBeNull();
      expect(uncovered, "not behind an enlarged panel").toEqual(["design"]);
    } finally { h.handle = null; }
  });

  it("a missing memory file: the line that names it and the reason, not the moment when the test gave up", async () => {
    const said = "The data file programm.hex was not found, so the memory stayed empty and the test proves nothing.";
    const cause = { id: "p", source: "simulation", severity: "error", job: "sim-f", file: "constraints/counter.sdc", line: 1, action: "open.file", cause: true, message: said };
    const run = { stage: "run", tool: "verilator", errorCode: null, category: "runtime", confirmed: true, rawLogReference: null, message: said, file: "constraints/counter.sdc", line: 1 };
    failed([cause, { id: "q", source: "simulation", severity: "error", job: "sim-f", file: "tb/t.v", line: 24, message: "$fatal called" }]);
    jobs["sim-f"] = job("sim-f", { status: "failed", errorDetails: run });
    h.impl.simEvents = async () => ({ time: { value: "200", unit: "ns" }, message: "$fatal called", signals: [] });
    await start();
    await press();
    expect(editor()!.dataset.path).toBe("constraints/counter.sdc");
    expect(output(), "no waveform of an empty memory").toBeNull();
    expect(toast()).toContain(said);
    // A run whose cause is in the settings opens them, and says why as well.
    jobs["sim-f"] = job("sim-f", { status: "failed", errorDetails: { ...run, action: "settings.design" } });
    await act(async () => h.next!.onNext()); await settle();
    expect(dialog()?.textContent).toBeTruthy(); expect(toast()).toContain(said);
  });

  it("a run without files opens Run output, and a missing listed file opens the settings that list it", async () => {
    failed([{ id: "p", source: "simulation", severity: "error", job: "sim-f", message: "bad" }]);
    jobs["sim-f"] = job("sim-f", { status: "failed", artifacts: [] });
    await start();
    await press();
    expect(h.focus.at(-1)?.id).toBe("simulation"); expect(toast()).toBe("");
    jobs["sim-f"] = job("sim-f", { status: "failed", artifacts: [], errorDetails: { stage: "compile", tool: "Verilator", errorCode: null, category: "source", confirmed: true, rawLogReference: null, message: "rtl/gone.sv is not there.", action: "settings.design", file: "rtl/gone.sv" } });
    await act(async () => h.next!.onNext()); await settle();
    expect(document.querySelector('[data-testid="settings"], [role="dialog"]')?.textContent).toBeTruthy();
  });

  it("shows a test that printed FAIL in Run output when it left no waveform", async () => {
    jobs["sim-f"] = job("sim-f", { artifacts: [{ name: "simulation-report.json", path: ".wafersmith/runs/sim-f/simulation-report.json", mediaType: "application/json" }] });
    overview = { results: [{ kind: "simulation", label: "RTL simulation", status: "succeeded", state: "failed", checked: true, detail: "The test says that it failed: FAIL: got 3.", job: "sim-f" } as never],
      problems: [{ id: "p", source: "simulation", severity: "error", job: "sim-f", action: "run.log", message: "RTL simulation: The test says that it failed: FAIL: got 3." }] as never };
    await start();
    await press(); await settle(30);
    expect(output()).toBeNull();
    expect(h.focus.at(-1)?.id).toBe("simulation");
    expect(document.querySelector('[data-tile="simulation"] .simulation-result.failed')!.textContent).toContain("The test failed");
  });

  it("shows a failed circuit run at its red box, and not the settings or a file of the run", async () => {
    h.impl.openProject = async () => project("alpha", { simulation: undefined, analog: { engine: "ngspice", netlist: "analog/rc.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(x)"] } } });
    const said = "There is no signal v(x).";
    jobs["ana-f"] = job("ana-f", { kind: "analog_simulation", status: "failed", artifacts: [{ name: "circuit.cir", path: ".wafersmith/runs/ana-f/circuit.cir", mediaType: "text/plain" }], error: said,
      errorDetails: { stage: "simulate", tool: "ngspice", errorCode: null, category: "runtime", confirmed: true, rawLogReference: null, message: said, action: "settings.analog", hint: "Signals of this circuit: v(in), v(out)." } });
    overview = { results: [{ kind: "analog_simulation", label: "SPICE simulation", status: "failed", state: "failed", detail: "", job: "ana-f" } as never],
      problems: [{ id: "p", source: "simulation", severity: "error", job: "ana-f", message: `SPICE simulation: ${said}`, action: "settings.analog" }] as never };
    const scrolled: Element[] = [], real = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    const uncovered: string[] = []; h.handle = { uncover: id => uncovered.push(id) };
    try {
      disk[`${A.root}/analog/rc.cir`] = "* rc";
      await start();
      await command("open.file", { file: "analog/rc.cir" });
      uncovered.length = 0;
      await press(); await settle(60);
      expect(dialog()).toBeNull(); expect(output()).toBeNull();
      expect(h.focus.at(-1)?.id).toBe("simulation");
      const box = document.querySelector('[data-tile="simulation"] .simulation-result.failed')!;
      expect(box.textContent).toContain(`${said}Signals of this circuit: v(in), v(out).`);
      expect(scrolled).toContain(box);
      expect(uncovered, "not behind an enlarged panel").toEqual(["simulation"]);
    } finally { Element.prototype.scrollIntoView = real; h.handle = null; }
  });

  it("opens the first trace when neither a time nor a line is known, also if the events route fails", async () => {
    failed();
    h.impl.simEvents = async () => { throw new Error("404"); };
    await start();
    await press();
    expect(output()?.dataset.path).toBe(".wafersmith/runs/sim-f/wave.vcd");
    expect(output()?.dataset.focus).toBeUndefined();
  });
});

describe("desktop window: unsaved text and files are never given up without an answer in the app", () => {
  beforeEach(() => { Object.assign(window, { __TAURI_INTERNALS__: {} }); });
  afterEach(() => { delete (A.descriptor as Record<string, unknown>).asic; });
  const edit = "// unsaved\n";
  const asic = () => { (A.descriptor as Record<string, unknown>).asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd" }; };
  const row = (path: string) => document.querySelector<HTMLButtonElement>(`.tree-row[title="${path}"]`)!;
  const explorer = async (path: string) => { await act(async () => row(path).click()); await settle(); };
  const trashFromTree = async (path: string) => {
    await act(async () => { row(path).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("Move to project trash");
  };
  const trashed = () => (h.calls.fileOperation ?? []).filter(([, action]) => action === "trash");

  it("a second file opens to the side to read, without a question, and the sides can be swapped", async () => {
    await start();
    const saved: string[] = [], write = h.impl.writeFile;
    h.impl.writeFile = async (...args: any[]) => { saved.push(args[2]); return write?.(...args); };
    const side = () => document.querySelector<HTMLElement>('[data-tile="side"]'), texts = () => side()?.querySelector("textarea")?.value;
    h.impl.readFile = async (_: string, path: string) => path === "constraints/counter.sdc" ? "text of the sdc" : saved.at(-1) ?? "module";
    const before = editor()!.value;
    await type(edit);
    await act(async () => { row("constraints/counter.sdc").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("Open to the side"); await settle();
    expect(dialog()).toBeNull();
    expect(editor()!.value).toBe(edit);
    expect(texts()).toBe("text of the sdc");
    await click("Swap sides"); await settle();
    await click("Save", dialog()!); await settle();
    expect(editor()!.dataset.path).toBe("constraints/counter.sdc");
    expect(texts()).toBe(edit); // the file from before, as it was saved
    expect(before).not.toBe(edit);
    await click("Close tab side"); expect(side()).toBeNull();
  });
  it("the file beside goes with the trash", async () => {
    h.impl.fileOperation = async () => ({ trashed: ".wafersmith/trash/x" });
    await start();
    await act(async () => { row("constraints/counter.sdc").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("Open to the side"); await settle();
    expect(document.querySelector('[data-tile="side"]')).not.toBeNull();
    await trashFromTree("constraints/counter.sdc"); await click("Move to trash", dialog()!); await settle(30); 
    expect(document.querySelector('[data-tile="side"]')).toBeNull();
  });

  it("asks before Explorer replaces the open file, and keeps the text of the file that is clicked again", async () => {
    await start();
    await type(edit);
    await explorer("rtl/counter.v");
    expect(editor()!.value).toBe(edit);
    expect(dialog()).toBeNull();

    await explorer("constraints/counter.sdc");
    expect(dialog()?.textContent).toContain("rtl/counter.v has unsaved changes");
    expect(editor()!.value).toBe(edit);
    await click("Cancel");
    expect(editor()!.value).toBe(edit);

    await explorer("constraints/counter.sdc");
    await click("Save", dialog()!);
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: edit }]);
    expect(editor()!.value).toBe("# alpha clock\n");

    await type("# thrown away\n");
    await explorer("rtl/counter.v");
    await click("Discard changes");
    expect(editor()!.value).toBe(edit);
    expect(writes()).toHaveLength(1);
  });

  it.each([
    ["Open project", "file.open"],
    ["New project", "file.new-project"],
    ["Latest gate schematic", "view.gates"],
    ["Create timing constraints", "tools.sdc"],
  ])("%s asks first, and Cancel changes nothing", async (_name, id) => {
    asic();
    await start();
    await type(edit);
    picked = B.descriptorPath;
    await command(id);
    expect(dialog()?.textContent).toContain("rtl/counter.v has unsaved changes");
    await click("Cancel");
    expect(editor()!.value).toBe(edit);
    expect((h.calls.openProject ?? []).map(([path]) => path)).toEqual([A.descriptorPath]);
    expect(h.calls.latestSynthesis).toBeUndefined();
    expect(h.calls.createSdcTemplate).toBeUndefined();
    expect(writes()).toEqual([]);
  });

  it("closes a project: the start page lists it with the build that runs on, and one click brings it back", async () => {
    const startedAt = new Date(Date.now() - 22.5 * 60_000).toISOString();
    vi.stubGlobal("fetch", async (url: string) => String(url).endsWith("/api/v1/activity") ? { ok: true, json: async () => ({ idle: false, checkedAt: null, reasons: [
      { kind: "pipeline", id: "pipe-1", summary: "alpha: chip build is running", projectRoot: A.root, projectName: "alpha", descriptorPath: A.descriptorPath, startedAt }] }) } : new Promise(() => undefined));
    await start();
    expect(document.title).toBe("alpha - NanoMuck");
    const line = () => document.querySelector<HTMLElement>(".statusbar .status-running")!;
    await settle(400);
    expect(line().textContent).toBe("● running");
    await type(edit);
    expect(document.title).toBe("● alpha - NanoMuck");
    await command("file.close-project");
    expect(dialog()!.textContent).toContain("Closing the project takes it off the screen.");
    await click("Save", dialog()!);
    await settle(400);
    expect([editor(), document.title, localStorage.getItem("nanomuck.lastProject")]).toEqual([null, "NanoMuck", null]);
    expect(line().textContent).toBe("● alpha: chip build is running, 22 min so far");
    const recent = () => [...document.querySelectorAll<HTMLButtonElement>(".recent-projects button")];
    expect(recent().map(item => item.querySelector("b")!.textContent)).toEqual(["alpha"]);
    expect(recent()[0]!.textContent).toContain("22 min so far");
    await act(async () => recent()[0]!.click()); await settle();
    expect(editor()!.value).toBe(edit);
    await openOther();
    expect(document.title).toBe("beta - NanoMuck");
    await act(async () => line().click()); await settle(); // the bottom line leads back too
    expect(document.title).toBe("alpha - NanoMuck");
  });

  it("offers a way on for a project of the list that is gone, and lists none that was never shown", async () => {
    await start();
    await openOther();
    const open = h.impl.openProject!;
    h.impl.openProject = async (path: string) => { if (path === A.descriptorPath) throw new Error("There is no project file there."); return open(path); };
    await command("file.recent.0");
    expect(dialog()!.textContent).toContain("alpha did not open");
    expect(dialog()!.textContent).toContain("There is no project file there.");
    expect(document.title).toBe("beta - NanoMuck");
    await click("Remove from list", dialog()!);
    expect(JSON.parse(localStorage.getItem("nanomuck.recentProjects")!).map((item: { name: string }) => item.name)).toEqual(["beta"]);
  });

  it("starts a new project only after the answer, writing first when asked to", async () => {
    await start();
    await type(edit);
    await command("file.new-project");
    await click("Save", dialog()!);
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: edit }]);
    expect(editor()).toBeNull();
  });

  it("creates a new file but keeps the unsaved one in the editor until the answer", async () => {
    h.impl.fileOperation = async (_descriptor: string, _action: string, path: string) => { disk[`${A.root}/${path}`] = ""; return { path }; };
    await start();
    await type(edit);
    await act(async () => { document.querySelector(".file-tree-wrap")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("New file…");
    await fill("Project-relative path", "rtl/extra.v", dialog()!);
    await click("Create", dialog()!);
    expect(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).toHaveLength(1);
    expect(dialog()?.textContent).toContain("rtl/counter.v has unsaved changes");
    await click("Cancel");
    expect(editor()!.value).toBe(edit);
  });

  it("keeps the folder when one types the name of a new file, and says why a name cannot be used", async () => {
    const list = h.impl.listFiles!;
    h.impl.listFiles = async (root: string) => [{ path: "rtl", kind: "directory" }, ...await list(root) as object[]]; // the service names the folders too
    await start();
    await act(async () => { document.querySelector('[title="rtl/counter.v"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("Rename / move…");
    const field = dialog()!.querySelector("input")!;
    expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe("counter");
    await fill("New project-relative path", "rtl/con.v", dialog()!);
    await click("Rename", dialog()!);
    expect(dialog()?.textContent).toContain("Windows keeps the name con for itself.");
    expect(h.calls.fileOperation).toBeUndefined();
    await click("Cancel");
    await act(async () => { document.querySelector('[title="rtl"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("New file…");
    const place = dialog()!.querySelector("input")!;
    expect([place.value, place.selectionStart, place.selectionEnd]).toEqual(["rtl/", 4, 4]);
  });

  it("says that the open file was deleted outside, and saves it again or closes it", async () => {
    await start();
    const path = `${A.root}/rtl/counter.v`, text = disk[path]!, list = h.impl.listFiles!;
    const strip = () => document.querySelector(".file-gone");
    const away = async () => { delete disk[path]; h.impl.listFiles = async () => []; await act(async () => { window.dispatchEvent(new Event("focus")); }); await act(async () => { await new Promise(resolve => setTimeout(resolve, GONE_MS + 200)); }); };
    // A program that saves by deleting and writing anew: the file is back before anyone could read a warning.
    h.impl.listFiles = async () => []; await act(async () => { window.dispatchEvent(new Event("focus")); }); await act(async () => { await new Promise(resolve => setTimeout(resolve, GONE_MS + 200)); });
    expect(strip()).toBeNull(); // it can still be read
    h.impl.listFiles = list; await act(async () => { window.dispatchEvent(new Event("focus")); }); await settle();
    await away();
    expect(strip()!.textContent).toContain("rtl/counter.v was deleted or moved outside");
    expect(editor()!.value).toBe(text);
    h.impl.writeFile = async (root: string, name: string, content: string) => { disk[`${root}/${name}`] = content; h.impl.listFiles = list; };
    await click("Save it again"); await settle();
    expect(h.calls.writeFile!.at(-1)!.slice(0, 4)).toEqual([A.root, "rtl/counter.v", text, undefined]); // no text is expected on the disk
    expect(disk[path]).toBe(text); expect(strip()).toBeNull();
    await away();
    await click("Close it"); await settle();
    expect(strip()).toBeNull(); expect(document.querySelector('[data-testid="editor"]') === null || editor()?.value !== text).toBe(true);
    expect(disk[path]).toBeUndefined();
  });

  it("adds a new file with the Explorer's plus button: ending, folder, first lines and the project's list", async () => {
    h.impl.fileOperation = async (_descriptor: string, _action: string, path: string) => { disk[`${A.root}/${path}`] = ""; return { path }; };
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    await start();
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Add files"]')!.click(); });
    expect(dialog()?.textContent).toContain("SystemVerilog design");
    await click("Add file", dialog()!);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("Type a name");
    await fill("File name", "adder", dialog()!);
    expect(dialog()?.textContent).toContain("Makes rtl/adder.sv");
    await click("Add file", dialog()!);
    expect(dialog()).toBeNull();
    expect(h.calls.fileOperation).toEqual([[A.descriptorPath, "create_file", "rtl/adder.sv"]]);
    expect(writes()).toEqual([expect.objectContaining({ path: "rtl/adder.sv", content: expect.stringContaining("module adder") })]);
    expect((h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"]).design!.sources).toEqual(["rtl/counter.v", "rtl/adder.sv"]);
  });

  it("says which module is the top now when an added file brings another one", async () => {
    h.impl.fileOperation = async (_descriptor: string, _action: string, path: string) => { disk[`${A.root}/${path}`] = ""; return { path }; };
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    await start();
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Add files"]')!.click(); });
    const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    const text = new TextEncoder().encode("module chip(input clk);\n  counter u(.clk(clk));\nendmodule\n"), chip = Object.assign(new File([text], "chip.v"), { arrayBuffer: async () => text.buffer });
    Object.defineProperty(input, "files", { value: [chip], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); }); await settle();
    await click("Add file", dialog()!); await settle(30);
    expect((h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"]).design!.top).toBe("chip");
    expect(toast()).toContain("The top module is chip now, not counter.");
  });

  it("makes a new test from the pins of the circuit, and says that Simulate runs it as well", async () => {
    // A project file of its own: a test before this one can have asked for the modules of the other without an answer, and that question still waits.
    const own = { ...A, descriptorPath: `${A.root}/pins.sbproj` };
    h.impl.openProject = async () => own;
    h.impl.fileOperation = async (_descriptor: string, _action: string, path: string) => { disk[`${A.root}/${path}`] = ""; return { path }; };
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    h.impl.projectModules = async () => ({ complete: true, included: [], modules: [{ name: "counter", file: "rtl/counter.v", ports: 3, used: false, test: false }] });
    const asked: unknown[] = [], text = "`timescale 1ns/1ps\nmodule counter_test;\n  counter dut();\nendmodule\n";
    vi.stubGlobal("fetch", (url: string, request?: RequestInit) => String(url).endsWith("/projects/new-test")
      ? (asked.push(JSON.parse(String(request!.body))), Promise.resolve(new Response(JSON.stringify({ text, module: "counter", from: "pins", unread: null }), { status: 200 }))) : new Promise(() => undefined));
    await start();
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Add files"]')!.click(); });
    await act(async () => { [...dialog()!.querySelectorAll("label")].find(item => item.textContent!.startsWith("Testbench"))!.querySelector("input")!.click(); }); await settle();
    await fill("File name", "counter_test", dialog()!);
    await click("Add file", dialog()!); await settle(30);
    expect(asked).toEqual([{ descriptorPath: own.descriptorPath, module: "counter", test: "counter_test" }]);
    const kept = h.calls.saveSettings![0]![1] as ProjectInfo["descriptor"], file = kept.design!.testbenches[0]!;
    expect([kept.simulation!.top, kept.simulation!.moreTests, disk[`${A.root}/${file}`]]).toEqual(["counter_tb", [{ name: "counter_test", top: "counter_test", files: [file] }], text]);
    expect(toast()).toContain(`Added ${file} and listed in the project settings. Simulate runs counter_test as a test of its own.`);
  });

  it("says before a new test that the pins of an open file with unsaved text are not known, and saves it", async () => {
    h.impl.openProject = async () => ({ ...A, descriptorPath: `${A.root}/unsaved.sbproj` });
    h.impl.projectModules = async () => ({ complete: true, included: [], modules: [{ name: "counter", file: "rtl/counter.v", ports: 3, used: false, test: false }] });
    await start(); await explorer("rtl/counter.v");
    const add = async () => {
      await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Add files"]')!.click(); });
      await act(async () => { [...dialog()!.querySelectorAll("label")].find(item => item.textContent!.startsWith("Testbench"))!.querySelector("input")!.click(); }); await settle();
    };
    await add();
    expect(dialog()!.textContent).not.toContain("is not saved");
    await click("Cancel", dialog()!);
    await type(`${editor()!.value}// one more pin\n`); await add();
    expect(dialog()!.textContent).toContain("rtl/counter.v is not saved, and the pins come from the saved file.");
    await click("Save counter.v", dialog()!); await settle(30);
    expect(disk[`${A.root}/rtl/counter.v`]).toContain("// one more pin");
    expect(dialog()!.textContent).not.toContain("is not saved");
  });

  it("the design is not called connected while a module above the top is left out", async () => {
    const answer = { top: "counter", view: "synthesis", tree: null, modules: 2, instances: 1, unused: ["chip"], above: ["chip"], issues: [], warnings: [], problems: [{ severity: "warning", message: "The top module is counter, but chip uses it.", useTop: { at: "design.top", names: ["chip"] } }] };
    h.impl.designHierarchy = async () => answer;
    await start(); await settle(30);
    const mark = () => document.querySelector<HTMLElement>(".status-design")!;
    expect(mark().textContent).not.toContain("connected");
    expect(mark().title).toContain("The top module is counter, but chip uses it.");
    h.impl.designHierarchy = async () => ({ ...answer, unused: [], above: [], problems: [] });
    await openOther(); await settle(30);
    expect(mark().textContent).toContain("Design connected");
  });

  it("simulates the circuit in front when the project has no simulation yet, and says what is missing for another file", async () => {
    h.impl.openProject = async () => ({ ...A, descriptor: { schemaVersion: 1, name: "alpha" } });
    h.impl.projectFiles = async () => ({ files: ["schematic/filter.sch", "notes.md"] });
    h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    h.impl.startSpiceSimulation = async () => job("spice-1", { kind: "analog_simulation", status: "running" });
    disk[`${A.root}/schematic/filter.sch`] = "v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\n"; disk[`${A.root}/notes.md`] = "# x\n";
    await start();
    // The stage at the top has the same word; this is the button above the file.
    const simulate = async () => { const above = [...document.querySelectorAll("button")].filter(item => item.textContent!.trim() === "Simulate").at(-1)!; await act(async () => above.click()); await settle(30); };
    await explorer("notes.md");
    await simulate();
    expect(document.body.textContent).toContain("This project has no test to simulate yet. Press + in the Explorer and choose Testbench.");
    expect(h.calls.saveSettings ?? []).toEqual([]);
    await explorer("schematic/filter.sch");
    await simulate();
    expect((h.calls.saveSettings!.at(-1)![1] as ProjectInfo["descriptor"]).analog).toMatchObject({ engine: "ngspice", schematic: "schematic/filter.sch" });
    expect(h.calls.startSpiceSimulation).toHaveLength(1);
    expect(h.calls.startSimulation ?? []).toEqual([]);
  });

  it("sends a chosen file that is no text as it is, lists it nowhere and shows it", async () => {
    h.impl.uploadFile = async (_descriptor: string, path: string) => { disk[`${A.root}/${path}`] = ""; };
    await start();
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Add files"]')!.click(); });
    const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!, rom = new File([new Uint8Array([0, 6, 0, 2])], "rom.bin");
    Object.defineProperty(input, "files", { value: [rom], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); }); await settle();
    await click("Add file", dialog()!); await settle();
    expect(dialog()).toBeNull();
    expect(h.calls.uploadFile).toEqual([[A.descriptorPath, "rom.bin", rom, false]]);
    expect(h.calls.fileOperation).toBeUndefined(); expect(h.calls.saveSettings).toBeUndefined(); expect(writes()).toEqual([]);
    expect(document.body.textContent).toContain("rom.bin is a binary file");
  });

  it("shows the file from before when the open one goes to the trash, and no file when there was none", async () => {
    h.impl.fileOperation = async () => ({ trashed: ".wafersmith/trash/x" });
    await start();
    const first = editor()!.dataset.path!, second = first.endsWith("counter.v") ? "constraints/counter.sdc" : "rtl/counter.v";
    await explorer(second);
    expect(editor()!.dataset.path).toContain(second);
    await trashFromTree(second);
    await click("Move to trash", dialog()!); await settle(30);
    expect(editor()!.dataset.path).toBe(first);
    await trashFromTree(first);
    await click("Move to trash", dialog()!); await settle(30);
    expect(editor()?.dataset.path ?? null).not.toBe(first);
  });

  describe("while a file is on its way to the trash", () => {
    const path = "constraints/counter.sdc";
    /** The open file goes to the trash; the answer of the service comes when the returned function is called. */
    const leaving = async () => {
      h.impl.fileOperation = async (_descriptor: string, _action: string, gone: string) => { delete disk[`${A.root}/${gone}`]; return { trashed: ".wafersmith/trash/x" }; };
      await start();
      await command("open.file", { file: path, line: 1 });
      await trashFromTree(path);
      const finish = hold("fileOperation");
      await click("Move to trash", dialog()!);
      return async () => { await finish(); await settle(30); };
    };

    it("another file that is opened meanwhile stays, with what is typed in it", async () => {
      const finish = await leaving();
      await command("open.file", { file: "alpha.sbproj", line: 1 });
      await type('{"name":"typed"}\n');
      await finish();
      expect([editor()?.dataset.path, editor()?.value]).toEqual(["alpha.sbproj", '{"name":"typed"}\n']);
      expect(unsavedText()).not.toBeNull();
      expect(dialog()).toBeNull();
      expect(toast()).toContain(`Moved ${path} to the project trash.`);
    });

    it("what is typed in the file itself meanwhile stays on the screen, and that is said", async () => {
      const finish = await leaving();
      await type("# an hour of work\n");
      await finish();
      expect([editor()?.dataset.path, editor()?.value]).toEqual([path, "# an hour of work\n"]);
      expect(toast()).toContain(`Moved ${path} to the project trash. What you typed in ${path} meanwhile is still on the screen, and it is not saved.`);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, GONE_MS + 300)); });
      expect(document.querySelector(".file-gone span")?.textContent).toBe(`${path} is in the project trash. What you typed here since is not saved.`);
    });
  });

  it("keeps the project on the screen when its only open file goes to the trash", async () => {
    h.impl.fileOperation = async (_descriptor: string, _action: string, path: string) => { delete disk[`${A.root}/${path}`]; return { trashed: ".wafersmith/trash/x" }; };
    await start();
    const only = editor()!.dataset.path!, startPage = () => document.querySelector(".welcome-copy");
    await trashFromTree(only);
    await click("Move to trash", dialog()!); await settle(30);
    expect([editor(), startPage(), document.title]).toEqual([null, null, "alpha - NanoMuck"]);
    expect(document.querySelector('[data-testid="overview"]')).not.toBeNull();
    expect(document.querySelector('[data-tile="design"]')).toBeNull(); // the middle says itself that no file is open
    expect(h.mounts).toHaveLength(1); // the same workspace, not a new one
    await command("tools.diagnostics");
    expect(document.querySelector('[data-tile="setup"]')).not.toBeNull(); // a panel of the workspace, not a sheet over the start page
    await explorer("constraints/counter.sdc");
    expect(editor()!.value).toBe("# alpha clock\n");
  });

  it("keeps the project on the screen when its last tab is closed", async () => {
    await start();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close tab design"]')!.click()); await settle();
    expect([editor(), document.querySelector(".welcome-copy"), document.title]).toEqual([null, null, "alpha - NanoMuck"]);
    expect(document.querySelector('[data-testid="overview"]')).not.toBeNull();
    await explorer("rtl/counter.v");
    expect(editor()!.dataset.path).toBe("rtl/counter.v"); // the same file comes back with one click
  });

  it("keeps the project on the screen when the open file is gone and closed", async () => {
    await start();
    delete disk[`${A.root}/rtl/counter.v`]; const list = h.impl.listFiles!; h.impl.listFiles = async () => [];
    await act(async () => { window.dispatchEvent(new Event("focus")); }); await act(async () => { await new Promise(resolve => setTimeout(resolve, GONE_MS + 200)); });
    h.impl.listFiles = list;
    await click("Close it"); await settle();
    expect([editor(), document.querySelector(".welcome-copy")]).toEqual([null, null]);
    expect(document.querySelector('[data-testid="overview"]')).not.toBeNull();
  });

  it("moves a file to the trash only after the in-app answer", async () => {
    h.impl.fileOperation = async () => ({ trashed: ".wafersmith/trash/counter.sdc" });
    await start();
    await trashFromTree("constraints/counter.sdc");
    expect(dialog()?.textContent).toContain("Move constraints/counter.sdc to the project trash?");
    expect(trashed()).toEqual([]);
    await click("Cancel");
    expect(trashed()).toEqual([]);

    await trashFromTree("constraints/counter.sdc");
    await click("Move to trash", dialog()!);
    expect(trashed()).toEqual([[A.descriptorPath, "trash", "constraints/counter.sdc"]]);
    expect(dialog()).toBeNull();
  });

  it("does not auto save text the person chose to discard while the next file is still being read", async () => {
    savePreferences({ ...loadPreferences(), autoSave: "afterDelay", autoSaveDelayMs: 300 });
    await start();
    const finish = hold("readFile", (_root, path) => path === "constraints/counter.sdc");
    await type(edit);
    await explorer("constraints/counter.sdc");
    await click("Discard changes");
    await settle(100);
    expect(writes()).toEqual([]);
    await finish();
    expect(editor()!.value).toBe("# alpha clock\n");
    expect(writes()).toEqual([]);
  });

  it("auto saves again once something is typed after a discard that could not go on", async () => {
    asic();
    savePreferences({ ...loadPreferences(), autoSave: "afterDelay", autoSaveDelayMs: 300 });
    h.impl.latestSynthesis = async () => null;
    await start();
    await type(edit);
    await command("view.gates");
    await click("Discard changes");
    await settle(100);
    expect(editor()!.value).toBe(edit);
    expect(writes()).toEqual([]);
    await type("// typed afterwards\n");
    await settle(100);
    expect(writes()).toEqual([{ where: A.root, path: "rtl/counter.v", content: "// typed afterwards\n" }]);
  });

  it("keeps what is typed into the project file while the timing constraints are being made", async () => {
    asic();
    h.impl.createSdcTemplate = async () => ({ project: A, path: "constraints/counter.sdc", ports: 2 });
    await start();
    await explorer("alpha.sbproj");
    const finish = hold("createSdcTemplate");
    await command("tools.sdc");
    await type("{ typed meanwhile\n");
    await finish();
    expect(editor()!.value).toBe("{ typed meanwhile\n");
    expect(writes()).toEqual([]);
  });

  it("makes no constraints for a wafer.space project: its frame brings those of the whole chip", async () => {
    asic();
    let made = 0;
    h.impl.createSdcTemplate = async () => { made++; return { project: A, path: "constraints/counter.sdc", ports: 2 }; };
    A.descriptor = { ...A.descriptor, target: { profile: "wafer-space-gf180-run3" } } as typeof A.descriptor;
    await start();
    await command("tools.sdc");
    expect(made).toBe(0);
  });

  it("offers after Reset to close the panels that the stage does not need, and closes nothing by itself", async () => {
    const done: string[] = []; let others = 7;
    h.handle = { reset: () => done.push("reset"), others: () => others, closeOthers: () => { done.push("close"); const closed = others; others = 0; return closed; } };
    try {
      await start();
      await command("layout.reset");
      expect(done).toEqual(["reset"]);
      expect(document.body.textContent).toContain("Layout reset. 7 more panels are open.");
      await click("Close them");
      expect(done).toEqual(["reset", "close"]);
      await command("layout.reset");
      expect(document.body.textContent).not.toContain("Layout reset.");
      await command("panel.close-others");
      expect(toast()).toContain("There is no other panel to close.");
    } finally { h.handle = null; }
  });

  it("saves the clock into the project file as it was last saved here, and reads a file that changed elsewhere again", async () => {
    asic();
    const opened = { ...A.descriptor, target: undefined, asic: { ...(A.descriptor as unknown as { asic: object }).asic, clock: { port: "clk", periodNs: 10 } } };
    A.descriptor = opened;
    await start();
    await explorer("alpha.sbproj");
    const mine = { ...opened, asic: { ...opened.asic, overrides: { FP_CORE_UTIL: 33 } } };
    await type(`${JSON.stringify(mine)}\n`);
    await key({ key: "s", code: "KeyS", ctrlKey: true });
    h.impl.saveSettings = async (held: typeof A, descriptor: typeof A["descriptor"]) => ({ ...held, descriptor });
    await command("view.flow");
    await click("Apply constraints");
    expect(h.calls.saveSettings!.at(-1)).toEqual([{ ...A, descriptor: mine }, mine]);
    expect(writes()).toHaveLength(1); // the person's own save: no form writes the file by itself
    expect(toast()).toContain("Automatic floorplan sizing enabled.");
    expect(JSON.parse(editor()!.value)).toEqual(mine);

    h.impl.saveSettings = async () => { throw new Error("Project settings changed on disk. Reload before applying."); };
    const theirs = { ...mine, name: "written elsewhere" };
    h.impl.openProject = async () => ({ ...A, descriptor: theirs });
    await click("Apply constraints");
    expect(toast()).toContain("your change was not saved");
    expect(JSON.parse(editor()!.value)).toEqual(theirs);
    h.impl.saveSettings = async (held: typeof A, descriptor: typeof A["descriptor"]) => ({ ...held, descriptor });
    await click("Apply constraints");
    expect(h.calls.saveSettings!.at(-1)).toEqual([{ ...A, descriptor: theirs }, theirs]);
  });

  it("does not apply physical constraints over unsaved text in the project file", async () => {
    asic();
    (A.descriptor as unknown as { asic: Record<string, unknown> }).asic.clock = { port: "clk", periodNs: 10 };
    await start();
    await explorer("alpha.sbproj");
    await type("{ unsaved descriptor\n");
    await command("view.flow");
    await click("Apply constraints");
    expect(editor()!.value).toBe("{ unsaved descriptor\n");
    expect(writes()).toEqual([]);
    expect(toast()).toContain("Save the project descriptor");
  });

  it("does not trash a folder that holds the unsaved open file", async () => {
    const list = h.impl.listFiles!;
    h.impl.listFiles = async (root: string) => [{ path: "rtl", kind: "directory", size: 0 }, ...await list(root)];
    h.impl.fileOperation = async () => ({ trashed: ".wafersmith/trash/rtl" });
    await start();
    await type(edit);
    await trashFromTree("rtl");
    expect(dialog()!.textContent).toContain("rtl/counter.v has text that is not saved.");
    await click("Cancel", dialog()!);
    expect(trashed()).toEqual([]);
    expect(editor()!.value).toBe(edit);
  });

  const renameFolder = async (from: string, to: string) => {
    await act(async () => { row(from).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("Rename / move…");
    await fill("New project-relative path", to, dialog()!);
    await click("Rename", dialog()!);
  };
  const withFolder = () => {
    const list = h.impl.listFiles!;
    h.impl.listFiles = async (root: string) => [{ path: "rtl", kind: "directory", size: 0 }, ...await list(root)];
    h.impl.fileOperation = async () => { disk[`${A.root}/hdl/counter.v`] = disk[`${A.root}/rtl/counter.v`]!; delete disk[`${A.root}/rtl/counter.v`]; return { path: "hdl" }; };
  };

  it("does not rename a folder that holds the unsaved open file", async () => {
    withFolder();
    await start();
    await type(edit);
    await renameFolder("rtl", "hdl");
    await click("Cancel", [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].at(-1)!);
    expect(h.calls.fileOperation).toBeUndefined();
    expect(editor()!.value).toBe(edit);
    expect(dialog()?.textContent).toContain("Nothing was renamed.");
  });

  it("follows the open file when its folder is renamed, so Save does not recreate the old one", async () => {
    withFolder();
    await start();
    await renameFolder("rtl", "hdl");
    expect(editor()!.dataset.path).toContain("hdl/counter.v");
    await type(edit);
    await key({ key: "s", ctrlKey: true });
    expect(writes()).toEqual([{ where: A.root, path: "hdl/counter.v", content: edit }]);
  });

  it("does not say the last project could not be reopened when only its tool check failed", async () => {
    h.impl.verilatorStatus = async () => { throw new Error("the runtime did not answer"); };
    await start();
    expect(editor()!.value).toBe("// alpha counter\n");
    expect(toast()).toContain("alpha is open, but its tools could not be checked: the runtime did not answer");
    expect(toast()).not.toContain("Could not reopen");
  });

  it("offers Undo after a file went to the trash, and lists what earlier sessions moved there", async () => {
    const places: string[] = [];
    h.impl.fileOperation = async (_project: string, action: string, path: string) => { places.push(`${action} ${path}`); return action === "trash" ? { trashed: ".wafersmith/trash/1/constraints/counter.sdc" } : { path: "constraints/counter.sdc" }; };
    h.impl.listTrash = async () => ({ items: [{ trashed: ".wafersmith/trash/0/rtl/old.v", original: "rtl/old.v", when: "2026-12-20T10:00:00Z", kind: "file", files: 1 }], more: 0 });
    await start();
    await trashFromTree("constraints/counter.sdc");
    await click("Move to trash", dialog()!);
    expect(toast()).toContain("Moved constraints/counter.sdc to the project trash.");
    await click("Undo");
    expect(places).toEqual(["trash constraints/counter.sdc", "restore .wafersmith/trash/1/constraints/counter.sdc"]);
    expect(toast()).toContain("Restored constraints/counter.sdc");
    await act(async () => { row("constraints/counter.sdc").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    await click("Project trash…");
    expect(dialog()!.textContent).toContain("rtl/old.v");
    await click("Bring back", dialog()!);
    expect(places.at(-1)).toBe("restore .wafersmith/trash/0/rtl/old.v");
    expect(dialog()).not.toBeNull(); // more than one file can be missed
  });

  describe("a file that the project settings name", () => {
    const source = [{ place: "design.sources[]", why: "design source", path: "rtl/counter.v", required: false }];
    const without = { ...A.descriptor, design: { ...A.descriptor.design, sources: [] as string[] } };
    const named = { ...A.descriptor, design: { ...A.descriptor.design, sources: ["rtl/counter.v"] } };
    const rename = async (path: string) => { await act(async () => { row(path).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); }); await click("Rename / move…"); };
    const box = () => dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    beforeEach(() => {
      h.impl.fileUses = async () => source;
      h.impl.openProject = async () => ({ ...A, descriptor: named });
      h.impl.fileOperation = async (_project: string, action: string, _path: string, next?: string, settings?: boolean) => action === "trash" ? { trashed: ".wafersmith/trash/1/rtl/counter.v", ...(settings ? { project: { ...A, descriptor: without }, left: [] } : {}) }
        : { path: next ?? "rtl/counter.v", ...(settings ? { project: { ...A, descriptor: { ...named, design: { ...named.design, sources: [next!] } } } } : {}) };
      h.impl.saveSettings = async (project: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...project, descriptor });
    });

    it("is renamed there too, unless the person unticks it", async () => {
      await start();
      await rename("rtl/counter.v");
      expect(dialog()!.textContent).toContain("It is a part of the design.");
      expect(box().checked).toBe(true);
      await fill("New project-relative path", "rtl/first.v", dialog()!);
      disk[`${A.root}/rtl/first.v`] = "// moved\n";
      await click("Rename", dialog()!);
      expect(h.calls.fileOperation!.at(-1)).toEqual([A.descriptorPath, "rename", "rtl/counter.v", "rtl/first.v", true]);
      expect(toast()).toContain("rtl/counter.v is now rtl/first.v, in the project settings too.");
      await rename("rtl/first.v");
      await act(async () => box().click());
      await fill("New project-relative path", "rtl/second.v", dialog()!);
      disk[`${A.root}/rtl/second.v`] = "// moved\n";
      await click("Rename", dialog()!);
      expect(h.calls.fileOperation!.at(-1)).toEqual([A.descriptorPath, "rename", "rtl/first.v", "rtl/second.v"]);
    });

    it("is asked about even when the question is switched off, and Undo brings the settings back with it", async () => {
      savePreferences({ ...loadPreferences(), confirmTrash: false });
      await start();
      await trashFromTree("rtl/counter.v");
      expect(trashed()).toEqual([]);
      expect(dialog()!.textContent).toContain("The project uses this file.It is a part of the design.");
      await click("Move to trash", dialog()!);
      expect(trashed()).toEqual([[A.descriptorPath, "trash", "rtl/counter.v", undefined, true]]);
      expect(toast()).toContain("The project settings no longer name it.");
      await click("Undo");
      expect((h.calls.saveSettings!.at(-1) as [ProjectInfo, ProjectInfo["descriptor"]])[1]).toEqual(named);
      expect(toast()).toContain("Restored rtl/counter.v. The project settings name it again.");
    });

    it("leaves the settings as they are when the box is not ticked, and says what cannot stay empty", async () => {
      await start();
      await trashFromTree("rtl/counter.v");
      await act(async () => box().click());
      await click("Move to trash", dialog()!);
      expect(trashed()).toEqual([[A.descriptorPath, "trash", "rtl/counter.v"]]);
      await click("Undo");
      expect(h.calls.saveSettings).toBeUndefined();
      h.impl.fileUses = async () => [{ ...source[0]!, place: "layout.source", required: true }];
      await trashFromTree("rtl/counter.v");
      expect(dialog()!.textContent).toContain("One place in the project settings cannot stay empty");
      expect(box()).toBeNull();
    });

    it("can still go to the trash when nobody can say whether it is used", async () => {
      savePreferences({ ...loadPreferences(), confirmTrash: false });
      h.impl.fileUses = async () => { throw new Error("no answer"); };
      await start();
      await trashFromTree("constraints/counter.sdc");
      expect(dialog()!.textContent).toContain("It could not be checked whether the project uses this file.");
      await click("Move to trash", dialog()!);
      expect(trashed()).toHaveLength(1);
    });

    it("waits for the unsaved text of the project file", async () => {
      await start();
      await explorer(`${A.descriptor.name}.sbproj`);
      await type(edit);
      await trashFromTree("rtl/counter.v");
      await click("Move to trash", dialog()!);
      expect(trashed()).toEqual([]);
      expect(toast()).toContain("The project file has unsaved text. Save it first, then move the file to the trash.");
    });
  });

  it("shows a file that a script in the terminal made, and says when the folder cannot be read", async () => {
    await start();
    const look = async () => act(async () => { row("rtl/counter.v").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    disk[`${A.root}/rtl/made.v`] = "// by a script\n";
    await look();
    await click("Refresh the file list");
    expect(row("rtl/made.v")).toBeTruthy();
    h.impl.listFiles = async () => { throw new Error("gone"); };
    await command("file.refresh");
    expect(document.querySelector(".file-tree-problem")).toBeNull(); // one failed look can be chance
    await command("file.refresh");
    expect(document.querySelector(".file-tree-problem")!.textContent).toContain("This list may be old.");
    expect(row("rtl/made.v")).toBeTruthy();
  });

  it("does not offer another project's file as the last trashed one", async () => {
    h.impl.fileOperation = async () => ({ trashed: ".wafersmith/trash/1/counter.sdc" });
    await start();
    await trashFromTree("constraints/counter.sdc");
    await click("Move to trash", dialog()!);
    await openOther();
    await command("file.restore");
    expect(toast()).toContain("Nothing was moved to the trash in this session. Project trash… lists older files.");
    expect(h.calls.fileOperation).toHaveLength(1);
  });

  it("trashes at once when the person turned the question off", async () => {
    savePreferences({ ...loadPreferences(), confirmTrash: false });
    h.impl.fileOperation = async () => ({ trashed: ".wafersmith/trash/counter.sdc" });
    await start();
    await trashFromTree("constraints/counter.sdc");
    expect(dialog()).toBeNull();
    expect(trashed()).toHaveLength(1);
  });
});

describe("a reopened earlier-run tab", () => {
  const view = "earlier-0123456789ab-sim-3";
  const path = ".wafersmith/runs/sim-3/wave.vcd";
  const saved = `nanomuck.workspace.${A.descriptorPath}.outputs`;
  const earlier = { id: view, runId: "sim-3", projectRoot: A.root, recordedIn: "D:/old/alpha", sameFolder: false, kind: "simulation", runName: "Earlier run",
    projectName: "alpha", createdAt: null, startedAt: null, completedAt: null, recordedStatus: "succeeded", recordedAccepted: false, error: null,
    artifacts: [{ name: "wave.vcd", path, mediaType: "application/vnd.vcd" }], filesNotShown: 0 };

  it("comes back from the folder's earlier runs, and no job is asked for its view id", async () => {
    h.impl.earlierRuns = async () => ({ runs: [earlier], notShown: 0 });
    localStorage.setItem(saved, JSON.stringify([{ job: view, path }]));
    await start();
    expect(document.querySelector('[data-testid="output"]')?.getAttribute("data-path")).toBe(path);
    expect((h.calls.getJob ?? []).filter(([id]) => id === view)).toEqual([]);
    expect(JSON.parse(localStorage.getItem(saved)!)).toEqual([{ job: view, path }]);
  });

  it("is dropped without a job request when its run is no longer there", async () => {
    localStorage.setItem(saved, JSON.stringify([{ job: view, path }]));
    await start();
    expect(document.querySelector('[data-testid="output"]')).toBeNull();
    expect((h.calls.getJob ?? []).filter(([id]) => id === view)).toEqual([]);
    expect(editor()!.value).toBe("// alpha counter\n");
  });
});

describe("a key that arrives after another file was read, before React would render by itself", () => {
  /** The next read of `file` is followed by one keystroke a few microtasks later: the app has the text by then. */
  const keyBehindRead = (folder: string, file: string) => {
    const read = h.impl.readFile!;
    h.impl.readFile = (where: string, path: string) => where !== folder || path !== file ? read(where, path) : { then: (done: Call, fail: Call) => read(where, path).then((text: string) => {
      done(text);
      let later = Promise.resolve();
      for (let turn = 0; turn < 12; turn++) later = later.then();
      void later.then(() => {
        const area = editor()!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, `${area.value}~`);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }, fail) };
  };
  const SDC = "constraints/counter.sdc";
  const asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd" };
  const withAsic = () => { h.impl.openProject = async () => project("alpha", { asic }); h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "" }); };

  it.each([
    ["a source link", () => undefined, () => command("open.file", { file: SDC, line: 1 })],
    ["Explorer", () => undefined, async () => { await act(async () => document.querySelector<HTMLButtonElement>(`.tree-row[title="${SDC}"]`)!.click()); await settle(); }],
    ["Latest gates", () => { withAsic(); h.impl.latestSynthesis = async () => ({ path: SDC }); }, () => command("view.gates")],
    ["the new timing constraints", () => { withAsic(); h.impl.createSdcTemplate = async () => ({ project: project("alpha", { asic }), path: SDC, ports: 2 }); }, () => command("tools.sdc")],
  ])("goes into the file that %s opens, never the old text under its name", async (_what, prepare, open) => {
    prepare();
    await start();
    keyBehindRead(A.root, SDC);
    await open();
    expect(editor()!.dataset.path).toBe(SDC);
    expect(editor()!.value).toBe("# alpha clock\n~");
    expect(writes()).toEqual([]);
  });

  it("goes into the project being opened, never the old project's text under its file", async () => {
    await start();
    keyBehindRead(B.root, "rtl/counter.v");
    await openOther();
    expect(editor()!.value).toBe("// beta counter\n~");
    expect(writes()).toEqual([]);
  });
});

describe("the question before a start, in the window", () => {
  const asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 }, dieArea: [0, 0, 60, 60] };
  const design = { top: "counter", sources: ["rtl/counter.v", "rtl/alu.v", "rtl/alu_new.v"], testbenches: [], includeDirs: [], defines: {} };
  let now: ReturnType<typeof project>;
  /** The question as the API client opens it, for the build that was just asked for. */
  const asked = async (point: Record<string, unknown>) => {
    now = project("alpha", { asic, design });
    h.impl.openProject = async () => now;
    h.impl.saveSettings = async (_owner: unknown, descriptor: Record<string, unknown>) => now = project("alpha", descriptor);
    const send = vi.fn(async () => new Response("{}"));
    h.impl.startAsicFlow = async (descriptorPath: string) => (await answerAfterQuestion("/api/v1/flows/asic", new Response(JSON.stringify({ detail: { code: "ask_before_start", points: [{ id: "x", message: "Look at this.", ...point }] } }), { status: 409 }),
      { method: "POST", body: JSON.stringify({ descriptorPath }) }, send, async () => [])).json();
    await start();
    await command("run.build");
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Build the chip?");
    return send;
  };
  const saved = () => (h.calls.saveSettings ?? []).map(call => call[1] as { design: typeof design; asic: typeof asic });
  const undo = async () => { await click("Undo", document.querySelector<HTMLElement>(".toast")!); await settle(); };

  it("Cancel starts nothing, says nothing, and the buttons are free again", async () => {
    const send = await asked({});
    await settle(120);
    expect(document.querySelector(".toast.busy"), "the window waits for the person, not for Linux").toBeNull();
    await click("Cancel", dialog()!);
    expect(dialog()).toBeNull(); expect(toast()).toBe(""); expect(send).not.toHaveBeenCalled();
    expect(button("Simulate")!.disabled).toBe(false);
  });

  it.each([
    ["the top", { useTop: { at: "design.top", names: ["board"] } }, "Use board as top", (next: any) => next.design.top, "board", "The design starts with board now."],
    ["the size", { useSize: [120, 100] }, "Use 120×100 µm", (next: any) => next.asic.dieArea, [0, 0, 120, 100], "The chip is 120 x 100 µm now."],
    ["the clock input", { clockPort: { port: "clk", inputs: ["clock"], used: true } }, "Use clock", (next: any) => next.asic.clock, { port: "clock", periodNs: 10 }, "The clock input is clock now."],
    ["one of two copies", { choose: { module: "alu", files: ["rtl/alu.v", "rtl/alu_new.v"], used: "rtl/alu.v", also: {} } }, "Use rtl/alu_new.v", (next: any) => next.design.sources, ["rtl/counter.v", "rtl/alu_new.v"], "The project uses rtl/alu_new.v for alu now."],
  ])("an offer changes %s with Undo and starts nothing by itself", async (_, offer, press, read, wanted, words) => {
    const send = await asked(offer);
    await click(press, dialog()!); await settle();
    expect(dialog()).toBeNull();
    expect(saved()).toHaveLength(1);
    expect(read(saved()[0])).toEqual(wanted);
    expect(toast()).toContain(words);
    expect(send).not.toHaveBeenCalled(); expect(h.calls.startAsicFlow).toHaveLength(1);
    await undo();
    expect(saved()).toHaveLength(2);
    expect(saved()[1]).toEqual({ ...project("alpha", { asic, design }).descriptor });
    expect(toast()).toContain("The project settings are as they were before.");
  });

  it("Undo leaves settings alone that were changed since", async () => {
    await asked({ useSize: [120, 100] });
    await click("Use 120×100 µm", dialog()!); await settle();
    const press = button("Undo", document.querySelector<HTMLElement>(".toast")!)!;
    await openOther(); // another project is on the screen
    await act(async () => press.click()); await settle();
    expect(saved()).toHaveLength(1);
  });

  it("a file that takes other modules with it is asked about first", async () => {
    await asked({ choose: { module: "alu", files: ["rtl/alu.v", "rtl/alu_new.v"], used: "rtl/alu.v", also: { "rtl/alu_new.v": ["adder"] } } });
    await click("Use rtl/alu.v", dialog()!); await settle();
    expect(dialog()!.textContent).toContain("rtl/alu_new.v also holds the module adder. The project does not use it any more then.");
    await click("Cancel", dialog()!);
    expect(saved()).toEqual([]);
  });

  it("the settings open where an offer cannot be carried out by itself", async () => {
    await asked({ choose: { module: "alu", files: ["rtl/alu.v", "blocks/alu.v"], used: "rtl/alu.v", also: {} } });
    await click("Use rtl/alu.v", dialog()!); await settle();
    expect(saved()).toEqual([]);
    expect(dialog()?.textContent ?? document.body.textContent).toContain("Project settings");
  });
});

describe("a timing file that is there already", () => {
  const path = "constraints/counter.sdc", asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd" };
  const answer = async (more: Record<string, unknown>, before: Record<string, unknown> = asic) => {
    h.impl.openProject = async () => project("alpha", { asic: before });
    h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "" });
    h.impl.saveSettings = async (_owner: unknown, descriptor: Record<string, unknown>) => project("alpha", descriptor);
    h.impl.createSdcTemplate = async (_path: string, replace?: boolean) => {
      if (more.inTheWay && !replace) throw new RequestError({ status: 409, code: null, message: String(more.inTheWay), body: { detail: { code: "timing_file_in_the_way", file: path, fits: null, message: more.inTheWay } } });
      return { project: project("alpha", { asic: { ...asic, sdc: path } }), path, ports: 2, ...more };
    };
    await start();
    await command("tools.sdc"); await settle();
  };
  const undo = async () => { await click("Undo", document.querySelector<HTMLElement>(".toast")!); await settle(); };

  it("one that fits is used, and Undo leaves the file where it is", async () => {
    const note = `${path} was there already and fits the ports of counter, so it is used as it is.`;
    await answer({ existing: true, trashed: null, note });
    expect(toast()).toContain(note);
    expect(toast()).not.toContain("Created");
    await undo();
    expect(h.calls.fileOperation ?? []).toEqual([]);
    expect((h.calls.saveSettings!.at(-1)![1] as { asic: object }).asic).not.toHaveProperty("sdc");
    expect(toast()).toContain(`The project does not use ${path} any more.`);
  });

  it("one that somebody wrote is asked about, and Cancel leaves it", async () => {
    await answer({ inTheWay: "constraints/counter.sdc is there and names other ports." });
    expect(dialog()!.textContent).toContain("constraints/counter.sdc is there and names other ports.");
    await click("Cancel", dialog()!);
    expect(h.calls.createSdcTemplate!.map(call => call[1] ?? false)).toEqual([false]);
    expect(toast()).toBe("");
  });

  it("a clock name that the design does not have is no dead end: it says so and leads to the choice", async () => {
    overview = { problems: [{ id: "c", source: "design", severity: "warning", action: "settings.asic", message: "The clock of the chip build is called clk, but counter has no pin with this name. Its inputs are clock and rst.", clockPort: { port: "clk", inputs: ["clock", "rst"], used: false } }] as never };
    h.impl.openProject = async () => project("alpha", { asic });
    h.impl.createSdcTemplate = async () => { throw new Error("Clock port clk is not a port of counter"); };
    await start(); await settle(30);
    await command("tools.sdc"); await settle();
    expect(toast()).toContain("The clock of the chip build is called clk, but counter has no pin with this name. Its inputs are clock and rst. No timing file was written.");
    await click("Open Problems", document.querySelector<HTMLElement>(".toast")!);
    expect(h.focus.at(-1)?.id).toBe("problems");
    expect([...document.querySelectorAll("button")].map(item => item.textContent)).toContain("Use clock");
  });

  it("written anew, Undo brings the old file and the old settings back", async () => {
    const old = ".wafersmith/trash/7/constraints/counter.sdc", mine = "# my own times\n", fresh = disk[`${A.root}/${path}`]!;
    await answer({ inTheWay: "It is there.", trashed: old, note: "The old file is in the trash of the project now." }, { ...asic, sdc: path });
    h.impl.fileOperation = async (_project: string, action: string) => {
      if (action === "trash") { delete disk[`${A.root}/${path}`]; return { trashed: ".wafersmith/trash/8/constraints/counter.sdc", path }; }
      disk[`${A.root}/${path}`] = mine; return { path };
    };
    await click("Write it anew", dialog()!); await settle();
    expect(h.calls.createSdcTemplate!.map(call => call[1] ?? false)).toEqual([false, true]);
    expect(toast()).toContain("The old file is in the trash of the project now.");
    expect(editor()!.value).toBe(fresh);
    await undo();
    expect(h.calls.fileOperation!.map(call => call.slice(1, 3))).toEqual([["trash", path], ["restore", old]]);
    expect(h.calls.saveSettings ?? []).toEqual([]); // the settings named this file before, too
    expect(toast()).toContain(`${path} is the old file again.`);
    expect(editor()!.value).toBe(mine);
  });

  it("a new file that was changed since stays, and the old one waits in the trash", async () => {
    await answer({ trashed: ".wafersmith/trash/7/constraints/counter.sdc" }, { ...asic, sdc: path });
    disk[`${A.root}/${path}`] = "# typed after it\n";
    await undo();
    expect(h.calls.fileOperation ?? []).toEqual([]);
    expect(toast()).toContain("was changed since. It stays, and the old file is in the project trash.");
  });
});

it("a build that has only just been asked for is found a moment later, and nothing is said to be wrong", async () => {
  h.impl.openProject = async () => project("alpha", { asic: { pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } } });
  h.impl.startAsicFlow = async () => { throw new RequestError({ message: "This chip is being built already.", status: 409, code: null, body: { detail: { code: "already_building", job: "asic-1", startedAt: null, status: "starting" } } }); };
  await start();
  await command("run.build");
  expect(dialog()!.textContent).toContain("The build has just started.");
  let looks = 0;
  h.impl.getJob = async (id: string) => { if (++looks < 3) throw new RequestError({ message: `No job ${id}`, status: 404, code: null, body: {} }); return job(id, { kind: "asic_flow", status: "running" }); };
  await click("Watch it", dialog()!);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 900)); }); await settle();
  expect(looks).toBeGreaterThanOrEqual(3);
  expect(toast()).toBe("");
});

it("an unsaved drawing is saved before the layout begins from it, and when it cannot be saved nothing starts", async () => {
  const path = "schematic/top.sch", drawn = (value: string) => `v {xschem version=3.4.6 file_version=1.2}\nG {}\nK {}\nV {}\nS {}\nE {}\nC {devices/res.sym} 0 0 0 0 {name=R1 value=${value}}\n`;
  disk[`${A.root}/${path}`] = drawn("1k");
  h.impl.openProject = async () => project("alpha", { simulation: undefined, analog: { engine: "ngspice", netlist: "analog/old.cir", analysis: { type: "transient", step: "1u", stop: "1m", signals: ["V(out)"] } },
    layout: { engine: "magic", source: "layout/top.mag", cell: "top", pdk: "gf180mcuD", reference: { spice: path, cell: "top" }, postLayout: { rcThresholdMilliohms: 0 } } });
  h.impl.canStartLayout = async () => ({ possible: true, reason: null });
  const onDisk: string[] = [];
  h.impl.startLayoutFromDrawing = async () => { onDisk.push(/value=(\S+)}/.exec(disk[`${A.root}/${path}`]!)![1]!); return { source: "layout/top.mag", placed: 1, missing: [], ideal: [], simulation: [], kept: [] }; };
  await start();
  await command("open.file", { file: path });
  if (!editor()) await click("Source");
  const starts = () => [...document.querySelectorAll("button")].filter(item => item.textContent === "Start the layout from the drawing");
  await command("tools.layout");
  expect(starts()).toHaveLength(2); // beside the analysis settings, and above the Layout view
  for (const [at, value] of ["7k", "9k"].entries()) {
    await type(drawn(value));
    await act(async () => starts()[at]!.click()); await settle();
    expect(onDisk.at(-1)).toBe(value);
  }
  h.impl.writeFile = async () => { throw new Error("The disk is full."); };
  await type(drawn("2k"));
  await act(async () => starts()[1]!.click()); await settle();
  expect(onDisk).toHaveLength(2);
  expect(document.querySelector(".workspace > .aw-actions .aw-bad")!.textContent).toBe("The layout was not started. The disk is full.");
});

describe("what the window says is still true", () => {
  const edit = "// unsaved\n", asic = { flow: "librelane", pdk: "sky130A", scl: "sky130_fd_sc_hd", clock: { port: "clk", periodNs: 10 } };
  const saves = () => { h.impl.settingsSchema = async () => projectSchema; h.impl.saveSettings = async (held: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...held, descriptor }); };
  const row = (path: string) => document.querySelector<HTMLButtonElement>(`.tree-row[data-path="${path}"]`)!;
  const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
  const menu = async (path: string, name: string) => { await act(async () => { row(path).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); }); await click(name); };
  const activity = (reasons: () => unknown[]) => vi.stubGlobal("fetch", async (url: string) => String(url).endsWith("/api/v1/activity") ? { ok: true, json: async () => ({ idle: !reasons().length, checkedAt: null, reasons: reasons() }) } : new Promise(() => undefined));
  afterEach(() => { delete (A.descriptor as Record<string, unknown>).asic; });

  it("a file that does not open is named, and the message goes when the settings were saved", async () => {
    saves(); await start();
    const read = h.impl.readFile!;
    h.impl.readFile = async (...args: any[]) => { if (args[1] === "constraints/counter.sdc") throw new Error("This file is not plain text in UTF-8, so the editor cannot show it."); return read(...args); };
    await act(async () => row("constraints/counter.sdc").click()); await settle();
    expect(toast()).toContain("constraints/counter.sdc did not open. This file is not plain text in UTF-8");
    await command("project.settings"); await settle(30); await wait(450);
    expect(toast()).toBe(""); // it does not lie on the fields of the dialog
    await click("Close dialog", dialog()!); await wait(450);
    expect(toast()).toContain("did not open");
    await command("project.settings"); await settle(30);
    await click("Validate & apply", dialog()!); await settle(30);
    await click("Close dialog", dialog()!); await wait(450);
    expect(toast()).toBe("");
  });
  it("a message is still there after a window that stays in the page was opened and closed", async () => {
    await start();
    const read = h.impl.readFile!;
    h.impl.readFile = async (...args: any[]) => { if (args[1] === "constraints/counter.sdc") throw new Error("The disk does not answer."); return read(...args); };
    await act(async () => row("constraints/counter.sdc").click()); await settle();
    await command("run.experiments"); await wait(450);
    expect(toast()).toBe("");
    await click("Close dialog", dialog()!); await wait(450);
    expect(dialog()!.closest("[hidden]")).not.toBeNull();
    expect(toast()).toContain("constraints/counter.sdc did not open. The disk does not answer.");
  });
  describe("the tools of a project with RTL and a drawing", () => {
    const layout = { engine: "magic", source: "layout/ring.mag", cell: "ring", pdk: "sky130A", reference: { library: "sky130_fd_sc_hd", cell: "ring" } };
    const postLayout = { bench: "layout/ring.spice", corner: "tt", rcThresholdMilliohms: 0, analysis: { step: "10p", stop: "10n", signals: ["v(out)"] } };
    const ready = (name: string) => async () => ({ name, available: true, detail: `${name} is ready`, version: "1" });
    const lost = async () => { throw new Error("Linux did not answer."); };
    const strip = (name: string) => { const found = button(name, document.querySelector('[data-tile="design"]')!) as HTMLButtonElement; return [found.disabled, found.title]; };
    const view = async (name: string) => { await click(name, document.querySelector('[aria-label="Design view"]')!); };
    const again = 'To ask again, press Find an action and choose "Ask the tools again".';
    const opened = async (answers: Record<string, () => Promise<unknown>>) => {
      saves(); h.impl.openProject = async () => project("alpha", { layout: { ...layout, postLayout } });
      Object.assign(h.impl, { layoutStatus: ready("magic") }, answers);
      overview = { results: [{ kind: "layout_verification", label: "Layout check (DRC, LVS)", state: "passed", detail: "", job: "lay-1", status: "succeeded" } as never] };
      jobs["lay-1"] = job("lay-1", { kind: "layout_verification", status: "succeeded", artifacts: [] });
      await start(); await settle(10);
    };
    const apply = async () => {
      await command("project.settings"); await settle(30);
      await click("Validate & apply", dialog()!); await settle(10);
      expect(h.calls.saveSettings).toHaveLength(1);
      await click("Close dialog", dialog()!);
    };
    /** The settings are saved while nothing is known about the simulations of the drawing; the tools then answer with `answers`. */
    const saved = async (answers: () => void) => {
      const never = () => new Promise(() => undefined);
      await opened({ postLayoutStatus: never, rcTransientStatus: never });
      answers(); await apply();
    };

    it("another view drops no answer about the simulations of the drawing", async () => {
      let release!: () => Promise<void>;
      await saved(() => { Object.assign(h.impl, { postLayoutStatus: ready("ngspice"), rcTransientStatus: ready("magic") }); release = hold("postLayoutStatus"); });
      await view("Layout");
      await release(); await settle(10);
      expect([strip("C transient"), strip("RC transient")]).toEqual([[false, "ngspice is ready"], [false, "magic is ready"]]);
    });
    it("a question without an answer is named at its button, and asking again helps", async () => {
      await saved(() => Object.assign(h.impl, { verilatorStatus: lost, postLayoutStatus: lost, rcTransientStatus: lost }));
      expect(toast()).toBe("");
      expect(strip("Simulate")).toEqual([false, "ready"]); // what was ready stays ready
      await view("Layout");
      expect(strip("C transient")).toEqual([true, `ngspice could not be checked: Linux did not answer. ${again}`]);
      expect(strip("RC transient")).toEqual([true, `Magic RC extraction could not be checked: Linux did not answer. ${again}`]);
      await view("RTL");
      expect(strip("Simulate")).toEqual([false, `Verilator could not be checked: Linux did not answer. ${again}`]);
      await command("panel.go.simulation");
      const output = document.querySelector<HTMLElement>('[data-tile="simulation"]')!;
      expect(output.querySelector(".tool-unasked")!.textContent).toBe("Verilator could not be checked: Linux did not answer. Ask again");
      Object.assign(h.impl, { verilatorStatus: ready("verilator"), postLayoutStatus: ready("ngspice"), rcTransientStatus: ready("magic") });
      await click("Ask again", output); await settle(10);
      expect(strip("Simulate")).toEqual([false, "verilator is ready"]);
      expect(output.querySelector(".tool-unasked")).toBeNull();
      await view("Layout");
      expect([strip("C transient"), strip("RC transient")]).toEqual([[false, "ngspice is ready"], [false, "magic is ready"]]);
    });
    it("a tool that was silent, so the service says, is asked again from Run output", async () => {
      await opened({ verilatorStatus: async () => ({ name: "verilator", available: false, version: null, state: "no_answer", detail: "Verilator gave no answer. Linux may be busy. Try again." }) });
      await command("panel.go.simulation");
      const output = document.querySelector<HTMLElement>('[data-tile="simulation"]')!, head = () => output.querySelector(".ro-tool")!.textContent;
      expect(head()).toBe("Verilator gave no answerLinux may be busy. Try again.Ask again");
      Object.assign(h.impl, { verilatorStatus: ready("verilator") });
      await click("Ask again", output); await settle(10);
      expect(head()).toContain("Verilator ready");
    });
    it("one tool that does not answer at the start does not keep the others from being asked", async () => {
      await opened({ verilatorStatus: lost, postLayoutStatus: ready("ngspice"), rcTransientStatus: ready("magic") });
      expect(toast()).toContain("alpha is open, but its tools could not be checked: Linux did not answer.");
      await view("Layout");
      expect([strip("C transient"), strip("RC transient")]).toEqual([[false, "ngspice is ready"], [false, "magic is ready"]]);
    });
    it("the tools of the chip build are named in their panel when they give no answer after the settings were saved", async () => {
      const build = { id: "librelane", name: "LibreLane", available: false, detail: "The build tools are not there." }, asked = () => (h.calls.flowStatus ?? []).length;
      saves(); h.impl.openProject = async () => project("alpha", { asic }); h.impl.flowStatus = async () => build;
      await start(); await command("panel.go.flow"); await settle(10);
      const panel = document.querySelector<HTMLElement>('[data-tile="flow"]')!;
      expect(panel.textContent).toContain("The build tools are not there."); expect(panel.querySelector(".tool-unasked")).toBeNull();
      h.impl.flowStatus = async () => { throw new Error("Linux did not answer."); };
      await apply();
      expect(panel.querySelector(".tool-unasked")!.textContent).toBe("LibreLane could not be checked: Linux did not answer. Ask again");
      expect(h.next!.notReady["run.build"]).toBeUndefined(); // nothing is known, so nothing is blocked
      const before = asked(); h.impl.flowStatus = async () => ({ ...build, available: true, detail: "ready" });
      await click("Ask again", panel); await settle(10);
      expect([asked(), panel.querySelector(".tool-unasked")]).toEqual([before + 1, null]);
    });
    it("a late answer of the opening changes nothing about a tool that was asked again since", async () => {
      const wait = (name: string) => { let first = true; return hold(name, () => { const was = first; first = false; return was; }); };
      /** Ready for the settings that were saved; what the opening asks afterwards is about the old ones. */
      const once = (name: string) => { let asked = 0; return async () => ({ name, available: ++asked === 1, detail: asked === 1 ? `${name} is ready` : "The old kit is not there.", version: "1" }); };
      h.impl.openProject = async () => project("alpha", { layout: { ...layout, postLayout }, asic });
      Object.assign(h.impl, { settingsSchema: async () => projectSchema, layoutStatus: ready("magic"), postLayoutStatus: once("ngspice"), rcTransientStatus: once("magic"),
        flowStatus: async (_flow: string, pdk: string) => ({ id: "librelane", name: "LibreLane", available: pdk === "gf180mcuD", detail: `${pdk} was asked` }),
        saveSettings: async (held: ProjectInfo, descriptor: ProjectInfo["descriptor"]) => ({ ...held, descriptor: { ...descriptor, asic: { ...descriptor.asic!, pdk: "gf180mcuD" } } }) });
      overview = { results: [{ kind: "layout_verification", label: "Layout check (DRC, LVS)", state: "passed", detail: "", job: "lay-1", status: "succeeded" } as never] };
      jobs["lay-1"] = job("lay-1", { kind: "layout_verification", status: "succeeded", artifacts: [] });
      const release = wait("verilatorStatus");
      await start(); await apply(); await settle(10);
      await view("Layout");
      const now = () => [strip("C transient"), strip("RC transient"), h.next!.notReady["run.build"]];
      const right = [[false, "ngspice is ready"], [false, "magic is ready"], undefined];
      expect(now()).toEqual(right);
      await release(); await settle(20);
      expect(h.calls.flowStatus!.map(call => call[1])).toEqual(["gf180mcuD", "sky130A"]);
      expect(now()).toEqual(right);
    });
    it("asking again keeps the keyboard at its place, also when there is no answer again", async () => {
      h.impl.openProject = async () => project("alpha", { asic }); h.impl.flowStatus = lost;
      await start(); await command("panel.go.flow"); await settle(10);
      const panel = document.querySelector<HTMLElement>('[data-tile="flow"]')!, line = () => panel.querySelector(".tool-unasked")?.textContent;
      const release = hold("flowStatus");
      button("Ask again", panel)!.focus();
      await click("Ask again", panel); await settle(10);
      expect(line()).toBe("Asking about LibreLane again. Ask again");
      expect([document.activeElement?.textContent, document.activeElement?.getAttribute("aria-disabled")]).toEqual(["Ask again", "true"]);
      const asked = h.calls.flowStatus!.length;
      await click("Ask again", panel); expect(h.calls.flowStatus).toHaveLength(asked); // one question at a time
      await release(); await settle(10);
      expect(line()).toBe("LibreLane could not be checked: Linux did not answer. Ask again");
      expect(document.activeElement?.textContent).toBe("Ask again");
      h.impl.flowStatus = async () => ({ id: "librelane", name: "LibreLane", available: true, detail: "ready" });
      await click("Ask again", panel); await settle(10);
      expect(line()).toBeUndefined();
      expect(document.activeElement).toBe(panel); // the line went with its button
    });
    it("a tool without an answer has one name at its button and in Run output, and Run output does not say that it is still asked", async () => {
      await saved(() => Object.assign(h.impl, { postLayoutStatus: lost, rcTransientStatus: lost }));
      await view("Layout"); await command("panel.go.simulation"); await settle(10);
      const output = document.querySelector<HTMLElement>('[data-tile="simulation"]')!;
      for (const [tab, name] of [["C transient", "ngspice"], ["RC transient", "Magic RC extraction"]] as const) {
        await click(tab, output.querySelector(".layout-run-tabs")!);
        expect(strip(tab)[1]).toContain(`${name} could not be checked: Linux did not answer.`);
        expect(output.querySelector(".tool-unasked")!.textContent).toBe(`${name} could not be checked: Linux did not answer. Ask again`);
        expect(output.querySelector(".ro-tool")!.textContent).toContain("not checked");
        expect(output.querySelector(".ro-tool")!.textContent).toContain("The question had no answer.");
      }
    });
    it("the answer about a view that was left says nothing", async () => {
      h.impl.openProject = async () => project("alpha", { layout });
      let fail!: (reason: Error) => void;
      Object.assign(h.impl, { layoutStatus: () => new Promise((_, no) => { fail = no; }) });
      await start(); await view("Layout"); await view("RTL");
      await act(async () => fail(new Error("Linux did not answer."))); await settle();
      expect([toast(), strip("Simulate")]).toEqual(["", [false, "ready"]]);
    });
  });
  it("Check the code starts the check, and its place in the list of actions only leads there", async () => {
    const lint = { kind: "rtl_lint", label: "Code check (lint)", state: "not_run", detail: "" }, sim = { kind: "simulation", label: "RTL simulation", state: "passed", status: "succeeded", detail: "", job: "sim-1" };
    overview = { results: [sim, lint] as never }; jobs["sim-1"] = job("sim-1");
    Object.assign(h.impl, { listJobs: async () => [], startRtlLint: async () => job("lint-1", { kind: "rtl_lint" as Job["kind"], status: "succeeded", artifacts: [] }) });
    await start();
    expect(h.next!.label).toBe("Check the code");
    await command("tools.lint"); await wait(100);
    expect(h.calls.startRtlLint ?? []).toEqual([]);
    await act(async () => h.next!.onNext()); await wait(100); await settle();
    expect(h.calls.startRtlLint).toEqual([[A.descriptorPath]]);
  });
  it("a save that fails names the file, once", async () => {
    await start(); await type(edit);
    h.impl.writeFile = async () => { throw new Error("The disk is full."); };
    await command("file.save");
    expect(toast()).toContain("rtl/counter.v is not saved. The disk is full.");
    h.impl.writeFile = async () => { throw new Error("rtl/counter.v is read-only."); };
    await command("file.save");
    expect(toast()).toContain("rtl/counter.v is read-only."); expect(toast()).not.toContain("is not saved.");
  });
  it("after Settings saved the window can be closed at once, while Linux still answers about the tools", async () => {
    saves(); await start();
    h.impl.verilatorStatus = () => new Promise(() => undefined);
    await command("project.settings"); await settle(30);
    await click("Validate & apply", dialog()!); await settle(10);
    expect(dialog()!.textContent).toContain("Settings saved.");
    await click("Close dialog", dialog()!);
    expect(dialog()).toBeNull();
  });
  it("settings that wait for a run name it, and say when it has ended", async () => {
    let reasons: unknown[] = [{ kind: "job", id: "sim-1", summary: "alpha: RTL simulation is running", projectRoot: A.root, projectName: "alpha", startedAt: null }, { kind: "job", id: "sim-2", summary: "beta: RTL simulation is running", projectRoot: B.root, projectName: "beta", startedAt: null }];
    activity(() => reasons); saves();
    await start(); await wait(350);
    h.impl.saveSettings = async () => { throw new Error("Wait for this project's active runs before changing settings."); };
    await command("project.settings"); await settle(30);
    await click("Validate & apply", dialog()!); await settle(10);
    expect(dialog()!.textContent).toContain("alpha: RTL simulation is running"); expect(dialog()!.textContent).not.toContain("beta: RTL");
    reasons = reasons.slice(1);
    await emit({ type: "job.updated", payload: { job: job("sim-1") } }); await wait(400);
    expect(dialog()!.textContent).toContain("The run has ended. Press Validate & apply now.");
  });
  it("the bar of a project folder that is gone goes by itself when the folder is back", async () => {
    await start(); await type(edit);
    const open = h.impl.openProject!, list = h.impl.listFiles!, write = h.impl.writeFile!;
    const bar = () => [...document.querySelectorAll('[role="alert"]')].find(item => item.textContent!.includes("folder is gone"));
    const gone = async () => { throw new Error("C:/p/alpha/alpha.sbproj is not there any more."); };
    Object.assign(h.impl, { openProject: gone, listFiles: gone, writeFile: gone });
    await command("file.save"); await settle(30);
    expect(bar()).toBeDefined();
    Object.assign(h.impl, { openProject: open, listFiles: list, writeFile: write });
    await command("file.save"); await wait(3200);
    expect(bar()).toBeUndefined();
  });
  it("says which project is being opened instead of No project open, with a way to the start page", async () => {
    const release = hold("openProject");
    await start();
    const name = () => document.querySelector(".project-name")!.textContent;
    expect(name()).toBe("Opening alpha…");
    expect(document.querySelector('[data-testid="project-switcher"]')).toBeNull(); // where the checks of the installed program look for an open project
    expect(document.querySelector(".welcome")).toBeNull();
    expect(document.querySelector(".workspace")!.textContent).toContain("Opening alpha");
    await click("Show the start page");
    expect(document.querySelector(".welcome")).not.toBeNull();
    await release();
    expect(name()).toBe("alpha");
    expect(document.querySelector('[data-testid="project-switcher"] .project-name')!.textContent).toBe("alpha");
  });
  it("a project that does not open ends the waiting with the start page and the reason", async () => {
    h.impl.openProject = async () => { throw new Error("The disk does not answer."); };
    await start();
    expect(document.querySelector(".project-name")!.textContent).toBe("No project open");
    expect(document.querySelector(".welcome")).not.toBeNull();
    expect(toast()).toContain("The disk does not answer.");
  });

  describe("an open file with unsaved text", () => {
    const file = `${A.root}/rtl/counter.v`;
    const asked = async (name: string) => { h.impl.fileOperation = async (_: string, action: string, path: string, to?: string) => { await new Promise(resolve => setTimeout(resolve, 5)); if (action === "rename") { disk[`${A.root}/${to}`] = disk[`${A.root}/${path}`]!; delete disk[`${A.root}/${path}`]; return { path: to }; } delete disk[`${A.root}/${path}`]; return { trashed: `.nanomuck/trash/${path}` }; };
      await start(); await type(edit); await menu("rtl/counter.v", name); };
    const operations = () => (h.calls.fileOperation ?? []).map(([, action]) => action);

    it("is asked about once before the trash: saved and moved", async () => {
      await asked("Move to project trash");
      expect(dialog()!.textContent).toContain("Move to trash");
      expect(dialog()!.querySelector("p")!.textContent).toBe("Move rtl/counter.v to the project trash? You can bring it back at any time. It has text that is not saved.");
      expect([...dialog()!.querySelectorAll(".ui-modal-foot button")].map(item => item.textContent)).toEqual(expect.arrayContaining(["Save and move to trash", "Discard and move to trash", "Cancel"]));
      await click("Save and move to trash", dialog()!); await settle(10);
      expect([dialog(), writes().map(({ content }) => content), operations()]).toEqual([null, [edit], ["trash"]]);
      expect(toast()).toContain("Moved rtl/counter.v to the project trash.");
    });
    it("goes without the new text when the person says so, and Undo brings the saved text back", async () => {
      const text = disk[file]!;
      await asked("Move to project trash");
      await click("Discard and move to trash", dialog()!); await settle(10);
      expect([dialog(), writes(), operations()]).toEqual([null, [], ["trash"]]);
      expect(editor()?.value).not.toBe(edit);
      expect(toast()).not.toContain("not saved");
      h.impl.fileOperation = async () => { disk[file] = text; return { path: "rtl/counter.v" }; };
      await click("Undo", document.querySelector<HTMLElement>(".toast")!); await settle(20);
      expect(editor()!.value).toBe(text);
    });
    it("stays as it is after Cancel", async () => {
      await asked("Move to project trash"); await click("Cancel", dialog()!); await settle(10);
      expect([dialog(), writes(), operations(), editor()!.value, toast()]).toEqual([null, [], [], edit, ""]);
    });
    it("the settings that name it follow in the same step", async () => {
      h.impl.fileUses = async () => [{ place: "design.sources", why: "It is a part of the design.", path: "rtl/counter.v", required: false }];
      await asked("Move to project trash");
      expect(dialog()!.textContent).toContain("It is a part of the design.");
      await click("Save and move to trash", dialog()!); await settle(10);
      expect(h.calls.fileOperation!.at(-1)).toEqual([A.descriptorPath, "trash", "rtl/counter.v", undefined, true]);
      expect(dialog()).toBeNull();
    });
    it("is named beside the folder that goes with it", async () => {
      const list = h.impl.listFiles!; h.impl.listFiles = async (root: string) => [{ path: "rtl", kind: "directory", size: 0 }, ...await list(root)]; // the service names the folders too
      await start(); await type(edit); await menu("rtl", "Move to project trash");
      expect(dialog()!.querySelector("p")!.textContent).toBe("Move rtl to the project trash? You can bring it back at any time. rtl/counter.v has text that is not saved.");
      await click("Cancel", dialog()!);
      expect([operations(), editor()!.value]).toEqual([[], edit]);
    });
    it("is asked about once before a new name, and goes on under it", async () => {
      await asked("Rename / move…");
      await fill("New project-relative path", "rtl/first.v", dialog()!); await click("Rename", dialog()!);
      const question = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].at(-1)!;
      expect(question().textContent).toContain("rtl/counter.v has text that is not saved.");
      await click("Cancel", question());
      expect([operations(), editor()!.value]).toEqual([[], edit]);
      expect(dialog()!.textContent).toContain("Nothing was renamed.");
      await click("Rename", dialog()!); await click("Discard and rename", question()); await settle(20);
      expect([dialog(), operations(), writes(), editor()!.dataset.path]).toEqual([null, ["rename"], [], "rtl/first.v"]);
      expect(editor()!.value).toBe(disk[`${A.root}/rtl/first.v`]);
    });
    it("saved and renamed: the new text stands under the new name", async () => {
      await asked("Rename / move…");
      await fill("New project-relative path", "rtl/first.v", dialog()!); await click("Rename", dialog()!);
      await click("Save and rename", [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].at(-1)!); await settle(20);
      expect([dialog(), operations(), disk[`${A.root}/rtl/first.v`], editor()!.value]).toEqual([null, ["rename"], edit, edit]);
    });
  });
  it("a file that got another name outside goes on under that name, with what was typed", async () => {
    await start();
    const old = `${A.root}/rtl/counter.v`, text = disk[old]!, look = () => act(async () => { window.dispatchEvent(new Event("focus")); });
    disk[`${A.root}/rtl/twin.v`] = text; await look(); await settle(); // it was there before, so it is not the new name
    disk[`${A.root}/rtl/other.v`] = text; delete disk[old]; await look(); await wait(GONE_MS + 300); await settle(10);
    expect(document.querySelector(".file-gone")!.textContent).toContain("rtl/counter.v is called rtl/other.v now");
    await type(edit);
    await click("Go on in rtl/other.v"); await settle(10);
    expect([editor()!.dataset.path, editor()!.value, document.querySelector(".file-gone")]).toEqual(["rtl/other.v", edit, null]);
    expect(disk[old]).toBeUndefined(); expect(writes()).toEqual([]);
    expect(toast()).toContain("The project settings still name rtl/counter.v.");
    await command("file.save"); await settle(10);
    expect([disk[`${A.root}/rtl/other.v`], disk[old]]).toEqual([edit, undefined]);
  });
  it("the message about added files names what is listed, what is only copied, and what did not go", async () => {
    saves();
    h.impl.fileOperation = async (_: string, _action: string, path: string) => { if (path.endsWith("notes.txt")) throw new Error("The disk is full."); disk[`${A.root}/${path}`] = ""; return { path }; };
    await start();
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Add files"]')!.click(); });
    const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
    const made = (name: string, words: string) => { const text = new TextEncoder().encode(words); return Object.assign(new File([text], name), { arrayBuffer: async () => text.buffer }); };
    Object.defineProperty(input, "files", { value: [made("rom.v", 'module rom(input a);\n initial $readmemh("data.mem", m);\nendmodule\n'), made("data.mem", "00\n"), made("spare.mem", "00\n"), made("notes.txt", "a\n")], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); }); await settle();
    await click("Add 4 files", dialog()!); await settle(30);
    expect(toast()).toContain("Added rtl/rom.v, data.mem and listed in the project settings. Only copied, not listed: spare.mem. Left out: docs/notes.txt (The disk is full.)");
    expect((h.calls.saveSettings!.at(-1)![1] as ProjectInfo["descriptor"]).design!.dependencies).toEqual(["data.mem"]);
  });
  it("the second simulator runs once by its name, and the project keeps its own", async () => {
    h.impl.startSimulation = async () => job("sim-9", { status: "running" });
    await start();
    await command("run.simulate.icarus");
    expect(h.calls.startSimulation).toEqual([[A.descriptorPath, "iverilog"]]);
    expect(h.calls.saveSettings).toBeUndefined();
  });
  it("Run output keeps the older run that the person opened, beside a newer one", async () => {
    const jobs: Record<string, unknown> = { "sim-old": job("sim-old", { status: "failed", artifacts: [], logs: ["log of the old run"], createdAt: "2026-11-01T10:00:00Z" }), "sim-new": job("sim-new", { artifacts: [], logs: ["log of the new run"], createdAt: "2026-11-02T10:00:00Z" }) };
    h.impl.getJob = async (id: string) => jobs[id];
    overview = { results: [{ kind: "simulation", label: "RTL simulation", status: "succeeded", state: "passed", detail: "", job: "sim-new", createdAt: "2026-11-02T10:00:00Z" }] as never, problems: [] };
    await start();
    await command("run.failure", { job: "sim-old" }); await settle(30);
    const log = () => document.querySelector('[data-tile="simulation"]')!.textContent;
    expect(log()).toContain("log of the old run");
    await emit({ type: "job.updated", payload: { job: jobs["sim-new"] } }); await settle(30);
    expect(log()).toContain("log of the old run"); expect(log()).not.toContain("log of the new run");
  });
  it("Run output gives a run that this window started up for a newer one from elsewhere, also when it is read again later", async () => {
    const mine = { status: "succeeded" as const, artifacts: [], logs: ["log of mine"], createdAt: "2026-11-01T10:00:00Z" };
    const jobs: Record<string, unknown> = { "sim-mine": job("sim-mine", mine), "sim-other": job("sim-other", { artifacts: [], logs: ["log of the other"], createdAt: "2026-11-01T10:01:00Z" }) };
    h.impl.getJob = async (id: string) => jobs[id]; h.impl.startSimulation = async () => job("sim-mine", { ...mine, status: "running" });
    await start();
    await command("run.simulate"); await emit({ type: "job.updated", payload: { job: job("sim-mine", mine) } }); await settle(10);
    const log = () => document.querySelector('[data-tile="simulation"]')!.textContent;
    expect(log()).toContain("log of mine");
    overview = { results: [{ kind: "simulation", label: "RTL simulation", status: "succeeded", state: "passed", detail: "", job: "sim-other", createdAt: "2026-11-01T10:01:00Z" }] as never, problems: [] };
    await wait(3100); // the connection was away for longer than the end of a run counts as new
    await emit({ type: "job.updated", payload: { job: job("sim-mine", mine) } }); await emit({ type: "job.updated", payload: { job: jobs["sim-other"] } }); await wait(600);
    expect(log()).toContain("log of the other"); expect(log()).not.toContain("log of mine");
  });
  it("speaks of building again only when there was a build", async () => {
    saves(); (A.descriptor as Record<string, unknown>).asic = asic; disk[`${A.root}/rtl/counter.v`] = "module counter(input clk); endmodule\n";
    overview = { problems: [{ id: "size", source: "design", severity: "warning", message: "The gates hardly fit.", useSize: [500, 500], action: "settings.asic", scope: "current" }] as never, counts: { error: 0, warning: 1, info: 0 } as never, results: [] as never };
    await start(); await command("view.problems"); await settle(30);
    await click("Use 500×500 µm: The gates hardly fit."); await settle(30);
    expect(toast()).toContain("The chip is 500 x 500 µm now. Build the chip.");
    overview = { ...overview, results: [{ kind: "asic_flow", label: "ASIC build", state: "passed", status: "succeeded", job: "asic-1", completedAt: "2026-11-30T10:00:00Z", detail: "Passed." }] as never };
    await act(async () => root.unmount()); host.remove(); await start(); await command("view.problems"); await settle(30);
    await click("Use 500×500 µm: The gates hardly fit."); await settle(30);
    expect(toast()).toContain("The chip is 500 x 500 µm now. Build again.");
  });
});
