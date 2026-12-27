import { useState } from "react";
import type { Health, RuntimeSetupState } from "../types";
import type { ReadinessReport } from "../ide/readiness";
import { runtimeItem } from "../ide/runtimeStatus";
import "./status-runtime.css";

/**
 * The runtime item of the status bar ("Runtime ready"): the one place that says whether the tools are ready. It opens the
 * view that the caller names in `opens`. The state is the text; the dot only repeats it, so it never carries the meaning by colour alone.
 */
export function RuntimeStatusItem({ connection, health, report, error, busyRuns = 0, setup, opens = "Setup and health", onOpen, onRetry }: {
  connection: string;
  health: Health | null;
  report: ReadinessReport | null;
  error: string | null;
  busyRuns?: number;
  setup?: RuntimeSetupState | null;
  opens?: string;
  onOpen: () => void;
  onRetry: () => void;
}) {
  // The status bar lives as long as the window: once the service has answered, a later silence is not its first start.
  const [answered, setAnswered] = useState(false);
  if (connection === "connected" && !answered) setAnswered(true);
  const item = runtimeItem({ connection, health, report, error, answered, busyRuns, setup });
  return (
    <>
      <button type="button" className="status-runtime" data-testid="runtime-status" data-connection={connection} data-tone={item.tone} title={`${item.title} Opens ${opens}.`} onClick={onOpen}>
        <span className="status-runtime-dot" aria-hidden="true" /><span className="status-runtime-label">{item.label}</span>
      </button>
      {item.note && <span className="status-runtime-note">{item.note}</span>}
      {connection === "offline" && <button type="button" className="status-retry" title="Try to reach the NanoMuck service again" onClick={onRetry}>Retry</button>}
    </>
  );
}
