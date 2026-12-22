import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { Help } from "./FieldHelp";

export function VersionInstallPanel({ descriptorPath, beforeAction, wanted }: {
  descriptorPath: string; beforeAction: () => Promise<void>;
  /** Asked for elsewhere on the page: this tool is chosen and comes into view. */
  wanted?: { tool: string } | null;
}) {
  const [tool, setTool] = useState("sta"), [version, setVersion] = useState("");
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof api.planToolInstall>> | null>(null);
  const [approved, setApproved] = useState(false), [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [versions, setVersions] = useState<string[]>([]);
  const identity = useRef({ path: descriptorPath, generation: 0 });
  if (identity.current.path !== descriptorPath) identity.current = { path: descriptorPath, generation: identity.current.generation + 1 };
  const generation = identity.current.generation;
  useEffect(() => { setVersions([]); setVersion(""); setPlan(null); setApproved(false); setStatus(""); }, [descriptorPath]);
  const choose = (next: string) => { setTool(next); setVersion(""); setVersions([]); setPlan(null); setApproved(false); setStatus(""); };
  const chooser = useRef<HTMLSelectElement>(null);
  useEffect(() => { if (!wanted) return; choose(wanted.tool); chooser.current?.scrollIntoView?.({ block: "center" }); chooser.current?.focus(); }, [wanted]);
  const execute = async (work: () => Promise<void>) => { const selectedGeneration = generation; setBusy(true); setStatus(""); try { await beforeAction(); if (identity.current.generation === selectedGeneration) await work(); } catch (error) { if (identity.current.generation === selectedGeneration) setStatus(String(error)); } finally { setBusy(false); } };
  return <article className="eng-card"><h3>Install an exact repository package version</h3><p>Linux/WSL apt repositories only. Use Runtime setup for the matched LibreLane/PDK bundle. This is not a universal arbitrary-version installer.</p>
    <Help id="install.tool"><label className="eng-field">Tool package<select ref={chooser} disabled={busy} value={tool} onChange={event => choose(event.target.value)}>{["sta", "iverilog", "gtkwave", "ngspice", "yosys", "verilator", "klayout", "magic"].map(value => <option key={value}>{value}</option>)}</select></label></Help>
    <button disabled={busy} onClick={() => void execute(async () => {
      const selectedGeneration = generation;
      const result = await api.availableToolVersions(descriptorPath, tool);
      if (identity.current.generation !== selectedGeneration) return;
      setVersions(result.versions); setPlan(null); setApproved(false);
      setStatus(result.versions.length ? result.warning : `No ${result.package} versions in the configured repository cache. Use Runtime setup or an externally installed verified tool binding.`);
    })}>Find available versions — no changes</button>
    {versions.length > 0 && <Help id="install.version"><label className="eng-field">Available repository versions<select disabled={busy} value={versions.includes(version) ? version : ""} onChange={event => { setVersion(event.target.value); setPlan(null); setApproved(false); }}><option value="">Choose an exact version</option>{versions.map(value => <option key={value}>{value}</option>)}</select></label></Help>}
    <Help id="install.exact"><label className="eng-field">Exact apt package version<input disabled={busy} value={version} onChange={event => { setVersion(event.target.value); setPlan(null); setApproved(false); }} /></label></Help>
    <button disabled={busy || !version} onClick={() => { setPlan(null); setApproved(false); void execute(async () => { const result = await api.planToolInstall({ descriptorPath, tool, version }); if (identity.current.generation === generation) setPlan(result); }); }}>Preview installation — no changes</button>
    {plan && <><p>{plan.warning}</p><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{plan.repositoryVersions}{"\n"}{plan.packageChanges}{"\n"}{plan.command.join(" ")}</pre><label><input disabled={busy} type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> I reviewed dependency changes and approve modifying this shared runtime.</label><button disabled={busy || !approved} onClick={() => void execute(async () => { const job = await api.installToolVersion({ descriptorPath, tool, version, approved: true, expectedPlanSha256: plan.sha256 }); if (identity.current.generation === generation) { setPlan(null); setApproved(false); } setStatus(`Shared-runtime installation run ${job.id} for ${descriptorPath}. Inspect that project's logs and check versions afterward.`); })}>Install reviewed package version</button></>}
    {status && <p role="status">{status}</p>}
  </article>;
}
