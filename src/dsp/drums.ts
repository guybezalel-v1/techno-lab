/** Drum voices, modelled on analogue drum machines of the TR-909 generation. */
import { Adsr, clamp, decayCoef, Noise, sin01, soft, Svf } from './basics.ts';
import type { Hit, ModBus, Voice } from './basics.ts';
import { PARAM_INDEX as I } from '../core/params.ts';

const TUNE = I.tune!, VSENS = I.vsens!, ATK = I.atk!, DEC = I.dec!, SUS = I.sus!, REL = I.rel!;
const PUNCH = I.punch!, SWEEP = I.sweep!, CLICK = I.click!, DRIVE = I.drive!;
const SPREAD = I.spread!, SNAP = I.snap!, METAL = I.metal!, MODEL = I.model!, BEND = I.bend!;

const level = (hit: Hit, P: Float64Array): number => {
  const v = hit.accent ? Math.min(1, hit.v * 1.2) : hit.v;
  const s = P[VSENS]!;
  return 1 - s + s * v * v;
};

abstract class DrumVoice implements Voice {
  active = false;
  age = 0;
  protected readonly sr: number;
  protected readonly env = new Adsr();
  protected readonly noise: Noise;
  protected amp = 1;
  protected gate = 0;

  constructor(sr: number, seed: number) {
    this.sr = sr;
    this.noise = new Noise(seed);
  }
  abstract trigger(hit: Hit, P: Float64Array): void;
  abstract render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void;

  protected start(hit: Hit, P: Float64Array, hold = 0, decScale = 1): void {
    this.active = true;
    this.amp = level(hit, P);
    this.gate = hit.gate;
    this.env.reset();
    this.env.set(this.sr, P[ATK]!, P[DEC]! * decScale, P[SUS]!, P[REL]!, hold);
    this.env.on();
  }
  /** Advance the gate; sustained sounds release when the note ends. */
  protected tick(samples: number, P: Float64Array): void {
    if (this.gate > 0) {
      this.gate -= samples;
      if (this.gate <= 0 && P[SUS]! > 0.001) this.env.off();
    }
  }
  release(): void {
    this.env.off();
  }
  kill(): void {
    this.env.kill(this.sr);
  }
}

/** Sine body with a two-stage pitch drop, click transient and overdrive. */
export class KickVoice extends DrumVoice {
  private ph = 0;
  private f0 = 50;
  private e1 = 0;
  private e2 = 0;
  private k1 = 0.99;
  private k2 = 0.99;
  private ck = 0;
  private ckk = 0.9;
  private lp = 0;
  private dc = 0;

  trigger(hit: Hit, P: Float64Array): void {
    const punch = P[PUNCH]!;
    const dec = P[DEC]!;
    this.start(hit, P, Math.min(0.07, dec * 0.16));
    this.ph = 0;
    this.f0 = 49 * 2 ** ((P[TUNE]! + hit.p - 60) / 12);
    this.e1 = 6 + punch * punch * 46;
    this.e2 = 0.35 + punch * 3.4;
    this.k1 = decayCoef(0.0022 + punch * 0.0016, this.sr);
    this.k2 = decayCoef(P[SWEEP]! * 0.55, this.sr);
    this.ck = P[CLICK]! * (0.35 + 0.65 * hit.v);
    this.ckk = decayCoef(0.0019, this.sr);
    this.lp = 0;
    this.dc = 0;
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void {
    const drive = P[DRIVE]!;
    const pre = 1 + drive * drive * 22 + drive * 1.5;
    const post = 0.92 / (1 + drive * 0.12);
    const bias = drive * 0.18;
    const biasOut = soft(bias * pre);
    const inv = 1 / this.sr;
    const amp = this.amp;
    for (let i = from; i < to; i++) {
      const f = this.f0 * (1 + this.e1 + this.e2) * (1 + (mod.pitch[i >> 5]! * 0.0594631));
      this.e1 *= this.k1;
      this.e2 *= this.k2;
      this.ph += Math.min(f, 9000) * inv;
      const e = this.env.next();
      // Drive before the envelope's tail so that the body stays full while the end stays clean.
      let s = soft((sin01(this.ph) + bias) * pre * (0.35 + 0.65 * e)) - biasOut;
      this.dc += (s - this.dc) * 0.0009;
      s -= this.dc;
      let c = 0;
      if (this.ck > 0.0005) {
        const n = this.noise.next() * this.ck;
        this.lp += (n - this.lp) * 0.6;
        c = this.lp * 1.9;
        this.ck *= this.ckk;
      }
      const y = (s * e * post + c) * amp;
      L[i]! += y;
      R[i]! += y;
      if (!this.env.active) {
        this.active = false;
        return;
      }
    }
    this.tick(to - from, P);
  }
}

/** Band-passed noise: three quick hands, then the room. */
export class ClapVoice extends DrumVoice {
  private readonly bpL = new Svf();
  private readonly bpR = new Svf();
  private readonly air = new Svf();
  private top = 0;
  private n = 0;
  private gap = 400;
  private b = 0;
  private bk = 0.99;
  private hands = 0;

