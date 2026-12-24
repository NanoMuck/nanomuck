// @vitest-environment jsdom
import { act, createRef, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { answer, openQuestion } from "../ide/ask";
import { useUnsaved } from "../ide/unsaved";
import { layoutKey, legacyLayoutKey, serializeSnapshot, type LayoutSnapshot } from "../layout/regions";
import { TileWorkspace, WorkspaceTile, type TileProps, type WorkspaceHandle } from "./TileWorkspace";

/* A small fake of the parts of dockview the workspace uses: grid groups, three edge groups, panels, moves, and the events. Geometry is the
   browser's job and is tested in e2e/regions.spec.ts; here the rules are: where a panel goes, what the budget asks for, what is vetoed. */
interface FakeGroup { id: string; element: HTMLElement; panels: FakePanel[]; activePanel?: FakePanel; api: { location: { type: string }; setConstraints: ReturnType<typeof vi.fn>; isCollapsed: () => boolean; setActive: () => void } }
interface FakePanel { id: string; group: FakeGroup; api: { title: string; isActive: boolean; group: FakeGroup; setActive: () => void; setTitle: ReturnType<typeof vi.fn>; close: () => void; moveTo: (options: { group?: FakeGroup; index?: number; position?: string }) => void; onDidActiveChange: () => { dispose(): void }; onDidGroupChange: () => { dispose(): void } } }
const dock = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const on = (name: string) => (listener: (event: unknown) => void) => { const set = listeners.get(name) ?? new Set(); set.add(listener); listeners.set(name, set); return { dispose: () => set.delete(listener) }; };
  const fire = (name: string, event: unknown) => [...(listeners.get(name) ?? [])].forEach(listener => listener(event));
  const state = {
    groups: [] as FakeGroup[], active: undefined as FakePanel | undefined, nextGroup: 1, maximized: false, rerender: () => {},
    edges: new Map<string, { id: string; visible: boolean; collapsed: boolean; header: string; setSize: ReturnType<typeof vi.fn>; collapse: ReturnType<typeof vi.fn>; expand: ReturnType<typeof vi.fn> }>(),
    adds: [] as Array<{ id: string; group: string; direction?: string }>, moves: [] as string[], listeners,
  };
  const group = (id: string, type: string): FakeGroup => {
    const element = document.createElement("div");
    const made: FakeGroup = { id, element, panels: [], api: { location: { type }, setConstraints: vi.fn(), isCollapsed: () => [...state.edges.values()].some(edge => edge.id === id && edge.collapsed), setActive: () => { state.active = made.activePanel; state.rerender(); fire("activePanel", { panel: made.activePanel }); } } };
    state.groups.push(made); fire("didAddGroup", made); return made;
  };
  const dropGroup = (target: FakeGroup) => { if (target.api.location.type === "grid" && target.panels.length === 0) { state.groups.splice(state.groups.indexOf(target), 1); fire("didRemoveGroup", target); } };
  const place = (panel: FakePanel, target: FakeGroup, index?: number) => {
    const from = panel.group;
    from.panels = from.panels.filter(item => item !== panel);
    if (from.activePanel === panel) from.activePanel = from.panels[0];
    panel.group = target; panel.api.group = target;
    target.panels.splice(index ?? target.panels.length, 0, panel);
    target.activePanel ??= panel;
    if (from !== target) dropGroup(from);
  };
  const api = {
    get groups() { return state.groups; }, get panels() { return state.groups.flatMap(item => item.panels); }, get activePanel() { return state.active; },
    getPanel: (id: string) => api.panels.find(panel => panel.id === id), getGroup: (id: string) => state.groups.find(item => item.id === id),
    addGroup: () => group(`grid-${state.nextGroup++}`, "grid"),
    addEdgeGroup: (position: string, options: { id: string }) => {
      group(options.id, "edge");
      state.edges.set(position, { id: options.id, visible: true, collapsed: false, header: "top", setSize: vi.fn(), collapse: vi.fn(() => { state.edges.get(position)!.collapsed = true; }), expand: vi.fn(() => { state.edges.get(position)!.collapsed = false; }) });
      return api.getEdgeGroup(position);
    },
    getEdgeGroup: (position: string) => { const edge = state.edges.get(position); return edge && { id: edge.id, setConstraints: vi.fn(), isCollapsed: () => edge.collapsed, collapse: edge.collapse, expand: edge.expand, setSize: edge.setSize, getHeaderPosition: () => edge.header, setHeaderPosition: (value: string) => { edge.header = value; }, onDidCollapsedChange: on(`collapsed:${position}`) }; },
    isEdgeGroupVisible: (position: string) => state.edges.get(position)?.visible ?? false,
    setEdgeGroupVisible: (position: string, visible: boolean) => { state.edges.get(position)!.visible = visible; },
    addPanel: (options: { id: string; title: string; inactive?: boolean; position?: { referenceGroup?: string; direction?: string } }) => {
      let target = state.groups.find(item => item.id === options.position?.referenceGroup) ?? state.groups.find(item => item.api.location.type === "grid") ?? group(`grid-${state.nextGroup++}`, "grid");
      if (options.position?.direction === "right") { target = group(`grid-${state.nextGroup++}`, "grid"); state.maximized = false; } // as the real dock does
      state.adds.push({ id: options.id, group: target.id, ...(options.position?.direction ? { direction: options.position.direction } : {}) });
      const panel: FakePanel = { id: options.id, group: target, api: {
        title: options.title, isActive: false, group: target, setTitle: vi.fn(),
        setActive: () => { state.active = panel; panel.group.activePanel = panel; state.rerender(); fire("activePanel", { panel }); },
        close: () => { api.removePanel(panel); },
        moveTo: ({ group: to, index, position }) => { if (position === "right") { place(panel, group(`grid-${state.nextGroup++}`, "grid")); state.moves.push(`${panel.id}->new-column`); } else if (to) { place(panel, to, index); state.moves.push(`${panel.id}->${to.id}`); } },
        onDidActiveChange: () => ({ dispose() {} }), onDidGroupChange: () => ({ dispose() {} }),
      } };
      target.panels.splice(options.position?.direction === "right" ? 0 : target.panels.length, 0, panel); target.activePanel ??= panel;
      fire("addPanel", panel); return panel;
    },
    removePanel: (panel: FakePanel) => {
      const from = panel.group; from.panels = from.panels.filter(item => item !== panel); if (from.activePanel === panel) from.activePanel = from.panels[0];
      if (state.active === panel) state.active = undefined;
      fire("removePanel", panel); dropGroup(from);
    },
    hasMaximizedGroup: () => state.maximized, maximizeGroup: vi.fn(() => { state.maximized = true; }), exitMaximizedGroup: vi.fn(() => { state.maximized = false; }),
    addFloatingGroup: vi.fn(),
    onWillShowOverlay: on("overlay"), onWillDrop: on("drop"), onWillDragGroup: on("dragGroup"), onDidRemovePanel: on("removePanel"), onDidAddPanel: on("addPanel"),
    onDidAddGroup: on("didAddGroup"), onDidMovePanel: on("movePanel"), onDidRemoveGroup: on("didRemoveGroup"), onDidActivePanelChange: on("activePanel"), onDidLayoutChange: on("layout"),
  };
  return { api, state, fire };
});
vi.mock("dockview-react", async () => {
  const React = await import("react");
  return { DockviewReact: ({ onReady, rightHeaderActionsComponent: Actions }: { onReady: (event: unknown) => void; rightHeaderActionsComponent?: ComponentType<{ group: FakeGroup; activePanel?: FakePanel }> }) => {
    const [, tick] = React.useReducer((value: number) => value + 1, 0);
    dock.state.rerender = tick;
    React.useEffect(() => { onReady({ api: dock.api }); }, []);
    return <>{dock.state.groups.map(group => Actions && group.activePanel ? <Actions key={group.id} group={group} activePanel={group.activePanel} /> : null)}</>;
  } };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fresh = () => {
  localStorage.clear(); dock.state.groups = []; dock.state.active = undefined; dock.state.nextGroup = 1; dock.state.maximized = false;
  dock.state.edges.clear(); dock.state.adds.length = 0; dock.state.moves.length = 0; dock.state.listeners.clear(); vi.clearAllMocks();
};
afterEach(() => vi.restoreAllMocks());
const mount = async (node: ReactNode) => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  return { host, root, done: async () => { await act(async () => root.unmount()); host.remove(); } };
};
const menuRow = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(row => row.querySelector(".ui-menu-label")?.textContent === name);
const groupOf = (id: string) => dock.api.getPanel(id)?.group.id;
const stubWorkspaceSize = (width: number, height: number) => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
  const box = this.classList.contains("tile-workspace") ? { width, height } : { width: 0, height: 0 };
  return { ...box, x: 0, y: 0, top: 0, left: 0, right: box.width, bottom: box.height, toJSON() {} } as DOMRect;
});
const KEY = layoutKey("project", "write");

