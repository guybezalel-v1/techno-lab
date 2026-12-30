/** One mixer channel: voices, LFO, channel effects, sidechain, fader and sends. */
import { CHANNELS, CHANNEL_IDS } from '../core/types.ts';
import type { ChannelId } from '../core/types.ts';
import { getParam, LFO_RATES, PARAM_IDS, PARAM_INDEX as I } from '../core/params.ts';
import { hash01 } from '../core/rng.ts';
import { clamp, dbToGain, sin01, soft } from './basics.ts';
import type { Hit, ModBus, Voice } from './basics.ts';
import { ClapVoice, CymbalVoice, KickVoice, PercVoice, SnareVoice } from './drums.ts';
import { AcidVoice, RumbleVoice, SynthVoice } from './synths.ts';
import { FxVoice, SampleVoice } from './fx-voices.ts';
import type { SampleData } from './fx-voices.ts';
import { Band, Chorus, Compressor, Phaser } from './effects.ts';

export const BLOCK = 128;
export const MAX_EVENTS = 64;
const NP = PARAM_IDS.length;
const SPECS = PARAM_IDS.map((id) => getParam(id));
const STEPPED = SPECS.map((p) => p.curve === 'enum' || p.curve === 'int');

function makeVoices(ch: ChannelId, sr: number, seed: number): Voice[] {
  const many = (n: number, make: (i: number) => Voice): Voice[] => Array.from({ length: n }, (_, i) => make(i));
  const s = (i: number): number => (seed + 1) * 7919 + i * 104729;
  switch (ch) {
    case 'kick': return many(3, (i) => new KickVoice(sr, s(i)));
    case 'clap': return many(2, (i) => new ClapVoice(sr, s(i)));
    case 'snare': return many(3, (i) => new SnareVoice(sr, s(i)));
    case 'chh': return many(3, (i) => new CymbalVoice(sr, s(i)));
    case 'ohh': return many(2, (i) => new CymbalVoice(sr, s(i)));
    case 'ride': return many(3, (i) => new CymbalVoice(sr, s(i), true));
    case 'perc': return many(4, (i) => new PercVoice(sr, s(i)));
    case 'rumble': return many(1, () => new RumbleVoice(sr));
    case 'acid': return many(2, () => new AcidVoice(sr));
    case 'sub':
    case 'bass': return many(2, (i) => new SynthVoice(sr, s(i), true));
    case 'lead': return many(8, (i) => new SynthVoice(sr, s(i), false));
    case 'arp': return many(6, (i) => new SynthVoice(sr, s(i), false));
    case 'pad': return many(9, (i) => new SynthVoice(sr, s(i), false));
    case 'fx': return many(6, (i) => new FxVoice(sr, s(i)));
  }
}

const canTie = (v: Voice): v is SynthVoice | AcidVoice => v instanceof SynthVoice || v instanceof AcidVoice;

export class Strip {
  readonly id: ChannelId;
  readonly index: number;
  readonly L = new Float32Array(BLOCK);
  readonly R = new Float32Array(BLOCK);
  /** Knob values. */
  readonly P = new Float64Array(NP);
  /** Automation offsets in knob travel. */
  readonly A = new Float64Array(NP);
  /** Smoothed values in use right now. */
  readonly E = new Float64Array(NP);
  automated = false;
  mute = false;
  solo = false;
  /** Loudest sample since the meter was last read. */
  peak = 0;
  /** Set when something was triggered since the last read, for the UI lights. */
  hits = 0;

  // Events for the current block, in time order.
  count = 0;
  readonly evOff = new Int32Array(MAX_EVENTS);
  readonly evP = new Float64Array(MAX_EVENTS);
  readonly evV = new Float64Array(MAX_EVENTS);
  readonly evGate = new Float64Array(MAX_EVENTS);
  readonly evFlags = new Uint8Array(MAX_EVENTS);

  private readonly sr: number;
  private readonly voices: Voice[];
  private samplers: SampleVoice[] = [];
  private useSample = false;
  private readonly mono: boolean;
  private readonly choke: boolean;
  private readonly postFilter: boolean;
  private age = 0;
  private quiet = 0;
  private gainL = 0;
  private gainR = 0;
  private sendR = 0;
  private sendD = 0;
  private duckAmt = 0;
  private distLp = [0, 0];
  private fresh = true;
  private readonly mod: ModBus = { cut: new Float64Array(BLOCK / 32), pitch: new Float64Array(BLOCK / 32) };
  private readonly vol = new Float64Array(BLOCK / 32);
  private readonly pan = new Float64Array(BLOCK / 32);
  private readonly hit: Hit = { p: 60, v: 1, gate: 0, accent: false, slide: false, from: 60 };
  /** The chord being struck now and the one before it, so that chords can slide voice by voice. */
  private readonly chord: number[] = [];
  private readonly before: number[] = [];
  private struck = -1;
  private blocks = 0;
  private readonly filter = new Band();
  private readonly hp = new Band();
  private readonly lp = new Band();
  private readonly eq = [new Band(), new Band(), new Band(), new Band()];
  private readonly comp = new Compressor();
  private chorus: Chorus | null = null;
  private phaser: Phaser | null = null;

