import { describe, expect, it, vi } from "vitest";
import { filterCommands } from "../components/CommandPalette";
import { SHORTCUTS as HELP_SHORTCUTS } from "../components/HelpDialog";
import { TOOL_STAGES } from "../components/ToolGuide";
import { stopRows } from "./askToStop";
import {
  COMMANDS, PANELS, SHORTCUTS, appMenu, closePanel, commandList, executeCommand, findCommand, homeOf, matchShortcut, openPanel, outputPanelId, paletteEntries,
  primaryAction, primaryMenu, projectMenu, togglePanel,
  type AppMenuNode, type CommandContext, type CommandState, type KeyEventLike, type PanelHost, type PanelId, type Region,
} from "./commands";

/**
 * Characterization of what every menu item, workflow action, rail button and shortcut did in App.tsx before the registry (docs/UI_DESIGN_V2.md
 * section 6, the first risk), plus the one rule of the registry: opening a panel mounts that panel and activates its tab in its home
 * region, and closes nothing else. The fake context records every verb; the fake host records every panel call.
 * Phase 3.1 replaced the menu bar, the workflow row and the rail by the menu button, the stage bar and the split primary button: the tests of
 * those three surfaces follow, and the commands they named (every one of them still a registry command) are tested as before.
 */
const closed = Object.fromEntries(PANELS.map(panel => [panel.id, false])) as Record<PanelId, boolean>;
const state = (patch: Partial<CommandState> = {}): CommandState => ({
  project: true, file: true, workspace: true, dirty: false, busy: false, domain: "digital", hasBench: true, benchTool: true, asic: true, design: true,
  chip: false, sdc: false, blocks: [], flowJob: "none", editor: true, outputActive: false, nativeVisible: false, trashed: false, selection: "",
  expanded: false, crossProbe: false, embedded: false, stage: "write", theme: "dark", palette: "mint", density: "comfortable", zoom: 100, canZoom: true, open: closed, ...patch,
});
const nothing = state({ project: false, file: false, workspace: false, hasBench: false, benchTool: false, asic: false, design: false, editor: false });

function fake(openPanels: PanelId[] = []) {
  const calls: string[] = [];
  const open = new Set<PanelId>(openPanels);
  const host: PanelHost = {
    isOpen: id => open.has(id),
    mount: id => { calls.push(`mount:${id}`); open.add(id); },
    unmount: id => { calls.push(`unmount:${id}`); open.delete(id); },
    activate: (id, home) => calls.push(`activate:${id}@${home}`),
  };
  // Every other verb of the context just records itself with its arguments.
  const context = new Proxy({ panels: host } as Record<string, unknown>, {
    get: (target, name) => name in target ? target[name as string] : (...args: unknown[]) => { calls.push(`${String(name)}(${args.map(value => JSON.stringify(value)).join(",")})`); },
  }) as unknown as CommandContext;
  return { calls, host, context, open };
}
const run = (id: string, patch: Partial<CommandState> = {}, args?: Parameters<typeof executeCommand>[2]) => {
  const { calls, context } = fake();
  const outcome = executeCommand(id, { state: state(patch), context }, args);
  return { outcome, calls };
};
const key = (event: Partial<KeyEventLike> & { key: string }): KeyEventLike => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...event });
type MenuRow = Extract<AppMenuNode, { kind: "item" }>;
type MenuSub = Extract<AppMenuNode, { kind: "submenu" }>;
/** Every command row of a menu tree, submenus included. */
const rows = (nodes: readonly AppMenuNode[]): MenuRow[] => nodes.flatMap(node => node.kind === "submenu" ? rows(node.items) : node.kind === "item" ? [node] : []);
const submenu = (nodes: readonly AppMenuNode[], label: string) => nodes.find((node): node is MenuSub => node.kind === "submenu" && node.label === label)!;
const labelsOf = (nodes: readonly AppMenuNode[]) => nodes.map(node => node.kind === "separator" ? "-" : node.label);

describe("panels and their home regions", () => {
  it("registers the 16 panels of View > Panels (Setup and health and Results replace four; Compare and Cross-probe are not panels), each with exactly one home among the four regions", () => {
    expect(PANELS).toHaveLength(16);
    expect(new Set(PANELS.map(panel => panel.id)).size).toBe(16);
    for (const merged of ["review", "readiness", "diagnostics"]) expect(PANELS.map(panel => panel.id as string)).not.toContain(merged);
    expect(PANELS.map(panel => panel.id)).not.toContain("cross-probe");
    expect(PANELS.map(panel => panel.id)).not.toContain("pinned");
    for (const panel of PANELS) expect(["left", "centre", "right", "bottom"]).toContain(panel.home);
  });
  it("follows the table of section 1", () => {
    const homes = (region: Region) => PANELS.filter(panel => panel.home === region).map(panel => panel.id);
    expect(homes("left")).toEqual(["explorer"]);
    for (const id of ["overview", "pipeline", "flow", "results"]) expect(homes("right")).toContain(id);
    expect(homes("bottom")).toEqual(["problems", "simulation", "terminal"]);
    for (const id of ["design", "native", "learning", "suite"]) expect(homes("centre")).toContain(id);
    // Section 6, "tiles that stop being peers": Setup and health sits with Results (Run review is a view of it); the on-demand tools are documents.
    for (const id of ["setup", "results"]) expect(homes("right")).toContain(id);
    for (const id of ["design-health", "characterization", "inference", "native"]) expect(homeOf(id)).toBe("centre");
  });
  it("puts every saved output in the centre, as a document", () => {
    expect(homeOf(outputPanelId("sim-1:waves/out.vcd"))).toBe("centre");
    expect(homeOf("something-unregistered")).toBe("centre");
  });
});

