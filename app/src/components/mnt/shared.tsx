import { useEffect, useState } from "react";
import { errorText } from "../../api/mntClient";

export const FALLBACK_COLORS = ["#8a8f98", "#9ecae1", "#74c476", "#bdbdbd", "#e6b422", "#d08c60", "#a6a6c8", "#e377c2", "#c49c94"];

/** For materials the library does not have. Each is far from all colours of the library, from the others and from the red outline of doped silicon. */
const OWN_COLORS = ["#17a2b8", "#d35400", "#8e44ad", "#2e7d32", "#ad1457", "#0d47a1", "#827717", "#5d4037"];
/** One colour for each material of a process, in the order of the process: that of the library, or one that no other material here has. */
export function ownColors(materials: string[], library: Record<string, string>): Record<string, string> {
  let own = 0;
  return Object.fromEntries(materials.map(material => [material, library[material] ?? OWN_COLORS[own++] ?? `hsl(${Math.round(own * 137.5) % 360} 65% 35%)`]));
}

/** Loads once per `deps`; an answer that arrives after the deps changed or the part was closed is dropped. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [T | null, string | null, () => void, (value: T) => void] {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    load().then(next => { if (live) setValue(next); }).catch(reason => { if (live) setError(errorText(reason)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return [value, error, () => setTick(t => t + 1), setValue];
}

/** Edits of a project file that are not saved yet, with the version of the file they were made from. */
export interface Draft { text: string; sha256: string | null }
/** What was typed, or null when it is the saved text again: then there is nothing to save. */
export const draftOf = (text: string, saved: string, sha256: string | null): Draft | null => text === saved ? null : { text, sha256 };

export function parseJson(text: string): { value: any; error: string | null } {
  try { return { value: JSON.parse(text), error: null }; }
  catch (reason) { return { value: null, error: `The text is not valid JSON: ${errorText(reason)}` }; }
}

/** "0.1.0" becomes "0.1.1"; a name without a number at its end gets ".1". */
export function nextRevision(revision: string): string {
  const match = /^(.*?)(\d+)$/.exec(revision);
  return match ? `${match[1]}${Number(match[2]) + 1}` : `${revision}.1`;
}

const NUMBERED = /^\d+(\.\d+)*$/;
/** Whether 0.1.10 is higher than 0.1.9: part by part, as numbers. */
function higher(one: string, two: string): boolean {
  const a = one.split(".").map(Number), b = two.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}
/** The revision that a changed document is saved with: the typed one when it is higher than the saved one, else the next. `because` ends the sentence "saved as revision 0.1.2" when another number was typed. A word as the saved revision has no order: only the same word is not taken. */
export function revisionAfter(saved: string, typed: string): { revision: string; because: string } {
  if (NUMBERED.test(saved) ? NUMBERED.test(typed) && higher(typed, saved) : typed !== saved) return { revision: typed, because: "" };
  return { revision: nextRevision(saved), because: typed === saved ? "" : `, because "${typed}" is not higher than the saved ${saved}` };
}
/** Said beside the field, before the save. */
export function NextRevision({ saved, typed }: { saved: string; typed: string }) {
  const { revision } = revisionAfter(saved, typed);
  return revision === typed ? null : <small>Will be saved as {revision}.</small>;
}

/** The badge of a rule. "review" without a finding (the lab has not confirmed the value) is no warning, so it has no warning colour. */
export const ruleBadge = (status: string, count = 0) => `state-badge state-${status === "review" && count === 0 ? "not_run" : status}`;

/** The side of a step, unless its title already names it: "Develop (back)" stays as it is. */
export function sideWords(title: string, side: string | undefined): string {
  if (side === "back") return /\(back\b|\bback[- ]?side\b|\bthe back\b/i.test(title) ? "" : " (back)";
  if (side === "both") return /\bboth sides\b/i.test(title) ? "" : " (both sides)";
  return "";
}

export function Problem({ text, children }: { text: string | null; children?: React.ReactNode }) {
  return text ? <p role="alert" className="runtime-error">{text} {children}</p> : null;
}

export function Warnings({ items }: { items: string[] | undefined }) {
  return <>{(items ?? []).map((text, i) => <p key={i} className="mnt-warning"><strong>Warning:</strong> {text}</p>)}</>;
}
