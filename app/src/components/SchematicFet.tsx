import { useId } from "react";
import { FET_NAMES, FET_PINS, fetSize, micrometres, mostFingers, narrowest, noTransistors, type Fet, type FetKind } from "../ide/transistors";
import type { PdkNode } from "../types";
import { NumberInput } from "../ui/NumberInput";
import { Tooltip } from "../ui/Tooltip";
import { Help } from "./FieldHelp";

/** Gate left, body right; the arrow is at the source, which is below for n and above for p. */
const SIGNS: Record<FetKind, string> = {
  n: "M-20 0 L-8 0 M-8 -12 L-8 12 M-2 -18 L-2 18 M-2 -14 L20 -14 L20 -30 M-2 14 L20 14 L20 30 M-2 0 L20 0 M8 9 L15 14 L8 19",
  p: "M-20 0 L-14 0 A3 3 0 1 0 -8 0 A3 3 0 1 0 -14 0 M-8 -12 L-8 12 M-2 -18 L-2 18 M-2 -14 L20 -14 L20 -30 M-2 14 L20 14 L20 30 M-2 0 L20 0 M12 -19 L5 -14 L12 -9",
};

/** The two buttons of the row. Without a process whose transistors are known they are grey; the keyboard still reaches them, and a press says why. */
export function FetButtons({ pdk, blocked, onAdd, onRefused }: { pdk: PdkNode | null | undefined; blocked: boolean; onAdd: (kind: FetKind) => void; onRefused: (why: string) => void }) {
  const id = useId(), why = blocked ? null : noTransistors(pdk);
  return <>{(["n", "p"] as const).map((kind) => {
    const word = kind === "n" ? "NMOS" : "PMOS";
    return <Tooltip key={kind} text={why ?? undefined}><button type="button" aria-label={`${word}, ${FET_NAMES[kind]}`} title={why ? undefined : FET_NAMES[kind]} disabled={blocked} aria-disabled={why ? true : undefined}
      aria-describedby={why ? id : undefined} onClick={() => why ? onRefused(why) : onAdd(kind)}><svg viewBox="-28 -28 56 56" fill="none" stroke="currentColor" strokeWidth="4" aria-hidden="true"><path d={SIGNS[kind]} /></svg><small>{word}</small></button></Tooltip>;
  })}{why && <span id={id} className="ui-sr-only">{why}</span>}</>;
}

/** The sign on the sheet, with its name and W/L beside it. */
export function FetSign({ fet, flip, properties, short }: { fet: Fet; flip: boolean; properties: Record<string, string>; short: (text: string) => string }) {
  const beside = { className: "schematic-beside", x: flip ? -26 : 26, style: flip ? { textAnchor: "end" as const } : undefined };
  return <><path transform={flip ? "scale(-1 1)" : undefined} d={SIGNS[fet.kind]} style={{ fill: "none" }} /><text {...beside} y="-8">{properties.name}</text><text {...beside} y="18">{short(fetSize(fet, properties))}</text></>;
}

const FIELDS = [
  ["W", "Width (µm)", "All fingers together. A wider transistor carries more current and needs more space."],
  ["L", "Length (µm)", "The way from drain to source under the gate. The shortest one is the fastest."],
  ["nf", "Fingers", "The width can be cut into strips that stand side by side. The whole width stays the same."],
] as const;

/** Its size and what its pins are connected to. `onSize` gets the text of the file. */
export function FetFields({ fet, properties, pins, onSize, onLeave }: { fet: Fet; properties: Record<string, string>; pins: string[]; onSize: (name: string, value: string) => void; onLeave: () => void }) {
  const width = micrometres(properties.W, fet), fingers = /^[1-9]\d*$/.test(properties.nf ?? "1") ? Number(properties.nf ?? 1) : null, most = width === null ? undefined : mostFingers(fet, width);
  return <>
    {FIELDS.map(([name, label, about]) => {
      const written = properties[name], value = name === "nf" ? fingers : micrometres(written, fet), formula = Boolean(written) && value === null;
      const rule = name === "W" ? { min: narrowest(fet, fingers ?? 1), unit: "µm" } : name === "L" ? { min: fet.shortest, unit: "µm" } : { min: 1, max: most, whole: true };
      return <div key={name} className="schematic-size"><Help name={label} text={about}><label>{label}{formula ? <input readOnly aria-label={label} value={written} />
        : <NumberInput label={label} value={value} {...rule} onValue={(next) => onSize(name, `${next}${name === "nf" ? "" : fet.unit}`)} onBlur={onLeave} />}</label></Help>
        {formula && <small>Not a plain number for this process: change it in the source.</small>}</div>;
    })}
    <small>Smallest size: {fet.narrowest} µm wide for each finger, {fet.shortest} µm long.{most === 1 && ` Two fingers need a width of ${narrowest(fet, 2)} µm.`}</small>
    <Help name="Pins" text="Connect the body of an n transistor to ground, and the body of a p transistor to the supply. In most circuits the source goes there too."><dl className="schematic-pins" aria-label="Pins">
      {FET_PINS.map((name, index) => <div key={name}><dt>{name}</dt><dd className={pins[index] === "not connected" ? "open" : undefined}>{pins[index]}</dd></div>)}</dl></Help>
  </>;
}