describe("openPanel: one panel, in its home region, and nothing else", () => {
  it.each(PANELS.map(panel => [panel.id, panel.home] as const))("opens %s by mounting it and activating its tab in %s", (id, home) => {
    const { host, calls } = fake();
    openPanel(host, id);
    expect(calls).toEqual([`mount:${id}`, `activate:${id}@${home}`]);
  });
  it("closes only the panel it names, and toggles by that panel's own state", () => {
    const { host, calls } = fake(["results"]);
    closePanel(host, "results");
    togglePanel(host, "results");
    togglePanel(host, "results");
    expect(calls).toEqual(["unmount:results", "mount:results", "activate:results@right", "unmount:results"]);
  });
  it("a toggle brings a panel that is open behind another tab to the front, and closes it when it is there", () => {
    const { host, calls } = fake(["problems"]);
    const front = new Set<string>();
    const seen = { ...host, isShown: (id: PanelId) => front.has(id), activate: (id: string, home: Region) => { front.add(id); host.activate(id, home); } };
    togglePanel(seen, "problems");
    togglePanel(seen, "problems");
    expect(calls).toEqual(["mount:problems", "activate:problems@bottom", "unmount:problems"]);
  });
  it("no command except the toggles closes a panel, even with every panel open and the busiest state", () => {
    const everything = state({ blocks: ["core"], flowJob: "asic", dirty: true, trashed: true, selection: "clk", outputActive: true, crossProbe: true, embedded: true,
      open: Object.fromEntries(PANELS.map(panel => [panel.id, true])) as Record<PanelId, boolean> });
    const toggles: Record<string, PanelId> = { "view.explorer": "explorer", "view.output": "simulation", "view.flow": "flow", "view.pipeline": "pipeline", "view.inference": "inference", "terminal.toggle": "terminal" };
    for (const command of [...commandList(everything), ...COMMANDS.filter(candidate => candidate.palette === false)]) {
      const { calls, context } = fake(PANELS.map(panel => panel.id));
      command.run(context, { job: "job-1", file: "a.sv", line: 3, step: null });
      const closes = calls.filter(call => call.startsWith("unmount:"));
      if (command.id.startsWith("panel.toggle.")) expect(closes).toEqual([`unmount:${command.id.slice("panel.toggle.".length)}`]);
      else if (toggles[command.id]) expect(closes).toEqual([`unmount:${toggles[command.id]}`]);
      else expect(closes, command.id).toEqual([]);
    }
  });
});

describe("every surface names real commands", () => {
  const withBlocks = state({ blocks: ["core", "sram"], flowJob: "asic", selection: "clk" });
  const known = (id: string) => expect(findCommand(id, withBlocks), id).toBeDefined();
  it("the menu button, the primary button and its menu, the project switcher and the shortcuts", () => {
    for (const node of rows(appMenu(withBlocks))) known(node.command);
    for (const node of rows(primaryMenu(withBlocks))) known(node.command);
    for (const node of rows(projectMenu(withBlocks))) known(node.command);
    known(primaryAction(withBlocks).command);
    for (const shortcut of SHORTCUTS) known(shortcut.command);
    for (const stage of ["write", "simulate", "build", "review"]) known(`stage.${stage}`);
    for (const panel of PANELS) { known(`panel.go.${panel.id}`); known(`panel.toggle.${panel.id}`); }
  });
  it("the Which tool when guide opens commands that exist and are listed in the palette", () => {
    const listed = new Set(paletteEntries({ state: withBlocks, context: fake().context }).map(entry => entry.id));
    for (const stage of TOOL_STAGES) for (const tool of stage.tools) if (tool.command) expect(listed.has(tool.command), tool.command).toBe(true);
  });
  it("ids are unique and every command carries keywords for the palette", () => {
    const ids = COMMANDS.map(command => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const command of COMMANDS) expect(command.keywords.length, command.id).toBeGreaterThan(0);
  });
  it("the older dashboard action names answer to the same commands", () => {
    expect(findCommand("tools.settings", withBlocks)?.id).toBe("project.settings");
    expect(findCommand("tools.design-health", withBlocks)?.id).toBe("view.design-health");
  });
});

