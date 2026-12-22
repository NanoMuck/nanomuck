import { describe, expect, it } from "vitest";
import { KEYMAP, PAIR_CODES, SHELL_KEYS, describeKey, keyId, matchesKey, type KeyEventLike, type KeySpec } from "../state/keymap";
import { COMMANDS, commandForKey, commandsFor, commandById, runCommand } from "../state/commands";
import type { CommandHost } from "../state/commands/types";
import { createWaveStore } from "../state/store";

const MODES = ["digital", "analog"] as const;

describe("W3b1-A2 the keymap is data with no clash", () => {
  it("W3b1-A2 no two commands of one mode share a key", () => {
    for (const mode of MODES) {
      const seen = new Map<string, string>();
      for (const command of commandsFor(mode)) {
        for (const spec of command.keys) {
          const id = keyId(spec);
          expect(seen.get(id), `${mode}: ${id} is used by ${seen.get(id)} and ${command.id}`).toBeUndefined();
          seen.set(id, command.id);
        }
      }
    }
    expect(new Set(COMMANDS.map((c) => c.id)).size).toBe(COMMANDS.length);
  });

  it("W3b1-A2 no command uses a shell key", () => {
    const shell = new Set(SHELL_KEYS.map(keyId));
    for (const command of COMMANDS) for (const spec of command.keys) expect(shell.has(keyId(spec)), `${command.id} uses ${keyId(spec)}`).toBe(false);
    expect(shell.has("ctrl+b")).toBe(true);
    expect(shell.has("ctrl+shift+p")).toBe(true);
    expect(shell.has("alt+4")).toBe(true);
    expect(shell.has("F6")).toBe(true);
    expect(shell.has("ctrl+Tab")).toBe(true);
  });

  it("W3b1-A2 every command has a menu path and a key or a stated reason", () => {
    expect(COMMANDS.length).toBeGreaterThan(20);
    for (const command of COMMANDS) {
      expect(command.title.length, command.id).toBeGreaterThan(0);
      expect(command.menu.length, `${command.id} has no menu path`).toBeGreaterThanOrEqual(2);
      expect(command.menu[command.menu.length - 1], command.id).toBe(command.title);
      expect(command.keys.length > 0 || (command.noKeyReason ?? "").length > 0, `${command.id} has neither a key nor a reason`).toBe(true);
      expect(command.modes.length, command.id).toBeGreaterThan(0);
    }
    expect(Object.keys(KEYMAP).sort()).toEqual(COMMANDS.filter((c) => c.keys.length > 0).map((c) => c.id).sort());
    expect(describeKey({ key: "z", ctrl: true, shift: true })).toBe("Ctrl+Shift+Z");
  });

  it("W3b1-A2 nothing runs while an input has focus or during IME composition", () => {
    expect(commandForKey({ key: "f" }, "digital")?.id).toBe("time.fit");
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) expect(commandForKey({ key: "f", target: { tagName } }, "digital"), tagName).toBeNull();
    expect(commandForKey({ key: "f", target: { tagName: "DIV", isContentEditable: true } }, "digital")).toBeNull();
    expect(commandForKey({ key: "f", target: { tagName: "DIV", getAttribute: () => "true" } }, "digital")).toBeNull();
    expect(commandForKey({ key: "f", target: { tagName: "DIV", getAttribute: () => null } }, "digital")?.id).toBe("time.fit");
    expect(commandForKey({ key: "f", isComposing: true }, "digital")).toBeNull();
    expect(commandForKey({ key: "Process", keyCode: 229 }, "digital")).toBeNull();
    // Typing `cnt` in the filter presses no command: c, n and t are all typed into an input.
    for (const key of ["c", "n", "t"]) expect(commandForKey({ key, target: { tagName: "INPUT" } }, "digital")).toBeNull();
  });

  it("W3b1-A2 modifiers must agree: R is not Shift+R, Z is not Ctrl+Z, Meta is the shell's", () => {
    expect(commandForKey({ key: "r" }, "digital")?.id).toBe("rows.radixNext");
    expect(commandForKey({ key: "R", shiftKey: true }, "digital")?.id).toBe("rows.radixPrev");
    expect(commandForKey({ key: "z" }, "digital")?.id).toBe("time.zoomCursors");
    expect(commandForKey({ key: "Z", shiftKey: true }, "digital")?.id).toBe("time.region");
    expect(commandForKey({ key: "z", ctrlKey: true }, "digital")?.id).toBe("view.undo");
    expect(commandForKey({ key: "Z", ctrlKey: true, shiftKey: true }, "digital")?.id).toBe("view.redo");
    expect(commandForKey({ key: "z", metaKey: true }, "digital")).toBeNull();
    expect(commandForKey({ key: "f", ctrlKey: true, altKey: true }, "digital")).toBeNull();
    expect(commandForKey({ key: "Backspace" }, "digital")?.id).toBe("time.back");
    expect(commandForKey({ key: "Backspace", shiftKey: true }, "digital")?.id).toBe("time.forward");
    expect(commandForKey({ key: "ArrowUp", altKey: true }, "digital")?.id).toBe("rows.moveUp");
    expect(commandForKey({ key: "+", shiftKey: true }, "digital")?.id).toBe("time.zoomIn");
    expect(commandForKey({ key: "=" }, "digital")?.id).toBe("time.zoomIn");
  });
});

