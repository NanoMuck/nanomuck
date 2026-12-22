import { useState } from "react";
import type { Job, RunFindings } from "../types";
import { reviewCsv, reviewExport } from "../ide/runReviewExport";
import { Explain } from "./Prose";

export function RunReviewExport({ job, review }: { job: Job; review: RunFindings }) {
  const [redact, setRedact] = useState(true);
  const [error, setError] = useState("");
  const download = (format: "json" | "csv") => {
    try {
      const content = format === "csv" ? reviewCsv(job, review, { redact }) : JSON.stringify(reviewExport(job, review, { redact }), null, 2);
      const url = URL.createObjectURL(new Blob([content], { type: format === "csv" ? "text/csv;charset=utf-8" : "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `run-review-${job.id.replace(/[^A-Za-z0-9_-]/g, "_")}.${format}`;
      document.body.append(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError("");
    } catch (reason) { setError(String(reason)); }
  };
  return <div className="review-export" role="group" aria-label="Export recorded findings">
    <div className="review-export-row"><button type="button" onClick={() => download("json")}>Export findings JSON</button>
      <button type="button" onClick={() => download("csv")}>Export findings CSV</button></div>
    <label className="review-export-redact"><input type="checkbox" checked={redact} onChange={event => setRedact(event.target.checked)} /> Redact common paths/tokens</label>
    <><p>Exports every indexed finding, not just the filtered rows. <Explain label="About the export" docs="runReview">Scan limits remain included. Redaction is best effort, not a privacy guarantee.</Explain></p><p>Review the content before sharing it.</p></>
    {error && <p role="alert">{error}</p>}
  </div>;
}
