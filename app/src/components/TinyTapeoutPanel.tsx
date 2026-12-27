import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { roundClosed, roundDate } from "../ide/dates";
import { withSaved } from "../ide/unsaved";
import type { ProjectInfo, TinyTapeoutExport, TinyTapeoutGitHub, TinyTapeoutInfo, TinyTapeoutRepoChecks, TinyTapeoutStatus, TinyTapeoutTarget } from "../types";
import { Modal, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { Help } from "./FieldHelp";
import { FileLocation } from "./FileLocation";
import "./tiny-tapeout.css";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const FIELDS: { key: keyof TinyTapeoutInfo; label: string }[] = [
  { key: "title", label: "Title" }, { key: "author", label: "Author" },
  { key: "description", label: "One-line description" }, { key: "discord", label: "Discord (optional)" },
];

const REQUIRED: { key: keyof TinyTapeoutInfo; label: string }[] = FIELDS.filter(({ key }) => key !== "discord");
const PINS = [["ui", "Inputs"], ["uo", "Outputs"], ["uio", "Both ways"]] as const;
const words = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** One production run of Tiny Tapeout, with what a project needs to become its tile. */
export interface TinyTapeoutRound { profile: string; shuttle: string; process: string; deadline: string | null; pdk: string; scl: string; tiles: string[] }
type Descriptor = ProjectInfo["descriptor"];
interface Filled { file: string; info: TinyTapeoutInfo; tiles: string }
const filledWith = (file: string, target: TinyTapeoutTarget | null | undefined): Filled => ({ file, info: target?.info ?? {}, tiles: target?.tiles ?? "1x1" });
/** The details of the file, with what was typed since: each field and each pin for itself. */
function withTyped(typed: TinyTapeoutInfo, before: TinyTapeoutInfo, file: TinyTapeoutInfo): TinyTapeoutInfo {
  const pinout = withSaved(file.pinout ?? {}, before.pinout ?? {}, typed.pinout ?? {}), next = { ...withSaved(file, before, typed), pinout };
  if (!file.pinout && !Object.keys(pinout).length) delete (next as TinyTapeoutInfo).pinout;
  return next;
}
const closed = (round: TinyTapeoutRound) => roundClosed(round.deadline);

/** A design without a target: the round, the size and the clock, written together with the process of the round. */
function MakeTile({ descriptor, recommended, rounds, busy, onMake, onTouched, onOpenSettings }: {
  descriptor: Descriptor; recommended: string; rounds: TinyTapeoutRound[]; busy: boolean; onMake: (next: Descriptor) => void; onTouched: () => void; onOpenSettings?: () => void;
}) {
  const { asic, design } = descriptor;
  const fits = (item: TinyTapeoutRound) => item.pdk === asic?.pdk && item.scl === asic?.scl;
  const sorted = [...rounds].sort((a, b) => Number(closed(a)) - Number(closed(b)) || (a.deadline ?? "").localeCompare(b.deadline ?? ""));
  const [profile, setProfile] = useState(() => (sorted.find((item) => fits(item) && !closed(item)) ?? sorted.find((item) => item.profile === recommended) ?? sorted[0]).profile);
  const [tiles, setTiles] = useState("1x1");
  const [info, setInfo] = useState({ title: descriptor.name, author: "" });
  const [clock, setClock] = useState(() => Number((1000 / (asic?.clock?.periodNs ?? 20)).toPrecision(6))); // MHz
  const [asking, setAsking] = useState(false);
  const numbers = useNumberProblems();
  const round = sorted.find((item) => item.profile === profile)!;
  const lacks = [
    !design?.sources?.length && "Verilog sources: the project has none yet.",
    !design?.top?.startsWith("tt_um_") && `Top module: its name must begin with tt_um_. Now: ${design?.top || "none"}.`,
  ].filter(Boolean) as string[];
  const make = () => {
    const { dieArea: _, ...kept } = asic ?? {}; // the tile decides the size
    const filled = Object.fromEntries(Object.entries(info).filter(([, value]) => value.trim()));
    onMake({
      ...descriptor,
      target: { profile, tiles, info: { ...filled, clockHz: Math.round(clock * 1e6) } },
      asic: { ...kept, flow: "librelane", pdk: round.pdk, scl: round.scl, clock: { port: "clk", periodNs: Number((1000 / clock).toPrecision(6)) } },
    });
  };
  const blocked = busy || lacks.length > 0 || Boolean(numbers.reason);
  return <section className="tt-section" onChange={onTouched}><strong>Make this a Tiny Tapeout tile</strong>
    <p>Tiny Tapeout puts your design as a small tile on a chip that many people share. A round is one production run; it decides the process and the last day to hand in.</p>
    {lacks.length > 0 && <div role="status"><b>First, in Project settings:</b><ul>{lacks.map((item) => <li key={item}>{item}</li>)}</ul>{onOpenSettings && <button type="button" onClick={onOpenSettings}>Open Project settings</button>}</div>}
    <small>Every tile has the same connections: <code>ui_in[7:0]</code>, <code>uo_out[7:0]</code>, <code>uio_in[7:0]</code>, <code>uio_out[7:0]</code>, <code>uio_oe[7:0]</code>, <code>ena</code>, <code>clk</code> and <code>rst_n</code>. The top module needs exactly these; the build checks it first.</small>
    {/* This form goes away when the tile is written: what is typed meanwhile would be lost. */}
    <fieldset className="tt-lock" disabled={busy}>
    <Help name="Round" text="The production run that makes the chip; it decides the process, the tile sizes and the last day to hand in."><label>Round<select value={profile} onChange={(event) => { const next = sorted.find((item) => item.profile === event.target.value)!; setProfile(next.profile); setAsking(false); if (!next.tiles.includes(tiles)) setTiles(next.tiles[0]); }}>
      {sorted.map((item) => <option key={item.profile} value={item.profile}>{item.process} · {item.shuttle}{item.deadline ? ` · ${roundDate(item.deadline)}` : ""}</option>)}
    </select></label></Help>
    {closed(round) && <small>This round is closed. You can build and check a tile for it, but not hand it in.</small>}
    <div className="tt-row">
      <Help name="Tile size" text="How many places on the chip the design takes, across and up; begin with 1x1, a larger tile costs more."><label>Tile size<select value={tiles} onChange={(event) => setTiles(event.target.value)}>{round.tiles.map((item) => <option key={item}>{item}</option>)}</select></label></Help>
      <Help name="Clock" text="How often per second the design counts on: 50 MHz is a clock period of 20 ns. The build aims at it."><label>Clock (MHz)<NumberInput label="Clock (MHz)" above={0} max={1000} unit="MHz" clock value={clock} onValue={setClock} {...numbers.guard} /></label></Help>
    </div>
    <Help id="tt.title"><label>Title<input value={info.title} maxLength={200} onChange={(event) => setInfo({ ...info, title: event.target.value })} /></label></Help>
    <Help id="tt.author"><label>Author<input value={info.author} maxLength={200} onChange={(event) => setInfo({ ...info, author: event.target.value })} /></label></Help>
    </fieldset>
    {asking && <div role="alertdialog" aria-label="Change the process?" className="runtime-warning" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setAsking(false); } }}>
      <p>This round needs {round.process} with <code>{round.scl}</code>. The project is set to <code>{asic!.pdk}</code> with <code>{asic!.scl}</code>. Change it?</p>
      <p>Results of earlier builds are out of date after that. Your other build settings stay; check them.</p>
      <div className="tt-row"><button type="button" disabled={blocked} title={numbers.reason ?? undefined} onClick={() => { setAsking(false); make(); }}>Change the process</button><button type="button" autoFocus onClick={() => setAsking(false)}>Keep {asic!.pdk}</button></div>
    </div>}
    {!asking && <button type="button" disabled={blocked} title={numbers.reason ?? (lacks.length ? "Change the settings listed above first" : undefined)} onClick={() => { if (asic && !fits(round)) setAsking(true); else make(); }}>Make this a Tiny Tapeout tile</button>}
  </section>;
}