describe("the menu button: File, Edit, Run, Tools, Terminal, View and Help", () => {
  it("holds File, Edit, Run, Tools, Terminal, View (Panels, Layout, Theme, Colours, Density, Zoom) and Help, and nothing else", () => {
    expect(labelsOf(appMenu(state()))).toEqual(["File", "Edit", "Run", "Tools", "Terminal", "-", "View", "Panels", "Layout", "Write", "Simulate", "Build", "Review", "Expand panel", "Reset this layout", "Latest gate schematic",
      "Theme", "Dark", "Soft light", "Light", "High contrast", "Match Windows", "Colours", "Density", "Comfortable", "Compact", "Zoom 100%", "Zoom in", "Zoom out", "Reset zoom", "-", "Help"]);
    expect(labelsOf(submenu(appMenu(state()), "Help").items)).toEqual(["Learn the IDE", "First run guide", "Build your first chip", "Troubleshooting", "Setup and health", "Create a diagnostic report", "Which tool when…", "Command palette", "Keyboard shortcuts", "About NanoMuck & tool versions"]);
  });
  it("File lists what one does with projects and files, and Save says why it cannot save", () => {
    const file = submenu(appMenu(state()), "File");
    expect(labelsOf(file.items)).toEqual(["New project", "Examples", "Open project…", "-", "Save file", "Add files…", "New file…", "New folder…", "Rename / move the open file…", "Restore last trashed item", "-",
      "Import RTL / FPGA → ASIC…", "Open a shared project (ZIP)…", "Share project…", "Close project"]);
    const save = (patch: Partial<CommandState>) => rows(submenu(appMenu(state(patch)), "File").items).find(node => node.command === "file.save");
    expect(save({})).toMatchObject({ shortcut: "Ctrl+S", reason: "No unsaved changes." });
    expect(save({ dirty: true })?.reason).toBe(true);
  });
  it("File offers the projects of the last times, when there are any", () => {
    const recent = [{ path: "C:/p/one.nanomuck", name: "One", folder: "C:/p" }];
    expect(rows(submenu(submenu(appMenu(state({ recent })), "File").items, "Recent projects").items).map(node => [node.command, node.label])).toEqual([["file.recent.0", "One, C:/p"]]);
    expect(submenu(appMenu(state()), "File").items.some(node => node.kind === "submenu")).toBe(false);
  });
  it("Edit, Run, Tools and Terminal hold what people look for there, and grey rows say why", () => {
    const labels = (name: string) => labelsOf(submenu(appMenu(state()), name).items);
    expect(labels("Edit")).toEqual(["Undo", "Redo", "Find", "Replace", "Go to line…", "Toggle comment", "Format document", "Select all", "Find in files…"]);
    const may = (id: string, patch: Partial<CommandState>) => { const now = state({ editor: false, ...patch }); return findCommand(id, now)!.enabled(now) === true; };
    expect(["edit.undo", "edit.redo", "edit.actions.find"].map(id => may(id, { drawing: true }))).toEqual([true, true, false]); // a drawing has its own steps, and nothing else of a text editor
    expect([may("edit.undo", {}), may("edit.undo", { drawing: true, outputActive: true }), may("edit.undo", { drawing: true, nativeVisible: true })]).toEqual([false, false, false]);
    expect(labels("Run")).toEqual(["Simulate RTL", "Check the timing before layout", "Build ASIC", "-", "Runs (all jobs of this project)", "Inspect ASIC run steps…", "Build experiments…", "Run options…"]);
    expect(labels("Tools").filter(label => label !== "-")).toHaveLength(11);
    expect(labels("Terminal")).toEqual(["New terminal", "Toggle terminal panel", "New terminal in the open file's folder", "New terminal in the latest ASIC run"]);
    for (const name of ["Edit", "Run", "Terminal"]) for (const node of rows(submenu(appMenu(nothing), name).items)) expect(node.reason, node.command).not.toBe(true);
  });
  it("Panels is one check per panel; a panel opens only where it can exist, and an open panel can always be closed", () => {
    const panels = rows(submenu(appMenu(state()), "Panels").items);
    expect(panels.map(node => node.label)).toEqual(PANELS.map(panel => panel.title));
    expect(panels.every(node => node.checked === false && node.command.startsWith("panel.toggle."))).toBe(true);
    const bare = rows(submenu(appMenu(nothing), "Panels").items);
    expect(bare.find(node => node.label === "Explorer")?.reason).toBe("Open a project first.");
    expect(bare.find(node => node.label === "Learn: first gates from NAND")?.reason).toBe(true);
    const open = rows(submenu(appMenu(state({ asic: false, open: { ...closed, flow: true } })), "Panels").items);
    expect(open.find(node => node.command === "panel.toggle.flow")).toMatchObject({ checked: true, reason: true });
    expect(open.find(node => node.command === "panel.toggle.pipeline")?.reason).toBe("This project has no chip build yet. Set it up in Project settings, part Digital ASIC build.");
  });
  it("Layout lists the four stages with a check on the current one, then Expand, Reset and the gate schematic", () => {
    const stages = (patch: Partial<CommandState>) => rows(appMenu(state(patch))).filter(node => node.command.startsWith("stage."));
    expect(stages({ stage: "build" }).map(node => [node.label, node.shortcut, node.checked])).toEqual([["Write", "Alt+1", false], ["Simulate", "Alt+2", false], ["Build", "Alt+3", true], ["Review", "Alt+4", false]]);
    expect(rows(appMenu(state({ expanded: true }))).find(node => node.command === "panel.expand")).toMatchObject({ label: "Restore panel size", shortcut: "Alt+M" });
    for (const node of rows(appMenu(nothing)).filter(candidate => candidate.command.startsWith("stage.") || ["panel.expand", "layout.reset", "view.gates"].includes(candidate.command))) expect(node.reason, node.command).toBe("Open a project first.");
    expect(rows(appMenu(state({ asic: false }))).find(node => node.command === "view.gates")?.reason).toBe("This project has no chip build yet. Set it up in Project settings, part Digital ASIC build.");
    expect(stages({ file: false, workspace: false }).map(node => node.reason)).toEqual(Array(4).fill("Open a file first."));
  });
  it("shows the theme and the density in force, and zoom only where the window can zoom", () => {
    const menu = rows(appMenu(state({ theme: "light", density: "compact", zoom: 125 })));
    expect(menu.filter(node => node.command.startsWith("view.theme.")).map(node => [node.label, node.checked])).toEqual([["Dark", false], ["Soft light", false], ["Light", true], ["High contrast", false], ["Match Windows", false]]);
    expect(menu.filter(node => node.command.startsWith("view.density.")).map(node => [node.label, node.checked])).toEqual([["Comfortable", false], ["Compact", true]]);
    expect(appMenu(state({ zoom: 125 })).some(node => node.kind === "heading" && node.label === "Zoom 125%")).toBe(true);
    expect(menu.filter(node => node.command.startsWith("view.zoom")).map(node => node.reason)).toEqual([true, true, true]);
    const browser = rows(appMenu(state({ canZoom: false }))).filter(node => node.command.startsWith("view.zoom"));
    expect(browser.map(node => node.reason)).toEqual(Array(3).fill("Zoom works in the desktop app. In a browser, use the browser zoom."));
    const at = (zoom: number, id: string) => findCommand(id, state({ zoom }))!.enabled(state({ zoom }));
    expect(at(150, "view.zoom-in")).toBe("Already at the largest size (150%).");
    expect(at(90, "view.zoom-out")).toBe("Already at the smallest size (90%).");
    expect(at(100, "view.zoom-reset")).toBe("Already at 100%.");
  });
  it("offers the seven colour families with a check on the one in force; high contrast has its own colours", () => {
    const colours = (patch: Partial<CommandState>) => rows(submenu(appMenu(state(patch)), "Colours").items);
    expect(colours({ palette: "rose" }).map(node => [node.label, node.checked, node.reason])).toEqual(["Mint", "Ocean", "Violet", "Paper", "Rose", "Graphite", "Christmas"].map(name => [name, name === "Rose", true]));
    for (const node of colours({})) expect(run(node.command).calls).toEqual([`setPalette("${node.label.toLowerCase()}")`]);
    expect(colours({ theme: "contrast" }).map(node => node.reason)).toEqual(Array(7).fill("High contrast has its own colours. Choose another theme first."));
    expect(run("view.colours.ocean", { theme: "contrast" }).calls).toEqual([]);
  });
  it("every row runs the command it names, and a command that cannot run changes nothing", () => {
    expect(run("stage.review").calls).toEqual(['selectStage("review")']);
    expect(run("view.theme.light").calls).toEqual(['setTheme("light")']);
    expect(run("view.density.compact").calls).toEqual(['setDensity("compact")']);
    expect(run("view.zoom-in").calls).toEqual(["zoomBy(1)"]);
    expect(run("view.zoom-out").calls).toEqual(["zoomBy(-1)"]);
    expect(run("view.zoom-reset", { zoom: 125 }).calls).toEqual(["zoomBy(0)"]);
    expect(run("stage.write", { workspace: false, file: false }).calls).toEqual([]);
    expect(run("view.zoom-in", { canZoom: false }).calls).toEqual([]);
    expect(run("layout.reset").calls).toEqual(['window("reset")']);
    expect(run("view.gates").calls).toEqual(["openLatestGates()"]);
    expect(run("file.new-project").calls).toEqual(["newProject()"]);
    expect(run("help.shortcuts").calls).toEqual(['openDialog("shortcuts")']);
  });
});

