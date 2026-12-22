import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, TriangleAlert } from "lucide-react";
import type { Job, JobArtifact } from "../types";
import "./diagnostics.css";
import { Explain } from "./Prose";

// "Copy as command" (checklist UX-7): the exact argument list a run was started with, quoted for the
// shell the person will paste it into, with one button to copy it. The daemon records a run's
// commands as argument lists (job.commands, the pipeline record's `command`); this file only
// quotes and copies what was recorded. Three rules:
//
//   * exact: every argument is kept as it was recorded, and quoted so the shell reads it back as that
//     one argument (spaces, quotes, dollar signs, semicolons, accented letters and empty
//     arguments included). Nothing is added, reordered or shortened;
//   * no secrets: a value that is the value of a password, token or key flag, a NAME=value
//     assignment whose name says so, a credential in a URL or a well-known token format is replaced
//     by <secret> before anything is shown or copied, and the text says how many were hidden;
//   * honest about its limits: the working folder and the environment of the run are not part of the
//     record, and a command that ran inside the Linux runtime needs that runtime to be run again.

export type Shell = "powershell" | "bash";
export const SHELLS: readonly { id: Shell; label: string }[] = [
  { id: "powershell", label: "PowerShell" },
  { id: "bash", label: "bash" },
];
const SHELL_NAME: Record<Shell, string> = { powershell: "PowerShell", bash: "bash" };

// ------------------------------------------------------------------------------------ quoting

