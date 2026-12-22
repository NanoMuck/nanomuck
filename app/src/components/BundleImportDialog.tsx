import { useEffect, useState } from "react";
import type { OpenDialogOptions } from "@tauri-apps/plugin-dialog";
import { api } from "../api/client";
import { declaredFiles, defaultFolder } from "../api/sharingClient";
import { inDesktopApp, projectFilePath } from "../ide/desktop";
import { loadPreferences } from "../ide/preferences";
import { projectNameProblem } from "../ide/projectName";
import { cleanPath, folderNameFor, nameList, type SharedFile } from "../ide/sharing";
import type { ProjectInfo } from "../types";
import "./engineering-panels.css";
import { Modal } from "../ui";

const words = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

/** The one screen that opens a shared ZIP: it unpacks it into a new folder and opens the project there. */
export function BundleImportDialog({ toolsMissing, beforeImport, startImport, onClose }: {
  /** The window already knows that the Linux tools are not set up. */
  toolsMissing: boolean;
  /** Asks what has to be asked before the open project is left. False: nothing is imported, and the dialog stays. */
  beforeImport: () => Promise<boolean>;
  /** Called when the import is asked for, before anything is waited for; the function it returns opens what was imported. */
  startImport: () => (project: ProjectInfo) => Promise<void>;
  onClose: () => void;
}) {
  const [archive, setArchive] = useState(""), [parent, setParent] = useState(() => loadPreferences().projectsFolder);
  /** The folder name the person typed; until then it follows the ZIP's name. */
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState("");
  const name = (typed ?? folderNameFor(archive)).trim();
  // The projects folder of the IDE settings, as for a new project; without one the service suggests a folder.
  useEffect(() => { if (!parent) void defaultFolder().then(folder => setParent(now => now || folder.path), () => undefined); }, []);

  const browse = async (options: OpenDialogOptions, take: (path: string) => void) => {
    setError("");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const chosen = await open({ ...options, multiple: false });
      if (typeof chosen === "string") take(chosen);
    } catch (reason) { setError(words(reason)); }
  };
  const submit = async () => {
    setBusy(true); setError("");
    const open = startImport();
    const folder = projectFilePath(cleanPath(parent), name);
    try {
      if (!await beforeImport()) return;
      const project = await api.importSuite(cleanPath(archive), folder);
      try { await open(project); }
      catch (reason) { setDone(`The project was imported to ${folder}, but it is not open yet. ${words(reason)}`); return; }
      let needed: SharedFile[];
      try { needed = (await declaredFiles(project.descriptorPath)).files; }
      catch (reason) { setDone(`The project is open. Whether files are missing from it could not be checked. ${words(reason)}`); return; }
      const names = (state: SharedFile["state"]) => nameList(needed.filter(file => file.state === state).map(file => file.path));
      const missing = names("missing"), barred = names("not-shareable");
      if (missing || barred) setDone([missing && `This project names files that are not in the ZIP: ${missing}. Ask the sender to share it again with these files.`,
        barred && `This project names files that a shared ZIP cannot hold: ${barred}. Ask the sender to rename or move them, then to share it again.`].filter(Boolean).join(" "));
      else onClose();
    } catch (reason) { setError(words(reason)); }
    finally { setBusy(false); }
  };

  const title = "Open a shared project (ZIP)";
  if (done) return <Modal open title={title} size={640} onClose={onClose} primary={{ label: "Close", onSelect: onClose }}>
    <p role="alert" style={{ overflowWrap: "anywhere" }}>{done}</p></Modal>;
  const problem = !cleanPath(archive) ? "Choose the ZIP file you received" : !name ? "Enter a name for the new folder" : projectNameProblem(name) ?? (cleanPath(parent) ? undefined : "Choose the folder to put it in");
  const enter = () => { if (busy) return; if (problem) setError(problem); else void submit(); };
  const field = (label: string, value: string, change: (value: string) => void, options?: OpenDialogOptions, focus = false) =>
    <div className="eng-search"><label className="eng-field">{label}<input autoFocus={focus} readOnly={busy} value={value} onChange={event => { change(event.target.value); setError(""); }}
      onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); enter(); } }} /></label>
      {options && inDesktopApp() && <button disabled={busy} aria-label={`Browse: ${label}`} onClick={() => void browse(options, change)}>Browse</button>}</div>;
  return <Modal open title={title} size={640} onClose={onClose} blockedReason={busy ? "Opening the ZIP" : undefined} message={error ? { tone: "error", text: error } : null}
    primary={{ label: "Import and open", busy, disabledReason: problem, onSelect: () => void submit() }}><div className="eng-panel"><div className="eng-body">
    <p>The project in the ZIP goes into a new folder; no other project is changed. Importing runs nothing. The first run asks you, because it executes the project's own code.</p>
    {toolsMissing && <p className="eng-alert" role="note">You can look at the files now. To run it, set up the Linux tools first (Runtime Setup).</p>}
    {field("ZIP file", archive, setArchive, { title: "Choose the ZIP file you received", filters: [{ name: "Shared project", extensions: ["zip"] }] }, true)}
    {field("Name of the new folder", typed ?? name, setTyped)}
    {name !== "" && projectNameProblem(name) && <p className="eng-needs">{projectNameProblem(name)}</p>}
    {field("Put it in this folder", parent, setParent, { title: "Choose the folder to put the project in", directory: true })}
    {busy && <p role="status">Checking the ZIP and opening the project…</p>}
    <p className="eng-muted">NanoMuck checks that every file in the ZIP is as it was shared. It does not check the code for harm: open a ZIP only from somebody you trust.</p>
  </div></div></Modal>;
}
