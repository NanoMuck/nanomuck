// The one way an e2e or perf test reads the viewer's counters: the `data-wave-stats` attribute of the viewer root
// (docs/WAVEFORM_V2.md 5.6, PRF-04). Nothing is exposed on `window`, so tests never evaluate script in the page for it.
import type { Locator, Page } from "@playwright/test";
import { WAVE_STATS_ATTRIBUTE, parseWaveStats, type WaveStats } from "../../../src/wave/render/contract";

export type { WaveStats };

/** The stats of the first element that carries the attribute inside `scope`, or null while it is absent or invalid. */
export async function readWaveStats(scope: Page | Locator, selector = `[${WAVE_STATS_ATTRIBUTE}]`): Promise<WaveStats | null> {
  const attribute = await scope.locator(selector).first().getAttribute(WAVE_STATS_ATTRIBUTE, { timeout: 1000 }).catch(() => null);
  return parseWaveStats(attribute);
}

/** Polls the attribute until `ready` accepts the stats (the attribute updates at most four times a second). */
export async function waitForWaveStats(scope: Page | Locator, ready: (stats: WaveStats) => boolean, timeoutMs = 10_000): Promise<WaveStats> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const stats = await readWaveStats(scope);
    if (stats && ready(stats)) return stats;
    if (Date.now() > deadline) throw new Error(`data-wave-stats did not reach the expected state within ${timeoutMs} ms (last: ${JSON.stringify(stats)})`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
}