it("has no permanent Windows strip; the panel menu holds Expand/Restore, Move to, Float and Close", async () => {
  fresh();
  const hide = vi.fn();
  const view = await mount(<TileWorkspace storageKey={KEY}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Checks" onClose={hide}>Checks</WorkspaceTile>
  </TileWorkspace>);
  try {
    expect(view.host.querySelector(".tile-manager, select")).toBeNull();
    const names = [...view.host.querySelectorAll("button")].map(button => button.textContent);
    for (const gone of ["Focus", "Float", "Maximize", "Hide", "Restore", "Reset layout"]) expect(names).not.toContain(gone);
    await act(async () => dock.api.getPanel("overview")!.api.setActive());
    const trigger = view.host.querySelector<HTMLElement>('[aria-label="Panel menu, Checks"]')!;
    await act(async () => trigger.click());
    expect(["Move to left", "Move to bottom", "Move to centre"].map(name => !!menuRow(name))).toEqual([true, true, true]);
    expect(menuRow("Move to right")).toBeUndefined(); // it is already there
    await act(async () => menuRow("Expand")!.click());
    expect(view.host.querySelector('[aria-label="Panel menu, Checks"]')).not.toBeNull();
    await act(async () => view.host.querySelector<HTMLElement>('[aria-label="Panel menu, Checks"]')!.click());
    await act(async () => menuRow("Restore")!.click());
    await act(async () => view.host.querySelector<HTMLElement>('[aria-label="Panel menu, Checks"]')!.click());
    await act(async () => menuRow("Float inside the window")!.click());
    expect(dock.api.addFloatingGroup).toHaveBeenCalledOnce();
    await act(async () => view.host.querySelector<HTMLElement>('[aria-label="Panel menu, Checks"]')!.click());
    await act(async () => menuRow("Close")!.click());
    expect(hide).toHaveBeenCalledOnce();
  } finally { await view.done(); }
});

