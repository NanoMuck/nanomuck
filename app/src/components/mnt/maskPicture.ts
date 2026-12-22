import type { MaskPreview, MaskSet } from "../../api/mntClient";
import type { GdsInfo, GdsWindow, GdsWindowLayer } from "../../ide/pipeline";
import type { GdsClient } from "../GdsViewer";

type Box = [number, number, number, number];
type Point = [number, number];

/** Strong colours for the dark ground of the layout viewer, far from each other and from the red of the findings. */
const COLORS = ["#4fc3f7", "#ffb74d", "#81c784", "#b39ddb", "#fff176", "#26a69a", "#bc8f6f", "#90a4ae"];
export const maskColor = (index: number) => COLORS[index % COLORS.length];
/** The layer that shows the places where a rule fails. GDS numbers end at 65535, so it is never one of the masks. */
export const FINDINGS = { layer: 65536, datatype: 0, key: "rules", name: "Findings of the rules", color: "#ff1744" };

/** The box round everything that is drawn, or null. */
export function maskBounds(preview: MaskPreview): Box | null {
  const boxes = preview.layers.flatMap(layer => layer.bounds ? [layer.bounds] : []);
  return boxes.length ? [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])), Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))] : null;
}

/** A finding can be a line, or thinner than a pixel: at every zoom it is drawn at least this large, round its middle. */
const atLeast = ([x0, y0, x1, y1]: Box, least: number): Box => { const w = Math.max(0, least - (x1 - x0)) / 2, h = Math.max(0, least - (y1 - y0)) / 2; return [x0 - w, y0 - h, x1 + w, y1 + h]; };
/** The outline as a box, when it is one. */
function boxOf(ring: Point[]): Box | null {
  const [x0, x1] = [Math.min(ring[0][0], ring[2]?.[0]), Math.max(ring[0][0], ring[2]?.[0])], [y0, y1] = [Math.min(ring[0][1], ring[2]?.[1]), Math.max(ring[0][1], ring[2]?.[1])];
  return ring.length === 4 && ring.every(([x, y], i) => (x === x0 || x === x1) && (y === y0 || y === y1) && (x === ring[(i + 1) % 4][0]) !== (y === ring[(i + 1) % 4][1])) ? [x0, y0, x1, y1] : null;
}

/** The layout viewer reads a file through two calls. Here both answer from the drawing that the service has just made, so nothing is written. */
export function maskClient(preview: MaskPreview, maskset: MaskSet): GdsClient {
  const found = preview.checks.filter(check => check.status === "failed").flatMap(check => check.markers ?? []);
  const layers: GdsWindowLayer[] = preview.layers.map(layer => {
    // The viewer draws a box at least one pixel thick, so a thin wire is a box where it can be one.
    const boxes = layer.polygons.map(shape => shape.holes.length ? null : boxOf(shape.hull));
    return { layer: layer.gds[0], datatype: layer.gds[1], key: layer.gds.join("/"), boxes: boxes.filter(one => one !== null), polygons: layer.polygons.filter((_, i) => !boxes[i]).map(shape => [shape.hull, ...shape.holes].map(ring => ring.flat())), skippedSmall: 0 };
  });
  // The service gives the outline of a device at (0, 0), and the mask set its place.
  const instances = preview.devices.flatMap(({ id, boundsUm }) => {
    const at = Array.isArray(maskset.devices) ? maskset.devices.find(device => device.id === id) : undefined;
    return boundsUm && at ? [{ cell: id, bbox: [boundsUm[0] + (at.x ?? 0), boundsUm[1] + (at.y ?? 0), boundsUm[2] + (at.x ?? 0), boundsUm[3] + (at.y ?? 0)] as Box }] : [];
  });
  const info: GdsInfo = { file: maskset.name, bytes: 0, top: "MASKSET", topCells: ["MASKSET"], dbuUm: 0.001, cells: instances.length, bboxUm: maskBounds(preview) ?? [0, 0, 0, 0], palette: "generated", paletteNote: "Colours chosen by NanoMuck",
    layers: [...preview.layers.map((layer, i) => ({ layer: layer.gds[0], datatype: layer.gds[1], key: layer.gds.join("/"), name: layer.name, color: maskColor(i), shapes: layer.polygonCount })), ...(found.length ? [{ ...FINDINGS, shapes: found.length }] : [])] };
  return {
    info: async () => info,
    window: async (_project, _path, windowUm, options): Promise<GdsWindow> => {
      const least = (options?.minSize ?? 0) * 10, all = found.length ? [...layers, { layer: FINDINGS.layer, datatype: FINDINGS.datatype, key: FINDINGS.key, boxes: found.map(place => atLeast(place, least)), polygons: [], skippedSmall: 0 }] : layers;
      const asked = options?.layers ? all.filter(layer => options.layers!.includes(layer.key)) : all;
      return { windowUm, minSizeUm: options?.minSize ?? 0, layers: asked, shapes: asked.reduce((sum, layer) => sum + layer.boxes.length + layer.polygons.length, 0), truncated: false, limit: null, instances: options?.cells ? instances : [] };
    },
  };
}

/** The thinnest place of a shape: two of its edges that run along each other with the shape between them. Null for a shape without such a pair. */
function thinnest(rings: Point[][]): { width: number; at: Point } | null {
  // The inside lies on the right of a hull that runs clockwise, and on the right of a hole that runs against it.
  const edges = rings.flatMap((ring, index) => {
    const turn = ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return sum + x * v - u * y; }, 0);
    const right = (turn < 0) === (index === 0) ? ring : [...ring].reverse();
    return right.map((from, i) => { const to = right[(i + 1) % right.length], length = Math.hypot(to[0] - from[0], to[1] - from[1]); return { from, length, dx: (to[0] - from[0]) / length, dy: (to[1] - from[1]) / length }; }).filter(edge => edge.length > 0);
  });
  let best: { width: number; at: Point } | null = null;
  for (let i = 0; i < edges.length; i += 1) for (let j = i + 1; j < edges.length; j += 1) {
    const a = edges[i], b = edges[j];
    if (a.dx * b.dx + a.dy * b.dy > -0.9999) continue;
    const px = b.from[0] - a.from[0], py = b.from[1] - a.from[1], width = px * a.dy - py * a.dx;
    if (!(width > 1e-6) || (best && width >= best.width)) continue;
    // Along the first edge: the second runs back from `end`, and both share the part between `low` and `high`.
    const end = px * a.dx + py * a.dy, low = Math.max(0, end - b.length), high = Math.min(a.length, end);
    if (high - low > 1e-6) { const middle = (low + high) / 2; best = { width, at: [a.from[0] + a.dx * middle + a.dy * width / 2, a.from[1] + a.dy * middle - a.dx * width / 2] }; }
  }
  return best;
}
/** A place that shows the thinnest part of all masks with its surroundings, or null when nothing is drawn. */
export function smallestPart(preview: MaskPreview): Box | null {
  let best: { width: number; at: Point } | null = null;
  for (const layer of preview.layers) for (const shape of layer.polygons) { const one = thinnest([shape.hull, ...shape.holes]); if (one && (!best || one.width < best.width)) best = one; }
  return best && [best.at[0] - 2 * best.width, best.at[1] - 2 * best.width, best.at[0] + 2 * best.width, best.at[1] + 2 * best.width];
}
