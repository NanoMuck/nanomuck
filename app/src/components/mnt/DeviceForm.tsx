import { useEffect, useRef, type ReactNode } from "react";
import type { MaskDeviceSpec, MaskSet } from "../../api/mntClient";
import { candidateProblem } from "../../experiments/format";
import { limits, NumberInput, numberText, readNumber, type useNumberProblems } from "../../ui";
import { HelpMark } from "../FieldHelp";
import { ReadInput, type Reading } from "../ReadInput";

type Device = MaskSet["devices"][number];
type Param = MaskDeviceSpec["params"][number];
type Guard = ReturnType<typeof useNumberProblems>["guard"];

/** Numbers one after the other: "5 10", "5; 10" or "5, 10". A lone "5,10" can also be 5.1, so it is asked about. */
function readList(text: string, minimum: number | undefined, unit: string): Reading<number[]> {
  const spaced = text.trim().replace(/(?<![\s,;])\s+(?![\s,;])/g, "; ");
  const unclear = candidateProblem(spaced);
  if (unclear) return { problem: unclear };
  const pieces = spaced.split(/[\s,;]+/).filter(Boolean), list: number[] = [];
  if (pieces.length > 50) return { problem: "At most 50 numbers." };
  for (const piece of pieces.length ? pieces : [""]) {
    const read = readNumber(piece, { min: minimum, unit });
    if (read.problem !== undefined) return { problem: read.problem };
    list.push(read.value);
  }
  return { value: list };
}
const listText = (list: number[]) => list.map(numberText).join("; ");

/** The letters that the service can draw on a mask. */
function readLetters(text: string): Reading<string> {
  const strange = [...new Set(text)].filter(letter => letter < " " || letter > "~");
  if (strange.length) return { problem: `The letters of a mask have no ${strange.join(" ")}. Use plain letters, digits and signs.` };
  return text.trim() ? { value: text } : { problem: "Enter a text." };
}
const same = (text: string) => text;

/** A field with its name above it. */
export const Row = ({ name, hint, children }: { name: string; hint?: string; children: ReactNode }) => <label><span>{name}</span>{children}{hint && <small>{hint}</small>}</label>;

