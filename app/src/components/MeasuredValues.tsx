import { Help } from "./FieldHelp";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { errorText, mntApi, type ReadingCheck, type ReadingComparison, type Readings, type ReadingSource } from "../api/mntClient";
import { ask } from "../ide/ask";
import { formatWhen, whenTitle } from "../ide/dates";
import type { ProjectInfo } from "../types";
import { Answer } from "../ui";
import type { ProcessProfileState } from "./MicrofabricationPanel";
import { Problem, useLoad, Warnings } from "./mnt/shared";

const counted = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const short = (value: number) => String(Number(value.toPrecision(4)));
const percent = (relative: number | null) => relative === null ? "—" : `${relative > 0 ? "+" : ""}${(relative * 100).toFixed(1)} %`;
const many = (rows: number, devices: string[]) => `${counted(rows, "reading")} of ${counted(devices.length, "device")}`;

/** What a device tells beside its numbers, in words: a colour alone would not reach everybody. */
function remarks(device: ReadingComparison["devices"][number]): string {
  const said = [device.outlier && "Outlier: does not fit the other devices", device.replicatesDisagree && "Its readings differ from each other", device.farFromEstimate && "Far from the estimate"].filter(Boolean);
  return said.length ? said.join(". ") : device.estimatedOhm === null ? "" : "Fits the estimate";
}

const sheetRemark = (row: NonNullable<ReadingComparison["sheetResistanceRows"]>[number]) =>
  row.note ? "Not in the saved coupon, so not compared" : row.farFromEstimate ? "Far from the estimate" : row.estimated === null ? "" : "Fits the estimate";

/** The filled-in measurements.csv of an export comes back: checked, read in, compared with the estimate, and used as an assumed value. */
export function MeasuredValues({ project, process, saved, couponSha256, onProfileChanged }: { project: ProjectInfo; process: ProcessProfileState; /** The coupon is saved: readings belong to its devices. */ saved: boolean; /** The saved coupon: another one makes a comparison old. */ couponSha256?: string; onProfileChanged?: () => Promise<void> | void }) {
  const [opened, setOpened] = useState(false);
  return <details className="measured-values" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}><summary>Read measured values</summary>
    {!opened ? null : saved ? <Measured project={project} process={process} couponSha256={couponSha256} onProfileChanged={onProfileChanged} />
      : <p>Save the coupon first: the measured values belong to its devices.</p>}</details>;
}

