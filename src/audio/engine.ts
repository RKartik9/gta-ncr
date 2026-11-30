import { type BankData, RATE, makeBank } from './engineSynth.ts';

export interface Bank {
  low: AudioBuffer;
  high: AudioBuffer;
  /** valve and injector clatter */
  mech: AudioBuffer;
  lowRpm: number;
  highRpm: number;
}

/**
 * Each kind of engine's sound is rendered once, in a worker: on the main thread a V12's took 70 ms and an
 * auto-rickshaw's 12, each a frozen frame the moment it was first needed (the first key press, the first bus).
 */
const ready = new Map<string, BankData>();
const asked = new Map<string, Promise<BankData>>();
const made = new WeakMap<BaseAudioContext, Map<string, Bank>>();
const keyOf = (cylinders: number, diesel: boolean) => `${cylinders}${diesel ? 'd' : ''}`;
let worker: Worker | null | undefined;
const waiting = new Map<string, (d: BankData) => void>();

function getWorker() {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./engineWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ key: string; data: BankData }>) => waiting.get(e.data.key)?.(e.data.data);
    worker.onerror = (e) => {
      console.warn('Engine sounds are made on the main thread: the worker failed', e.message);
      worker = null;
      // whatever was asked of it is made here instead
      for (const [key, done] of waiting) {
        const [cylinders, diesel] = [parseInt(key, 10), key.endsWith('d')];
        done(makeBank(cylinders, diesel));
      }
    };
  } catch {
    worker = null;
  }
  return worker;
}

/** Starts making this kind of engine's sound, if it is not made or on its way; resolves once it is. */
export function prepareBank(cylinders: number, diesel = false): Promise<BankData> {
  const key = keyOf(cylinders, diesel);
  let p = asked.get(key);
  if (p) return p;
  p = new Promise<BankData>((resolve) => {
    const done = (d: BankData) => {
      waiting.delete(key);
      ready.set(key, d);
      resolve(d);
    };
    const w = getWorker();
    if (!w) return done(makeBank(cylinders, diesel));
    waiting.set(key, done);
    w.postMessage({ key, cylinders, diesel });
  });
  asked.set(key, p);
  return p;
}

/** This kind of engine's sound for `ctx`, or null while it is still being made (it is asked for if it was not). */
export function bank(ctx: BaseAudioContext, cylinders: number, diesel = false): Bank | null {
  const key = keyOf(cylinders, diesel);
  let mine = made.get(ctx);
  if (!mine) made.set(ctx, (mine = new Map()));
  const have = mine.get(key);
  if (have) return have;
  const d = ready.get(key);
  if (!d) {
    void prepareBank(cylinders, diesel);
    return null;
  }
  const buffer = (data: Float32Array) => {
    const b = ctx.createBuffer(1, data.length, RATE);
    b.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
    return b;
  };
  const b: Bank = { low: buffer(d.low), high: buffer(d.high), mech: buffer(d.mech), lowRpm: d.lowRpm, highRpm: d.highRpm };
  mine.set(key, b);
  return b;
}

let serial = 0;

/**
 * One running engine. Its output is mono: connect it to the mix directly, or through a panner to place it.
 * Call set() as often as the game updates.
 */
export class EngineVoice {
  readonly out: GainNode;
  private srcs: AudioBufferSourceNode[];
  private lowGain: GainNode;
  private highGain: GainNode;
  private mechGain: GainNode;
  private filter: BiquadFilterNode;
  private mechFilter: BiquadFilterNode;
  private ctx: AudioContext;
  private b: Bank;

  constructor(ctx: AudioContext, b: Bank, destination: AudioNode) {
    this.ctx = ctx;
    this.b = b;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 0.65;
    this.mechFilter = ctx.createBiquadFilter();
    this.mechFilter.type = 'bandpass';
    this.mechFilter.Q.value = 0.45;
    this.lowGain = ctx.createGain();
    this.highGain = ctx.createGain();
    this.mechGain = ctx.createGain();
    // engines of one kind start at different points of their loops, so two side by side never beat in phase
    const offset = (serial++ * 0.618) % 1;
    this.srcs = [b.low, b.high, b.mech].map((buffer, i) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.loop = true;
      s.connect(i === 0 ? this.lowGain : i === 1 ? this.highGain : this.mechGain);
      s.start(0, offset * buffer.duration);
      return s;
    });
    this.lowGain.connect(this.filter);
    this.highGain.connect(this.filter);
    this.filter.connect(this.out);
    this.mechGain.connect(this.mechFilter).connect(this.out);
    this.out.connect(destination);
  }

  /**
   * `rpm`, `effort` 0..1 (how hard it is working: throttle and load), `pitch` a multiplier for the car's own
   * note and for Doppler, `level` the overall gain. `lag` is the smoothing in seconds.
   */
  set(rpm: number, effort: number, pitch: number, level: number, lag = 0.04) {
    const t = this.ctx.currentTime, b = this.b;
    // equal-power crossfade between the banks over the rev range
    const x = Math.min(1, Math.max(0, (rpm - b.lowRpm) / (b.highRpm - b.lowRpm)));
    const blend = x * x * (3 - 2 * x);
    this.srcs[0].playbackRate.setTargetAtTime((rpm / b.lowRpm) * pitch, t, lag);
    this.srcs[1].playbackRate.setTargetAtTime((rpm / b.highRpm) * pitch, t, lag);
    this.srcs[2].playbackRate.setTargetAtTime((rpm / b.lowRpm) * pitch, t, lag);
    this.lowGain.gain.setTargetAtTime(Math.cos(blend * Math.PI / 2), t, lag);
    this.highGain.gain.setTargetAtTime(Math.sin(blend * Math.PI / 2), t, lag);
    // on the throttle the exhaust opens up and gets louder; off it, it goes dull
    this.filter.frequency.setTargetAtTime((650 + rpm * 0.24 + effort * 1800) * pitch, t, lag);
    this.mechFilter.frequency.setTargetAtTime(1250 + rpm * 0.12, t, lag);
    this.mechGain.gain.setTargetAtTime(0.05 + effort * 0.05, t, lag);
    this.out.gain.setTargetAtTime(level * (0.45 + effort * 0.55), t, lag);
  }

  stop() {
    const t = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(0, t, 0.03);
    for (const s of this.srcs) s.stop(t + 0.2);
    setTimeout(() => this.out.disconnect(), 300);
  }
}
