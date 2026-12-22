import { useState } from "react";
import { api } from "../../api/client";
import { errorText, mntApi, type LibraryMaterial, type LibraryProperty, type MaterialsLibrary } from "../../api/mntClient";
import { ask } from "../../ide/ask";
import type { ProjectInfo } from "../../types";
import { Problem, useLoad } from "./shared";
import { Help } from "../FieldHelp";

const nameOf = (p: LibraryProperty) => p.label ?? p.name, valueOf = (p: LibraryProperty) => p.shown ?? `${p.value} ${p.unit}`.trim();

const spoken = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Words that tell how a film was made or what it is for, and leave the material what it is. "amorphous" is none of them: such silicon has other values. */
const PROCESS_WORDS = new Set(("sputtered sputter evaporated evaporation e beam ebeam electron thermal thermally grown deposited deposition plated electroplated electroless annealed "
  + "cvd pecvd lpcvd apcvd mocvd ald pvd thin thick film films layer layers seed adhesion wafer substrate bulk pure doped undoped and of by nm um µm μm mm").split(" "));
/** Whether what stands in the profile ("sputtered gold", "SiO2") is this material: its name, and beside it nothing but process words and numbers. Aluminium oxide is not aluminium. */
function isMaterial(written: string, material: LibraryMaterial): boolean {
  const names = [material.id, material.name.replace(/\s*\(.*\)$/, "")], own = spoken(`${material.id} ${material.name}`), text = spoken(written).replace(/ [np] type(?= )/, "");
  return names.some(name => text.includes(spoken(name))) && text.trim().split(" ").every(word => own.includes(` ${word} `) || PROCESS_WORDS.has(word) || /^\d+(nm|um|µm|μm|mm)?$/.test(word));
}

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
  const adopt = async (material: LibraryMaterial, property: LibraryProperty) => {
    setMessage(null); setProblem(null);
    const written = profile!.profile!.materials.find(item => item.id === layer)?.material?.value, name = nameOf(property);
    if (written && !isMaterial(String(written), material) && await ask({
      title: "Take the value of another material?", message: `The layer ${layer} is ${written}. This value is the ${name[0].toLowerCase()}${name.slice(1)} of ${material.name}.`, yes: "Take it" }) !== "yes") return;
    setBusy(true);
    try { await mntApi.adopt(project.descriptorPath, layer, material.id, property.name, profile!.sha256!); setMessage(`${nameOf(property)}: ${valueOf(property)} is now recorded for the layer ${layer} as an assumed fact, with its source.`); reload(); await onProfileChanged?.(); }
    catch (reason) { setProblem(errorText(reason)); }
    finally { setBusy(false); }
  };
  return <div><p>{library.note}</p>
    <Problem text={profileError}><button onClick={reload}>Read again</button></Problem>
    {layers.length > 0 ? <Help id="mnt.layer" row><label>Copy values into this layer of the process profile <select value={layer} onChange={event => setTarget(event.target.value)}>{layers.map(l => <option key={l}>{l}</option>)}</select></label></Help> : profile && <p><small>To copy a value into your project, first create the process profile (tab "Process profile").</small></p>}
    <p><small>"Assumed" means: taken from the literature, not yet confirmed by your lab. Thin films often differ from these values.</small></p>
    <Problem text={problem} />
    {message && <p role="status">{message}</p>}
    {library.materials.map(m => <details key={m.id}><summary><i className="mnt-swatch" style={{ background: m.color }} /> {m.name}</summary>
      {m.properties.length === 0 ? <p><small>{m.notes ?? "No value is listed: every value here must name its source."}</small></p>
        : <table className="ws-table"><tbody>{m.properties.map(p => <tr key={p.name}><td>{nameOf(p)}</td><td>{valueOf(p)}</td><td><small>{p.sourceText}{p.note ? ` · ${p.note}` : ""}</small></td>
          <td>{p.adoptable && layers.length > 0 && <button disabled={busy} onClick={() => void adopt(m, p)}>Adopt as assumed</button>}</td></tr>)}</tbody></table>}</details>)}
  </div>;
}
