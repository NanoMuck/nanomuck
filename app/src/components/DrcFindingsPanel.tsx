import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { DrcFinding, Job, ProjectInfo } from "../types";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

const VERDICT = { failed: "Fault.", review: "Not proven.", explained: "Not a fault." };
const sentence = (reason?: string | null) => reason ? `${reason[0].toUpperCase()}${reason.slice(1)}.` : "";

type Answer = Awaited<ReturnType<typeof api.drcFindings>>;

/** Every located rule finding of a run; each one opens the layout in KLayout, zoomed to it. */
export function DrcFindingsList({ descriptorPath, job, onOpen }: { descriptorPath: string; job: string; onOpen: (gds: string, finding: DrcFinding) => void }) {
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rule, setRule] = useState("all");
  useEffect(() => {
    api.drcFindings(descriptorPath, job).then(setData).catch((reason) => setError(message(reason)));
  }, [descriptorPath, job]);
  const rules = useMemo(() => {
    const counts = new Map<string, number>();
    for (const finding of data?.findings ?? []) counts.set(`${finding.tool} ${finding.rule}`, (counts.get(`${finding.tool} ${finding.rule}`) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [data]);
  const shown = (data?.findings ?? []).filter((finding) => rule === "all" || `${finding.tool} ${finding.rule}` === rule);

  return <>
    <div className="dialog-bar"><strong>Run {job}</strong>
      <small>Each finding opens the layout in KLayout, zoomed to its place, with the list of all findings beside it.</small></div>
    {error && <div className="flow-error"><strong>Error</strong><span>{error}</span></div>}
    {data && !data.findings.length && <p className="tt-ok">No rule finding of this run has a place in the layout.</p>}
    {Boolean(data?.leftOut) && <p>{data!.leftOut} more {data!.leftOut === 1 ? "has" : "have"} no place in the layout. The log of the check names {data!.leftOut === 1 ? "it" : "them"}.</p>}
    {data && data.findings.length > 0 && <>
      <Help id="drc.rule" row><label>Rule <select value={rule} onChange={(event) => setRule(event.target.value)}>
        <option value="all">All ({data.findings.length}{data.truncated ? "+" : ""})</option>
        {rules.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
      </select></label></Help>
      <ul className="drc-list">{shown.slice(0, 200).map((finding, index) => <li key={`${finding.tool}-${index}`}>
        <span><b>{finding.tool} {finding.rule}</b>{finding.cell && <> in {finding.cell}</>}
          {finding.verdict && <small className={`drc-verdict drc-${finding.verdict}`}><b>{VERDICT[finding.verdict]}</b> {sentence(finding.reason)}
            {(finding.shapes?.length ? finding.shapes : finding.pads ?? []).length > 0 && <> {finding.layer ? `On ${finding.layer}: ` : "Cells: "}{(finding.shapes?.length ? finding.shapes : finding.pads ?? []).join("; ")}.</>}</small>}</span>
        <code>({finding.box[0].toFixed(3)}, {finding.box[1].toFixed(3)}) – ({finding.box[2].toFixed(3)}, {finding.box[3].toFixed(3)}) µm</code>
        <button disabled={!data.gds} onClick={() => data.gds && onOpen(data.gds, finding)}>Open in KLayout</button>
      </li>)}</ul>
    </>}
  </>;
}

export function DrcFindingsPanel({ project, job, onOpen, onClose }: {
  project: ProjectInfo; job: Job;
  onOpen: (gds: string, finding: DrcFinding) => void; onClose: () => void;
}) {
  return <Modal open title="Rule findings" size={880} onClose={onClose}><div className="project-settings drc-findings">
    <DrcFindingsList descriptorPath={project.descriptorPath} job={job.id} onOpen={onOpen} />
  </div></Modal>;
}