describe("what each command does when it runs", () => {
  const cases: [string, string[], Partial<CommandState>?][] = [
    ["file.new-project", ["newProject()"]], ["file.examples", ["newProject(true)"]], ["file.open", ["openProject()"]], ["file.close-project", ["closeProject()"]],
    ["file.save", ["save()"], { dirty: true }], ["file.add-files", ['fileOperation("add-files","root")']], ["file.new-file", ['fileOperation("new-file","root")']], ["file.new-folder", ['fileOperation("new-folder","root")']],
    ["file.rename", ['fileOperation("rename","open-file")']], ["file.trash", ['fileOperation("trash","open-file")']], ["file.restore", ["restoreTrashed()"], { trashed: true }], ["file.refresh", ["refreshFiles()"]], ["file.trash-list", ['openDialog("trash")']],
    ["file.import", ['openDialog("handoff")']], ["file.import-bundle", ['openDialog("bundle-import")']], ["file.share", ["shareProject()"]],
    ["edit.undo", ['editorAction("undo")']], ["edit.editor.action.gotoLine", ['editorAction("editor.action.gotoLine")']], ["edit.find-files", ['openDialog("find")']],
    ["view.explorer", ["mount:explorer", "activate:explorer@left"]], ["view.output", ["mount:simulation", "activate:simulation@bottom"]],
    ["view.flow", ["mount:flow", "activate:flow@right"]], ["view.pipeline", ["mount:pipeline", "activate:pipeline@right"]], ["view.inference", ["mount:inference", "activate:inference@centre"]],
    ["view.theme", ["cycleTheme()"]], ["view.overview", ["mount:overview", "activate:overview@right"]], ["view.problems", ['showDock("problems")']], ["view.runs", ['showDock("runs")']],
    ["view.font-up", ["changeEditorFont(1)"]], ["view.font-down", ["changeEditorFont(-1)"]], ["view.gates", ["openLatestGates()"]],
    ["run.primary", ["primaryRun()"]], ["run.asic", ["buildAsic()"]], ["run.timing", ['buildAsic({"toStep":"OpenROAD.STAPrePNR"})']], ["tools.timing", ['showCheck("timing",true)', "mount:characterization", "activate:characterization@centre"]], ["run.block.core", ['buildAsic({"block":"core"})'], { blocks: ["core"] }],
    ["run.layout-c", ['runLayout("transient")'], { postLayout: true }], ["run.layout-rc", ['runLayout("rc")'], { postLayout: true }],
    ["run.steps", ["inspectSteps()"], { flowJob: "asic" }], ["run.experiments", ["openExperiments()"]], ["run.options", ["openRunOptions()"]],
    ["tools.chip", ['openDialog("chip")']], ["tools.guide", ['openDialog("chip-guide")']], ["tools.nodes", ['openDialog("process-nodes")']], ["tools.sdc", ["createConstraints()"]],
    ["tools.tinytapeout", ['openDialog("tiny-tapeout")']], ["tools.hierarchy", ['openDialog("hierarchy")']], ["tools.waferspace", ['openDialog("wafer-space")']],
    ["ide.settings", ['openDialog("ide-settings")']], ["tools.updates", ['openDialog("updates")']], ["project.settings", ["openProjectSettings()"]],
    ["tools.runtime", ["openRuntimeSetup()"]], ["tools.recheck", ["recheckTools()"]], ["tools.readiness", ["openSetup()"]],
    ["tools.diagnostics", ['openDiagnostics("repair")']], ["tools.diagnostics-bundle", ['openDiagnostics("bundle")']],
    ["tools.suite", ["chooseTools()"]], ["tools.characterization", ["mount:characterization", "activate:characterization@centre"]],
    ["tools.signal-to-analog", ['openDialog("signal-to-analog")']],
    ["tools.lint", ['showCheck("lint")', "mount:characterization", "activate:characterization@centre"]],
    ...([["tools.conditions", "conditions"], ["tools.monte-carlo", "mc"], ["tools.cace", "cace"]] as const).map(([id, card]): [string, string[]] => [id, [`showCheck("${card}")`, "mount:characterization", "activate:characterization@centre"]]),
    ["tools.results", ['showResults("outputs")']], ["tools.run-review", ['showResults("review")']],
    ["tools.microfabrication", ['openDialog("microfabrication")']], ["tools.learning", ['openDialog("learn-nand")']],
    ["tools.xschem", ['launchTool("xschem")']], ["tools.magic", ['launchTool("magic")']], ["tools.klayout", ['launchTool("klayout")']], ["tools.openroad", ['launchTool("openroad")']],
    ["terminal.new", ['openTerminal("root")']], ["terminal.new-here", ['openTerminal("file-folder")']], ["terminal.new-run", ['openTerminal("latest-run")'], { flowJob: "asic" }],
    ["terminal.toggle", ["mount:terminal", "activate:terminal@bottom"]],
    ["help.learn", ['openDialog("learn")']], ["help.learn-step", ['openDialog("learn-step")']],
    ["help.tools", ['openDialog("tool-guide")']], ["help.shortcuts", ['openDialog("shortcuts")']], ["help.about", ['openDialog("about")']], ["palette.open", ['openDialog("palette")']],
    ["panel.expand", ['window("expand")']], ["panel.close", ['window("close")']], ["panel.popout", ['window("pop-out")']], ["panel.close-others", ['window("close-others")']], ["layout.reset", ['window("reset")']],
    ["view.inference-open", ["mount:inference", "activate:inference@centre"]], ["view.flow-open", ["mount:flow", "activate:flow@right"]], ["view.pipeline-open", ["mount:pipeline", "activate:pipeline@right"]],
    ["view.design-health", ["mount:design-health", "activate:design-health@centre", "refreshOverview()"]],
    ["tools.cross-probe", ["toggleCrossProbe()"]],
    ["view.split-output", ["splitOutput()"], { outputActive: true }], ["view.clear-selection", ["clearSelection()"], { selection: "clk" }],
    ["view.review-workspace", ["mount:results", "activate:results@right", 'showDock("problems")']],
  ];
  it.each(cases)("%s", (id, expected, patch) => {
    const { outcome, calls } = run(id, patch);
    expect(outcome).toBe(true);
    expect(calls).toEqual(expected);
  });
  it("opens the open file's panel set per project: Go to <panel> opens exactly that panel", () => {
    for (const panel of PANELS) {
      const { calls } = run(`panel.go.${panel.id}`, { embedded: true });
      expect(calls).toEqual([`mount:${panel.id}`, `activate:${panel.id}@${panel.home}`]);
    }
  });
  it("a command that cannot run changes nothing and says why", () => {
    for (const [id, reason] of [
      ["file.save", "No unsaved changes."], ["terminal.new", "Open a project to start a terminal."], ["terminal.toggle", "Open a project to start a terminal."],
      ["run.primary", "Open a project first."], ["tools.chip", "Open a project first."], ["panel.go.flow", "Open a project first."],
    ] as const) {
      const { calls, context } = fake();
      expect(executeCommand(id, { state: id === "file.save" ? state() : nothing, context })).toBe(reason);
      expect(calls).toEqual([]);
    }
    expect(executeCommand("no.such.command", { state: state(), context: fake().context })).toContain("Unknown command");
  });
  it("Focus editor is gone: Expand (Alt+M) is the one way to give a panel the whole workspace, and it closes nothing", () => {
    expect(findCommand("workspace.focus-editor", state())).toBeUndefined();
    expect(run("panel.expand").calls).toEqual(['window("expand")']);
  });
  it("opening a run's waveform opens that waveform and nothing else (it used to open Results and close the Overview)", () => {
    expect(run("run.open", {}, { job: "sim-1" }).calls).toEqual(['openRunOutput("sim-1")']);
    expect(run("run.outputs", {}, { job: "sim-1" }).calls).toEqual(['showResultsFor("sim-1")']);
    expect(run("open.file", {}, { file: "src/a.sv", line: 7 }).calls).toEqual(['openSource("src/a.sv",7)']);
    expect(run("open.file", {}, { file: "src/a.sv" }).calls).toEqual(['openSource("src/a.sv",1)']);
    expect(run("run.steps", { flowJob: "none" }, { job: "asic-1", step: "54-sta" }).calls).toEqual(['inspectJob("asic-1","54-sta")']);
    expect(run("drc.locations", {}, { job: "asic-1" }).calls).toEqual(['locateDrc("asic-1")']);
    expect(run("run.simulate").calls).toEqual(["simulate()"]);
    expect(run("run.build").calls).toEqual(["buildAsic()"]);
    expect(run("tools.layout").calls).toEqual(["showLayoutLab()"]);
    expect(run("tools.layout", {}, { layoutRun: "rc" }).calls).toEqual(['showLayoutLab("rc")']);
    expect(run("tools.analog").calls).toEqual(["showAnalogLab()"]);
    expect(run("run.layout-rc").calls).toEqual([]); // no test circuit for the drawing
    expect(run("run.log").calls).toEqual(["showSimulationLog()"]);
    expect(run("tools.native", { embedded: true }).calls).toEqual(["mount:native", "activate:native@centre"]);
    expect(run("tools.settings").calls).toEqual(["openProjectSettings()"]);
    expect(run("project.settings", {}, { section: "asic" }).calls).toEqual(['openProjectSettings("asic")']);
    expect(run("tools.blocks").calls).toEqual(['openProjectSettings("asic.macros")']); // the form for memories and finished blocks
    expect(run("tools.blocks", { asic: false }).outcome).toEqual(run("run.asic", { asic: false }).outcome);
    expect(run("tools.characterization", {}, { check: "formal" }).calls[0]).toBe('showCheck("formal")');
    expect(run("tools.lint", {}, { start: true }).calls[0]).toBe('showCheck("lint",true)'); // the button Check the code; the row of the palette only leads there
    expect(run("run.timing", { timing: false })).toEqual({ outcome: "This chip flow has no timing check before the layout.", calls: [] });
    expect([run("run.timing", { asic: false }).outcome, run("run.timing", { design: false }).outcome, run("run.timing", { busy: true }).outcome]).toEqual(["This project has no chip build yet. Set it up in Project settings, part Digital ASIC build.", "This project has no digital design.", "Another action is still running."]);
  });
});

