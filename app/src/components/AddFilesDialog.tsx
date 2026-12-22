import { FilePlus2 } from "lucide-react";
import { useRef, useState } from "react";
import { NEW_FILE_GROUPS, NEW_FILE_TYPES, folderFor, isListed, kindOfFile, moduleNameProblem, newFilePath, newFileText, readText, type AddedFile } from "../ide/addFiles";
import type { ProjectInfo } from "../types";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";
import { validateRelativePath } from "./NameDialog";
import "./add-files.css";

/** The plus button of the Explorer: a new file of a chosen kind, or files that are already on this computer. */
export function AddFilesDialog({ descriptor, taken, onAdd, onClose }: {
  descriptor: ProjectInfo["descriptor"]; /** Paths that the project has already. */ taken: string[];
  /** Makes the files; `list` also writes them into the project settings. It throws with the reason when something is refused. */
  onAdd: (files: AddedFile[], list: boolean) => Promise<void>; onClose: () => void;
}) {
  const [chosen, setChosen] = useState("rtl"), [typed, setTyped] = useState(""), [list, setList] = useState(true);
  const [picked, setPicked] = useState<AddedFile[]>([]), [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const type = NEW_FILE_TYPES.find(item => item.id === chosen)!;
  const path = newFilePath(type, typed, folderFor(type.kind, descriptor));
  const files: AddedFile[] = picked.length ? picked : path ? [{ path, kind: type.kind, text: newFileText(type.kind, path, descriptor) }] : [];
  const listed = files.some(file => isListed(file.kind)) || (!files.length && isListed(type.kind));
  const pick = async (chosenFiles: File[]) => {
    const read = await Promise.all(chosenFiles.map(async file => ({ file, result: await readText(file) })));
    setProblems(read.flatMap(({ result }) => "problem" in result ? [result.problem] : []));
    setPicked(read.flatMap(({ file, result }) => {
      if (!("text" in result)) return [];
      const kind = kindOfFile(file.name), folder = folderFor(kind, descriptor);
      return [{ path: folder ? `${folder}/${file.name}` : file.name, kind, text: result.text }];
    }));
  };
  const add = async () => {
    const wrong = !files.length ? ["Type a name for the file, or choose files from this computer."]
      : files.flatMap(file => { const reason = validateRelativePath(file.path) ?? (picked.length ? null : moduleNameProblem(file.kind, file.path)) ?? (taken.some(item => item.toLowerCase() === file.path.toLowerCase()) ? "The project has this file already." : null); return reason ? [`${file.path}: ${reason}`] : []; });
    if (wrong.length) { setProblems(wrong); return; }
    setBusy(true); setProblems([]);
    try { await onAdd(files, list && listed); onClose(); }
    catch (reason) { setProblems([reason instanceof Error ? reason.message : String(reason)]); }
    finally { setBusy(false); }
  };
  return <Modal open title="Add files" size={640} onClose={onClose} dirty={Boolean(typed || picked.length)} secondary="Cancel" primary={{ label: picked.length > 1 ? `Add ${picked.length} files` : "Add file", onSelect: () => void add(), busy }}>
    <form className="project-settings add-files" onSubmit={event => { event.preventDefault(); void add(); }}>
      <div className="add-files-pick"><span>Make a new file below, or bring files you already have.</span>
        <button type="button" onClick={() => input.current?.click()}><FilePlus2 size={14} aria-hidden="true" /> Choose files from this PC…</button>
        <input ref={input} type="file" multiple hidden aria-label="Files from this PC" onChange={event => { const all = [...event.target.files ?? []]; event.target.value = ""; if (all.length) void pick(all); }} /></div>
      {picked.length > 0 ? <div className="add-files-picked"><strong>These files are copied into the project</strong>
        <ul>{picked.map(file => <li key={file.path}><code>{file.path}</code></li>)}</ul>
        <button type="button" onClick={() => setPicked([])}>Make a new file instead</button></div>
      : <>
        <div className="add-files-types" role="radiogroup" aria-label="Kind of file">{NEW_FILE_GROUPS.map(group => <section key={group.title}><h3>{group.title}</h3>
          {group.types.map(item => <Help key={item.id} name={item.label} text={item.help} fill>
            <label className="add-files-type" data-selected={item.id === chosen}><input type="radio" name="new-file-kind" checked={item.id === chosen} onChange={() => { setChosen(item.id); setProblems([]); }} />
              <span>{item.label}</span><code>{item.ending || "any"}</code></label></Help>)}</section>)}</div>
        <Help id="add.path"><label>File name<input autoFocus aria-label="File name" value={typed} placeholder={chosen === "testbench" ? "my_block_tb" : chosen === "other" ? "data/table.hex" : "my_block"} spellCheck={false} onChange={event => { setTyped(event.target.value); setProblems([]); }} /></label></Help>
        <p className="add-files-place" role="status">{path ? <>Makes <code>{path}</code></> : "Type a name; the ending and the folder are added for you."}</p>
      </>}
      {listed && <Help id="add.list" row><label className="setting-enable"><input type="checkbox" checked={list} onChange={event => setList(event.target.checked)} />Use it in the project (simulation and build)</label></Help>}
      {problems.length > 0 && <div role="alert" className="runtime-error">{problems.map(text => <p key={text}>{text}</p>)}</div>}
      <button type="submit" hidden />
    </form>
  </Modal>;
}