  constructor(id: ChannelId, sr: number) {
    this.id = id;
    this.index = CHANNEL_IDS.indexOf(id);
    this.sr = sr;
    this.voices = makeVoices(id, sr, this.index);
    this.mono = CHANNELS[id].kind === 'mono';
    this.choke = id === 'kick' || id === 'clap' || id === 'chh' || id === 'ohh';
    // Synth voices filter themselves; everything else shares one channel filter.
    this.postFilter = !(this.voices[0] instanceof SynthVoice || this.voices[0] instanceof AcidVoice || this.voices[0] instanceof RumbleVoice);
    for (let i = 0; i < NP; i++) this.P[i] = this.E[i] = SPECS[i]!.def;
  }

  get reduction(): number {
    return this.E[I.cmpT!]! < -0.1 ? this.comp.reduction : 0;
  }

  setSample(data: SampleData | null): void {
    this.useSample = data !== null;
    if (data) {
      if (!this.samplers.length) this.samplers = Array.from({ length: 6 }, () => new SampleVoice(this.sr));
      for (const v of this.samplers) if (v.data !== data) {
        v.active = false;
        v.data = data;
      }
      for (const v of this.voices) if (v.active) v.kill();
    } else for (const v of this.samplers) v.kill();
  }

  push(off: number, p: number, v: number, gate: number, accent: boolean, slide: boolean): void {
    if (this.count >= MAX_EVENTS) return;
    const k = this.count++;
    this.evOff[k] = off;
    this.evP[k] = p;
    this.evV[k] = v;
    this.evGate[k] = gate;
    this.evFlags[k] = (accent ? 1 : 0) | (slide ? 2 : 0);
  }

  releaseAll(): void {
    for (const v of this.voices) if (v.active) v.release();
    for (const v of this.samplers) if (v.active) v.release();
  }
  killAll(): void {
    for (const v of this.voices) if (v.active) v.kill();
    for (const v of this.samplers) if (v.active) v.kill();
  }

  private trigger(k: number): void {
    const hit = this.hit;
    hit.p = this.evP[k]!;
    hit.v = this.evV[k]!;
    hit.gate = this.evGate[k]!;
    hit.accent = (this.evFlags[k]! & 1) !== 0;
    hit.slide = (this.evFlags[k]! & 2) !== 0;
    this.quiet = 0;
    this.hits++;
    const pool: readonly Voice[] = this.useSample ? this.samplers : this.voices;
    if (!this.mono) {
      const when = this.blocks * BLOCK + this.evOff[k]!;
      if (when !== this.struck) {
        this.struck = when;
        this.before.length = 0;
        this.before.push(...this.chord);
        this.chord.length = 0;
      }
      hit.from = this.before[Math.min(this.chord.length, this.before.length - 1)] ?? hit.p;
      if (this.chord.length < 12) this.chord.push(hit.p);
    }

    if (this.mono && hit.slide) {
      for (const v of pool) if (canTie(v) && v.held) {
        v.tie(hit, this.E);
        return;
      }
    }
    if (this.mono || this.choke) for (const v of pool) if (v.active) v.kill();
    let voice: Voice | null = null;
    for (const v of pool) if (!v.active) {
      voice = v;
      break;
    }
    if (!voice) {
      voice = pool[0]!;
      for (const v of pool) if (v.age < voice.age) voice = v;
    }
    voice.age = ++this.age;
    voice.trigger(hit, this.E);
  }

  /** Move the smoothed values towards the knobs plus automation. */
  update(): void {
    const { P, A, E } = this;
    const k = this.fresh ? 1 : 0.34;
    this.fresh = false;
    for (let i = 0; i < NP; i++) {
      let target = P[i]!;
      if (this.automated && A[i] !== 0) target = offsetParam(i, target, A[i]!);
      if (STEPPED[i]) E[i] = target;
      else if (E[i] !== target) {
        const d = target - E[i]!;
        E[i] = Math.abs(d) < 1e-6 * (1 + Math.abs(target)) ? target : E[i]! + d * k;
      }
    }
  }

