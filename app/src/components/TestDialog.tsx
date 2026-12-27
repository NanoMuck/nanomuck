import { type FormEvent, useEffect, useState } from "react";
import { hdlNameProblem } from "../ide/fileNames";
import { freeName, hasFile, inWords, LONGEST_NAME, MOST_TESTS, testsInFile, withoutTest, withTest } from "../ide/projectTests";
import { canonical } from "../ide/sameSettings";
import { filesAt, notUsed, projectModules, type TopPlace } from "../ide/topModules";
import { drawNumber, HIGHEST_NUMBER, optionProblem, optionsOf } from "../ide/testOptions";
import type { ProjectInfo, ProjectModules, ProjectTest } from "../types";
import { Modal, NumberInput, useNumberProblems } from "../ui";
import { Help } from "./FieldHelp";
import { TopModuleChoice } from "./TopModuleChoice";
import "./test-dialog.css";

type Descriptor = ProjectInfo["descriptor"];
const READS_NUMBER = 'integer seed;  // in the module\nif (!$value$plusargs("seed=%d", seed)) seed = 1;  // at the beginning of its initial block';
/** What was typed so far. `lines`: the options as they stand in their field. */
type Typed = Partial<ProjectTest> & { lines?: string };
const ENGINES = { verilator: "Verilator", icarus: "Icarus Verilog" } as const;
const TICK = "With the tick the file belongs to this test, and another test reads it only when it has it ticked too. A file that no test has ticked is read with every test.";
const NEW_FILE = "With the tick the file becomes a test file of the project and this test reads it. Without it the project does not use the file.";

/**
 * One test of the project, or one more: its name, the module that it starts with, its files, its simulator, its options and its random number.
 * In a project with one test nobody asks for the name, the files and the simulator, because they count from the second test on.
 */