describe("the top bar: the split primary button and the project switcher", () => {
  it("the primary names the project's own run, verb and object", () => {
    expect(primaryAction(state())).toEqual({ command: "run.primary", label: "Run simulation", reason: true });
    expect(primaryAction(state({ domain: "analog" })).label).toBe("Run SPICE");
    expect(primaryAction(state({ domain: "layout" })).label).toBe("Verify layout");
  });
  it("no menu has two rows, headings or lines with one id", () => {
    const recent = [0, 1, 2].map(n => ({ path: `C:/p/${n}/x.nanomuck`, name: `P${n}`, folder: `p/${n}` }));
    const runs = [{ id: "sim-1", kind: "simulation", status: "running" }, { id: "asic-1", kind: "asic_flow", status: "queued" }];
    type Rows = readonly { id: string; kind?: string; label?: string; items?: Rows }[];
    const twice = (menu: Rows, name: string): string[] => [...menu.map(node => node.id).filter((id, at, ids) => ids.indexOf(id) !== at).map(id => `${name}: ${id}`), ...menu.flatMap(node => node.items ? twice(node.items, `${name}, ${node.label}`) : [])];
    expect(twice([{ id: "a" }, { id: "b", label: "B", items: [{ id: "c" }, { id: "c", kind: "separator" }] }], "m")).toEqual(["m, B: c"]);
    for (const now of [nothing, state(), state({ recent, blocks: ["core", "sram"] }), state({ recent, domain: "layout", postLayout: true, chip: true, canZoom: false })]) {
      expect([...twice(appMenu(now) as Rows, "main menu"), ...twice(projectMenu(now) as Rows, "project")]).toEqual([]);
      for (const command of ["", "run.primary", "run.timing", "run.asic"]) expect(twice([...stopRows(runs, vi.fn()), ...primaryMenu(now, command ? { command } : undefined)] as Rows, `more runs, ${command}`)).toEqual([]);
    }
  });
  it("the primary says why it cannot run", () => {
    expect(primaryAction(nothing).reason).toBe("Open a project first.");
    expect(primaryAction(state({ busy: true })).reason).toBe("Another action is still running.");
    expect(primaryAction(state({ benchTool: false })).reason).toBe("The simulator for this project is not ready.");
  });
  it("its menu holds the other runs and Run options, each with the reason it cannot run", () => {
    expect(rows(primaryMenu(state({ domain: "layout", postLayout: true }))).map(node => node.command)).toEqual(expect.arrayContaining(["run.layout-c", "run.layout-rc"]));
    const menu = primaryMenu(state({ blocks: ["core"], flowJob: "none" }));
    expect(menu.map(node => node.kind === "item" ? [node.command, node.label, node.reason] : node.kind)).toEqual([
      ["run.timing", "Check the timing before layout", true], ["run.asic", "Build ASIC", true], ["run.block.core", "Build block core", true], ["run.steps", "Inspect ASIC run steps…", "Build the ASIC first; there are no run steps yet."],
      ["run.experiments", "Build experiments…", true], "separator", ["run.options", "Run options…", true],
    ]);
    expect(rows(primaryMenu(state({ asic: false }))).find(node => node.command === "run.asic")?.reason).toBe("This project has no chip build yet. Set it up in Project settings, part Digital ASIC build.");
    expect(rows(primaryMenu(nothing)).every(node => node.reason !== true)).toBe(true);
  });
  it("the project switcher starts, opens, imports and shares a project, and opens this project's settings", () => {
    expect(rows(projectMenu(state())).map(node => [node.command, node.label])).toEqual([
      ["file.new-project", "New project"], ["file.examples", "Examples"], ["file.open", "Open project…"], ["file.import", "Import RTL / FPGA → ASIC…"], ["file.import-bundle", "Open a shared project (ZIP)…"], ["file.share", "Share project…"], ["project.settings", "Project settings…"], ["file.close-project", "Close project"],
    ]);
    expect(rows(projectMenu(nothing)).map(node => node.reason)).toEqual([true, true, true, true, true, "Open a project first.", "Open a project first.", "Open a project first."]);
    // The projects that were open last stand above them, at most five, and the search finds them.
    const recent = Array.from({ length: 7 }, (_, n) => ({ path: `C:/p/${n}/x.nanomuck`, name: `P${n}`, folder: `p/${n}` }));
    expect(rows(projectMenu(state({ recent }))).slice(0, 6).map(node => [node.command, node.label])).toEqual([...[0, 1, 2, 3, 4].map(n => [`file.recent.${n}`, `P${n}, p/${n}`]), ["file.new-project", "New project"]]);
    const { context, calls } = fake();
    expect(paletteEntries({ state: state({ recent }), context }).filter(entry => entry.id.startsWith("file.recent.")).map(entry => entry.label)[1]).toBe("Open P1, p/1");
    expect(executeCommand("file.recent.1", { state: state({ recent }), context })).toBe(true);
    expect(calls).toEqual(['openRecent("C:/p/1/x.nanomuck")']);
  });
});

