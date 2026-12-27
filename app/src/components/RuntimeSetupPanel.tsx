import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, FolderOpen, RefreshCw, ShieldAlert } from "lucide-react";
import type { RuntimeSetupState, ToolchainStatus } from "../types";
import { installedNotVerified, setupActionLabel, setupHeadline, type Preflight, type PreflightCheck } from "../ide/readiness";
import { setupEnd, setupIsActive, setupProgress } from "../ide/setupSteps";
import { Modal } from "../ui";
import { Help } from "./FieldHelp";
import { SetupProgress } from "./SetupProgress";
import "./setup-progress.css";

interface RuntimeSetupPanelProps {
  state: RuntimeSetupState | null;
  toolchain: ToolchainStatus | null;
  location: string;
  installToolchain: boolean;
  installSky130: boolean;
  busy: boolean;
  onLocationChange: (value: string) => void;
  onChooseLocation: () => void;
  onToolchainChange: (value: boolean) => void;
  onSky130Change: (value: boolean) => void;
  onPlan: () => void;
  onInstall: () => void;
  onRefresh: () => void;
  canLaunchTools: boolean;
  onLaunchTool: (tool: "xschem" | "magic" | "klayout" | "openroad") => void;
  /** An explicit check of the installed tools that never installs anything (setup readiness, INS-1). */
  onVerify?: () => void;
  verifying?: boolean;
  /** The last check of this PC; its disk figures are about `preflight.location`. */
  preflight?: Preflight | null;
  /** The person left the folder field: check the folder that is in it now. */
  onCheckLocation?: () => void;
  /** The service answers now. */
  connected?: boolean;
  /** The service, and a setup with it, ends when NanoMuck is closed. */
  endsWithNanoMuck?: boolean;
  onClose: () => void;
}

/** The last sentence of the setup script (setup-wsl.ps1) when nothing is missing, in plain words. */
const ALL_READY = "WSL2 and the open-source EDA toolchain are ready.";
const NO_SKY130 = "SKY130 PDK not installed (optional setup choice)";

