import { minutesSince } from "../ide/closing";
import { formatWhen } from "../ide/dates";
import { Fragment, useCallback, useEffect, useId, useState } from "react";
import { api } from "../api/client";
import { lefCells, type LefCell } from "../chip/lef";
import type { ProjectInfo, WaferSpaceBlock, WaferSpaceBlockOrientation, WaferSpaceOrientation, WaferSpaceSram, WaferSpaceStatus, WaferSpaceTarget } from "../types";
import { Modal, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { ExternalLink } from "./ExternalLink";
import { Help, HelpMark } from "./FieldHelp";
import { FileLocation } from "./FileLocation";
import "./wafer-space.css";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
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
const BLOCK_FILES = [["gds", "GDS", /\.gds(2|ii)?$/i], ["lef", "LEF", /\.lef$/i], ["verilog", "Verilog", /\.s?v$/i]] as const;
const PINS: [string, string] = ["VDD", "VSS"];
/** The sentence for a file that the project does not have, with the place of one that has the same name. A name without its ending is still being typed. */
const missingFile = (path: string, ending: RegExp, files: string[]): string | null => {
  const same = (other: string) => other.toLowerCase() === path.toLowerCase(), name = (of: string) => of.split("/").at(-1)!.toLowerCase();
  if (!files.length || !ending.test(path) || files.some(same)) return null;
  const other = files.find((file) => name(file) === name(path));
  return `${path} is not there.${other ? ` A file with this name is at ${other}.` : ""}`;
};
/** The process of wafer.space, and the module that its template puts into the frame. */
const WS_PDK = "gf180mcuD", WS_TOP = "chip_core";

/** Outline of a placed SRAM macro: E and W are rotated by 90°. */
export function sramOutline(sram: WaferSpaceSram, size: [number, number]): [number, number, number, number] {
  const [width, height] = sram.orientation === "E" || sram.orientation === "W" ? [size[1], size[0]] : size;
  return [sram.location[0], sram.location[1], sram.location[0] + width, sram.location[1] + height];
}

/** Outline of a placed own block of the given size (from its LEF): E, W, FE and FW are rotated by 90°. */
export function blockOutline(block: WaferSpaceBlock, size: [number, number]): [number, number, number, number] {
  const turned = ["E", "W", "FE", "FW"].includes(block.orientation ?? "N");
  const [width, height] = turned ? [size[1], size[0]] : size;
  return [block.location[0], block.location[1], block.location[0] + width, block.location[1] + height];
}

/** The daemon's pre-build placement checks, run on the unsaved draft: which SRAM macros and
 * own blocks sit outside the core area, overlap another or repeat an instance. ``bad`` holds
 * the SRAM indexes, ``badBlocks`` the block indexes. A block whose size is unknown (its LEF
 * is not saved or not read yet) is left out; the daemon checks it when the file is there. */
export function placementProblems(srams: WaferSpaceSram[], size: [number, number], core: number[],
  blocks: WaferSpaceBlock[] = [], blockSizes: Record<string, [number, number] | null> = {}): { messages: string[]; bad: Set<number>; badBlocks: Set<number> } {
  const messages: string[] = []; const bad = new Set<number>(); const badBlocks = new Set<number>();
  type Item = { label: string; outline: [number, number, number, number]; mark: () => void };
  const items: Item[] = [
    ...srams.map((sram, index) => ({ label: `SRAM ${sram.instance}`, outline: sramOutline(sram, size), mark: () => bad.add(index) })),
    ...blocks.flatMap((block, index) => { const known = blockSizes[block.instance];
      return known ? [{ label: `block ${block.instance}`, outline: blockOutline(block, known), mark: () => badBlocks.add(index) }] : []; }),
  ];
  const um = (value: number) => Number(value.toFixed(2)).toString();
  const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
  items.forEach(({ label, outline: [x0, y0, x1, y1], mark }) => {
    if (x0 < core[0] || y0 < core[1] || x1 > core[2] || y1 > core[3]) {
      mark();
      messages.push(`${capital(label)} (${um(x0)}, ${um(y0)})–(${um(x1)}, ${um(y1)}) is outside the core area (${core.map(um).join(", ")})`);
    }
  });
  items.forEach((a, index) => items.slice(index + 1).forEach((b) => {
    if (a.outline[0] < b.outline[2] && b.outline[0] < a.outline[2] && a.outline[1] < b.outline[3] && b.outline[1] < a.outline[3]) {
      a.mark(); b.mark();
      messages.push(`${capital(a.label)} overlaps ${b.label.replace(/^SRAM /, "")}`);
    }
  }));
  srams.forEach((sram, index) => {
    if (srams.findIndex((other) => other.instance === sram.instance) !== index) { bad.add(index); messages.push(`SRAM instance ${sram.instance} is listed twice`); }
  });
  blocks.forEach((block, index) => {
    if (blocks.findIndex((other) => other.instance === block.instance) !== index || srams.some((sram) => sram.instance === block.instance)) {
      badBlocks.add(index); messages.push(`Block instance ${block.instance} is listed twice`);
    }
  });
  return { messages, bad, badBlocks };
}

/** Corners the template's checkers require: setup at *tt*, hold at every corner. */
export function requiredCorner(kind: "setup" | "hold", corner: string): boolean {
  return kind === "hold" || corner.includes("_tt_");
}

export const PAD_ROLES: Record<string, string> = {
  clock: "Clock", reset: "Reset", input: "Input", bidir: "Bidirectional", analog: "Analog",
  "io-supply": "I/O supply (DVDD/DVSS)", "core-supply": "Core supply (VDD/VSS)", other: "Other",
};
type Side = "south" | "east" | "north" | "west";

/** Where a pad is drawn: each side is in increasing coordinate order (south/north left to
 * right, east/west bottom to top), evenly spaced. */
export function padBox(side: Side, index: number, count: number, width: number, height: number): [number, number, number, number] {
  const depth = Math.min(width, height) * 0.07;
  const along = (side === "south" || side === "north" ? width : height) - 2 * depth;  // corners stay clear
  const pitch = along / count;
  const length = pitch * 0.72;
  const centre = depth + pitch * (index + 0.5);
  if (side === "south") return [centre - length / 2, 0, length, depth];
  if (side === "north") return [centre - length / 2, height - depth, length, depth];
  if (side === "west") return [0, centre - length / 2, depth, length];
  return [width - depth, centre - length / 2, depth, length];
}

function Floorplan({ die, core, srams, size, ring, asyncPads, bad, blocks = [], blockSizes = {}, badBlocks = new Set() }: {
  die: number[]; core: number[]; srams: WaferSpaceSram[]; size: [number, number];
  ring?: WaferSpaceStatus["padRing"]; asyncPads: Set<string>; bad: Set<number>;
  blocks?: WaferSpaceBlock[]; blockSizes?: Record<string, [number, number] | null>; badBlocks?: Set<number>;
}) {
  const [, , width, height] = die;
  return <svg className="ws-floorplan" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Floorplan: die, pads, core area, SRAM macros and own blocks">
    <g transform={`translate(0 ${height}) scale(1 -1)`}>
      <rect x={0} y={0} width={width} height={height} className="ws-die" />
      <rect x={core[0]} y={core[1]} width={core[2] - core[0]} height={core[3] - core[1]} className="ws-core" />
      {srams.map((sram, index) => { const [x0, y0, x1, y1] = sramOutline(sram, size); return <rect key={index} x={x0} y={y0} width={x1 - x0} height={y1 - y0} className={bad.has(index) ? "ws-macro ws-macro-bad" : "ws-macro"}><title>{sram.instance}{bad.has(index) ? " · does not fit here" : ""}</title></rect>; })}
      {blocks.map((block, index) => { const known = blockSizes[block.instance]; if (!known) return null; const [x0, y0, x1, y1] = blockOutline(block, known); return <rect key={`b${index}`} x={x0} y={y0} width={x1 - x0} height={y1 - y0} className={badBlocks.has(index) ? "ws-block ws-macro-bad" : "ws-block"}><title>{block.instance} ({block.cell}){badBlocks.has(index) ? " · does not fit here" : ""}</title></rect>; })}
      {ring && (Object.keys(ring) as Side[]).flatMap((side) => ring[side].map((pad, index) => {
        const [x, y, w, h] = padBox(side, index, ring[side].length, width, height);
        return <rect key={`${side}-${index}`} x={x} y={y} width={w} height={h} className={`ws-pad ws-pad-${pad.role}${asyncPads.has(pad.port) ? " ws-pad-async" : ""}`}>
          <title>{`${pad.port} · ${PAD_ROLES[pad.role] ?? pad.role} · ${side} ${index + 1}${asyncPads.has(pad.port) ? " · asynchronous" : ""}`}</title></rect>;
      }))}
    </g>
  </svg>;
}

/** wafer.space GF180MCU whole-chip target: settings, SRAM placement, asynchronous inputs,
 * latest build with every timing corner, the official precheck and the GDS to submit. */
export function WaferSpacePanel({ project, beforeSave, saveProject, onSaved, onBuild, onInspect, onLocate, onClose }: {
  project: ProjectInfo; beforeSave: () => Promise<void>; saveProject: typeof api.saveSettings; onSaved: (project: ProjectInfo) => Promise<void>;
  onBuild: () => void; onInspect: (job: string) => void; onLocate?: (instance: string) => void; onClose: () => void;
}) {
  const [status, setStatus] = useState<WaferSpaceStatus & { closed?: boolean } | null>(null);
  const [draft, setDraft] = useState<WaferSpaceTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The LEF files that were chosen since the target was read. */
  const [lefs, setLefs] = useState<Record<string, LefCell[]>>({});

  const load = useCallback(async () => {
    try {
      const next = await api.waferSpaceStatus(project.descriptorPath);
      setStatus(next); setDraft(next.target ? structuredClone(next.target) : null); setLefs({});
    } catch (reason) { setError(message(reason)); }
  }, [project.descriptorPath]);
  // Also when the target was changed outside this form and the file was read again: the next save writes what stands here.
  const saved = JSON.stringify(project.descriptor.target);
  useEffect(() => { void load(); }, [load, saved]);

  const sramNumbers = useNumberProblems(), blockNumbers = useNumberProblems();
  const numberProblem = sramNumbers.reason ?? blockNumbers.reason;
  const dirty = Boolean(status?.target && draft && (numberProblem || JSON.stringify(status.target) !== JSON.stringify(draft)));
  const save = async (target: WaferSpaceTarget | null = draft, descriptor = project.descriptor) => {
    if (!target) return;
    setBusy(true); setError(null);
    try {
      await beforeSave();
      const next = await saveProject(project, { ...descriptor, target } as ProjectInfo["descriptor"]);
      await onSaved(next);
      await load();
    } catch (reason) { setError(message(reason)); } finally { setBusy(false); }
  };
  const update = (patch: Partial<WaferSpaceTarget>) => draft && setDraft({ ...draft, ...patch });
  const srams = draft?.srams ?? [];
  const setSram = (index: number, patch: Partial<WaferSpaceSram>) => update({ srams: changeRow(srams, index, patch) });
  const blocks = draft?.blocks ?? [];
  const setBlock = (index: number, patch: Partial<WaferSpaceBlock>) => update({ blocks: changeRow(blocks, index, patch) });
  const lists = useId();
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    if (!status?.target) return;
    let here = true;
    void (async () => { try { const found = await api.listFiles(project.root); if (here) setFiles(found.filter((file) => file.kind === "file").map((file) => file.path).sort()); } catch { /* without a list the names are typed */ } })();
    return () => { here = false; };
  }, [project.root, status]);
  /** A chosen LEF fills in what the row does not say yet. A name that was typed stays. */
  const readLef = async (key: number, path: string) => {
    const cells = lefCells(await api.readFile(project.root, path).catch(() => "")), only = cells.length === 1 ? cells[0]! : null;
    setLefs((now) => ({ ...now, [path]: cells }));
    if (only) setDraft((now) => {
      const rows = now?.blocks ?? [], index = rows.findIndex((row) => rowKey(row) === key && row.lef === path), row = rows[index];
      if (!now || !row) return now;
      const pins = row.power ?? PINS;
      return { ...now, blocks: changeRow(rows, index, { cell: row.cell || only.cell, power: only.pins && pins.every((pin, side) => pin === PINS[side]) ? only.pins : pins }) };
    });
  };
  const setBlockFile = (index: number, kind: "gds" | "lef" | "verilog", path: string) => {
    setBlock(index, { [kind]: path });
    if (kind === "lef" && files.includes(path)) void readLef(rowKey(blocks[index]!), path);
  };
  const lefNote = (block: WaferSpaceBlock): string => {
    const cells = lefs[block.lef] ?? [], cell = cells.find((item) => item.cell === block.cell);
    if (!cells.length) return "";
    if (!cell) return ` · The LEF has ${cells.length === 1 ? "the cell" : "the cells"} ${cells.map((item) => item.cell).join(", ")}.`;
    if (!cell.pins) return "";
    return (block.power ?? PINS).every((pin, side) => pin === cell.pins![side]) ? " · Cell and pins are as in the LEF." : ` · The supply pins in the LEF are ${cell.pins.join(" and ")}.`;
  };
  // Sizes: from a LEF that was just chosen, else for saved blocks (the daemon reads each LEF); a renamed instance keeps its row's size.
  const blockSizes: Record<string, [number, number] | null> = {};
  blocks.forEach((block, index) => {
    const saved = status?.target?.blocks?.[index];
    blockSizes[block.instance] = lefs[block.lef]?.find((item) => item.cell === block.cell)?.size ?? status?.blockSizes?.[block.instance] ?? (saved && saved.lef === block.lef && saved.cell === block.cell ? status?.blockSizes?.[saved.instance] ?? null : null);
  });
  const asyncInputs = new Set(draft?.asyncInputs ?? []);
  const toggleAsync = (pad: string) => {
    const next = new Set(asyncInputs); if (next.has(pad)) next.delete(pad); else next.add(pad);
    update({ asyncInputs: (status?.pads ?? []).filter((item) => next.has(item)) });
  };
  const slot = status?.slots.find((item) => item.name === (draft?.slot ?? "0p5x0p5"));
  const build = status?.build, built = Boolean(build && build.state !== "none"), closed = status?.closed;
  // The word of the record, not the state: a build that is out of date already runs all the same.
  const building = Boolean(build?.job && ["queued", "running"].includes(build.status ?? ""));
  const runsFor = building ? minutesSince(build!.createdAt) : null;
  // The checks explain themselves below; the reason above names them instead of repeating them.
  const open = (build?.checks ?? []).filter((check) => check.status !== "passed");
  const failed = build?.error?.startsWith("Build not accepted:") ? open.filter((check) => check.status !== "review") : [];
  const listed = open.filter((check) => check.id !== "ws_precheck" || !build?.precheck);
  const clock = project.descriptor.asic?.clock?.periodNs;
  // The saved file is checked by the daemon (status.errors); the draft is checked here, so a
  // slot or SRAM change that cannot build says so before it is saved.
  const draftCheck = slot && status ? placementProblems(srams, status.sram.size, slot.coreArea, blocks, blockSizes) : { messages: [], bad: new Set<number>(), badBlocks: new Set<number>() };
  const draftBlocked = dirty && draftCheck.messages.length > 0;

  // A design without a target: the cell library decides the supply domain, and the template looks for a module of this name.
  const { asic, design } = project.descriptor;
  const domain = status?.domains.find((item) => item.scl === asic?.scl);
  const beforeFrame = [
    !domain && `Chip process: choose ${WS_PDK} and the cell library ${status?.domains.map((item) => item.scl).join(" or ")}. Now: ${asic?.pdk ?? "none"}, ${asic?.scl ?? "none"}.`,
    design?.top !== WS_TOP && `Top module: name the module with your whole circuit ${WS_TOP}. Now: ${design?.top || "none"}.`,
  ].filter(Boolean) as string[];
  const addFrame = () => {
    if (!status || !domain) return;
    // The frame has its own timing file: one for the ports of chip_core would leave the chip without a clock.
    const framed = { ...asic! }; delete framed.sdc;
    return save({ profile: status.profile, slot: "0p5x0p5", domain: domain.name, sram: false, cob: true, asyncInputs: [] }, { ...project.descriptor, asic: framed });
  };

  /** Before the settings once there is a build: who comes back wants its answer. */
  const result = <>
    <section className="tt-section"><strong>Latest build</strong>
      {!build || build.state === "none" ? <span>No build yet. A whole-chip build takes about an hour on a laptop, and longer on a slow or busy one.</span> : <>
        <span className={build.state === "ready" || build.state === "accepted" ? "tt-ok" : build.state === "running" ? "" : "tt-bad"}>
          {build.state === "ready" ? "Accepted, and wafer.space's official precheck passed." :
            build.state === "accepted" ? "Accepted; the official precheck has not passed." :
            build.status === "queued" ? `Build ${build.job} waits for another build. Then it starts by itself.` :
            build.state === "running" ? `Build ${build.job} is running.` :
            build.state === "stale" ? `Out of date: ${build.stale}.` : `Not accepted: ${failed.length > 0 ? `${failed.map((check) => check.label).join(", ")}. The reasons are below.` : build.error ?? "see the checklist"}`}
        </span>
        <small>Job <code>{build.job}</code>{build.createdAt ? ` · ${build.status === "queued" ? "asked for" : "started"} ${formatWhen(build.createdAt)}` : ""} <button onClick={() => build.job && onInspect(build.job)}>Inspect steps</button></small>
        {build.precheck && <span className={build.precheck.status === "passed" ? "tt-ok" : "tt-bad"}>Official precheck: {build.precheck.status} — {build.precheck.detail}</span>}
        {listed.length > 0 && <ul className="tt-checks">{listed.map((check) => <li key={check.id} className={check.status === "review" ? "" : "tt-bad"}><b>{check.label}</b> ({check.status}): {check.detail}</li>)}</ul>}
        {build.timing && Object.keys(build.timing.setup).length > 0 && <table className="ws-table ws-timing"><thead><tr><th>Corner</th><th>Setup slack (ns)</th><th>Hold slack (ns)</th></tr></thead><tbody>
          {Object.keys(build.timing.setup).sort().map((corner) => <tr key={corner}><td>{corner}</td>
            {(["setup", "hold"] as const).map((kind) => { const slack = build.timing![kind][corner]; return <td key={kind} className={slack === undefined ? "" : slack < 0 ? "tt-bad" : "tt-ok"}>{slack === undefined ? "—" : slack.toFixed(2)}{requiredCorner(kind, corner) ? "" : " ·"}</td>; })}</tr>)}
        </tbody></table>}
        {build.timing && Object.keys(build.timing.setup).length > 0 && <small>Every corner is shown. The template's checkers require setup at the typical (tt) corners and hold everywhere; values marked · are not required by the template, but a chip that fails them only works when cool and at high supply.</small>}
      </>}
    </section>

    <section className="tt-section"><strong>Submit and bring up</strong>
      {build?.gds ? closed ? <span>This round closed on {status!.deadline}. Keep the chip file and look for the next round on <ExternalLink url="https://wafer.space/" label="wafer.space" />.</span>
          : <span className="tt-ok">Submit the chip file through wafer.space's site. It passed their official precheck locally; their own review is authoritative.</span>
        : <span>{closed ? `This round closed on ${status!.deadline}. The chip file` : "The GDS to submit"} appears here once a build of the current design is accepted and passes the official precheck.</span>}
      {build?.gds && <FileLocation root={project.root} path={build.gds} />}
      <small>NanoMuck never uploads or submits designs. Bring-up: supplies on the template's power pads, a clock on <code>clk_PAD</code>, reset on <code>rst_n_PAD</code>; see the project's README and docs/WAFER_SPACE.md.</small>
    </section>
  </>;

  return <Modal open title="wafer.space target" size={880} dirty={dirty} onClose={onClose}><div className="project-settings tt-panel ws-panel">
    <div className="dialog-bar"><strong>{status?.title ?? "wafer.space GF180MCU"}{draft?.slot ? ` · ${draft.slot} slot` : ""}{status ? ` · ${closed ? "closed on" : "hand in by"} ${status.deadline}` : ""}</strong>
      <small>wafer.space fabricates whole dies: their template wraps your <code>chip_core</code> in the pad ring, seal ring and ID cells. Check wafer.space for current dates and prices.</small></div>
    {error && <div className="flow-error" role="alert"><strong>Error</strong><span>{error}</span></div>}
    {!status ? <p>Loading…</p> : !draft ? <section className="tt-section"><strong>Make a whole chip of this design</strong>
      <p>This project has no wafer.space target yet. With one, the build puts your module <code>{WS_TOP}</code> into wafer.space's own frame: pads with their protection against sparks (ESD), supply pads, corners and the seal ring.</p>
      {beforeFrame.length > 0 && <div role="status"><b>First, in Project settings:</b><ul>{beforeFrame.map((item) => <li key={item}>{item}</li>)}</ul></div>}
      <div className="ws-actions"><button disabled={busy || beforeFrame.length > 0} title={beforeFrame.length ? "Change the settings listed above first" : undefined} onClick={() => void addFrame()}>Add the pad frame</button></div>
      {asic?.sdc && <small>The frame brings its own timing rules. <code>{asic.sdc}</code> stays in the project but is not used.</small>}
      <small>It starts with the smallest slot, 0p5x0p5. You choose the slot and the asynchronous inputs here afterwards. Two samples have a frame already: wafer.space Chip Lab and RISC-V Microcontroller Chip.</small>
    </section> : <>
      {built && result}
      <section className="tt-section"><strong>Pinned upstream</strong>
        {status.assetsError ? <span className="tt-bad">{status.assetsError}</span> : <ul>{Object.entries(status.assets ?? {}).map(([name, source]) => <li key={name}>{name}: <code>{source.repository.replace("https://github.com/", "")}</code> {source.tag} @{source.commit.slice(0, 7)}</li>)}</ul>}
        <small>Builds use the template's own LibreLane {status.librelaneVersion} and open_pdks {status.buildPdk.slice(0, 7)}; the official precheck runs on open_pdks {status.precheckPdk.slice(0, 7)}. {status.fab}.</small>
      </section>

      <section className="tt-section"><strong>Chip</strong>
        <div className="ws-grid">
          <Help id="ws.slot"><label>Slot<select aria-label="Slot" value={draft.slot ?? "0p5x0p5"} onChange={(event) => update({ slot: event.target.value })}>
            {status.slots.map((item) => <option key={item.name} value={item.name}>{item.name} · {(item.dieArea[2] / 1000).toFixed(2)} × {(item.dieArea[3] / 1000).toFixed(2)} mm · {item.pads.input} in / {item.pads.bidir} bidir / {item.pads.analog} analog{(srams.length || blocks.length) && placementProblems(srams, status.sram.size, item.coreArea, blocks, blockSizes).messages.length ? " · your placements do not fit" : ""}</option>)}
          </select></label></Help>
          <Help id="ws.domain"><label>Supply domain<select aria-label="Supply domain" value={draft.domain ?? "5v"} onChange={(event) => update({ domain: event.target.value })}>
            {status.domains.map((item) => <option key={item.name} value={item.name}>{item.name} · {item.supply}</option>)}
          </select></label></Help>
        </div>
        <Help id="ws.cob" row><label className="ws-check"><input type="checkbox" checked={Boolean(draft.cob)} onChange={(event) => update({ cob: event.target.checked })} />Chip-on-board packaging (the precheck also checks the ID cells and the pad mask)</label></Help>
        <Help id="ws.sram" row><label className="ws-check"><input type="checkbox" checked={Boolean(draft.sram)} disabled={srams.length > 0} onChange={(event) => update({ sram: event.target.checked })} />Keep the template's two example SRAM macros (<code>sram_0</code>, <code>sram_1</code>)</label></Help>
        <small>Clock: {clock ? `${clock} ns (${(1000 / clock).toFixed(2)} MHz)` : "not set"} — change it in Project build settings → Digital ASIC build. The domain's standard-cell library must match <code>asic.scl</code> ({status.domains.find((item) => item.name === (draft.domain ?? "5v"))?.scl}).</small>
      </section>

      {slot && <section className="tt-section"><strong>Floorplan and pads</strong>
        <div className="ws-plan">
          <Floorplan die={slot.dieArea} core={slot.coreArea} srams={srams} size={status.sram.size} ring={status.padRing} asyncPads={asyncInputs} bad={draftCheck.bad} blocks={blocks} blockSizes={blockSizes} badBlocks={draftCheck.badBlocks} />
          <div>
            <ul className="ws-legend">{Object.entries(PAD_ROLES).filter(([role]) => role !== "other").map(([role, label]) => <li key={role}><i className={`ws-pad-${role}`} />{label}</li>)}
              <li><i className="ws-pad-bidir ws-pad-async" />Declared asynchronous</li><li><i className="ws-macro-key" />SRAM macro</li><li><i className="ws-block-key" />Own block</li><li><i className="ws-core-key" />Core area</li></ul>
            <small>Die {slot.dieArea[2]} × {slot.dieArea[3]} µm, seal ring included; the template's pad ring is fixed. Hover a pad for its <code>chip_top</code> port. Pads are drawn evenly spaced in their order along each side (south and north left to right, east and west bottom to top).</small>
          </div>
        </div>
        {status.padRing && <details className="ws-pinout"><summary>Pin-out for bring-up ({Object.values(status.padRing).reduce((sum, side) => sum + side.length, 0)} pads)</summary>
          <table className="ws-table"><thead><tr><th>Side</th><th>#</th><th>chip_top port</th><th>Role</th><th>Instance in the layout</th></tr></thead><tbody>
            {(Object.keys(status.padRing) as Side[]).flatMap((side) => status.padRing![side].map((pad, index) => <tr key={`${side}-${index}`}><td>{side}</td><td>{index + 1}</td><td><code>{pad.port}</code>{asyncInputs.has(pad.port) && <em className="ws-async-tag">async</em>}</td><td>{PAD_ROLES[pad.role] ?? pad.role}</td><td><code>{pad.cell}</code></td></tr>))}
          </tbody></table>
        </details>}
      </section>}

      <section className="tt-section"><strong>SRAM macros ({status.sram.macro}, {status.sram.size[0]} × {status.sram.size[1]} µm)</strong>
        <small>Each row places one macro instantiated in your <code>chip_core</code>: the instance path inside it, the lower-left corner in chip coordinates (µm) and the orientation. The build connects VDD/VSS and generates its power grid. Macros must sit inside the core area{slot ? ` (${slot.coreArea[0]}, ${slot.coreArea[1]})–(${slot.coreArea[2]}, ${slot.coreArea[3]})` : ""} and must not overlap.</small>
        {srams.length > 0 && <table className="ws-table"><thead><tr><th>Instance <HelpMark id="ws.sramInstance" /></th><th>x (µm) <HelpMark id="ws.sramX" /></th><th>y (µm) <HelpMark id="ws.sramY" /></th><th>Orientation <HelpMark id="ws.sramOrientation" /></th><th /></tr></thead><tbody>
          {srams.map((sram, index) => <tr key={rowKey(sram)}>
            <td><input aria-label={`SRAM ${index + 1} instance`} value={sram.instance} onChange={(event) => setSram(index, { instance: event.target.value })} /></td>
            <td><NumberInput label={`SRAM ${index + 1} x`} min={0} unit="µm" note={false} value={sram.location[0]} onValue={(value) => setSram(index, { location: [value, sram.location[1]] })} {...sramNumbers.guard} /></td>
            <td><NumberInput label={`SRAM ${index + 1} y`} min={0} unit="µm" note={false} value={sram.location[1]} onValue={(value) => setSram(index, { location: [sram.location[0], value] })} {...sramNumbers.guard} /></td>
            <td><select aria-label={`SRAM ${index + 1} orientation`} value={sram.orientation ?? "N"} onChange={(event) => setSram(index, { orientation: event.target.value as WaferSpaceOrientation })}>{ORIENTATIONS.map((item) => <option key={item}>{item}</option>)}</select></td>
            <td className="ws-row-actions">{onLocate && <button aria-label={`Show SRAM ${index + 1} in RTL`} disabled={dirty} title={dirty ? "Save first" : "Show this instance in the design hierarchy"} onClick={() => onLocate(sram.instance)}>Show in RTL</button>}<button aria-label={`Remove SRAM ${index + 1}`} onClick={() => update({ srams: srams.filter((_, i) => i !== index) })}>Remove</button></td>
          </tr>)}
        </tbody></table>}
        <ProblemLine text={sramNumbers.reason} />
        <button disabled={Boolean(draft.sram)} onClick={() => update({ srams: [...srams, { instance: `u_sram${srams.length}`, location: [slot?.coreArea[0] ?? 500, slot?.coreArea[1] ?? 500], orientation: "N" }] })}>Add SRAM macro</button>
      </section>

      <section className="tt-section"><strong>Own blocks (your own layout)</strong>
        <small>A block you drew yourself, an analog circuit for example, placed like an SRAM macro. Instantiate its cell in <code>chip_core</code> and give its GDS, LEF and Verilog black box, all made from the same layout: <b>Make block files</b> under a layout check that passed writes all three. Its supply pins must be vertical Metal4 straps, named in Power pin and Ground pin: the build joins them to the chip's grid. The block's own Metal5 must be blocked in its LEF, and the block at least 75 µm tall so a strap crosses it.</small>
        {BLOCK_FILES.map(([kind, , ending]) => <datalist key={kind} id={`${lists}-${kind}`}>{files.filter((file) => ending.test(file)).map((file) => <option key={file} value={file} />)}</datalist>)}
        {blocks.length > 0 && <table className="ws-table ws-blocks"><thead><tr><th>Instance <HelpMark id="ws.blockInstance" /></th><th>Cell <HelpMark id="ws.blockCell" /></th><th>x (µm) <HelpMark id="ws.sramX" /></th><th>y (µm) <HelpMark id="ws.sramY" /></th><th>Orientation <HelpMark id="ws.blockOrientation" /></th><th /></tr></thead><tbody>
          {blocks.map((block, index) => <Fragment key={rowKey(block)}><tr className={draftCheck.badBlocks.has(index) ? "tt-bad" : undefined}>
            <td><input aria-label={`Block ${index + 1} instance`} value={block.instance} onChange={(event) => setBlock(index, { instance: event.target.value })} /></td>
            <td><input aria-label={`Block ${index + 1} cell`} value={block.cell} onChange={(event) => setBlock(index, { cell: event.target.value })} /></td>
            <td><NumberInput label={`Block ${index + 1} x`} min={0} unit="µm" note={false} value={block.location[0]} onValue={(value) => setBlock(index, { location: [value, block.location[1]] })} {...blockNumbers.guard} /></td>
            <td><NumberInput label={`Block ${index + 1} y`} min={0} unit="µm" note={false} value={block.location[1]} onValue={(value) => setBlock(index, { location: [block.location[0], value] })} {...blockNumbers.guard} /></td>
            <td><select aria-label={`Block ${index + 1} orientation`} value={block.orientation ?? "N"} onChange={(event) => setBlock(index, { orientation: event.target.value as WaferSpaceBlockOrientation })}>{BLOCK_ORIENTATIONS.map((item) => <option key={item}>{item}</option>)}</select></td>
            <td className="ws-row-actions">{onLocate && <button aria-label={`Show block ${index + 1} in RTL`} disabled={dirty} title={dirty ? "Save first" : "Show this instance in the design hierarchy"} onClick={() => onLocate(block.instance)}>Show in RTL</button>}<button aria-label={`Remove block ${index + 1}`} onClick={() => update({ blocks: blocks.filter((_, i) => i !== index) })}>Remove</button></td>
          </tr>
          <tr className={`ws-block-more${draftCheck.badBlocks.has(index) ? " tt-bad" : ""}`}><td colSpan={6}><div className="ws-block-files">
            {BLOCK_FILES.map(([kind, name, ending]) => <Help key={kind} id="ws.blockFiles" name={`${name} file`}><label>{name} file<input aria-label={`Block ${index + 1} ${name} file`} list={`${lists}-${kind}`} placeholder={`layout/${block.cell || "block"}.${kind === "verilog" ? "v" : kind}`} aria-invalid={missingFile(block[kind], ending, files) ? true : undefined} value={block[kind]} onChange={(event) => setBlockFile(index, kind, event.target.value)} /></label></Help>)}
            {(block.power ?? PINS).map((pin, side) => <Help key={side} id="ws.blockPins" name={side ? "Ground pin" : "Power pin"}><label>{side ? "Ground" : "Power"} pin<input aria-label={`Block ${index + 1} ${side ? "ground" : "power"} pin`} value={pin} onChange={(event) => { const power = [...(block.power ?? PINS)] as [string, string]; power[side] = event.target.value; setBlock(index, { power }); }} /></label></Help>)}
          </div>
            {BLOCK_FILES.map(([kind, , ending]) => missingFile(block[kind], ending, files)).filter(Boolean).map((text) => <small key={text} className="tt-bad" role="status">{text} </small>)}
            <small>{blockSizes[block.instance] ? `${blockSizes[block.instance]![0]} × ${blockSizes[block.instance]![1]} µm` : "size: save to read the LEF"}{lefNote(block)}</small></td></tr></Fragment>)}
        </tbody></table>}
        <ProblemLine text={blockNumbers.reason} />
        <button disabled={Boolean(draft.sram)} title={draft.sram ? "Own blocks need the template's example SRAMs switched off" : undefined} onClick={() => update({ blocks: [...blocks, { instance: `u_block${blocks.length}`, cell: "", gds: "", lef: "", verilog: "", location: [slot?.coreArea[0] ?? 500, slot?.coreArea[1] ?? 500], orientation: "N", power: ["VDD", "VSS"] }] })}>Add own block</button>
      </section>

      <section className="tt-section"><strong>Asynchronous inputs</strong>
        <small>Inputs that change at any time (reset button, UART RX, switches) and pass through a synchroniser in your RTL. For these pads only the hold check against the clock is dropped (<code>set_false_path -hold</code>); setup stays timed. Leave a pad unticked unless your RTL synchronises it.</small>
        <div className="ws-pads">{(status.pads ?? []).map((pad) => <label key={pad} className="ws-check"><input type="checkbox" checked={asyncInputs.has(pad)} onChange={() => toggleAsync(pad)} />{pad}</label>)}</div>
      </section>

      <section className="tt-section">
        {dirty ? (draftBlocked
          ? <div className="tt-bad" role="alert"><b>Not saved: these changes would stop the build before it starts.</b><ul>{draftCheck.messages.map((item) => <li key={item}>{item}</li>)}</ul>
              <small>Move the red SRAM macros or blocks inside the dashed core area (edit x / y in the tables above), remove them, or choose a slot they fit in. Close the panel to discard the changes.</small></div>
          : numberProblem ? <span className="tt-bad">Not saved: correct this number in the tables above. {numberProblem}</span>
          : <span>Unsaved changes pass the placement checks; saving re-checks every target setting.</span>)
          : status.errors.length > 0 ? <ul className="tt-bad">{status.errors.map((item) => <li key={item}>{item}</li>)}</ul> : <span className="tt-ok">Saved target settings are valid.</span>}
        {dirty && build?.state === "running" && <small className="tt-bad">{build.status === "queued" ? `Build ${build.job} waits. It starts with the settings that are saved at that moment.` : `Build ${build.job} is running on the saved settings. Saving now does not change that build, but it will be out of date when it finishes.`}</small>}
        <div className="ws-actions"><button disabled={busy || !dirty || draftBlocked || numberProblem !== null} title={numberProblem ?? (draftBlocked ? "Fix the problems listed above first" : undefined)} onClick={() => void save()}>{dirty ? "Save target settings" : "Saved"}</button>
          <button disabled={busy || dirty} onClick={() => { setError(null); void load(); }}>Refresh</button>
          <button disabled={busy || dirty || status.errors.length > 0 || building} title={building ? "This chip is being built" : undefined} onClick={onBuild}>Build chip</button>
          {building && <button onClick={() => onInspect(build!.job!)}>Watch build</button>}</div>
        {building && <small>This chip is being built{runsFor ? `, ${runsFor} so far` : ""}.</small>}
        {dirty && <small>Save first: the build uses the saved project file.</small>}
      </section>

      {!built && result}
    </>}
  </div></Modal>;
}
