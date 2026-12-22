import { useId, type CSSProperties } from "react";
import { PALETTE_LABELS, type PaletteName, type ThemeName } from "../ide/theme";
import { Help } from "./FieldHelp";
import "./palette-choice.css";

const FAMILIES = Object.keys(PALETTE_LABELS) as PaletteName[];
const sample = (family: PaletteName) => Object.fromEntries(["bg", "panel", "accent"].map(token => [`--sample-${token}`, `var(--sample-${family}-${token})`])) as CSSProperties;

/** The colour families, each as a small sample with its name; one is chosen, like any radio button. The samples follow the theme in force. */
export function PaletteChoice({ value, theme, onChoose }: { value: PaletteName; theme: ThemeName; onChoose: (palette: PaletteName) => void }) {
  const id = useId();
  const own = theme === "contrast";
  return <Help id="ide.palette">
    <span id={`${id}-name`}>Colours</span>
    <div role="radiogroup" aria-labelledby={`${id}-name`} aria-describedby={own ? `${id}-why` : undefined} className="palette-choice">
      {FAMILIES.map(family => <label key={family} className="palette-option" data-selected={family === value}>
        <input type="radio" name="palette" value={family} checked={family === value} disabled={own} onChange={() => onChoose(family)} />
        <span className="palette-sample" style={sample(family)} aria-hidden="true" />
        <span>{PALETTE_LABELS[family]}</span>
      </label>)}
    </div>
    {own && <small id={`${id}-why`}>High contrast has its own colours.</small>}
  </Help>;
}