const POSIX_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;
// PowerShell's own quote characters: the ASCII one and the typographic ones its tokenizer also treats as
// single quotes (U+2018, U+2019, U+201A, U+201B). Inside '...' every one of them is doubled.
const PS_QUOTE = /['‘’‚‛]/g;
const PS_SAFE = /^[A-Za-z0-9_./\\:=+%-]+$/;

/** One argument as bash reads it back: bare when it is plain, otherwise in single quotes. */
export function quotePosix(argument: string): string {
  if (argument === "") return "''";
  if (POSIX_SAFE.test(argument)) return argument;
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/** One argument as PowerShell reads it back: bare when it is plain, otherwise in single quotes (literal there). */
export function quotePowerShell(argument: string): string {
  if (argument === "") return "''";
  if (argument !== "--" && PS_SAFE.test(argument)) return argument;
  return `'${argument.replace(PS_QUOTE, match => match + match)}'`;
}

/**
 * The whole command as one line for `shell`. In PowerShell a program name that needs quotes is called
 * with `&`, because a quoted string at the start of a line is only a string.
 */
export function commandLine(argv: readonly string[], shell: Shell): string {
  if (argv.length === 0) return "";
  if (shell === "bash") return argv.map(quotePosix).join(" ");
  const parts = argv.map(quotePowerShell);
  return `${parts[0].startsWith("'") ? "& " : ""}${parts.join(" ")}`;
}

// ------------------------------------------------------------------------------------ secrets

export const SECRET_MARK = "<secret>";
const STRONG_NAME = /(token|secret|passw(?:or)?d|pwd|passphrase|credential|api[-_]?key|access[-_]?key|private[-_]?key|secret[-_]?key|cookie|session[-_]?id|bearer)/i;
const WEAK_NAME = /(?:^|[-_.])(?:key|auth)$/i;
const TOKEN_FORMATS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
];
const BEARER = /\b(Bearer|Basic|Digest)(\s+)(?!<secret>)[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_CREDENTIALS = /(\b[A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/\s@:]+(?::[^/\s@]*)?@/g;
const FLAG = /^(--?[A-Za-z0-9_.-]+)(=([\s\S]*))?$/;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_.-]*)=([\s\S]*)$/;
const NOT_A_SECRET = new Set(["", "null", "none", "true", "false", SECRET_MARK, "***", "****", "*****", "undefined"]);

type NameKind = "strong" | "weak" | null;
function nameKind(name: string): NameKind {
  const bare = name.replace(/^-+/, "");
  if (STRONG_NAME.test(bare)) return "strong";
  return WEAK_NAME.test(bare) ? "weak" : null;
}
/** A value that does not look like a secret: absent, already masked, or a small number next to a name like `key`. */
function plainValue(value: string, kind: NameKind): boolean {
  const bare = value.trim().replace(/^["']|["']$/g, "").toLowerCase();
  return NOT_A_SECRET.has(bare) || (kind === "weak" && /^\d{1,4}$/.test(bare));
}

export interface MaskedCommand { argv: string[]; hidden: number }

/** `argv` with every secret value replaced by <secret>, and how many were replaced. Never reorders or drops an argument. */
export function maskSecrets(argv: readonly string[]): MaskedCommand {
  const out = [...argv];
  let hidden = 0;
  for (let index = 0; index < out.length; index += 1) {
    const argument = out[index];
    const flag = FLAG.exec(argument);
    if (flag) {
      const kind = nameKind(flag[1]);
      if (kind) {
        if (flag[2] !== undefined) {
          if (!plainValue(flag[3] ?? "", kind)) { out[index] = `${flag[1]}=${SECRET_MARK}`; hidden += 1; }
        } else {
          const next = out[index + 1];
          if (next !== undefined && !next.startsWith("-") && !plainValue(next, kind)) { out[index + 1] = SECRET_MARK; hidden += 1; index += 1; }
        }
      }
    } else {
      const assignment = ASSIGNMENT.exec(argument);
      const kind = assignment ? nameKind(assignment[1]) : null;
      if (assignment && kind && !plainValue(assignment[2], kind)) { out[index] = `${assignment[1]}=${SECRET_MARK}`; hidden += 1; }
    }
  }
  const scrubbed = out.map(argument => {
    let text = argument;
    const count = (pattern: RegExp, replacement: string | ((...match: string[]) => string)) => {
      text = text.replace(pattern, (...match: string[]) => {
        hidden += 1;
        return typeof replacement === "function" ? replacement(...match) : replacement;
      });
    };
    count(URL_CREDENTIALS, (_all, scheme) => `${scheme}<credentials>@`);
    count(BEARER, (_all, scheme, space) => `${scheme}${space}${SECRET_MARK}`);
    for (const pattern of TOKEN_FORMATS) count(pattern, SECRET_MARK);
    return text;
  });
  return { argv: scrubbed, hidden };
}

const FLAG_IN_TEXT = /(--?[A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|pwd|passphrase|api[-_]?key|access[-_]?key|private[-_]?key)[A-Za-z0-9_.-]*)(=|\s+)("[^"]*"|'[^']*'|[^\s"'-]\S*)/gi;
const ASSIGNMENT_IN_TEXT = /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY)[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/gi;

/**
 * The same rule for a command that was recorded as text (a step's command line as the tool wrote it): a value
 * after a secret-looking flag or name, a credential in a URL, a bearer token and a well-known token format
 * are replaced. Nothing else is touched, and how many were replaced is returned.
 */
export function maskText(text: string): { text: string; hidden: number } {
  let hidden = 0;
  let result = text;
  const swap = (pattern: RegExp, replacement: (...match: string[]) => string) => {
    result = result.replace(pattern, (...match: string[]) => { hidden += 1; return replacement(...match); });
  };
  swap(FLAG_IN_TEXT, (_all, flag, separator) => `${flag}${separator}${SECRET_MARK}`);
  swap(ASSIGNMENT_IN_TEXT, (_all, name) => `${name}=${SECRET_MARK}`);
  swap(URL_CREDENTIALS, (_all, scheme) => `${scheme}<credentials>@`);
  swap(BEARER, (_all, scheme, space) => `${scheme}${space}${SECRET_MARK}`);
  for (const pattern of TOKEN_FORMATS) swap(pattern, () => SECRET_MARK);
  return { text: result, hidden };
}

// --------------------------------------------------------------------------- the shell preference

const STORAGE_KEY = "nanomuck.copyShell";
const listeners = new Set<() => void>();
let chosen: Shell | null = null;
let stored = false;

/** The shell this PC most likely pastes into: PowerShell on Windows, bash elsewhere. */
export function detectShell(): Shell {
  const platform = typeof navigator === "undefined" ? "" : `${navigator.platform} ${navigator.userAgent}`;
  return /win/i.test(platform) && !/darwin/i.test(platform) ? "powershell" : "bash";
}

function readStored(): Shell | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "powershell" || value === "bash" ? value : null;
  } catch { return null; }                               // storage can be blocked: the choice then lasts for this page
}

function currentShell(): Shell {
  if (chosen === null) {
    if (!stored) { chosen = readStored(); stored = true; }
    if (chosen === null) return detectShell();
  }
  return chosen;
}

/** Choose the quoting style for every command shown on this page (and remember it for the next visit). */
export function setShell(shell: Shell): void {
  chosen = shell;
  stored = true;
  try { window.localStorage.setItem(STORAGE_KEY, shell); } catch { /* kept for this page only */ }
  for (const listener of [...listeners]) listener();
}

/** For tests: forget the choice so the next read looks at storage and the PC again. */
export function resetShell(): void {
  chosen = null;
  stored = false;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useShell(): [Shell, (shell: Shell) => void] {
  const shell = useSyncExternalStore(subscribe, currentShell, (): Shell => "bash");
  return [shell, setShell];
}

// ---------------------------------------------------------------------------------- the clipboard

/** True when the text was copied; false when the page may not (a blocked clipboard, an old webview). */
export async function copyToClipboard(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fall through to the older route */ }
  try {
    if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    return done;
  } catch { return false; }
}

type CopyState = "idle" | "copied" | "failed";

/** The copy action of one control: its state, cleared after a moment and whenever what is copied changes. */
export function useCopy(): { state: CopyState; copy: (value: string) => Promise<boolean>; reset: () => void } {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  const clear = useCallback(() => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clear(); }; }, [clear]);
  const reset = useCallback(() => { clear(); setState("idle"); }, [clear]);
  const copy = useCallback(async (value: string) => {
    clear();
    const done = await copyToClipboard(value);
    if (!alive.current) return done;
    setState(done ? "copied" : "failed");
    timer.current = window.setTimeout(() => { if (alive.current) setState("idle"); }, 4000);
    return done;
  }, [clear]);
  return { state, copy, reset };
}