  /** pos is the musical position in steps at the start of the block. */
  private lfo(pos: number, sps: number, n: number): number {
    const E = this.E;
    const to = E[I.lfoTo!]! | 0;
    const { cut, pitch } = this.mod;
    const slots = Math.ceil(n / 32);
    if (to === 0) {
      for (let s = 0; s < slots; s++) cut[s] = pitch[s] = 0;
      return 0;
    }
    const steps = LFO_RATES[E[I.lfoRate!]! | 0]![1];
    const shape = E[I.lfoShape!]! | 0;
    const amt = E[I.lfoAmt!]!;
    for (let s = 0; s < slots; s++) {
      const cycle = (pos + (s * 32 + 16) * sps) / steps;
      const x = cycle - Math.floor(cycle);
      let v: number;
      if (shape === 0) v = sin01(x);
      else if (shape === 1) v = x < 0.25 ? 4 * x : x < 0.75 ? 2 - 4 * x : 4 * x - 4;
      else if (shape === 2) v = 2 * x - 1;
      else if (shape === 3) v = 1 - 2 * x;
      else if (shape === 4) v = x < 0.5 ? 1 : -1;
      else v = hash01(this.index, Math.floor(cycle), 77) * 2 - 1;
      cut[s] = to === 1 ? v * amt * 3 : 0;
      pitch[s] = to === 2 ? v * amt * amt * 12 : 0;
      this.vol[s] = to === 3 ? 1 - amt * (0.5 - 0.5 * v) : 1;
      this.pan[s] = to === 4 ? v * amt : 0;
    }
    return to;
  }

  /**
   * Render one block and add it to the buses.
   * audible already takes mute and solo into account.
   */
  process(
    n: number, pos: number, sps: number, audible: boolean, duck: Float32Array,
    mixL: Float32Array, mixR: Float32Array, revL: Float32Array, revR: Float32Array, dlyL: Float32Array, dlyR: Float32Array,
    sendRev: number, sendDly: number,
  ): void {
    const { L, R, E, sr } = this;
    const lfoTo = this.lfo(pos, sps, n);

    let live = this.count > 0;
    if (!live) for (const v of this.voices) if (v.active) { live = true; break; }
    if (!live) for (const v of this.samplers) if (v.active) { live = true; break; }
    if (!live) {
      this.quiet += n;
      // Effects may still be ringing; stop only when they have had time to finish.
      if (this.quiet > sr * 0.35) {
        L.fill(0, 0, n);
        R.fill(0, 0, n);
        return;
      }
    }
    L.fill(0, 0, n);
    R.fill(0, 0, n);

    let at = 0;
    for (let k = 0; k <= this.count; k++) {
      const stop = k < this.count ? Math.min(n, this.evOff[k]!) : n;
      if (stop > at) {
        for (const v of this.voices) if (v.active) v.render(L, R, at, stop, E, this.mod);
        for (const v of this.samplers) if (v.active) v.render(L, R, at, stop, E, this.mod);
        at = stop;
      }
      if (k < this.count) this.trigger(k);
    }
    this.count = 0;
    this.blocks++;

    if (this.postFilter || this.useSample) {
      const cut = E[I.cut!]!;
      const res = E[I.res!]!;
      const q = 0.707 * 2 ** (res * 4.2);
      if (lfoTo === 1) {
        for (let s = 0; s * 32 < n; s++) {
          this.filter.highCut(clamp(cut * 2 ** this.mod.cut[s]!, 40, 19000), sr, q);
          this.filter.process(L, R, Math.min(n, s * 32 + 32), s * 32);
        }
      } else if (cut < 19500 || res > 0.02) {
        this.filter.highCut(Math.min(cut, 19000), sr, q);
        this.filter.process(L, R, n);
      }
    }

    this.hp.lowCut(E[I.hp!]!, sr);
    this.hp.process(L, R, n);
    this.lp.highCut(E[I.lp!]!, sr);
    this.lp.process(L, R, n);
    this.eq[0]!.lowShelf(E[I.eq1f!]!, E[I.eq1g!]!, sr);
    this.eq[1]!.bell(E[I.eq2f!]!, E[I.eq2g!]!, E[I.eq2q!]!, sr);
    this.eq[2]!.bell(E[I.eq3f!]!, E[I.eq3g!]!, E[I.eq3q!]!, sr);
    this.eq[3]!.highShelf(E[I.eq4f!]!, E[I.eq4g!]!, sr);
    for (const band of this.eq) band.process(L, R, n);

    const sat = E[I.sat!]!;
    if (sat > 0.002) {
      const pre = 1 + sat * 5;
      const post = 1 / (1 + sat * 1.7);
      for (let i = 0; i < n; i++) {
        L[i] = soft(L[i]! * pre) * post;
        R[i] = soft(R[i]! * pre) * post;
      }
    }
    const dist = E[I.dist!]!;
    if (dist > 0.002) this.distort(n, dist);

    if (E[I.cmpT!]! < -0.1) {
      this.comp.process(L, R, n, sr, E[I.cmpT!]!, E[I.cmpR!]!, E[I.cmpA!]!, E[I.cmpL!]!, E[I.cmpG!]!);
    }
    const cho = E[I.cho!]!;
    if (cho > 0.002) {
      this.chorus ??= new Chorus(sr);
      this.chorus.process(L, R, n, sr, cho, E[I.choR!]!);
    }
    const pha = E[I.pha!]!;
    if (pha > 0.002) {
      this.phaser ??= new Phaser();
      this.phaser.process(L, R, n, sr, pha, E[I.phaR!]!);
    }

    // Fader, pan, width, sidechain and sends, all ramped across the block.
    const width = E[I.width!]!;
    const vol = audible ? dbToGain(E[I.vol!]!) * 10 ** (E[I.trim!]! / 20) : 0;
    const pan = clamp(E[I.pan!]! + (lfoTo === 4 ? this.pan[0]! : 0), -1, 1);
    const tL = vol * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const tR = vol * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const tRev = E[I.rev!]! ** 1.6 * sendRev;
    const tDly = E[I.dly!]! ** 1.6 * sendDly;
    const tDuck = E[I.duck!]!;
    const inv = 1 / n;
    let { gainL, gainR, sendR, sendD, duckAmt } = this;
    const dgL = (tL - gainL) * inv;
    const dgR = (tR - gainR) * inv;
    const dRev = (tRev - sendR) * inv;
    const dDly = (tDly - sendD) * inv;
    const dDuck = (tDuck - duckAmt) * inv;
    const trem = lfoTo === 3;
    let peak = this.peak;
    for (let i = 0; i < n; i++) {
      gainL += dgL;
      gainR += dgR;
      sendR += dRev;
      sendD += dDly;
      duckAmt += dDuck;
      let l = L[i]!;
      let r = R[i]!;
      if (width !== 1) {
        const m = (l + r) * 0.5;
        const s = (l - r) * 0.5 * width;
        l = m + s;
        r = m - s;
      }
      let g = 1 - duckAmt * duck[i]!;
      if (trem) g *= this.vol[i >> 5]!;
      l *= g * gainL;
      r *= g * gainR;
      L[i] = l;
      R[i] = r;
      mixL[i]! += l;
      mixR[i]! += r;
      revL[i]! += l * sendR;
      revR[i]! += r * sendR;
      dlyL[i]! += l * sendD;
      dlyR[i]! += r * sendD;
      const a = l < 0 ? -l : l;
      const b = r < 0 ? -r : r;
      if (a > peak) peak = a;
      if (b > peak) peak = b;
    }
    this.peak = peak;
    this.gainL = tL;
    this.gainR = tR;
    this.sendR = tRev;
    this.sendD = tDly;
    this.duckAmt = tDuck;
  }

