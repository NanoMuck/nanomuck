import { useState } from "react";
import { api } from "../../api/client";
import { errorText, mntApi, type LibraryProperty, type MaterialsLibrary } from "../../api/mntClient";
import type { ProjectInfo } from "../../types";
import { Problem, useLoad } from "./shared";
import { Help } from "../FieldHelp";

const nameOf = (p: LibraryProperty) => p.label ?? p.name, valueOf = (p: LibraryProperty) => p.shown ?? `${p.value} ${p.unit}`.trim();

export function MaterialsSection({ project, library, libraryError, reloadLibrary, onProfileChanged }: {
  project: ProjectInfo; library: MaterialsLibrary | null; libraryError: string | null; reloadLibrary: () => void; onProfileChanged?: () => Promise<void> | void;
}) {
  const [profile, profileError, reload] = useLoad(() => api.processProfile(project.descriptorPath), [project.descriptorPath]);
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (libraryError) return <Problem text={libraryError}><button onClick={reloadLibrary}>Read again</button></Problem>;
  if (!library) return <p>Reading the materials library…</p>;
  const layers = profile?.profile?.materials.map(m => m.id) ?? [];
  const layer = layers.includes(target) ? target : layers[0];
  const adopt = async (material: string, property: LibraryProperty) => {
    setMessage(null); setProblem(null); setBusy(true);
    try { await mntApi.adopt(project.descriptorPath, layer, material, property.name, profile!.sha256!); setMessage(`${nameOf(property)}: ${valueOf(property)} is now recorded for the layer ${layer} as an assumed fact, with its source.`); reload(); await onProfileChanged?.(); }
    catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  return <div><p>{library.note}</p>
    <Problem text={profileError}><button onClick={reload}>Read again</button></Problem>
    {layers.length > 0 ? <Help id="mnt.layer" row><label>Copy values into this layer of the process profile <select value={layer} onChange={event => setTarget(event.target.value)}>{layers.map(l => <option key={l}>{l}</option>)}</select></label></Help> : profile && <p><small>To copy a value into your project, first create the process profile (tab "Process &amp; materials").</small></p>}
    <p><small>"Assumed" means: taken from the literature, not yet confirmed by your lab. Thin films often differ from these values.</small></p>
    <Problem text={problem} />
    {message && <p role="status">{message}</p>}
    {library.materials.map(m => <details key={m.id}><summary><i className="mnt-swatch" style={{ background: m.color }} /> {m.name}</summary>
      {m.properties.length === 0 ? <p><small>{m.notes ?? "No value is listed: every value here must name its source."}</small></p>
        : <table className="ws-table"><tbody>{m.properties.map(p => <tr key={p.name}><td>{nameOf(p)}</td><td>{valueOf(p)}</td><td><small>{p.sourceText}{p.note ? ` · ${p.note}` : ""}</small></td>
          <td>{p.adoptable && layers.length > 0 && <button disabled={busy} onClick={() => void adopt(m.id, p)}>Adopt as assumed</button>}</td></tr>)}</tbody></table>}</details>)}
  </div>;
}
