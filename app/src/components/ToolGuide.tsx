import { useMemo, useState } from "react";
import type { IdeCommand } from "./CommandPalette";
import { Modal } from "../ui";

/** One tool: when to reach for it, how to use it, where it lives, and the command that
 * opens it (a command-palette id, so the guide opens exactly what the palette does). */
export interface ToolEntry { name: string; command: string; when: string; how: string; where: string }
export interface ToolStage { title: string; tools: ToolEntry[] }

export const TOOL_STAGES: ToolStage[] = [
  { title: "1 · Find your way", tools: [
    { name: "Project overview", command: "view.overview", where: "Overview tab, or Menu button → Panels",
      when: "You open a project or come back to it.",
      how: "The Journey lists every check of the project with its state: passed, needs review, failed, out of date or not run. The row Next has the button for the next step." },
    { name: "Chip project guide", command: "tools.guide", where: "Search (Ctrl+Shift+P) → Chip project guide",
      when: "Your first chip, or you are unsure what comes next.",
      how: "Seven stages in order; a stage is done only when its evidence exists for the current files and settings." },
    { name: "Learn the IDE", command: "help.learn", where: "Start screen, or Menu button → Help",
      when: "You are new here, or you want to learn one part of the window.",
      how: "Short lessons. A strip below your work names one action at a time and sees by itself when it is done. You can skip, go back or close it at any time." },
    { name: "Learn: first gates from NAND", command: "tools.learning", where: "Start screen, or Search (Ctrl+Shift+P) → Learn: first gates",
      when: "You are new to digital logic, or want to see why every gate can be built from NAND.",
      how: "Small labs in your browser: edit HDL, toggle inputs, read the gate trace and the expected-versus-actual truth table. No project or runtime needed. The full 12-project course continues in the official Web IDE." },
    { name: "Command palette", command: "", where: "Ctrl+Shift+P, or “Find an action” in the top bar",
      when: "You know what you want to do but not where the button is.",
      how: "Type a few letters of the action (simulate, build, waveform, terminal…) and press Enter." },
  ] },
  { title: "2 · Write and understand the design", tools: [
    { name: "Find in files", command: "edit.find-files", where: "Ctrl+Shift+F",
      when: "You look for a signal, module or parameter across the project.",
      how: "Results open at the line. In the editor, hover a module or signal for its definition, F12 jumps to it." },
    { name: "Design hierarchy", command: "tools.hierarchy", where: "Ctrl+Shift+H, or search (Ctrl+Shift+P)",
      when: "You need to know which module instantiates what, or a build says an instance or port is wrong.",
      how: "Tree of instances with ports and connections; flags missing modules, unconnected inputs and unused modules, each opening the line." },
    { name: "Import RTL / FPGA → ASIC", command: "file.import", where: "Menu button → File → Import",
      when: "You already have Verilog or an FPGA project.",
      how: "Copies the sources in and proposes the top module, clock and constraints." },
    { name: "Project settings", command: "project.settings", where: "Click the project's name at the top → Project settings",
      when: "Before a build: clock period, process kit (PDK), die area, LibreLane parameters.",
      how: "Opens Project settings: every parameter with its unit and default. Changing one makes earlier results out of date. Applying never starts a run." },
    { name: "Quantised inference lab", command: "view.inference-open", where: "Search (Ctrl+Shift+P) → Quantised inference lab",
      when: "Your project is the inference MAC example: a small circuit for neural networks.",
      how: "Choose precision, rounding and lanes, then check the Verilog against its Python reference." },
    { name: "Design suite", command: "tools.suite", where: "Menu button → Panels → Design suite",
      when: "The project needs one exact tool version, a second simulator, timing without a chip build, or a digital signal in a circuit simulation.",
      how: "Its first row has a page for each part. Saving a tool choice makes earlier results out of date." },
    { name: "AI helper", command: "tools.suite", where: "Design suite → AI assistant",
      when: "You want a language model of your choice to read or draft code.",
      how: "You enter the address and key, tick the files and agree each time. The answer is unchecked text; it runs no tools. A change to a file needs your approval of the exact difference." },
  ] },
  { title: "3 · Check that it works (minutes, before hours)", tools: [
    { name: "Simulate", command: "run.primary", where: "F5, or the button in the top bar and its arrow",
      when: "After every RTL or testbench change, and always before a chip build.",
      how: "F5 runs the simulation, the circuit simulation or the layout check, whichever the project has. Compiler errors appear in Problems at the source line." },
    { name: "Run output", command: "panel.go.simulation", where: "Opens with a run, or Menu button → Panels → Run output",
      when: "A simulation fails and you want to read what it said.",
      how: "The messages of your testbench and of the simulator, in order. Look at the first error, not the last." },
    { name: "Waveforms", command: "tools.results", where: "Overview → Waveform, or Results",
      when: "You want to see when a signal changes, or why a test failed.",
      how: "Open the .vcd file of a run. Put the cursor on a moment and read every signal there. Cross-probe leads from a signal to the source." },
    { name: "Cross-probe", command: "tools.cross-probe", where: "Search (Ctrl+Shift+P) → Cross-probe",
      when: "You see a signal in one view and want to find it in another.",
      how: "Turn it on and choose a signal in a waveform, curve or drawing: the source opens, and Xschem or Magic marks the wire of the same name." },
    { name: "Characterization & signoff", command: "tools.characterization", where: "Overview → Verify & characterize",
      when: "You want more than one test run: lint, formal checks, CACE, Monte Carlo, every corner and temperature, timing paths or the checks of a target.",
      how: "Pick a check and run it. A card with Needs setup leads to the settings it needs. Each run is recorded and appears in Results." },
  ] },
  { title: "4 · Turn it into a chip", tools: [
    { name: "wafer.space target", command: "tools.waferspace", where: "Overview → Target, or search (Ctrl+Shift+P)",
      when: "A whole GF180 die: choose the slot, place SRAM macros, mark asynchronous inputs, get the GDS.",
      how: "Edits are checked as you make them: blocks that do not fit turn red and Save stays off until they fit. Save, then Build chip." },
    { name: "Tiny Tapeout target", command: "tools.tinytapeout", where: "Overview → Target, or search (Ctrl+Shift+P)",
      when: "A small design on a shared Tiny Tapeout tile.",
      how: "Checks the tile interface, builds, runs the tile checks and exports the submission files." },
    { name: "Chip & pads", command: "tools.chip", where: "Search (Ctrl+Shift+P) → Chip & pads",
      when: "Your own chip without a fab template: pin-out, ESD pads, pad ring.",
      how: "Assign each port to a pad; the plan is checked and fed to the build." },
    { name: "Build ASIC", command: "run.asic", where: "The button in the top bar and its arrow, or the ASIC flow panel",
      when: "Simulation passes and the target settings are valid. Big designs take hours.",
      how: "From Verilog to a layout (GDS) with LibreLane. The result is accepted only when every required check passes." },
    { name: "ASIC flow", command: "view.flow-open", where: "Menu button → Panels → ASIC flow",
      when: "You set up a chip build, watch it, or read whether it was accepted.",
      how: "The main settings, the current step, and afterwards the list of checks with its numbers." },
    { name: "RTL to GDS pipeline", command: "view.pipeline-open", where: "Menu button → Panels → RTL to GDS pipeline",
      when: "You want to see what each stage did: gates, floorplan, placement, clock, wires, checks.",
      how: "Every stage from the sources to the finished layout, with its state, its numbers and what to try. A stage opens its files." },
    { name: "Inspect steps", command: "run.steps", where: "ASIC flow panel → Inspect steps, or Problems → History → Steps",
      when: "While a build runs (live log of the current step), or to see why it failed.",
      how: "Every LibreLane step with its log, reports and outputs; DRC findings open their locations." },
    { name: "Build experiments", command: "run.experiments", where: "Search (Ctrl+Shift+P) → Build experiments",
      when: "You want to try several clock periods or utilisations and compare.",
      how: "Define variants, run them, compare timing and area side by side." },
  ] },
  { title: "5 · Review the results", tools: [
    { name: "Problems", command: "view.problems", where: "Ctrl+Shift+M, or the two numbers in the bar at the bottom",
      when: "Anything is red or yellow, or before you trust a result.",
      how: "Every finding in one list with what to try next; click one to open where it lives. A finding to look at can be accepted with a reason." },
    { name: "Runs and comparison", command: "view.runs", where: "Problems panel → History",
      when: "A build got better or worse and you want to know why.",
      how: "Every run, newest first. “vs previous” lists changed parameters, files, timing, area and checks." },
    { name: "Results", command: "tools.results", where: "Results tab, or Menu button → Panels",
      when: "You want a file a run produced: waveform, netlist, report, layout.",
      how: "Search and filter outputs of every run; Split → keeps one beside your code. A file existing is not a passed check: the Overview says that." },
    { name: "Run review", command: "tools.run-review", where: "Results → Run review, or search (Ctrl+Shift+P)",
      when: "One run failed or has warnings, and you want all its findings in one place.",
      how: "Views for checks, violations, events, metrics and reports. Messages that this version knows from recorded runs stand in a group of their own, each with its reason." },
    { name: "Improve design", command: "view.design-health", where: "Menu button → Panels → Improve design",
      when: "A build left blockers and you do not know where to start.",
      how: "Each finding with where to look, what can be changed and how to check it. Some repairs show the exact difference first. Nothing changes without your yes." },
    { name: "Share project", command: "file.share", where: "Menu button → File → Share project…",
      when: "You give the project to somebody or want a copy of its files.",
      how: "Makes a ZIP of the files that the project needs. Check the list for secrets first. Old runs are not in it." },
    { name: "KLayout", command: "tools.klayout", where: "Search (Ctrl+Shift+P) → Open klayout",
      when: "Look at a GDS, DRC markers or fill.", how: "Opens in the workspace with the project's technology where one applies." },
    { name: "Magic", command: "tools.magic", where: "Search (Ctrl+Shift+P) → Open magic",
      when: "Edit or DRC-check layout cells.", how: "Native Magic inside the workspace; saved files stay in the project." },
    { name: "OpenROAD GUI", command: "tools.openroad", where: "Search (Ctrl+Shift+P) → Open openroad",
      when: "Look at placement, routing or a timing path of a build.", how: "Opens the design database of a finished step." },
    { name: "xschem", command: "tools.xschem", where: "Search (Ctrl+Shift+P) → Open xschem",
      when: "Draw or edit an analog schematic.", how: "Native xschem with the PDK's symbols." },
  ] },
  { title: "6 · Under the hood", tools: [
    { name: "Setup and health", command: "tools.readiness", where: "Menu button → Help → Setup and health",
      when: "Something does not start, or you want to know what is ready on this PC.",
      how: "Asks the app, the service, Linux, the tools and the process kits, one after the other, and names the first thing to repair." },
    { name: "Diagnostics bundle", command: "tools.diagnostics-bundle", where: "Menu button → Help → Create a diagnostic report",
      when: "You report a bug.",
      how: "Writes a ZIP on this PC. You see what is in it before you save it. Nothing is sent." },
    { name: "Updates", command: "tools.updates", where: "Search (Ctrl+Shift+P) → Updates, or Settings",
      when: "You want to know whether a newer version exists, or how NanoMuck looks for it.",
      how: "Looks only when you ask, or as you set it. Projects and runs stay." },
    { name: "Terminal", command: "terminal.new", where: "Ctrl+Shift+` for a new one, Ctrl+` to show or hide the panel",
      when: "You want to run a tool yourself or look at files the IDE does not show.",
      how: "A Linux shell inside the NanoMuck runtime, started in your project folder. Type sb-help for where things are, sb-ps for what is running." },
    { name: "Runtime setup", command: "tools.runtime", where: "Status bar runtime item, or search (Ctrl+Shift+P)",
      when: "A tool is missing, a health check fails, or after updating NanoMuck.",
      how: "Installs or repairs the Linux runtime and EDA tools; Repair checks everything again." },
    { name: "Process nodes", command: "tools.nodes", where: "Search (Ctrl+Shift+P) → Process nodes",
      when: "Choosing a PDK.", how: "Lists every installed node and what NanoMuck supports on it." },
    { name: "Microfabrication process", command: "tools.microfabrication", where: "Search (Ctrl+Shift+P) → Microfabrication process",
      when: "Exploring a thin-film resistor, or an array of resistor variants (test coupon), on a lab process profile.",
      how: "Process facts, one device, or a test coupon with a measurement map; exports are recorded review packages. Exploratory only: not fabrication approval." },
    { name: "MNT workbench", command: "tools.microfabrication", where: "Microfabrication process → 04 · MNT workbench",
      when: "You plan a small cleanroom device: films, optics, membranes, lithography, etching, or you evaluate measurements.",
      how: "Calculators that show formula, limits and source, and a process plan. It helps you plan; your lab decides what may be made." },
  ] },
];