  private distort(n: number, amount: number): void {
    const pre = 1 + amount * amount * 34 + amount * 4;
    const wet = Math.min(1, amount * 1.6);
    const post = 0.62 / (1 + amount * 0.35);
    const k = 1 - Math.exp((-Math.PI * 2 * (11000 - amount * 4500)) / this.sr);
    const lp = this.distLp;
    const bias = 0.08 * amount;
    const rest = bias - (bias * bias * bias) / 7;
    for (let c = 0; c < 2; c++) {
      const buf = c === 0 ? this.L : this.R;
      let z = lp[c]!;
      for (let i = 0; i < n; i++) {
        const x = buf[i]!;
        // A little asymmetry adds even harmonics; the clip itself is hard with rounded corners.
        const d = x * pre + bias;
        const y = (d > 1.1 ? 0.91 : d < -0.95 ? -0.83 : d - (d * d * d) / 7) - rest;
        z += (y - z) * k;
        buf[i] = x * (1 - wet) + z * post * wet;
      }
      lp[c] = z;
    }
  }
}

const NORM_SPECS = SPECS;
function offsetParam(i: number, value: number, offset: number): number {
  const p = NORM_SPECS[i]!;
  let n: number;
  if (p.curve === 'log') {
    n = Math.log(clamp(value, p.min, p.max) / p.min) / Math.log(p.max / p.min);
    return p.min * (p.max / p.min) ** clamp(n + offset, 0, 1);
  }
  if (p.curve === 'fader') {
    n = 1 - ((p.max - clamp(value, p.min, p.max)) / (p.max - p.min)) ** (1 / 1.5);
    return p.max - (p.max - p.min) * (1 - clamp(n + offset, 0, 1)) ** 1.5;
  }
  n = (value - p.min) / (p.max - p.min);
  const v = p.min + (p.max - p.min) * clamp(n + offset, 0, 1);
  return p.curve === 'lin' ? v : Math.round(v);
}
