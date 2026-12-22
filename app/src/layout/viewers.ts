/**
 * The rules of the viewer document (docs/UI_DESIGN_V2.md section 1, "Viewers are documents") as pure functions (phase 2.3).
 *
 * A viewer (layout, waveform, evidence and report, schematic, netlist, native tool) is a document in the centre region and
 * never a tile: it needs at least 360 x 240 px or it opens Expanded, its tools live in the tab strip, its layer or signal list
 * collapses inside the document (a popover under 480 px), and run, file and time are one line behind the (i).
 * Nothing here imports React, dockview or the DOM, so the numbers are tested without a browser. `TileWorkspace` reads
 * `viewerFits`, `ViewerDocument` reads the rest.
 */
import { formatWhen, type Moment } from "../ide/dates";
import { MINIMUM } from "./regions";

/** A viewer document is shown at least this large; below it the document opens Expanded (Esc restores). */
export const VIEWER_MINIMUM = { width: MINIMUM.column, height: MINIMUM.centreHeight } as const;
/** A list (layers, signals) beside the drawing needs this much width in the document; narrower, it is a popover from the strip. */
export const LIST_POPOVER_BELOW = 480;
/** The references of a cross-probed signal stand beside the drawing from this width on; narrower, below it. */
export const PROBE_BESIDE_FROM = 720;
/** A document narrower than this shows the icons of its strip tools without their words (the names stay for assistive technology), so the tab keeps its room. */
export const COMPACT_BELOW = 560;
/** The most the raw output view draws; a waveform can be tens of megabytes and a page of text that size would freeze the window. */
export const RAW_LIMIT_CHARS = 256 * 1024;

/** Whether the strip of a document this wide shows icons only. Unknown width (0) counts as wide. */
export const isCompact = (width: number): boolean => width > 0 && width < COMPACT_BELOW;

/** Whether a document box gives a viewer its minimum. An unmeasured box (a hidden window reports 0 x 0) is never "too small". */
export function viewerFits(box: { width: number; height: number }): boolean {
  if (!(box.width > 0) || !(box.height > 0)) return true;
  return box.width >= VIEWER_MINIMUM.width && box.height >= VIEWER_MINIMUM.height;
}

/** How a list sits in a document this wide: beside the drawing, or as a popover from the strip. Unknown width (0) counts as wide. */
export function listPlacement(width: number): "beside" | "popover" {
  return width > 0 && width < LIST_POPOVER_BELOW ? "popover" : "beside";
}

/** Where the references of a signal stand: beside the drawing, so the waves keep their height, or below it. Unknown width (0) counts as wide. */
export const probePlacement = (width: number): "beside" | "below" => (width > 0 && width < PROBE_BESIDE_FROM ? "below" : "beside");

/** What a viewer document knows about its file: the run that made it, the file, and when. */
export interface ViewerInfo { run?: string | null; file: string; time?: Moment }

/** "Run build-12 · counter.vcd · 25 Nov 12:00": run, file and time on one line, the content of the (i). Missing parts are left out. */
export function viewerLine(info: ViewerInfo): string {
  const when = formatWhen(info.time);
  // An earlier run's name already says that it is a run ("Earlier run · …").
  const run = !info.run ? "" : info.run.startsWith("Earlier run") ? info.run : `Run ${info.run}`;
  return [run, info.file, when].filter(Boolean).join(" · ");
}

/** The raw output as far as it is drawn: the whole text up to the limit, with the sizes when it was cut. */
export function clipRaw(text: string, limit: number = RAW_LIMIT_CHARS): { text: string; clipped: boolean; total: number } {
  if (text.length <= limit) return { text, clipped: false, total: text.length };
  // Cut at a line end when there is one near the limit, so the last line is not half a line.
  const cut = text.lastIndexOf("\n", limit);
  return { text: text.slice(0, cut > limit / 2 ? cut : limit), clipped: true, total: text.length };
}

/** "256 KB" or "1.3 MB" for characters of text (one character is about one byte for the text outputs of the tools). */
export function sizeWords(chars: number): string {
  if (chars >= 1024 * 1024) return `${(chars / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(chars / 1024))} KB`;
}

export type ViewerKind = "layout" | "waveform" | "analog" | "report" | "evidence" | "schematic" | "netlist" | "native" | "image" | "data";

/** Layout files of any program: the layout viewer draws them, and nobody edits them as text. */
export function isLayoutPath(path: string): boolean { return /\.(gds|gds2|oas)$/i.test(path); }

/** A saved output as the viewer that shows it (by media type and file name, the same tests the output viewer made before). */
export function outputKind(artifact: { name: string; mediaType: string }, evidence = false): ViewerKind {
  const name = artifact.name.toLowerCase();
  if (artifact.mediaType === "application/vnd.vcd" || name.endsWith(".vcd")) return "waveform";
  if (artifact.mediaType.includes("profile=waveform") || name === "waveforms.csv") return "analog";
  if (name.endsWith(".nl.v")) return "netlist";
  if (name === "monte-carlo.json") return "data";
  if (artifact.mediaType.startsWith("image/")) return "image";
  if (isLayoutPath(name)) return "layout";
  if (artifact.mediaType.startsWith("text/") || artifact.mediaType.startsWith("application/json") || /\.(json|v|sv|lef|sdc|txt|log|rpt)$/i.test(name)) return evidence ? "evidence" : "report";
  return "data";
}

/** The accessible name of a viewer document, for example "Layout: counter.gds". */
export const KIND_NAME: Readonly<Record<ViewerKind, string>> = {
  layout: "Layout", waveform: "Waveform", analog: "Analog waveform", report: "Report", evidence: "Evidence", schematic: "Schematic", netlist: "Netlist",
  native: "Native tool", image: "Image", data: "Output",
};
