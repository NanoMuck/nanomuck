import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { api } from "../api/client";
import { declaredFiles } from "../api/sharingClient";
import { getProjectLock, pinProject } from "../api/toolchainClient";
import { alwaysSent, canDoWithout, MOST_FILES, nameList, type SharedFile, type ShareList, type Sharing } from "../ide/sharing";
import { EARLIER_LOCK_FILES, LOCK_FILE, pinOffer, type RecoveryOption } from "../ide/toolchain";
import type { ProjectInfo } from "../types";
import { Answer } from "../ui";
import { useCopy } from "./CopyCommand";
import { FileLocation } from "./FileLocation";

const words = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

/** The share tab of the Design suite: which files go into the ZIP, what is left out, and the ZIP once it is made. */
export function SharePanel({ project, busy, sharing, keep, action, onImport }: {
  project: ProjectInfo; busy: boolean;
  /** The list, what is ticked, and the finished ZIP or why there is none. The Design suite holds them, so a look at another tab loses nothing. */
  sharing: Sharing; keep: Dispatch<SetStateAction<Sharing>>;
  /** Runs one step of the panel: saves the open file first. What goes wrong, there too, goes to `refused`; without it, it is shown at the end of the tab. */
  action: (work: () => Promise<void>, refused?: (why: string) => void) => Promise<void>;
  onImport: () => void;
}) {
  const { list, selected, made, refused = null } = sharing;
  const [read, setRead] = useState(false), [unread, setUnread] = useState(""), [rights, setRights] = useState(false), [wrote, setWrote] = useState(false);
  /** Shows a list of the service with the files the project needs ticked. `returned`: the tab was opened again, so a finished ZIP stays while the list is the same. What the person ticked or unticked in the list before stays. */
  const take = (next: ShareList, returned = false) => {
    setRights(false);
    keep(now => {
      const unticked = (now.list?.files ?? []).filter(file => file.state === "present" && !now.selected.includes(file.path)).map(file => file.path);
      const ticked = [...now.selected, ...next.files.map(file => file.path).filter(path => !unticked.includes(path))];
      return { list: next, made: returned && JSON.stringify(now.list) === JSON.stringify(next) ? now.made : null, refused: returned ? now.refused : null,
        selected: [...next.files, ...next.others].filter(file => file.state === "present" && ticked.includes(file.path)).map(file => file.path) };
    });
  };
  useEffect(() => {
    let live = true;
    declaredFiles(project.descriptorPath).then(next => { if (live) { take(next, true); setRead(true); } }, reason => { if (live) setUnread(words(reason)); });
    return () => { live = false; };
  }, [project.descriptorPath]);
  if (unread) return <p role="alert">The files of this project could not be listed: {unread}</p>;
  if (!list || !read) return <p role="status">Listing the files of this project…</p>;

  const choose = (paths: string[]) => { keep(now => ({ ...now, selected: paths, made: null })); setRights(false); };
  const row = (file: SharedFile) => <label key={file.path}>
    <input type="checkbox" disabled={busy || file.state !== "present" || alwaysSent(file)} checked={selected.includes(file.path)}
      onChange={() => choose(selected.includes(file.path) ? selected.filter(path => path !== file.path) : [...selected, file.path])} /> {file.path}
    {file.why && <small className="eng-muted"> {canDoWithout(file) ? file.why : `needed by this project · ${file.why}`}</small>}
    {file.state === "missing" && <small className="eng-needs"> · not found in the project folder</small>}
    {file.state === "not-shareable" && <small className="eng-needs"> · cannot be shared: {file.reason}</small>}
  </label>;
  const lacking = list.files.filter(file => !canDoWithout(file) && !selected.includes(file.path)).map(file => file.path);
  const left = list.others.filter(file => !selected.includes(file.path)).length;
  const recorded = list.files.find(file => file.path === LOCK_FILE || EARLIER_LOCK_FILES.includes(file.path))?.path;

  const create = () => {
    keep(now => ({ ...now, made: null, refused: null }));
    return action(zip, why => keep(now => ({ ...now, refused: why })));
  };
  const zip = async () => {
    // The project may have changed since the list was read: nothing is left out without a word.
    const now = await declaredFiles(project.descriptorPath);
    if (JSON.stringify(now) !== JSON.stringify(list)) {
      take(now);
      throw new Error("The project changed, so its files were listed again. Look at them once more, then create the ZIP.");
    }
    const result = await api.exportSuite(project.descriptorPath, selected, rights);
    keep(state => ({ ...state, made: { path: result.path, sha256: result.sha256 } }));
  };

  return <>
    <h3>Share this project</h3>
    <p>NanoMuck puts the ticked files into one ZIP, which another person opens with “Open a shared project (ZIP)…”. The files this project is known to need are ticked. Tool paths of this PC, AI keys, PDKs, earlier runs and imported measurements are never in the ZIP.</p>
    <div className="eng-cards" role="group" aria-label="Files this project needs">{list.files.map(row)}</div>
    <div className="eng-actions"><button disabled={busy} onClick={() => choose([...list.files, ...list.others].filter(file => file.state === "present").map(file => file.path))}>Select all project files</button></div>
    <details><summary>{left} other project {left === 1 ? "file is" : "files are"} not in the ZIP.</summary>
      <div className="eng-cards" role="group" aria-label="Other project files">{list.others.map(row)}</div></details>
    {!recorded && <RecordVersions project={project} busy={busy} action={action}
      onRecorded={async () => { take(await declaredFiles(project.descriptorPath)); setWrote(true); }} />}
    <Answer tone="done" text={wrote && recorded ? `Recorded in ${recorded}.` : null} />
    {recorded && !selected.includes(recorded) && <p className="eng-alert" role="note">The receiver will not see which tool versions this project uses.</p>}
    {lacking.length > 0 && <p className="eng-alert" role="note" style={{ overflowWrap: "anywhere" }}>The receiver may not be able to build without: {nameList(lacking)}.</p>}
    {selected.length > MOST_FILES && <p className="eng-alert" role="note">A ZIP holds at most {MOST_FILES} files, and {selected.length} are ticked. Untick some.</p>}
    <label><input type="checkbox" checked={rights} onChange={event => setRights(event.target.checked)} /> I reviewed this selection for secrets, missing dependencies and redistribution rights.</label>
    <div className="eng-actions"><button disabled={busy || !rights || !selected.length || selected.length > MOST_FILES} onClick={() => void create()}>Create the ZIP</button></div>
    <Answer tone="error" text={refused} />
    <Answer tone="done" className="eng-card" text={made?.path ?? null}>{made && <>
      <strong>The ZIP is ready.</strong>
      <div className="eng-actions"><span>ZIP file</span><FileLocation root={project.root} path={made.path} /></div><Copied label="SHA-256" value={made.sha256} />
      <p>Send the ZIP and its SHA-256 to the other person.</p>
    </>}</Answer>
    <h3>Open a project somebody sent you</h3>
    <div className="eng-actions"><button disabled={busy} onClick={onImport}>Open a shared project (ZIP)…</button></div>
    <p className="eng-muted">The other person needs NanoMuck, the Linux tools and the PDK of the project. The same NanoMuck version does not guarantee the same tool versions. The SHA-256 shows whether the ZIP arrived unchanged, not whether its code is harmless.</p>
  </>;
}

