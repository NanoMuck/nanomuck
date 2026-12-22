import { describe, expect, it } from "vitest";
import { filterCommands } from "../components/CommandPalette";
import { PANELS, paletteEntries, type CommandContext, type CommandState, type PanelId } from "./commands";
import { buildStarter, starterPreset, WORKFLOWS } from "./projectStarter";
import { starterDocs } from "./starterDocs";

const open = Object.fromEntries(PANELS.map(panel => [panel.id, false])) as Record<PanelId, boolean>;
const domain = (name: string): CommandState["domain"] => name === "analog" ? "analog" : name === "layout" ? "layout" : "digital";
const state = (name: string): CommandState => ({
  project: true, file: true, workspace: true, dirty: false, busy: false, domain: domain(name), hasBench: true, benchTool: true, asic: true, design: true,
  inferenceLab: false, chip: false, sdc: false, blocks: [], flowJob: null, editor: true, outputActive: false, nativeVisible: false, trashed: false, selection: null,
  expanded: false, crossProbe: false, embedded: true, stage: "write", theme: "dark", palette: "mint", density: "comfortable", zoom: 100, canZoom: true, open,
} as unknown as CommandState);
const make = (name: string, physical = name === "digital") => {
  const plan = buildStarter({ top: "blink", clockNs: 10, physical, files: starterPreset(name, "blink") });
  const [readme, guide] = starterDocs("Traffic Light", plan);
  return { plan, readme: readme!.content, guide: guide!.content };
};

describe("the README and the GUIDE of a project of one's own", () => {
  it.each(Object.keys(WORKFLOWS))("%s: names every file that is made and none that is not, and no example", name => {
    const { plan, readme, guide } = make(name), made = plan.files.map(file => file.path);
    expect(readme.startsWith("# Traffic Light\n")).toBe(true);
    for (const path of made) expect(readme).toContain(`\`${path}\``);
    for (const [, path] of `${readme}${guide}`.matchAll(/`([\w./-]+\.\w+)`/g)) expect([...made, ".nanomuck"], path).toContain(path);
    expect(`${readme}${guide}`).not.toMatch(/my_design|Counter Lab|Empty project/);
    expect(guide).toMatch(/\n1\. /);
  });

  it.each(Object.keys(WORKFLOWS))("%s: what is printed bold is a button or is found by the search", name => {
    const { guide } = make(name), known = ["Problems", "Add files", "Learn the IDE"];
    for (const [, words] of guide.matchAll(/\*\*([^*]+)\*\*/g)) {
      if (known.includes(words!)) continue;
      const found = filterCommands(paletteEntries({ state: state(name), context: {} as CommandContext }), words!);
      expect(found.length, words).toBeGreaterThan(0);
    }
  });

  it("speaks of a circuit and Run SPICE in an analog project, and of the drawing in a layout project", () => {
    expect(make("analog").guide).toContain("Press **Run SPICE**");
    expect(make("analog").guide).not.toMatch(/F5|waveform/);
    expect(make("layout").guide).toContain("**Check the layout**");
    expect(make("digital").guide).toContain("**Build chip**");
    expect(make("digital", false).guide).not.toContain("**Build chip**");
  });

  it("writes a name with signs of the text format as it is", () => {
    const [readme] = starterDocs("A*b  [c]", { files: [], settings: {} });
    expect(readme!.content.split("\n")[0]).toBe("# A\\*b \\[c\\]");
  });
});
