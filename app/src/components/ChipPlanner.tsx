import { CircleAlert, CircleCheck } from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { fitsModule, listed, strangers, takeOver } from "../chip/otherCircuit";
import { autoPlan, betweenCorners, clockCarrier, CORNER, CORNER_HEIGHT, padLayout, pinNameProblem, portBits, requiredDie, SIDES, sideUsage, spreadPads, STANDARD_SUPPLIES, tooSmall } from "../chip/plan";
import { needsTrust } from "../ide/projectTrust";
import type { ChipDriveMode, ChipPin, ChipPlanResult, ChipPort, ChipReference, ChipSection, ChipSide, ChipSupplyKind, ProjectInfo } from "../types";
import { Modal, NumberInput, ProblemLine, useNumberProblems } from "../ui";
import { ChipTimingOffer } from "./ChipTimingOffer";
import { Help, HelpMark } from "./FieldHelp";
import "./chip-planner.css";

const KIND_COLOR: Record<string, string> = {
  input: "#4f8cff", output: "#3fcf9a", inout: "#b07cff", analog: "#ffad4f",
  vccd: "#ff6b6b", vddio: "#ff8f6b", vdda: "#ffb36b", vssd: "#8a96a8", vssio: "#7a8698", vssa: "#9aa6b8",
};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ChipPadPreview({ chip }: { chip: ChipSection }) {
  const [x0, y0, x1, y1] = chip.dieArea;
  const width = x1 - x0, height = y1 - y0;
  const boxes = padLayout(chip);
  const core = chip.coreArea;
  return <svg className="chip-preview" viewBox={`${x0 - 10} ${-(y1 + 10)} ${width + 20} ${height + 20}`} role="img" aria-label="Pad ring preview">
    <g transform="scale(1,-1)">
      <rect x={x0} y={y0} width={width} height={height} className="chip-die" />
      {[[x0, y0], [x1 - CORNER, y0], [x0, y1 - CORNER_HEIGHT], [x1 - CORNER, y1 - CORNER_HEIGHT]].map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={CORNER} height={CORNER_HEIGHT} className="chip-corner" />)}
      {core && <rect x={core[0]} y={core[1]} width={core[2] - core[0]} height={core[3] - core[1]} className="chip-core" />}
      {boxes.map((box) => <rect key={box.name} x={box.x} y={box.y} width={box.w} height={box.h} fill={KIND_COLOR[box.kind] ?? "#888"} className="chip-pad"><title>{`${box.name} (${box.kind}, ${box.side})`}</title></rect>)}
    </g>
    {boxes.map((box) => {
      const vertical = box.side === "south" || box.side === "north";
      const cx = box.x + box.w / 2, cy = -(box.y + box.h / 2);
      return <text key={`t-${box.name}`} x={cx} y={cy} className="chip-label" textAnchor="middle" dominantBaseline="middle" transform={vertical ? `rotate(-90 ${cx} ${cy})` : undefined}>{box.name}</text>;
    })}
    <text x={x0 + width / 2} y={-(y0 + height / 2)} className="chip-core-label" textAnchor="middle">core</text>
  </svg>;
}

/** The sizes that NanoMuck can work out: one for the sides that the pads have now, and a smaller one with the pads spread over all four. The fields beside it take any other size. */
function SizeChoices({ chip, onChange }: { chip: ChipSection; onChange: (chip: ChipSection) => void }) {
  const { size, spread, spreadSize, moved } = useMemo(() => {
    const spread = spreadPads(chip);
    return { size: requiredDie(chip), spread, spreadSize: requiredDie(spread), moved: spread.pins.filter((pin, index) => pin.side !== chip.pins[index].side) };
  }, [chip]);
  const is = (wanted: number) => chip.dieArea.join() === [0, 0, wanted, wanted].join();
  const sized = (plan: ChipSection, wanted: number): ChipSection => ({ ...plan, dieArea: [0, 0, wanted, wanted] });
  return <div className="chip-sizes" role="group" aria-label="Chip size">
    <button aria-pressed={is(size)} title="A square chip with room for every pad on the side where it is now: the first size that fits, in steps of 10 µm from 1000 µm on." onClick={() => onChange(sized(chip, size))}>Fit die to pads ({size} µm)</button>
    {spreadSize < size && <button title={`Moves ${moved.map((pin) => `${pin.name} to ${pin.side}`).join(", ")}. The other pads stay on their side.`} onClick={() => onChange(sized(spread, spreadSize))}>Spread pads evenly ({spreadSize} µm)</button>}
    <small>Or type your own size: a larger chip leaves more room for the design and costs more. Each size is checked at once, because a larger one can be too tight at the corners again.</small>
  </div>;
}

