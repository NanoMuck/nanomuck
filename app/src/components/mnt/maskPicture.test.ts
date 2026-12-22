import { describe, expect, it } from "vitest";
import type { MaskPreview, MaskSet } from "../../api/mntClient";
import { drawWindow, fitView, layersAt, minSizeUm, normalizeWindow, paletteOf, windowCovers, type GdsDrawContext } from "../../ide/gdsView";
import { FINDINGS, maskBounds, maskClient, maskColor, smallestPart } from "./maskPicture";

const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
const set = { name: "Nanowires", devices: [{ id: "wire-1", x: 100, y: 50 }] } as unknown as MaskSet;
const preview = {
  layers: [{ id: "metal", name: "Metal", gds: [1, 0], polygonCount: 2, bounds: [0, 0, 400, 100], polygons: [{ hull: box(0, 0, 150, 100), holes: [box(10, 10, 140, 90)] }, { hull: box(250, 0, 400, 100), holes: [] }] },
    { id: "wire", name: "Wire", gds: [7, 2], polygonCount: 1, bounds: [140, 50, 260, 50.08], polygons: [{ hull: box(140, 50, 260, 50.08), holes: [] }] },
    { id: "empty", name: "Empty", gds: [8, 0], polygonCount: 0, bounds: null, polygons: [] }],
  checks: [{ id: "w", kind: "width", layer: "wire", status: "failed", count: 1, markers: [[200, 50, 200, 50.08]] }, { id: "s", kind: "space", layer: "metal", status: "review", count: 1, markers: [[0, 0, 1, 1]] }],
  devices: [{ id: "wire-1", type: "nanowire", info: {}, unmappedRoles: [], boundsUm: [-100, -50, 300, 50] }, { id: "gone", type: "label", info: {}, unmappedRoles: [], boundsUm: null }],
  wafer: null, tool: "KLayout",
} as unknown as MaskPreview;
const client = maskClient(preview, set), read = async (options?: { layers?: string[]; cells?: boolean; minSize?: number }) => normalizeWindow(await client.window("", "masks", [-1000, -1000, 1000, 1000], options));

describe("the mask drawing as the layout viewer reads it", () => {
  it("names the layers with their numbers and colours, the size and the devices", async () => {
    const info = await client.info("", "masks");
    expect(info.bboxUm).toEqual([0, 0, 400, 100]);
    expect(info.layers.map(layer => [layer.key, layer.name, layer.shapes])).toEqual([["1/0", "Metal", 2], ["7/2", "Wire", 1], ["8/0", "Empty", 0], ["rules", FINDINGS.name, 1]]);
    expect(paletteOf(info.layers)["7/2"]).toBe(maskColor(1));
    expect([info.file, info.paletteNote]).toEqual(["Nanowires", "Colours chosen by NanoMuck"]);
    expect((await read({ cells: true })).instances).toEqual([{ cell: "wire-1", bbox: [0, 0, 400, 100] }]);
    expect((await read()).instances).toEqual([]);
  });

  it("a device without a place stands at 0, 0, where the service draws it", async () => {
    const window = (device: object) => maskClient(preview, { ...set, devices: [{ id: "wire-1", ...device }] } as unknown as MaskSet).window("", "masks", [-1000, -1000, 1000, 1000], { cells: true });
    expect((await window({})).instances).toEqual([{ cell: "wire-1", bbox: [-100, -50, 300, 50] }]);
    expect((await window({ y: 50 })).instances).toEqual([{ cell: "wire-1", bbox: [-100, 0, 300, 100] }]);
  });

  it("the viewer draws every shape with its hole, the findings on top", async () => {
    const win = await read(), view = fitView([0, 0, 400, 100], 800, 360), colours: string[] = [];
    const context = new Proxy({} as GdsDrawContext, { get: (target, key) => key in target ? Reflect.get(target, key) : () => {}, set: (target, key, value) => { if (key === "fillStyle") colours.push(value); return Reflect.set(target, key, value); } });
    expect(drawWindow(context, win, view, paletteOf((await client.info("", "")).layers), new Set(win.layers.map(layer => layer.key)))).toMatchObject({ shapes: 4, layers: 3 });
    expect(colours.at(-1)).toBe(FINDINGS.color);
    expect(layersAt(win, 75, 50)).toEqual([]); // the hole
    expect(layersAt(win, 5, 50)).toEqual(["1/0"]);
    expect((await read({ layers: ["7/2"] })).layers.map(layer => layer.key)).toEqual(["7/2"]);
  });

  it("a wire thinner than a pixel is a box, which the viewer never draws thinner than one", async () => {
    const { layers } = await read();
    expect([layers[0].boxes, layers[0].polygons.length, layers[1].boxes, layers[1].polygons]).toEqual([[[250, 0, 400, 100]], 1, [[140, 50, 260, 50.08]], []]);
  });

  it("a finding is about twelve pixels large at every zoom and does not cover the place it shows; one that waits for the lab is not red", async () => {
    const at = async (scale: number) => { const win = await read({ minSize: minSizeUm(scale) }); return { win, box: win.layers.find(layer => layer.key === FINDINGS.key)!.boxes[0].map(value => Number(value.toFixed(6))) }; };
    const far = await at(2), near = await at(1000);
    expect(far.box).toEqual([198, 48.04, 202, 52.04]);
    expect(near.box).toEqual([199.996, 50, 200.004, 50.08]); // its own height now
    // Zooming in or far out asks again, so that the size fits the zoom.
    const view = fitView([0, 0, 400, 100], 800, 360);
    expect([windowCovers(far.win, { ...view, scale: 2 }), windowCovers(far.win, { ...view, scale: 4 }), windowCovers(far.win, { ...view, scale: 0.2 })]).toEqual([true, false, false]);
    const fine = maskClient({ ...preview, checks: [] }, set);
    expect((await fine.info("", "")).layers.map(layer => layer.key)).toEqual(["1/0", "7/2", "8/0"]);
  });
});

describe("the smallest part", () => {
  it("is the middle of the thinnest place, with room round it", () => {
    expect(smallestPart(preview)!.map(value => Number(value.toFixed(3)))).toEqual([199.84, 49.88, 200.16, 50.2]);
  });

  const only = (hull: [number, number][], ...holes: [number, number][][]) => ({ ...preview, layers: [{ ...preview.layers[0], polygons: [{ hull, holes }] }] }) as MaskPreview;
  it("finds a neck between two pads that are one shape, in both directions of the outline", () => {
    const bone: [number, number][] = [[0, 0], [0, 100], [100, 100], [100, 52], [200, 52], [200, 100], [300, 100], [300, 0], [200, 0], [200, 48], [100, 48], [100, 0]];
    for (const outline of [bone, [...bone].reverse()]) expect(smallestPart(only(outline))).toEqual([142, 42, 158, 58]);
  });

  it("finds the thin wall beside a hole, and does not take the hole itself for a part", () => {
    expect(smallestPart(only(box(0, 0, 100, 100), box(3, 40, 60, 42)))![0]).toBeCloseTo(1.5 - 6);
    expect(smallestPart({ ...preview, layers: [] })).toBeNull();
  });
});

it("nothing drawn has no bounds", () => { expect(maskBounds({ ...preview, layers: [preview.layers[2]] })).toBeNull(); });
