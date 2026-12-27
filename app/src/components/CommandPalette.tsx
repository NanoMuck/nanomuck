import { useEffect, useId, useMemo, useRef, useState } from "react";
import { REASON } from "../ide/commands";
import { otherNames } from "../ide/searchWords";
import { Button, Modal } from "../ui";
import "./command-palette.css";

export interface IdeCommand {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  enabled?: boolean;
  /** Why the command cannot run now; shown as the row's tooltip. */
  reason?: string;
  /** One line under the title. */
  description?: string;
  /** Other words people look for it by; they rank below a match in the label. */
  keywords?: readonly string[];
  run: () => void;
}

/** Subsequence match with a score that prefers word starts and contiguous runs. */
export function scoreCommand(query: string, text: string): number | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const haystack = text.toLowerCase();
  let score = 0, position = -1, run = 0;
  for (const char of needle) {
    if (char === " ") continue;
    const next = haystack.indexOf(char, position + 1);
    if (next < 0) return null;
    run = next === position + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (next === 0 || /[\s›:/.-]/.test(haystack[next - 1]) ? 3 : 0);
    position = next;
  }
  return score - haystack.length * 0.01;
}

/** A match in the keywords only: below every match in the label (the offset is larger than any label score). */
function keywordScore(query: string, command: IdeCommand): number | null {
  const score = command.keywords?.length ? scoreCommand(query, command.keywords.join(" ")) : null;
  return score === null ? null : score - 1000;
}

/** The words of a text without signs. A number beside words is no word to look for: "Review 3 findings" is "Review findings". */
function wordsOf(text: string): string[] {
  const all = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const named = all.filter((word) => !/^\p{N}+$/u.test(word));
  return named.length ? named : all;
}

/** How well the typed words fit, best first; null when a word is nowhere. */
function rankOf(command: IdeCommand, typed: readonly string[]): number | null {
  const title = wordsOf(command.label);
  const others = otherNames(command);
  if ([title, ...others.map(wordsOf)].some((name) => name.length === typed.length && name.every((word, at) => word === typed[at]))) return 0;
  if (typed.every((word) => title.includes(word))) return 1;
  const begin = (words: string[]) => typed.every((word) => words.some((other) => other.startsWith(word)));
  if (begin(title)) return 2;
  return begin([...title, ...wordsOf([command.group, ...others, ...(command.keywords ?? [])].join(" "))]) ? 3 : null;
}

/**
 * The rows for what was typed: the full name first, then whole words of the title, beginnings of its words, and words of the group and
 * the keywords. Scattered letters count only when no row has the words. Of two rows that fit as well, the one that can run stands first.
 */
export function filterCommands(commands: IdeCommand[], query: string): IdeCommand[] {
  if (!query.trim()) return [...commands];
  const typed = wordsOf(query);
  const rows = commands.map((command) => ({ command, rank: typed.length ? rankOf(command, typed) : null, score: scoreCommand(query, `${command.group}: ${command.label}`) ?? keywordScore(query, command) }));
  const fitting = rows.filter((item) => item.rank !== null);
  return (fitting.length ? fitting : rows.filter((item) => item.score !== null))
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || Number(a.command.enabled === false) - Number(b.command.enabled === false) || (b.score ?? -2000) - (a.score ?? -2000))
    .map((item) => item.command);
}

export function CommandPalette({ commands, onClose }: { commands: IdeCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  /** The row that is marked, also the first one, which marks itself. By its id: rows change their order when a run ends while the list is open. */
  const [chosenId, setChosenId] = useState<string | null>(null);
  /** The grey row that was chosen: it does nothing, and the line under the field says why. */
  const [refusedId, setRefusedId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const index = Math.max(0, results.findIndex((command) => command.id === chosenId));
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);
  const optionId = (position: number) => `${listId}-option-${position}`;
  const choose = (position: number) => { if (position !== index) { setChosenId(results[position]?.id ?? null); setRefusedId(null); } };
  /** The keys move the selection, so they also bring it into view; the pointer is already on the row it selects. */
  const select = (position: number) => { choose(position); document.getElementById(optionId(position))?.scrollIntoView?.({ block: "nearest" }); };
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { setChosenId(results[0]?.id ?? null); setRefusedId(null); if (list.current) list.current.scrollTop = 0; }, [query]);
  const refused = results.find((command) => command.id === refusedId && command.enabled === false);
  const setUp = refused?.reason === REASON.tool ? commands.find((command) => command.id === "tools.runtime" && command.enabled !== false) : undefined;
  const chipBuild = refused?.reason === REASON.asic ? commands.find((command) => command.id === "project.chip-build" && command.enabled !== false) : undefined;
  const execute = (command: IdeCommand | undefined) => {
    if (!command) return;
    if (command.enabled === false) { setChosenId(command.id); setRefusedId(command.id); input.current?.focus(); return; }
    onClose();
    window.setTimeout(command.run, 0);
  };
  return <Modal open title="Command palette" size={640} onClose={onClose}>
    <div className="command-palette">
      <input ref={input} aria-label="Command" placeholder="Type a command (e.g. build, terminal, settings, find)" value={query}
        role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={listId} aria-activedescendant={results[index] ? optionId(index) : undefined}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") { event.preventDefault(); if (results.length) select(Math.min(results.length - 1, index + 1)); }
          else if (event.key === "ArrowUp") { event.preventDefault(); if (results.length) select(Math.max(0, index - 1)); }
          else if (event.key === "Enter") { event.preventDefault(); execute(results[index]); }
        }} />
      <div className="palette-refused">
        <p role="status">{!refused ? "" : refused.reason ? `Cannot run now: ${refused.reason}` : "Cannot run now."}</p>
        {setUp && <Button onClick={() => execute(setUp)}>Set up tools</Button>}
        {chipBuild && <Button onClick={() => execute(chipBuild)}>Set up the chip build</Button>}
      </div>
      <ul ref={list} id={listId} role="listbox" aria-label="Matching actions">
        {results.map((command, position) => <li key={command.id} id={optionId(position)} role="option" aria-selected={position === index}
          className={`${position === index ? "active" : ""} ${command.enabled === false ? "disabled" : ""}`} title={command.reason} aria-disabled={command.enabled === false ? true : undefined}
          // A list that moves under a resting pointer sends events too, but without movement: only a hand that moves the mouse chooses a row.
          onMouseMove={(event) => { if (event.movementX || event.movementY) choose(position); }} onClick={() => execute(command)}>
          <span><small>{command.group}</small>{command.label}{command.description && command.description !== command.reason && <em className="palette-description">{command.description}</em>}{command.enabled === false && command.reason && <em className="palette-reason">{command.reason}</em>}</span>{command.shortcut && <kbd>{command.shortcut}</kbd>}
        </li>)}
        {!results.length && <li className="disabled">No matching command</li>}
      </ul>
    </div>
  </Modal>;
}
