/** Transition effects and sample playback. */
import { Adsr, clamp, decayCoef, Noise, sin01, soft, Svf } from './basics.ts';
import type { Hit, ModBus, Voice } from './basics.ts';
import { PARAM_INDEX as I } from '../core/params.ts';

const TUNE = I.tune!, VSENS = I.vsens!, ATK = I.atk!, DEC = I.dec!, SUS = I.sus!, REL = I.rel!, TONE = I.tone!, MOTION = I.motion!;

const RING = [1, 1.483, 1.932, 2.546, 3.147, 4.271];

/** Pitch picks the effect (see FX_KINDS); note length sets how long sweeps take. */
/** Impact, crash, zap and sub drop: they have a shape of their own and ignore the note's length. */
const SHOTS: ReadonlySet<number> = new Set([2, 4, 5, 6]);

export class FxVoice implements Voice {
  active = false;
  age = 0;
  private readonly sr: number;
  private readonly noise: Noise;
  private readonly fl = new Svf();
  private readonly fr = new Svf();
  private readonly fx = new Svf();
  private readonly ph = new Float64Array(6);
  private kind = 0;
  private n = 0;
  private len = 1;
  private amp = 1;
  private a = 0;
  private b = 0;
  private fade = 1;
  private fadeK = 1;
  private pitch = 1;
  /** The channel envelope, laid over sweeps. Hits only take its attack and use Decay for their length. */
  private readonly env = new Adsr();

