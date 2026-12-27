import "./file-gone.css";

/** Above the text of an open file that is no longer in the project folder. */
export function FileGone({ path, now, inTrash, busy, onGo, onSave, onClose }: { path: string; /** A new file with the same text: the name it has now. */ now?: string; /** This window moved it to the project trash. */ inTrash?: boolean; busy?: boolean; onGo?: () => void; onSave: () => void; onClose: () => void }) {
  return <div className="file-gone" role="alert">
    <span><bdi>{path}</bdi> {now ? <>is called <bdi>{now}</bdi> now: the project has a file with the same text.</> : inTrash ? "is in the project trash. What you typed here since is not saved." : "was deleted or moved outside NanoMuck. The text here is all that is left of it in this project."}</span>
    {now && <button type="button" disabled={busy} onClick={onGo}>Go on in {now}</button>}
    <button type="button" disabled={busy} onClick={onSave}>{now ? `Save it again as ${path}` : "Save it again"}</button>
    <button type="button" disabled={busy} onClick={onClose}>Close it</button>
  </div>;
}
