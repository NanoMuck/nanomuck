import { describe, expect, it } from "vitest";
import { LIST_POPOVER_BELOW, RAW_LIMIT_CHARS, VIEWER_MINIMUM, clipRaw, listPlacement, outputKind, probePlacement, sizeWords, viewerFits, viewerLine } from "./viewers";
import { MINIMUM } from "./regions";

describe("the viewer minimum (section 1: at least 360 x 240 or it opens Expanded)", () => {
  it("is the centre column minimum", () => {
    expect(VIEWER_MINIMUM).toEqual({ width: MINIMUM.column, height: MINIMUM.centreHeight });
    expect(VIEWER_MINIMUM).toEqual({ width: 360, height: 240 });
  });
  it("fits at exactly the minimum and not a pixel below, on either axis", () => {
    expect(viewerFits({ width: 360, height: 240 })).toBe(true);
    expect(viewerFits({ width: 359, height: 240 })).toBe(false);
    expect(viewerFits({ width: 360, height: 239 })).toBe(false);
    expect(viewerFits({ width: 1400, height: 700 })).toBe(true);
  });
  it("never calls an unmeasured box too small (a hidden window reports 0 x 0)", () => {
    expect(viewerFits({ width: 0, height: 0 })).toBe(true);
    expect(viewerFits({ width: 0, height: 500 })).toBe(true);
    expect(viewerFits({ width: Number.NaN, height: 500 })).toBe(true);
  });
});

describe("where the references of a signal stand (they must not take the height of the waves)", () => {
  it("is beside the drawing from 720 px and below it when narrower, and unknown counts as wide", () => {
    expect([720, 1100, 0].map(probePlacement)).toEqual(["beside", "beside", "beside"]);
    expect([719, 480].map(probePlacement)).toEqual(["below", "below"]);
  });
});

describe("where a list sits (a popover under 480 px)", () => {
  it("is beside the drawing from 480 px and a popover below, and unknown counts as wide", () => {
    expect(LIST_POPOVER_BELOW).toBe(480);
    expect(listPlacement(480)).toBe("beside");
    expect(listPlacement(479)).toBe("popover");
    expect(listPlacement(360)).toBe("popover");
    expect(listPlacement(0)).toBe("beside");
  });
});

describe("run, file and time on one line", () => {
  it("joins what is known with a middle dot, in the one date form", () => {
    const line = viewerLine({ run: "build-12", file: "counter.vcd", time: new Date(2026, 10, 25, 12, 5) });
    expect(line).toBe("Run build-12 · counter.vcd · 25 Nov 12:05");
  });
  it("does not say 'Run Earlier run': an earlier run's name already begins that way", () => {
    expect(viewerLine({ run: "Earlier run · p · ASIC build (asic-1)", file: "max.rpt" })).toBe("Earlier run · p · ASIC build (asic-1) · max.rpt");
  });
  it("leaves out what is missing (a project file has no run and no time)", () => {
    expect(viewerLine({ file: "src/top.nl.v" })).toBe("src/top.nl.v");
    expect(viewerLine({ run: null, file: "a.gds", time: "not a date" })).toBe("a.gds");
  });
});

describe("raw output is clipped before it freezes the window", () => {
  it("returns short text whole", () => {
    expect(clipRaw("abc")).toEqual({ text: "abc", clipped: false, total: 3 });
  });
  it("cuts long text at a line end and reports the total", () => {
    const line = "x".repeat(99) + "\n";
    const text = line.repeat(Math.ceil(RAW_LIMIT_CHARS / 100) + 50);
    const clipped = clipRaw(text);
    expect(clipped.clipped).toBe(true);
    expect(clipped.total).toBe(text.length);
    expect(clipped.text.length).toBeLessThanOrEqual(RAW_LIMIT_CHARS);
    expect(clipped.text.endsWith("x")).toBe(true); // the cut is before a newline, never in the middle of a line
    expect(text.startsWith(clipped.text)).toBe(true);
  });
  it("cuts a single enormous line at the limit", () => {
    const clipped = clipRaw("y".repeat(1000), 100);
    expect(clipped).toMatchObject({ clipped: true, total: 1000 });
    expect(clipped.text).toHaveLength(100);
  });
  it("says sizes in KB and MB", () => {
    expect(sizeWords(10)).toBe("1 KB");
    expect(sizeWords(256 * 1024)).toBe("256 KB");
    expect(sizeWords(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});

describe("which viewer shows a saved output", () => {
  const kind = (name: string, mediaType: string, evidence = false) => outputKind({ name, mediaType }, evidence);
  it("follows the media type and the file name, as the output viewer did", () => {
    expect(kind("counter.vcd", "application/vnd.vcd")).toBe("waveform");
    expect(kind("dump.vcd", "text/plain")).toBe("waveform");
    expect(kind("waveforms.csv", "text/csv")).toBe("analog");
    expect(kind("x.csv", "text/csv; profile=waveform")).toBe("analog");
    expect(kind("top.nl.v", "text/plain")).toBe("netlist");
    expect(kind("monte-carlo.json", "application/json")).toBe("data");
    expect(kind("layout.png", "image/png")).toBe("image");
    expect(kind("counter.gds", "application/octet-stream")).toBe("layout");
    expect(kind("max.rpt", "text/plain")).toBe("report");
    expect(kind("max.rpt", "text/plain", true)).toBe("evidence");
    expect(kind("design.odb", "application/octet-stream")).toBe("data");
  });
});

describe("the strip of a narrow document shows icons only", () => {
  it("is compact under 560 px, and an unmeasured width is wide", async () => {
    const { COMPACT_BELOW, isCompact } = await import("./viewers");
    expect(COMPACT_BELOW).toBe(560);
    expect(isCompact(559)).toBe(true);
    expect(isCompact(560)).toBe(false);
    expect(isCompact(0)).toBe(false);
  });
});