it("Close the other panels keeps documents, the explorer, a terminal, unsaved work and what the stage asks for", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>(), closed: string[] = [];
  const tile = (id: string, more: Partial<TileProps> = {}) => <WorkspaceTile key={id} id={id} title={id} onClose={() => closed.push(id)} {...more}>{id}</WorkspaceTile>;
  function Host({ children }: { children: ReactNode }) { useUnsaved("ASIC flow settings", true, "flow"); return <TileWorkspace storageKey={KEY} ref={handle}>{children}</TileWorkspace>; }
  const view = await mount(<Host>
    {tile("design")}{tile("explorer")}{tile("overview")}{tile("output:a", { viewer: true, region: "centre" })}{tile("terminal")}{tile("results")}{tile("problems")}{tile("simulation", { mayClose: () => true })}
    {tile("flow")}
  </Host>);
  try {
    await act(async () => dock.api.getPanel("design")!.api.setActive());
    expect(handle.current!.others()).toBe(2);
    let count = 0;
    await act(async () => { count = handle.current!.closeOthers(); });
    expect(count).toBe(2);
    expect(closed.sort()).toEqual(["problems", "results"]);
    expect(handle.current!.others()).toBe(0);
  } finally { await view.done(); }
});

it("knows which panels are on screen: not one behind another tab, in a closed side or under an enlarged document", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="problems" title="Problems" onClose={() => undefined}>Problems</WorkspaceTile>
    <WorkspaceTile id="simulation" title="Run output" onClose={() => undefined}>Output</WorkspaceTile>
  </TileWorkspace>);
  const shown = () => ["design", "problems", "simulation", "nothing"].filter(id => handle.current!.isShown(id));
  try {
    expect(groupOf("problems")).toBe(groupOf("simulation"));
    await act(async () => { dock.state.edges.get("bottom")!.collapsed = false; dock.api.getPanel("simulation")!.api.setActive(); });
    expect(shown()).toEqual(["design", "simulation"]);
    await act(async () => dock.api.getPanel("problems")!.api.setActive());
    expect(shown()).toEqual(["design", "problems"]);
    await act(async () => handle.current!.toggleExpand("design"));
    expect(shown()).toEqual(["design"]);
    await act(async () => handle.current!.toggleExpand("design"));
    await act(async () => { dock.state.edges.get("bottom")!.collapsed = true; });
    expect(shown()).toEqual(["design"]);
  } finally { await view.done(); }
});

it("Expand on a document maximizes its column and hides the other regions; Restore brings them back", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
  </TileWorkspace>);
  try {
    await act(async () => handle.current!.toggleExpand("design"));
    expect(dock.api.maximizeGroup).toHaveBeenCalledOnce();
    expect(["left", "right", "bottom"].map(region => dock.api.isEdgeGroupVisible(region))).toEqual([false, false, false]);
    expect(handle.current!.isExpanded()).toBe(true);
    await act(async () => handle.current!.toggleExpand());
    expect(dock.api.exitMaximizedGroup).toHaveBeenCalledOnce();
    expect(handle.current!.isExpanded()).toBe(false);
    expect(dock.api.isEdgeGroupVisible("left")).toBe(true);
  } finally { await view.done(); }
});

it("Escape brings the other panels back, also with the focus on a tick box or in the text editor, but not while a field is typed in", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
  </TileWorkspace>);
  const workspace = view.host.querySelector(".tile-workspace")!;
  const escape = async (type: string) => {
    const input = document.createElement("input"); input.type = type; workspace.append(input);
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    input.remove();
  };
  try {
    await act(async () => handle.current!.toggleExpand("design"));
    for (const type of ["text", "search", "number"]) await escape(type);
    expect(handle.current!.isExpanded()).toBe(true);
    await escape("checkbox");
    expect(handle.current!.isExpanded()).toBe(false);
    await act(async () => handle.current!.toggleExpand("design"));
    await escape("radio");
    expect(handle.current!.isExpanded()).toBe(false);
    // The text editor stops an Escape that it uses itself; one that comes here closes nothing there.
    const text = document.createElement("div"); text.className = "monaco-editor"; text.innerHTML = "<textarea></textarea>"; workspace.append(text);
    await act(async () => handle.current!.toggleExpand("design"));
    await act(async () => { text.firstElementChild!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(handle.current!.isExpanded()).toBe(false);
  } finally { await view.done(); }
});

it("tells when another tab comes to the front, once for each change", async () => {
  fresh();
  const front = vi.fn();
  const view = await mount(<TileWorkspace storageKey={KEY} onFrontChange={front}><WorkspaceTile id="problems" title="Problems">P</WorkspaceTile><WorkspaceTile id="simulation" title="Run output">R</WorkspaceTile></TileWorkspace>);
  try {
    await act(async () => dock.api.getPanel("simulation")!.api.setActive());
    front.mockClear();
    await act(async () => dock.api.getPanel("problems")!.api.setActive());
    expect(front).toHaveBeenCalledOnce();
    await act(async () => dock.api.getPanel("problems")!.api.setActive());
    expect(front).toHaveBeenCalledOnce();
  } finally { await view.done(); }
});

it("Escape brings the other panels back when nothing has the focus, but leaves an Escape that something nearer used", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}><WorkspaceTile id="design" title="Design">Design</WorkspaceTile></TileWorkspace>);
  const escape = (used = false) => act(async () => {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    if (used) event.preventDefault();
    document.body.dispatchEvent(event);
  });
  try {
    await act(async () => handle.current!.toggleExpand("design"));
    await escape(true);
    expect(handle.current!.isExpanded()).toBe(true);
    await escape();
    expect(handle.current!.isExpanded()).toBe(false);
  } finally { await view.done(); }
});

