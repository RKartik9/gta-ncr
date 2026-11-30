import { makeBank } from './engineSynth.ts';

// Renders engine sounds off the main thread (see bank() in engine.ts); the arrays are handed back, not copied.
self.onmessage = (e: MessageEvent<{ key: string; cylinders: number; diesel: boolean }>) => {
  const { key, cylinders, diesel } = e.data;
  const data = makeBank(cylinders, diesel);
  (self as unknown as Worker).postMessage({ key, data }, [data.low.buffer, data.high.buffer, data.mech.buffer]);
};
