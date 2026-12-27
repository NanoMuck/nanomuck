import { useEffect, useRef, useState } from "react";
import { ago } from "../ide/readiness";
import { asksPermission, elapsed, lastLine, retries, retryWords, setupProgress, silence, type StepState, type Tries } from "../ide/setupSteps";
import type { RuntimeSetupState } from "../types";
import { Chip, type ChipStatus } from "../ui";
import "./setup-progress.css";

const STATE: Record<StepState, { status: ChipStatus; label: string }> = { done: { status: "passed", label: "Done" }, running: { status: "running", label: "Running" }, waiting: { status: "not-run", label: "Waiting" } };

/**
 * A setup that works: its steps in words, how many are done, how long it runs and when it last gave a sign. Never a percentage or a time that
 * is left: nobody knows them. The step itself is the headline of the setup window: one line for a screen reader, that says the end too.
 */
export function SetupProgress({ state, connected = true, endsWithNanoMuck = false }: { state: RuntimeSetupState; /** The service answers. */ connected?: boolean; /** The service, and setup with it, ends when NanoMuck is closed. */ endsWithNanoMuck?: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(timer); }, []);
  const last = lastLine(state.logs), seen = useRef<Tries | null>(null), tries = seen.current = retries(seen.current, state);
  const progress = setupProgress(state);
  if (!progress) return null;
  const { steps, done } = progress, count = `${done} of ${steps.length} steps done`;
  const running = elapsed(state.startedAt, now), quiet = connected ? silence(state, now) : null;
  return <div className="setup-progress">
    {asksPermission(state) && <p className="setup-permission" role="alert">Windows asks for your permission now: choose Yes in its window. If you do not see that window, look for it in the taskbar.</p>}
    <div className="setup-bar" role="progressbar" aria-label="Steps of the setup" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-valuetext={count}>{steps.map((step, index) => <i key={index} data-state={step.state} />)}</div>
    <small>{count}</small>
    <ol className="setup-steps" aria-label="Steps of the setup">{steps.map((step, index) => <li key={index} aria-current={step.state === "running" ? "step" : undefined}>
      <Chip {...STATE[step.state]} /><div><strong>{step.label}</strong>{step.state === "running" && !asksPermission(state) && <small>{progress.now}</small>}</div>
    </li>)}</ol>
    <p>{running ? `Running for ${running}. ` : ""}Last sign: {ago(state.updatedAt, now)}.</p>
    {!connected && <p className="setup-look">NanoMuck gets no answer from its background service now, so this can be old.</p>}
    {quiet === "quiet" && <p>{state.status === "verifying" ? "The first start of a tool can take some minutes." : "Big downloads can be quiet for many minutes."} Please wait.</p>}
    {quiet === "look" && <p className="setup-look">Nothing new came for a long time. See whether the download still goes on: open the Task Manager of Windows (Ctrl+Shift+Esc), then Performance, then Wi-Fi or Ethernet. If the network does nothing there, restart Windows, open NanoMuck again and choose Resume setup. What is already installed stays.</p>}
    <p>You can close this window: setup goes on, and NanoMuck tells you when it has ended. {endsWithNanoMuck ? "Keep NanoMuck open and the PC on and awake." : "Keep the PC on and awake. If you close NanoMuck too, setup goes on in the background, and the next start tells you how it ended."}</p>
    {/* Quiet after such a line: no try has failed since then. Then only the sentence above about quiet downloads is true. */}
    {!(tries && silence(state, now)) && <p>{!last ? "Nothing in the log yet." : tries ? retryWords(last, tries.last - tries.since) : `Last line of the log: ${last.slice(0, 200)}`}</p>}
  </div>;
}
