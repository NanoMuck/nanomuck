/**
 * The shortcut sheet (NAV-06, docs/WAVEFORM_V2.md 3.3 Keyboard map): every command of the registry with its keys, grouped as
 * its menu groups them, then the pointer map. The registry is the one source, so a command cannot be missing from the sheet.
 * A key that is found by its physical place (`codes`, the brackets, the comma and the slash) is shown as the character the
 * current keyboard layout puts there when the browser can say (`navigator.keyboard.getLayoutMap`), so the sheet is right on
 * de-DE and fr-FR. Opened with `?` or from the `...` menu; it is the kit's Modal (focus trapped and returned, Esc closes).
 */
import { useEffect, useState } from "react";
import { Modal } from "../../ui/Modal";
import type { Command } from "../state/commands";
import { describeKey, type KeySpec } from "../state/keymap";
import { S } from "./strings";

export type LayoutMap = ReadonlyMap<string, string>;

/** How one key reads on this layout: a key matched by position shows the character the layout types there. */
export function keyLabel(spec: KeySpec, layout: LayoutMap | null): string {
  const code = spec.codes?.[0];
  const typed = layout && code ? layout.get(code) : undefined;
  if (typed && typed.length === 1 && typed.toLowerCase() !== spec.key.toLowerCase()) return describeKey({ ...spec, key: typed.toLowerCase() });
  return describeKey(spec);
}

export function useKeyboardLayout(enabled: boolean): LayoutMap | null {
  const [map, setMap] = useState<LayoutMap | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const keyboard = (navigator as unknown as { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } }).keyboard;
    try { keyboard?.getLayoutMap?.().then((next) => { if (alive) setMap(next); }, () => undefined); } catch { /* a frame without the keyboard map: the keys keep their names */ }
    return () => { alive = false; };
  }, [enabled]);
  return map;
}

export interface ShortcutSheetProps {
  open: boolean;
  commands: readonly Command[];
  onClose(): void;
  /** The pointer map of the mode (default: the digital one; the analog document passes its own, W5a). */
  pointerMap?: readonly (readonly [string, string])[] | undefined;
  /** For tests and hosts that know the layout; otherwise the browser's keyboard map is read. */
  layout?: LayoutMap | null | undefined;
}

export function ShortcutSheet(props: ShortcutSheetProps) {
  const detected = useKeyboardLayout(props.open && props.layout === undefined);
  const layout = props.layout === undefined ? detected : props.layout;
  const groups = new Map<string, Command[]>();
  for (const command of props.commands) {
    const group = command.menu[0] ?? S.menu.view;
    groups.set(group, [...(groups.get(group) ?? []), command]);
  }
  return (
    <Modal open={props.open} title={S.sheet.title} size={640} onClose={props.onClose} secondary={S.sheet.close}>
      {[...groups].map(([group, commands]) => (
        <section key={group} className="wave-sheet-group" aria-label={group}>
          <h3 className="wave-sheet-head">{group}</h3>
          <dl className="wave-sheet-list">
            {commands.map((command) => (
              <div key={command.id} className="wave-sheet-row" data-command={command.id}>
                <dt>{command.title}</dt>
                <dd>
                  {command.keys.length === 0
                    ? <span className="wave-sheet-none">{command.noKeyReason ?? S.sheet.menuOnly}</span>
                    : command.keys.map((spec, i) => <span key={i}>{i > 0 ? <span className="wave-sheet-or"> {S.sheet.or} </span> : null}<kbd>{keyLabel(spec, layout)}</kbd></span>)}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <section className="wave-sheet-group" aria-label={S.sheet.pointer}>
        <h3 className="wave-sheet-head">{S.sheet.pointer}</h3>
        <dl className="wave-sheet-list" data-list="pointer">
          {(props.pointerMap ?? S.sheet.pointerMap).map(([gesture, effect]) => (
            <div key={gesture} className="wave-sheet-row"><dt>{gesture}</dt><dd>{effect}</dd></div>
          ))}
        </dl>
      </section>
    </Modal>
  );
}
