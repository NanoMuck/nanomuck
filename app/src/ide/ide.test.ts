import { describe, expect, it } from "vitest";
import { filterCommands, scoreCommand, type IdeCommand } from "../components/CommandPalette";
import { groupHits } from "../components/FindInFiles";
import { validateRelativePath } from "../components/NameDialog";
import { terminalSocketUrl } from "../components/TerminalPanel";
import { DEFAULT_PREFERENCES, normalizePreferences } from "./preferences";

describe("IDE helpers", () => {
  it("ranks palette commands by subsequence match", () => {
    const run = () => undefined;
    const commands: IdeCommand[] = [
      { id: "a", group: "Run", label: "Build ASIC", run },
      { id: "b", group: "Terminal", label: "New terminal", run },
      { id: "c", group: "Tools", label: "Project build settings…", run },
    ];
    expect(scoreCommand("xyz", "Build ASIC")).toBeNull();
    expect(filterCommands(commands, "term")[0].id).toBe("b");
    expect(filterCommands(commands, "build")[0].id).toBe("a");
    expect(filterCommands(commands, "bset").map((command) => command.id)).toEqual(["c"]);
    expect(filterCommands(commands, "")).toHaveLength(3);
  });

  it("normalizes stored preferences", () => {
    expect(normalizePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(normalizePreferences({ editorFontSize: 99, tabSize: 0, autoSave: "always", wordWrap: "yes" }))
      .toMatchObject({ editorFontSize: 32, tabSize: 1, autoSave: "off", wordWrap: false });
  });

  it("validates explorer paths like the daemon", () => {
    expect(validateRelativePath("rtl/core.sv")).toBeNull();
    expect(validateRelativePath("../x")).toMatch(/'\.\.'/);
    expect(validateRelativePath("C:/x")).toMatch(/inside the project/);
    expect(validateRelativePath(".wafersmith/x")).toMatch(/internal/);
    expect(validateRelativePath("a//b")).toMatch(/empty/);
    expect(validateRelativePath("bad:name")).toMatch(/Windows/);
  });

  it("groups search hits and builds terminal socket URLs", () => {
    const grouped = groupHits([{ path: "a.sv", line: 1, column: 1, text: "x" }, { path: "b.sv", line: 2, column: 1, text: "y" }, { path: "a.sv", line: 3, column: 1, text: "z" }]);
    expect(grouped.map(([path, hits]) => [path, hits.length])).toEqual([["a.sv", 2], ["b.sv", 1]]);
    expect(terminalSocketUrl("term-1", "a+b", "ws://127.0.0.1:8765/ws/v1/events")).toBe("ws://127.0.0.1:8765/ws/v1/terminals/term-1?token=a%2Bb");
  });
});