/** What the finishing of the chip does (chip/finishing.py); both parts can be switched off. */
const finishing = ({ sealRing, metalFill }: ChipSection) => sealRing !== false && metalFill !== false ? "NanoMuck makes the seal ring and the metal fill with the generators of the PDK, and the checks run after them."
  : sealRing !== false ? "NanoMuck makes the seal ring with the generator of the PDK, and the checks run after it. The metal fill is switched off in the project settings."
  : metalFill !== false ? "NanoMuck makes the metal fill with the generator of the PDK, and the checks run after it. The seal ring is switched off in the project settings." : "The seal ring and the metal fill are switched off in the project settings.";

const removalMeans = ({ pins, supplies }: ChipSection) => `A build then makes your circuit without pads and without a pad ring. The names, the sides and the drive of ${pins.length} pin${pins.length === 1 ? "" : "s"}, ${supplies.length} supply pad${supplies.length === 1 ? "" : "s"} and the size of the chip go away.`;

/** The row under a pad whose name is wrong: the sentence needs the whole width of the table. */
const NameProblem = ({ id, text }: { id: string; text: string }) => <tr className="chip-name-problem"><td colSpan={5}><span id={id} className="ui-field-error"><CircleAlert size={14} aria-hidden="true" /><span>{text}</span></span></td></tr>;