/** Tiny Tapeout target: an own project becomes a tile; readiness, datasheet fields, fresh accepted build, export. */
export function TinyTapeoutPanel({ project, beforeSave, saveProject, onSaved, onBuild, onOpenSettings, onOpenWaferSpace, onClose }: {
  project: ProjectInfo; beforeSave: () => Promise<void>; saveProject: typeof api.saveSettings; onSaved: (project: ProjectInfo) => Promise<void>;
  onBuild: () => void; onOpenSettings?: () => void; onOpenWaferSpace?: () => void; onClose: () => void;
}) {
  const [status, setStatus] = useState<TinyTapeoutStatus | null>(null);
  const [info, setInfo] = useState<TinyTapeoutInfo>({});
  const [tiles, setTiles] = useState("1x1");
  const [touched, setTouched] = useState(false); // the form of a new tile
  const [pressed, setPressed] = useState(false); // Export was asked for: what is missing is wrong from now on
  const fields = useRef<Partial<Record<keyof TinyTapeoutInfo, HTMLInputElement | null>>>({});
  const numbers = useNumberProblems();
  const [result, setResult] = useState<TinyTapeoutExport | null>(null);
  const [checks, setChecks] = useState<TinyTapeoutRepoChecks | null>(null);
  const [repository, setRepository] = useState("");
  const [github, setGithub] = useState<TinyTapeoutGitHub | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "export" | "github" | "checks" | null>(null); // the button that was pressed

  /** What the file held when the form was filled or saved. An answer can take long on a busy PC; the person types on meanwhile. */
  const filled = useRef<Filled | null>(null), asked = useRef(0);
  const load = useCallback(async () => {
    const turn = ++asked.current, file = project.descriptorPath;
    try {
      const next = await api.tinyTapeoutStatus(file);
      if (turn !== asked.current) return; // a newer question is on its way
      const now = filledWith(file, next.target), before = filled.current?.file === file ? filled.current : null;
      filled.current = now;
      setStatus(next);
      setInfo(typed => before ? withTyped(typed, before.info, now.info) : now.info);
      setTiles(typed => before && typed !== before.tiles ? typed : now.tiles);
    } catch (reason) { if (turn === asked.current) setError(message(reason)); }
  }, [project.descriptorPath]);
  // Also when the target was changed outside this form and the file was read again: the next save writes what stands here.
  const saved = JSON.stringify(project.descriptor.target);
  useEffect(() => { void load(); }, [load, saved]);

  const write = async (descriptor: Descriptor) => {
    setBusy("save"); setError(null);
    try {
      await beforeSave();
      const next = await saveProject(project, descriptor);
      asked.current++; // an answer from before the save knows the older text
      // A new tile was typed in a form of its own: this one takes all of it from the file.
      filled.current = status?.target ? filledWith(project.descriptorPath, descriptor.target as TinyTapeoutTarget | undefined) : null;
      await onSaved(next);
      setTouched(false);
      await load();
    } catch (reason) { setError(message(reason)); } finally { setBusy(null); }
  };
  // The size counts for the build: one that the file does not name stays unnamed, or saving a text would put the finished build out of date.
  const save = () => status?.target && write({ ...project.descriptor, target: { ...status.target, ...(status.target.tiles || tiles !== "1x1" ? { tiles } : {}), info } as TinyTapeoutTarget & Descriptor["target"] });
  const setPin = (pin: string, use: string) => { const { [pin]: _, ...others } = info.pinout ?? {}; setInfo({ ...info, pinout: use ? { ...others, [pin]: use } : others }); };
  const exportRepo = async () => {
    setBusy("export"); setError(null);
    try { setResult(await api.tinyTapeoutExport(project.descriptorPath)); setChecks(null); } catch (reason) { setError(message(reason)); } finally { setBusy(null); }
  };
  const checkGitHub = async () => {
    setBusy("github"); setError(null);
    try { setGithub(await api.tinyTapeoutGitHub(project.descriptorPath, repository)); } catch (reason) { setError(message(reason)); } finally { setBusy(null); }
  };
  const runChecks = async () => {
    setBusy("checks"); setError(null);
    try { setChecks(await api.tinyTapeoutRepoChecks(project.descriptorPath)); } catch (reason) { setError(message(reason)); } finally { setBusy(null); }
  };

  const before = status?.target?.info ?? {};
  const dirty = Boolean(status?.target && (numbers.reason || tiles !== (status.target.tiles ?? "1x1") || before.clockHz !== info.clockHz
    || FIELDS.some(({ key }) => (before[key] ?? "") !== (info[key] ?? ""))
    || PINS.some(([name]) => Array.from({ length: 8 }, (_, bit) => `${name}[${bit}]`).some((pin) => (before.pinout?.[pin] ?? "") !== (info.pinout?.[pin] ?? "")))));
  const missing = REQUIRED.filter(({ key }) => !String(info[key] ?? "").trim());
  // An empty text is work to do; what the settings have wrong is a mistake from the first look on.
  const wrong = [...new Set(status?.infoErrors ?? [])].filter((item) => !REQUIRED.some(({ label }) => item === `${label} is empty`));
  const reason = !status || status.ready && !dirty ? null
    : missing.length ? `Fill in ${words(missing.map(({ label }) => label))} first.`
    : dirty ? "Save the details first."
    : status.assetsError ?? wrong[0] ?? (status.build?.accepted ? "The project is not ready yet." : `Build the tile first. ${status.build?.reason ?? ""}`.trim());
  const askExport = () => {
    if (!reason) { void exportRepo(); return; }
    setPressed(true);
    if (missing.length) fields.current[missing[0].key]?.focus();
  };
  const openTone = pressed ? "tt-bad" : "tt-todo";
  const rounds = ((status as { profiles?: TinyTapeoutRound[] } | null)?.profiles ?? []).filter((item) => item.pdk && item.scl && item.tiles?.length);
  const other = status && !status.target ? project.descriptor.target ? "wafer.space" : (project.descriptor as { chip?: unknown }).chip ? "its own pad ring (Chip & pads)" : null : null;
  return <Modal open title="Tiny Tapeout target" size={640} dirty={dirty || touched} onClose={onClose}><div className="project-settings tt-panel">
    <div className="dialog-bar"><strong>Tiny Tapeout{status ? ` · ${status.process} · ${status.shuttle}` : ""}{status?.deadline ? ` · ${roundDate(status.deadline)}` : ""}</strong>
      <small>Tiny Tapeout provides the pad ring, power and demo board. Your design is a digital tile with a fixed interface.</small></div>
    {error && <div className="flow-error" role="alert"><strong>Error</strong><span>{error}</span></div>}
    {!status ? <p>Loading…</p> : other ? <section className="tt-section"><p>This project already builds for {other}. A project has one target. For a tile, make a new project and copy the design into it.</p>
      {other === "wafer.space" && onOpenWaferSpace && <button type="button" onClick={onOpenWaferSpace}>Open wafer.space</button>}</section>
      : !status.target ? rounds.length === 0 ? <p>This project has no Tiny Tapeout target. Start from the <b>Tiny Tapeout IHP Tile Lab</b> example.</p>
      : <MakeTile descriptor={project.descriptor} recommended={status.profile} rounds={rounds} busy={Boolean(busy)} onMake={(next) => void write(next)} onTouched={() => setTouched(true)} onOpenSettings={onOpenSettings} /> : <>
      <section className="tt-section"><strong>Pinned upstream</strong>
        {status.assetsError ? <span className="tt-bad">{status.assetsError}</span> : <ul>{Object.entries(status.assets ?? {}).map(([name, source]) => <li key={name}>{name}: <code>{source.repository.replace("https://github.com/", "")}@{source.commit.slice(0, 7)}</code></li>)}</ul>}
        <small>Local builds use Tiny Tapeout's own configuration: tile {status.target.tiles ?? "1x1"}, official DEF pin template, VPWR/VGND, top metal {String(status.flowConfig?.RT_MAX_LAYER ?? "met4")}, with LibreLane {status.librelane ?? "3.0.14"} and the PDK revision the official GDS action uses{status.fab ? ` (${status.fab})` : ""}.</small>
      </section>
      <section className="tt-section"><strong>Datasheet (info.yaml)</strong>
        {FIELDS.map(({ key, label }) => { const open = missing.some((item) => item.key === key); return <Help key={key} id={`tt.${key}`}><label>{label}<input ref={(input) => { fields.current[key] = input; }} aria-invalid={pressed && open || undefined} value={String(info[key] ?? "")} onChange={(event) => setInfo({ ...info, [key]: event.target.value })} /></label></Help>; })}
        <div className="tt-row">
          <Help name="Tile size" text="How many places on the chip the design takes, across and up; a new size needs a new build."><label>Tile size<select value={tiles} onChange={(event) => setTiles(event.target.value)}>{[...new Set([...(status.tiles ?? []), tiles])].map((item) => <option key={item} value={item}>{item}{status.tiles?.includes(item) ? "" : " (not in this round)"}</option>)}</select></label></Help>
          <Help name="Clock" text="The clock that the demo board shall give the design; 0 means none, empty means the clock of the build."><label>Clock (MHz)<NumberInput label="Clock (MHz)" optional min={0} max={1000} unit="MHz" clock value={info.clockHz === undefined ? null : info.clockHz / 1e6} onValue={(value) => { const { clockHz: _, ...rest } = info; setInfo(value === null ? rest : { ...rest, clockHz: Math.round(value * 1e6) }); }} {...numbers.guard} /></label></Help>
        </div>
        <details><summary>What the 24 pins do ({Object.values(info.pinout ?? {}).filter(Boolean).length} named)</summary><div className="tt-pins">
          {PINS.map(([name, caption]) => <table key={name}><caption>{caption}</caption><tbody>{Array.from({ length: 8 }, (_, bit) => `${name}[${bit}]`).map((pin) => <tr key={pin}><th scope="row">{pin}</th><td><input aria-label={`Use of ${pin}`} maxLength={100} value={info.pinout?.[pin] ?? ""} onChange={(event) => setPin(pin, event.target.value)} /></td></tr>)}</tbody></table>)}
        </div></details>
        <ProblemLine text={numbers.reason} />
        <button disabled={Boolean(busy) || !dirty || Boolean(numbers.reason)} onClick={() => void save()}>Save details</button>
        {wrong.length > 0 && <ul className="tt-bad">{wrong.map((item) => <li key={item}>{item}</li>)}</ul>}
        {missing.length > 0 ? <span className={openTone}>Still to fill in: {missing.map(({ label }) => label).join(", ")}</span> : !dirty && !status.infoErrors?.length && <span className="tt-ok">Project details complete.</span>}
      </section>
      <section className="tt-section"><strong>Tile build</strong>
        {status.build?.accepted ? <span className="tt-ok">Build {status.build.job} is accepted and matches the current design.</span> : <span className={openTone}>{status.build?.reason ?? "No build yet."}</span>}
        {/* A build uses the saved details and closes this dialog: with edits it would drop them without asking. */}
        <button disabled={Boolean(busy || dirty)} onClick={onBuild}>Build tile</button>
        {dirty && <small>Save the details first: the build uses the saved ones.</small>}
      </section>
      <section className="tt-section"><strong>Export</strong>
        <button disabled={Boolean(busy)} aria-disabled={reason ? true : undefined} aria-describedby={reason ? "tt-export-reason" : undefined} title={reason ?? undefined} onClick={askExport}>Export repository</button>
        {reason && <span id="tt-export-reason" className={openTone} role={pressed ? "alert" : undefined}>{reason}</span>}
        <small>The export copies the official template, your sources, a filled info.yaml, tests, docs/bringup.md and NANOMUCK_EVIDENCE.json. The official GitHub Actions (gds, precheck, gl_test, test) are authoritative. NanoMuck does not submit designs.</small>
        {result && <div className="tt-result"><span className="tt-ok">Exported to a folder and a ZIP file.</span><FileLocation root={project.root} path={result.path} /><FileLocation root={project.root} path={result.zip} /><ol>{result.next.map((step) => <li key={step}>{step}</li>)}</ol></div>}
      </section>
      <section className="tt-section"><strong>Repository checks</strong>
        <button disabled={Boolean(busy) || !status.ready} onClick={() => void runChecks()}>{busy === "checks" ? "Running…" : "Run repository checks"}</button>
        <small>Runs the exported repository's own <code>test</code> (cocotb RTL), <code>gl_test</code> (gate-level netlist with the process's cells) and <code>docs</code> workflows locally, with the template's pinned versions, on a copy of the latest export. The first run downloads pinned Python packages. The GitHub runs remain authoritative.</small>
        {checks && <ul className="tt-checks">{(["test", "gl_test", "docs"] as const).map((name) => <li key={name} className={checks.checks[name].status === "passed" ? "tt-ok" : "tt-bad"}>{name}: {checks.checks[name].status}</li>)}
          <li><small>{checks.tools} · log <code>{checks.log}</code></small></li></ul>}
      </section>
      <section className="tt-section"><strong>Official results on GitHub</strong>
        <div className="path-input"><input aria-label="GitHub repository" placeholder="owner/repository" value={repository} onChange={(event) => setRepository(event.target.value)} /><button disabled={Boolean(busy) || !repository.trim()} onClick={() => void checkGitHub()}>Check GitHub results</button></div>
        <small>After you push the export to a public repository: reads the gds, docs and test workflow results of its newest commit and confirms the repository holds exactly this export. NanoMuck only reads; it never pushes or submits.</small>
        {github && <ul className="tt-checks">
          {github.mismatched.length > 0 && <li className="tt-bad">Commit {github.commit.slice(0, 7)} does not hold this export: {github.mismatched.slice(0, 4).join(", ")}</li>}
          {github.mismatched.length === 0 && <li className="tt-ok">Commit {github.commit.slice(0, 7)} holds this export ({github.compared} files compared)</li>}
          {["gds", "docs", "test"].map((name) => { const run = github.workflows[name]; return <li key={name} className={run?.conclusion === "success" ? "tt-ok" : "tt-bad"}>{name}: {run ? (run.status === "completed" ? run.conclusion : run.status) : "not run"}</li>; })}
        </ul>}
      </section>
    </>}
  </div></Modal>;
}