  trigger(hit: Hit, P: Float64Array): void {
    this.start(hit, P);
    const f = 1220 * 2 ** ((P[TUNE]! + hit.p - 60) / 12);
    this.bpL.set(clamp(f, 200, 9000), 1.05, this.sr);
    this.bpR.set(clamp(f * 1.05, 200, 9000), 0.98, this.sr);
    this.air.set(1900, 0.7, this.sr);
    this.top = 0;
    this.gap = Math.max(40, (0.004 + P[SPREAD]! * 0.016) * this.sr) | 0;
    this.n = 0;
    this.hands = 3;
    this.b = 1;
    this.bk = decayCoef(0.0025 + P[SPREAD]! * 0.004, this.sr);
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array): void {
    const snap = P[SNAP]!;
    const amp = this.amp * 0.6;
    for (let i = from; i < to; i++) {
      if (this.hands > 0 && ++this.n >= this.gap) {
        this.n = 0;
        this.hands--;
        this.b = 1;
      }
      let e: number;
      if (this.hands > 0) {
        e = this.b;
        this.b *= this.bk;
      } else {
        e = this.env.next();
        // A sharp last hand on top of the softer room.
        e = e * 0.72 + this.b * 0.45;
        this.b *= this.bk;
      }
      const m = this.noise.next();
      const s = this.noise.next();
      this.bpL.process(m * 0.8 + s * 0.35);
      this.bpR.process(m * 0.8 - s * 0.35);
      this.air.process(m);
      this.top += (this.air.hp - this.top) * 0.62;
      const a = this.top * snap * 0.62;
      L[i]! += soft((this.bpL.bp + a) * e * 3.4) * amp;
      R[i]! += soft((this.bpR.bp + a) * e * 3.4) * amp;
      if (!this.env.active && this.hands <= 0) {
        this.active = false;
        return;
      }
    }
    this.tick(to - from, P);
  }
}

/** Two tuned shells plus filtered noise. */
export class SnareVoice extends DrumVoice {
  private p1 = 0;
  private p2 = 0;
  private f = 185;
  private pe = 0;
  private pk = 0.99;
  private body = 1;
  private bodyK = 0.99;
  private readonly hp = new Svf();
  private readonly lp = new Svf();

