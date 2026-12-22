/**
 * The compatibility layer (docs/WAVEFORM_V2.md 5.2): the four legacy exports of the old viewers, on top of the new parsers and
 * with the legacy shapes, so code and tests that import them keep working: `parseVcd`, `valueAt` and `changeTimes` of
 * `components/WaveformViewer.tsx` and `parseAnalogCsv` of `components/AnalogWaveformViewer.tsx`. Both components re-export
 * them from here. The halves are `compat-digital.ts` (W1a) and `compat-analog.ts` (W1b).
 */
export { changeTimes, parseVcd, valueAt, type Signal, type Transition, type VcdData } from "./compat-digital";
export { parseAnalogCsv, type AnalogData, type AnalogTraceLegacy } from "./compat-analog";
