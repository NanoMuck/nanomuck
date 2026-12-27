/**
 * The parts of a document W6 adds (docs/WAVEFORM_V2.md PER-01, EXP-01, INT-01, INT-03, INT-04, INT-07): the Save view and
 * Export tools of the strip, the follow toggle, the banner of a focus request, the saved-view chips, the minimal run
 * header of the (i) popover and state M7. Names from the file are rendered as text only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MenuList, type MenuEntry } from "../../../ui/Menu";
import { commandById, type Command, type CommandHost } from "../../state/commands";
import type { DigitalIntegration } from "../../integration/useDigitalIntegration";
import { S, fill } from "../strings";
import { ContextMenu } from "../ContextMenu";

const EXPORTS = ["export.image", "export.copyImage", "export.csv", "export.csvAll", "export.copyValues", "view.revert"] as const;
/** At a narrow width the file tools live in the `...` menu. */
export const NARROW_MENU: readonly string[] = ["view.save", ...EXPORTS, "view.shortcuts"];
/** The tight dock strip keeps the Export button; Save view moves into the `...` menu. */
export const TIGHT_MENU: readonly string[] = ["view.save", "view.revert", "view.shortcuts"];

type Tools = Pick<DigitalIntegration, "caption" | "toggleCaption" | "follow" | "toggleFollow" | "dirty">;
type Shown = Pick<DigitalIntegration, "banner" | "dismissBanner" | "chip" | "missing" | "missingText">;

export function FileTools(props: { integration: Tools; host: CommandHost; run(command: Command): void; canProbe: boolean; tight?: boolean }) {
  const { integration, host, tight } = props;
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ x: 0, y: 0 });
  const closeMenu = useCallback(() => setOpen(false), []);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: Event) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open]);
  const save = commandById("view.save")!;
  const saveState = save.enabled(host);
  const revert = commandById("view.revert")!;
  const revertState = revert.enabled(host);
  const entries: MenuEntry[] = EXPORTS.flatMap((id) => {
    const command = commandById(id);
    if (!command) return [];
    const state = command.enabled(host);
    return [{
      id, label: state.ok ? command.title : `${command.title} (${state.reason ?? ""})`, disabled: !state.ok,
      onSelect: () => { setOpen(false); props.run(command); button.current?.focus(); },
    }];
  });
  entries.push({
    id: "export.caption", label: `${S.export.caption}: ${integration.caption ? S.export.on : S.export.off}`, disabled: false,
    onSelect: () => { setOpen(false); integration.toggleCaption(); button.current?.focus(); },
  });
  return (
    <>
      {props.canProbe && !tight ? (
        <button type="button" className="wave-tool" data-tool="follow" aria-pressed={integration.follow} onClick={integration.toggleFollow}>{S.follow.toggle}</button>
      ) : null}
      {/* Without room the menu of the panel has Save view. While something is not saved the button stays: it is the only mark of that. */}
      {host.files?.canSave && (!tight || integration.dirty) ? (
        <button
          type="button" className="wave-tool" data-command="view.save" aria-disabled={saveState.ok ? undefined : true}
          title={integration.dirty ? S.view.unsaved : save.title} onClick={() => props.run(save)}
        >
          {save.title}
          {integration.dirty ? <><span aria-hidden="true" className="wave-unsaved"> •</span><span className="wave-sr-only"> ({S.view.unsaved})</span></> : null}
        </button>
      ) : null}
      {/* Revert view stands beside Save view while there is something to take back (it stays in Export too). */}
      {host.files?.canSave && !tight && integration.dirty ? (
        <button
          type="button" className="wave-tool" data-command="view.revert" aria-disabled={revertState.ok ? undefined : true}
          title={revertState.ok ? revert.title : `${revert.title}: ${revertState.reason ?? ""}`} onClick={() => props.run(revert)}
        >
          {revert.title}
        </button>
      ) : null}
      <span ref={wrap} className="wave-strip-more">
        <button
          ref={button} type="button" className="wave-tool" data-tool="export" aria-haspopup="menu" aria-expanded={open}
          onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setPlace({ x: box.left, y: box.bottom }); setOpen((on) => !on); }}
        >
          {S.export.menu}
        </button>
        {open ? (
          <ContextMenu x={place.x} y={place.y} className="wave-tools-menu" onClose={closeMenu}>
            <MenuList entries={entries} label={S.export.menu} onDismiss={() => { setOpen(false); button.current?.focus(); }} />
          </ContextMenu>
        ) : null}
      </span>
    </>
  );
}

/** The banner of a focus request. */
export function Notices({ integration }: { integration: Pick<Shown, "banner" | "dismissBanner"> }) {
  if (integration.banner === null) return null;
  return (
    <div className="wave-banner" role="status">
      <span className="wave-banner-text">{integration.banner}</span>
      <button type="button" className="wave-tool" onClick={integration.dismissBanner}>{S.focus.dismiss}</button>
    </div>
  );
}

/** What there is to say about the saved view, for a line that is there anyway: a row of its own would take the height from the waves. */
export function ViewChips({ chip, missing, missingText }: Pick<Shown, "chip" | "missing" | "missingText">) {
  return (
    <>
      {chip !== null ? <span className="wave-chip" role="status" data-chip={chip} title={S.view[chip]}>{S.view[chip]}</span> : null}
      {missingText !== null ? (
        <span className="wave-chip" role="status" data-chip="missing" title={fill(S.view.missingList, { names: missing.slice(0, 20).join(", ") })}>
          {missingText}<span className="wave-sr-only">: {missing.slice(0, 20).join(", ")}</span>
        </span>
      ) : null}
    </>
  );
}

/** INT-04, the minimal header of INT-03: the lines of the (i) popover, then the short help. */
export function RunHeader({ integration, bytes, onShowRaw }: { integration: DigitalIntegration; bytes: number | null; onShowRaw?: (() => void) | undefined }) {
  return (
    <div className="wave-header">
      <p className="wave-header-name">{integration.name}</p>
      <dl>
        {integration.header(bytes).map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
      </dl>
      {onShowRaw ? <button type="button" className="wave-tool" onClick={onShowRaw}>{S.header.raw}</button> : null}
      {integration.openNative ? <button type="button" className="wave-tool" data-tool="gtkwave" onClick={integration.openNative}>{S.header.gtkwave}</button> : null}
      <p>{S.helpText}</p>
    </div>
  );
}
