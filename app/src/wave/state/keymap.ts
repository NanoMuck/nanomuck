/**
 * The keymap of the wave viewer as data (NAV-06, docs/WAVEFORM_V2.md 3.3). Keys act only while the viewer has focus (the
 * handler sits on the viewer root, never on the document, which is what WCAG 2.1.4 asks for), never while an editable control
 * has focus and never during an IME composition. A key is matched by `event.key` with an `event.code` fallback for the
 * bracket, slash and comma pairs, and an AltGr character (Ctrl and Alt are both reported as held) counts as the character it
 * types: that is what makes `[` and `]` work on a German or French layout.
 */

export interface KeySpec {
  /** `event.key`: a named key (`ArrowLeft`, `Delete`) or one printable character, lower case for letters. */
  key: string;
  /** Physical keys that also trigger it (`BracketLeft`): for layouts where the character needs AltGr or a dead key. */
  codes?: readonly string[];
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** The part of a keyboard event the matcher reads: a DOM `KeyboardEvent`, a React one or a plain object in a test. */
export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: unknown;
  getModifierState?(name: string): boolean;
}

const isLetter = (key: string): boolean => key.length === 1 && key.toLowerCase() !== key.toUpperCase();

/** Does the event type this key? Modifiers must agree; Shift is ignored for symbols, which many layouts type with it. */
export function matchesKey(spec: KeySpec, event: KeyEventLike): boolean {
  if (event.metaKey) return false;
  const typed = event.key.length === 1;
  // AltGr types a character and is reported as Ctrl and Alt together on Windows; a real Ctrl+Alt chord on a letter is not AltGr.
  const altGraph = typed && (event.getModifierState?.("AltGraph") === true || (event.ctrlKey === true && event.altKey === true && !/^[a-z0-9]$/i.test(event.key)));
  const ctrl = event.ctrlKey === true && !altGraph;
  const alt = event.altKey === true && !altGraph;
  if (ctrl !== (spec.ctrl === true) || alt !== (spec.alt === true)) return false;
  const byKey = typed ? event.key === spec.key || event.key.toLowerCase() === spec.key : event.key === spec.key;
  const byCode = event.code !== undefined && spec.codes?.includes(event.code) === true;
  if (!byKey && !byCode) return false;
  // Shift counts for named keys and letters (`R` against `Shift+R`); a symbol is typed with or without it.
  const shiftMatters = !typed || isLetter(spec.key) || spec.key.length > 1;
  return !shiftMatters || (event.shiftKey === true) === (spec.shift === true);
}