function Measured({ project, process, couponSha256, onProfileChanged }: { project: ProjectInfo; process: ProcessProfileState; couponSha256?: string; onProfileChanged?: () => Promise<void> | void }) {
  const path = project.descriptorPath;
  const [files, filesError, lookAgain] = useLoad(async () => (await api.listFiles(project.root)).filter(file => file.kind === "file" && /\.csv$/i.test(file.path)).map(file => file.path), [project.root]);
  const [list, listError, reload] = useLoad(() => mntApi.readings(path), [path]);
  const [file, setFile] = useState(""), [text, setText] = useState("");
  const [checked, setChecked] = useState<ReadingCheck | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ text: string; at: "file" | "list" | "fit" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<ReadingComparison | null>(null);
  const [madeWith, setMadeWith] = useState<{ coupon?: string; profile?: string }>({}); // the coupon and the profile of the comparison that is shown
  const [choices, setChoices] = useState<string[] | null>(null); // several materials have a sheet resistance: the person says which
  const [adopted, setAdopted] = useState<string | null>(null);
  const layers = process.profile?.materials.map(material => material.id) ?? [], [target, setTarget] = useState("");
  const layer = layers.includes(target) ? target : layers[0];
  const source: ReadingSource | null = file ? { csvPath: file } : text.trim() ? { csvText: text } : null;
  const other = () => { setChecked(null); setMessage(null); setProblem(null); };
  const during = async (at: "file" | "list" | "fit", work: () => Promise<void>) => {
    setBusy(true); setProblem(null);
    try { await work(); } catch (reason) { setProblem({ text: errorText(reason), at }); } finally { setBusy(false); }
  };
  const check = () => during("file", async () => { setMessage(null); setChecked(await mntApi.checkReadings(path, source!)); });
  const readIn = async () => {
    const before = list?.datasets.find(item => checked?.duplicateOf?.includes(item.id));
    if (checked?.duplicateOf?.length && await ask({ title: "Read this file in again?", message: `The same file was read in${before ? ` on ${formatWhen(before.importedAt)}` : ""} already. It would stand in the list twice.`, yes: "Read it in again" }) !== "yes") return;
    await during("file", async () => {
      const { dataset } = await mntApi.importReadings(path, source!);
      setMessage(`Read in: ${many(dataset.rowCount, dataset.summary.devices)}. Press Compare with the estimate in the list below.`); setChecked(null); reload();
    });
  };
  const show = (found: ReadingComparison, profile: string | undefined, material?: string) => { setShown(found); setMadeWith({ coupon: couponSha256, profile }); if (!material) setChoices(found.estimate.ambiguousMaterials); };
  const compare = (id: string, material?: string) => during("list", async () => { setAdopted(null); if (!material) setShown(null); show(await mntApi.compareReadings(path, id, material), process.sha256, material); });
  const chosen = choices ? shown?.estimate.profile?.materialId : undefined;
  const adopt = async (fit: NonNullable<ReadingComparison["fit"]>) => {
    const value = `${short(fit.result.sheetResistanceOhmSq)} Ω/□`;
    if (await ask({ title: "Use the measured value?", message: `The sheet resistance of ${layer} becomes ${value} in the process profile, which gets a new revision. It is written as assumed, not as confirmed.`, yes: "Write it" }) !== "yes") return;
    await during("fit", async () => {
      const { sha256, adopted: { revision } } = await mntApi.adoptFit(path, shown!.datasetId, fit.id, layer, process.sha256!);
      setAdopted(`${layer} has a sheet resistance of ${value} now, as assumed. The process profile is revision ${revision}.`);
      await onProfileChanged?.();
      // The expected values come from the profile that was just written. Without an answer the comparison is called old.
      const again = await mntApi.compareReadings(path, shown!.datasetId, chosen).catch(() => null);
      if (!again) return;
      show(again, sha256, chosen);
      if (chosen) setChoices(names => [...new Set([...names ?? [], layer])]);
    });
  };
  const answer = (at: "file" | "list") => <Answer tone="error" className="runtime-error" text={problem?.at === at ? problem.text : null} />;
  const nameOf = (item: Readings) => `${item.originalFilename}, ${formatWhen(item.importedAt)}`;
  const comparison = useRef<HTMLDivElement>(null);
  useEffect(() => { if (shown) comparison.current?.scrollIntoView?.({ block: "nearest" }); }, [shown?.datasetId]); // the whole table, not only the line that says it is there
  const wrong = checked && !checked.ok ? checked : null;
  const found = checked?.ok ? `${many(checked.summary!.rowCount, checked.summary!.devices)}.${checked.skippedRows?.length ? ` ${counted(checked.skippedRows.length, "empty row")} left out.` : ""} Nothing is read in yet: press Read in.` : null;
  const couponChanged = madeWith.coupon !== couponSha256, changed = [couponChanged && "coupon", madeWith.profile !== process.sha256 && "process profile"].filter(Boolean).join(" and the ");
  const old = shown && changed ? `The ${changed} changed since this comparison, so it is old.` : null;
  const sheets = shown?.sheetResistanceRows ?? [], notCompared = shown?.caveats.find(note => note.id === "not_compared");
  const comparable = Boolean(shown?.devices.length) || sheets.some(row => !row.note), nothing = !shown?.devices.length && !sheets.length;
  const compareAgain = <button disabled={busy} onClick={() => { setShown(null); void compare(shown!.datasetId, chosen); }}>Compare again</button>;
  const compared = list?.datasets.find(item => item.id === shown?.datasetId);
  const fitted = shown?.fit?.result.pointCount ?? 0, given = compared?.summary.quantities?.resistance ?? 0;
  const allSheets = compared?.summary.quantities?.sheet_resistance ?? 0;
  return <>
    <p>The export writes the table <code>measurements.csv</code>. When your lab has filled in a copy of it, read it here: put it in the project folder, or paste its text.</p>
    {filesError && <Problem text={`The files of the project could not be listed. ${filesError}`} />}
    <div className="micro-actions"><Help id="measured.file"><label>A CSV file of this project<select aria-label="CSV file" value={file} disabled={busy} onChange={event => { setFile(event.target.value); other(); }}><option value="">{files && !files.length ? "There is none yet: paste the text below" : "Choose a file, or paste the text below"}</option>{files?.map(name => <option key={name}>{name}</option>)}</select></label></Help><button disabled={busy} onClick={lookAgain}>Look for new files</button></div>
    {!file && <Help id="measured.text"><label>Text of the file<textarea aria-label="Text of the CSV file" spellCheck={false} rows={4} value={text} disabled={busy} onChange={event => { setText(event.target.value); other(); }} /></label></Help>}
    <div className="micro-actions"><button disabled={busy || !source} title={source ? undefined : "Choose a file or paste its text first"} onClick={() => void check()}>Check</button>
      <button className="micro-primary" disabled={busy || !checked?.ok} title={checked?.ok ? undefined : checked ? "Correct the file first, then check it again" : "Press Check first"} onClick={() => void readIn()}>Read in</button></div>
    {answer("file")}
    <Answer tone="done" text={message ?? found} />
    {checked?.ok && <Warnings items={checked.warnings} />}
    <Answer tone="error" className="runtime-error" text={wrong && `${counted(wrong.problemCount, "problem")} in this file.`}>{wrong && <>{counted(wrong.problemCount, "problem")} in this file. Correct {wrong.problemCount === 1 ? "it" : "them"} and check the file again:
      <ul>{wrong.problems.map((item, i) => <li key={i}>{item.line !== null && <strong>Line {item.line}: </strong>}{item.message}</li>)}</ul>{wrong.problemCount > wrong.problems.length && `These are the first ${wrong.problems.length}.`}</>}</Answer>
    <Problem text={listError}><button onClick={reload}>Read again</button></Problem>
    {list && list.datasets.length > 0 && <div className="wide-table" role="region" aria-label="Measured values of this project" tabIndex={0}><table className="ws-table"><thead><tr><th scope="col">Read in</th><th scope="col">File</th><th scope="col">Readings</th><th scope="col" /></tr></thead><tbody>{list.datasets.map(item => <tr key={item.id}>
      <td title={whenTitle(item.importedAt)}>{formatWhen(item.importedAt)}</td><td>{item.originalFilename}</td><td>{many(item.rowCount, item.summary.devices)}</td>
      <td>{item.integrity.ok ? <button disabled={busy} aria-label={`Compare with the estimate: ${nameOf(item)}`} onClick={() => void compare(item.id)}>Compare with the estimate</button> : <small>Changed after it was read in, so it is not used: {item.integrity.problems.join("; ")}. Read the file in again.</small>}</td></tr>)}</tbody></table></div>}
    {list?.problems.map(item => <p key={item.id} className="mnt-warning"><strong>Warning:</strong> {item.id} cannot be read: {item.problems.join("; ")}</p>)}
    {answer("list")}
    <div ref={comparison}><Answer tone="done" text={shown && `${nothing ? "Nothing to compare" : "Compared with the estimate"}: ${compared ? nameOf(compared) : shown.datasetId}`} />
    {shown && <section aria-label="Comparison">
      <Answer tone="done" still className="mnt-warning" text={old}>{old} {compareAgain}</Answer>
      {choices && comparable && <Help id="measured.estimate"><label>Estimate with the sheet resistance of<select aria-label="Material of the estimate" value={shown.estimate.profile?.materialId ?? ""} disabled={busy} onChange={event => void compare(shown.datasetId, event.target.value)}>{!shown.estimate.profile && <option value="" disabled>Choose a material</option>}{choices.map(name => <option key={name}>{name}</option>)}</select></label></Help>}
      {!old && comparable && !shown.estimate.available && <p>{choices ? "Several materials have a sheet resistance. Choose the one of this coupon." : `There is no estimate to compare with: neither the coupon nor the process profile has a sheet resistance for these devices.${shown.fit ? " The value from the readings below needs none." : ""}`}</p>}
      {notCompared ? <p>{notCompared.text}</p> : nothing && <p>None of the devices in this file is in the saved coupon.</p>}
      <Warnings items={shown.caveats.filter(note => note.severity === "warning").map(note => note.text)} />
      {shown.devices.length > 0 && <div className="wide-table" role="region" aria-label="Devices compared" tabIndex={0}><table className="ws-table"><thead><tr><th scope="col">Device</th><th scope="col">Measured (Ω)</th><th scope="col">Expected (Ω)</th><th scope="col">Difference</th><th scope="col">Remark</th></tr></thead><tbody>{shown.devices.map(device => <tr key={device.deviceId}>
        <td>{device.deviceId}</td><td>{short(device.measuredOhm)} ± {Number(device.uncertaintyOhm.toPrecision(2))}</td><td>{device.estimatedOhm === null ? "—" : short(device.estimatedOhm)}</td><td>{percent(device.relative)}</td><td>{remarks(device)}</td></tr>)}</tbody></table></div>}
      {sheets.length > 0 && <div className="wide-table" role="region" aria-label="Sheet resistance compared" tabIndex={0}><table className="ws-table"><thead><tr><th scope="col">Device</th><th scope="col">Measured (Ω/□)</th><th scope="col">Expected (Ω/□)</th><th scope="col">Difference</th><th scope="col">Remark</th></tr></thead><tbody>{sheets.map((row, i) => <tr key={i}>
        <td>{row.deviceId}</td><td>{short(row.measured)} ± {Number(row.uncertainty.toPrecision(2))}</td><td>{row.estimated === null ? "—" : short(row.estimated)}</td><td>{percent(row.relative)}</td><td>{sheetRemark(row)}</td></tr>)}</tbody></table></div>}
      {sheets.length < allSheets && <p>The first {sheets.length} of {allSheets} readings of the sheet resistance.</p>}
      {shown.fit && <><p>{fitted < given ? `${fitted} of ${given} resistance readings` : sheets.length ? "The resistance readings" : "All readings"} together give a sheet resistance of <strong>{short(shown.fit.result.sheetResistanceOhmSq)} ± {Number((shown.fit.result.standardErrorWithScatterOhmSq ?? shown.fit.result.standardErrorOhmSq).toPrecision(2))} Ω/□</strong> (from {counted(shown.fit.result.pointCount, "reading")}; an outlier is marked, not left out).{fitted < given && " The devices of the others are not in the saved coupon."}</p>
        {layers.length > 1 && <Help id="measured.layer"><label>Layer of the process profile<select aria-label="Layer for the measured value" value={layer} disabled={busy} onChange={event => { setTarget(event.target.value); setAdopted(null); }}>{layers.map(name => <option key={name}>{name}</option>)}</select></label></Help>}
        <button disabled={busy || !layer || !process.sha256 || couponChanged} title={couponChanged ? "Press Compare again first" : layer ? undefined : "The process profile in tab 01 has no layer yet"} onClick={() => void adopt(shown.fit!)}>Use this value in the process profile</button></>}
      <Answer tone="error" className="runtime-error" text={problem?.at === "fit" ? problem.text : null}>{problem?.text} {!old && compareAgain} {onProfileChanged && <button disabled={busy} onClick={() => void during("fit", async () => { await onProfileChanged(); })}>Read the process profile again</button>}</Answer>
      <Answer tone="done" text={adopted} />
      <details><summary>What to know about this comparison</summary><ul>{shown.caveats.filter(note => note.severity !== "warning" && note !== notCompared).map(note => <li key={note.id}>{note.text}</li>)}</ul></details></section>}</div>
  </>;
}
