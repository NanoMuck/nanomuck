import { useEffect, useState } from "react";
import { errorText } from "../../api/mntClient";

export const FALLBACK_COLORS = ["#8a8f98", "#9ecae1", "#74c476", "#bdbdbd", "#e6b422", "#d08c60", "#a6a6c8", "#e377c2", "#c49c94"];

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
