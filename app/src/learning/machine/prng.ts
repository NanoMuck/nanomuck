// Small deterministic pseudo-random generator (mulberry32) for tests, fixtures and seeded generators.
// Never use Math.random in the course engines: every run must be reproducible from its seed.

export interface Rng {
  /** Next unsigned 32-bit integer. */
  u32(): number;
  /** Uniform integer in [min, max], both inclusive (max - min must stay below 2^32). */
  int(min: number, max: number): number;
  /** Uniform unsigned 16-bit word, 0..65535. */
  word(): number;
  /** Uniform signed 16-bit value, -32768..32767. */
  signed16(): number;
  /** A fair coin. */
  bool(): boolean;
  /** One element of a non-empty array. */
  pick<T>(items: readonly T[]): T;
}

/** Seeds are folded to an unsigned 32-bit integer; any finite integer is fine. */
export function createRng(seed: number): Rng {
  if (!Number.isFinite(seed)) throw new RangeError(`seed must be a finite number, got ${seed}`);
  let state = Math.trunc(seed) >>> 0;

  const u32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };

  const int = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`int(${min}, ${max}): need whole numbers with min <= max`);
    }
    const span = max - min + 1;
    return min + Math.floor((u32() / 4294967296) * span);
  };

  return {
    u32,
    int,
    word: () => u32() >>> 16,
    signed16: () => (u32() >>> 16) - 32768,
    bool: () => (u32() & 0x80000000) !== 0,
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError("pick() needs a non-empty array");
      return items[int(0, items.length - 1)];
    },
  };
}