  constructor(sr: number, seed: number) {
    this.sr = sr;
    this.noise = new Noise(seed);
  }
  trigger(hit: Hit, P: Float64Array): void {
    this.active = true;
    this.kind = clamp(Math.round(hit.p) - 60, 0, 8);
    this.n = 0;
    this.fade = 1;
    this.fadeK = 1;
    this.a = 1;
    this.b = 1;
    this.ph.fill(0);
    this.fl.reset();
    this.fr.reset();
    this.fx.reset();
    const s = P[VSENS]!;
    this.amp = 1 - s + s * hit.v * hit.v;
    this.pitch = 2 ** (P[TUNE]! / 12);
    const dec = P[DEC]!;
    const sr = this.sr;
    // Sweeps last as long as the note; hits have their own length, scaled by Decay.
    this.len = Math.round(Math.max(
      [hit.gate, hit.gate, 2.8 * sr * (0.4 + dec), hit.gate, 2.6 * sr * (0.4 + dec), 0.32 * sr, 2.2 * sr, hit.gate, hit.gate][this.kind]!,
      sr * 0.05,
    ));
    const hits = SHOTS.has(this.kind);
    this.env.reset();
    this.env.set(sr, P[ATK]!, dec, hits ? 1 : P[SUS]!, Math.max(0.004, P[REL]!));
    this.env.on();
  }
  release(): void {
    if (SHOTS.has(this.kind)) return;
    this.fadeK = decayCoef(0.03, this.sr);
  }
  kill(): void {
    this.fadeK = decayCoef(0.004, this.sr);
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array): void {
    const sr = this.sr;
    const inv = 1 / sr;
    const tone = P[TONE]!;
    const motion = P[MOTION]!;
    const { fl, fr, fx, ph, noise } = this;
    const bright = 2 ** ((tone - 0.5) * 3);
    let i = from;
    while (i < to) {
      const end = Math.min(to, (i | 31) + 1);
      const x = Math.min(1, this.n / this.len);
      const kind = this.kind;
      let env = 0;
      // Slow-moving values are set once per 32 samples.
      let f1 = 0;
      switch (kind) {
        case 0:
        case 1: {
          const u = kind === 0 ? x : 1 - x;
          const c = clamp(180 * bright * 2 ** (u * (2 + 5 * motion)), 60, 15000);
          fl.set(c, 0.9 + u * 2.4, sr);
          fr.set(c * 1.07, 0.9 + u * 2.4, sr);
          f1 = 82 * this.pitch * 2 ** (u * (0.8 + 1.8 * motion));
          env = kind === 0 ? u ** 1.7 : u ** 1.5;
          break;
        }
        case 2:
          fl.set(clamp(2600 * bright * (1 - x) ** 2 + 120, 80, 12000), 0.7, sr);
          fr.set(clamp(2700 * bright * (1 - x) ** 2 + 120, 80, 12000), 0.7, sr);
          env = 1;
          break;
        case 3:
          fl.set(clamp(3800 * bright, 800, 14000), 0.8, sr);
          fr.set(clamp(3950 * bright, 800, 14000), 0.8, sr);
          env = x ** 3.2;
          break;
        case 4:
          fl.set(clamp(3600 * bright, 800, 14000), 0.7, sr);
          fr.set(clamp(3700 * bright, 800, 14000), 0.7, sr);
          env = 1;
          break;
        case 7: {
          const w = sin01(this.n * inv * 0.07) * motion * 1.4;
          const c = clamp(900 * bright * 2 ** w, 80, 12000);
          fl.set(c, 1.6, sr);
          fr.set(clamp(c * 2 ** (sin01(this.n * inv * 0.11 + 0.3) * 0.7), 80, 12000), 1.6, sr);
          env = Math.min(1, x * 5) * Math.min(1, (1 - x) * 5);
          break;
        }
        case 8:
          fl.set(clamp(2400 * bright, 200, 12000), 1.2, sr);
          f1 = 520 * this.pitch * 2 ** (sin01(this.n * inv * 0.55) * 0.75 * motion);
          env = Math.min(1, x * 6) * Math.min(1, (1 - x) * 8);
          break;
        default:
          break;
      }
      for (; i < end; i++) {
        this.fade *= this.fadeK;
        const shape = this.env.next() * this.amp * this.fade;
        const g = env * shape;
        let l = 0;
        let r = 0;
        switch (kind) {
          case 0:
          case 1: {
            fl.process(noise.next());
            fr.process(noise.next());
            ph[0]! += f1 * inv;
            ph[1]! += f1 * 1.008 * inv;
            const saw = (ph[0]! - Math.floor(ph[0]!)) + (ph[1]! - Math.floor(ph[1]!)) - 1;
            fx.set(300 + 1600 * tone, 0.7, sr);
            fx.process(saw);
            const t = fx.hp * 0.16 * tone;
            l = (fl.bp * 0.95 + t) * g;
            r = (fr.bp * 0.95 + t) * g;
            break;
          }
          case 2: {
            // Boom, rumble of debris, and a hard front edge.
            this.a *= 1 - 0.95 / (0.42 * sr);
            this.b *= 1 - 1 / (0.05 * sr);
            ph[0]! += (34 + 90 * this.b) * this.pitch * inv;
            const d = (1 - x) ** 2;
            const boom = soft(sin01(ph[0]!) * this.a * 1.5) * 0.9;
            fl.process(noise.next());
            fr.process(noise.next());
            l = (boom + fl.lp * (0.55 * d + this.b * 0.8)) * g;
            r = (boom + fr.lp * (0.55 * d + this.b * 0.8)) * g;
            break;
          }
          case 3:
          case 4: {
            let m = 0;
            for (let k = 0; k < 6; k++) {
              let p = ph[k]! + 430 * this.pitch * RING[k]! * inv;
              if (p >= 1) p -= 1;
              ph[k] = p;
              m += p < 0.5 ? 1 : -1;
            }
            const e = kind === 3 ? 1 : (1 - x) ** 2.6 * 0.8 + this.b * 0.5;
            if (kind === 4) this.b *= 1 - 1 / (0.09 * sr);
            fl.process(noise.next() * 0.8 + m * 0.09);
            fr.process(noise.next() * 0.8 + m * 0.09);
            l = fl.hp * e * g * 0.75;
            r = fr.hp * e * g * 0.75;
            break;
          }
          case 5: {
            const u = 1 - this.n / this.len;
            ph[0]! += (70 + (1500 + 5200 * motion) * u ** 5) * bright * this.pitch * inv;
            l = r = soft(sin01(ph[0]!) * 1.6) * u * u * 0.7 * shape;
            break;
          }
          case 6: {
            const u = 1 - this.n / this.len;
            ph[0]! += (27 + 62 * u * u) * this.pitch * inv;
            l = r = soft(sin01(ph[0]!) * 1.25) * Math.min(1, u * 3) * 0.9 * shape;
            break;
          }
          case 7:
            fl.process(noise.next());
            fr.process(noise.next());
            l = fl.bp * g * 0.6;
            r = fr.bp * g * 0.6;
            break;
          default: {
            ph[0]! += f1 * inv;
            const p = ph[0]! - Math.floor(ph[0]!);
            fl.process(p < 0.5 ? 4 * p - 1 : 3 - 4 * p);
            l = r = fl.lp * g * 0.5;
            break;
          }
        }
        L[i]! += l;
        R[i]! += r;
        if (++this.n === this.len) this.env.off();
        if (!this.env.active || this.fade < 0.0004 || (this.n >= this.len && SHOTS.has(this.kind))) {
          this.active = false;
          return;
        }
      }
    }
  }
}