describe("keyboard shortcuts", () => {
  const cases: [string, Partial<KeyEventLike> & { key: string }, string | undefined][] = [
    ["Ctrl+S", { key: "s", ctrlKey: true }, "file.save"], ["Cmd+S", { key: "S", metaKey: true }, "file.save"],
    ["Ctrl+Shift+P", { key: "P", ctrlKey: true, shiftKey: true }, "palette.open"], ["F1", { key: "F1" }, "palette.open"],
    ["Ctrl+,", { key: ",", ctrlKey: true }, "ide.settings"],
    ["Ctrl+`", { key: "`", code: "Backquote", ctrlKey: true }, "terminal.toggle"], ["Ctrl+Shift+`", { key: "~", code: "Backquote", ctrlKey: true, shiftKey: true }, "terminal.new"],
    ["Ctrl+Shift+F", { key: "F", ctrlKey: true, shiftKey: true }, "edit.find-files"], ["Ctrl+Shift+M", { key: "M", ctrlKey: true, shiftKey: true }, "panel.toggle.problems"],
    ["Ctrl+Shift+H", { key: "H", ctrlKey: true, shiftKey: true }, "tools.hierarchy"], ["Ctrl+B", { key: "b", ctrlKey: true }, "view.explorer"],
    ["F5", { key: "F5" }, "run.primary"],
    ["Alt+1", { key: "1", code: "Digit1", altKey: true }, "stage.write"], ["Alt+2", { key: "2", code: "Digit2", altKey: true }, "stage.simulate"],
    ["Alt+3", { key: "3", code: "Digit3", altKey: true }, "stage.build"], ["Alt+4", { key: "4", code: "Digit4", altKey: true }, "stage.review"],
    ["Ctrl+Alt+1 (AltGr) is left alone", { key: "1", code: "Digit1", altKey: true, ctrlKey: true }, undefined], ["Alt+Shift+1 is left alone", { key: "!", code: "Digit1", altKey: true, shiftKey: true }, undefined],
    ["Ctrl+=", { key: "=", ctrlKey: true }, "view.zoom-in"], ["Ctrl++", { key: "+", ctrlKey: true, shiftKey: true }, "view.zoom-in"], ["Ctrl+-", { key: "-", ctrlKey: true }, "view.zoom-out"], ["Ctrl+0", { key: "0", ctrlKey: true }, "view.zoom-reset"],
    ["Ctrl+Shift+B is not Explorer", { key: "B", ctrlKey: true, shiftKey: true }, undefined], ["plain s", { key: "s" }, undefined],
    ["Ctrl+M belongs to the workspace and the text", { key: "m", ctrlKey: true }, undefined], ["Alt+M belongs to the workspace", { key: "m", altKey: true }, undefined],
    ["Shift+Alt+F", { key: "F", altKey: true, shiftKey: true }, "edit.editor.action.formatDocument"],
    ["Ctrl+F is Monaco's", { key: "f", ctrlKey: true }, undefined],
  ];
  it.each(cases)("%s", (_name, event, command) => { expect(matchShortcut(key(event))?.command).toBe(command); });
  it("the terminal shortcuts, F5 and Format document say why they did nothing; the others stay silent", () => {
    expect(SHORTCUTS.filter(shortcut => shortcut.explain).map(shortcut => shortcut.keys)).toEqual(["Ctrl+Shift+`", "Ctrl+`", "F5", "Shift+Alt+F"]);
    expect(executeCommand("run.primary", { state: state({ busy: true }), context: fake().context })).toBe("Another action is still running.");
    expect(executeCommand("terminal.new", { state: nothing, context: fake().context })).toBe("Open a project to start a terminal.");
  });
  it("the zoom keys are left to the browser when the window has no zoom of its own", () => {
    expect(SHORTCUTS.filter(shortcut => shortcut.native).map(shortcut => shortcut.keys)).toEqual(["Ctrl+=", "Ctrl+-", "Ctrl+0"]);
  });
  it("every shortcut is in the Keyboard shortcuts help", () => {
    const documented = new Set(HELP_SHORTCUTS.flatMap(([keys]) => keys.split(" / ")));
    for (const shortcut of SHORTCUTS) expect(documented.has(shortcut.keys), shortcut.keys).toBe(true);
  });
  it("Format document is grey for a file without a formatter and says why, in the menu, in the search and with its key", () => {
    const why = "There is no formatter for Verilog files yet.", verilog = state({ format: why }), id = "edit.editor.action.formatDocument";
    expect(rows(appMenu(verilog)).find(node => node.command === id)).toMatchObject({ reason: why });
    expect(paletteEntries({ state: verilog, context: fake().context }).find(entry => entry.id === id)).toMatchObject({ reason: why });
    expect(run(id, { format: why })).toEqual({ outcome: why, calls: [] });
    expect(run(id, { format: why, editor: false }).outcome).toBe("Open a text file in the editor first.");
    expect(run(id, { format: true }).calls).toEqual(['editorAction("editor.action.formatDocument")']);
  });
  it("F5 runs the primary action only when it can run", () => {
    expect(run("run.primary").calls).toEqual(["primaryRun()"]);
    expect(run("run.primary", { busy: true }).calls).toEqual([]);
    expect(run("run.primary", { benchTool: false }).calls).toEqual([]);
  });
});

