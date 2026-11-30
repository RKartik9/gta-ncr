// Engine sound made from scratch: individual cylinder firings rendered into short loops at two engine speeds and
// crossfaded between, rather than one recording pitched up until it sounds like a toy. After the combustion synth
// in mrdoob's slop-newyork (https://github.com/mrdoob/slop-newyork, MIT, © mrdoob).
// Plain arrays only, no Web Audio: it runs in a worker (engineWorker.ts), off the frame.

/** The banks are made at one rate whatever the sound card's: a buffer source resamples as it plays. */
export const RATE = 48000;

export const bankSeed = (cylinders: number, diesel: boolean) => 0x6d6f746f + cylinders * 7919 + (diesel ? 1 : 0);

const random = (seed: number) => {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
};

/** Zero mean, then scaled to an RMS level without letting the peak past `ceiling`. */
function normalise(d: Float32Array, rms: number, ceiling = 0.9) {
  let mean = 0;
  for (const v of d) mean += v;
  mean /= d.length;
  let energy = 0, peak = 0;
  for (let i = 0; i < d.length; i++) {
    d[i] -= mean;
    energy += d[i] * d[i];
    peak = Math.max(peak, Math.abs(d[i]));
  }
  const k = Math.min(ceiling / Math.max(peak, 1e-4), rms / Math.max(Math.sqrt(energy / d.length), 1e-4));
  for (let i = 0; i < d.length; i++) d[i] *= k;
  return d;
}

export interface BankData {
  low: Float32Array;
  high: Float32Array;
  /** valve and injector clatter */
  mech: Float32Array;
  lowRpm: number;
  highRpm: number;
}

/**
 * Twenty four-stroke cycles of `cylinders` firings, each a sharp pressure pulse plus the exhaust's ring. Every
 * cylinder is a little stronger or later than the next, as a real one is: that unevenness is the engine's voice.
 * The pulse keeps its length in seconds whatever the speed, so the high bank is made at its own speed.
 */
export function makeBank(cylinders: number, diesel: boolean): BankData {
  const seed = bankSeed(cylinders, diesel);
  const rate = RATE, cycles = 20, lowRpm = 1200, highRpm = diesel ? 2400 : 3600;
  const mech = new Float32Array(Math.round((cycles * 120 / lowRpm) * rate));
  const r = random(seed);
  const strength = Array.from({ length: cylinders }, () => 0.83 + r() * 0.34);
  const late = Array.from({ length: cylinders }, () => (r() - 0.5) * 0.035);
  // big engines ring low; a single-cylinder auto-rickshaw rattles higher
  const ring = (diesel ? 93 : cylinders >= 8 ? 105 : cylinders === 6 ? 118 : cylinders === 1 ? 190 : 145) * (0.97 + r() * 0.06);
  const duration = Math.round(rate * (diesel ? 0.062 : cylinders === 1 ? 0.07 : 0.048));
  // the shape of a firing is the same every time: worked out once, not with four exponentials a sample (a bank
  // took a fifth of a second, and held up the frame that first needed it)
  const attack = new Float32Array(duration), release = new Float32Array(duration), tone = new Float32Array(duration);
  const burst = new Float32Array(duration), valve = new Float32Array(duration), valveTone = new Float32Array(duration);
  for (let k = 0; k < duration; k++) {
    const t = k / rate, vt = Math.max(0, t - 0.009);
    attack[k] = 1 - Math.exp(-t / 0.00065);
    release[k] = Math.exp(-t / 0.0022) - 0.36 * Math.exp(-t / 0.009);
    tone[k] = Math.sin(2 * Math.PI * ring * t) * 0.34;
    burst[k] = attack[k] * Math.exp(-t / (diesel ? 0.0036 : 0.0022));
    valve[k] = t > 0.009 ? Math.exp(-vt / 0.0016) * 0.35 : 0;
    valveTone[k] = Math.sin(vt * 14900) * 0.12;
  }

  const exhaust = (rpm: number, clatter?: Float32Array) => {
    const length = Math.round((cycles * 120 / rpm) * rate);
    const p = new Float32Array(length);
    const interval = length / (cycles * cylinders);
    // the same timing in both banks, so crossfading between them does not smear the beat
    const timing = random(seed), noise = random(seed ^ 0x65786861);
    for (let f = 0; f < cycles * cylinders; f++) {
      const c = f % cylinders;
      let i = (Math.round((f + late[c] + (timing() - 0.5) * 0.012) * interval) + length) % length;
      const s = strength[c] * (0.92 + timing() * 0.16);
      const decay = (diesel ? 0.019 : 0.012) * (0.95 + timing() * 0.1);
      let low = 0, tail = 1;
      // the ring dies away at this firing's own rate: exp(-t / decay), a step at a time
      const fade = Math.exp(-1 / (rate * decay)), body = diesel ? 0.5 : 0.28;
      for (let k = 0; k < duration; k++) {
        const white = noise() * 2 - 1;
        low += (white - low) * 0.16;
        p[i] += s * attack[k] * (release[k] + (tone[k] + low * body) * tail);
        if (clatter) clatter[i] += s * (white * burst[k] + valve[k] * (white * 0.65 + valveTone[k]));
        tail *= fade;
        if (++i === length) i = 0;
      }
    }
    return normalise(p, 0.3);
  };
  return { low: exhaust(lowRpm, mech), high: exhaust(highRpm), mech: normalise(mech, diesel ? 0.22 : 0.18, 0.85), lowRpm, highRpm };
}