/** The bracket, slash and comma pairs: the specs W4 gives its markers and filter, matched against what real layouts send. */
describe("W3b1-A2 bracket, slash and comma pairs on de-DE and fr-FR layouts", () => {
  const specs: Record<string, KeySpec> = {
    "[": { key: "[", codes: PAIR_CODES["["] }, "]": { key: "]", codes: PAIR_CODES["]"] }, ",": { key: ",", codes: PAIR_CODES[","] },
    ".": { key: ".", codes: PAIR_CODES["."] }, "/": { key: "/", codes: PAIR_CODES["/"] },
  };
  const altGr = (key: string, code: string): KeyEventLike => ({ key, code, ctrlKey: true, altKey: true, getModifierState: (name) => name === "AltGraph" });
  const altGrWithoutState = (key: string, code: string): KeyEventLike => ({ key, code, ctrlKey: true, altKey: true });

  it("W3b1-A2 de-DE: [ and ] on AltGr, / on Shift+7, the physical keys of a US layout", () => {
    expect(matchesKey(specs["["]!, altGr("[", "Digit8"))).toBe(true);
    expect(matchesKey(specs["]"]!, altGr("]", "Digit9"))).toBe(true);
    expect(matchesKey(specs["/"]!, { key: "/", code: "Digit7", shiftKey: true })).toBe(true);
    expect(matchesKey(specs[","]!, { key: ",", code: "Comma" })).toBe(true);
    expect(matchesKey(specs["."]!, { key: ".", code: "Period" })).toBe(true);
    // The key at the US bracket position types a letter on de-DE: the code fallback still triggers it.
    expect(matchesKey(specs["["]!, { key: "ü", code: "BracketLeft" })).toBe(true);
    expect(matchesKey(specs["]"]!, { key: "+", code: "BracketRight" })).toBe(true);
  });

  it("W3b1-A2 fr-FR: [ and ] on AltGr, the comma on the M key, the period on Shift+;", () => {
    expect(matchesKey(specs["["]!, altGrWithoutState("[", "Digit5"))).toBe(true);
    expect(matchesKey(specs["]"]!, altGrWithoutState("]", "Minus"))).toBe(true);
    expect(matchesKey(specs[","]!, { key: ",", code: "KeyM" })).toBe(true);
    expect(matchesKey(specs["."]!, { key: ".", code: "Comma", shiftKey: true })).toBe(true);
    expect(matchesKey(specs["/"]!, { key: "/", code: "Period", shiftKey: true })).toBe(true);
    expect(matchesKey(specs[","]!, { key: ";", code: "Comma" })).toBe(true);
  });

  it("W3b1-A2 a real Ctrl chord is not an AltGr character, and other keys do not match", () => {
    expect(matchesKey(specs["["]!, { key: "[", code: "BracketLeft", ctrlKey: true })).toBe(false);
    expect(matchesKey({ key: "f" }, { key: "f", code: "KeyF", ctrlKey: true, altKey: true })).toBe(false);
    expect(matchesKey(specs["["]!, { key: "x", code: "KeyX" })).toBe(false);
    expect(matchesKey(specs["]"]!, { key: "[", code: "BracketLeft" })).toBe(false);
  });
});

describe("W3b1-A2 running a command respects what is enabled", () => {
  it("W3b1-A2 a disabled command says why and changes nothing", () => {
    const store = createWaveStore("digital");
    const messages: string[] = [];
    const host: CommandHost = {
      mode: "digital", get state() { return store.getState(); }, dispatch: store.dispatch, model: null, views: [], announce: (t) => messages.push(t), cancel: () => false,
    };
    const fit = commandById("time.fit")!;
    const result = runCommand(fit, host);
    expect(result).toEqual({ ran: false, handled: true, reason: "Nothing is loaded yet" });
    expect(store.getState().view).toEqual({ from: -0.02, to: 1.02 });
    // Esc with nothing to cancel is not handled, so it bubbles to the shell.
    const cancel = commandById("view.cancel")!;
    expect(runCommand(cancel, host)).toEqual({ ran: false, handled: false });
  });
});
