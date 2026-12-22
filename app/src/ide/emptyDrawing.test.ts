import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { PdkNode, ProjectInfo } from "../types";
import { buildStarter, starterPreset } from "./projectStarter";
import { drawingFollows, emptyDrawing, emptyDrawingOf } from "./emptyDrawing";

vi.mock("../api/client", () => ({ api: { readFile: vi.fn(), writeFile: vi.fn() } }));
beforeEach(() => { vi.mocked(api.readFile).mockReset(); vi.mocked(api.writeFile).mockReset().mockResolvedValue(undefined); });
const NODES: PdkNode[] = ["sky130A", "gf180mcuD", "ihp-sg13g2", "ihp-sg13cmos5l"];
const project = (pdk: PdkNode, source = "layout/cell.mag") => ({ root: "/p", descriptorPath: "/p/p.nanomuck", descriptor: { schemaVersion: 1, name: "p", layout: { engine: "magic", source, cell: "cell", pdk, reference: { spice: "cell.spice", cell: "cell" } } } }) as unknown as ProjectInfo;

describe("an empty Magic drawing", () => {
  it("is known in every process, also with the line ends of Windows and as Magic writes it", () => {
    for (const id of NODES) {
      expect(emptyDrawingOf(emptyDrawing(id))).toBe(id);
      expect(buildStarter({ top: "cell", clockNs: 10, physical: false, files: starterPreset("layout", "cell"), node: { id, scl: "" } }).files[0]!.content).toBe(emptyDrawing(id));
    }
    expect(emptyDrawingOf(emptyDrawing("sky130A").replaceAll("\n", "\r\n"))).toBe("sky130A");
    expect(emptyDrawingOf("magic\ntech sky130A\nmagscale 1 2\ntimestamp 1766390000\n<< checkpaint >>\n<< properties >>\n<< end >>\n")).toBe("sky130A");
  });
  it.each(["<< metal1 >>\nrect 0 0 10 10", "<< metal1 >>", "<< labels >>\nrlabel metal1 0 0 0 0 0 A", "use inv inv_0\ntransform 1 0 0 0 1 0", "<< properties >>\nstring FIXED_BBOX 0 0 10 10", "tri 0 0 1 1 s", "what is this"])("is not one with this in it: %s", content => {
    expect(emptyDrawingOf(`magic\ntech sky130A\ntimestamp 0\n${content}\n<< end >>\n`)).toBeNull();
  });
  it("is not a file without the head of a drawing", () => {
    for (const text of ["", "magic\n", "tech sky130A\n<< end >>\n", "magic\ntech sky130A\ntech gf180mcuD\n<< end >>\n"]) expect(emptyDrawingOf(text), text).toBeNull();
  });
});

describe("the drawing of a project whose process was changed", () => {
  it("starts again in the new process when it is empty, and only when nobody changed it meanwhile", async () => {
    vi.mocked(api.readFile).mockResolvedValue(emptyDrawing("sky130A"));
    expect(await drawingFollows(project("ihp-sg13g2"))).toEqual({ again: true, words: "The drawing layout/cell.mag was empty, so it now starts with the layers of IHP SG13G2." });
    expect(api.writeFile).toHaveBeenCalledExactlyOnceWith("/p", "layout/cell.mag", emptyDrawing("ihp-sg13g2"), emptyDrawing("sky130A"));
  });
  it("is never written when it holds anything: then it is said that the two do not fit", async () => {
    vi.mocked(api.readFile).mockResolvedValue("magic\ntech sky130A\nmagscale 1 2\ntimestamp 0\n<< metal1 >>\nrect 0 0 10 10\n<< end >>\n");
    expect(await drawingFollows(project("ihp-sg13g2"))).toEqual({ again: false, words: "The drawing layout/cell.mag is made for SKY130A and is not empty, so it stays as it is. The layout check refuses it until layout.pdk is SKY130A again, or layout.source names another drawing." });
    expect(api.writeFile).not.toHaveBeenCalled();
  });
  it("says it when the empty drawing cannot be written", async () => {
    vi.mocked(api.readFile).mockResolvedValue(emptyDrawing("sky130A"));
    vi.mocked(api.writeFile).mockRejectedValue(new Error("Another program has the file open."));
    expect(await drawingFollows(project("gf180mcuD"))).toEqual({ again: false, words: "The empty drawing layout/cell.mag is still made for SKY130A: Another program has the file open. Apply once more to try again." });
  });
  it("says nothing when they fit, when there is no drawing, and when it cannot be read", async () => {
    vi.mocked(api.readFile).mockResolvedValue(emptyDrawing("gf180mcuD"));
    expect(await drawingFollows(project("gf180mcuD"))).toBeNull();
    expect(await drawingFollows({ ...project("gf180mcuD"), descriptor: { schemaVersion: 1, name: "p" } } as unknown as ProjectInfo)).toBeNull();
    vi.mocked(api.readFile).mockRejectedValue(new Error("no such file"));
    expect(await drawingFollows(project("sky130A"))).toBeNull();
    expect(api.writeFile).not.toHaveBeenCalled();
  });
});