  trigger(hit: Hit, P: Float64Array): void {
    this.start(hit, P);
    this.p1 = this.p2 = 0;
    this.f = 182 * 2 ** ((P[TUNE]! + hit.p - 60) / 12);
    this.pe = 0.5 + P[PUNCH]! * 2.2;
    this.pk = decayCoef(0.009, this.sr);
    this.body = 1;
    this.bodyK = decayCoef(0.028 + P[DEC]! * 0.16, this.sr);
    this.hp.set(900 + P[SNAP]! * 1400, 0.75, this.sr);
    this.lp.set(9500, 0.7, this.sr);
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array): void {
    const snap = P[SNAP]!;
    const inv = 1 / this.sr;
    const amp = this.amp;
    const bodyG = 0.95 - snap * 0.55;
    const noiseG = 0.35 + snap * 0.95;
    for (let i = from; i < to; i++) {
      const e = this.env.next();
      const f = this.f * (1 + this.pe);
      this.pe *= this.pk;
      this.p1 += f * inv;
      this.p2 += f * 1.79 * inv;
      this.body *= this.bodyK;
      const m = this.noise.next();
      this.hp.process(m);
      this.lp.process(this.hp.hp);
      const tone = (sin01(this.p1) * 0.72 + sin01(this.p2) * 0.42) * this.body * bodyG;
      const wide = this.noise.next() * 0.14 * noiseG * e;
      const y = soft((tone + this.lp.lp * noiseG * e) * 1.25) * 0.9;
      L[i]! += (y + wide) * amp;
      R[i]! += (y - wide) * amp;
      if (!this.env.active) {
        this.active = false;
        return;
      }
    }
    this.tick(to - from, P);
  }
}

// Inharmonic oscillator sets: the first is the classic drum-machine hat, the second a heavier ride.
const HAT = [2.0, 3.0, 4.16, 5.43, 6.79, 8.21];
const RIDE = [1.0, 1.483, 1.932, 2.546, 3.147, 4.271];

/** Closed hat, open hat and ride: clusters of square waves against bright noise. */
export class CymbalVoice extends DrumVoice {
  private readonly ph = new Float64Array(6);
  private readonly inc = new Float64Array(6);
  private readonly h1 = new Svf();
  private readonly h2 = new Svf();
  private readonly h3 = new Svf();
  private readonly ride: boolean;
  private fast = 1;
  private fastK = 0.99;
  private bell = 0;

  constructor(sr: number, seed: number, ride = false) {
    super(sr, seed);
    this.ride = ride;
  }
  trigger(hit: Hit, P: Float64Array): void {
    // Slight differences between hits keep fast hats alive.
    const vary = 1 + this.noise.next() * 0.025;
    this.start(hit, P, 0, 0.92 + this.noise.unit() * 0.16);
    const tune = 2 ** ((P[TUNE]! + hit.p - 60) / 12) * vary;
    const base = (this.ride ? 412 : 318) * tune;
    const set = this.ride ? RIDE : HAT;
    for (let k = 0; k < 6; k++) this.inc[k] = Math.min(0.48, (base * set[k]!) / this.sr);
    const corner = (this.ride ? 3000 : 4100) * Math.sqrt(tune);
    this.h1.set(clamp(corner, 1500, 15000), 0.9, this.sr);
    this.h2.set(clamp(corner * 0.55, 900, 15000), 0.6, this.sr);
    this.h3.set(clamp(corner * (this.ride ? 1.5 : 1.6), 2000, 17000), 1.3, this.sr);
    this.fast = 1;
    this.fastK = decayCoef(this.ride ? 0.05 : 0.012, this.sr);
    this.bell = hit.accent ? 1 : 0.55;
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array): void {
    const metal = P[METAL]!;
    const ph = this.ph;
    const inc = this.inc;
    const mg = metal * 0.62;
    const ng = (1 - metal) * 0.95 + 0.12;
    const amp = this.amp * (this.ride ? 1.15 : 1.35);
    for (let i = from; i < to; i++) {
      const e = this.env.next();
      let a = 0;
      let b = 0;
      for (let k = 0; k < 6; k++) {
        let p = ph[k]! + inc[k]!;
        if (p >= 1) p -= 1;
        ph[k] = p;
        if (k & 1) b += p < 0.5 ? 1 : -1;
        else a += p < 0.5 ? 1 : -1;
      }
      this.fast *= this.fastK;
      const ring = (a * b * 0.16 + (a + b) * 0.13) * mg;
      const m = this.noise.next();
      const w = this.noise.next() * 0.3;
      const x = ring + m * ng * 0.62;
      this.h1.process(x);
      this.h2.process(this.h1.hp);
      this.h3.process(x);
      let y = this.h2.hp + this.h3.bp * 0.45;
      if (this.ride) y += sin01(ph[1]! * 7 + ph[3]! * 2) * 0.12 * this.bell * this.fast;
      const env = e * (0.8 + 0.3 * this.fast) * amp;
      const wide = w * ng * env * 0.4;
      L[i]! += y * env + wide;
      R[i]! += y * env - wide;
      if (!this.env.active) {
        this.active = false;
        return;
      }
    }
    this.tick(to - from, P);
  }
}

/** Eight percussion bodies behind one set of controls. */
export class PercVoice extends DrumVoice {
  private p1 = 0;
  private p2 = 0;
  private f = 200;
  private pe = 0;
  private pk = 0.99;
  private short = 1;
  private shortK = 0.99;
  private held = 0;
  private count = 0;
  private side = 0;
  private readonly f1 = new Svf();

