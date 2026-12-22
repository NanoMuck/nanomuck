/**
 * The action "Open waveform at failure" of one run (docs/WAVEFORM_V2.md INT-02, S-FAIL step 1). It shows only for a failed
 * simulation with a trace whose failure the service can name; a service without the events route shows nothing.
 */
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import type { Job, JobArtifact } from "../../types";
import type { WaveFocusRequest } from "../model/types";
import { S } from "../ui/strings";
import { failureFocus, failureOf, failureTrace, type SimFailure } from "./failure";
import "../wave.css";                                   // the action is styled before any wave document has been opened

type OpenFailure = (job: Job, artifact: JobArtifact, focus: WaveFocusRequest) => void;
const SIMULATIONS: readonly string[] = ["simulation", "digital_verification"];
/** Choosing the action again is a new request (INT-02 applies each id once), so the viewer jumps back and says why again. */
let chosen = 0;
const again = (focus: WaveFocusRequest): WaveFocusRequest => ({ ...focus, id: `${focus.id}#${++chosen}` });

/**
 * The same destination for the next step's "Open failing check": a failed simulation's trace and the focus on its failure time,
 * or null when it has no trace or the service names no time (the caller then goes to the source line or the run's output).
 */
export async function failureAtTime(job: Job): Promise<{ artifact: JobArtifact; focus: WaveFocusRequest } | null> {
  const trace = job.status === "failed" && SIMULATIONS.includes(job.kind) ? failureTrace(job) : null;
  if (!trace) return null;
  const failure = await api.simEvents(job.id).then(failureOf).catch(() => null);
  return failure?.time ? { artifact: trace, focus: again(failureFocus(job.id, failure)) } : null;
}

/** The same action beside a finding of the Problems panel, which knows its run only by id: a failed simulation is read once. */
export function RunFailureAction({ run, onOpen }: { run: { id: string; kind: string; status: string } | undefined; onOpen: OpenFailure }) {
  const wanted = run?.status === "failed" && SIMULATIONS.includes(run.kind) ? run.id : null;
  const [job, setJob] = useState<Job | null>(null);
  useEffect(() => {
    if (wanted === null) return undefined;
    let live = true;
    void api.getJob(wanted).then((read) => { if (live) setJob(read); }).catch(() => undefined);
    return () => { live = false; };
  }, [wanted]);
  return wanted !== null && job?.id === wanted ? <FailureAction job={job} onOpen={onOpen} /> : null;
}

export function FailureAction({ job, onOpen }: { job: Job; onOpen: OpenFailure }) {
  const [found, setFound] = useState<{ id: string; failure: SimFailure } | null>(null);
  const trace = job.status === "failed" && SIMULATIONS.includes(job.kind) ? failureTrace(job) : null;
  const wanted = trace !== null;
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    void api.simEvents(job.id).then((body) => { const failure = failureOf(body); if (live && failure) setFound({ id: job.id, failure }); }).catch(() => undefined);
    return () => { live = false; };
  }, [job.id, wanted]);
  if (!trace || found?.id !== job.id) return null;
  return (
    <p className="review-failure">
      <button type="button" onClick={() => onOpen(job, trace, again(failureFocus(job.id, found.failure)))}>{S.failure.open}</button>
      {" "}<span>{found.failure.message}</span>
    </p>
  );
}
