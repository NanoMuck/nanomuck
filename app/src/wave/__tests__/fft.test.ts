import { describe, expect, it } from "vitest";
import { fft, MAX_FFT, spectrum, windowOf, type SpectrumResult } from "../query/fft";
import { jittered, sample, uniform } from "./analog-support";
import { mulberry32 } from "./support";

// W1b-A8: radix-2 FFT, windows, the spectrum of an adaptive time base, fundamental and THD (MTH-03).

function must(result: SpectrumResult) {
  if (!result.ok) throw new Error(`spectrum failed: ${result.reason}`);
  return result;
}

const F = 1000;
const wave = (third = 0, phase = 0.4) => (t: number): number => Math.sin(2 * Math.PI * F * t + phase) + third * Math.sin(2 * Math.PI * 3 * F * t + 3 * phase);

describe("W1b-A8 transform", () => {
  it("W1b-A8: the FFT equals a direct DFT, keeps the energy (Parseval) and sends an impulse to a flat spectrum", () => {
    const rnd = mulberry32(2);
    const n = 64;
    const re = Float64Array.from({ length: n }, () => rnd() - 0.5);
    const im = Float64Array.from({ length: n }, () => rnd() - 0.5);
    const wantRe = new Float64Array(n);
    const wantIm = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      for (let j = 0; j < n; j++) {
        const angle = (-2 * Math.PI * k * j) / n;
        wantRe[k]! += re[j]! * Math.cos(angle) - im[j]! * Math.sin(angle);
        wantIm[k]! += re[j]! * Math.sin(angle) + im[j]! * Math.cos(angle);
      }
    }
    const energy = re.reduce((s, v, i) => s + v * v + im[i]! * im[i]!, 0);
    fft(re, im);
    for (let k = 0; k < n; k++) { expect(re[k]!).toBeCloseTo(wantRe[k]!, 9); expect(im[k]!).toBeCloseTo(wantIm[k]!, 9); }
    expect(re.reduce((s, v, i) => s + v * v + im[i]! * im[i]!, 0) / n).toBeCloseTo(energy, 9);
    const r = new Float64Array(16);
    const i = new Float64Array(16);
    r[0] = 1;
    fft(r, i);
    expect(Array.from(r)).toEqual(new Array(16).fill(1));
    expect(Array.from(i).every((v) => v === 0)).toBe(true);
    expect(() => fft(new Float64Array(6), new Float64Array(6))).toThrow(RangeError);
    expect(() => fft(new Float64Array(8), new Float64Array(4))).toThrow(RangeError);
  });

  it("W1b-A8: the periodic Hann window sums to n/2, the rectangular one to n", () => {
    expect(windowOf("hann", 1024).reduce((s, v) => s + v, 0)).toBeCloseTo(512, 9);
    expect(windowOf("rect", 1024).reduce((s, v) => s + v, 0)).toBe(1024);
    expect(windowOf("hann", 8)[0]).toBe(0);
  });

  it("W1b-A8: a 2^20-point transform runs (time recorded, not gated)", () => {
    const n = MAX_FFT;
    const re = Float64Array.from({ length: n }, (_, k) => Math.sin((2 * Math.PI * 1234 * k) / n));
    const im = new Float64Array(n);
    const t0 = performance.now();
    fft(re, im);
    console.log(`W1b-A8: 2^20-point FFT in ${(performance.now() - t0).toFixed(0)} ms`);
    expect(Math.hypot(re[1234]!, im[1234]!)).toBeCloseTo(n / 2, 3);
  });
});