/** One value that the person sends on, with its Copy button. */
function Copied({ label, value }: { label: string; value: string }) {
  const { state, copy } = useCopy();
  return <div className="eng-actions"><span>{label}</span><code style={{ overflowWrap: "anywhere" }}>{value}</code>
    <button aria-label={`Copy the ${label}`} onClick={() => void copy(value)}>{state === "copied" ? "Copied" : state === "failed" ? "Not copied" : "Copy"}</button></div>;
}

/** A project without a lock: says so, and writes one only after a click, when the service says that it can. */
function RecordVersions({ project, busy, action, onRecorded }: { project: ProjectInfo; busy: boolean; action: (work: () => Promise<void>) => Promise<void>; onRecorded: () => Promise<void> }) {
  const [answer, setAnswer] = useState<{ offer: RecoveryOption | null; reason: string } | null>(null);
  useEffect(() => {
    const control = new AbortController();
    getProjectLock(project.descriptorPath, { signal: control.signal }).then(
      status => setAnswer({ offer: pinOffer(status), reason: status.options.find(option => option.kind === "pin")?.reason ?? status.summary }),
      problem => { if (!control.signal.aborted) setAnswer({ offer: null, reason: words(problem) }); });
    return () => control.abort();
  }, [project.descriptorPath]);
  const offer = answer?.offer;
  const record = (bundle: RecoveryOption) => action(async () => {
    await pinProject({ descriptorPath: project.descriptorPath, bundleId: bundle.bundleId ?? undefined, expectedLockSha256: "absent" });
    await onRecorded();
  });
  return <div className="eng-card" role="group" aria-label="Tool versions">
    <p>This project does not record its tool versions, so the other person cannot see which ones you used.</p>
    {offer ? <div className="eng-actions"><button disabled={busy} onClick={() => void record(offer)}>Record them now</button><small className="eng-muted">{offer.effect}</small></div>
      : <p className="eng-muted">{answer ? `They cannot be recorded now: ${answer.reason}` : "Checking the tools of this PC…"}</p>}
  </div>;
}
