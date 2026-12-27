import { FilePlus2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { newTest, type NewTest } from "../api/newTestClient";
import { NEW_FILE_GROUPS, NEW_FILE_TYPES, folderFor, isListed, kindOfFile, leftOut, moduleName, moduleNameProblem, newFilePath, newFileText, newTop, ownTests, readText, rowState, type AddedFile, type PickedRow } from "../ide/addFiles";
import { withoutStarterSize } from "../ide/projectStarter";
import { hasFile, inWords, testsInFile } from "../ide/projectTests";
import { severalTests } from "../ide/testList";
import { filesAt, projectModules, topChoice } from "../ide/topModules";
import type { ProjectInfo, ProjectModules } from "../types";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";
import { validateRelativePath } from "./NameDialog";
import "./add-files.css";

/** The plus button of the Explorer: a new file of a chosen kind, or files that are already on this computer. */
export function AddFilesDialog({ descriptor, descriptorPath, unsaved, onSave, taken, onAdd, onClose, asItIs = false }: {
  descriptor: ProjectInfo["descriptor"]; /** With it a new testbench gets the pins of a circuit. */ descriptorPath?: string; /** Paths that the project has already. */ taken: string[];
  /** The open file, when its text is not saved: the pins of a circuit are read from the file. */ unsaved?: string; onSave?: () => Promise<unknown>;
  /** Makes the files; `list` also writes them into the project settings; `left`: the chosen files that stay out, each with the reason. Answers with a reason for each file that could not be made. */
  onAdd: (files: AddedFile[], list: boolean, left: { name: string; why: string }[]) => Promise<{ path: string; error?: string }[]>; onClose: () => void;
  /** `onAdd` also takes files that are no text (`data`): layouts, pictures, large tables. */ asItIs?: boolean;
}) {
  const [chosen, setChosen] = useState("rtl"), [typed, setTyped] = useState(""), [list, setList] = useState(true);
  const [picked, setPicked] = useState<PickedRow[]>([]), [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [modules, setModules] = useState<ProjectModules | null>(null), [circuit, setCircuit] = useState(""), [apart, setApart] = useState(true);
  /** The list of the circuits came after Add file was pressed, so nobody has seen what it asks. */ const [late, setLate] = useState(false);
  /** The testbench that was made without the pins, why, and whether Simulate runs it all the same. */ const [framed, setFramed] = useState<{ path: string; why: string; runs: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null), name = useRef<HTMLInputElement>(null), note = useRef<HTMLDivElement>(null), closed = useRef(false), asked = useRef<Promise<ProjectModules | null>>(Promise.resolve(null));
  const bench = chosen === "testbench" && !picked.length && Boolean(descriptorPath);
  const typing = bench && unsaved && /\.s?vh?$/i.test(unsaved) && !descriptor.design?.testbenches?.includes(unsaved) ? unsaved : null;
  useEffect(() => { closed.current = false; return () => { closed.current = true; }; }, []);
  useEffect(() => {
    let alive = true;
    setModules(null); setLate(false); // a list from before the save does not know the saved file
    // Questions on their way share one answer, so this one waits until the one from before the save has its own.
    if (bench) asked.current = asked.current.then(() => alive ? projectModules(descriptorPath!) : null).then(answer => { if (alive) setModules(answer); return alive ? answer : null; });
    return () => { alive = false; };
  }, [bench, descriptorPath, typing]); // read again when the open file is saved
  useEffect(() => { if (framed) note.current?.focus(); }, [framed]);
  /** The circuits that a test can be for, and the chosen one. The one at the top of the design is the first choice. */
  const circuitsOf = (known: ProjectModules | null) => {
    const fits = bench && known ? topChoice(known, descriptor, "design.top", "").fits : [], named = (name?: string) => fits.find(one => one.name === name);
    const top = named(descriptor.design?.top), all = top ? [top, ...fits.filter(one => one !== top)] : fits;
    return { all, one: named(circuit) ?? all[0] };
  };
  const { all: circuits, one: tested } = circuitsOf(modules);
  /** What to say about circuits in files that are not in Circuit files. A circuit beside a test can be a part of it, so it counts only when there is no other. */
  const elsewhere = useMemo(() => {
    const used = new Set([...filesAt(descriptor, "design.top"), ...modules?.included ?? []]), all = modules?.modules ?? [], tests = new Set(all.filter(one => one.test).map(({ file }) => file));
    const found = all.filter(one => !one.test && one.ports > 0 && !used.has(one.file)).sort((a, b) => Number(a.used) - Number(b.used)).filter((one, index, fits) => fits.findIndex(({ file }) => file === one.file) === index);
    const own = found.filter(({ file }) => !tests.has(file)), [first] = own.length ? own : found;
    // In both lists the circuit would count as a test (interop.py), so it leaves Test files.
    const simulated = filesAt(descriptor, "simulation.top"), inTests = ({ file }: { file: string }) => simulated.includes(file);
    if (!first) return null;
    // Those that have to leave Test files are all named, so that nobody has to guess which they are.
    const move = own.filter(inTests), named = [...move, ...own.filter(one => !inTests(one)).slice(0, Math.max(0, 3 - move.length))];
    if (own.length > 1) return `These files have a circuit with pins, but they are not in Circuit files: ${named.map(one => `${one.file} (${one.name}${inTests(one) ? ", in Test files" : ""})`).join(own.length === 2 ? " and " : ", ")}${own.length > named.length ? ` and ${own.length - named.length} more` : ""}. Add the ones you need there in Project settings first${move.length ? ", and take them out of Test files" : ""}`;
    const has = `${first.file} has a circuit with pins (${first.name}), but`, mine = `If ${first.name} is your circuit,`;
    if (!own.length) return `${has} a test stands in the same file. ${mine} put it into a file of its own and add that file to Circuit files in Project settings`;
    const list = inTests(first) ? "Test files" : filesAt(descriptor, "digitalVerification.formal.top").includes(first.file) ? "Files of the proof" : null;
    return list ? `${has} this file is in ${list}, not in Circuit files. ${mine} ${inTests(first) ? "move the file to Circuit files" : "add the file there"} in Project settings first` : `${has} this file is not in Circuit files yet. Add it there in Project settings first`;
  }, [modules, descriptor]);
  const type = NEW_FILE_TYPES.find(item => item.id === chosen)!;
  const path = newFilePath(type, typed, folderFor(type.kind, descriptor));
  const rows = picked.map(row => ({ row, ...rowState(row, picked, taken, validateRelativePath) }));
  const files: AddedFile[] = picked.length ? rows.filter(item => item.goes).map(({ row }) => ({ path: row.path, kind: row.kind, text: row.text, data: row.data, replace: row.replace })) : path ? [{ path, kind: type.kind, text: newFileText(type.kind, path, descriptor) }] : [];
  const listed = files.some(file => isListed(file.kind, descriptor)) || (!files.length && isListed(type.kind, descriptor));
  // Another module for the top of the design is a question here, also when the files answer it: nobody saw that the example was still the one that was built.
  const going = files.map(file => file.path).join("\n"), brought = useMemo(() => newTop(descriptor, files), [descriptor, picked, going]);
  const found = list && listed ? brought : null, [said, setSaid] = useState<{ top: string; yes: boolean } | null>(null);
  const takes = found !== null && (said?.top === found.top ? said.yes : found.because !== "unknown");
  // In a project that has a test, a new one is one more test: without that the file would only be read, and nothing would say that it never ran.
  const test = path && moduleName(path), own = list && listed ? ownTests(descriptor, files, takes) : [], present = testsInFile(descriptor), newName = takes && !severalTests(descriptor) ? found?.test : undefined;
  const added = own.length > 3 ? [`${own.length} new tests`] : own.map(one => one.top);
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
    if (busy) return; // Enter in the name goes past the button
    const wrong = picked.length ? [] : !files.length ? ["Type a name for the file, or choose files from this computer."]
      : files.flatMap(file => { const reason = validateRelativePath(file.path) ?? moduleNameProblem(file.kind, file.path) ?? (taken.some(item => item.toLowerCase() === file.path.toLowerCase()) ? "The project has this file already." : null); return reason ? [`${file.path}: ${reason}`] : []; });
    if (wrong.length) { setProblems(wrong); return; }
    setBusy(true); setProblems([]); setLate(false);
    try {
      let going = files.map(file => ({ ...file, ...(found && { top: takes }), ...(apart && own.some(one => one.path === file.path) && { own: true as const }) })), made: NewTest | null = null, empty: string | null = null;
      if (bench) {
        // The question on its way knows the saved file; one asked now can get the answer from before the save.
        const known = modules ?? await asked.current ?? await projectModules(descriptorPath!), { all, one } = circuitsOf(known), read = [...filesAt(descriptor, "simulation.top"), ...descriptor.design?.testbenches ?? [], ...known?.included ?? []];
        const twin = known?.modules.find(module => module.name === test && hasFile(read, module.file));
        if (twin) { setProblems([`${path}: ${twin.file} has a module with the name ${test} already. Give the file another name.`]); return; }
        if (!modules && known && all.length !== 1) { setModules(known); setLate(true); return; }
        // Without an answer there is no file, so the person can ask again under the same name.
        if (one) try { made = await newTest(descriptorPath!, one.name, test); }
        catch (reason) { setProblems([`No file was made: the pins of ${one.name} were not read. ${reason instanceof Error ? reason.message : String(reason)}`]); return; }
        if (closed.current) return;
        if (made) going = [{ ...going[0]!, text: made.text }];
        empty = made?.from === "frame" ? made.unread ?? "" : known ? null : "The circuits of the project could not be read, so their pins are not known.";
      }
      const failed = (await onAdd(going, list && listed, rows.filter(item => !item.goes).map(item => leftOut(item.row, item)))).filter(item => item.error);
      if (!failed.length) { if (empty !== null) setFramed({ path, why: empty, runs: Boolean(going[0]?.own) }); else onClose(); return; }
      setProblems(failed.map(item => `${item.path}: ${item.error}`));
      setPicked(before => before.filter(row => !files.some(file => file.path === row.path) || failed.some(item => item.path === row.path)));
    }
    catch (reason) { setProblems([reason instanceof Error ? reason.message : String(reason)]); }
    finally { setBusy(false); }
  };
  const keep = async () => { setBusy(true); setProblems([]); try { await onSave!(); name.current?.focus(); } catch (reason) { setProblems([reason instanceof Error ? reason.message : String(reason)]); } finally { setBusy(false); } };
  if (framed) return <Modal open title="Add files" size={640} onClose={onClose} secondary="Close">
    <div ref={note} tabIndex={-1}><p>Made <code>{framed.path}</code>. {framed.why} The file has an empty frame. Write the test into it yourself.{framed.runs && " Simulate runs it as a test of its own. It says nothing about your circuit until then."}</p></div>
  </Modal>;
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
        <Help id="add.path"><label>File name<input ref={name} autoFocus aria-label="File name" value={typed} placeholder={chosen === "testbench" ? "my_block_tb" : chosen === "other" ? "data/table.hex" : "my_block"} spellCheck={false} onChange={event => { setTyped(event.target.value); setProblems([]); }} /></label></Help>
        <p className="add-files-place" role="status">{path ? <>Makes <code>{path}</code></> : "Type a name; the ending and the folder are added for you."}</p>
        {tested && <div className="add-files-top">
          {circuits.length > 1 && <Help name="Circuit to test" text="The module that the test works with. The test gets one signal for each of its pins."><label>Circuit to test<select aria-label="Circuit to test" value={tested.name} onChange={event => { setCircuit(event.target.value); setProblems([]); }}>{circuits.map(one => <option key={one.name} value={one.name}>{`${one.name} (${one.file})`}</option>)}</select></label></Help>}
          <p>The test gets the pins of {tested.name}. It fails until you write the first value that you expect.</p></div>}
        {bench && modules && !tested && <div className="add-files-top"><p>{elsewhere ? `${elsewhere}: then NanoMuck makes the test from the pins. Now the new file gets only an empty frame.`
          : modules.complete ? "No file that the project uses has a circuit with pins yet, so the new file gets only an empty frame. Write the pins of your circuit and save it first: then NanoMuck makes the test from them."
          : "NanoMuck found no circuit with pins in the files that the project uses. There can be one that it did not see: a file is too large or cannot be read, there are too many files, or a macro writes the circuit. The new file gets only an empty frame, so write the pins into it yourself."}</p></div>}
        {typing && <div className="add-files-top"><p>{typing} is not saved, and the pins come from the saved file. {onSave && <button type="button" onClick={() => void keep()}>Save {typing.split("/").at(-1)}</button>}</p></div>}
      </>}
      {listed && <Help id="add.list" row><label className="setting-enable"><input type="checkbox" checked={list} onChange={event => setList(event.target.checked)} />Use it in the project (simulation and build)</label></Help>}
      {found && <div className="add-files-top"><Help id="add.top" row><label className="setting-enable"><input type="checkbox" checked={takes} onChange={event => setSaid({ top: found.top, yes: event.target.checked })} />Start the design with {found.top}</label></Help>
        <p>{found.because === "holds" ? `${found.top} has ${descriptor.design!.top} inside.` : found.because === "tested" ? `The test ${found.test} is for ${found.top}.` : `Tick this if ${found.top} is your whole design.`} Now the design starts with {descriptor.design!.top}, and only that is checked and built.{newName && descriptor.simulation && ` The simulation then starts with ${newName}.`}{takes && withoutStarterSize(descriptor) !== descriptor && " The chip size of the example goes away, and the build chooses one."}{takes && descriptor.design!.parameters && ` The values of the parameters go away: they belong to ${descriptor.design!.top}.`}</p></div>}
      {own.length > 0 && <div className="add-files-top"><Help id="add.own" row><label className="setting-enable"><input type="checkbox" checked={apart} onChange={event => setApart(event.target.checked)} />{own.length > 1 ? "Run them as tests of their own" : "Run it as a test of its own"}</label></Help>
        <p>{apart ? `Simulate then runs ${inWords([present.length > 1 ? `the ${present.length} tests of the project` : newName ?? present[0]!.name, ...added])}, one after the other.`
          : `Simulate does not run ${inWords(added)} then. ${present.length > 1 ? "All tests of the project read" : `${newName ?? present[0]!.name} reads`} the ${own.length > 1 ? "files" : "file"} too.`}</p></div>}
      {late && bench && <div className="add-files-top" role="alert"><p>NanoMuck has just read your circuits. Look at what is new above, then press Add file again.</p></div>}
      {problems.length > 0 && <div role="alert" className="runtime-error">{problems.map(text => <p key={text}>{text}</p>)}</div>}
      <button type="submit" hidden />
    </form>
  </Modal>;
}
