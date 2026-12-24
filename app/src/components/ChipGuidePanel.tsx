import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { ChipGuide, ChipGuideStage, ProjectInfo } from "../types";
import { Modal } from "../ui";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const LABEL: Record<string, string> = { done: "done", todo: "to do", blocked: "blocked", not_applicable: "provided", ready: "your turn" };
const ACTION_LABEL: Record<string, string> = {
  "tools.tinytapeout": "Open Tiny Tapeout", "tools.waferspace": "Open wafer.space", "tools.chip": "Open Chip & pads", "tools.settings": "Project settings",
  "run.simulate": "Simulate", "run.primary": "Run", "run.build": "Build", "run.steps": "Inspect build", "tools.analog": "Open the SPICE run",
};

/** Guided chip project: what is required, what passed, what is missing, where to fix it. */
export function ChipGuidePanel({ project, onAction, onClose }: {
  project: ProjectInfo;
  /** `section`: the part of Project settings that the button opens. */ onAction: (action: string, section?: string) => void; onClose: () => void;
}) {
  const [guide, setGuide] = useState<ChipGuide | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setGuide(await api.chipGuide(project.descriptorPath)); setError(null); } catch (reason) { setError(message(reason)); }
  }, [project.descriptorPath]);
  useEffect(() => { void load(); }, [load]);
  const go = ({ action, section }: ChipGuideStage & { section?: string | null }) => { if (action && section) onAction(action, section); else if (action) onAction(action); };

  return <Modal open title="Chip project guide" size={640} onClose={onClose}><div className="project-settings chip-guide">
    <div className="dialog-bar"><small>From idea to bring-up. A stage is done only when a successful result exists for the current design files and settings.</small>
      <button onClick={() => void load()}>Refresh</button></div>
    {error && <div className="flow-error"><strong>Error</strong><span>{error}</span></div>}
    {guide && <ol className="guide-stages">{guide.stages.map((stage) => <li key={stage.number} className={`guide-${stage.status}${guide.next === stage.number ? " guide-next" : ""}`}>
      <span className="guide-status">{LABEL[stage.status] ?? stage.status}</span>
      <div><strong>{stage.number}. {stage.title}</strong><p>{stage.detail}</p>{stage.evidence && <small>Evidence: <code>{stage.evidence}</code></small>}</div>
      {stage.action && stage.status !== "not_applicable" && <button onClick={() => go(stage)}>{ACTION_LABEL[stage.action] ?? "Open"}</button>}
    </li>)}</ol>}
    {guide?.readyToSubmit && <p className="tt-ok">Ready to submit: every stage up to the submission package is backed by current results. Bring-up happens on real hardware and is not tracked here.</p>}
  </div></Modal>;
}