export function ChipPlanner({ project, beforeSave, saveProject, onSaved, onBuild, onOpenTarget, onEqual, onClose }: {
  project: ProjectInfo; beforeSave: () => Promise<void>; saveProject: typeof api.saveSettings; onSaved: (project: ProjectInfo) => Promise<void>; onBuild: () => void;
  /** Opens the page of the round the project is made for. */ onOpenTarget?: () => void; /** Asks which clock the chip shall have when the settings and the timing file name two. */ onEqual?: () => Promise<void>; onClose: () => void;
}) {
  const [ports, setPorts] = useState<Record<string, ChipPort> | null>(null);
  const [reference, setReference] = useState<ChipReference | null>(null);
  const [draft, setDraft] = useState<ChipSection | null>((project.descriptor as { chip?: ChipSection }).chip ?? null);
  const [result, setResult] = useState<ChipPlanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Reading the ports runs Yosys on the project's RTL. Nobody clicked for it, so it does not open the trust question by itself.
  const [waits, setWaits] = useState(false);
  const saved = (project.descriptor as { chip?: ChipSection }).chip;
  // A round brings its own pads, and the pads this page knows are those of SKY130. A plan that exists is still shown.
  const target = project.descriptor.target, slot = typeof target?.slot === "string" ? target.slot : null, process = project.descriptor.asic?.pdk;
  const noRing = saved || draft ? null : target
    ? slot ? { text: `This chip needs no pad ring from here. The slot ${slot} brings its ring, its power pads and its places for your signals.`, open: "Open wafer.space" }
      : { text: "This tile needs no pads. Tiny Tapeout supplies the ring, the power and the pads. Your signals are named in its pin table.", open: "Open pin table" }
    : process && process !== "sky130A" ? { text: `This page builds a pad ring from the pads of sky130A. This project uses ${process}, so there is no ring to plan here.`, open: null } : null;
  const without = noRing !== null;
  const plan = JSON.stringify(saved ?? null);
  const dieNumbers = useNumberProblems(), timingNumbers = useNumberProblems();
  const numberProblem = dieNumbers.reason ?? timingNumbers.reason;
  const ids = useId(), wrongName = draft && [...draft.pins, ...draft.supplies].map((pad) => pad.name).find(pinNameProblem);
  const badName = typeof wrongName === "string", nameProblem = badName ? `${wrongName && `${wrongName}: `}${pinNameProblem(wrongName)}` : null;
  const problem = numberProblem ?? nameProblem;
  const dirty = plan !== JSON.stringify(draft) || numberProblem !== null;
  /** Another plan in the form: a wrong text must not stay in front of a number that is right. */
  const replace = (next: ChipSection | null) => { setDraft(next); dieNumbers.reset(); timingNumbers.reset(); };
  /** The plan that is being saved here. The project then holds it, and what was typed meanwhile is newer. */
  const sent = useRef<string | null>(null);
  /** Remove was pressed and the question stands there; afterwards the plan that was removed, for as long as this page is open. */
  const [asking, setAsking] = useState(false), [removed, setRemoved] = useState<ChipSection | null>(null), removeButton = useRef<HTMLButtonElement>(null), said = useRef<HTMLParagraphElement>(null);
  /** The pressed button goes away: where the cursor goes instead. */
  const [cursor, setCursor] = useState<typeof removeButton | typeof said | null>(null);
  useEffect(() => { if (cursor) { cursor.current?.focus(); setCursor(null); } }, [cursor]);
  // The plan was changed outside this form and the file was read again: the next save writes what stands here.
  useEffect(() => { const own = sent.current === plan; sent.current = null; if (!own) replace(saved ?? null); }, [plan]);

  useEffect(() => {
    if (without) return; // nothing to plan: Yosys has no work here
    let alive = true;
    void api.chipCorePorts(project.descriptorPath).then((response) => {
      if (!alive) return;
      setPorts(response.ports); setReference({ driveModes: response.driveModes, supplies: response.supplies });
    }).catch((reason) => { if (!alive) return; if (needsTrust(reason)) setWaits(true); else setError(message(reason)); });
    return () => { alive = false; };
  }, [project.descriptorPath, without]);
  const askForTrust = async () => {
    try {
      const response = await api.chipCorePorts(project.descriptorPath, true);
      setPorts(response.ports); setReference({ driveModes: response.driveModes, supplies: response.supplies });
      setWaits(false);
    } catch (reason) { if (!needsTrust(reason)) { setWaits(false); setError(message(reason)); } }
  };

  const key = JSON.stringify(draft), asic = project.descriptor.asic, sdc = asic?.sdc;
  // What the result is about. Also the timing file and the clock of the project decide what it says; `again` counts a clock that was changed in the file.
  const [about, setAbout] = useState<{ key: string; sdc?: string } | null>(null), [again, setAgain] = useState(0);
  useEffect(() => {
    if (!draft || waits || badName) { setResult(null); return; }
    let wanted = true;
    const show = (next: ChipPlanResult) => { if (wanted) { setResult(next); setAbout({ key, sdc }); } };
    const timer = window.setTimeout(() => {
      void api.chipPlan(project.descriptorPath, draft).then(show)
        .catch((reason) => needsTrust(reason) ? setWaits(true) : show({ valid: false, error: message(reason) } as ChipPlanResult));
    }, 500);
    return () => { wanted = false; window.clearTimeout(timer); };
  }, [key, project.descriptorPath, waits, badName, sdc, asic?.clock?.periodNs, again]);

  /** The size of the chip, and whether the pads fit into it. The service decides; until it has seen this plan the window says what it knows itself. */
  const [width, height] = draft ? [draft.dieArea[2] - draft.dieArea[0], draft.dieArea[3] - draft.dieArea[1]].map((value) => Number(value.toFixed(3))) : [0, 0];
  const seen = result && about?.key === key ? result : null, small = Boolean(draft && !seen?.valid && (tooSmall(draft) || seen?.size));
  const dieFields = useRef<HTMLDivElement>(null), [sized, setSized] = useState(0);
  const resize = (next: ChipSection) => { setDraft(next); dieNumbers.reset(); setSized((count) => count + 1); };
  // The pressed button can be gone together with the size that it was about: the cursor goes to the new size.
  useEffect(() => { if (sized && document.activeElement === document.body) dieFields.current?.querySelector<HTMLInputElement>('[aria-label="Die X max"]')?.focus(); }, [sized]);

  /** The signals that the module at the top does not have. Then the plan belongs to another circuit, and no size of the chip helps. */
  const top = project.descriptor.design?.top ?? "the design", foreign = useMemo(() => draft && ports ? strangers(draft, ports) : [], [draft, ports]), isForeign = foreign.length > 0;
  const [owner, setOwner] = useState<{ name: string; file: string } | null>(null), plannedPins = useRef(draft); plannedPins.current = draft;
  useEffect(() => {
    setOwner(null);
    if (!isForeign) return;
    let alive = true;
    void api.designHierarchy(project.descriptorPath).then((found) => { if (alive && plannedPins.current) setOwner(fitsModule(plannedPins.current, found.definitions, top)); }, () => {}); // without it the sentence names no module
    return () => { alive = false; };
  }, [isForeign, project.descriptorPath, top]);
  const makeNew = () => { resize(autoPlan(ports!, draft!.top, clockPort)); setNotice(`A new plan for ${top}. Nothing is saved before you press Save chip plan.`); };
  const adopt = () => {
    const { chip, kept, gone, added, resized } = takeOver(draft!, ports!, clockPort), pads = (count: number) => `${count} pad${count === 1 ? "" : "s"}`;
    resize(chip);
    setNotice(`Taken over: ${pads(kept)} for ${kept === 1 ? "a signal" : "signals"} and ${chip.supplies.length} supply pads stay, ${pads(gone)} went out, and ${added} ${added === 1 ? "is" : "are"} new.${resized ? ` The chip is ${chip.dieArea[2]} by ${chip.dieArea[3]} µm now, because the pads did not fit.` : ""} Nothing is saved before you press Save chip plan.`);
  };

  const bits = useMemo(() => ports ? portBits(ports) : [], [ports]);
  const inputBits = bits.filter((bit) => bit.direction === "input").map((bit) => bit.bit);
  const outputBits = bits.filter((bit) => bit.direction === "output").map((bit) => bit.bit);
  const usage = draft ? sideUsage(draft) : null;
  const clockPort = project.descriptor.asic?.clock?.port, carrier = draft && clockCarrier(draft, clockPort);
  /** No pad brings the clock in, and no timing file of the project names it. */
  const untimed = Boolean(result?.valid && !result.plan?.clockPort && result.plan?.warnings.some((warning) => warning.startsWith("No input pad carries ")));
  const update = (next: ChipSection) => setDraft(next);
  const updatePin = (index: number, patch: Partial<ChipPin>) => draft && update({ ...draft, pins: draft.pins.map((pin, position) => position === index ? { ...pin, ...patch } : pin) });

  const save = async () => {
    if (!draft) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await beforeSave();
      const descriptor = { ...project.descriptor, chip: draft } as ProjectInfo["descriptor"];
      sent.current = JSON.stringify(draft);
      const next = await saveProject(project, descriptor).catch((reason) => { sent.current = null; throw reason; });
      await onSaved(next);
      const sdc = descriptor.asic?.sdc, unused = sdc && result?.plan?.warnings.some((warning) => warning.startsWith(`${sdc} names `));
      setNotice(`Chip plan saved. Build ASIC now runs the LibreLane Chip flow with this pad ring.${!unused ? "" : result?.plan?.clockPort ? ` ${sdc} names the ports of the inner design, so the chip is built with the clock and the I/O timing of this window.` : ` ${sdc} names the ports of the inner design, so the build does not use it. Choose the clock pin: without it no register is timed.`}`);
    } catch (reason) { setError(message(reason)); } finally { setBusy(false); }
  };

  /** Writes the project without its plan, or with the one that was removed a moment ago. */
  const write = async (chip: ChipSection | null) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      await beforeSave();
      const { chip: _old, ...rest } = project.descriptor as ProjectInfo["descriptor"] & { chip?: ChipSection };
      const next = await saveProject(project, (chip ? { ...rest, chip } : rest) as ProjectInfo["descriptor"]);
      setAsking(false); setRemoved(chip ? null : saved ?? null); replace(chip);
      await onSaved(next);
      setNotice(chip ? "The chip plan is back." : "The chip plan is removed. A build makes your circuit without pads now.");
      setCursor(said);
    } catch (reason) { setError(message(reason)); } finally { setBusy(false); }
  };
  const keep = () => { setAsking(false); setCursor(removeButton); };
  /** A signal that the plan names and the design does not have: the list still shows it. */
  const unknown = (signal: string | undefined) => signal && foreign.includes(signal) && <option value={signal}>{signal} (not in {top})</option>;

  return <Modal open title={"Chip & pads"} size={880} dirty={dirty} onClose={onClose}><div className="project-settings chip-planner">
    <div className="dialog-bar"><span className="experiments-subtitle">{noRing ? "Pads and pad ring" : "Pinout, ESD-protected sky130_ef_io pads, supply pads and pad ring for the LibreLane Chip flow"}</span></div>
    <div className="runtime-body chip-body">
      {error && <p role="alert" className="runtime-error">{error}</p>}
      {notice && <p ref={said} tabIndex={-1} role="status">{notice}{removed && !draft && <> <button disabled={busy} onClick={() => void write(removed)}>Put it back</button></>}</p>}
      {waits && <p role="status">Waits until you trust this project. <button onClick={() => void askForTrust()}>Trust this project…</button></p>}
      {noRing ? <div className="chip-empty">
        <p>{noRing.text}</p>
        {noRing.open && onOpenTarget && <button className="primary" onClick={onOpenTarget}>{noRing.open}</button>}
      </div> : !draft ? <div className="chip-empty">
        <p>This project has no chip plan yet. A plan wraps the digital core <code>{project.descriptor.design?.top}</code> in a pad ring: every core port bit goes to a foundry I/O pad with ESD, plus core, I/O and analog supply pads.</p>
        <button className="primary" disabled={!ports} onClick={() => ports && setDraft(autoPlan(ports, "chip_top", clockPort))}>{ports ? "Create a plan from the core ports" : waits ? "The core ports are not read yet" : "Reading core ports with Yosys…"}</button>
      </div> : <div className="chip-layout">
        <div className="chip-editor">
          <fieldset><legend>Die</legend>
            <div className="chip-die-grid" ref={dieFields}>
              {(["X min", "Y min", "X max", "Y max"] as const).map((label, index) => <Help key={label} id="chip.die"><label>{label} (µm)<NumberInput label={`Die ${label}`} {...(index < 2 ? { min: 0 } : { above: 0 })} unit="µm" note={false} value={draft.dieArea[index]} onValue={(value) => { const die = [...draft.dieArea] as ChipSection["dieArea"]; die[index] = value; update({ ...draft, dieArea: die }); }} {...dieNumbers.guard} /></label></Help>)}
            </div>
            <ProblemLine text={dieNumbers.reason} />
            {!isForeign && !dieNumbers.reason && width > 0 && height > 0 && <p className="chip-size-verdict" data-fits={!small}>{small ? <CircleAlert size={14} aria-hidden="true" /> : <CircleCheck size={14} aria-hidden="true" />}<span>{width} by {height} µm is {small ? "too small" : "large enough"} for these pads.</span></p>}
            {!isForeign && <SizeChoices chip={draft} onChange={resize} />}
            <Help id="chip.clockPin"><label>Clock pin<select aria-label="Clock pin" value={draft.clockPin ?? ""} onChange={(event) => update({ ...draft, clockPin: event.target.value || undefined })}><option value="">{carrier ? `${carrier} (the clock of the design)` : "(none)"}</option>{draft.pins.filter((pin) => pin.kind === "input").map((pin) => <option key={pin.name}>{pin.name}</option>)}</select></label></Help>
          </fieldset>
          <fieldset><legend>I/O timing assumptions</legend>
            <p className="muted">These model the board around the chip and change the timing verdict. Defaults: 5 pF per output, 20 % of the clock period for input/output delay, a strong buffer as the off-chip driver.</p>
            <div className="chip-die-grid">
              <Help id="chip.outputLoad"><label>Output load (pF)<NumberInput label="Output load" above={0} max={100} unit="pF" value={draft.ioTiming?.outputLoadPf ?? 5} onValue={(value) => update({ ...draft, ioTiming: { ...draft.ioTiming, outputLoadPf: value } })} {...timingNumbers.guard} /></label></Help>
              <Help id="chip.ioDelay"><label>I/O delay (% of period)<NumberInput label="I/O delay percent" min={0} max={90} unit="%" value={draft.ioTiming?.ioDelayPercent ?? 20} onValue={(value) => update({ ...draft, ioTiming: { ...draft.ioTiming, ioDelayPercent: value } })} {...timingNumbers.guard} /></label></Help>
            </div>
          </fieldset>
          <fieldset><legend>Signal pins ({draft.pins.length})</legend>
            <div className="table-scroll"><table className="experiment-table compact chip-table"><thead><tr><th>Pin <HelpMark id="chip.pinName" /></th><th>Kind <HelpMark id="chip.pinKind" /></th><th>Core signal <HelpMark id="chip.pinSignal" /><small>Drive / ESD <HelpMark id="chip.pinDrive" /></small></th><th>Side <HelpMark id="chip.pinSide" /></th><th /></tr></thead><tbody>
              {draft.pins.map((pin, index) => { const wrong = pinNameProblem(pin.name), note = `${ids}-pin-${index}`; return <Fragment key={index}><tr>
                <td><input aria-label={`Pin ${index} name`} aria-invalid={wrong ? true : undefined} aria-describedby={wrong ? note : undefined} spellCheck={false} value={pin.name} onChange={(event) => updatePin(index, { name: event.target.value })} /></td>
                <td><select aria-label={`Pin ${pin.name} kind`} value={pin.kind} onChange={(event) => updatePin(index, { kind: event.target.value as ChipPin["kind"], driveMode: event.target.value === "output" || event.target.value === "inout" ? pin.driveMode ?? "push_pull" : undefined })}>{["input", "output", "inout", "analog"].map((kind) => <option key={kind}>{kind}</option>)}</select></td>
                <td>{pin.kind === "inout" ? <span className="chip-inout">{(["in", "out", "oe"] as const).map((role) => <select key={role} aria-label={`Pin ${pin.name} ${role}`} value={pin[role] ?? ""} onChange={(event) => updatePin(index, { [role]: event.target.value })}><option value="">{role}…</option>{unknown(pin[role])}{(role === "in" ? inputBits : outputBits).map((bit) => <option key={bit}>{bit}</option>)}</select>)}</span>
                  : <select aria-label={`Pin ${pin.name} signal`} value={pin.signal ?? ""} onChange={(event) => updatePin(index, { signal: event.target.value })}><option value="">signal…</option>{unknown(pin.signal)}{(pin.kind === "output" ? outputBits : pin.kind === "input" ? inputBits : [...inputBits, ...outputBits]).map((bit) => <option key={bit}>{bit}</option>)}</select>}
                  <div className="chip-drive">{pin.kind === "output" || pin.kind === "inout" ? <select aria-label={`Pin ${pin.name} drive mode`} value={pin.driveMode ?? "push_pull"} onChange={(event) => updatePin(index, { driveMode: event.target.value as ChipDriveMode })} title={reference?.driveModes[pin.driveMode ?? "push_pull"]?.description}>{Object.entries(reference?.driveModes ?? {}).map(([mode, info]) => <option key={mode} value={mode}>{mode.replaceAll("_", " ")} · DM={info.dm}</option>)}</select>
                  : pin.kind === "analog" ? <span><select aria-label={`Pin ${pin.name} ESD`} value={pin.esd ?? "esd"} onChange={(event) => updatePin(index, { esd: event.target.value as "esd" | "noesd" })}><option value="esd">analog pad with ESD</option><option value="noesd">analog pad, NO ESD</option></select>{pin.esd === "noesd" && <label className="setting-enable"><input type="checkbox" checked={Boolean(pin.acknowledgeNoEsd)} onChange={(event) => updatePin(index, { acknowledgeNoEsd: event.target.checked })} />I accept no ESD protection</label>}</span>
                  : <small>input · DM=001 · gpiov2 ESD</small>}</div></td>
                <td><select aria-label={`Pin ${pin.name} side`} value={pin.side} onChange={(event) => updatePin(index, { side: event.target.value as ChipSide })}>{SIDES.map((side) => <option key={side}>{side}</option>)}</select></td>
                <td><button aria-label={`Remove pin ${pin.name}`} onClick={() => update({ ...draft, pins: draft.pins.filter((_, position) => position !== index) })}>×</button></td>
              </tr>{wrong && <NameProblem id={note} text={wrong} />}</Fragment>; })}
            </tbody></table></div>
            <button onClick={() => update({ ...draft, pins: [...draft.pins, { name: `pin${draft.pins.length}`, kind: "output", side: "north", driveMode: "push_pull" }] })}>Add pin</button>
          </fieldset>
          <fieldset><legend>Supply pads ({draft.supplies.length})</legend>
            <table className="experiment-table compact chip-table"><tbody>{draft.supplies.map((supply, index) => { const wrong = pinNameProblem(supply.name), note = `${ids}-supply-${index}`; return <Fragment key={index}><tr>
              <td><input aria-label={`Supply ${index} name`} aria-invalid={wrong ? true : undefined} aria-describedby={wrong ? note : undefined} spellCheck={false} value={supply.name} onChange={(event) => update({ ...draft, supplies: draft.supplies.map((item, position) => position === index ? { ...item, name: event.target.value } : item) })} /></td>
              <td><select aria-label={`Supply ${supply.name} kind`} value={supply.kind} onChange={(event) => update({ ...draft, supplies: draft.supplies.map((item, position) => position === index ? { ...item, kind: event.target.value as ChipSupplyKind } : item) })}>{Object.keys(reference?.supplies ?? Object.fromEntries(STANDARD_SUPPLIES.map((item) => [item.kind, 1]))).map((kind) => <option key={kind}>{kind}</option>)}</select></td>
              <td><select aria-label={`Supply ${supply.name} side`} value={supply.side} onChange={(event) => update({ ...draft, supplies: draft.supplies.map((item, position) => position === index ? { ...item, side: event.target.value as ChipSide } : item) })}>{SIDES.map((side) => <option key={side}>{side}</option>)}</select></td>
              <td><small>{reference?.supplies[supply.kind]?.description}</small></td>
              <td><button aria-label={`Remove supply ${supply.name}`} onClick={() => update({ ...draft, supplies: draft.supplies.filter((_, position) => position !== index) })}>×</button></td>
            </tr>{wrong && <NameProblem id={note} text={wrong} />}</Fragment>; })}</tbody></table>
            <button onClick={() => update({ ...draft, supplies: [...draft.supplies, { name: `vccd${draft.supplies.length}`, kind: "vccd", side: "east" }] })}>Add supply pad</button>
          </fieldset>
        </div>
        <div className="chip-side">
          <ChipPadPreview chip={result?.plan ? { ...draft, coreArea: result.plan.coreArea as ChipSection["coreArea"] } : draft} />
          <div className="chip-legend">{["input", "output", "inout", "analog", "vccd", "vssd"].map((kind) => <span key={kind}><i style={{ background: KIND_COLOR[kind] }} />{kind}</span>)}</div>
          {usage && <table className="experiment-table compact"><thead><tr><th>Side <HelpMark id="chip.pinSide" /></th><th>Pads (µm)</th><th>Free between corners</th></tr></thead><tbody>{SIDES.map((side) => {
            const available = result?.plan?.sideUsage[side]?.available ?? betweenCorners(draft, side);
            return <tr key={side} className={usage[side] > available ? "over" : ""}><td>{side}</td><td>{usage[side]}</td><td>{Math.round(available)}</td></tr>;
          })}</tbody></table>}
          <div className={`chip-validation ${isForeign ? "bad" : untimed ? "warn" : result?.valid ? "ok" : "bad"}`} role="status">
            {badName ? "Not checked yet. Correct the pin name first." : isForeign ? <>
              <strong>{owner ? `This plan fits ${owner.name} (${owner.file}), not ${top}.` : `This plan does not fit ${top}. It was made for another circuit, or the names or the widths of the ports were changed.`}</strong> {top} has no {listed(foreign)}.
              <span className="chip-sizes" role="group" aria-label="What to do with this plan"><button onClick={makeNew}>Make a new plan for {top}</button><button onClick={adopt}>Take this plan over</button>
                <small>Taking it over keeps the supply pads, the settings and every pad whose signal {top} has. Its other ports get new pads.{owner ? ` Or name ${owner.name} as the top module again in Project settings.` : ""}</small></span>
            </> : !result || (!seen && (small ? result.valid : result.size)) ? waits ? "Not checked yet." : "Validating against the core ports and the PDK pad library…" : result.valid ? <>
              {untimed ? <><strong>The plan has no clock pin</strong>: it can be built, but the timing of the chip is then not checked. It has </> : <><strong>Plan is valid</strong>: </>}{result.plan?.pads.length} pads, ring depth {result.plan?.ringDepth} µm, core area {result.plan?.coreArea.map((value) => Math.round(value)).join(", ")} µm{result.plan?.clockPort ? `, clock on ${result.plan.clockPort}` : ""}.
              {result.plan?.warnings.map((warning) => <small key={warning}>{warning}</small>)}
            </> : <><strong>Not buildable yet</strong>: {result.fault ? `${result.fault} Press Fit die to pads (${requiredDie(draft)} µm) or type another size. Moving pads to a side with more room helps, too.` : result.error}{tooSmall(draft) && <SizeChoices chip={draft} onChange={resize} />}</>}
          </div>
          <ChipTimingOffer project={project} made={result?.timingFile} clock={about && about.sdc === sdc ? result?.clock : null} onEqual={onEqual && (async () => { await onEqual(); setAgain((count) => count + 1); })} blocked={dirty ? "Save the chip plan first." : undefined} beforeSave={beforeSave}
            save={async (sdc) => { const next = await saveProject(project, { ...project.descriptor, asic: { ...project.descriptor.asic!, sdc } }); setNotice(null); await onSaved(next); }} />
          <p className="muted">Pads are the foundry sky130_ef_io cells, which include ESD structures. The wrapper ties each gpiov2 ENABLE_H high through the pad's own TIE_HI_ESD (no power-on reset): a documented power-sequencing limitation. {finishing(draft)} None of this is foundry ESD/latch-up signoff.</p>
          <ProblemLine text={problem} />
          <footer className="candidate-actions">
            <button className="primary" disabled={busy || !dirty || problem !== null} title={problem ?? undefined} onClick={() => void save()}>{busy ? "Saving…" : dirty ? "Save chip plan" : "Saved"}</button>
            <button disabled={busy || dirty || !result?.valid} onClick={onBuild}>Build chip (LibreLane Chip flow)</button>
            {saved && <button disabled={busy} onClick={() => replace(saved)}>Discard edits</button>}
            {ports && <button disabled={busy} onClick={() => replace(autoPlan(ports, draft.top, clockPort))}>Re-create from core ports</button>}
            {saved && !asking && <button ref={removeButton} disabled={busy} onClick={() => setAsking(true)}>Remove chip plan</button>}
          </footer>
          {saved && asking && <div role="group" aria-label="Remove the chip plan" className="chip-remove">
            <p>{removalMeans(saved)}{dirty ? " Changes that you have not saved go away too." : ""}</p>
            <button autoFocus onClick={keep}>Keep the plan</button><button disabled={busy} onClick={() => void write(null)}>Remove the plan</button>
          </div>}
        </div>
      </div>}
    </div>
  </div></Modal>;
}
