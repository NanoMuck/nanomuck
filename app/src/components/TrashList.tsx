import { useCallback, useEffect, useId, useState } from "react";
import type { TrashedItem, TrashedItems } from "../types";
import { Button, Modal, type DisabledState } from "../ui";
import { When } from "./When";

/** What was moved to the project trash, also in earlier sessions, each with the way back. The list stays open: often more than one file is missed. */
export function TrashList({ read, onRestore, onClose }: { read: () => Promise<TrashedItems>; onRestore: (item: TrashedItem) => Promise<void>; onClose: () => void }) {
  const [list, setList] = useState<TrashedItems | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const id = useId();
  const words = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
  const look = useCallback(async () => { try { setList(await read()); setProblem(null); } catch (reason) { setProblem(words(reason)); } }, [read]);
  useEffect(() => { void look(); }, [look]);
  const blocked: DisabledState = busy ? { disabled: true, disabledReason: "Another file is on its way back" } : {};
  const restore = async (item: TrashedItem) => {
    setBusy(item.trashed);
    setRefused(({ [item.trashed]: _before, ...others }) => others);
    try { await onRestore(item); await look(); } catch (reason) { setRefused(now => ({ ...now, [item.trashed]: words(reason) })); } finally { setBusy(null); }
  };
  return <Modal open title="Project trash" size={640} onClose={onClose} secondary="Close">
    <div className="trash-list">
      {problem && <p role="alert" className="runtime-error">{problem}</p>}
      {!list ? !problem && <p role="status">Reading the trash.</p> : !list.items.length ? <p>Nothing is in the trash.</p> : <table className="ws-table">
        <thead><tr><th scope="col">File</th><th scope="col">Moved to the trash</th><th scope="col"><span className="ui-sr-only">Bring back</span></th></tr></thead>
        <tbody>{list.items.map((item, row) => <tr key={item.trashed}>
          <td><code id={`${id}-${row}`}>{item.original}{item.kind === "directory" ? "/" : ""}</code>{item.kind === "directory" && <small> {item.files === 1 ? "1 file" : `${item.files} files`}</small>}
            {refused[item.trashed] && <p role="alert" className="trash-refused">{refused[item.trashed]}</p>}</td>
          <td>{item.when ? <When value={item.when} /> : "unknown"}</td>
          <td><Button size={28} aria-describedby={`${id}-${row}`} {...blocked} onClick={() => void restore(item)}>Bring back</Button></td>
        </tr>)}</tbody></table>}
      {Boolean(list?.more) && <p>{list!.more} older ones are not in this list. They are in the folder <code>.wafersmith/trash</code> of the project.</p>}
    </div>
  </Modal>;
}