it("a document opened from another enlarged region ends Expand; one in the enlarged group, or one a run opens, does not", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const tiles = (request?: { id: string; sequence: number; passive?: boolean }) => <TileWorkspace storageKey={KEY} ref={handle} focusRequest={request}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    <WorkspaceTile id="output:run:wave.vcd" title="wave.vcd" renderer="always" viewer>Wave</WorkspaceTile>
  </TileWorkspace>;
  const view = await mount(tiles());
  const render = (node: ReactNode) => act(async () => view.root.render(node));
  try {
    await act(async () => handle.current!.toggleExpand("design"));
    await render(tiles({ id: "output:run:wave.vcd", sequence: 1 }));
    expect(handle.current!.isExpanded(), "the document is in the enlarged group").toBe(true);
    await act(async () => handle.current!.toggleExpand());
    await act(async () => handle.current!.toggleExpand("explorer"));
    await render(tiles({ id: "output:run:wave.vcd", sequence: 2, passive: true }));
    expect(handle.current!.isExpanded(), "what a run opens by itself changes nothing").toBe(true);
    await render(tiles({ id: "output:run:wave.vcd", sequence: 3 }));
    expect(handle.current!.isExpanded(), "what somebody opened is shown").toBe(false);
  } finally { await view.done(); }
});

it("uncover ends Expand for a panel that stands behind it, and for nothing else", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="problems" title="Problems">Problems</WorkspaceTile>
    <WorkspaceTile id="simulation" title="Run output">Run output</WorkspaceTile>
  </TileWorkspace>);
  try {
    await act(async () => handle.current!.uncover("simulation"));
    expect(handle.current!.isExpanded()).toBe(false);
    await act(async () => handle.current!.toggleExpand("design"));
    expect(dock.api.isEdgeGroupVisible("bottom")).toBe(false);
    await act(async () => handle.current!.uncover("simulation"));
    expect(handle.current!.isExpanded()).toBe(false);
    expect(dock.api.isEdgeGroupVisible("bottom")).toBe(true);
    await act(async () => handle.current!.toggleExpand("problems"));
    await act(async () => handle.current!.uncover("simulation"));
    expect(handle.current!.isExpanded(), "it is a tab of the enlarged group").toBe(true);
    await act(async () => handle.current!.uncover("design"));
    expect(handle.current!.isExpanded()).toBe(false);
  } finally { await view.done(); }
});

it("Expand without a name restores what is enlarged, also when another panel came to the front behind it", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
  </TileWorkspace>);
  try {
    await act(async () => handle.current!.toggleExpand("design"));
    expect(handle.current!.isExpanded()).toBe(true);
    await act(async () => { dock.api.getPanel("explorer")!.api.setActive(); });
    await act(async () => handle.current!.toggleExpand());
    expect(handle.current!.isExpanded()).toBe(false);
    expect(dock.api.isEdgeGroupVisible("left")).toBe(true);
    expect(dock.api.activePanel?.id).toBe("design"); // the person goes on where they worked
  } finally { await view.done(); }
});

it("a repeated tool request focuses its existing tab without recreating it", async () => {
  fresh();
  const view = await mount(<div />);
  const render = (sequence: number) => <TileWorkspace storageKey={KEY} focusRequest={{ id: "overview", sequence }}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Checks">Checks</WorkspaceTile>
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(1)));
    const checks = dock.api.getPanel("overview");
    await act(async () => dock.api.getPanel("design")!.api.setActive());
    await act(async () => view.root.render(render(2)));
    expect(dock.api.getPanel("overview")).toBe(checks);
    expect(dock.state.active?.id).toBe("overview");
    expect(dock.api.panels).toHaveLength(2);
  } finally { await view.done(); }
});

it("a request for the panel that stands in front already does not put its page in again: the cursor and the place on the page stay", async () => {
  fresh();
  const view = await mount(<div />);
  const render = (sequence: number) => <TileWorkspace storageKey={KEY} focusRequest={{ id: "overview", sequence }}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Checks">Checks</WorkspaceTile>
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(1)));
    // The real dock takes the page of a panel out and puts it in again each time that its panel is made active, also when it was that already.
    const checks = dock.api.getPanel("overview")!, again = vi.spyOn(checks.api, "setActive");
    expect(checks.group.activePanel).toBe(checks);
    await act(async () => { dock.state.active = undefined; }); // the person went to another region
    await act(async () => view.root.render(render(2)));
    expect(again).not.toHaveBeenCalled();
    expect(dock.state.active?.id).toBe("overview");
  } finally { await view.done(); }
});