describe("the palette keeps what the workflow menus said", () => {
  it("carries the one-line description of each former workflow action, and of each stage", () => {
    const list = paletteEntries({ state: state({ selection: "clk" }), context: fake().context });
    expect(list.find(entry => entry.id === "tools.results")).toMatchObject({ group: "Inspect", description: "Reopen waveforms, layouts and reports without rerunning" });
    expect(list.find(entry => entry.id === "view.pipeline-open")).toMatchObject({ group: "Implement", description: "Run RTL to GDSII and reopen what every stage did, with the layout it produced" });
    expect(list.find(entry => entry.id === "tools.cross-probe")?.description).toBe("Inspect selected signal: clk");
    expect(list.find(entry => entry.id === "stage.build")).toMatchObject({ group: "Stage", shortcut: "Alt+3", description: "Show the panels for turning the design into a chip layout." });
  });
  it("lists what a project cannot have as disabled with the reason, not as a dead end that opens", () => {
    const list = paletteEntries({ state: state({ design: false, asic: false }), context: fake().context });
    expect(list.find(entry => entry.id === "view.inference-open")).toMatchObject({ enabled: false, reason: "This project has no digital design." });
    expect(list.find(entry => entry.id === "view.flow-open")).toMatchObject({ enabled: false, reason: "This project has no digital design." }); // a chip build needs Verilog
  });
  it("disables every described command while no project is open", () => {
    const described = paletteEntries({ state: nothing, context: fake().context }).filter(entry => entry.description && ["Design", "Verify", "Implement", "Inspect"].includes(entry.group));
    expect(described.length).toBeGreaterThanOrEqual(14);
    for (const entry of described) expect(entry.enabled, entry.id).toBe(false);
  });
});

