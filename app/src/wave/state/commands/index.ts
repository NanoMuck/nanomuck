/**
 * The command registry (docs/WAVEFORM_V2.md 5.7): the one list the keymap, the menus, the shortcut sheet, `commands()` of the
 * handle and, later, the shell's palette derive from. A command cannot exist without a menu path and a key (or the stated
 * reason it has none): the keymap test enforces both. The slots of W4 (`digital.ts`) and W5a and W5b (`analog.ts`) are
 * merged here; W3b-1 owns `common.ts`.
 */
import { ignoresKey, matchesKey, type KeyEventLike } from "../keymap";
import { ANALOG_COMMANDS } from "./analog";
import { MEASURE_COMMANDS } from "./analog-measure";
import { COMMON_COMMANDS } from "./common";
import { DIGITAL_COMMANDS } from "./digital";
import { SURFACE_COMMANDS } from "./surface";
import type { Command, CommandHost, CommandMode } from "./types";

export { ENABLED, type Command, type CommandHost, type CommandMode, type Enabled, type SurfaceHost } from "./types";

export const COMMANDS: readonly Command[] = [...COMMON_COMMANDS, ...SURFACE_COMMANDS, ...DIGITAL_COMMANDS, ...ANALOG_COMMANDS, ...MEASURE_COMMANDS];

export function commandsFor(mode: CommandMode, list: readonly Command[] = COMMANDS): Command[] {
  return list.filter((command) => command.modes.includes(mode));
}

export function commandById(id: string, list: readonly Command[] = COMMANDS): Command | undefined {
  return list.find((command) => command.id === id);
}

/** The command a key event triggers in `mode`, or null (also when the event is typing or composing text). */
export function commandForKey(event: KeyEventLike, mode: CommandMode, list: readonly Command[] = COMMANDS): Command | null {
  if (ignoresKey(event)) return null;
  // A match by the character typed wins over a match by the physical key: on a US layout `?` is the Slash key too, and it must open
  // the shortcut sheet, not the filter that `/` opens (a browser event carries both `key` and `code`).
  const typed: KeyEventLike = {
    key: event.key, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
    isComposing: event.isComposing, keyCode: event.keyCode, target: event.target,
    ...(event.getModifierState ? { getModifierState: (name: string) => event.getModifierState!(name) } : {}),
  };
  for (const seen of [typed, event]) {
    for (const command of list) {
      if (!command.modes.includes(mode)) continue;
      if (command.keys.some((spec) => matchesKey(spec, seen))) return command;
    }
  }
  return null;
}

/** Runs a command if it is enabled; the result says what happened. */
export function runCommand(command: Command, host: CommandHost): { ran: boolean; handled: boolean; reason?: string } {
  const state = command.enabled(host);
  if (!state.ok) return state.reason === undefined ? { ran: false, handled: true } : { ran: false, handled: true, reason: state.reason };
  const result = command.run(host);
  return { ran: result !== false, handled: result !== false };
}