describe("W1b-A8 spectrum", () => {
  it("W1b-A8: an irregularly sampled 1 kHz sine peaks within one bin of 1 kHz", () => {
    for (const seed of [1, 2, 3]) {
      const x = jittered(3000, 0, 20e-3 / 2999, 0.6, mulberry32(seed));
      const y = sample(x, wave());
      const s = must(spectrum(x, y, 0, x[x.length - 1]!));
      expect(s.n).toBe(8192);
      expect(Math.abs(s.fundamental.freq - F), `seed ${seed}`).toBeLessThanOrEqual(s.resolution);
      expect(Math.abs(s.freq[s.fundamental.bin]! - F)).toBeLessThanOrEqual(s.resolution);
      expect(Math.abs(s.fundamental.freq - F)).toBeLessThan(0.2 * s.resolution);
      expect(Math.abs(s.fundamental.amplitude - 1)).toBeLessThan(0.05);
      expect(s.resolution).toBeCloseTo(1 / s.span, 12);
    }
  });

  it("W1b-A8: a 5 % third harmonic reports THD 5 % +-0.5 % (irregular grid, both windows, whole and fractional periods)", () => {
    const cases: { window: "hann" | "rect"; periods: number }[] = [
      { window: "hann", periods: 10 }, { window: "rect", periods: 10 }, { window: "hann", periods: 10.37 }, { window: "hann", periods: 7.5 },
    ];
    for (const { window, periods } of cases) {
      const T = periods / F;
      const x = jittered(2500, 0, T / 2499, 0.5, mulberry32(11));
      const y = sample(x, wave(0.05));
      const s = must(spectrum(x, y, 0, x[x.length - 1]!, { window }));
      const where = `${window}, ${periods} periods`;
      expect(s.thd, where).not.toBeNull();
      expect(Math.abs(s.thd! - 0.05), where).toBeLessThan(0.005);
      expect(s.harmonics[0]!.order).toBe(2);
      const third = s.harmonics.find((h) => h.order === 3)!;
      expect(Math.abs(third.amplitude / s.fundamental.amplitude - 0.05), where).toBeLessThan(0.005);
    }
  });

  it("W1b-A8: a pure sine on a bin reads amplitude 1, a DC offset reads in bin 0, and the dB column is clipped at -200", () => {
    const x = uniform(2001, 0, 10e-3);
    const y = sample(x, (t) => 0.3 + Math.sin(2 * Math.PI * F * t));
    for (const window of ["hann", "rect"] as const) {
      const s = must(spectrum(x, y, 0, 10e-3 - 5e-6 * 0, { window }));
      expect(s.fundamental.amplitude, window).toBeCloseTo(1, 3);
      expect(s.amplitude[0]!, window).toBeCloseTo(0.3, 3);
      expect(s.db.every((v) => v >= -200)).toBe(true);
      expect(s.db[s.fundamental.bin]!).toBeCloseTo(0, 1);
      expect(s.harmonics.every((h) => h.amplitude < 1e-3)).toBe(true);
      expect(s.thd!).toBeLessThan(1e-3);
    }
    const flat = must(spectrum(x, sample(x, () => 0), 0, 10e-3));
    expect(flat.db[5]).toBe(-200);
    expect(flat.thd).toBeNull();
  });

  it("W1b-A8: N is the next power of two at or above twice the samples and never above 2^20; a bigger limit is not honoured", () => {
    const x = uniform(1000, 0, 1);
    const y = sample(x, (t) => Math.sin(2 * Math.PI * 5 * t));
    expect(must(spectrum(x, y, 0, 1)).n).toBe(2048);
    expect(must(spectrum(x, y, 0, 1, { maxN: 512 })).n).toBe(512);
    const big = uniform(600_000, 0, 1);
    const s = must(spectrum(big, sample(big, (t) => Math.sin(2 * Math.PI * 50 * t)), 0, 1));
    expect(s.n).toBe(1 << 20);
    expect(Math.abs(s.fundamental.freq - 50)).toBeLessThan(0.5);
    expect(must(spectrum(x, y, 0, 1, { maxN: 1 << 24 })).n).toBe(2048);
  });

  it("W1b-A8: a span with fewer than 4 samples, a span outside the data and a gap inside the span are typed failures", () => {
    const x = uniform(100, 0, 1);
    const y = sample(x, Math.sin);
    expect(spectrum(x, y, 0.5, 0.5)).toEqual({ ok: false, reason: "no-span" });
    expect(spectrum(x, y, 0.5, 0.52)).toEqual({ ok: false, reason: "no-span" });
    expect(spectrum(x, y, 5, 6)).toEqual({ ok: false, reason: "no-span" });
    const gappy = Float64Array.from(y);
    gappy[40] = NaN;
    expect(spectrum(x, gappy, 0, 1)).toEqual({ ok: false, reason: "no-data" });
    expect(spectrum(x, gappy, 0, 0.3).ok).toBe(true);
  });

  it("W1b-A8: a reversed span and a sweep that runs downwards give the same spectrum", () => {
    const x = uniform(1001, 0, 10e-3);
    const y = sample(x, wave(0.05));
    const forward = must(spectrum(x, y, 0, 10e-3));
    const reversed = must(spectrum(x, y, 10e-3, 0));
    const down = must(spectrum(Float64Array.from(x).reverse(), Float64Array.from(y).reverse(), 0, 10e-3));
    for (const other of [reversed, down]) {
      expect(other.n).toBe(forward.n);
      expect(other.thd!).toBeCloseTo(forward.thd!, 9);
      expect(other.fundamental.freq).toBeCloseTo(forward.fundamental.freq, 9);
    }
  });
});

