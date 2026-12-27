import { useEffect, useState } from "react";
import { api } from "../api/client";
import { missingParts, plain, proofFiles, RULE, withRules } from "../ide/proofFiles";
import { projectModules } from "../ide/topModules";
import type { ProjectFile, ProjectModules } from "../types";
import "./proof-files-choice.css";

const NONE: ReadonlySet<string> = new Set();
/** Below the files of a proof: the Verilog files of the project to tick, and the file of the circuit that is still missing. The names can still be typed. */
export function ProofFilesChoice({ value, files, root, descriptorPath, design, change }: { value: readonly string[]; files: readonly ProjectFile[]; root: string; descriptorPath: string; /** As it stands in the window, saved or not. */ design?: { sources?: string[]; testbenches?: string[] }; change: (files: string[]) => void }) {
  const [found, setFound] = useState<ProjectModules | null>(null), [ruled, setRuled] = useState(NONE), [texts, setTexts] = useState<ReadonlyMap<string, string>>(new Map());
  const listed = new Set(value.map(plain)), rows = proofFiles(files, found, ruled, listed, design?.testbenches ?? [], texts);
  const asks = rows.length > 0, wanted = rows.filter(row => listed.has(row.path)).map(row => row.path).join("\n");
  useEffect(() => {
    let alive = true;
    setFound(null); setRuled(NONE);
    if (!asks || !descriptorPath) return;
    void projectModules(descriptorPath).then(answer => { if (alive) setFound(answer); });
    void Promise.resolve().then(() => api.searchProject(descriptorPath, RULE, true, true)).then(answer => { if (alive) setRuled(withRules(answer.results)); }, () => {}); // then no file stands out
    return () => { alive = false; };
  }, [asks, descriptorPath]);
  useEffect(() => {
    let alive = true;
    void Promise.all(wanted.split("\n").filter(Boolean).map(path => Promise.resolve().then(() => api.readFile(root, path)).then(text => [[path, text ?? ""] as const], () => [])))
      .then(read => { if (alive) setTexts(new Map(read.flat())); });
    return () => { alive = false; };
  }, [root, wanted]);
  if (!asks) return null;
  const add = (path: string) => change([...value, path]);
  return <div className="proof-files">
    <p>The proof reads only the files on this list: those with the rules, and those of the circuit that the rules look at.</p>
    <ul aria-label="Verilog files of the project">{rows.map(({ path, rules, test, modules }) => { const about = [test ? "for the simulation" : rules && "has rules", modules.length > 0 && `module${modules.length > 1 ? "s" : ""} ${modules.join(", ")}`].filter(Boolean).join(" · "); return <li key={path}><label>
      <input type="checkbox" data-file={path} checked={listed.has(path)} onChange={event => event.target.checked ? add(path) : change(value.filter(item => plain(item) !== path))} />
      <span><code>{path}</code>{about && <> <small>{about}</small></>}</span></label></li>; })}</ul>
    <div role="status">{missingParts(texts, found, listed, design?.sources ?? []).map(({ user, module, file }) => <p key={file} className="settings-warning">{user} uses the module {module}. It is in {file}, which the proof does not read. <button type="button" onClick={() => add(file)}>Add {file}</button></p>)}</div>
  </div>;
}
