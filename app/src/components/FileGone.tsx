import "./file-gone.css";

/** Above the text of an open file that is no longer in the project folder. */
export function FileGone({ path, busy, onSave, onClose }: { path: string; busy?: boolean; onSave: () => void; onClose: () => void }) {
  return <div className="file-gone" role="alert">
    <span><bdi>{path}</bdi> was deleted or moved outside NanoMuck. The text here is all that is left of it in this project.</span>
    <button type="button" disabled={busy} onClick={onSave}>Save it again</button>
    <button type="button" disabled={busy} onClick={onClose}>Close it</button>
  </div>;
}