describe("data-1 a DC offset is not a fundamental", () => {
  const MHZ = 1e6;
  const biased = (offset: number, amplitude: number) => (t: number): number => offset + amplitude * Math.sin(2 * Math.PI * MHZ * t + 0.3);

  it("data-1: 0.9 V of bias and 0.1 V of signal read 1 MHz, 0.1 V and no distortion with the Hann window", () => {
    const x = uniform(1001, 0, 10e-6);
    for (const [offset, amplitude] of [[0.9, 0.1], [0.1, 0.1], [-1.65, 0.01], [0.05, 0.1]] as const) {
      for (const window of ["hann", "rect"] as const) {
        const s = must(spectrum(x, sample(x, biased(offset, amplitude)), 0, 10e-6, { window }));
        const note = `${offset} V + ${amplitude} V, ${window}`;
        expect(s.fundamental.bin, note).toBe(10);
        expect(s.fundamental.freq / MHZ, note).toBeCloseTo(1, 3);
        expect(s.fundamental.amplitude / amplitude, note).toBeCloseTo(1, 2);
        expect(s.thd!, note).toBeLessThan(0.002);
        // The level taken out before the window is reported as DC, in bin 0 too.
        expect(s.dc, note).toBeCloseTo(offset, 4);
        expect(s.amplitude[0]!, note).toBeCloseTo(Math.abs(offset), 4);
        expect(s.amplitude[1]!, note).toBeLessThan(0.01 * amplitude);
      }
    }
  });

  it("data-1: the same on an irregular grid with a part period, and with a single period in the span", () => {
    const x = jittered(2000, 0, 10.37e-6 / 1999, 0.6, mulberry32(5));
    const s = must(spectrum(x, sample(x, biased(0.9, 0.1)), 0, x[x.length - 1]!));
    expect(Math.abs(s.fundamental.freq - MHZ)).toBeLessThan(0.2 * s.resolution);
    expect(Math.abs(s.fundamental.amplitude - 0.1)).toBeLessThan(0.003);
    expect(s.thd!).toBeLessThan(0.01);
    const one = uniform(401, 0, 1e-6);
    const single = must(spectrum(one, sample(one, biased(0.9, 0.1)), 0, 1e-6));
    expect(single.fundamental.bin).toBe(1);
    expect(single.fundamental.freq).toBeCloseTo(MHZ, 3);
    expect(single.fundamental.amplitude).toBeCloseTo(0.1, 4);
    // One period is narrower than the Hann window: its harmonics cannot be told apart, so none is claimed.
    expect(single.thd).toBeNull();
    expect(must(spectrum(one, sample(one, biased(0.9, 0.1)), 0, 1e-6, { window: "rect" })).thd!).toBeLessThan(0.002);
    const two = uniform(801, 0, 2e-6);
    const pair = must(spectrum(two, sample(two, biased(0.9, 0.1)), 0, 2e-6));
    expect(pair.fundamental.bin).toBe(2);
    expect(pair.fundamental.amplitude).toBeCloseTo(0.1, 4);
    expect(pair.thd!).toBeLessThan(0.002);
  });

  it("data-1: a flat trace has no fundamental amplitude and no THD", () => {
    const x = uniform(100, 0, 99e-7);
    const s = must(spectrum(x, sample(x, () => 1.8), 0, x[99]!));
    expect(s.fundamental.amplitude).toBe(0);
    expect(s.thd).toBeNull();
    expect(s.dc).toBeCloseTo(1.8, 12);
  });
});

