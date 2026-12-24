import { FilePlus2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { NEW_FILE_GROUPS, NEW_FILE_TYPES, folderFor, isListed, kindOfFile, moduleNameProblem, newFilePath, newFileText, newTop, readText, rowState, type AddedFile, type PickedRow } from "../ide/addFiles";
import { withoutStarterSize } from "../ide/projectStarter";
import type { ProjectInfo } from "../types";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";
import { validateRelativePath } from "./NameDialog";
import "./add-files.css";

/** The plus button of the Explorer: a new file of a chosen kind, or files that are already on this computer. */
export function AddFilesDialog({ descriptor, taken, onAdd, onClose, asItIs = false }: {
  descriptor: ProjectInfo["descriptor"]; /** Paths that the project has already. */ taken: string[];
  /** Makes the files; `list` also writes them into the project settings; `left` is how many chosen files stay out. Answers with a reason for each file that could not be made. */
  onAdd: (files: AddedFile[], list: boolean, left: number) => Promise<{ path: string; error?: string }[]>; onClose: () => void;
  /** `onAdd` also takes files that are no text (`data`): layouts, pictures, large tables. */ asItIs?: boolean;
}) {
  const [chosen, setChosen] = useState("rtl"), [typed, setTyped] = useState(""), [list, setList] = useState(true);
  const [picked, setPicked] = useState<PickedRow[]>([]), [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const type = NEW_FILE_TYPES.find(item => item.id === chosen)!;
  const path = newFilePath(type, typed, folderFor(type.kind, descriptor));
  const rows = picked.map(row => ({ row, ...rowState(row, picked, taken, validateRelativePath) }));
  const files: AddedFile[] = picked.length ? rows.filter(item => item.goes).map(({ row }) => ({ path: row.path, kind: row.kind, text: row.text, data: row.data, replace: row.replace })) : path ? [{ path, kind: type.kind, text: newFileText(type.kind, path, descriptor) }] : [];
  const listed = files.some(file => isListed(file.kind, descriptor)) || (!files.length && isListed(type.kind, descriptor));
  // Another module for the top of the design is a question here, also when the files answer it: nobody saw that the example was still the one that was built.
  const going = files.map(file => file.path).join("\n"), brought = useMemo(() => newTop(descriptor, files), [descriptor, picked, going]);
  const found = list && listed ? brought : null, [said, setSaid] = useState<{ top: string; yes: boolean } | null>(null);
  const takes = found !== null && (said?.top === found.top ? said.yes : found.because !== "unknown");
  const pick = async (chosenFiles: File[]) => {
    const read = await Promise.all(chosenFiles.map(async (file): Promise<PickedRow> => {
      const kind = kindOfFile(file.name), folder = folderFor(kind, descriptor), result = await readText(file, asItIs);
      return { name: file.name, path: folder ? `${folder}/${file.name}` : file.name, kind, ..."problem" in result ? { text: "", why: result.problem } : "data" in result ? { text: "", data: file } : result };
    }));
    setProblems([]);
    setPicked(before => [...before.filter(row => !read.some(other => other.name === row.name)), ...read]); // chosen again: the newer text counts
  };
  const change = (name: string, next: Partial<PickedRow>) => { setProblems([]); setPicked(before => before.map(row => row.name === name ? { ...row, ...next } : row)); };
  const add = async () => {
    const wrong = picked.length ? [] : !files.length ? ["Type a name for the file, or choose files from this computer."]
      : files.flatMap(file => { const reason = validateRelativePath(file.path) ?? moduleNameProblem(file.kind, file.path) ?? (taken.some(item => item.toLowerCase() === file.path.toLowerCase()) ? "The project has this file already." : null); return reason ? [`${file.path}: ${reason}`] : []; });
    if (wrong.length) { setProblems(wrong); return; }
    setBusy(true); setProblems([]);
    try {
      const failed = (await onAdd(found ? files.map(file => ({ ...file, top: takes })) : files, list && listed, picked.length ? picked.length - files.length : 0)).filter(item => item.error);
      if (!failed.length) { onClose(); return; }
      setProblems(failed.map(item => `${item.path}: ${item.error}`));
      setPicked(before => before.filter(row => !files.some(file => file.path === row.path) || failed.some(item => item.path === row.path)));
    }
    catch (reason) { setProblems([reason instanceof Error ? reason.message : String(reason)]); }
    finally { setBusy(false); }
  };
  return <Modal open title="Add files" size={640} onClose={onClose} dirty={Boolean(typed || picked.length)} secondary="Cancel" blockedReason={busy && files.some(file => file.data) ? "Wait until the files are in the project" : undefined}
    discardQuestion={picked.length ? `Close without adding ${picked.length === 1 ? "the file" : `the ${picked.length} files`}?` : undefined}
    primary={{ label: picked.length && !files.length ? "Nothing to add" : files.length > 1 ? `Add ${files.length} files` : "Add file", onSelect: () => void add(), busy, disabledReason: picked.length > 0 && !files.length ? "No file of the list can be added as it stands. The list says why." : undefined }}>
    <form className="project-settings add-files" onSubmit={event => { event.preventDefault(); void add(); }}>
      <div className="add-files-pick"><span>Make a new file below, or bring files you already have.</span>
        <button type="button" onClick={() => input.current?.click()}><FilePlus2 size={14} aria-hidden="true" /> Choose files from this PC…</button>
        <input ref={input} type="file" multiple hidden aria-label="Files from this PC" onChange={event => { const all = [...event.target.files ?? []]; event.target.value = ""; if (all.length) void pick(all); }} /></div>
      {picked.length > 0 ? <div className="add-files-picked"><strong>These files are copied into the project</strong>
        <ul>{rows.map(({ row, state, words }) => <li key={row.name} data-state={state}>
          {row.why ? <span role="alert">{words}</span> : <input aria-label={`Place of ${row.name} in the project`} value={row.path} spellCheck={false} onChange={event => change(row.name, { path: event.target.value.replaceAll("\\", "/") })} />}
          <button type="button" aria-label={`Remove ${row.name} from the list`} onClick={() => { setProblems([]); setPicked(before => before.filter(other => other !== row)); }}>Remove</button>
          {!row.why && words && <p className="add-files-words" role={state === "wrong" ? "alert" : undefined}>{words}</p>}
          {state === "exists" && <span className="add-files-choice" role="radiogroup" aria-label={`What to do with ${row.name}`}>{[["Leave it out", false], ["Replace the file", true]].map(([label, replace]) =>
            <label key={String(label)}><input type="radio" name={`have-${row.name}`} checked={Boolean(row.replace) === replace} onChange={() => change(row.name, { replace: Boolean(replace) })} />{label}</label>)}</span>}
          {row.encoding && (state === "encoding" || row.replace) && <label className="add-files-choice"><input type="checkbox" checked={Boolean(row.agreed)} onChange={event => change(row.name, { agreed: event.target.checked })} />Add it as UTF-8</label>}
        </li>)}</ul>
        <button type="button" onClick={() => { setProblems([]); setPicked([]); }}>Make a new file instead</button></div>
      : <>
        <div className="add-files-types" role="radiogroup" aria-label="Kind of file">{NEW_FILE_GROUPS.map(group => <section key={group.title}><h3>{group.title}</h3>
          {group.types.map(item => <Help key={item.id} name={item.label} text={item.help} fill>
            <label className="add-files-type" data-selected={item.id === chosen}><input type="radio" name="new-file-kind" checked={item.id === chosen} onChange={() => { setChosen(item.id); setProblems([]); }} />
              <span>{item.label}</span><code>{item.ending || "any"}</code></label></Help>)}</section>)}</div>
        <Help id="add.path"><label>File name<input autoFocus aria-label="File name" value={typed} placeholder={chosen === "testbench" ? "my_block_tb" : chosen === "other" ? "data/table.hex" : "my_block"} spellCheck={false} onChange={event => { setTyped(event.target.value); setProblems([]); }} /></label></Help>
        <p className="add-files-place" role="status">{path ? <>Makes <code>{path}</code></> : "Type a name; the ending and the folder are added for you."}</p>
      </>}
      {listed && <Help id="add.list" row><label className="setting-enable"><input type="checkbox" checked={list} onChange={event => setList(event.target.checked)} />Use it in the project (simulation and build)</label></Help>}
      {found && <div className="add-files-top"><Help id="add.top" row><label className="setting-enable"><input type="checkbox" checked={takes} onChange={event => setSaid({ top: found.top, yes: event.target.checked })} />Start the design with {found.top}</label></Help>
        <p>{found.because === "holds" ? `${found.top} has ${descriptor.design!.top} inside.` : found.because === "tested" ? `The test ${found.test} is for ${found.top}.` : `Tick this if ${found.top} is your whole design.`} Now the design starts with {descriptor.design!.top}, and only that is checked and built.{takes && found.test && descriptor.simulation && ` The simulation then starts with ${found.test}.`}{takes && withoutStarterSize(descriptor) !== descriptor && " The chip size of the example goes away, and the build chooses one."}</p></div>}
      {problems.length > 0 && <div role="alert" className="runtime-error">{problems.map(text => <p key={text}>{text}</p>)}</div>}
      <button type="submit" hidden />
    </form>
  </Modal>;
}
