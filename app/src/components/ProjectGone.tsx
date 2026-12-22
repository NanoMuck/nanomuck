import { Button } from "../ui";

/** The last two parts of the folder: enough to know it again, and no more of the PC than needed. */
export const shortFolder = (root: string) => root.split(/[\\/]/).filter(Boolean).slice(-2).join("\\");

/** The folder of the open project was moved, renamed or deleted outside. It locks nothing: a text that is not saved can still be copied. */
export function ProjectGone({ root, unsaved, onFind, onAgain, onClose }: { root: string; unsaved: boolean; onFind: () => void; onAgain: () => void; onClose: () => void }) {
  return <div role="alert" className="runtime-warning">
    <span><strong>This project’s folder is gone: {shortFolder(root)}.</strong> Was it moved, renamed or deleted?{unsaved && " Your text that is not saved is still in the editor: copy it before you close the project."}</span>
    <Button onClick={onFind}>Find project…</Button>
    <Button variant="ghost" onClick={onAgain}>Look again</Button>
    <Button variant="ghost" onClick={onClose}>Close project</Button>
  </div>;
}
