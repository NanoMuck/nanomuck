import { Fragment, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import { lefCells, type LefCell } from "../chip/lef";
import type { WaferSpaceBlock, WaferSpaceBlockOrientation, WaferSpaceOrientation, WaferSpaceSram } from "../types";
import { NumberInput, ProblemLine } from "../ui";
import { type OnFormProblem, useFieldProblems, useSaid } from "./CurveLimits";
import { Help, HelpMark } from "./FieldHelp";
import "./wafer-space.css";

const ORIENTATIONS: WaferSpaceOrientation[] = ["N", "S", "E", "W"];
const BLOCK_ORIENTATIONS: WaferSpaceBlockOrientation[] = ["N", "S", "E", "W", "FN", "FS", "FE", "FW"];
/** The key of a table row stays with its macro or block when it is changed and when another row goes away, so a wrong text cannot move to another one. */
const rowKeys = new WeakMap<object, number>(); let rowCount = 0;
const rowKey = (row: object): number => { if (!rowKeys.has(row)) rowKeys.set(row, rowCount++); return rowKeys.get(row)!; };
const changeRow = <T extends object>(rows: T[], index: number, patch: Partial<T>): T[] => rows.map((row, at) => {
  if (at !== index) return row;
  const next = { ...row, ...patch }; rowKeys.set(next, rowKey(row));
  return next;
});
/** Where the cursor goes when a row is taken out: to the same button of the next row, else of the one before, else to the button that adds a row, else to the box with its name. All of them are there before and after. */
const leaveRow = (pressed: HTMLElement) => {
  const box = pressed.closest<HTMLElement>(".placed-blocks")!, all = [...box.querySelectorAll<HTMLElement>(".ws-row-actions > button:last-child")], at = all.indexOf(pressed);
  (all[at + 1] ?? all[at - 1] ?? [...box.children].find((item): item is HTMLButtonElement => item instanceof HTMLButtonElement && !item.disabled) ?? box).focus();
};
const BLOCK_FILES = [["gds", "GDS", /\.gds(2|ii)?$/i], ["lef", "LEF", /\.lef$/i], ["verilog", "Verilog", /\.s?v$/i]] as const;
const PINS: [string, string] = ["VDD", "VSS"];
/** The sentence for a file that the project does not have, with the place of one that has the same name. A name without its ending is still being typed. */
const missingFile = (path: string, ending: RegExp, files: string[]): string | null => {
  const same = (other: string) => other.toLowerCase() === path.toLowerCase(), name = (of: string) => of.split("/").at(-1)!.toLowerCase();
  if (!files.length || !ending.test(path) || files.some(same)) return null;
  const other = files.find((file) => name(file) === name(path));
  return `${path} is not there.${other ? ` A file with this name is at ${other}.` : ""}`;
};

type Numbers = Pick<ReturnType<typeof useFieldProblems>, "reason"> & { guard: Pick<ReturnType<typeof useFieldProblems>["guard"], "onProblem" | "resetKey"> };
/** What a row offers beside Remove: the wafer.space page shows the instance in the design. */
type RowAction = (kind: "SRAM" | "block", index: number, instance: string) => ReactNode;

/** One row for each memory of the process that a wafer.space chip has. */
export function SramRows({ rows, change, numbers, at = [500, 500], blocked, action }: { rows: WaferSpaceSram[]; change: (rows: WaferSpaceSram[]) => void; numbers: Numbers; /** Where a new one begins. */ at?: [number, number]; /** Why none can be added. */ blocked?: string; action?: RowAction }) {
  const set = (index: number, patch: Partial<WaferSpaceSram>) => change(changeRow(rows, index, patch));
  return <div className="placed-blocks" role="group" aria-label="Own memories" tabIndex={-1}>
    {rows.length > 0 && <div className="table-scroll"><table className="ws-table"><thead><tr><th>Instance <HelpMark id="ws.sramInstance" /></th><th>x (µm) <HelpMark id="ws.sramX" /></th><th>y (µm) <HelpMark id="ws.sramY" /></th><th>Orientation <HelpMark id="ws.sramOrientation" /></th><th /></tr></thead><tbody>
      {rows.map((sram, index) => <tr key={rowKey(sram)}>
        <td><input aria-label={`SRAM ${index + 1} instance`} value={sram.instance} onChange={(event) => set(index, { instance: event.target.value })} /></td>
        <td><NumberInput label={`SRAM ${index + 1} x`} min={0} unit="µm" note={false} value={sram.location[0]} onValue={(value) => set(index, { location: [value, sram.location[1]] })} {...numbers.guard} /></td>
        <td><NumberInput label={`SRAM ${index + 1} y`} min={0} unit="µm" note={false} value={sram.location[1]} onValue={(value) => set(index, { location: [sram.location[0], value] })} {...numbers.guard} /></td>
        <td><select aria-label={`SRAM ${index + 1} orientation`} value={sram.orientation ?? "N"} onChange={(event) => set(index, { orientation: event.target.value as WaferSpaceOrientation })}>{ORIENTATIONS.map((item) => <option key={item}>{item}</option>)}</select></td>
        <td className="ws-row-actions">{action?.("SRAM", index, sram.instance)}<button type="button" aria-label={`Remove SRAM ${index + 1}`} onClick={(event) => { leaveRow(event.currentTarget); change(rows.filter((_, i) => i !== index)); }}>Remove</button></td>
      </tr>)}
    </tbody></table></div>}
    <ProblemLine text={numbers.reason} />
    <button type="button" disabled={Boolean(blocked)} title={blocked} onClick={() => change([...rows, { instance: `u_sram${rows.length}`, location: at, orientation: "N" }])}>Add SRAM macro</button>
  </div>;
}

/** The LEF files that were chosen in the rows of the own blocks. A chosen one fills in what its row does not say yet; a name that was typed stays. */
export function useLefs(root: string, write: (change: (rows: WaferSpaceBlock[]) => WaferSpaceBlock[]) => void) {
  const [lefs, setLefs] = useState<Record<string, LefCell[]>>({}), fill = useRef(write);
  fill.current = write;
  const look = useCallback(async (path: string) => {
    const text = await Promise.resolve().then(() => api.readFile(root, path)).catch(() => ""), cells = lefCells(typeof text === "string" ? text : "");
    setLefs((now) => ({ ...now, [path]: cells }));
    return cells;
  }, [root]);
  const read = useCallback(async (key: number, path: string) => {
    const cells = await look(path), only = cells.length === 1 ? cells[0]! : null;
    if (only) fill.current((rows) => {
      const index = rows.findIndex((row) => rowKey(row) === key && row.lef === path), row = rows[index];
      if (!row) return rows;
      const pins = row.power ?? PINS;
      return changeRow(rows, index, { cell: row.cell || only.cell, power: only.pins && pins.every((pin, side) => pin === PINS[side]) ? only.pins : pins });
    });
  }, [look]);
  return { lefs, look, read, forget: useCallback(() => setLefs({}), []) };
}
const lefNote = (block: WaferSpaceBlock, lefs: Record<string, LefCell[]>): string => {
  const cells = lefs[block.lef] ?? [], cell = cells.find((item) => item.cell === block.cell);
  if (!cells.length) return "";
  if (!cell) return ` · The LEF has ${cells.length === 1 ? "the cell" : "the cells"} ${cells.map((item) => item.cell).join(", ")}.`;
  if (!cell.pins) return "";
  return (block.power ?? PINS).every((pin, side) => pin === cell.pins![side]) ? " · Cell and pins are as in the LEF." : ` · The supply pins in the LEF are ${cell.pins.join(" and ")}.`;
};

/** Two rows for each finished block of the project's own: its name, cell, place and turn, and its files and power pins. */
export function OwnBlockRows({ rows, change, files, lefs, sizes, unknownSize, bad, numbers, at = [500, 500], blocked, action }: { rows: WaferSpaceBlock[]; change: (rows: WaferSpaceBlock[]) => void; /** The files of the project; empty while nobody knows them. */ files: string[]; lefs: ReturnType<typeof useLefs>; sizes: Record<string, [number, number] | null | undefined>; unknownSize: string; /** Rows whose place is wrong. */ bad?: Set<number>; numbers: Numbers; at?: [number, number]; blocked?: string; action?: RowAction }) {
  const lists = useId(), set = (index: number, patch: Partial<WaferSpaceBlock>) => change(changeRow(rows, index, patch));
  const setFile = (index: number, kind: "gds" | "lef" | "verilog", path: string) => {
    set(index, { [kind]: path });
    if (kind === "lef" && files.includes(path)) void lefs.read(rowKey(rows[index]!), path);
  };
  return <div className="placed-blocks" role="group" aria-label="Own blocks" tabIndex={-1}>
    {BLOCK_FILES.map(([kind, , ending]) => <datalist key={kind} id={`${lists}-${kind}`}>{files.filter((file) => ending.test(file)).map((file) => <option key={file} value={file} />)}</datalist>)}
    {rows.length > 0 && <div className="table-scroll"><table className="ws-table ws-blocks"><thead><tr><th>Instance <HelpMark id="ws.blockInstance" /></th><th>Cell <HelpMark id="ws.blockCell" /></th><th>x (µm) <HelpMark id="ws.sramX" /></th><th>y (µm) <HelpMark id="ws.sramY" /></th><th>Orientation <HelpMark id="ws.blockOrientation" /></th><th /></tr></thead><tbody>
      {rows.map((block, index) => { const size = sizes[block.instance]; return <Fragment key={rowKey(block)}><tr className={bad?.has(index) ? "tt-bad" : undefined}>
        <td><input aria-label={`Block ${index + 1} instance`} value={block.instance} onChange={(event) => set(index, { instance: event.target.value })} /></td>
        <td><input aria-label={`Block ${index + 1} cell`} value={block.cell} onChange={(event) => set(index, { cell: event.target.value })} /></td>
        <td><NumberInput label={`Block ${index + 1} x`} min={0} unit="µm" note={false} value={block.location[0]} onValue={(value) => set(index, { location: [value, block.location[1]] })} {...numbers.guard} /></td>
        <td><NumberInput label={`Block ${index + 1} y`} min={0} unit="µm" note={false} value={block.location[1]} onValue={(value) => set(index, { location: [block.location[0], value] })} {...numbers.guard} /></td>
        <td><select aria-label={`Block ${index + 1} orientation`} value={block.orientation ?? "N"} onChange={(event) => set(index, { orientation: event.target.value as WaferSpaceBlockOrientation })}>{BLOCK_ORIENTATIONS.map((item) => <option key={item}>{item}</option>)}</select></td>
        <td className="ws-row-actions">{action?.("block", index, block.instance)}<button type="button" aria-label={`Remove block ${index + 1}`} onClick={(event) => { leaveRow(event.currentTarget); change(rows.filter((_, i) => i !== index)); }}>Remove</button></td>
      </tr>
      <tr className={`ws-block-more${bad?.has(index) ? " tt-bad" : ""}`}><td colSpan={6}><div className="ws-block-files">
        {BLOCK_FILES.map(([kind, name, ending]) => <Help key={kind} id="ws.blockFiles" name={`${name} file`}><label>{name} file<input aria-label={`Block ${index + 1} ${name} file`} list={`${lists}-${kind}`} placeholder={`layout/${block.cell || "block"}.${kind === "verilog" ? "v" : kind}`} aria-invalid={missingFile(block[kind], ending, files) ? true : undefined} value={block[kind]} onChange={(event) => setFile(index, kind, event.target.value)} /></label></Help>)}
        {(block.power ?? PINS).map((pin, side) => <Help key={side} id="ws.blockPins" name={side ? "Ground pin" : "Power pin"}><label>{side ? "Ground" : "Power"} pin<input aria-label={`Block ${index + 1} ${side ? "ground" : "power"} pin`} value={pin} onChange={(event) => { const power = [...(block.power ?? PINS)] as [string, string]; power[side] = event.target.value; set(index, { power }); }} /></label></Help>)}
      </div>
        {BLOCK_FILES.map(([kind, , ending]) => missingFile(block[kind], ending, files)).filter(Boolean).map((text) => <small key={text} className="tt-bad" role="status">{text} </small>)}
        <small>{size ? `${size[0]} × ${size[1]} µm` : unknownSize}{lefNote(block, lefs.lefs)}</small></td></tr></Fragment>; })}
    </tbody></table></div>}
    <ProblemLine text={numbers.reason} />
    <button type="button" disabled={Boolean(blocked)} title={blocked} onClick={() => change([...rows, { instance: `u_block${rows.length}`, cell: "", gds: "", lef: "", verilog: "", location: at, orientation: "N", power: ["VDD", "VSS"] }])}>Add own block</button>
  </div>;
}

/** The first thing that the project file would refuse. The names follow its rules (schemas/project.schema.json). */
const PATH = /^[A-Za-z_][A-Za-z0-9_.[\]]*$/, NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const twice = (names: string[], index: number) => names.indexOf(names[index]!) < index ? `${names[index]} is there twice. Two parts of the circuit cannot have one name.` : null;
const inCircuit = (name: string) => PATH.test(name) ? null : "write its name as in the circuit, for example u_ram, or u_soc.u_ram inside another part.";
const firstOf = (kind: string, rows: number, said: (index: number) => string | null): string | null => {
  for (let index = 0; index < rows; index++) { const problem = said(index); if (problem) return `${kind} ${index + 1}: ${problem}`; }
  return null;
};
const rowsOf = <T extends object>(value: unknown, keys: string[]): T[] | null => Array.isArray(value) && value.every((row) => row && typeof row === "object" && Array.isArray((row as { location?: unknown }).location) && keys.every((key) => typeof (row as Record<string, unknown>)[key] === "string")) ? value as T[] : null;
const AS_TEXT = "A row has a value of another kind. Correct it under Edit as text.";
const EXAMPLES = "Switch the example SRAMs of the template off first.";
const CHECKED = <small>x and y are the lower left corner of the part on the chip, in micrometres. The page of the target (Search → wafer.space) draws these places and says whether they fit.</small>;

interface FormProps { value: unknown; change: (value: unknown) => void; onProblem: OnFormProblem; /** The target keeps the two example memories of its template. */ examples: boolean }
/** `target.srams` in Project settings. */
export function SramForm({ value, change, onProblem, examples }: FormProps) {
  const numbers = useFieldProblems(), rows = rowsOf<WaferSpaceSram>(value ?? [], ["instance"]), names = rows?.map((row) => row.instance) ?? [];
  useSaid(!rows ? AS_TEXT : firstOf("SRAM", rows.length, (index) => inCircuit(names[index]!) ?? twice(names, index)) ?? numbers.reason, numbers.typed, onProblem);
  return rows && <>{CHECKED}<SramRows rows={rows} change={change} numbers={numbers} blocked={examples ? EXAMPLES : undefined} /></>;
}
/** `target.blocks` in Project settings. */
export function OwnBlockForm({ value, change, onProblem, examples, root, files }: FormProps & { root: string; files: string[] }) {
  const numbers = useFieldProblems(), rows = rowsOf<WaferSpaceBlock>(value ?? [], ["instance", "cell", "gds", "lef", "verilog"]), names = rows?.map((row) => row.instance) ?? [];
  const now = useRef(rows); now.current = rows;
  const lefs = useLefs(root, (fill) => { if (now.current) change(fill(now.current)); }), { look } = lefs;
  const known = (rows ?? []).map((row) => row.lef).filter((path) => files.includes(path)).join("\n");
  useEffect(() => { for (const path of new Set(known.split("\n").filter(Boolean))) void look(path); }, [known, look]);
  const wrong = (row: WaferSpaceBlock, index: number): string | null => inCircuit(row.instance) ?? twice(names, index) ?? (NAME.test(row.cell) ? null : "write the name of its cell. A LEF file with one cell fills it in.")
    ?? BLOCK_FILES.flatMap(([kind, name]) => row[kind] ? [] : `choose its ${name} file.`)[0] ?? ((row.power ?? PINS).every((pin) => NAME.test(pin)) ? null : "write the names of its power pin and its ground pin.");
  useSaid(!rows ? AS_TEXT : firstOf("Block", rows.length, (index) => wrong(rows[index]!, index)) ?? numbers.reason, numbers.typed, onProblem);
  if (!rows) return null;
  const sizes = Object.fromEntries(rows.map((row) => [row.instance, lefs.lefs[row.lef]?.find((item) => item.cell === row.cell)?.size]));
  return <>{CHECKED}<small> The GDS is the layout, the LEF its outline with the pins, and the Verilog file its model: a module with the ports and nothing inside. Make block files, under a layout check that passed, writes all three.</small>
    <OwnBlockRows rows={rows} change={change} files={files} lefs={lefs} sizes={sizes} unknownSize="Its size is not known: choose a LEF file of the project." numbers={numbers} blocked={examples ? EXAMPLES : undefined} /></>;
}

export type Turn = "N" | "S" | "FN" | "FS";
const TURNS: Array<[Turn, string]> = [["N", "N, upright"], ["S", "S, upside down"], ["FN", "FN, mirrored"], ["FS", "FS, mirrored and upside down"]];
interface Place { block: string; location: [number, number]; orientation?: Turn }
const PLACE = /^[A-Za-z_][A-Za-z0-9_$.[\]]*$/;
/** `asic.macros` in Project settings: where the blocks stand that the project builds itself. */
export function PlaceForm({ value, change, onProblem, blocks }: { value: unknown; change: (value: unknown) => void; onProblem: OnFormProblem; /** The names of these blocks. */ blocks: string[] }) {
  const made = useRef(0), numbers = useFieldProblems();
  const given = value && typeof value === "object" && Object.values(value).every((place: Place) => typeof place?.block === "string" && Array.isArray(place.location)) ? value as Record<string, Place> : null;
  const [rows, setRows] = useState(() => Object.entries(given ?? {}).map(([name, place]) => ({ id: made.current++, name, place }))), names = rows.map((row) => row.name);
  const differ = (all: typeof rows) => new Set(all.map((row) => row.name)).size === all.length;
  useSaid(!given ? AS_TEXT : firstOf("Place", rows.length, (index) => PLACE.test(names[index]!) ? twice(names, index) ?? (blocks.includes(rows[index]!.place.block) ? null : `choose its block. ${rows[index]!.place.block || "It"} is not among the blocks of this project.`) : "write its name as in the circuit, for example u_ram.") ?? numbers.reason, numbers.typed || !differ(rows), onProblem);
  if (!given) return null;
  // Two places of one name would become one in the file: they stay here until the names differ.
  const write = (next: typeof rows) => { setRows(next); if (differ(next)) change(Object.fromEntries(next.map((row) => [row.name, row.place]))); };
  const set = (id: number, patch: Partial<Place> & { name?: string }) => write(rows.map((row) => { if (row.id !== id) return row; const { name = row.name, ...place } = patch; return { ...row, name, place: { ...row.place, ...place } }; }));
  return <div className="placed-blocks" role="group" aria-label="Places of finished blocks" tabIndex={-1}>
    {rows.length > 0 && <div className="table-scroll"><table className="ws-table"><thead><tr><th>Name in the circuit</th><th>Block</th><th>x (µm)</th><th>y (µm)</th><th>Turn</th><th /></tr></thead><tbody>
      {rows.map(({ id, name, place }, index) => <tr key={id}>
        <td><input aria-label={`Place ${index + 1} name`} spellCheck={false} value={name} onChange={(event) => set(id, { name: event.target.value.trim() })} /></td>
        <td><select aria-label={`Place ${index + 1} block`} value={place.block} onChange={(event) => set(id, { block: event.target.value })}>{!blocks.includes(place.block) && <option value={place.block}>{place.block ? `${place.block} (not there)` : "Choose…"}</option>}{blocks.map((block) => <option key={block}>{block}</option>)}</select></td>
        {([0, 1] as const).map((axis) => <td key={axis}><NumberInput label={`Place ${index + 1} ${axis ? "y" : "x"}`} min={0} unit="µm" note={false} value={place.location[axis]} onValue={(next) => set(id, { location: axis ? [place.location[0], next] : [next, place.location[1]] })} {...numbers.guard} /></td>)}
        <td><select className="ws-turn" aria-label={`Place ${index + 1} turn`} value={place.orientation ?? "N"} onChange={(event) => set(id, { orientation: event.target.value as Turn })}>{TURNS.map(([turn, said]) => <option key={turn} value={turn}>{said}</option>)}</select></td>
        <td className="ws-row-actions"><button type="button" aria-label={`Remove place ${index + 1}`} onClick={(event) => { leaveRow(event.currentTarget); write(rows.filter((row) => row.id !== id)); }}>Remove</button></td>
      </tr>)}
    </tbody></table></div>}
    <button type="button" aria-label="Add a place" disabled={!blocks.length} title={blocks.length ? undefined : "Add a block below first"} onClick={() => write([...rows, { id: made.current++, name: "", place: { block: blocks.length === 1 ? blocks[0]! : "", location: [0, 0], orientation: "N" } }])}>Add a place</button>
    <small> x and y are the lower left corner of the block on the chip, in micrometres. The build moves it to the nearest wire track and joins its power pins to the power grid of the chip.</small>
  </div>;
}

export interface OwnBuild { sources: string[]; clock: { port: string; periodNs: number }; dieArea: [number, number, number, number] }
const HDL = /\.s?vh?$/i, short = (size: number) => Number(size.toFixed(4));
/** One block that the project builds by itself first: its files, its clock and its size. */
export function OwnBuildFields({ name, build, files, circuit, change, takeOut, remove, onProblem }: { name: string; build: OwnBuild; files: string[]; /** The files of the circuit around it. */ circuit: string[]; change: (build: OwnBuild) => void; takeOut: (files: string[]) => void; remove: () => void; onProblem: OnFormProblem }) {
  const numbers = useFieldProblems(), { sources, clock, dieArea: [left, bottom, right, top] } = build, both = sources.filter((file) => circuit.includes(file));
  useSaid(!sources.length ? `Choose the files of ${name}.` : !clock.port ? `Write the clock input of ${name}.` : numbers.typed ? numbers.reason : right <= left || top <= bottom ? `Write the width and the height of ${name}.` : numbers.reason, numbers.typed, onProblem);
  // A pressed button here goes away with its file: the cursor stays at the files of the block.
  const free = files.filter((file) => HDL.test(file) && !sources.includes(file)), more = useRef<HTMLSelectElement>(null);
  return <div role="group" aria-label={`Block ${name}`} className="own-build">
    <p><b>{name}</b> · {sources.length ? sources.map((file) => <Fragment key={file}><code>{file}</code> <button type="button" aria-label={`Take ${file} out of ${name}`} onClick={() => { more.current?.focus(); change({ ...build, sources: sources.filter((item) => item !== file) }); }}>Take out</button> </Fragment>) : "no file yet"}</p>
    <Help id="block.files" className="wide"><label>Add a file<select ref={more} aria-label={`Add a file to ${name}`} value="" onChange={(event) => event.target.value && change({ ...build, sources: [...sources, event.target.value] })}><option value="">Choose…</option>{free.map((file) => <option key={file}>{file}</option>)}</select></label></Help>
    {both.length > 0 && <p role="status" className="settings-warning">{both.join(", ")} {both.length > 1 ? "are also files" : "is also a file"} of the circuit. A build then stops, because the block would be in the chip twice. <button type="button" onClick={() => { more.current?.focus(); takeOut(both); }}>Take {both.length > 1 ? "them" : "it"} out of the circuit files</button></p>}
    <Help id="block.clock"><label>Clock input<input aria-label={`Clock input of ${name}`} spellCheck={false} value={clock.port} onChange={(event) => change({ ...build, clock: { ...clock, port: event.target.value.trim() } })} /></label></Help>
    <Help id="block.period"><label>Clock period (ns)<NumberInput label={`Clock period of ${name}`} above={0} clock unit="ns" note={false} value={clock.periodNs} onValue={(periodNs) => change({ ...build, clock: { ...clock, periodNs } })} {...numbers.guard} /></label></Help>
    <Help id="block.width"><label>Width (µm)<NumberInput label={`Width of ${name}`} above={0} unit="µm" note={false} value={short(right - left) || null} onValue={(width) => change({ ...build, dieArea: [left, bottom, short(left + width), top] })} {...numbers.guard} /></label></Help>
    <Help id="block.height"><label>Height (µm)<NumberInput label={`Height of ${name}`} above={0} unit="µm" note={false} value={short(top - bottom) || null} onValue={(height) => change({ ...build, dieArea: [left, bottom, right, short(bottom + height)] })} {...numbers.guard} /></label></Help>
    <ProblemLine text={numbers.reason} />
    <small>After saving, build it once by itself: Search (Ctrl+Shift+P) → Build block {name}. The build of the chip takes the newest build of the block. That one must have passed.</small>
    <button type="button" onClick={remove}>Remove block {name}</button>
  </div>;
}