export function isEditable(target: unknown): boolean {
  const element = target as { tagName?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null } | null;
  if (!element || typeof element !== "object") return false;
  const tag = (element.tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (element.isContentEditable === true) return true;
  const editable = element.getAttribute?.("contenteditable");
  return editable !== null && editable !== undefined && editable !== "false";
}

/** The input-focus and IME rule: no command runs while text is being typed or composed. */
export function ignoresKey(event: KeyEventLike): boolean {
  return event.isComposing === true || event.keyCode === 229 || isEditable(event.target);
}

/** `ctrl+shift+alt+key`, the canonical text of a spec (the uniqueness test and the shortcut sheet use it). */
export function keyId(spec: KeySpec): string {
  return `${spec.ctrl ? "ctrl+" : ""}${spec.shift ? "shift+" : ""}${spec.alt ? "alt+" : ""}${spec.key}`;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", Escape: "Esc", " ": "Space",
};

/** How a key reads in a menu or the shortcut sheet: `Ctrl+Shift+Z`, `Alt+Up`, `R`. */
export function describeKey(spec: KeySpec): string {
  const name = KEY_NAMES[spec.key] ?? (spec.key.length === 1 ? spec.key.toUpperCase() : spec.key);
  return `${spec.ctrl ? "Ctrl+" : ""}${spec.shift ? "Shift+" : ""}${spec.alt ? "Alt+" : ""}${name}`;
}

/** The keys the shell owns: a viewer command may never use them (5.7, NAV-06). */
export const SHELL_KEYS: readonly KeySpec[] = [
  { key: "b", ctrl: true }, { key: "m", ctrl: true }, { key: "w", ctrl: true }, { key: "p", ctrl: true, shift: true },
  { key: "1", alt: true }, { key: "2", alt: true }, { key: "3", alt: true }, { key: "4", alt: true }, { key: "m", alt: true },
  { key: "F6" }, { key: "Tab", ctrl: true },
];

/**
 * The keys of the commands of this milestone, by command id. W4, W5a and W5b keep theirs next to their commands
 * (`commands/digital.ts`, `commands/analog.ts`); the keymap test checks the merged registry, so a clash between slots fails.
 */
export const KEYMAP = {
  "time.fit": [{ key: "f" }],
  "time.zoomIn": [{ key: "+" }, { key: "=" }],
  "time.zoomOut": [{ key: "-" }],
  "time.back": [{ key: "Backspace" }],
  "time.forward": [{ key: "Backspace", shift: true }],
  "time.zoomCursors": [{ key: "z" }],
  "time.region": [{ key: "z", shift: true }],
  "time.panLeft": [{ key: "PageUp" }],
  "time.panRight": [{ key: "PageDown" }],
  "time.start": [{ key: "Home" }],
  "time.end": [{ key: "End" }],
  "cursor.prevChange": [{ key: "ArrowLeft" }],
  "cursor.nextChange": [{ key: "ArrowRight" }],
  "cursor.snap": [{ key: "s" }],
  "rows.selectPrev": [{ key: "ArrowUp" }],
  "rows.selectNext": [{ key: "ArrowDown" }],
  "rows.extendPrev": [{ key: "ArrowUp", shift: true }],
  "rows.extendNext": [{ key: "ArrowDown", shift: true }],
  "rows.moveUp": [{ key: "ArrowUp", alt: true }],
  "rows.moveDown": [{ key: "ArrowDown", alt: true }],
  "rows.remove": [{ key: "Delete" }],
  "rows.radixNext": [{ key: "r" }],
  "rows.radixPrev": [{ key: "r", shift: true }],
  "view.undo": [{ key: "z", ctrl: true }],
  "view.redo": [{ key: "z", ctrl: true, shift: true }, { key: "y", ctrl: true }],
  "view.cancel": [{ key: "Escape" }],
  // W3b-2: the signal browser and the accessible surface (commands/surface.ts).
  "rows.add": [{ key: "a" }],
  "rows.filter": [{ key: "/", codes: ["Slash"] }],
  "view.table": [{ key: "t" }],
  "view.shortcuts": [{ key: "?" }],
  // W4: the digital features (commands/digital.ts). The bracket and comma pairs carry their physical keys for other layouts.
  "cursor.prevRise": [{ key: "ArrowLeft", shift: true }],
  "cursor.nextRise": [{ key: "ArrowRight", shift: true }],
  "cursor.prevFall": [{ key: "ArrowLeft", ctrl: true }],
  "cursor.nextFall": [{ key: "ArrowRight", ctrl: true }],
  "cursor.second": [{ key: "c" }],
  "cursor.removeSecond": [{ key: "c", shift: true }],
  "find.open": [{ key: "v" }],
  "find.next": [{ key: "F3" }],
  "find.prev": [{ key: "F3", shift: true }],
  "time.goto": [{ key: "g" }],
  "markers.add": [{ key: "m" }],
  "markers.prev": [{ key: "[", codes: ["BracketLeft"] }, { key: ",", codes: ["Comma"] }],
  "markers.next": [{ key: "]", codes: ["BracketRight"] }, { key: ".", codes: ["Period"] }],
  "markers.table": [{ key: "m", shift: true }],
  "rows.rename": [{ key: "F2" }],
  "rows.group": [{ key: "g", ctrl: true }],
  "rows.expand": [{ key: "e" }],
  "rows.curve": [{ key: "d" }],
  "rows.curveSigned": [{ key: "d", shift: true }],
  "rows.higher": [{ key: "h" }],
  "rows.lower": [{ key: "h", shift: true }],
  "view.measure": [{ key: "k" }],
  // W5a: the analog features (commands/analog.ts); the modes never share a command, so a key may mean two things.
  "analog.fit": [{ key: "f" }],
  "analog.zoomIn": [{ key: "+" }, { key: "=" }],
  "analog.zoomOut": [{ key: "-" }],
  "analog.back": [{ key: "Backspace" }],
  "analog.forward": [{ key: "Backspace", shift: true }],
  "analog.zoomCursors": [{ key: "z" }],
  "analog.mode": [{ key: "z", shift: true }],
  "analog.panLeft": [{ key: "PageUp" }],
  "analog.panRight": [{ key: "PageDown" }],
  "analog.start": [{ key: "Home" }],
  "analog.end": [{ key: "End" }],
  "analog.stepLeft": [{ key: "ArrowLeft" }],
  "analog.stepRight": [{ key: "ArrowRight" }],
  "analog.second": [{ key: "c" }],
  "analog.removeSecond": [{ key: "c", shift: true }],
  "analog.logX": [{ key: "l" }],
  "analog.logY": [{ key: "l", shift: true }],
  "analog.db": [{ key: "d" }],
  "analog.autoscale": [{ key: "a" }],
  "analog.selectPrev": [{ key: "ArrowUp" }],
  "analog.selectNext": [{ key: "ArrowDown" }],
  "analog.toggle": [{ key: " " }],
  "analog.undo": [{ key: "z", ctrl: true }],
  "analog.redo": [{ key: "z", ctrl: true, shift: true }, { key: "y", ctrl: true }],
  "analog.cancel": [{ key: "Escape" }],
  // W5b: measurements and math (commands/analog-measure.ts).
  "analog.measure": [{ key: "k" }],
  "analog.expr": [{ key: "x" }],
  "analog.nextCrossing": [{ key: "n" }],
  "analog.prevCrossing": [{ key: "n", shift: true }],
} as const satisfies Readonly<Record<string, readonly KeySpec[]>>;

/** The pairs NAV-06 says must work on every layout (`[` `]`, `,` `.`, `/`): the physical keys that stand in for them. */
export const PAIR_CODES = {
  "[": ["BracketLeft"], "]": ["BracketRight"], ",": ["Comma"], ".": ["Period"], "/": ["Slash"],
} as const satisfies Readonly<Record<string, readonly string[]>>;
