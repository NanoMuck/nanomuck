import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { CellChoices } from "../types";
import { Chip, Modal } from "../ui";
import { Help } from "./FieldHelp";
import "./cell-picker.css";

/** A name with * in it is a pattern: LibreLane leaves out every cell whose name it matches. */
const isPattern = (entry: string) => entry.includes("*");

/** `final`: the times are those after the layout; an older service does not say it. */
type Build = NonNullable<CellChoices["build"]> & { final?: boolean };
type Row = { name: string; short: string; about: string; area: number | null; delay?: number; count?: number; weak?: boolean };

/**
 * The cells that a build may not use (LibreLane's EXTRA_EXCLUDED_CELLS), ticked in a list instead of typed by name.
 * The list is the project's own cell library; the newest build adds the slowest step of each cell and how often it is in the chip.
 */
export function CellPicker({ descriptorPath, value, onClose, onApply }: {
  descriptorPath: string; value: string[]; onClose: () => void; onApply: (next: string[]) => void;
}) {
  const [choices, setChoices] = useState<CellChoices | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlySlow, setOnlySlow] = useState(false);
  const [ticked, setTicked] = useState(() => new Set(value.filter(entry => !isPattern(entry))));
  const [patterns, setPatterns] = useState(() => value.filter(isPattern).join("\n"));
  useEffect(() => {
    let live = true;
    api.cellChoices(descriptorPath).then(next => { if (live) setChoices(next); })
      .catch((reason: unknown) => { if (live) setFailed(reason instanceof Error ? reason.message : String(reason)); });
    return () => { live = false; };
  }, [descriptorPath]);

  const rows = useMemo<Row[]>(() => {
    const steps = new Map((choices?.build?.slowest ?? []).map(step => [step.name, step]));
    const counts = choices?.build?.counts ?? {};
    const fromLibrary: Row[] = (choices?.cells ?? []).map(cell => {
      const step = steps.get(cell.name);
      return { name: cell.name, short: cell.short, about: cell.about, area: cell.area, delay: step?.delayNs, count: counts[cell.name], weak: cell.weak };
    });
    const known = new Set(fromLibrary.map(row => row.name));
    // Without the library, the build's own cells are the list; with it, a cell outside it (a pad, a block) cannot be left out here.
    const onlyInBuild: Row[] = fromLibrary.length ? [] : [...steps.values()]
      .map(step => ({ name: step.name, short: step.short, about: "A cell of the newest build.", area: null, delay: step.delayNs, count: step.count }));
    const listed = new Set([...known, ...onlyInBuild.map(row => row.name)]);
    const ticks: Row[] = [...ticked].filter(name => !listed.has(name))
      .map(name => ({ name, short: name, about: fromLibrary.length ? "Not in the cell library of this project." : "", area: null }));
    return [...fromLibrary, ...onlyInBuild, ...ticks]
      .sort((a, b) => (b.delay ?? -1) - (a.delay ?? -1) || Number(Boolean(b.weak)) - Number(Boolean(a.weak)) || a.short.localeCompare(b.short));
  }, [choices, ticked]);

  const needle = query.trim().toLowerCase();
  const shown = rows.filter(row => (!onlySlow || row.delay !== undefined) && (!needle || `${row.short} ${row.about}`.toLowerCase().includes(needle)));
  const lines = patterns.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const toggle = (name: string) => setTicked(previous => { const next = new Set(previous); if (next.has(name)) next.delete(name); else next.add(name); return next; });
  // The entries that stay keep their place; new ones follow, so an unchanged list is saved unchanged.
  const wanted = new Set([...ticked, ...lines]);
  const result = [...value.filter(entry => wanted.has(entry)), ...[...[...ticked].sort(), ...lines].filter(entry => !value.includes(entry))]
    .filter((entry, index, all) => all.indexOf(entry) === index);
  const changed = result.join("\n") !== value.join("\n");
  const build: Build | null | undefined = choices?.build;
  const suggested = rows.filter(row => row.weak && !ticked.has(row.name)).map(row => row.name);
  const tickSuggested = () => setTicked(previous => new Set([...previous, ...suggested]));

  return <Modal open title="Leave out cells" size={880} onClose={onClose} dirty={changed} secondary="Cancel"
    primary={{ label: "Use these", onSelect: () => (changed ? onApply(result) : onClose()) }}>
    <div className="cell-picker">
      <p>A ticked cell is not used by the build. <strong>Weak</strong> marks the smallest NOR and AND-OR / OR-AND-invert gates with three or more transistors in a row: on a long wire they are the slowest, so leave them out when timing fails.</p>
      {!choices && !failed && <p role="status">Reading the cell library…</p>}
      {failed && <p role="alert">{failed}</p>}
      {choices?.error && <p role="alert">{choices.error} The cells of the newest build and the patterns below still work.</p>}
      {choices && <p className="cell-picker-source">
        {choices.library ? <>Library <code>{choices.library}</code>{choices.cells.length ? ` · ${choices.cells.length} cells` : ""}. </> : null}
        {build ? <>Times: newest build {build.final && "with timing after the layout "}<code>{build.run}</code>, the longest single step of each cell on the slowest paths of {build.corners.length} {build.corners.length === 1 ? "corner" : "corners"}.
          {build.final === false && <strong> They are an early estimate from before the layout: build to the end before you choose cells by them.</strong>}</>
          : "No build with a timing report yet: after the first build the slow cells are marked."}
      </p>}
      <div className="cell-picker-tools">
        <Help id="cells.find" fill>
          <label>Find a cell<input value={query} onChange={event => setQuery(event.target.value)} placeholder="nor4, mux, flip-flop" /></label>
        </Help>
        {build && <Help id="cells.slowOnly" row>
          <label className="cell-picker-check"><input type="checkbox" checked={onlySlow} onChange={event => setOnlySlow(event.target.checked)} /> Only cells of the slowest paths</label>
        </Help>}
        {suggested.length > 0 && <button type="button" onClick={tickSuggested}>Tick the weak gates ({suggested.length})</button>}
      </div>
      <div className="cell-picker-table" role="region" aria-label="Cells of the library" tabIndex={0}>
        <table>
          <thead><tr><th scope="col"><span className="ui-sr-only">Leave out</span></th><th scope="col">Cell</th><th scope="col">What it is</th>
            <th scope="col">Area (µm²)</th><th scope="col">Slowest step (ns)</th><th scope="col">In the chip</th></tr></thead>
          <tbody>{shown.slice(0, 600).map(row => <tr key={row.name} className={ticked.has(row.name) ? "ticked" : undefined}>
            <td><input type="checkbox" aria-label={`Leave out ${row.short}`} checked={ticked.has(row.name)} onChange={() => toggle(row.name)} /></td>
            <td><code title={row.name}>{row.short}</code></td>
            <td>{row.weak && <><Chip status="needs-review" label="weak" /> </>}{row.about}</td>
            <td>{row.area ?? ""}</td>
            <td>{row.delay === undefined ? "" : row.delay.toFixed(2)}</td>
            <td>{row.count ?? ""}</td>
          </tr>)}</tbody>
        </table>
        {shown.length === 0 && choices && <p>No cell matches.</p>}
        {shown.length > 600 && <p>{shown.length - 600} more: type part of a name to find them.</p>}
      </div>
      <Help id="cells.patterns" fill>
        <label>Patterns<textarea rows={2} value={patterns} onChange={event => setPatterns(event.target.value)} placeholder="*dly*" spellCheck={false} /></label>
      </Help>
      <p className="cell-picker-sum" role="status">{ticked.size} {ticked.size === 1 ? "cell" : "cells"} and {lines.length} {lines.length === 1 ? "pattern" : "patterns"} left out.
        {" "}A long step can also come from a long wire or many inputs behind the cell, not only from the cell.</p>
    </div>
  </Modal>;
}
