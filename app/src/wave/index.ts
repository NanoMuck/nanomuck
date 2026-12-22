/** The public entry of the waveform viewer v2 (docs/WAVEFORM_V2.md 5.2): what the shell and the wrappers import. */
export { WaveDocument, deriveState, formatBytes, type WaveDocumentProps, type WaveEnv } from "./ui/WaveDocument";
export { createWaveStore, type WaveState, type WaveStore } from "./state/store";
export { COMMANDS, commandById, commandForKey, commandsFor, runCommand, type Command, type CommandHost } from "./state/commands";
export { changeTimes, parseAnalogCsv, parseVcd, valueAt } from "./compat";
export type { WaveFocusRequest, WaveSourceRef, WaveViewState } from "./model/types";