describe("data-1 a span of few periods", () => {
  const MHZ = 1e6;
  const of = (periods: number, f: (t: number) => number, window: "hann" | "rect" = "hann") => {
    const x = uniform(1001, 0, periods / MHZ);
    return must(spectrum(x, sample(x, f), 0, periods / MHZ, { window }));
  };
  const turn = (t: number, order = 1): number => 2 * Math.PI * order * MHZ * t;
  const PHASES = [0, Math.PI / 2, 1, 2.5];

  it("data-1: under two periods of a clean sine, biased or not, give its frequency and amplitude and no THD", () => {
    for (const periods of [1.2, 1.4, 1.6, 1.7, 1.8, 1.9]) {
      for (const phase of PHASES) {
        for (const [offset, amplitude] of [[0.9, 0.1], [0, 1]] as const) {
          const s = of(periods, (t) => offset + amplitude * Math.sin(turn(t) + phase));
          const note = `${periods} periods, phase ${phase}, ${offset} V + ${amplitude} V`;
          expect(s.fundamental.freq / MHZ, note).toBeCloseTo(1, 4);
          expect(s.fundamental.amplitude / amplitude, note).toBeCloseTo(1, 4);
          expect(s.thd, note).toBeNull();
          expect(s.harmonics, note).toEqual([]);
        }
      }
    }
  });

  it("data-1: from two periods on, a clean sine reads no distortion at any length or phase", () => {
    for (const periods of [2, 2.2, 2.5, 2.8, 3.3, 3.5, 4.3, 5.5, 6.6, 7.4]) {
      for (const phase of PHASES) {
        const s = of(periods, (t) => 0.9 + 0.1 * Math.sin(turn(t) + phase));
        const note = `${periods} periods, phase ${phase}`;
        expect(s.fundamental.freq / MHZ, note).toBeCloseTo(1, 4);
        expect(s.fundamental.amplitude, note).toBeCloseTo(0.1, 4);
        expect(s.harmonics.map((h) => h.order), note).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
        expect(s.thd!, note).toBeLessThan(0.0005);
      }
    }
    // Longer spans are read from the peaks: the window's leakage stays under 0.5 %.
    for (const periods of [7.55, 8.55, 12.6]) expect(of(periods, (t) => 0.9 + 0.1 * Math.sin(turn(t) + 1)).thd!, `${periods} periods`).toBeLessThan(0.005);
  });

  it("data-1: a 5 % third harmonic reads 5 % in a short span, and nothing is counted twice", () => {
    for (const periods of [2, 2.5, 3, 3.5, 4.3, 5.5]) {
      const s = of(periods, (t) => 0.9 + 0.1 * Math.sin(turn(t) + 0.4) + 0.005 * Math.sin(turn(t, 3) + 1.2));
      const note = `${periods} periods`;
      expect(s.thd!, note).toBeCloseTo(0.05, 3);
      expect(s.harmonics.find((h) => h.order === 3)!.amplitude, note).toBeCloseTo(0.005, 4);
      expect(s.harmonics.find((h) => h.order === 2)!.amplitude, note).toBeLessThan(0.0003);
    }
    // Over exactly two periods a distortion pulls the fitted frequency just under two: the reading stays.
    for (const phase of [0.7, 1.57, 2.4, 5.2]) {
      const s = of(2, (t) => 0.4 + Math.sin(turn(t) + phase) + 0.05 * Math.sin(turn(t, 2) + 2 * phase + 0.9));
      expect(s.thd!, `second harmonic, phase ${phase}`).toBeCloseTo(0.05, 2);
    }
    // A square wave: odd harmonics at 1/k up to the ninth, sqrt(1/9 + 1/25 + 1/49 + 1/81) = 42.9 %.
    const square = of(2.37, (t) => ((t * MHZ) % 1 < 0.5 ? 1.8 : 0));
    expect(square.fundamental.freq / MHZ).toBeCloseTo(1, 2);
    expect(square.thd!).toBeCloseTo(0.429, 2);
  });

  it("data-1: the rectangular window reads a clean sine over a part period too", () => {
    for (const periods of [1.2, 2.5, 3.3]) {
      const s = of(periods, (t) => 0.9 + 0.1 * Math.sin(turn(t) + Math.PI / 2), "rect");
      expect(s.fundamental.freq / MHZ, `${periods}`).toBeCloseTo(1, 4);
      expect(s.thd!, `${periods}`).toBeLessThan(0.0005);
    }
  });

  it("data-1: a step or a ramp holds no sine: no THD is claimed", () => {
    for (const f of [(t: number) => 1.8 * (1 - Math.exp(-t * MHZ * 8)), (t: number) => t * MHZ]) {
      const x = uniform(1001, 0, 1 / MHZ);
      const s = must(spectrum(x, sample(x, f), 0, 1 / MHZ));
      expect(s.thd).toBeNull();
      expect(s.noThd).toBe("no-sine");
      expect(s.fundamental.freq).toBeCloseTo(MHZ, 3);
    }
  });

  it("data-1: the reason for a missing THD is named", () => {
    const sine = (t: number) => 0.9 + 0.1 * Math.sin(turn(t));
    expect(of(1.5, sine).noThd).toBe("short");
    expect(of(2.5, sine).noThd).toBeNull();
    expect(of(2.5, () => 1.8).noThd).toBe("flat");
    const x = uniform(41, 0, 5 / MHZ);
    expect(must(spectrum(x, sample(x, sine), 0, 5 / MHZ, { maxN: 16 })).noThd).toBe("no-harmonic");
  });
});