it("every panel goes to its home region, one group per region, and reset moves panels instead of re-creating them", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="learning" title="Learn">Learn</WorkspaceTile>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="results" title="Results">Results</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
    <WorkspaceTile id="simulation" title="Run output">Run</WorkspaceTile>
    <WorkspaceTile id="terminal" title="Terminal">Term</WorkspaceTile>
  </TileWorkspace>);
  try {
    const where = () => Object.fromEntries(dock.api.panels.map(panel => [panel.id, panel.group.id]));
    expect(where()).toEqual({ learning: "grid-1", design: "grid-1", explorer: "region-left", results: "region-right", overview: "region-right", simulation: "region-bottom", terminal: "region-bottom" });
    expect([...dock.state.edges.keys()].sort()).toEqual(["bottom", "left", "right"]);
    expect(dock.state.groups.filter(group => group.api.location.type === "grid")).toHaveLength(1);
    const before = dock.api.panels.map(panel => panel.id);
    dock.state.adds.length = 0;
    await act(async () => handle.current!.reset());
    expect(dock.state.adds).toEqual([]);
    expect(dock.api.panels.map(panel => panel.id).sort()).toEqual([...before].sort());
    expect(where()).toMatchObject({ explorer: "region-left", overview: "region-right", terminal: "region-bottom" });
  } finally { await view.done(); }
});

it("asks before a tab with unsaved work or with a question of its own goes, and closes the others at once", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  let may = false;
  function Host() {
    const [open, setOpen] = useState(["design", "chip", "checks"]);
    useUnsaved("Chip and pads", open.includes("chip"), "chip");
    const tile = (id: string, more = {}) => open.includes(id) && <WorkspaceTile id={id} title={id} onClose={() => setOpen(now => now.filter(item => item !== id))} {...more}>{id}</WorkspaceTile>;
    return <TileWorkspace ref={handle} storageKey={KEY}>{tile("design", { mayClose: async () => may })}{tile("chip", { renderer: "always" })}{tile("checks")}</TileWorkspace>;
  }
  const view = await mount(<Host />);
  const ids = () => dock.api.panels.map(panel => panel.id).sort();
  const press = (id: string) => act(async () => handle.current!.close(id));
  try {
    await press("checks");
    expect(ids()).toEqual(["chip", "design"]);
    await press("design");
    expect(ids()).toEqual(["chip", "design"]);
    may = true;
    await press("design");
    expect(ids()).toEqual(["chip"]);
    await press("chip");
    expect(openQuestion()).toMatchObject({ list: ["Chip and pads"], yes: "Discard and close" });
    await act(async () => answer("no"));
    expect(ids()).toEqual(["chip"]);
    await press("chip");
    await act(async () => answer("yes"));
    expect(ids()).toEqual([]);
  } finally { await view.done(); }
});

it("a closed tab stays closed on later renders, including the editor's", async () => {
  fresh();
  let bump = () => {};
  function Host() {
    const [editor, setEditor] = useState(true);
    const [, setTick] = useState(0);
    bump = () => setTick(value => value + 1);
    return <TileWorkspace storageKey={KEY}>
      {editor && <WorkspaceTile id="design" title="Design" onClose={() => setEditor(false)}>Design</WorkspaceTile>}
      <WorkspaceTile id="overview" title="Checks">Checks</WorkspaceTile>
    </TileWorkspace>;
  }
  const view = await mount(<Host />);
  try {
    expect(dock.api.panels.map(panel => panel.id).sort()).toEqual(["design", "overview"]);
    await act(async () => dock.api.getPanel("design")!.api.close());
    await act(async () => bump());
    await act(async () => bump());
    expect(dock.api.panels.map(panel => panel.id)).toEqual(["overview"]);
    expect(dock.state.groups.filter(group => group.api.location.type === "grid")).toHaveLength(1);
  } finally { await view.done(); }
});

it("opens a new panel in its home region, and the focus request of the command that opened it makes it the active tab", async () => {
  fresh();
  const view = await mount(<div />);
  const render = (extra: boolean) => <TileWorkspace storageKey={KEY} focusRequest={extra ? { id: "pipeline", sequence: 1 } : undefined}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
    {extra && <WorkspaceTile id="pipeline" title="Pipeline">Pipeline</WorkspaceTile>}
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(false)));
    await act(async () => view.root.render(render(true)));
    expect(groupOf("pipeline")).toBe("region-right");
    expect(dock.state.active?.id).toBe("pipeline");
    expect(groupOf("overview")).toBe("region-right");
  } finally { await view.done(); }
});

it("a comparison opens beside the document, in the second centre column", async () => {
  fresh();
  const view = await mount(<div />);
  const render = (compare: boolean) => <TileWorkspace storageKey={KEY} focusRequest={compare ? { id: "pinned", sequence: 1 } : undefined}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
    {compare && <WorkspaceTile id="pinned" title="Compare" beside>Compare</WorkspaceTile>}
  </TileWorkspace>;
  try {
    stubWorkspaceSize(1300, 800);
    await act(async () => view.root.render(render(false)));
    await act(async () => view.root.render(render(true)));
    const columns = dock.state.groups.filter(group => group.api.location.type === "grid");
    expect(columns).toHaveLength(2);
    expect(groupOf("pinned")).toBe(columns[1]!.id);
    expect(groupOf("design")).toBe(columns[0]!.id);
    expect(dock.state.active?.id).toBe("pinned");
  } finally { await view.done(); }
});

it("two panels asked for in one step both come to the front of their groups, and the last one has the focus", async () => {
  fresh();
  const view = await mount(<div />);
  const render = (opened: boolean) => <TileWorkspace storageKey={KEY} focusRequest={opened ? { id: "problems", sequence: 1, before: ["results"] } : undefined}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Project overview">Overview</WorkspaceTile>
    <WorkspaceTile id="simulation" title="Run output">Output</WorkspaceTile>
    {opened && <WorkspaceTile id="results" title="Results">Results</WorkspaceTile>}
    {opened && <WorkspaceTile id="problems" title="Problems">Problems</WorkspaceTile>}
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(false)));
    expect(dock.api.getPanel("overview")!.group.activePanel?.id).toBe("overview");
    await act(async () => view.root.render(render(true)));
    expect(dock.api.getPanel("results")!.group.activePanel?.id).toBe("results");
    expect(dock.api.getPanel("problems")!.group.activePanel?.id).toBe("problems");
    expect(dock.state.active?.id).toBe("problems");
  } finally { await view.done(); }
});