export interface SampleData {
  sr: number;
  L: Float32Array;
  R: Float32Array;
}

/** Pitched sample playback with cubic interpolation. */
export class SampleVoice implements Voice {
  active = false;
  age = 0;
  data: SampleData | null = null;
  private readonly sr: number;
  private readonly env = new Adsr();
  private pos = 0;
  private rate = 1;
  private amp = 1;
  private gate = 0;

  constructor(sr: number) {
    this.sr = sr;
  }
  trigger(hit: Hit, P: Float64Array): void {
    if (!this.data) return;
    this.active = true;
    this.pos = 0;
    this.gate = hit.gate;
    this.rate = (this.data.sr / this.sr) * 2 ** ((P[TUNE]! + hit.p - 60) / 12);
    const s = P[VSENS]!;
    this.amp = (1 - s + s * hit.v * hit.v) * (hit.accent ? 1.15 : 1);
    this.env.reset();
    this.env.set(this.sr, P[ATK]!, P[DEC]!, P[SUS]!, P[REL]!);
    this.env.on();
  }
  release(): void {
    this.env.off();
  }
  kill(): void {
    this.env.kill(this.sr);
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void {
    const d = this.data;
    if (!d) {
      this.active = false;
      return;
    }
    const last = d.L.length - 3;
    // Full sustain means one-shot: the sample plays to its end however short the note is.
    if (P[SUS]! < 0.99 && this.gate > 0) {
      this.gate -= to - from;
      if (this.gate <= 0 && P[SUS]! > 0.001) this.env.off();
    }
    const bend = mod.pitch[from >> 5]!;
    const rate = bend === 0 ? this.rate : this.rate * 2 ** (bend / 12);
    for (let i = from; i < to; i++) {
      const k = this.pos | 0;
      if (k >= last || !this.env.active) {
        this.active = false;
        return;
      }
      const f = this.pos - k;
      const e = this.env.next() * this.amp;
      const j = k > 0 ? k - 1 : 0;
      L[i]! += cubic(d.L[j]!, d.L[k]!, d.L[k + 1]!, d.L[k + 2]!, f) * e;
      R[i]! += cubic(d.R[j]!, d.R[k]!, d.R[k + 1]!, d.R[k + 2]!, f) * e;
      this.pos += rate;
    }
  }
}

/** Catmull-Rom interpolation between b and c. */
function cubic(a: number, b: number, c: number, d: number, t: number): number {
  const c1 = 0.5 * (c - a);
  const c2 = a - 2.5 * b + 2 * c - 0.5 * d;
  const c3 = 0.5 * (d - a) + 1.5 * (b - c);
  return ((c3 * t + c2) * t + c1) * t + b;
}
