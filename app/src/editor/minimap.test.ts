import { describe, expect, it } from "vitest";
import { editorOptionsFor, minimapOptions } from "./minimap";

const sources = import.meta.glob(["../**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("editor minimaps", () => {
  it("never write a module's first line as a section header", () => {
    expect(minimapOptions(true)).toEqual({ enabled: true, showRegionSectionHeaders: false });
    expect(minimapOptions(false)).toEqual({ enabled: false, showRegionSectionHeaders: false });
  });

  it("take their options from one place, in every editor", () => {
    const literal = Object.entries(sources).filter(([, text]) => /minimap:\s*\{/.test(text)).map(([path]) => path);
    expect(literal).toEqual([]);
    // Every file that shows an editor takes them. The two files that only wrap one hand on what they get.
    const shows = Object.entries(sources).filter(([path, text]) => /<(?:Editor|DiffEditor|SourceEditor|SideFile)\s/.test(text) && !/\/(?:SourceEditor|SideFile)\.tsx$/.test(path));
    expect(shows.length).toBeGreaterThanOrEqual(5);
    expect(shows.filter(([, text]) => !/minimap: minimapOptions\(|\.\.\.editorOptionsFor\(/.test(text)).map(([path]) => path)).toEqual([]);
  });
});

it("wraps a text to read and closes no single quote in Verilog, whatever the settings are", () => {
  const settings = { wordWrap: false, minimap: true };
  expect(editorOptionsFor("docs/design.md", settings)).toMatchObject({ wordWrap: "on", minimap: { enabled: false } });
  expect(editorOptionsFor("rtl/top.sv", settings)).toMatchObject({ wordWrap: "off", minimap: { enabled: true }, autoClosingQuotes: "never", autoSurround: "brackets" });
  expect(editorOptionsFor("tb/run.cir", { wordWrap: true, minimap: false })).toEqual({ wordWrap: "on", minimap: minimapOptions(false), dropIntoEditor: { enabled: false }, colorDecorators: false });
  // A tab that is let go over the text must not move the cursor there.
  for (const path of ["docs/design.md", "rtl/top.sv"]) expect(editorOptionsFor(path, settings).dropIntoEditor, path).toEqual({ enabled: false });
});
