/**
 * Every change of a wave document is an action (docs/WAVEFORM_V2.md 5.7). The core set is W3b-1's; later milestones add
 * theirs under the `ext/` prefix through the slice slots (state/slices/digital.ts, analog.ts) without touching this union.
 */
import type { Radix, ViewRow } from "../model/types";
import type { Marker } from "../view/markers";
import type { TimeRange, ViewBounds } from "../view/viewport";

/** Drag on the wave pane: pans (`pan`) or draws a box that zooms (`region`, NAV-03). */
export type PointerMode = "pan" | "region";

export type CoreAction =
  /** A model arrived: the rows, the extent of the trace and the first cursor (the smart default view or a saved view). */
  | { type: "model/ready"; rows: ViewRow[]; bounds: ViewBounds; view?: TimeRange; cursor: number | null }
  /** More of the same data (Load more signals): only the bounds can differ; rows, zoom, cursors, markers and undo stay. */
  | { type: "model/grown"; bounds: ViewBounds }
  | { type: "pane/size"; width: number; height: number }
  | { type: "rows/add"; rows: ViewRow[]; after?: string | null }
  | { type: "rows/remove"; keys: string[] }
  | { type: "rows/move"; keys: string[]; delta: -1 | 1 }
  | { type: "rows/radix"; keys: string[]; radix: Radix | undefined }
  | { type: "rows/color"; keys: string[]; color: number | undefined }
  /** Buses as a curve (`null`: as numbers again); what is left out stays as it is. */
  | { type: "rows/curve"; keys: string[]; curve?: "steps" | "line" | null; signed?: boolean; height?: number }
  | { type: "rows/names"; key: string; names: Record<string, string> | undefined }
  | { type: "rows/replace"; rows: ViewRow[]; record?: boolean }
  | { type: "select"; keys: string[]; anchor?: string | null }
  | { type: "view/set"; view: TimeRange; record?: boolean }
  | { type: "view/zoom"; factor: number; anchorPx?: number }
  | { type: "view/pan"; fraction?: number; px?: number; record?: boolean }
  | { type: "view/edge"; edge: "start" | "end" }
  | { type: "view/fit" }
  | { type: "view/region"; t0: number; t1: number }
  | { type: "view/cursors" }
  | { type: "view/back" }
  | { type: "view/forward" }
  | { type: "cursor/set"; time: number | null; which?: "a" | "b"; reveal?: boolean }
  | { type: "cursor/snap"; on?: boolean }
  | { type: "markers/set"; markers: Marker[] }
  | { type: "layout"; nameWidth?: number; valueWidth?: number }
  | { type: "scroll"; top: number }
  | { type: "scroll/reveal"; index: number }
  | { type: "history/undo" }
  | { type: "history/redo" }
  | { type: "pointer/mode"; mode: PointerMode };

/** What W4, W5a, W5b and W6 dispatch: their slice reads it, the common reducer ignores it. */
export type ExtensionAction = { type: `ext/${string}`; payload?: unknown };

export type WaveAction = CoreAction | ExtensionAction;
