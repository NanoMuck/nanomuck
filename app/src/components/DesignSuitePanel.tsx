import { PanelTools } from "./PanelTools";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { ProjectInfo } from "../types";
import "./engineering-panels.css";
import "./design-suite.css";
import { ExternalLink } from "./ExternalLink";
import { NOTHING_SHARED, type Sharing } from "../ide/sharing";
import { useUnsaved } from "../ide/unsaved";
import { notStarted } from "../ide/startQuestion";
import { SharePanel } from "./SharePanel";
import { SuiteAdvanced } from "./SuiteAdvanced";
import { VersionInstallPanel } from "./VersionInstallPanel";
import { Help } from "./FieldHelp";
import { Chip } from "../ui";

export interface SuiteState {
  manifest: { schemaVersion: number; name: string; tools: Record<string, { enabled: boolean; version: string }> };
  sha256: string; bindings: Record<string, string>;
  catalogue: { id: string; name: string; domain: string; support: string; url: string }[];
  presets: Record<string, string[]>; limits: string;
}
/** `requirementsMatched` is null when no tool is ticked: then nothing was compared. */
export interface SuiteCheck { checks: { id: string; state?: string; version: string | null; requested: string; matches: boolean; detail: string }[]; requirementsMatched: boolean | null; qualified: false }
/** The choices as a text to compare: a tool that is off without a wish for its version is the same as one that was never named. */
const choices = ({ manifest, bindings }: SuiteState): string => JSON.stringify([
  Object.entries(manifest.tools).filter(([, tool]) => tool.enabled || tool.version !== "auto").map(([id, tool]) => [id, tool.enabled, tool.version]).sort(),
  Object.entries(bindings).sort()]);
/** The buttons of the first row. The first four are pages of one part: what is typed in one is still there after a look at another. */
const PAGES = [["tools", "Tools & workflow"], ["timing", "Timing by hand"], ["waves", "GTKWave"], ["versions", "Tool versions"], ["share", "Share / import"], ["ai", "AI assistant"]] as const;
type Tab = typeof PAGES[number][0];
const enabledIn = (tools: SuiteState["manifest"]["tools"]): string[] => Object.keys(tools).filter(id => tools[id]!.enabled);
/** Icarus is two programs: whoever ticks the compiler needs the one that runs the test too. */
const withRunner = (tools: SuiteState["manifest"]["tools"]): SuiteState["manifest"]["tools"] =>
  tools.iverilog?.enabled ? { ...tools, vvp: { version: tools.vvp?.version ?? "auto", enabled: true } } : tools;