// ---------------------------------------------------------------------------- the toggle and the text

function ShellToggle({ shell, onChange, name }: { shell: Shell; onChange: (shell: Shell) => void; name: string }) {
  return (
    <div className="cc-toggle" role="group" aria-label={`Quote ${name} for`}>
      {SHELLS.map(option => (
        <button key={option.id} type="button" className="cc-toggle-btn" aria-pressed={shell === option.id} onClick={() => onChange(option.id)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export interface CopyCommandProps {
  /** The recorded argument list. Nothing is shown for a missing or empty one. */
  argv: readonly string[] | null | undefined;
  /** What it is, for the accessible names ("the command of run asic-1"). */
  label?: string;
  /** Start with this quoting style instead of the page's choice. */
  shell?: Shell;
  /** Called after a successful copy with exactly what was copied. */
  onCopied?: (text: string, shell: Shell) => void;
}

/**
 * The exact command of a run, shown and copyable. The text is the recorded argument list quoted for
 * PowerShell or bash (the toggle is shared by every command on the page), secrets replaced.
 */
export function CopyCommand({ argv, label = "Command as run", shell: forced, onCopied }: CopyCommandProps) {
  const [chosenShell, choose] = useShell();
  const shell = forced ?? chosenShell;
  const { state, copy, reset } = useCopy();
  const textRef = useRef<HTMLPreElement>(null);
  const noteId = useId();
  const list = argv ?? [];
  const masked = maskSecrets(list);
  const text = commandLine(masked.argv, shell);
  const name = SHELL_NAME[shell];

  useEffect(() => { reset(); }, [text, reset]);          // a changed command or style is not "copied" yet
  if (list.length === 0) return null;

  const copyNow = async () => {
    const done = await copy(text);
    if (done) onCopied?.(text, shell);
    else if (textRef.current) {                           // the clipboard refused: leave the text selected to copy by hand
      const selection = window.getSelection();
      if (selection) { const range = document.createRange(); range.selectNodeContents(textRef.current); selection.removeAllRanges(); selection.addRange(range); }
    }
  };

  return (
    <div className="cc" data-shell={shell}>
      <div className="cc-head">
        <span className="cc-label">{label}</span>
        <ShellToggle shell={shell} onChange={choose} name={label.toLowerCase()} />
      </div>
      <pre className="cc-text" ref={textRef} tabIndex={0} aria-label={`${label}, quoted for ${name}`} aria-describedby={masked.hidden > 0 ? noteId : undefined}><code>{text}</code></pre>
      <div className="cc-actions">
        <button type="button" className="cc-copy" onClick={() => void copyNow()} aria-label={`Copy ${label.toLowerCase()} for ${name}`}>
          {state === "copied" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {state === "copied" ? "Copied" : "Copy command"}
        </button>
        <span className="cc-status" role="status" aria-live="polite" data-state={state}>
          {state === "copied" ? `Copied the ${name} command.` : state === "failed" ? "The clipboard is not available here. The command is selected: copy it with Ctrl+C." : ""}
        </span>
      </div>
      {masked.hidden > 0 && (
        <p className="cc-note" id={noteId}>
          <TriangleAlert size={12} aria-hidden="true" /> {masked.hidden === 1 ? "1 value was" : `${masked.hidden} values were`} hidden because {masked.hidden === 1 ? "it looks" : "they look"} like a secret ({SECRET_MARK}).
          Put the real value in yourself.
        </p>
      )}
    </div>
  );
}

/**
 * A command the tool itself recorded as text (one step of a build, as LibreLane wrote it), shown and copyable exactly
 * as recorded. It is not an argument list, so it is not re-quoted: it is already the tool's own command line.
 */
export function CopyText({ text, label = "Recorded command" }: { text: string; label?: string }) {
  const { state, copy, reset } = useCopy();
  const masked = maskText(text);
  const shown = masked.text.replace(/\s+$/, "");
  useEffect(() => { reset(); }, [shown, reset]);
  if (shown.trim() === "") return null;
  return (
    <div className="cc">
      <div className="cc-head"><span className="cc-label">{label}</span></div>
      <pre className="cc-text" tabIndex={0} aria-label={label}><code>{shown}</code></pre>
      <div className="cc-actions">
        <button type="button" className="cc-copy" onClick={() => void copy(shown)} aria-label={`Copy ${label.toLowerCase()}`}>
          {state === "copied" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {state === "copied" ? "Copied" : "Copy command"}
        </button>
        <span className="cc-status" role="status" aria-live="polite" data-state={state}>
          {state === "copied" ? "Copied the command." : state === "failed" ? "The clipboard is not available here. Select the text and copy it with Ctrl+C." : ""}
        </span>
      </div>
      {masked.hidden > 0 && (
        <p className="cc-note"><TriangleAlert size={12} aria-hidden="true" /> {masked.hidden === 1 ? "1 value was" : `${masked.hidden} values were`} hidden because {masked.hidden === 1 ? "it looks" : "they look"} like a secret ({SECRET_MARK}).</p>
      )}
    </div>
  );
}

export interface RecordedCommandsProps {
  /** A run's recorded commands, oldest first (job.commands). */
  commands: readonly (readonly string[])[] | null | undefined;
  /** Names the single command; several are numbered. */
  label?: string;
  /** Say, once, what the record does not hold. */
  note?: boolean;
}

/** Every recorded command of a run, each with its own copy button, and one button for all of them. */
export function RecordedCommands({ commands, label = "Command as run", note = true }: RecordedCommandsProps) {
  const [shell] = useShell();
  const { state, copy } = useCopy();
  const list = (commands ?? []).filter(argv => argv.length > 0);
  if (list.length === 0) return null;
  const all = list.map(argv => commandLine(maskSecrets(argv).argv, shell)).join("\n");
  return (
    <div className="cc-list" role="group" aria-label="Commands as run">
      {list.map((argv, index) => (
        <CopyCommand key={index} argv={argv} label={list.length > 1 ? `${label} ${index + 1} of ${list.length}` : label} />
      ))}
      {list.length > 1 && (
        <div className="cc-actions">
          <button type="button" className="cc-copy" onClick={() => void copy(all)} aria-label={`Copy all ${list.length} commands for ${SHELL_NAME[shell]}, one per line`}>
            <Copy size={13} aria-hidden="true" />{state === "copied" ? "Copied all" : `Copy all ${list.length}`}
          </button>
          <span className="cc-status" role="status" aria-live="polite" data-state={state}>
            {state === "copied" ? `Copied ${list.length} commands, one per line.` : state === "failed" ? "The clipboard is not available here." : ""}
          </span>
        </div>
      )}
      {note && (
        <p className="cc-note cc-limits">
          This is the argument list the service recorded. <Explain label="About this command" docs="runReview">Its folder and environment are not recorded. The
          tools live in the Linux runtime: run it in a NanoMuck terminal, or in PowerShell after <code>wsl.exe --distribution NanoMuck --</code> (<code>Wafersmith</code> or <code>SiliconBench</code>, if yours has that earlier name).</Explain>
        </p>
      )}
    </div>
  );
}

export interface SettingsDigestProps {
  /**
   * The `settingsDigest` a run recorded: a hash of the project settings it read. `null`: the record says there
   * is none (the run predates it). Left out: this view does not know, so it says nothing about it.
   */
  digest?: string | null;
  /** Shows the settings themselves; give it only when there is something to show. */
  onShow?: () => void;
  /** What the link says and opens. */
  showLabel?: string;
}

/** The settings digest of a run (short, full on hover) and the link to the exact settings. */
export function SettingsDigest({ digest, onShow, showLabel = "Show exact settings" }: SettingsDigestProps) {
  if (digest === undefined && !onShow) return null;                  // this view knows nothing about it, and has nothing to show
  return (
    <p className="cc-settings">
      {digest
        ? <>Settings digest <code title={digest}>{digest.length > 12 ? digest.slice(0, 12) : digest}</code>. </>
        : digest === null ? <>No digest of the settings was recorded for this run. </> : null}
      {onShow && <button type="button" className="cc-link" onClick={onShow}>{showLabel}</button>}
    </p>
  );
}

/** The artifact that holds the exact settings a run was started with (its generated configuration), when it kept one. */
export function settingsArtifact(job: Pick<Job, "generatedConfig" | "artifacts">): JobArtifact | null {
  const path = job.generatedConfig;
  if (!path) return null;
  const listed = (job.artifacts ?? []).find(artifact => artifact.path === path);
  if (listed) return listed;
  const name = path.split("/").at(-1) ?? path;
  return { name, path, mediaType: /\.json$/i.test(name) ? "application/json" : "text/plain" };
}

/**
 * The folder, relative to the project, a build's command was started in, when the record shows it: the command's last
 * argument is the name of the configuration file the run generated, and that file sits in the run's design folder.
 */
export function startedIn(job: Pick<Job, "commands" | "generatedConfig">): string | null {
  const config = job.generatedConfig;
  const last = (job.commands ?? []).at(-1)?.at(-1);
  if (!config || !last) return null;
  const slash = config.lastIndexOf("/");
  return config.slice(slash + 1) === last ? (slash >= 0 ? config.slice(0, slash) : ".") : null;
}

export type RecordedRun = Pick<Job, "commands" | "generatedConfig" | "artifacts" | "settingsDigest">;

export interface RunRecordDetailsProps<T extends RecordedRun> {
  job: T;
  /** Opens a file of the run in the output viewer: what "Show exact settings" does when the run kept its configuration. */
  onOpen?: (job: T, artifact: JobArtifact) => void;
  /** Start with the details open. */
  open?: boolean;
}

/**
 * How a run was started, for the person who wants to run it again by hand (UX-7): its commands exactly as
 * run, the digest of the settings it read, and a link to the settings themselves when the run kept them.
 * Closed to start with, so a list of runs stays a list.
 */
export function RunRecordDetails<T extends RecordedRun>({ job, onOpen, open }: RunRecordDetailsProps<T>) {
  const config = settingsArtifact(job);
  const folder = startedIn(job);
  const show = config && onOpen ? () => onOpen(job, config) : undefined;
  return (
    <details className="cc-record" open={open}>
      <summary>How this run was started</summary>
      <RecordedCommands commands={job.commands} />
      {(job.commands ?? []).every(argv => argv.length === 0) && <p className="cc-note">No command has been recorded for this run.</p>}
      {folder && <p className="cc-note">Started in <code>{folder}</code>. <Explain label="About the start folder" docs="runReview">It was started next to its configuration, inside the project folder. On Windows the build itself works on a scratch copy of it in the Linux runtime.</Explain></p>}
      <SettingsDigest digest={job.settingsDigest} onShow={show} showLabel={config ? `Show exact settings (${config.name})` : undefined} />
      {!config && job.settingsDigest && (
        <p className="cc-note">This run recorded a digest of its settings, not the settings. <Explain label="About the settings digest" docs="runReview">The project file holds today&apos;s settings, which may differ from the ones this run used.</Explain></p>
      )}
    </details>
  );
}
