/** Live performance effects on the master bus: filter, kills, repeat, gate, crush and tape stop. */
import { clamp, settle, Svf } from './basics.ts';

export interface PerfState {
  /** -1 closes a low-pass, 0 is open, 1 closes a high-pass. */
  filter: number;
  res: number;
  /** Loop length in steps. 0 is off. */
  repeat: number;
  /** Gate period in steps. 0 is off. */
  gate: number;
  crush: number;
  /** Throw the mix into the delay or the reverb. */
  echo: number;
  wash: number;
  stop: number;
  killLow: number;
  killMid: number;
  killHigh: number;
}

export const PERF_OFF: Readonly<PerfState> = {
  filter: 0, res: 0.35, repeat: 0, gate: 0, crush: 0, echo: 0, wash: 0, stop: 0, killLow: 0, killMid: 0, killHigh: 0,
};

export class PerfFx {
  state: PerfState = { ...PERF_OFF };
  private readonly sr: number;
  private filter = 0;
  private readonly fl = [new Svf(), new Svf()];
  private readonly fr = [new Svf(), new Svf()];
  private readonly lowL = new Svf();
  private readonly lowR = new Svf();
  private readonly highL = new Svf();
  private readonly highR = new Svf();
  private gLow = 1;
  private gMid = 1;
  private gHigh = 1;
  private readonly ringL: Float32Array;
  private readonly ringR: Float32Array;
  private readonly mask: number;
  private w = 0;
  private rep = 0;
  private repStart = 0;
  private repLen = 1;
  private repPos = 0;
  private repMix = 0;
  private gateEnv = 1;
  private holdL = 0;
  private holdR = 0;
  private holdN = 0;
  private tapeRate = 1;
  private tapePos = 0;
  private tapeMix = 0;

  constructor(sr: number) {
    this.sr = sr;
    const size = 2 ** Math.ceil(Math.log2(sr * 5));
    this.ringL = new Float32Array(size);
    this.ringR = new Float32Array(size);
    this.mask = size - 1;
    this.lowL.set(240, 0.62, sr);
    this.lowR.set(240, 0.62, sr);
    this.highL.set(2600, 0.62, sr);
    this.highR.set(2600, 0.62, sr);
  }

