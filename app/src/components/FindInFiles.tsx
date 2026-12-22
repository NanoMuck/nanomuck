import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";

export interface SearchHit { path: string; line: number; column: number; text: string }

export function groupHits(hits: SearchHit[]): [string, SearchHit[]][] {
  const groups = new Map<string, SearchHit[]>();
  for (const hit of hits) groups.set(hit.path, [...(groups.get(hit.path) ?? []), hit]);
  return [...groups.entries()];
}

export function FindInFiles({ descriptorPath, onOpen, onClose }: { descriptorPath: string; onOpen: (path: string, line: number) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [result, setResult] = useState<{ results: SearchHit[]; truncated: boolean; filesSearched: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const groups = useMemo(() => groupHits(result?.results ?? []), [result]);
  const search = async () => {
    if (!query.trim()) return;
    setBusy(true); setError(null);
    try { setResult(await api.searchProject(descriptorPath, query, regex, caseSensitive)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setResult(null); }
    finally { setBusy(false); }
  };
  return <Modal open title="Find in files" size={880} onClose={onClose}><div className="project-settings find-files">
    <div className="runtime-body">
      <form className="find-form" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <input ref={input} aria-label="Search text" placeholder="Text or regular expression" value={query} onChange={(event) => setQuery(event.target.value)} />
        <Help id="find.regex" row><label className="setting-enable"><input type="checkbox" checked={regex} onChange={(event) => setRegex(event.target.checked)} />Regex</label></Help>
        <Help id="find.case" row><label className="setting-enable"><input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} />Match case</label></Help>
        <button type="submit" disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
      </form>
      <small className="muted">Searches project text files up to 2 MB. Run directories, exports and the trash are skipped.</small>
      {error && <p role="alert" className="runtime-error">{error}</p>}
      {result && <p role="status">{result.results.length} match{result.results.length === 1 ? "" : "es"} in {groups.length} file{groups.length === 1 ? "" : "s"} ({result.filesSearched} searched){result.truncated ? " · results truncated" : ""}</p>}
      <div className="find-results">{groups.map(([path, hits]) => <details key={path} open>
        <summary>{path} <small>({hits.length})</small></summary>
        {hits.map((hit) => <button key={`${hit.line}:${hit.column}`} onClick={() => onOpen(hit.path, hit.line)}><span className="find-line">{hit.line}</span><code>{hit.text}</code></button>)}
      </details>)}</div>
    </div>
  </div></Modal>;
}