  trigger(hit: Hit, P: Float64Array): void {
    const model = P[MODEL]! | 0;
    const scale = [1, 0.62, 0.22, 0.2, 0.8, 0.3, 0.7, 0.35][model]!;
    this.start(hit, P, 0, scale);
    const base = [108, 215, 470, 1150, 385, 6200, 540, 640][model]!;
    this.f = base * 2 ** ((P[TUNE]! + hit.p - 60) / 12);
    this.p1 = this.p2 = 0;
    this.pe = P[BEND]! * [1.6, 0.6, 0.35, 0.8, 0.25, 0, 0.05, 2.4][model]!;
    this.pk = decayCoef([0.03, 0.02, 0.004, 0.006, 0.02, 0.01, 0.01, 0.018][model]!, this.sr);
    this.short = 1;
    this.shortK = decayCoef([0.006, 0.005, 0.0025, 0.0015, 0.012, 0.004, 0.006, 0.004][model]!, this.sr);
    this.f1.set(clamp(model === 5 ? this.f : model === 6 ? this.f * 1.9 : this.f * 3, 100, 16000), model === 6 ? 2.2 : 0.8, this.sr);
    if (model === 5) this.env.set(this.sr, Math.max(P[ATK]!, 0.007), P[DEC]! * scale, 0, 0.05);
    this.side = (this.noise.unit() - 0.5) * 0.36;
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array): void {
    const model = P[MODEL]! | 0;
    const inv = 1 / this.sr;
    const gl = this.amp * (1 - this.side);
    const gr = this.amp * (1 + this.side);
    for (let i = from; i < to; i++) {
      const e = this.env.next();
      const f = this.f * (1 + this.pe);
      this.pe *= this.pk;
      this.short *= this.shortK;
      this.p1 += f * inv;
      let y = 0;
      switch (model) {
        case 0: // Tom
          this.p2 += f * 1.52 * inv;
          y = (sin01(this.p1) * 0.95 + sin01(this.p2) * 0.18 * this.short) * e + this.noise.next() * 0.22 * this.short;
          break;
        case 1: // Conga
          this.p2 += f * 1.81 * inv;
          y = (sin01(this.p1) * 0.85 + sin01(this.p2) * 0.3 * e) * e + this.noise.next() * 0.16 * this.short;
          break;
        case 2: // Rim
          this.p2 += f * 3.52 * inv;
          y = (sin01(this.p1) * 0.55 + sin01(this.p2) * 0.6) * e + this.noise.next() * 0.45 * this.short;
          break;
        case 3: // Wood
          this.p2 += f * 2.41 * inv;
          y = (sin01(this.p1) * 0.8 + sin01(this.p2) * 0.3 * this.short) * e + this.noise.next() * 0.2 * this.short;
          break;
        case 4: { // Metal
          this.p2 += f * 1.414 * inv;
          const mod = sin01(this.p2 * 2.76) * (0.15 + 0.55 * e);
          y = (sin01(this.p1 + mod) * 0.6 + sin01(this.p2 * 3.3 + mod * 0.5) * 0.3) * e + this.noise.next() * 0.15 * this.short;
          break;
        }
        case 5: // Shaker
          this.f1.process(this.noise.next());
          y = this.f1.hp * e * 0.95;
          break;
        case 6: { // Cowbell
          this.p2 += f * 1.48 * inv;
          const sq = (this.p1 - Math.floor(this.p1) < 0.5 ? 0.5 : -0.5) + (this.p2 - Math.floor(this.p2) < 0.5 ? 0.5 : -0.5);
          this.f1.process(sq);
          y = this.f1.bp * (e * 0.6 + this.short * 0.6);
          break;
        }
        default: // Blip: stepped noise through a tone
          if (--this.count <= 0) {
            this.count = (this.sr / (f * 2.2)) | 0;
            this.held = this.noise.next();
          }
          y = sin01(this.p1 + this.held * 0.18) * e * 0.8;
          break;
      }
      L[i]! += y * gl;
      R[i]! += y * gr;
      if (!this.env.active) {
        this.active = false;
        return;
      }
    }
    this.tick(to - from, P);
  }
}