/** Without a tick there is no choice. Written as "off", every run would be refused; a path whose field is hidden would still be used. */
const asSaved = (choice: SuiteState): SuiteState => enabledIn(choice.manifest.tools).length ? choice : { ...choice, manifest: { ...choice.manifest, tools: {} }, bindings: {} };
const failure = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function DesignSuitePanel({ project, beforeAction, share, onShareShown, choose, onChooseShown, onWorkflow, onSaved, onNative, onOpenFile, onAddLine }: {
  project: ProjectInfo; beforeAction: () => Promise<void>;
  /** "Share project…" was asked for: the panel goes to its share tab and says that it did. */
  share?: boolean; onShareShown?: () => void;
  /** The same for the page with the tool choice. */ choose?: boolean; onChooseShown?: () => void;
  onWorkflow: (action: string) => void;
  onSaved?: () => Promise<void>;
  /** Opens a waveform in GTKWave; "not-installed" is the answer when it is not there. */
  onNative?: (path: string) => void | Promise<"not-installed" | undefined>;
  onOpenFile?: (path: string) => void;
  /** Writes a line into this circuit file and shows it. */ onAddLine?: (path: string, line: string) => Promise<void>;
}) {
  const [tab, setTab] = useState<Tab>("tools"), [state, setState] = useState<SuiteState | null>(null), [saved, setSaved] = useState<SuiteState | null>(null);
  const [check, setCheck] = useState<SuiteCheck | null>(null);
  /** The tools whose cards stand above the fold. A tick alone moves no card: it would jump away under the hand. */
  const [above, setAbove] = useState<string[]>([]), [combination, setCombination] = useState<string | null>(null);
  /** What the last button answered, and beside which button it stands. */
  const [said, setSaid] = useState<{ place: string; text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false), [install, setInstall] = useState<{ tool: string } | null>(null);
  const [files, setFiles] = useState<string[]>([]), [sharing, setSharing] = useState<Sharing>(NOTHING_SHARED);
  const [endpoint, setEndpoint] = useState("https://api.openai.com/v1/chat/completions");
  const [model, setModel] = useState(""), [key, setKey] = useState(""), [prompt, setPrompt] = useState("");
  const [context, setContext] = useState<string[]>([]), [consent, setConsent] = useState(false), [answer, setAnswer] = useState("");
  const changed = Boolean(state && saved && choices(state) !== choices(saved));
  useUnsaved("Design suite: tool choices", changed, "suite");
  useEffect(() => { if (share) { setTab("share"); onShareShown?.(); } }, [share, onShareShown]);
  useEffect(() => { if (choose) { setTab("tools"); onChooseShown?.(); } }, [choose, onChooseShown]);
  useEffect(() => {
    let live = true;
    setState(null); setSaved(null); setCheck(null); setFiles([]); setContext([]); setAnswer(""); setKey(""); setConsent(false); setSaid(null); setSharing(NOTHING_SHARED);
    void Promise.all([api.suiteState(project.descriptorPath), api.listFiles(project.root)]).then(([next, tree]) => {
      if (!live) return;
      setState(next); setSaved(next); setAbove(enabledIn(next.manifest.tools)); setCombination(null);
      const visible = tree.filter(file => file.kind === "file" && !file.path.split("/").some(part => part.startsWith(".")) && !["nanomuck-suite.json", "wafersmith-suite.json", "siliconbench-suite.json"].includes(file.path)).map(file => file.path);
      setFiles(visible);
    }).catch(reason => { if (live) setSaid({ place: "suite", text: failure(reason), bad: true }); });
    return () => { live = false; };
  }, [project.descriptorPath, project.root]);
  /** `refused` takes what goes wrong, for a part of the panel that shows it itself. */
  const action = async (work: () => Promise<string | void>, place: string, refused = (why: string) => setSaid({ place, text: why, bad: true })) => {
    setBusy(true); setSaid(null);
    try { await beforeAction(); const text = await work(); if (text) setSaid({ place, text }); }
    catch (reason) { if (!notStarted(reason)) refused(failure(reason)); }
    finally { setBusy(false); }
  };
  const answerAt = (place: string) => said?.place === place && <p role={said.bad ? "alert" : "status"}>{said.text}</p>;
  const keep = async (choice: SuiteState) => { const next = await api.saveSuite(project.descriptorPath, asSaved(choice)); setState(next); setSaved(next); setAbove(enabledIn(next.manifest.tools)); setCheck(null); await onSaved?.(); };
  const toolName = (id: string) => state?.catalogue.find(tool => tool.id === id)?.name ?? id;
  /** The run reads the saved file, so only a tool that is switched off there is in the way. */
  const switchedOff = (engine: string) => (engine === "iverilog" ? ["iverilog", "vvp"] : [engine]).find(id => saved?.manifest.tools[id]?.enabled === false);
  /** The saved file ticks no tool and switches these off: every run that needs one is refused. */
  const allOff = saved && !enabledIn(saved.manifest.tools).length ? Object.keys(saved.manifest.tools) : [];
  const fold = above.length ? "Other tools" : "All tools";
  const update = (id: string, value: { enabled: boolean; version: string }) => { if (state) { setState({ ...state, manifest: { ...state.manifest, tools: value.enabled && id === "iverilog" ? withRunner({ ...state.manifest.tools, [id]: value }) : { ...state.manifest.tools, [id]: value } } }); setCheck(null); } };
  const toggle = (list: string[], value: string) => list.includes(value) ? list.filter(item => item !== value) : [...list, value];
  const toolsOf = (preset: string) => withRunner(Object.fromEntries((state?.catalogue ?? []).map(tool => [tool.id, { enabled: state!.presets[preset]!.includes(tool.id), version: state!.manifest.tools[tool.id]?.version ?? "auto" }])));
  const ticked = (state?.catalogue ?? []).map(tool => tool.id).filter(id => state!.manifest.tools[id]?.enabled);
  const fits = (preset: string) => ticked.length > 0 && ticked.join() === enabledIn(toolsOf(preset)).join();
  /** Two combinations can hold the same tools: then the one that was pressed is marked. */
  const isChosen = (preset: string) => fits(preset) && (combination === null || combination === preset || !fits(combination));
  const card = (tool: SuiteState["catalogue"][number]) => {
    const requirement = state!.manifest.tools[tool.id] ?? { enabled: false, version: "auto" };
    return <article className="eng-card" key={tool.id}><label><input type="checkbox" disabled={busy} checked={requirement.enabled} onChange={event => update(tool.id, { ...requirement, enabled: event.target.checked })} /> {tool.name}</label><small>{tool.domain}</small><p className="eng-muted">{tool.support}</p>{requirement.enabled && <><Help id="tool.version"><label className="eng-field">Requested {tool.name} version<input disabled={busy} value={requirement.version} onChange={event => update(tool.id, { ...requirement, version: event.target.value })} /></label></Help><Help id="tool.path"><label className="eng-field">Local {tool.name} executable<input disabled={busy} placeholder={tool.id} value={state!.bindings[tool.id] ?? ""} onChange={event => { const bindings = { ...state!.bindings }; if (event.target.value) bindings[tool.id] = event.target.value; else delete bindings[tool.id]; setState({ ...state!, bindings }); setCheck(null); }} /></label></Help></>}<ExternalLink url={tool.url} label="Official install / version instructions" name={`${tool.name} install instructions`} /></article>;
  };
  return <section className="eng-panel eng-embedded" aria-label="Design suite">
    <PanelTools info="Toolchain · portable handoff · optional AI review" infoLabel="About the design suite" />
    <div className="eng-body">
      <nav className="eng-actions" aria-label="Suite sections">{PAGES.map(([id, name]) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{name}</button>)}</nav>
      {answerAt("suite")}
      {!state ? !said && <p role="status">Loading toolchain…</p> : tab !== "share" && tab !== "ai" ? <>
       <div className="suite-page" hidden={tab !== "tools"}>
        <div className="eng-actions">{Object.keys(state.presets).map(preset => <button key={preset} aria-pressed={isChosen(preset)} disabled={busy} onClick={() => { const next = toolsOf(preset); setState({ ...state, manifest: { ...state.manifest, tools: next } }); setAbove(enabledIn(next)); setCombination(preset); setCheck(null); }}>{preset.toUpperCase()} combination</button>)}</div>
        <p role="status">{ticked.length ? `Chosen: ${ticked.map(toolName).join(", ")}.`
          : allOff.length ? `Switched off: ${allOff.map(toolName).join(", ")}. A run that needs one of them does not start. Press Save toolchain to switch them on again.`
          : "Nothing chosen: every run uses the tools that are there."}</p>
        <p className="eng-muted">Most projects need no choice here. Choose a combination, then tick or untick single tools. The version auto takes what is there. A path belongs to this PC and is never shared.</p>
        <div className="eng-actions"><button disabled={busy} onClick={() => void action(async () => { await keep(state); return "Tool requirements and local bindings saved. Check before running."; }, "saved")}>Save toolchain</button><button disabled={busy} onClick={() => void action(async () => { setCheck(await api.checkSuite(project.descriptorPath)); }, "saved")}>Check saved toolchain</button>{changed && <span className="state-badge state-review">Not saved yet</span>}</div>
        {answerAt("saved")}
        {check && <div role="status"><strong>{check.requirementsMatched === null ? `No tool is ticked, so there is nothing to compare.${allOff.length ? "" : " Every run uses the tools that are there."}`
          : check.requirementsMatched ? "All ticked tools are there." : "Not every ticked tool fits."}</strong>{check.checks.map(row => {
          const found = row.state === "other_version" ? /\d+(\.\d+)+/.exec(row.version ?? "")?.[0] ?? row.version : null;
          return <div className="eng-actions" key={row.id}><Chip compact status={row.matches ? "passed" : "needs-review"} label={row.matches ? "Fits" : "Does not fit"} /><span>{toolName(row.id)}: {row.detail}</span>
            {found && <button disabled={busy} onClick={() => void action(async () => {
              await keep({ ...state, manifest: { ...state.manifest, tools: { ...state.manifest.tools, [row.id]: { enabled: true, version: "auto" } } } });
              setCheck(await api.checkSuite(project.descriptorPath));
            }, "saved")}>Use {found}</button>}</div>;
        })}{check.checks.length > 0 && <p>This does not prove that they work together. Run the project’s tests.</p>}</div>}
        <p className="eng-muted">{state.limits} The check reads the saved choices, not unsaved ones.</p>
        <div className="eng-cards">{state.catalogue.filter(tool => above.includes(tool.id)).map(card)}</div>
        <details><summary>{fold} ({state.catalogue.filter(tool => !above.includes(tool.id)).length})</summary><div className="eng-cards">{state.catalogue.filter(tool => !above.includes(tool.id)).map(card)}</div></details>
        <p>For another version, follow the instructions of its maker, then enter its path here. NanoMuck does not download or execute arbitrary installers.</p>
        {project.descriptor.simulation && <>
          <h3>A second simulator</h3>
          <div className="eng-actions">{(["verilator", "iverilog"] as const).map(engine => <button key={engine} disabled={busy || Boolean(switchedOff(engine))} onClick={() => void action(async () => { const { id } = await api.startSimulation(project.descriptorPath, engine); return `${engine === "iverilog" ? "Icarus Verilog" : "Verilator"} has started (${id}). Run output shows it like every simulation. When the two do not agree, Problems says so.`; }, "simulate")}>Simulate with {engine === "iverilog" ? "Icarus" : "Verilator"}</button>)}</div>
          {answerAt("simulate")}
          {(["verilator", "iverilog"] as const).map(switchedOff).filter(id => id).map(id => <p className="eng-muted" key={id}>{toolName(id!)} is switched off in this project's tools. Tick it above{above.includes(id!) ? "" : `, under ${fold},`} and save.</p>)}
        </>}
        <h3>Continue with</h3>
        <div className="eng-actions"><button onClick={() => onWorkflow("tools.settings")}>Design & parameters</button><button onClick={() => onWorkflow("tools.characterization")}>Verification & analysis</button><button onClick={() => onWorkflow("tools.results")}>Netlists, layouts & reports</button><button onClick={() => onWorkflow("tools.run-review")}>Review findings</button></div>
        <SuiteAdvanced project={project} mode="signal" beforeAction={beforeAction} onAddLine={onAddLine} />
       </div>
       <div className="suite-page" hidden={tab !== "timing"}><SuiteAdvanced project={project} mode="timing" beforeAction={beforeAction} onTimingPaths={() => onWorkflow("tools.characterization")} /></div>
       <div className="suite-page" hidden={tab !== "waves"}><SuiteAdvanced project={project} mode="waves" beforeAction={beforeAction} onNative={onNative} onInstall={tool => { setInstall({ tool }); setTab("versions"); }} onOpenFile={onOpenFile} /></div>
       <div className="suite-page" hidden={tab !== "versions"}><VersionInstallPanel descriptorPath={project.descriptorPath} beforeAction={beforeAction} wanted={install} /></div>
      </> : tab === "share" ? <>
        <SharePanel project={project} busy={busy} sharing={sharing} keep={setSharing} action={(work, refused) => action(work, "share", refused)} onImport={() => onWorkflow("file.import-bundle")} />
        {answerAt("share")}
      </> : <>
        <h3>Your AI provider</h3><p>Text generation and design review through an OpenAI-compatible endpoint. Provider keys are not interchangeable: this does not support every API protocol. No images, native-window control or autonomous runs in this version.</p>
        <Help id="ai.endpoint"><label className="eng-field">Full chat/completions endpoint<input value={endpoint} onChange={event => { setEndpoint(event.target.value); setConsent(false); }} /></label></Help><Help id="ai.model"><label className="eng-field">Model ID<input value={model} onChange={event => setModel(event.target.value)} /></label></Help><Help id="ai.key"><label className="eng-field">API key (memory only; optional for local models)<input type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} /></label></Help>
        <button onClick={() => setKey("")}>Clear key</button>
        <h4>Explicit context selection (maximum 12 text files)</h4><div className="eng-cards">{files.map(file => <label key={file}><input type="checkbox" checked={context.includes(file)} onChange={() => { setContext(toggle(context, file)); setConsent(false); }} /> {file}</label>)}</div>
        <Help id="ai.prompt"><label className="eng-field">Generate or review request<textarea rows={5} value={prompt} onChange={event => { setPrompt(event.target.value); setConsent(false); }} /></label></Help><label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /> Send this prompt and only these selected files to this endpoint. I understand provider charges and data policies apply.</label>
        <button disabled={busy || !consent || !model.trim() || !prompt.trim() || context.length > 12} onClick={() => void action(async () => { setAnswer(""); const result = await api.aiReview({ descriptorPath: project.descriptorPath, endpoint, model, apiKey: key, prompt, files: context, consent }); setAnswer(result.text); setConsent(false); }, "ai")}>Ask AI — no tool execution</button>
        {answerAt("ai")}
        {answer && <article className="eng-card"><strong>Unverified AI response · inspect before using</strong><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%" }}>{answer}</pre><p>No project files changed and no tools ran. Copy reviewed code into an editor, save and verify using the real tools.</p></article>}
        <SuiteAdvanced project={project} mode="ai" beforeAction={beforeAction} onApplied={onSaved} />
      </>}
    </div>
  </section>;
}
