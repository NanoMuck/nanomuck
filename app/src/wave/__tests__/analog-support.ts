/** Signal generators of the analog tests (W1b): analytic references, so every expectation has a closed form. */

export function uniform(n: number, t0: number, t1: number): Float64Array {
  return Float64Array.from({ length: n }, (_, i) => t0 + ((t1 - t0) * i) / (n - 1));
}

export function sample(x: Float64Array, f: (t: number, i: number) => number): Float64Array {
  return Float64Array.from(x, (t, i) => f(t, i));
}

/** A logarithmic frequency grid with `perDecade` points per decade, both ends included. */
export function logGrid(f0: number, f1: number, perDecade: number): Float64Array {
  const n = Math.round(Math.log10(f1 / f0) * perDecade) + 1;
  return Float64Array.from({ length: n }, (_, k) => f0 * Math.pow(10, k / perDecade));
}

/** The step response of an RC low pass: 0 before `t0`, then v (1 - exp(-(t - t0) / tau)). */
export const rcStep = (tau: number, t0 = 0, v = 1) => (t: number): number => (t < t0 ? 0 : v * (1 - Math.exp(-(t - t0) / tau)));

/** The step response of an underdamped second-order system (zeta < 1), natural frequency `wn` rad/s, starting at `t0`. */
export function secondOrderStep(zeta: number, wn: number, t0 = 0): (t: number) => number {
  const wd = wn * Math.sqrt(1 - zeta * zeta);
  const phi = Math.acos(zeta);
  return (t) => (t <= t0 ? 0 : 1 - (Math.exp(-zeta * wn * (t - t0)) / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * (t - t0) + phi));
}

/** The analytic overshoot of the same system: exp(-pi zeta / sqrt(1 - zeta^2)). */
export const overshootOf = (zeta: number): number => Math.exp((-Math.PI * zeta) / Math.sqrt(1 - zeta * zeta));

/** A PWM wave of period `T`, high fraction `duty`, amplitude `v` and linear edges of duration `tr`. The 50 % points sit at `tr / 2` and `duty T + tr / 2`. */
export function pwm(T: number, duty: number, v: number, tr: number): (t: number) => number {
  return (t) => {
    const u = t - Math.floor(t / T) * T;
    if (u < tr) return (v * u) / tr;
    if (u < duty * T) return v;
    if (u < duty * T + tr) return v * (1 - (u - duty * T) / tr);
    return 0;
  };
}

/** The principal value of a phase in [-180, 180). */
export const wrapDeg = (p: number): number => ((((p + 180) % 360) + 360) % 360) - 180;

export const degrees = (radians: number): number => (radians * 180) / Math.PI;

export interface Bode { f: Float64Array; gainDb: Float64Array; phaseDeg: Float64Array }

/** A transfer function on a log grid: `h(f)` returns gain in dB and the TRUE (unwrapped) phase in degrees. */
export function bode(f: Float64Array, h: (f: number) => [gainDb: number, phaseDeg: number], principal = true): Bode {
  const gainDb = new Float64Array(f.length);
  const phaseDeg = new Float64Array(f.length);
  f.forEach((hz, i) => { const [g, p] = h(hz); gainDb[i] = g; phaseDeg[i] = principal ? wrapDeg(p) : p; });
  return { f, gainDb, phaseDeg };
}

export const db = (ratio: number): number => 20 * Math.log10(ratio);

/** The seeded random jitter of a grid: each step varies by +-`fraction` of the nominal step. */
export function jittered(n: number, t0: number, step: number, fraction: number, rnd: () => number): Float64Array {
  const t = new Float64Array(n);
  let at = t0;
  for (let i = 0; i < n; i++) { t[i] = at; at += step * (1 + fraction * (2 * rnd() - 1)); }
  return t;
}