const gigabytes = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GB`;
const sameFolder = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

/** What this PC says about an installation: Windows, virtualization, disk and memory, and the folder when something is wrong with it. */
function checksFor(preflight: Preflight | null | undefined, location: string, installed: boolean): PreflightCheck[] {
  if (!preflight) return [];
  const aboutFolder = !installed && sameFolder(preflight.location, location);   // an installed disk needs no new room
  return preflight.checks.filter(check => check.id === "disk" ? aboutFolder
    : check.id === "location" ? aboutFolder && check.state !== "ok"
    : ["windows", "virtualization", "windows-drive", "temporary-drive", "memory"].includes(check.id));
}

export function RuntimeSetupPanel(props: RuntimeSetupPanelProps) {
  const { state, preflight } = props;
  const active = setupIsActive(state);
  const planned = Boolean(state?.commands.length);
  const launchable = new Set(["xschem", "magic", "klayout", "openroad"]);
  // A distribution that exists is not a verified one (ONBOARD-001): say so, and offer Verify.
  const headline = setupHeadline(state, props.toolchain);
  const unverified = installedNotVerified(state);
  // Verify only looks (POST /api/v1/runtime/wsl/verify); without a way to verify there is no button,
  // never one that installs under that name.
  const canVerify = unverified && Boolean(props.onVerify);
  const installed = Boolean(state?.distributionInstalled);
  const noFolder = !installed && !props.location.trim();
  const checks = active || state?.status === "ready" ? [] : checksFor(preflight, props.location, installed);
  // A check can be wrong, so a blocked one never forbids setup: the person can go on after reading it.
  const bad = checks.filter(check => check.state === "blocked"), stops = bad.map(check => check.label).join(", ");
  // All that has to be done, not only the first of it. What the check knows about a stop counts for that one stop only.
  const stop = state?.status === "failed" && preflight?.stop && Date.parse(preflight.stop.at) === Date.parse(state.updatedAt) ? preflight.stop : null;
  const todo = [...bad.map(check => `${check.message} ${check.nextStep}`), ...(stop?.wayOut ? [stop.wayOut] : [])];
  const [accepted, setAccepted] = useState("");
  const notAccepted = stops !== "" && accepted !== stops;
  const blocked = active ? "Setup is already running" : noFolder ? "Choose a storage location first"
    : notAccepted ? `Fix this first, or tick Install anyway: ${stops}` : undefined;
  const otherDrive = !installed && preflight?.alternativeLocation && sameFolder(preflight.alternativeLocation, props.location);
  const finished = state?.status === "ready" && headline.tone === "ok";
  // The record is the word of setup from then; the tools may have answered otherwise since.
  const detail = state?.detail === ALL_READY ? headline.tone === "ok" ? "Linux and the chip tools are installed, and every tool has answered." : "Setup itself ended well."
    : finished && setupEnd(state)?.but ? "Every tool answers now." : state?.detail ?? "Checking Windows and WSL…";
  const progress = setupProgress(state);
  // What comes next. A reason that names the way on itself is enough.
  const next = finished ? `${state.logs.includes(NO_SKY130) ? "SKY130 is not installed, so a chip for that process cannot be built yet. To add it, tick SKY130 PDK and choose Repair / verify. " : ""}Next: close this window and ${props.canLaunchTools ? "go on with your project" : "make your first project on the start page"}.`
    : state?.status === "failed" && !todo.length && ![state.detail, state.error, stop ? stop.why : state.cause].some(text => text?.includes("Resume setup")) ? "Choose Resume setup to go on. What is already installed stays." : null;
  // The footer holds the one primary action: Verify when something is installed but not yet verified, Close when there is nothing left to do, else the install step.
  const besides = canVerify || finished;
  const primary = finished ? { label: "Close", onSelect: props.onClose } : canVerify
    ? { label: props.verifying ? "Verifying…" : "Verify", busy: props.verifying, disabledReason: active ? "Setup is already running" : undefined, onSelect: () => props.onVerify?.() }
    : { label: setupActionLabel(state), disabledReason: blocked, onSelect: props.onInstall };
  // The plan belongs beside the button that carries it out. It appears far down in the dialog, so it is brought into view.
  const top = useRef<HTMLDivElement>(null), plan = useRef<HTMLDetailsElement>(null), asked = useRef(false);
  const showPlan = () => plan.current?.scrollIntoView?.({ block: "nearest" });
  const review = () => { asked.current = true; showPlan(); props.onPlan(); };
  useEffect(() => { if (planned && asked.current) showPlan(); }, [planned]);
  // The steps, and later the end, stand at the top; the button that started them is at the bottom.
  const worked = useRef(active);
  useLayoutEffect(() => { if (worked.current !== active) top.current?.scrollIntoView?.({ block: "start" }); worked.current = active; }, [active]);
  const noPlan = active ? "Setup is already running" : noFolder ? "Choose a storage location first" : undefined;
  return (
    <Modal open title="Runtime setup" size={880} onClose={props.onClose} primary={primary} initialFocus={top} alternate={besides ? undefined : { label: "Review plan", disabledReason: noPlan, onSelect: review }}>
      <div className="runtime-setup" ref={top} tabIndex={-1}>
        <div className="dialog-bar"><small>Managed WSL2 + open-source EDA</small></div>
        <div className="runtime-body">
          <div className={`runtime-state ${state?.status ?? "not_started"}${unverified ? " unverified" : ""}`}>
            {/* One element for the step and for the end, so a screen reader says both. */}
            <div><strong className={progress ? "setup-now" : undefined} role="status">{progress ? `Step ${progress.current} of ${progress.steps.length}: ${progress.steps[progress.current - 1].label}` : headline.label}</strong><button onClick={props.onRefresh}><RefreshCw size={12} /> Refresh</button></div>
            {active && state ? <SetupProgress state={state} connected={props.connected} endsWithNanoMuck={props.endsWithNanoMuck} /> : <p>{detail}{headline.note ? ` ${headline.note}` : ""}</p>}
            {state?.status === "failed" && state.error && state.error !== state.detail && <p>{state.error}{/[.!?]$/.test(state.error) ? "" : "."}</p>}
            {stop ? stop.why && <p>{stop.why}</p> : state?.cause && <p>{state.cause}</p>}
            {todo.length > 0 && <div className="setup-todo"><p>{stop?.again ? "It stopped at the same place again. Resume setup will not help before this is done:" : setupActionLabel(state) === "Resume setup" ? "Do this first, then choose Resume setup:" : "Do this first:"}</p><ul aria-label="Do this first">{todo.map(what => <li key={what}>{what}</li>)}</ul></div>}
            {next && <p className="setup-next">{next}</p>}
          </div>
          <Help id="setup.location"><label>WSL storage location<div className="runtime-path"><input value={props.location} onChange={(event) => props.onLocationChange(event.target.value)} onBlur={props.onCheckLocation} placeholder={installed ? "The folder was not recorded" : "D:\\NanoMuck\\WSL"} readOnly={installed} disabled={active} /><button onClick={props.onChooseLocation} disabled={active || installed}><FolderOpen size={14} /> Browse</button></div></label></Help>
          {installed && <small>{props.location ? "The Linux disk is here. Setup does not move it." : "Setup does not move the Linux disk."}</small>}
          {!active && otherDrive && <small>Drive {preflight.suggestedLocation.slice(0, 2)} has too little free space (less than {gigabytes(preflight.recommendedFreeBytes)}), so this folder is on another drive.</small>}
          {!active && state?.status !== "ready" && state?.supported !== false && <small>Setup downloads several gigabytes{!installed && preflight ? ` and needs at least ${gigabytes(preflight.minimumFreeBytes)} free on that drive (${gigabytes(preflight.recommendedFreeBytes)} recommended)` : ""}. It can take a long time; use a connection without a data limit and keep the PC awake.</small>}
          {checks.length > 0 && <ul className="runtime-checks" aria-label="Checks of this PC">{checks.map(check => <li key={check.id} className={check.state === "ok" ? "tt-ok" : check.state === "blocked" ? "tt-bad" : undefined}><strong>{check.state === "ok" ? "✓" : check.state === "unknown" ? "?" : "!"} {check.label}: {check.value}</strong>{check.state !== "ok" && check.state !== "blocked" && <small>{check.message} {check.nextStep}</small>}</li>)}</ul>}
          {stops && <div className="runtime-options"><label><input type="checkbox" checked={accepted === stops} onChange={event => setAccepted(event.target.checked ? stops : "")} /><span><strong>Install anyway</strong><small>Setup will probably stop. Nothing is lost if it does.</small></span></label></div>}
          <div className="runtime-options">
            <label><input type="checkbox" checked={props.installToolchain} onChange={(event) => props.onToolchainChange(event.target.checked)} disabled={active} /><span><strong>Digital + analog toolchain</strong><small>LibreLane (OpenLane 2), Yosys, OpenROAD, KLayout, Magic, Netgen, Xschem, ngspice and CACE</small></span></label>
            <label><input type="checkbox" checked={props.installSky130} onChange={(event) => props.onSky130Change(event.target.checked)} disabled={active || !props.installToolchain} /><span><strong>SKY130 PDK</strong><small>Download the LibreLane-pinned open PDK into the managed distribution</small></span></label>
          </div>
          <div className="runtime-warning"><ShieldAlert size={16} /><span>Windows may ask for administrator approval and may need a restart: choose Restart, not Shut down. Then open NanoMuck again and choose Resume setup.</span></div>
          {planned && <details className="runtime-plan" open ref={plan}><summary>Transparent installation plan</summary>{state?.commands.map((command, index) => <code key={index}>$ {command.join(" ")}</code>)}</details>}
          {state?.logs.length ? <details className="runtime-log" open={state.status === "failed" ? true : undefined}><summary>Setup log</summary><pre>{state.logs.join("\n")}</pre></details> : null}
          {props.toolchain?.checks?.length ? <ul className="runtime-checks" aria-label="Runtime health">{props.toolchain.checks.map((check) => <li key={check.id} className={check.ok ? "tt-ok" : "tt-bad"}><strong>{check.ok ? "✓" : "!"} {check.label}</strong><small>{check.detail}</small></li>)}</ul> : null}
          {props.toolchain && <div className="tool-grid">{props.toolchain.tools.map((tool) => <div className={tool.available ? "available" : "missing"} key={tool.id}><i>{tool.available ? <Check size={11} /> : "–"}</i><span>{tool.name}<small>{tool.domain.replaceAll("_", " ")}</small></span>{launchable.has(tool.id) && <button disabled={!tool.available || !props.canLaunchTools} title={!tool.available ? `${tool.name} is not available.` : !props.canLaunchTools ? "Open a project first." : undefined} onClick={() => props.onLaunchTool(tool.id as "xschem" | "magic" | "klayout" | "openroad")}>In IDE</button>}</div>)}</div>}
        </div>
        {besides && <div className="dialog-bar">
          <button onClick={review} disabled={Boolean(noPlan)} title={noPlan}>Review plan</button>
          <button onClick={props.onInstall} disabled={Boolean(blocked)} title={blocked}>{setupActionLabel(state)}</button>
        </div>}
      </div>
    </Modal>
  );
}
