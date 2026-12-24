import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { fileChanged } from "../api/requestError";
import { formatWhen, whenTitle } from "../ide/dates";
import { putGoodSettings, wrongLine, type DamagedProject } from "../ide/projectRepair";
import { Button, Modal } from "../ui";
import "./project-repair.css";

/** A project whose file does not open: the text with the wrong line marked, and the last good settings when there are some.
 * `onOpen` opens the project again, with a message to show then. */
export function ProjectRepairDialog({ damaged, onOpen, onForget, onClose }: { damaged: DamagedProject; onOpen: (said?: string) => void; onForget?: () => void; onClose: () => void }) {
  const { file, folder, good } = damaged, name = file.replace(/\.[^.]+$/, "");
  const [text, setText] = useState(damaged.text ?? "");
  const [busy, setBusy] = useState<"text" | "good" | null>(null);
  const [refused, setRefused] = useState<{ message: string; changed: boolean } | null>(null);
  const [wrong, setWrong] = useState(() => wrongLine(damaged.reason, damaged.text ?? ""));
  const area = useRef<HTMLTextAreaElement>(null), numbers = useRef<HTMLDivElement>(null);
  const lines = text.split("\n");
  /** The cursor at the end of the wrong line, and that line in sight. */
  useLayoutEffect(() => {
    const field = area.current;
    if (!field || wrong === null || wrong > lines.length) return;
    const end = lines.slice(0, wrong).join("\n").length;
    field.focus(); field.setSelectionRange(end, end);
    field.scrollTop = Math.max(0, (wrong - 5) * field.scrollHeight / lines.length);
  }, [wrong, refused]);
  const act = async (what: "text" | "good", work: () => Promise<string | undefined>) => {
    if (busy) return;
    setBusy(what); setRefused(null);
    try { onOpen(await work()); } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason), changed = fileChanged(reason);
      setRefused({ changed, message: changed ? "Another program changed the file after it was read here. Nothing was written. Read it again shows the newer text in place of yours." : message });
      if (what === "text" && !changed) setWrong(wrongLine(message, text));
    } finally { setBusy(null); }
  };
  const when = good && formatWhen(good.savedAt);
  const useGood = good && { label: "Use good settings", busy: busy === "good", onSelect: () => void act("good", async () => {
    const kept = await putGoodSettings(damaged, api);
    return `${name} has its settings${when ? ` of ${when}` : ""} again.${kept ? ` The damaged file is in the project folder as ${kept}.` : ""}`;
  }) };
  return <Modal open title={`${name} did not open`} size={640} testId="project-repair" onClose={onClose} secondary="Cancel" dirty={damaged.text !== null && text !== damaged.text}
    message={refused && { tone: "error", text: refused.message }}
    alternate={refused?.changed ? { label: "Read it again", onSelect: () => onOpen() } : damaged.text !== null && useGood ? useGood : undefined}
    primary={damaged.text !== null ? { label: "Save and open", busy: busy === "text", onSelect: () => void act("text", async () => { await api.writeFile(folder, file, text, damaged.text!); return undefined; }) } : useGood!}>
    <div className="project-repair">
      <p>{damaged.reason}</p>
      {damaged.text !== null && <>
        <p id="project-repair-how">Correct the text here. It is checked before it is written.</p>
        <div className="project-repair-text">
          <div ref={numbers} aria-hidden="true">{lines.map((_, index) => <span key={index} className={index + 1 === wrong ? "wrong" : undefined}>{index + 1}</span>)}</div>
          <textarea ref={area} aria-label={`Text of ${file}`} aria-describedby="project-repair-how" spellCheck={false} wrap="off" rows={12} value={text} onChange={event => setText(event.target.value)}
            onScroll={event => { if (numbers.current) numbers.current.scrollTop = event.currentTarget.scrollTop; }} />
        </div>
      </>}
      {good && <p>There is a copy of the last good settings{when && <> of <time dateTime={good.savedAt} title={whenTitle(good.savedAt)}>{when}</time></>}. <strong>Use good settings</strong> puts them back. The damaged file stays in the project folder under another name.</p>}
      {onForget && <div><Button variant="ghost" onClick={onForget}>Remove from list</Button></div>}
    </div>
  </Modal>;
}