it("what a run opens by itself waits while a document is large, and comes to the front after it", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<div />);
  const render = (sequence: number) => <TileWorkspace storageKey={KEY} ref={handle} focusRequest={sequence ? { id: "problems", sequence, quiet: true, passive: true } : undefined}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="console" title="Run output">Output</WorkspaceTile>
    <WorkspaceTile id="problems" title="Problems">Problems</WorkspaceTile>
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(0)));
    await act(async () => handle.current!.toggleExpand("design"));
    await act(async () => view.root.render(render(1)));
    expect(dock.api.isEdgeGroupVisible("bottom")).toBe(false);
    expect(dock.state.active?.id).toBe("design");
    expect(handle.current!.isExpanded()).toBe(true);
    await act(async () => handle.current!.toggleExpand());
    expect(dock.api.isEdgeGroupVisible("bottom")).toBe(true);
    expect(dock.state.groups.find(group => group.panels.some(panel => panel.id === "problems"))?.activePanel?.id).toBe("problems");
    expect(dock.state.active?.id).toBe("design"); // the person goes on where they were
  } finally { await view.done(); }
});

it("a second column that arrives while a document is large ends the large view as a whole", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<div />);
  const render = (compare: boolean) => <TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    {compare && <WorkspaceTile id="pinned" title="Compare" beside>Compare</WorkspaceTile>}
  </TileWorkspace>;
  try {
    stubWorkspaceSize(1300, 800);
    await act(async () => view.root.render(render(false)));
    await act(async () => handle.current!.toggleExpand("design"));
    expect(dock.api.isEdgeGroupVisible("left")).toBe(false);
    await act(async () => view.root.render(render(true)));
    expect(handle.current!.isExpanded()).toBe(false);
    expect(dock.api.isEdgeGroupVisible("left")).toBe(true);
  } finally { await view.done(); }
});

it("Alt+M enlarges the panel also out of the text, Ctrl+M elsewhere; AltGr types and enlarges nothing", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
  </TileWorkspace>);
  try {
    const text = document.createElement("textarea"); // the stand-in dock draws no contents
    view.host.querySelector(".tile-workspace")!.append(text);
    const press = (key: string, held: KeyboardEventInit) => act(async () => { text.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held })); });
    await act(async () => dock.api.getPanel("design")!.api.setActive());
    for (const [key, held, large] of [["m", { altKey: true }, true], ["µ", { altKey: true, ctrlKey: true }, true], ["m", { altKey: true, ctrlKey: true }, true], ["M", { altKey: true, shiftKey: true }, true], ["m", {}, true],
      ["m", { altKey: true }, false], ["m", { ctrlKey: true }, true], ["m", { ctrlKey: true }, false]] as const) {
      await press(key, held);
      expect(handle.current!.isExpanded(), `${key} ${JSON.stringify(held)}`).toBe(large);
    }
  } finally { await view.done(); }
});

it("Alt+M gives the focus back to what had it, also to a part of a drawing", async () => {
  fresh();
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<TileWorkspace storageKey={KEY} ref={handle}><WorkspaceTile id="design" title="Design">Design</WorkspaceTile></TileWorkspace>);
  try {
    const panel = document.createElement("div"); // the stand-in dock draws no contents
    panel.dataset.workspacePanel = "design"; panel.tabIndex = -1;
    panel.innerHTML = '<textarea></textarea><svg><g tabindex="0"></g></svg>';
    view.host.querySelector(".tile-workspace")!.append(panel);
    const { api } = dock.api.getPanel("design")!, setActive = api.setActive;
    api.setActive = () => { (document.activeElement as HTMLElement).blur(); setActive(); }; // the browser: a panel that moves loses the focus
    for (const name of ["textarea", "g"]) {
      const held = panel.querySelector<HTMLElement | SVGElement>(name)!;
      for (const large of [true, false]) {
        held.focus();
        await act(async () => { held.dispatchEvent(new KeyboardEvent("keydown", { key: "m", altKey: true, bubbles: true, cancelable: true })); });
        expect(handle.current!.isExpanded()).toBe(large);
        expect(document.activeElement, `${name} ${large}`).toBe(held);
      }
    }
  } finally { await view.done(); }
});

it("a new preview replaces the previous one; a kept preview stays; the editor is never replaced", async () => {
  fresh();
  const closed: string[] = [];
  const handle = createRef<WorkspaceHandle>();
  const view = await mount(<div />);
  const render = (outputs: string[]) => <TileWorkspace storageKey={KEY} ref={handle}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    {outputs.map(id => <WorkspaceTile key={id} id={`output:${id}`} title={id} onClose={reason => closed.push(`${id}:${reason ?? "user"}`)}>{id}</WorkspaceTile>)}
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(["a"])));
    await act(async () => view.root.render(render(["a", "b"])));
    expect(dock.api.panels.map(panel => panel.id).sort()).toEqual(["design", "output:b"]);
    expect(closed).toEqual(["a:replaced"]); // told apart from a close by the user: nothing else may take the front because of it
    await act(async () => handle.current!.pin("output:b"));
    await act(async () => view.root.render(render(["b", "c"])));
    expect(dock.api.panels.map(panel => panel.id).sort()).toEqual(["design", "output:b", "output:c"]);
  } finally { await view.done(); }
});

