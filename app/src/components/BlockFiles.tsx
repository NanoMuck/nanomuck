import { useEffect, useRef, useState } from "react";

/** What the service says: the files were made, or `files` are there with other content and wait for a yes. */
export interface BlockFilesAnswer { state: "made" | "exists"; files: string[]; message: string }

/** One press after a layout check that passed: the files that a chip needs to place this layout as a block. */
export function BlockFiles({ make }: { make: (overwrite: boolean) => Promise<BlockFilesAnswer> }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<BlockFilesAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState(false);
  const here = useRef(true), asked = useRef(false), start = useRef<HTMLButtonElement>(null), keep = useRef<HTMLButtonElement>(null);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  // The question takes the place of the button that was pressed, and gives it back: the focus goes along, first to the safe answer.
  const asks = answer?.state === "exists";
  useEffect(() => { if (asks) keep.current?.focus(); else if (asked.current) start.current?.focus(); asked.current = asks; }, [asks]);
  const go = async (overwrite: boolean) => {
    setBusy(true); setError(null); setKept(false);
    try { const next = await make(overwrite); if (here.current) setAnswer(next); }
    catch (reason) { if (here.current) { setAnswer(null); setError(reason instanceof Error ? reason.message : String(reason)); } }
    finally { if (here.current) setBusy(false); }
  };
  return <div className="ro-block-files" role="group" aria-label="Block files for a chip">
    <div className="ro-actions">
      {asks ? <><button type="button" disabled={busy} onClick={() => void go(true)}>Replace</button><button type="button" ref={keep} disabled={busy} onClick={() => { setAnswer(null); setKept(true); }}>Keep what is there</button></>
        : <button type="button" ref={start} disabled={busy} title="The files that a chip needs to place this layout as a block. They go into the folder layout of the project." onClick={() => void go(false)}>{busy ? "Making the block files…" : "Make block files (GDS, LEF, Verilog)"}</button>}
    </div>
    {/* The place is there before the answer, so that a screen reader says it. */}
    <p className="ro-muted" role="status">{answer?.message ?? (kept ? "Nothing was made or changed. The three files belong together, so they are made only all at once." : "")}</p>
    {error && <p role="alert">{error}</p>}
  </div>;
}