export function TestDialog({ descriptor, descriptorPath, number, onSave, onClose }: {
  descriptor: Descriptor; descriptorPath: string;
  /** The test that is shown first, by its place in the project file. Left out: one more test. */ number?: number;
  /** Saves these settings and says `said` afterwards. It throws what the service refuses. */ onSave: (next: Descriptor, said: string) => Promise<void>; onClose: () => void;
}) {
  const [chosen, setChosen] = useState(number), [typed, setTyped] = useState<Typed>({}), [found, setFound] = useState<ProjectModules | null>();
  const [problems, setProblems] = useState<string[]>([]), [busy, setBusy] = useState(false), numbers = useNumberProblems();
  useEffect(() => { let alive = true; void projectModules(descriptorPath).then(answer => { if (alive) { setFound(answer); setProblems([]); } }); return () => { alive = false; }; }, [descriptorPath]);
  const tests = testsInFile(descriptor), at = chosen !== undefined && chosen < tests.length ? chosen : undefined, held = at === undefined ? undefined : tests[at], others = tests.filter(test => test !== held), alone = Boolean(held) && !others.length;
  const benches = [...descriptor.design?.testbenches ?? [], ...(held?.files ?? []).filter(file => !hasFile(descriptor.design?.testbenches, file))];
  const placeOf = (index: number) => (index ? `simulation.moreTests.${index - 1}.top` : "simulation.top") as TopPlace, place = placeOf(at ?? tests.length);
  const change = (next: Typed) => { setTyped(before => ({ ...before, ...next })); setProblems([]); };

  const top = (typed.top ?? held?.top ?? "").trim();
  // The name follows the module until somebody has given one.
  const name = typed.name ?? (held && held.name !== held.top ? held.name : top && (alone ? top : freeName(others, top)));
  const readers = (file: string) => others.filter(test => hasFile(test.files, file)).map(test => test.name);
  const reads = (own: string[] | undefined, file: string) => hasFile(own, file) || !readers(file).length;
  const holders = (module: string) => (found?.modules ?? []).filter(one => one.name === module && hasFile(benches, one.file)).map(one => one.file);
  // A module that only files outside of the project's lists have: one such file comes along with the test. With more of them, or when nothing else was chosen, the person decides.
  const draft = withTest(descriptor, { name: "", top, files: benches }, at), unused = found ? [...new Set(notUsed(found, draft, place).filter(one => one.name === top).map(one => one.file))] : [];
  // The file with the module gets the tick by itself, but not when another test starts in it as well and has not ticked it: that one would lose it.
  const holder = holders(top)[0], shared = holder !== undefined && others.some(test => !hasFile(test.files, holder) && holders(test.top).includes(holder));
  const own = unused.length === 1 && top !== held?.top ? unused[0]! : holder && !shared && (!held || top !== held.top && !reads(held.files, holder)) ? holder : undefined;
  // A tick at a file that belonged to another module is not seen any more, so it does not count.
  const files = typed.files?.filter(file => hasFile([...benches, ...unused], file)) ?? (own ? [...held?.files ?? [], own] : held?.files), engine = typed.engine ?? held?.engine ?? tests[0]?.engine;
  const plusargs = typed.lines === undefined ? held?.plusargs : optionsOf(typed.lines), seed = "seed" in typed ? typed.seed : held?.seed;
  const brought = unused.filter(file => hasFile(files, file));
  const unread = !unused.length || brought.length === 1 ? "" : unused.length === 1 ? `${top} is in ${unused[0]}, which the project does not use yet. Give it the tick.`
    : `${unused.length} files that the project does not use yet have a module ${top}: ${inWords(unused)}. Give one of them the tick.`;
  // The only test reads every test file, so its file gets no word about files.
  const listed = alone && brought.length ? { ...descriptor, design: { ...descriptor.design!, testbenches: [...descriptor.design?.testbenches ?? [], ...brought] } } : descriptor;
  const next = withTest(listed, { name: name.trim(), top, files: alone ? held!.files : files?.length ? files : undefined, engine, plusargs, seed }, at, holders(top));
  const dirty = Object.keys(typed).length > 0 && canonical(next) !== canonical(descriptor);
  // Every reason for which nothing can be saved now: the button shows it, and Enter does not go past it.
  const refused = !held && tests.length >= MOST_TESTS ? `A project can have ${MOST_TESTS} tests.` : numbers.reason ? numbers.reason : held && !dirty ? "Nothing has changed yet." : found === undefined ? "Wait until the modules of the project are read." : undefined;

  /** The files with this module, when with these settings the test at `index` reads none of them. */
  const missed = (settings: Descriptor, index: number, module: string) => {
    const read = [...filesAt(settings, placeOf(index)), ...found?.included ?? []], has = (found?.modules ?? []).filter(one => one.name === module).map(one => one.file);
    return has.some(file => read.includes(file)) ? [] : has;
  };
  const wrong = (): string[] => {
    if (!top) return ["Choose the module that the test starts with."];
    const word = /^[A-Za-z_][\w$]*$/.test(top) ? hdlNameProblem(top) : `"${top}" cannot be the name of a module: it begins with a letter and has only letters, digits and _.`;
    if (word) return [word];
    // Only what is known for sure: a macro can write a module that no file shows, and a file can be too large to be read.
    if (found?.complete && top !== held?.top && !found.modules.some(one => one.name === top)) return [`No Verilog file of the project has a module ${top}. Check the name, or write the test file and save it first.`];
    if (unread) return [unread];
    const option = optionProblem(plusargs ?? [], seed);
    const [mine] = missed(next, at ?? tests.length, top);
    const strange = !mine ? "" : holder ? `${top} is in ${holder}, and this test does not read that file. Give it the tick.`
      : found?.complete && top !== held?.top ? `${top} is in ${mine}, which is not one of the test files. Choose another module, or add this file under Test files in the project settings first.` : "";
    if (alone) return [strange, option].filter(Boolean);
    const taken = others.some(test => test.name.toLowerCase() === name.trim().toLowerCase());
    // What another test reads now and could not read with these settings.
    const lost = tests.flatMap((test, index) => { const [file] = test === held || missed(descriptor, index, test.top).length ? [] : missed(next, index, test.top); return file ? [{ test, file }] : []; });
    return [
      !name.trim() ? "Give the test a name." : name.trim().length > LONGEST_NAME ? `The name is too long. It can have ${LONGEST_NAME} characters.` : taken ? `Another test has the name "${name.trim()}". Choose another one.` : "",
      strange,
      ...lost.map(({ test, file }) => `The test ${test.name} starts in ${file} and could not read it any more. Take the tick away, or give ${test.name} the tick first.`),
      option,
    ].filter(Boolean);
  };
  const tick = (file: string, on: boolean) => change({ files: on ? [...files ?? [], file] : (files ?? []).filter(one => !hasFile([file], one)) });
  const send = async (settings: Descriptor, said: string) => {
    setBusy(true); setProblems([]);
    try { await onSave(settings, said); } catch (reason) { setProblems([reason instanceof Error ? reason.message : String(reason)]); } finally { setBusy(false); }
  };
  const save = async () => {
    if (busy) return;
    const said = refused ? [refused] : wrong();
    if (said.length) { setProblems(said); return; }
    await send(next, !held ? `Added the test ${name.trim()}. Simulate runs ${tests.length + 1} tests now, one after the other.` : alone ? top === held.top ? "The settings of the test are saved." : `The simulation starts with ${top} now.` : `Changed the test ${name.trim()}.`);
  };
  const remove = async () => {
    const rest = withoutTest(descriptor, held!.name), gone = (descriptor.design?.testbenches ?? []).filter(file => !rest.design?.testbenches.includes(file));
    await send(rest, `Removed the test ${held!.name}.${gone.length ? ` ${inWords(gone)} ${gone.length > 1 ? "stay" : "stays"} in the folder.` : ""}`);
  };
  const newFiles = unused.map(file => <Help key={file} name={file} text={NEW_FILE} row><label className="setting-enable"><input type="checkbox" checked={hasFile(files, file)} onChange={event => tick(file, event.target.checked)} /><span>{file}</span>
    <small>{hasFile(files, file) ? "is added to the test files" : "the project does not use it yet"}</small></label></Help>);
  return <Modal open title={held ? "Change the test" : "Add another test"} size={640} onClose={onClose} secondary="Cancel" dirty={dirty} blockedReason={busy ? "Wait until the settings are saved" : undefined}
    primary={{ label: held ? "Save" : "Add test", onSelect: () => void save(), busy, disabledReason: refused }}>
    <form className="project-settings test-dialog" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
      {held && others.length > 0 && <Help id="test.which"><label>Test<select aria-label="Test" value={at} disabled={dirty} onChange={event => { setChosen(Number(event.target.value)); setTyped({}); setProblems([]); }}>
        {tests.map((test, index) => <option key={test.name} value={index}>{test.name}</option>)}</select></label></Help>}
      {held && others.length > 0 && dirty && <p>Save this change before you choose another test.</p>}
      {!alone && <Help id="test.name"><label>Name<input aria-label="Name of the test" value={name} spellCheck={false} onChange={event => change({ name: event.target.value })} /></label></Help>}
      <Help id="test.top"><label>Top module<input aria-label="Top module of the test" autoFocus={!held} value={typed.top ?? held?.top ?? ""} spellCheck={false} onChange={event => change({ top: event.target.value })} /></label></Help>
      <TopModuleChoice at={place} value={top} draft={draft} descriptorPath={descriptorPath} change={module => change({ top: module })} label="Module for this test" bringsFile />
      {alone ? <>
        {unused.length > 0 && <fieldset><legend>Test files</legend>{newFiles}</fieldset>}
        {unread && !problems.includes(unread) && <p role="status" className="settings-warning">{unread}</p>}
        <p>This project has one test. The names of tests and which files belong to which count from the second test on.</p>
      </> : <>
        <fieldset><legend>Test files</legend>
          {benches.map(file => { const ticked = hasFile(files, file), with_ = readers(file); return <Help key={file} name={file} text={TICK} row><label className="setting-enable"><input type="checkbox" checked={ticked} onChange={event => tick(file, event.target.checked)} /><span>{file}</span>
            <small>{ticked ? with_.length ? `also in ${inWords(with_)}` : "only this test reads it" : with_.length ? `only in ${inWords(with_)}` : "every test reads it"}</small></label></Help>; })}
          {newFiles}
          {!benches.length && !unused.length && <p>The project has no test files yet.</p>}
        </fieldset>
        {unread && !problems.includes(unread) && <p role="status" className="settings-warning">{unread}</p>}
        {!held && <p>To write a new test, press + in the Explorer and choose Testbench.</p>}
      </>}
      <details key={at ?? "new"} open={Boolean(held?.plusargs || held?.seed)}><summary>More</summary>
        {!alone && (at === 0 ? <p>Simulator: {ENGINES[engine ?? "verilator"]}. Only the tests after the first one can have another simulator.</p>
          : <Help id="test.engine"><label>Simulator<select aria-label="Simulator of the test" value={engine} onChange={event => change({ engine: event.target.value as ProjectTest["engine"] })}>{Object.entries(ENGINES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label></Help>)}
        <Help id="test.options"><label>Options<textarea aria-label="Options of the test" rows={2} spellCheck={false} placeholder="+LEN=20" value={typed.lines ?? (held?.plusargs ?? []).join("\n")} onChange={event => change({ lines: event.target.value })} /></label></Help>
        <Help id="test.seed"><label>Random number<select aria-label="Random number of the test" value={typeof seed === "number" ? "same" : seed ?? "none"} onChange={event => { const how = event.target.value; change({ seed: how === "new" ? "new" : how === "same" ? typeof held?.seed === "number" ? held.seed : drawNumber() : undefined }); }}>
          <option value="none">None</option><option value="same">The same each time</option><option value="new">A new one each time</option></select></label></Help>
        {typeof seed === "number" && <Help id="test.number"><label>The number<NumberInput label="The number" whole min={1} max={HIGHEST_NUMBER} value={seed} onValue={number => change({ seed: number })} {...numbers.guard} /></label></Help>}
        {seed === "new" && <p>After a failure the same number is taken again until the test passes.</p>}
        {seed !== undefined && engine === "icarus" && <><p>In Icarus Verilog the number changes something only when the test reads it. Put these lines into the test, and write $random(seed) in place of $random:</p><pre>{READS_NUMBER}</pre></>}
      </details>
      {held && !alone && <button type="button" disabled={busy} onClick={() => void remove()}>Remove this test</button>}
      {problems.length > 0 && <div role="alert" className="runtime-error">{problems.map(text => <p key={text}>{text}</p>)}</div>}
      <button type="submit" hidden />
    </form>
  </Modal>;
}
