import { useRef, useEffect, useState } from "react";
import { ask } from "../ide/ask";
import { DEFAULT_PREFERENCES, normalizePreferences, type Preferences } from "../ide/preferences";
import { THEME_LABELS, applyTheme, type ThemeName } from "../ide/theme";
import { PaletteChoice } from "./PaletteChoice";
import { UpdateSettings, type UpdatesHandle } from "./UpdateSettings";
import { Modal, NumberInput, useNumberProblems } from "../ui";
import { holdInView } from "../ui/sectionView";
import { Help } from "./FieldHelp";

// `updates` (UPD-2, docs/UPDATES.md) is the window's update controller; its choices are saved as they are made, not by Save settings.
export function SettingsDialog({ preferences, onSave, onClose, updates, part, onProjectSettings }: { preferences: Preferences; onSave: (preferences: Preferences) => void; onClose: () => void; updates?: UpdatesHandle; part?: "updates"; /** Opens the settings of the open project; left out while none is open. */ onProjectSettings?: () => void }) {
  const updatesPart = useRef<HTMLDivElement>(null);
  useEffect(() => { // asked for by name: the dialog begins there and not at the colours
    if (part !== "updates") return undefined;
    updatesPart.current?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)")?.focus({ preventScroll: true });
    return updatesPart.current ? holdInView(updatesPart.current) : undefined;
  }, [part]);
  const [draft, setDraft] = useState(preferences);
  const numbers = useNumberProblems();
  const set = <K extends keyof Preferences>(key: K, value: Preferences[K]) => setDraft({ ...draft, [key]: value });
  const number = (key: "editorFontSize" | "tabSize" | "autoSaveDelayMs" | "terminalFontSize", label: string, min: number, max: number) =>
    <Help id={`ide.${key}`}><label>{label}<NumberInput label={label} whole min={min} max={max} value={draft[key]} onValue={(value) => set(key, value)} {...numbers.guard} /></label></Help>;
  /** The colours show at once; Cancel puts the saved ones back. */
  const preview = (look: Partial<Pick<Preferences, "theme" | "palette">>) => { const next = { ...draft, ...look }; setDraft(next); void applyTheme(next.theme, next.palette); };
  const cancel = () => { void applyTheme(preferences.theme, preferences.palette); onClose(); };
  const dirty = numbers.reason !== null || JSON.stringify(draft) !== JSON.stringify(preferences);
  const toProject = async () => {
    if (dirty && await ask({ title: "Unsaved settings", message: "The changes in IDE settings are not saved.", yes: "Discard and open", no: "Go back", danger: "yes" }) !== "yes") return;
    cancel(); onProjectSettings?.();
  };
  return <Modal open title="IDE settings" size={640} onClose={cancel} dirty={dirty} secondary="Cancel" primary={{ label: "Save settings", disabledReason: numbers.reason ?? undefined, onSelect: () => { onSave(normalizePreferences(draft)); onClose(); } }}><div className="project-settings ide-settings">
    <div className="runtime-body">
      <p>These settings belong to this PC. The clock, the files and the tools of a chip stand in the settings of its project.{!onProjectSettings && " Open a project and click its name at the top."}</p>
      {onProjectSettings && <div className="dialog-bar"><button type="button" onClick={() => void toProject()}>Open Project settings</button></div>}
      <fieldset><legend>Appearance</legend>
        <Help id="ide.theme"><label>Theme<select aria-label="Theme" value={draft.theme} onChange={(event) => preview({ theme: event.target.value as ThemeName })}>{(Object.keys(THEME_LABELS) as ThemeName[]).map((theme) => <option key={theme} value={theme}>{THEME_LABELS[theme]}</option>)}</select></label></Help>
        <PaletteChoice value={draft.palette} theme={draft.theme} onChoose={(palette) => preview({ palette })} />
        <small>Applies at once (preview); Save settings keeps it.</small>
      </fieldset>
      <fieldset><legend>Editor</legend>
        {number("editorFontSize", "Editor font size", 8, 32)}
        {number("tabSize", "Tab size", 1, 8)}
        <Help id="ide.wordWrap" row><label className="setting-enable"><input type="checkbox" checked={draft.wordWrap} onChange={(event) => set("wordWrap", event.target.checked)} />Word wrap</label></Help>
        <Help id="ide.minimap" row><label className="setting-enable"><input type="checkbox" checked={draft.minimap} onChange={(event) => set("minimap", event.target.checked)} />Show minimap</label></Help>
      </fieldset>
      <fieldset><legend>Files</legend>
        <Help id="ide.autoSave"><label>Auto save<select aria-label="Auto save" value={draft.autoSave} onChange={(event) => set("autoSave", event.target.value as Preferences["autoSave"])}><option value="off">Off (Ctrl+S)</option><option value="afterDelay">After a delay</option></select></label></Help>
        {draft.autoSave === "afterDelay" && number("autoSaveDelayMs", "Auto save delay (ms)", 300, 60000)}
        <Help id="ide.confirmTrash" row><label className="setting-enable"><input type="checkbox" checked={draft.confirmTrash} onChange={(event) => set("confirmTrash", event.target.checked)} />Confirm before moving files to the project trash</label></Help>
      </fieldset>
      <fieldset><legend>Projects</legend>
        <Help id="ide.projectsFolder"><label>Projects folder<input aria-label="Projects folder" placeholder="C:\Users\you\NanoMuck" value={draft.projectsFolder} onChange={(event) => set("projectsFolder", event.target.value)} /></label></Help>
        <small>New projects are created here unless you choose another folder in the New project form. Leave empty to choose each time.</small>
      </fieldset>
      <fieldset><legend>Terminal</legend>{number("terminalFontSize", "Terminal font size", 8, 32)}</fieldset>
      {updates && <div ref={updatesPart}><UpdateSettings updates={updates} /></div>}
      <div className="dialog-bar"><button onClick={() => { setDraft(DEFAULT_PREFERENCES); void applyTheme(DEFAULT_PREFERENCES.theme, DEFAULT_PREFERENCES.palette); numbers.reset(); }}>Restore defaults</button></div>
    </div>
  </div></Modal>;
}
