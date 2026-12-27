import { expect, it } from "vitest";
import { filterCommands } from "../components/CommandPalette";
import { PANELS, paletteEntries, type CommandContext, type CommandState, type PanelId } from "./commands";

const open = Object.fromEntries(PANELS.map(panel => [panel.id, false])) as Record<PanelId, boolean>;
const state: CommandState = {
  project: true, file: true, workspace: true, dirty: true, busy: false, domain: "digital", hasBench: true, benchTool: true, asic: true, design: true,
  chip: false, sdc: false, blocks: ["core"], flowJob: "asic", editor: true, outputActive: true, nativeVisible: false, trashed: true, selection: "clk",
  expanded: false, crossProbe: false, embedded: true, stage: "write", theme: "dark", palette: "mint", density: "comfortable", zoom: 110, canZoom: true, open,
};
const list = paletteEntries({ state, context: {} as CommandContext });

/** What people type who do not know the program's names yet, and the row that has to come first. */
const WORDS: Record<string, string> = {
  "lint": "tools.lint", "check the code": "tools.lint", "mistakes": "tools.lint",
  "cantilever": "tools.microfabrication", "nanowires": "tools.microfabrication", "coating": "tools.microfabrication", "electron beam": "tools.microfabrication",
  "mask": "tools.microfabrication", "litho": "tools.microfabrication", "calculator": "tools.microfabrication",
  "power": "tools.run-review", "area": "tools.run-review", "slack": "tools.timing", "frequency": "tools.sdc", "clock speed": "tools.sdc",
  "memory": "tools.blocks", "sram": "tools.blocks", "ram": "tools.blocks", "block": "tools.blocks", "macro": "tools.blocks", "blocks": "tools.blocks", "memories": "tools.blocks",
  "gds": "view.pipeline-open", "submit": "tools.tinytapeout", "tape out": "tools.tinytapeout", "floorplan": "tools.chip",
  "play": "run.primary", "dark mode": "view.theme", "colour": "view.theme", "license": "help.about", "update": "tools.updates", "delete": "file.trash", "zip": "file.import-bundle",
};

it("finds the place for the words that people use", () => {
  const wrong = Object.entries(WORDS).map(([typed, id]) => [typed, id, filterCommands(list, typed)[0]?.id]).filter(([, id, found]) => id !== found);
  expect(wrong).toEqual([]);
});
it("shows the form for memories and finished blocks also beside a title that has the word", () => {
  expect(filterCommands(list, "macros").map(({ id }) => id)).toContain("tools.blocks");
});
