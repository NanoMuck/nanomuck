/**
 * Loads the chosen overlay runs through the same engine as the main file (one session per file, off the main thread), joins an
 * AC run's phase file, evaluates the computed traces on each run's own samples and releases a run that is no longer chosen.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { joinPhase } from "../../../model/analog";
import type { AnalogModel, ViewExpr, WaveModel } from "../../../model/types";
import { openWave } from "../../../worker/engine";
import { S, fill } from "../../strings";
import { formatBytes } from "../../WaveDocument";
import { withComputed } from "../expr/computed";
import { PlotData } from "../plot";
import { candidateKey, refusal, runLabel, spelled, type OverlayCandidate, type ShownRun } from "./runs";

type Session = ReturnType<typeof openWave>;
/** `failed` says why the run is not drawn; empty while it loads and once it has. */
interface Load { sessions: Session[]; model: AnalogModel | null; failed: string }

/**
 * The session's model. Rejects with the reason to show when the load fails, and when a limit pauses it: done() would then
 * never answer, and an overlaid run has no page of its own to offer a choice on.
 */
function settled(session: Session): Promise<WaveModel> {
  return new Promise((resolve, reject: (why: string) => void) => {
    session.subscribe((event) => {
      if (event.type !== "limit") return;
      reject(event.reason === "model-budget"
        ? fill(S.overlay.noRoom, { needed: formatBytes(event.projected), free: formatBytes(event.budget) }) : S.overlay.overLimit);
    });
    session.done().then(resolve, () => reject(S.overlay.unreadable));
  });
}

export interface RunEntry {
  key: string;
  label: string;
  name: string;
  visible: boolean;
  status: "loading" | "ready" | "refused" | "failed";
  /** Why a run is not drawn. */
  why: string;
  model: AnalogModel | null;
  /** Shown traces of the main run that this run does not have. */
  missing: string[];
  /** It has none of several shown traces. */
  none: boolean;
  /** Its own traces that the main run does not have. */
  only: string[];
}

export function useRuns(
  chosen: readonly { key: string; visible: boolean }[], candidates: readonly OverlayCandidate[], env: Parameters<typeof openWave>[2],
  main: AnalogModel | null, exprs: readonly ViewExpr[], shown: readonly string[],
): { entries: RunEntry[]; shownRuns: ShownRun[] } {
  const loads = useRef(new Map<string, Load>());
  const [version, setVersion] = useState(0);
  const keys = chosen.map((run) => run.key).join("\n");
  const offered = candidates.map(candidateKey).join("\n");

  useEffect(() => {
    const wanted = new Set(chosen.map((run) => run.key));
    for (const [key, load] of loads.current) if (!wanted.has(key)) { load.sessions.forEach((s) => s.dispose()); loads.current.delete(key); }
    for (const key of wanted) {
      const candidate = candidates.find((c) => candidateKey(c) === key);
      if (!candidate || loads.current.has(key)) continue;
      const sessions = [openWave(candidate.src, undefined, env), ...(candidate.phase ? [openWave(candidate.phase, undefined, env)] : [])];
      const load: Load = { sessions, model: null, failed: "" };
      loads.current.set(key, load);
      const done = () => { if (loads.current.get(key) === load) setVersion((n) => n + 1); };
      Promise.all(sessions.map(settled)).then(([file, phase]) => {
        if (!file || file.kind !== "analog") load.failed = S.overlay.unreadable;
        else load.model = phase && phase.kind === "analog" && file.analysis === "ac" ? joinPhase(file, phase).model : file;
        done();
      }, (why: string) => {
        load.failed = why;
        // A paused parse keeps its worker and its share of the memory budget until it is ended; so does its companion's.
        sessions.forEach((s) => s.dispose());
        done();
      });
    }
    setVersion((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a run is identified by its key; a saved one may be offered later
  }, [keys, offered, env]);

  useEffect(() => {
    const map = loads.current;
    return () => { for (const load of map.values()) load.sessions.forEach((s) => s.dispose()); map.clear(); };
  }, []);

  const shownNames = shown.join("\n");
  const entries = useMemo<RunEntry[]>(() => chosen.flatMap((run): RunEntry[] => {
    const candidate = candidates.find((c) => candidateKey(c) === run.key);
    if (!candidate) return [];
    const base = { key: run.key, label: runLabel(candidate), name: candidate.src.name, visible: run.visible, model: null, missing: [] as string[], none: false, only: [] as string[] };
    const load = loads.current.get(run.key);
    if (load?.failed) return [{ ...base, status: "failed", why: load.failed }];
    if (!load?.model || !main) return [{ ...base, status: "loading", why: "" }];
    const why = refusal(main, load.model);
    if (why !== null) return [{ ...base, status: "refused", why }];
    const file = spelled(load.model, main), model = withComputed(file, exprs).model;
    const names = new Set(model.traces.map((t) => t.name)), known = new Set(main.traces.map((t) => t.name));
    const missing = shown.filter((name) => !names.has(name));
    // The phase files of the two runs arrive one after the other: a phase is not told apart by it.
    const only = file.traces.filter((t) => t.role !== "phase" && !known.has(t.name)).map((t) => t.name);
    return [{ ...base, status: "ready", why: "", model, missing, none: shown.length > 1 && missing.length === shown.length, only }];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` stands for the loads
  }), [chosen, candidates, main, exprs, shownNames, version]);

  const plotted = useRef(new WeakMap<AnalogModel, PlotData>());
  const shownRuns = useMemo<ShownRun[]>(() => entries.flatMap((entry, i): ShownRun[] => {
    if (!entry.visible || entry.status !== "ready" || !entry.model) return [];
    let data = plotted.current.get(entry.model);
    if (!data) plotted.current.set(entry.model, (data = new PlotData(entry.model)));
    return [{ key: entry.key, label: entry.label, name: entry.name, data, index: i + 1 }];
  }), [entries]);

  return { entries, shownRuns };
}