it("a document a run opened replaces only an earlier one a run opened, and a passive request brings it forward without the focus or Expand", async () => {
  fresh();
  stubWorkspaceSize(300, 200); // too small for a viewer: an ordinary request would expand it
  const closed: string[] = [];
  const view = await mount(<div />);
  const render = (outputs: string[], focus?: { id: string; sequence: number; passive?: boolean }) => <TileWorkspace storageKey={KEY} focusRequest={focus}>
    <WorkspaceTile id="design" title="Design"><button>in the editor</button></WorkspaceTile>
    {outputs.map(id => <WorkspaceTile key={id} id={`output:${id}`} title={id} viewer background={id.startsWith("run")} onClose={reason => closed.push(`${id}:${reason ?? "user"}`)}>{id}</WorkspaceTile>)}
  </TileWorkspace>;
  const frame = () => act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve(null)))); });
  try {
    await act(async () => view.root.render(render(["report"])));
    await act(async () => view.root.render(render(["report", "run1"])));
    expect(closed).toEqual([]); // the preview the user chose stays
    await act(async () => view.root.render(render(["report", "run1", "run2"])));
    expect(closed).toEqual(["run1:replaced"]);
    const focused = document.activeElement;
    await act(async () => view.root.render(render(["report", "run2"], { id: "output:run2", sequence: 1, passive: true })));
    await frame();
    expect(dock.api.activePanel?.id).toBe("output:run2");
    expect(document.activeElement).toBe(focused);
    expect(dock.api.maximizeGroup).not.toHaveBeenCalled();
  } finally { await view.done(); }
});

it("a document a run opened becomes the user's preview when it is asked for, and the user's older preview gives way", async () => {
  fresh();
  stubWorkspaceSize(1200, 800);
  const closed: string[] = [];
  const view = await mount(<div />);
  const render = (outputs: string[], asked: string[]) => <TileWorkspace storageKey={KEY}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    {outputs.map(id => <WorkspaceTile key={id} id={`output:${id}`} title={id} background={!asked.includes(id)} onClose={reason => closed.push(`${id}:${reason ?? "user"}`)}>{id}</WorkspaceTile>)}
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render(["wave1"], [])));
    await act(async () => view.root.render(render(["wave1"], ["wave1"]))); // opened from the notice
    await act(async () => view.root.render(render(["wave1", "wave2"], ["wave1"])));
    expect(closed).toEqual([]); // the second run takes nothing away that the user looks at
    await act(async () => view.root.render(render(["wave1", "wave2"], ["wave1", "wave2"])));
    expect(closed).toEqual(["wave1:replaced"]);
    expect(dock.api.panels.map(panel => panel.id).sort()).toEqual(["design", "output:wave2"]);
  } finally { await view.done(); }
});

it("a stage change keeps what the new stage had kept open and in the second column, for documents that arrive after it", async () => {
  fresh();
  stubWorkspaceSize(1600, 900);
  const review = layoutKey("project", "review");
  const side = { tabs: [] as string[], mode: "open" as const, size: 240 };
  localStorage.setItem(review, serializeSnapshot({ v: 2, regions: { left: side, right: side, bottom: side }, centre: [{ tabs: ["design", "output:a"] }, { tabs: ["output:b"] }], recent: [], pinned: ["output:a", "output:b"] } satisfies LayoutSnapshot));
  const closed: string[] = [];
  const view = await mount(<div />);
  const render = (stage: "write" | "review", outputs: string[]) => <TileWorkspace storageKey={stage === "write" ? KEY : review} preset={stage}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    {outputs.map(id => <WorkspaceTile key={id} id={`output:${id}`} title={id} onClose={() => closed.push(id)}>{id}</WorkspaceTile>)}
  </TileWorkspace>;
  try {
    await act(async () => view.root.render(render("write", [])));
    await act(async () => view.root.render(render("review", [])));
    await act(async () => view.root.render(render("review", ["a", "b"])));
    expect(closed).toEqual([]);
    expect(groupOf("output:b")).not.toBe(groupOf("output:a"));
  } finally { await view.done(); }
});

it("collapses the least recently used side region to a rail when the window is short, and keeps the others open", async () => {
  fresh();
  stubWorkspaceSize(700, 600);
  const view = await mount(<TileWorkspace storageKey={KEY}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
    <WorkspaceTile id="problems" title="Problems">Problems</WorkspaceTile>
  </TileWorkspace>);
  try {
    await act(async () => { await new Promise(resolve => window.requestAnimationFrame(() => resolve(null))); });
    const left = dock.state.edges.get("left")!; const right = dock.state.edges.get("right")!;
    expect(right.collapse).toHaveBeenCalled();
    expect(left.collapse).not.toHaveBeenCalled();
    expect(left.setSize).toHaveBeenCalledWith({ width: expect.any(Number) });
    expect(left.setSize.mock.calls.at(-1)![0].width).toBeGreaterThanOrEqual(200);
  } finally { await view.done(); }
});