/** One size of a device. A size that an older file does not have shows its default. */
function Size({ param, value, onValue, onBlur, guard }: { param: Param; value: unknown; onValue: (value: unknown) => void; onBlur: () => void; guard: Guard }) {
  const { label, unit, minimum } = param, given = value === undefined ? param.default : value, name = unit ? `${label} (${unit})` : label, min = minimum ?? undefined;
  if (typeof param.default === "string") return <Row name={name}><ReadInput label={label} value={typeof given === "string" ? given : ""} read={readLetters} show={same} maxLength={64} onValue={onValue} onBlur={onBlur} guard={guard} /></Row>;
  if (Array.isArray(param.default)) return <Row name={name} hint={`${limits({ min, unit })} Write a blank between two numbers.`.trim()}>
    <ReadInput label={label} value={Array.isArray(given) ? given as number[] : []} read={text => readList(text, min, unit)} show={listText} onValue={onValue} onBlur={onBlur} guard={guard} /></Row>;
  return <Row name={name} hint={limits({ min, unit })}><NumberInput label={label} min={min} unit={unit || undefined} whole={unit === ""} value={typeof given === "number" ? given : null} onValue={onValue} onBlur={onBlur} {...guard} /></Row>;
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** A list of the typed mask set as the service reads it: one that is not there is empty. Null for a list that the service refuses. */
export function listOf(doc: unknown, key: "layers" | "devices" | "rules"): Record<string, unknown>[] | null {
  if (!object(doc)) return null;
  const list = doc[key] === undefined ? [] : doc[key];
  return Array.isArray(list) && list.every(object) ? list : null;
}
/** The mask set of the text with its list of devices, or null when they cannot be shown in fields: a name that is no text would take the window away. */
export function readableDevices(doc: unknown): MaskSet | null {
  const layers = listOf(doc, "layers"), devices = listOf(doc, "devices"), one = (value: unknown, ...kinds: string[]) => kinds.includes(typeof value);
  return layers?.length && layers.every(layer => one(layer.id, "string") && one(layer.name, "string", "undefined"))
    && devices?.every(({ id, type, x, y, params, layers: parts }) => one(id, "string") && one(type, "string") && one(x, "number", "undefined") && one(y, "number", "undefined") && (params === undefined || object(params))
      && (parts === undefined || object(parts) && Object.values(parts).every(layer => layer === null || one(layer, "string")))) ? { ...doc as MaskSet, devices: devices as MaskSet["devices"] } : null;
}

/** The devices of the mask set, one line each; the chosen one with its sizes, its place and the layers of its parts. */
export function DeviceForm({ doc, specs, open, onOpen, busy, guard, onChange, onLeave, onCopy, onRemove, children }: {
  doc: MaskSet; specs: MaskDeviceSpec[]; open: string | null; onOpen: (id: string | null) => void; busy: boolean; guard: Guard;
  /** The device after a change; the changes of one `field` one after the other are one step. */
  onChange: (index: number, device: Device, field: string) => void; onLeave: () => void; onCopy: (index: number, spec: MaskDeviceSpec) => void; onRemove: (index: number) => void; children?: ReactNode;
}) {
  const chosen = useRef<HTMLButtonElement>(null);
  // "Copy" goes away together with the fields it stood in, and the next key must not go to the page.
  useEffect(() => { if (document.activeElement === document.body) chosen.current?.focus(); }, [open]);
  return <section className="mnt-devices" aria-label="Devices">
    <h4>Devices <HelpMark id="mnt.size" /></h4>
    <ul>{doc.devices.map((device, index) => {
      const spec = specs.find(item => item.type === device.type), shown = open === device.id;
      const change = (field: string, next: Partial<Device>) => onChange(index, { ...device, ...next }, field);
      const place = (axis: "x" | "y") => <Row name={`Position ${axis} (µm)`}><NumberInput label={`Position ${axis}`} unit="µm" value={device[axis] ?? 0} onValue={value => change(axis, { [axis]: value })} onBlur={onLeave} {...guard} /></Row>;
      return <li key={`${index}-${device.id}`}>
        <button ref={shown ? chosen : undefined} aria-expanded={shown} onClick={() => onOpen(shown ? null : device.id)}>{device.id} · {spec?.title ?? device.type}</button>
        {shown && <fieldset disabled={busy}>
          {!spec && <p>This kind of device is not in the library, so its sizes stand only in the text below.</p>}
          <div className="mnt-form">
            {spec?.params.map(param => <Size key={param.name} param={param} value={device.params?.[param.name]} guard={guard} onBlur={onLeave} onValue={value => change(param.name, { params: { ...device.params, [param.name]: value } })} />)}
            {place("x")}{place("y")}
            {spec?.roles.map(role => {
              const layer = device.layers?.[role] ?? "", name = spec.roles.length === 1 ? "Layer" : `Layer for the ${role.replaceAll("-", " ")}`;
              return <Row key={role} name={name}><select aria-label={name} value={layer} onChange={event => {
                const { [role]: _, ...others } = device.layers ?? {};
                change(`layer ${role}`, { layers: event.target.value ? { ...device.layers, [role]: event.target.value } : others }); onLeave();
              }}><option value="">not drawn</option>{doc.layers.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
                {layer && !doc.layers.some(item => item.id === layer) && <option value={layer}>{layer} (no such layer)</option>}</select></Row>;
            })}
          </div>
          <div className="micro-actions">{spec && <button onClick={() => onCopy(index, spec)}>Copy</button>}<button onClick={() => onRemove(index)}>Remove</button></div>
        </fieldset>}
      </li>;
    })}</ul>
    {children}
  </section>;
}