describe("data-1 a short span of a long trace with a ripple far above the signal", () => {
  // The fit reads a coarser grid than a long trace is resampled to (8192 and 2048 points). Points merely picked from it
  // would fold a ripple near a multiple of those counts, in cycles per span, onto the fundamental.
  const x = uniform(200_000, 0, 3e-3);
  const signal = (t: number): number => Math.sin(2 * Math.PI * 1000 * t + 0.4);

  it("data-1: the ripple does not change the fundamental's amplitude or frequency, and is no distortion", () => {
    for (const bin of [8189, 8192, 8195, 16387, 2051]) {
      for (const phase of [0, 1.9, 4]) {
        const s = must(spectrum(x, sample(x, (t) => signal(t) + 0.3 * Math.sin((2 * Math.PI * bin * t) / 3e-3 + phase)), 0, 3e-3));
        const note = `ripple at bin ${bin}, phase ${phase}`;
        expect(s.fundamental.bin, note).toBe(3);
        expect(s.fundamental.freq, note).toBeCloseTo(1000, 0);
        expect(Math.abs(s.fundamental.amplitude - 1), note).toBeLessThan(0.001);
        expect(s.thd!, note).toBeLessThan(0.001);
      }
    }
  });

  it("data-1: a clean long trace is still read exactly, with its offset", () => {
    const s = must(spectrum(x, sample(x, (t) => 0.7 + signal(t)), 0, 3e-3));
    expect(Math.abs(s.fundamental.amplitude - 1)).toBeLessThan(1e-8);
    expect(Math.abs(s.fundamental.freq - 1000)).toBeLessThan(1e-4);
    expect(s.thd!).toBeLessThan(1e-6);
  });
});
