import { useEffect, useRef, useState } from "react";
import { errorText, mntApi, type RunCardState, type RunListing, type RunRow } from "../../api/mntClient";
import { ask } from "../../ide/ask";
import type { ProjectInfo } from "../../types";
import { Answer } from "../../ui";
import { When } from "../When";
import { useKept } from "./place";
import { Problem, sideWords, useLoad } from "./shared";
import { Help } from "../FieldHelp";

export const actualText = (actual: Record<string, unknown>) => Object.entries(actual).map(([k, v]) => `${k} = ${v}`).join("; ");

/** "temperature = 1049; time = 62" as values; `error` names a part that has no "=". */
export function parseActual(text: string): { actual: Record<string, unknown>; error: string | null } {
  const actual: Record<string, unknown> = {};
  for (const part of text.split(";").map(p => p.trim()).filter(Boolean)) {
    const at = part.indexOf("=");
    const name = part.slice(0, at).trim(), value = part.slice(at + 1).trim();
    if (at < 1 || !name || !value) return { actual, error: `Not saved: "${part}" needs the form name = value. Put a semicolon between two values, for example: temperature = 1049; time = 62` };
    actual[name] = Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return { actual, error: null };
}

/** Prints the card from a frame inside this window: the desktop window does not open browser tabs. The frame runs no scripts. */
function printPage(page: string) {
  document.querySelector("iframe.mnt-print")?.remove();
  const frame = document.createElement("iframe");
  frame.className = "mnt-print"; frame.title = "Run card to print";
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.onload = () => { frame.contentWindow?.focus(); frame.contentWindow?.print(); };
  frame.srcdoc = page;
  document.body.append(frame);
}

/** For a service of an earlier build, which does not send its words. */
const STATUS_WORDS: Record<RunRow["status"], string> = { pending: "to do", done: "done", skipped: "skipped", deviated: "done differently" };

export function RunSection({ project, onSaved }: { project: ProjectInfo; onSaved?: () => void }) {
  const [listing, error, reload, setListing] = useLoad<RunListing>(() => mntApi.runs(project.descriptorPath), [project.descriptorPath]);
  const [open, setOpen] = useState<RunCardState | null>(null);
  const [lastCard, keepCard] = useKept(project.descriptorPath, "card", null);
  const [title, setTitle] = useState("");
  const [samples, setSamples] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [named, setNamed] = useState<string | null>(null); // the new title of the open card, while it is typed
  const [said, setSaid] = useState<string | null>(null);
  const renameButton = useRef<HTMLButtonElement>(null), wasNamed = useRef(false);
  useEffect(() => { // the field went away with the focus in it
    if (wasNamed.current && named === null && document.activeElement === document.body) renameButton.current?.focus({ preventScroll: true });
    wasNamed.current = named !== null;
  }, [named]);
  // The newest state of every opened card. Changes go out one after the other, each with the file
  // version the one before it returned; two quick entries would otherwise refuse each other.
  const newest = useRef<Record<string, RunCardState>>({});
  const queue = useRef<Promise<void>>(Promise.resolve());
  const shown = useRef<string | null>(null);
  const show = (next: RunCardState) => { newest.current[next.card.id] = next; shown.current = next.card.id; setNamed(null); setOpen(next); keepCard(next.card.id); };
  useEffect(() => { // the card that was open when this part was left
    if (!lastCard) return;
    let live = true;
    void mntApi.run(project.descriptorPath, lastCard).then(next => { if (live && !shown.current) show(next); }).catch(() => { if (live && !shown.current) keepCard(null); }); // the list says what is there
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const attempt = async (action: () => Promise<void>) => {
    setProblem(null); setSaid(null); setBusy(true);
    try { await action(); } catch (reason) { setProblem(errorText(reason)); } finally { setBusy(false); }
  };
  const create = () => attempt(async () => { show(await mntApi.createRun(project.descriptorPath, title.trim(), samples.split(",").map(s => s.trim()).filter(Boolean))); setTitle(""); setSamples(""); reload(); onSaved?.(); });
  const openCard = (id: string) => attempt(async () => { await queue.current; show(await mntApi.run(project.descriptorPath, id)); });
  /** After the changes of the rows that are on their way, and before any later one. */
  const inTurn = (action: () => Promise<void>) => { const turn = queue.current.then(action); queue.current = turn.catch(() => undefined); return turn; };
  const rename = () => attempt(() => inTurn(async () => {
    const { id } = open!.card;
    show(await mntApi.renameRun(project.descriptorPath, id, named!.trim(), newest.current[id].sha256)); reload(); onSaved?.();
  }));
  const remove = async (id: string, name: string, state: string) => {
    if (await ask({ title: `Move the run card "${name}" to the trash?`, message: `${state} Project trash… in the menu File brings the card back.`, yes: "Move to trash", danger: "yes" }) !== "yes") return;
    await attempt(() => inTurn(async () => {
      setListing(await mntApi.removeRun(project.descriptorPath, id));
      delete newest.current[id];
      if (shown.current === id) { shown.current = null; setNamed(null); setOpen(null); keepCard(null); }
      setSaid(`"${name}" is in the trash of the project. Project trash… in the menu File brings it back.`); onSaved?.();
    }));
  };
  const update = (id: string, number: number, changes: Partial<RunRow>) => {
    queue.current = queue.current.then(async () => {
      try {
        const next = await mntApi.updateRow(project.descriptorPath, id, number, changes, newest.current[id].sha256);
        newest.current[id] = next;
        if (shown.current === id) setOpen(next);
        setProblem(null);
      } catch (reason) { setProblem(`Step ${number}: ${errorText(reason)}`); }
    });
  };
  const write = (row: RunRow, key: "operator" | "date" | "deviation", value: string) => {
    if ((row[key] ?? "") !== value.trim()) update(open!.card.id, row.number, { [key]: value.trim() || null });
  };
  const writeActual = (row: RunRow, text: string) => {
    if (text.trim() === actualText(row.actual)) return;
    const parsed = parseActual(text);
    if (parsed.error) setProblem(`Step ${row.number}: ${parsed.error}`);
    else update(open!.card.id, row.number, { actual: parsed.actual });
  };
  const planned = (row: RunRow) => Object.entries(row.planned).map(([key, value]) => {
    const words = open?.plannedLabels?.[key];
    return `${words?.label ?? key}: ${typeof value === "boolean" ? (value ? "yes" : "no") : value}${words?.unit ? ` ${words.unit}` : ""}`;
  });
  const done = open ? open.card.rows.filter(row => row.status !== "pending").length : 0;
  return <div className="mnt-runs">
    <p>A run card is the list you take into the cleanroom: one row per process step, with the planned values and room for what really happened.</p>
    <form className="micro-actions" onSubmit={event => { event.preventDefault(); void create(); }}>
      <Help id="mnt.title" row><label>Title <input value={title} maxLength={200} placeholder="First run" onChange={event => setTitle(event.target.value)} /></label></Help>
      <Help id="mnt.samples" row><label>Samples <input value={samples} placeholder="W1, W2" onChange={event => setSamples(event.target.value)} /></label></Help>
      <button type="submit" className="micro-primary" disabled={busy}>New run card from the process</button></form>
    <Problem text={problem} />
    <Answer tone="done" text={said} />
    <Problem text={error}><button onClick={reload}>Read again</button></Problem>
    {!listing && !error && <p>Reading the run cards…</p>}
    {listing?.cards.length === 0 && !open && <p>No run card yet.</p>}
    <ul>{listing?.cards.map(c => <li key={c.id}>{c.unreadable ? <><span>{c.id}: this file is damaged and cannot be opened</span> <button disabled={busy} onClick={() => void remove(c.id, c.id, "This file is damaged and cannot be opened.")}>Move to trash</button></>
      : <><button aria-current={open?.card.id === c.id} disabled={busy} onClick={() => void openCard(c.id)}>{c.title ?? c.id}</button> <small><When value={c.createdAt} /> · process revision {c.processRevision}{c.outOfDate ? " · the process changed since then" : ""}</small></>}</li>)}</ul>
    {open && <div key={open.card.id}>{named === null ? <h3>{open.card.title}</h3>
      : <form className="micro-actions" onSubmit={event => { event.preventDefault(); if (named.trim() && !busy) void rename(); }}>
        <Help id="mnt.title" row><label>New title <input aria-label="New title" autoFocus maxLength={200} value={named} onChange={event => setNamed(event.target.value)} /></label></Help>
        <button type="submit" className="micro-primary" disabled={busy || !named.trim()}>Save title</button><button type="button" disabled={busy} onClick={() => setNamed(null)}>Cancel</button></form>}
      {open.outOfDate && <p className="mnt-warning"><strong>Warning:</strong> The process changed after this card was made. The planned values below are the old ones.</p>}
      <p>{done} of {open.card.rows.length} steps are filled in{open.card.samples.length ? ` · samples: ${open.card.samples.join(", ")}` : ""} · <button disabled={busy} onClick={() => void attempt(async () => { await queue.current; printPage(await mntApi.printRun(project.descriptorPath, open.card.id)); })}>Print</button> <button ref={renameButton} disabled={busy || named !== null} onClick={() => setNamed(open.card.title)}>Rename</button> <button disabled={busy} onClick={() => void remove(open.card.id, open.card.title, `${done} of ${open.card.rows.length} steps are filled in.`)}>Move to trash</button></p>
      <div className="mnt-run-table wide-table" role="region" aria-label="Steps of the run card" tabIndex={0}><table className="ws-table"><thead><tr><th scope="col">#</th><th scope="col">Step and status</th><th scope="col">Planned</th><th scope="col">Actual values</th><th scope="col">Operator and date</th></tr></thead><tbody>
        {open.card.rows.map(row => <tr key={row.number}><td>{row.number}</td><td>{row.title}<small> {row.kind}{sideWords(row.title, row.side)}{row.equipment ? ` · ${row.equipment}` : ""}</small>
            <div className="mnt-run-state"><select aria-label={`Status of step ${row.number}`} value={row.status} onChange={event => update(open.card.id, row.number, { status: event.target.value as RunRow["status"] })}>{Object.entries(open.statusWords ?? STATUS_WORDS).map(([status, words]) => <option key={status} value={status}>{words}</option>)}</select>
              <input key={row.deviation ?? ""} aria-label={`What was different in step ${row.number}`} placeholder="What was different" defaultValue={row.deviation ?? ""} onBlur={event => write(row, "deviation", event.target.value)} /></div>{row.note && <small className="mnt-note">{row.note}</small>}{row.labWarnings.map((w, i) => <small key={i} className="mnt-warning">{w}</small>)}</td>
          <td><small>{planned(row).map(text => <span key={text} className="mnt-note">{text}</span>)}</small></td>
          <td><input key={actualText(row.actual)} aria-label={`Actual values of step ${row.number}`} placeholder="name = value; name = value" defaultValue={actualText(row.actual)} onBlur={event => writeActual(row, event.target.value)} /></td>
          <td className="mnt-run-who"><input key={`name ${row.operator ?? ""}`} aria-label={`Operator of step ${row.number}`} placeholder="Operator" defaultValue={row.operator ?? ""} onBlur={event => write(row, "operator", event.target.value)} />
            <input key={`date ${row.date ?? ""}`} type="date" aria-label={`Date of step ${row.number}`} defaultValue={row.date ?? ""} onBlur={event => write(row, "date", event.target.value)} /></td></tr>)}
      </tbody></table></div></div>}
  </div>;
}
