/** The shapes of the command registry (see index.ts); a module of its own so the slots can import them without a cycle. */
import type { AnalogModel, DigitalModel } from "../../model/types";
import type { WaveAction } from "../actions";
import type { KeySpec } from "../keymap";
import type { RowView } from "../selectors";
import type { WaveState } from "../store";

export type CommandMode = "digital" | "analog";

/** The panels of the document a command can ask to open (W3b-2): the signal browser, the tables, the shortcut sheet. */
export interface SurfaceHost {
  openSignals(target: "filter" | "list"): void;
  toggleTable(): void;
  openShortcuts(): void;
}

/** What the digital commands (W4) ask of the document: the find box, go to time, the marker table, the measure panel, the names editor and in-place renaming. */
export interface DigitalHost {
  openFind(): void;
  openGoTo(): void;
  toggleMarkers(): void;
  toggleMeasure(): void;
  openNames(key: string): void;
  /** F2: edit the name of the selected marker, group or divider in place. */
  rename(): void;
}

/** What the analog commands (W5a) ask of the analog document. */
export interface AnalogHost {
  /** The loaded model; null while loading. */
  model: AnalogModel | null;
  /** The values of a trace as the plot draws them (phase unwrapped), or null. */
  values(trace: string): ArrayLike<number> | null;
  openAxis(laneId: string): void;
}

/** What the measurement commands (W5b) ask of the analog document. */
export interface MeasureHost {
  /** Runs the host offers to overlay (`overlayCandidates`). */
  candidates: number;
  /** The crossings of the selected trace at the panel's level, in x. */
  crossings(): number[];
  exportCsv(): void;
}

/** What the file commands (W6) ask of the document: Save view, Revert and the exports. */
export interface FilesHost {
  /** There is a project to save the view into. */
  canSave: boolean;
  /** A model is shown. */
  ready: boolean;
  save(): void;
  revert(): void;
  exportImage(): void;
  copyImage(): void;
  exportCsv(range: "view" | "all"): void;
  copyValues(): void;
}

/** What a command can read and do: the state, the loaded model, the rows as the document resolved them, and three outputs. */
export interface CommandHost {
  /** Present when the document has panels (W3b-2); a command that opens one is disabled without it. */
  ui?: SurfaceHost;
  /** Present when the document has the digital panels (W4); the commands that open one are disabled without it. */
  digital?: DigitalHost;
  /** Present in a document that saves views and exports (W6). */
  files?: FilesHost;
  /** Present in the analog document (W5a). */
  analog?: AnalogHost;
  /** Present in the analog document with the measurement panels (W5b). */
  measure?: MeasureHost;
  mode: CommandMode;
  state: WaveState;
  dispatch(action: WaveAction): void;
  /** The finished digital model; null while loading and in the analog document, whose model is `analog.model`. */
  model: DigitalModel | null;
  /** The flat row list resolved against the model. */
  views: readonly RowView[];
  /** A short status text for the status line (and later the live region). */
  announce(text: string): void;
  /** Esc: cancels the first thing that can be cancelled and says whether anything was. */
  cancel(): boolean;
}

export interface Enabled {
  ok: boolean;
  /** Why not: shown as the tooltip of a disabled menu item. */
  reason?: string;
}

export interface Command {
  id: string;
  /** The visible title and the accessible name. */
  title: string;
  keys: readonly KeySpec[];
  /** Required when `keys` is empty. */
  noKeyReason?: string;
  /** The path of the menu entry, for example `["Time", "Fit"]`. */
  menu: readonly string[];
  modes: readonly CommandMode[];
  enabled(host: CommandHost): Enabled;
  /** Returns false when nothing happened and the key should reach the shell (Esc with nothing to cancel). */
  run(host: CommandHost): boolean | void;
}

export const ENABLED: Enabled = { ok: true };