/** “Which tool when”: every tool by the stage of the work, with when, how and where, and a
 * button that runs the same command as the palette (off, with the reason, when the project
 * does not support it). */
export function ToolGuide({ commands, onOpenPalette, onClose }: { commands: IdeCommand[]; onOpenPalette: () => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const byId = useMemo(() => new Map(commands.map((command) => [command.id, command])), [commands]);
  const needle = query.trim().toLowerCase();
  const stages = TOOL_STAGES.map((stage) => ({ ...stage, tools: stage.tools.filter((tool) =>
    !needle || `${tool.name} ${tool.when} ${tool.how} ${tool.where}`.toLowerCase().includes(needle)) }))
    .filter((stage) => stage.tools.length);
  const open = (tool: ToolEntry) => {
    onClose();
    if (!tool.command) onOpenPalette(); else byId.get(tool.command)?.run();
  };
  return <Modal open title="Which tool when" size={880} onClose={onClose}><div className="project-settings tool-guide">
    <div className="dialog-bar"><small>The usual order: write → simulate → target settings → build → inspect and fix → review results. Each tool says when to use it, how, and where to find it.</small></div>
    <div className="runtime-body">
      <input className="tool-guide-search" aria-label="Search tools" placeholder="Search: waveform, timing, SRAM, terminal…" value={query} onChange={(event) => setQuery(event.target.value)} autoFocus />
      {stages.length === 0 && <p className="muted">No tool matches “{query}”. Try the command palette (Ctrl+Shift+P).</p>}
      {stages.map((stage) => <section key={stage.title} className="tool-guide-stage"><h4>{stage.title}</h4>
        {stage.tools.map((tool) => {
          const command = tool.command ? byId.get(tool.command) : undefined;
          const available = !tool.command || (command !== undefined && command.enabled !== false);
          return <article key={tool.name} className="tool-guide-entry">
            <div className="tool-guide-head"><b>{tool.name}</b>
              <button disabled={!available} title={available ? undefined : "Not available for this project (or nothing to show yet)"} onClick={() => open(tool)}>{available ? "Open" : "Not available here"}</button></div>
            <dl><dt>When</dt><dd>{tool.when}</dd><dt>How</dt><dd>{tool.how}</dd><dt>Where</dt><dd>{tool.where}</dd></dl>
          </article>;
        })}
      </section>)}
    </div>
  </div></Modal>;
}