  process(L: Float32Array, R: Float32Array, n: number, pos: number, sps: number): void {
    const { state, sr, ringL, ringR, mask } = this;

    const wantLow = 1 - state.killLow;
    const wantMid = 1 - state.killMid;
    const wantHigh = 1 - state.killHigh;
    if (wantLow + wantMid + wantHigh < 2.999 || this.gLow + this.gMid + this.gHigh < 2.999) {
      const k = settle(0.02, sr);
      for (let i = 0; i < n; i++) {
        this.gLow += (wantLow - this.gLow) * k;
        this.gMid += (wantMid - this.gMid) * k;
        this.gHigh += (wantHigh - this.gHigh) * k;
        this.lowL.process(L[i]!);
        this.lowR.process(R[i]!);
        this.highL.process(L[i]!);
        this.highR.process(R[i]!);
        const a = this.lowL.lp;
        const b = this.lowR.lp;
        const c = this.highL.hp;
        const d = this.highR.hp;
        L[i] = a * this.gLow + c * this.gHigh + (L[i]! - a - c) * this.gMid;
        R[i] = b * this.gLow + d * this.gHigh + (R[i]! - b - d) * this.gMid;
      }
    }

    this.filter += (state.filter - this.filter) * 0.3;
    if (Math.abs(this.filter) > 0.015) {
      const x = Math.abs(this.filter);
      const low = this.filter < 0;
      const f = low ? 19000 * (90 / 19000) ** x : 22 * (7500 / 22) ** x;
      const q = 0.62 + state.res * 3.4 * Math.min(1, x * 3);
      for (let s = 0; s < 2; s++) {
        this.fl[s]!.set(f, s ? 0.62 : q, sr);
        this.fr[s]!.set(f, s ? 0.62 : q, sr);
      }
      const trim = 1 / (1 + state.res * 0.35);
      for (let i = 0; i < n; i++) {
        let l = L[i]!;
        let r = R[i]!;
        for (let s = 0; s < 2; s++) {
          const a = this.fl[s]!;
          const b = this.fr[s]!;
          a.process(l);
          b.process(r);
          l = low ? a.lp : a.hp;
          r = low ? b.lp : b.hp;
        }
        L[i] = l * trim;
        R[i] = r * trim;
      }
    }

    if (state.crush > 0.01) {
      const every = 1 + Math.floor(state.crush * state.crush * 26);
      const steps = 2 ** (12 - state.crush * 8.5);
      for (let i = 0; i < n; i++) {
        if (--this.holdN <= 0) {
          this.holdN = every;
          this.holdL = Math.round(L[i]! * steps) / steps;
          this.holdR = Math.round(R[i]! * steps) / steps;
        }
        L[i] = this.holdL;
        R[i] = this.holdR;
      }
    }

    if (state.gate > 0 || this.gateEnv < 0.999) {
      const k = settle(0.004, sr);
      for (let i = 0; i < n; i++) {
        const x = state.gate > 0 ? (pos + i * sps) / state.gate : 0;
        const open = state.gate <= 0 || x - Math.floor(x) < 0.5 ? 1 : 0;
        this.gateEnv += (open - this.gateEnv) * k;
        L[i]! *= this.gateEnv;
        R[i]! *= this.gateEnv;
      }
    }

    // Beat repeat loops the last complete slice on the grid, so it is in time the moment it is pressed.
    if (state.repeat !== this.rep) {
      if (state.repeat > 0) {
        const len = state.repeat;
        const seg = Math.floor(pos / len) * len;
        this.repLen = Math.max(32, Math.round(len / sps));
        this.repPos = Math.round((pos - seg) / sps) % this.repLen;
        this.repStart = this.w - this.repPos - this.repLen;
      }
      this.rep = state.repeat;
    }
    const wantRep = this.rep > 0 ? 1 : 0;
    const wantTape = state.stop > 0.5 ? 1 : 0;
    if (wantTape && this.tapeMix === 0) {
      this.tapeRate = 1;
      this.tapePos = this.w;
    }
    const mk = settle(0.006, sr);
    const edge = Math.min(180, this.repLen / 4);
    for (let i = 0; i < n; i++) {
      ringL[this.w & mask] = L[i]!;
      ringR[this.w & mask] = R[i]!;
      if (wantRep || this.repMix > 0.001) {
        this.repMix += (wantRep - this.repMix) * mk;
        const k = this.repStart + this.repPos;
        const e = clamp(Math.min(this.repPos, this.repLen - this.repPos) / edge, 0, 1);
        L[i] = L[i]! * (1 - this.repMix) + ringL[k & mask]! * e * this.repMix;
        R[i] = R[i]! * (1 - this.repMix) + ringR[k & mask]! * e * this.repMix;
        if (++this.repPos >= this.repLen) this.repPos = 0;
      }
      if (wantTape || this.tapeMix > 0.001) {
        this.tapeMix += (wantTape - this.tapeMix) * mk;
        if (this.tapeMix < 0.002 && !wantTape) this.tapeMix = 0;
        this.tapeRate = Math.max(0, this.tapeRate - 1 / (0.75 * sr));
        this.tapePos += this.tapeRate;
        const k = Math.floor(this.tapePos);
        const f = this.tapePos - k;
        const g = Math.min(1, this.tapeRate * 6);
        const l = (ringL[k & mask]! * (1 - f) + ringL[(k + 1) & mask]! * f) * g;
        const r = (ringR[k & mask]! * (1 - f) + ringR[(k + 1) & mask]! * f) * g;
        L[i] = L[i]! * (1 - this.tapeMix) + l * this.tapeMix;
        R[i] = R[i]! * (1 - this.tapeMix) + r * this.tapeMix;
      }
      this.w++;
    }
  }
}
