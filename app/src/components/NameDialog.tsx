import { useEffect, useRef, useState, type ReactNode } from "react";
import { windowsNameProblem } from "../ide/fileNames";
import { Modal } from "../ui";

/** In-app replacement for window.prompt, which desktop webviews may suppress. `note` stands below the field, `option` is a tick box that is answered with the name. */
export function NameDialog({ title, label, initial, confirmLabel, validate, note, option, onSubmit, onClose }: {
  title: string; label: string; initial: string; confirmLabel: string;
  validate?: (value: string) => string | null; note?: ReactNode; option?: { label: string; initial: boolean };
  onSubmit: (value: string, option: boolean) => Promise<void> | void; onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState(option?.initial ?? false);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    // The folder stays when one types: only the last name is selected, without its ending. A new file starts behind the folder.
    const from = initial.lastIndexOf("/") + 1, point = initial.lastIndexOf(".");
    input.current?.focus(); input.current?.setSelectionRange(from, point > from ? point : initial.length);
  }, []);
  const submit = async () => {
    const problem = validate?.(value.trim()) ?? (value.trim() ? null : "Enter a name.");
    if (problem) { setError(problem); return; }
    setBusy(true);
    try { await onSubmit(value.trim(), ticked); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  return <Modal open title={title} size={480} onClose={onClose} secondary="Cancel" primary={{ label: confirmLabel, onSelect: () => void submit(), busy }}>
    <form className="project-settings name-dialog" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label>{label}<input ref={input} aria-label={label} value={value} onChange={(event) => { setValue(event.target.value); setError(null); }} /></label>
      {note}
      {option && <label className="setting-enable"><input type="checkbox" checked={ticked} onChange={event => setTicked(event.target.checked)} />{option.label}</label>}
      {error && <p role="alert" className="runtime-error">{error}</p>}
    </form>
  </Modal>;
}

/** Project-relative path check mirrored from the daemon so mistakes are caught before a request. */
export function validateRelativePath(value: string): string | null {
  if (!value) return "Enter a name.";
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return "Use a path inside the project.";
  const parts = normalized.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return "Path segments cannot be empty, '.' or '..'.";
  if ([".wafersmith", ".siliconbench", ".git"].includes(parts[0])) return "NanoMuck internal folders cannot be changed.";
  for (const part of parts) { const problem = windowsNameProblem(part); if (problem) return problem; }
  return null;
}
