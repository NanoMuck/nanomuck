/**
 * The commands of the signal browser and the accessible surface (W3b-2, docs/WAVEFORM_V2.md 3.3 Keyboard map): add signals `A`,
 * filter `/`, the values table `T` and the shortcut sheet `?`. They only ask the document's panels to open (`host.ui`); the
 * state they change lives in the document, not in the view. Registered in `index.ts` next to the slots of W4 and W5a.
 */
import { S } from "../../ui/strings";
import { KEYMAP } from "../keymap";
import { ENABLED, type Command, type CommandHost, type Enabled } from "./types";

const surface = (host: CommandHost): Enabled => (host.ui ? ENABLED : { ok: false, reason: S.unavailable });
// W5a: the values table also serves the analog document, whose model is `analog.model`.
const withModel = (host: CommandHost): Enabled => (host.model || host.analog?.model ? surface(host) : { ok: false, reason: S.disabled.noModel });

export const SURFACE_COMMANDS: readonly Command[] = [
  {
    id: "rows.add", title: S.cmd.addSignals, keys: KEYMAP["rows.add"], menu: [S.menu.rows, S.cmd.addSignals], modes: ["digital"],
    enabled: withModel, run: (host) => host.ui?.openSignals("list"),
  },
  {
    id: "rows.filter", title: S.cmd.filterSignals, keys: KEYMAP["rows.filter"], menu: [S.menu.rows, S.cmd.filterSignals], modes: ["digital"],
    enabled: withModel, run: (host) => host.ui?.openSignals("filter"),
  },
  {
    id: "view.table", title: S.cmd.table, keys: KEYMAP["view.table"], menu: [S.menu.view, S.cmd.table], modes: ["digital", "analog"],
    enabled: withModel, run: (host) => host.ui?.toggleTable(),
  },
  {
    id: "view.shortcuts", title: S.cmd.shortcuts, keys: KEYMAP["view.shortcuts"], menu: [S.menu.view, S.cmd.shortcuts], modes: ["digital", "analog"],
    enabled: surface, run: (host) => host.ui?.openShortcuts(),
  },
];
