/** The engine on the audio thread. */
import { BLOCK, Engine } from '../dsp/engine.ts';
import { handle, report } from './protocol.ts';
import type { ToEngine } from './protocol.ts';

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Blocks between reports to the UI: about 45 a second. */
const REPORT_EVERY = 8;

class TechnoLabProcessor extends AudioWorkletProcessor {
  private readonly engine = new Engine(sampleRate);
  private readonly l = new Float32Array(BLOCK);
  private readonly r = new Float32Array(BLOCK);
  private blocks = 0;
  private busy = 0;
  private busyBlocks = 0;
  private load = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToEngine>): void => handle(this.engine, e.data);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const L = out?.[0];
    if (!L) return true;
    const R = out[1] ?? L;
    const t0 = Date.now();
    for (let i = 0; i < L.length; i += BLOCK) {
      const n = Math.min(BLOCK, L.length - i);
      this.engine.process(this.l, this.r, n);
      L.set(n === BLOCK ? this.l : this.l.subarray(0, n), i);
      R.set(n === BLOCK ? this.r : this.r.subarray(0, n), i);
    }
    // The clock only ticks in milliseconds here, but over a few hundred blocks the average is sound.
    this.busy += Date.now() - t0;
    if (++this.busyBlocks >= 400) {
      this.load = this.busy / ((this.busyBlocks * L.length * 1000) / sampleRate);
      this.busy = 0;
      this.busyBlocks = 0;
    }
    if (++this.blocks % REPORT_EVERY === 0) {
      this.port.postMessage(report(this.engine, currentTime + L.length / sampleRate, this.load));
    }
    return true;
  }
}

registerProcessor('techno-lab', TechnoLabProcessor);
