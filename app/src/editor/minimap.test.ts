import { describe, expect, it } from "vitest";
import { minimapOptions } from "./minimap";

const sources = import.meta.glob(["../**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("editor minimaps", () => {
  it("never write a module's first line as a section header", () => {
    expect(minimapOptions(true)).toEqual({ enabled: true, showRegionSectionHeaders: false });
    expect(minimapOptions(false)).toEqual({ enabled: false, showRegionSectionHeaders: false });
  });

  it("take their options from one place, in every editor", () => {
    const literal = Object.entries(sources).filter(([, text]) => /minimap:\s*\{/.test(text)).map(([path]) => path);
    expect(literal).toEqual([]);
    expect(Object.values(sources).filter(text => text.includes("minimap: minimapOptions(")).length).toBeGreaterThanOrEqual(6);
  });
});
