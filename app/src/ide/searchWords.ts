/**
 * Other names of a command, by its id: what stands on a button that starts it, or that opens the same place. The search
 * (components/CommandPalette.tsx) puts the command first when such a name is typed in full, so that everything the big button can say
 * (`nextStep.ts`) is found. The test beside this file takes those texts from the code.
 */
export const OTHER_NAMES: Readonly<Record<string, readonly string[]>> = {
  "run.primary": ["Run simulation", "Simulate"], // the second: Run output
  "run.layout-c": ["C transient"],
  "run.layout-rc": ["RC transient"],
  "run.asic": ["Build chip", "Re-run build"],
  "run.timing": ["Check the timing", "Timing before layout"],
  "tools.timing": ["Look at the times", "Show the paths", "Show slowest path"],
  "file.add-files": ["Add your files"],
  "panel.go.pipeline": ["Watch build", "Watch timing check"],
  "panel.go.simulation": ["Watch simulation", "Watch layout check"],
  "view.runs": ["Watch run"],
  "view.problems": ["Review findings", "Review finding", "Open failing check", "See what stopped it"],
  "tools.run-review": ["Open evidence", "Show the early pins"],
  "panel.go.flow": ["Edit clock constraint"],
  "project.settings": ["Open project settings", "Open the list of files", "Open these settings", "Set up a test", "Set up the chip build"],
  "tools.magic": ["Draw in Magic"],
  "tools.runtime": ["Set up tools"],
  "tools.suite": ["Choose the tools"],
  "tools.characterization": ["Repeat failed check", "Open the proofs", "Open the clock review"],
  "tools.recheck": ["Ask again"],
  "view.design-health": ["Read again"],
  "tools.readiness": ["Retry connection", "Reconnecting"],
  "tools.tinytapeout": ["Open Tiny Tapeout", "Choose a fabrication target"],
  "tools.waferspace": ["Open wafer.space"],
  "tools.chip": ["Open chip planner"],
  "tools.microfabrication": ["Open microfabrication"],
  "tools.lint": ["Check the code"],
  "tools.layout": ["Check the layout", "Open C transient", "Open RC transient"],
};

/** The same command does something else in the Layout view, and there it has the title "Verify layout": it checks a drawing, it simulates nothing. */
const BY_TITLE: Readonly<Record<string, readonly string[]>> = { "Verify layout": ["DRC + Extract + LVS"] };

export const otherNames = (command: { id: string; label: string }): readonly string[] => BY_TITLE[command.label] ?? OTHER_NAMES[command.id] ?? [];