it("refuses a split, a drop on a window edge and a move to another region, and allows reordering", async () => {
  fresh();
  const view = await mount(<TileWorkspace storageKey={KEY}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
  </TileWorkspace>);
  try {
    const attempt = (name: string, event: Record<string, unknown>) => {
      const preventDefault = vi.fn();
      dock.state.listeners.get(name)!.forEach(listener => listener({ preventDefault, getData: () => ({ groupId: "grid-1" }), ...event }));
      return preventDefault.mock.calls.length > 0;
    };
    const centre = dock.api.getGroup("grid-1"), left = dock.api.getGroup("region-left"), right = dock.api.getGroup("region-right");
    expect([attempt("overlay", { kind: "edge", position: "left", group: centre }), attempt("drop", { kind: "edge", position: "top", group: centre })]).toEqual([true, true]);
    expect(attempt("overlay", { kind: "content", position: "right", group: centre })).toBe(true);
    expect(attempt("drop", { kind: "tab", group: left })).toBe(true); // centre to left
    expect(attempt("drop", { kind: "tab", group: right })).toBe(true);
    expect(attempt("drop", { kind: "tab", group: centre })).toBe(false); // reordering inside the centre
    expect(attempt("drop", { kind: "content", position: "center", group: centre })).toBe(false);
    const dragGroup = vi.fn(); dock.state.listeners.get("dragGroup")!.forEach(listener => listener({ nativeEvent: { preventDefault: dragGroup } }));
    expect(dragGroup).toHaveBeenCalled();
  } finally { await view.done(); }
});

it("a place that refuses a dragged tab says so with the mouse and its colour, and once in words", async () => {
  fresh();
  const notices: string[] = [];
  const view = await mount(<TileWorkspace storageKey={KEY} onNotice={message => notices.push(message)}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
  </TileWorkspace>);
  try {
    const place = document.createElement("div"), own = document.createElement("div"); document.body.append(place, own);
    const left = Object.assign(Object.create(dock.api.getGroup("region-left")!), { element: place }), centre = Object.assign(Object.create(dock.api.getGroup("grid-1")!), { element: own });
    const over = (kind: string, group: unknown, position?: string) => {
      const dataTransfer = { dropEffect: "move" };
      dock.fire("overlay", { preventDefault: vi.fn(), getData: () => ({ groupId: "grid-1" }), kind, position, group, nativeEvent: { dataTransfer } });
      return dataTransfer.dropEffect;
    };
    const end = () => window.dispatchEvent(new Event("dragend"));
    expect(over("content", left, "center")).toBe("none");
    expect(place.classList.contains("drop-refused")).toBe(true);
    expect(over("tab", centre)).toBe("move");
    expect([place, own].some(element => element.classList.contains("drop-refused"))).toBe(false);
    end();
    expect(notices).toEqual([]);                                     // it was let go where it may go
    over("content", left, "center");
    own.dispatchEvent(new Event("dragover", { bubbles: true }));      // away from there, over something that is no place at all
    expect(place.classList.contains("drop-refused")).toBe(false);
    over("content", left, "center"); end(); over("content", left, "center"); end();
    expect(notices).toEqual(["A tab can be dragged only within its own part of the window. Use Move to in the panel menu."]);
    expect(place.classList.contains("drop-refused")).toBe(false);
    place.remove(); own.remove();
  } finally { await view.done(); }
});

it("saves the arrangement as layout version 2 and restores it; the old key only triggers one notice", async () => {
  fresh();
  const notices: string[] = [];
  localStorage.setItem(legacyLayoutKey("project"), "{\"grid\":{}}");
  const first = await mount(<TileWorkspace storageKey={KEY} legacyKey={legacyLayoutKey("project")} onNotice={message => notices.push(message)}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
  </TileWorkspace>);
  try {
    expect(notices).toHaveLength(1);
    expect(groupOf("overview")).toBe("region-right"); // the old layout was not read for geometry
    await act(async () => { dock.fire("layout", {}); await new Promise(resolve => setTimeout(resolve, 300)); });
    const saved = JSON.parse(localStorage.getItem(KEY)!) as LayoutSnapshot;
    expect(saved.v).toBe(2);
    expect(saved.regions.right.tabs).toEqual(["overview"]);
    expect(localStorage.getItem(legacyLayoutKey("project"))).toBe("{\"grid\":{}}"); // never deleted
  } finally { await first.done(); }

  fresh();
  const snapshot: LayoutSnapshot = {
    v: 2, recent: ["bottom"], pinned: [],
    regions: { left: { tabs: ["overview"], mode: "rail", size: 300 }, right: { tabs: [], mode: "open", size: 380 }, bottom: { tabs: ["explorer"], mode: "open", size: 200 } },
    centre: [{ tabs: ["design"] }],
  };
  localStorage.setItem(KEY, serializeSnapshot(snapshot));
  const second = await mount(<TileWorkspace storageKey={KEY} onNotice={message => notices.push(message)}>
    <WorkspaceTile id="design" title="Design">Design</WorkspaceTile>
    <WorkspaceTile id="explorer" title="Explorer">Explorer</WorkspaceTile>
    <WorkspaceTile id="overview" title="Overview">Overview</WorkspaceTile>
    <WorkspaceTile id="results" title="Results">Results</WorkspaceTile>
  </TileWorkspace>);
  try {
    expect(notices).toHaveLength(1); // a v2 layout exists: no second notice
    expect(groupOf("overview")).toBe("region-left"); // where the user put it
    expect(groupOf("explorer")).toBe("region-bottom");
    expect(groupOf("results")).toBe("region-right"); // new panel: its home region
  } finally { await second.done(); }
});
