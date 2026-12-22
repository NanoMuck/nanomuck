/**
 * The limit table of PRF-09 (docs/WAVEFORM_V2.md 3.3). The parsers read these values through `VcdParserOptions.limits`
 * and `OpenOptions.limits`, so a test can pass a smaller table and see each limit act without a gigabyte of input.
 *
 * What a parser does over a limit (all of it typed, none of it throws):
 *   maxSignals          Limit state M3 (`too-many-signals`), the parse stops
 *   maxScopeDepth       deeper scopes are flattened into the deepest allowed one, issue `depth-limit`
 *   maxNameLength       the name is cut, issue `name-limit`
 *   maxVectorWidth      the variable is skipped (its records are ignored), issue `width-limit`
 *   maxTokenBytes       the parse stops with the error `token-too-long`
 *   maxIssues           the first 100 issues are kept, the rest only counted
 *   maxFileBytes        Limit state M3 (`file-too-large`), the parse stops
 *   maxStringTableBytes further new strings are skipped (a skipped record), issue `skipped-line`
 *   maxAnalogRows/Columns, maxView*  belong to the CSV parser and the saved-view reader
 */
import type { WaveLimits } from "../model/types";

export const LIMITS: Readonly<WaveLimits> = Object.freeze({
  maxSignals: 500000,
  maxScopeDepth: 64,
  maxNameLength: 4096,
  maxVectorWidth: 65536,
  maxTokenBytes: 1048576,
  maxIssues: 100,
  maxFileBytes: 8 * 1024 * 1024 * 1024,
  maxStringTableBytes: 64 * 1024 * 1024,
  maxAnalogRows: 20000000,
  maxAnalogColumns: 512,
  maxViewBytes: 1048576,
  maxViewRows: 5000,
  maxViewMarkers: 200,
  maxViewString: 512,
});

/** The default table with some entries replaced (tests, and a host that lowers a limit). */
export function limitsWith(overrides: Partial<WaveLimits>): WaveLimits {
  return { ...LIMITS, ...overrides };
}
