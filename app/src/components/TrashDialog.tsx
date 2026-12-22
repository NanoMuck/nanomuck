import { useState } from "react";
import type { FileUse } from "../types";
import { Modal } from "../ui";
import { FileUseNote } from "./FileUseNote";

/**
 * In-app question before a file or folder moves to the project trash. Escape, the scrim, the close button and Cancel change nothing.
 * `uses`: the places of the project settings that name it, or null when that could not be read.
 */
export function TrashDialog({ path, uses = [], onConfirm, onClose }: { path: string; uses?: FileUse[] | null; onConfirm: (updateSettings: boolean) => void; onClose: () => void }) {
  const [settings, setSettings] = useState(true);
  const free = (uses ?? []).filter(use => !use.required), needed = (uses ?? []).filter(use => use.required);
  return <Modal open title="Move to trash" size={480} onClose={onClose} secondary="Cancel" primary={{ label: "Move to trash", onSelect: () => onConfirm(settings && free.length > 0), danger: true }}>
    <div className="project-settings">
    <p>Move {path} to the project trash? You can bring it back at any time.</p>
    <FileUseNote uses={uses} path={path} />
    {free.length > 0 && <label className="setting-enable"><input type="checkbox" checked={settings} onChange={event => setSettings(event.target.checked)} />Take it out of the project settings too</label>}
    {needed.length > 0 && <p className="file-uses-needed">{needed.length === 1 ? "One place" : `${needed.length} places`} in the project settings cannot stay empty and will still name it. Choose another file there before the next run.</p>}
    </div>
  </Modal>;
}