describe("the command palette", () => {
  const entries = (patch: Partial<CommandState> = {}) => paletteEntries({ state: state(patch), context: fake().context });
  it("lists every command once, with the title of the surface that always won: panels, windows, workflow, then the rest", () => {
    const list = entries({ blocks: ["core"] });
    expect(new Set(list.map(entry => entry.id)).size).toBe(list.length);
    expect(list.slice(0, PANELS.length).map(entry => entry.label)).toEqual(PANELS.map(panel => `Go to ${panel.title}`));
    expect(list.find(entry => entry.id === "project.settings")).toMatchObject({ group: "Design", label: "Project settings" });
    expect(list.find(entry => entry.id === "tools.chip")).toMatchObject({ group: "Implement", label: "Chip & pads" });
    expect(list.find(entry => entry.id === "view.problems")).toMatchObject({ group: "Verify", shortcut: "Ctrl+Shift+M" });
    expect(list.find(entry => entry.id === "run.primary")?.label).toBe("Simulate RTL");
    expect(list.map(entry => entry.id).slice(list.findIndex(entry => entry.id === "run.asic"))).toContain("run.block.core");
    expect(list.find(entry => entry.id === "run.block.core")?.label).toBe("Build block core");
  });
  it("does not list the actions the dashboard sends or the View > Panels checks", () => {
    const ids = entries().map(entry => entry.id);
    for (const hidden of ["open.file", "run.simulate", "run.outputs", "run.open", "workspace.focus-editor", "palette.open", "panel.toggle.results"]) expect(ids).not.toContain(hidden);
  });
  it("finds the checks of an analog circuit by their names and by what they change", () => {
    for (const domain of ["digital", "analog", "layout"] as const) {
      const first = (query: string) => filterCommands(entries({ domain }), query)[0]?.id;
      expect(["hot", "hot, cold", "Test hot, cold, slow, fast", "corners", "temperature", "worst case"].map(first)).toEqual(Array(6).fill("tools.conditions"));
      expect(["monte", "Monte Carlo", "mismatch"].map(first)).toEqual(Array(3).fill("tools.monte-carlo")); expect(["cace", "datasheet"].map(first)).toEqual(Array(2).fill("tools.cace"));
    }
    expect(paletteEntries({ state: nothing, context: fake().context }).find(entry => entry.id === "tools.conditions")).toMatchObject({ enabled: false, reason: "Open a project first." });
  });
  it("lists the RTL simulation beside a circuit or a layout, where the big button can ask for it", () => {
    for (const domain of ["analog", "layout"] as const) expect(filterCommands(entries({ domain }), "Simulate RTL")[0]).toMatchObject({ id: "run.simulate", enabled: true });
    expect(filterCommands(entries({ domain: "analog", busy: true }), "Simulate RTL")[0]).toMatchObject({ id: "run.simulate", reason: "Another action is still running." });
    expect(entries({ domain: "analog", design: false }).map(entry => entry.id)).not.toContain("run.simulate");
  });
  it("a project without a chip build finds the way to one, and each refused row names it", () => {
    const list = entries({ asic: false }), way = list.find(entry => entry.id === "project.chip-build");
    expect(way).toMatchObject({ label: "Set up the chip build…", enabled: true });
    expect(filterCommands(list, "chip build")[0]!.id).toBe("project.chip-build");
    for (const id of ["view.flow-open", "view.pipeline-open", "run.asic", "run.timing", "tools.blocks", "tools.waferspace"])
      expect(list.find(entry => entry.id === id)?.reason, id).toBe("This project has no chip build yet. Set it up in Project settings, part Digital ASIC build.");
    expect(run("project.chip-build", { asic: false }).calls).toEqual(['openProjectSettings("asic")']);
    for (const patch of [{}, { asic: false, design: false }, { project: false, asic: false }]) expect(entries(patch).map(entry => entry.id)).not.toContain("project.chip-build");
  });
  it("offers the second simulator by its name, in a project with a testbench", () => {
    expect(filterCommands(entries(), "Icarus")[0]).toMatchObject({ id: "run.simulate.icarus", label: "Simulate with Icarus Verilog", enabled: true });
    expect(run("run.simulate.icarus").calls).toEqual(['simulate("iverilog")']);
    expect(run("run.simulate.icarus", { busy: true }).calls).toEqual([]);
    for (const patch of [{ hasBench: false }, { design: false }]) expect(entries(patch).map(entry => entry.id)).not.toContain("run.simulate.icarus");
  });
  it("names the run of several tests by all of them, and runs the failed ones again only when there are some", () => {
    const list = entries({ tests: true, failedTests: true });
    expect(list.find(entry => entry.id === "run.primary")?.label).toBe("Run all tests");
    expect(list.find(entry => entry.id === "run.failedTests")).toMatchObject({ label: "Run failed tests again", enabled: true });
    expect(run("run.failedTests", { tests: true, failedTests: true }).calls).toEqual(["runFailedTests()"]);
    expect(run("run.failedTests", { tests: true })).toEqual({ outcome: "No test has failed.", calls: [] });
    expect(run("run.failedTests", { tests: true, failedTests: true, busy: true }).calls).toEqual([]);
    expect(entries({ domain: "analog", tests: true }).filter(entry => ["run.primary", "run.simulate"].includes(entry.id)).map(entry => entry.label)).toEqual(["Run SPICE", "Run all tests"]);
    expect(entries().map(entry => entry.id)).not.toContain("run.failedTests"); // one test: nothing new
  });
  it("has a window for one test: the search finds it in a project with a test, and the Run menu has it only with several", () => {
    const rows = (patch: Partial<CommandState>) => { const menu = appMenu(state(patch)).find(node => node.kind === "submenu" && node.label === "Run") as Extract<AppMenuNode, { kind: "submenu" }>; return menu.items.flatMap(item => item.kind === "item" ? [item.command] : []); };
    const added = ["run.addTest", "run.editTest"];
    expect(rows({ hasTest: true })).toEqual(rows({}));
    expect(rows({ hasTest: true, tests: true })).toEqual([...rows({}), ...added]);
    expect(entries({ hasTest: true }).filter(entry => added.includes(entry.id)).map(entry => [entry.label, entry.enabled])).toEqual([["Add another test…", true], ["Change the test…", true]]);
    for (const id of added) expect([entries().some(entry => entry.id === id), run(id).outcome]).toEqual([false, "This project has no test yet. Press + in the Explorer and choose Testbench."]);
    expect([run("run.addTest", { hasTest: true }).calls, run("run.editTest", { hasTest: true }).calls]).toEqual([["addTest()"], ["editTest()"]]);
  });
  it("finds a command by its keywords, below a match in its label", () => {
    const list = entries();
    expect(filterCommands(list, "pad ring").map(entry => entry.id)).toContain("tools.chip");
    expect(filterCommands(list, "waveform").map(entry => entry.id)).toContain("tools.results");
    expect(filterCommands(list, "chip")[0].label).toMatch(/[Cc]hip/);
  });
  it("marks a command it cannot run as disabled with its reason, and running one carries the reason to the notice", () => {
    const { calls, context } = fake();
    const list = paletteEntries({ state: nothing, context });
    const save = list.find(entry => entry.id === "file.save")!;
    expect(save).toMatchObject({ enabled: false, reason: "No unsaved changes." });
    save.run();
    expect(calls).toEqual(['notify("No unsaved changes.")']);
    expect(list.find(entry => entry.id === "ide.settings")).toMatchObject({ enabled: true });
  });
});
