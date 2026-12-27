import { Activity, ArrowRight, ChevronDown, Code2, Cpu, FileSearch, ListChecks, Menu as MenuIcon, Pencil, Play, Search, Settings, Wrench, type LucideIcon } from "lucide-react";
import type { NextState } from "../ide/nextStep";
import type { Enabled } from "../ide/commands";
import logo from "../logo.svg";
import { STAGES, stageLabel, type StageId, type StageMarks } from "../ide/stages";
import { Button, Chip, IconButton, Menu, type DisabledState, type MenuEntry } from "../ui";
import "./topbar.css";

const STAGE_ICONS: Record<StageId, LucideIcon> = { write: Code2, simulate: Activity, build: Cpu, review: ListChecks };
/** An answer that only opens something never carries the play icon: only the buttons that start a run look like they do. */
const OPEN_ICONS: Partial<Record<NextState, LucideIcon>> = { "build-failed": FileSearch, "simulation-failed": FileSearch, "edit-constraint": Pencil, "review-findings": ListChecks, "set-up-tools": Wrench, watching: Activity };

export interface TopBarProps {
  /** The open project, or none (the stage bar then stays out of the way). */
  project: { name: string; dirty: boolean } | null;
  /** The name of the project that is being opened, while none is open. */
  opening?: string | null;
  /** The menu button's entries (File, View, Help) and the project switcher's. Both come from the command registry. */
  menu: MenuEntry[];
  projectMenu: MenuEntry[];
  stage: StageId;
  marks: StageMarks;
  /** `true`, or why a stage cannot be chosen now. */
  stageReason: Enabled;
  onStage: (stage: StageId) => void;
  /** The split primary button: the next step it names (ide/nextStep.ts), why it cannot run, and the menu of the other runs. */
  primary: { label: string; reason: Enabled; onRun: () => void; menu: MenuEntry[]; starts?: boolean; state?: NextState };
  onSearch: () => void;
  onSettings: () => void;
}

/**
 * The one top bar (44 px, docs/UI_DESIGN_V2.md sections 2 and 3): brand mark, the menu button, the project switcher, the stage bar,
 * search, the split primary button and Settings. It holds no behaviour of its own; every entry is a registry command.
 */
export function TopBar({ project, opening, menu, projectMenu, stage, marks, stageReason, onStage, primary, onSearch, onSettings }: TopBarProps) {
  const name = project?.name ?? (opening ? `Opening ${opening}…` : "No project open");
  const cannotRun: DisabledState = primary.reason === true ? {} : { disabled: true, disabledReason: primary.reason };
  const PrimaryIcon = primary.starts === false ? (primary.state && OPEN_ICONS[primary.state]) || ArrowRight : Play;
  return <header className="topbar" data-testid="topbar">
    <div className="topbar-side">
      <img className="topbar-brand" src={logo} alt="NanoMuck" />
      <Menu label="Main menu" trigger={<MenuIcon size={16} aria-hidden="true" />} entries={menu} align="start" triggerClassName="topbar-icon" testId="app-menu" />
      {/* While a project is only being opened the button has another id: the release checks and the browser tests read the name of the open project here. */}
      <Menu label={`Project: ${name}${project?.dirty ? " (unsaved changes)" : ""}`} testId={!project && opening ? "project-opening" : "project-switcher"} align="start" triggerClassName="project-switcher" entries={projectMenu}
        trigger={<><span className="project-name">{name}</span>{project?.dirty && <span aria-hidden="true">•</span>}<ChevronDown size={14} aria-hidden="true" /></>} />
    </div>
    <nav className="stagebar" aria-label="Stages">
      {project && <ol>
        {STAGES.map(def => {
          const mark = marks[def.id];
          const active = stage === def.id;
          const blocked = stageReason !== true;
          const Icon = STAGE_ICONS[def.id];
          return <li key={def.id}>
            <button type="button" className="stage" data-testid={`stage-${def.id}`} data-mark={mark.status}
              aria-current={active ? "step" : undefined} aria-disabled={blocked ? true : undefined} aria-keyshortcuts={def.shortcut}
              aria-label={stageLabel(def, mark)} title={blocked ? stageReason : `${def.about} ${mark.detail} (${def.shortcut})`}
              onClick={() => { if (!blocked) onStage(def.id); }}>
              <Icon size={16} aria-hidden="true" />
              <span className="stage-name">{def.label}</span>
              {mark.status !== "none" && <Chip compact status={mark.status} label={mark.label} />}
            </button>
          </li>;
        })}
      </ol>}
    </nav>
    <div className="topbar-side topbar-end">
      <button type="button" className="topbar-search" data-testid="topbar-search" aria-label="Find an action" title="Find an action (Ctrl+Shift+P)" aria-keyshortcuts="Control+Shift+P" onClick={onSearch}>
        <Search size={14} aria-hidden="true" /><span className="topbar-search-text">Find an action</span><kbd>Ctrl+Shift+P</kbd>
      </button>
      <div className="split-primary" role="group" aria-label="Run">
        <Button variant="primary" size={36} icon={<PrimaryIcon size={14} aria-hidden="true" />} data-testid="primary-run" data-next={primary.state} onClick={primary.onRun} {...cannotRun}>{primary.label}</Button>
        <Menu label="More runs" trigger={<ChevronDown size={16} aria-hidden="true" />} entries={primary.menu} align="end" triggerClassName="split-primary-more" testId="primary-more" />
      </div>
      <IconButton label="Settings" icon={<Settings size={16} aria-hidden="true" />} onClick={onSettings} data-testid="settings-button" aria-keyshortcuts="Control+," />
    </div>
  </header>;
}
