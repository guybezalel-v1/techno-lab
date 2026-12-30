/** Small DSP building blocks. No allocation happens after construction. */

const N = 4096;
const SINE = new Float64Array(N + 2);
for (let i = 0; i < N + 2; i++) SINE[i] = Math.sin((i / N) * Math.PI * 2);

/** Sine of a phase given in cycles. Table lookup, about -118 dB error. */
export function sin01(phase: number): number {
  const x = (phase - Math.floor(phase)) * N;
  const i = x | 0;
  const a = SINE[i] as number;
  return a + ((SINE[i + 1] as number) - a) * (x - i);
}

/** Smooth saturation shaped like tanh, reaching exactly 1 at 3. */
export function soft(x: number): number {
  if (x >= 3) return 1;
  if (x <= -3) return -1;
  const q = x * x;
  return (x * (27 + q)) / (27 + 9 * q);
}

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const dbToGain = (db: number): number => (db <= -59.9 ? 0 : 10 ** (db / 20));
export const gainToDb = (g: number): number => (g <= 1e-6 ? -120 : 20 * Math.log10(g));
/** Per-sample multiplier that falls by 1/e in the given time. */
export const decayCoef = (seconds: number, sr: number): number => Math.exp(-1 / Math.max(1, seconds * sr));
/** One-pole smoothing amount that settles to 1% in the given time. */
export const settle = (seconds: number, sr: number): number => 1 - Math.exp(-4.6 / Math.max(1, seconds * sr));

export class Noise {
  private s: number;
  constructor(seed = 0x1234567) {
    this.s = seed | 0 || 1;
  }
  reset(seed: number): void {
    this.s = seed | 0 || 1;
  }
  /** White noise, -1 to 1. */
  next(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x;
    return x * 4.656612873077393e-10;
  }
  /** 0 to 1. */
  unit(): number {
    return this.next() * 0.5 + 0.5;
  }
}

/** Two-pole state variable filter (Simper's trapezoidal form): stable under fast modulation. */
export class Svf {
  lp = 0;
  bp = 0;
  hp = 0;
  private a = 0;
  private b = 0;
  private g = 0.1;
  private k = 1;
  private a1 = 1;
  private a2 = 0;
  private a3 = 0;

  set(freq: number, q: number, sr: number): void {
    this.setG(Math.tan(Math.PI * Math.min(freq / sr, 0.49)), 1 / q);
  }
  setG(g: number, k: number): void {
    this.g = g;
    this.k = k;
    this.a1 = 1 / (1 + g * (g + k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
  process(x: number): void {
    const v3 = x - this.b;
    const v1 = this.a1 * this.a + this.a2 * v3;
    const v2 = this.b + this.a2 * this.a + this.a3 * v3;
    this.a = 2 * v1 - this.a;
    this.b = 2 * v2 - this.b;
    this.bp = v1;
    this.lp = v2;
    this.hp = x - this.k * v1 - v2;
  }
  reset(): void {
    this.a = this.b = this.lp = this.bp = this.hp = 0;
  }
  get gain(): number {
    return this.g;
  }
}

/** Four-pole transistor ladder, zero-delay feedback, saturating input. The workhorse synth filter. */
export class Ladder {
  private s1 = 0;
  private s2 = 0;
  private s3 = 0;
  private s4 = 0;
  /** Two-pole output of the last sample, for a gentler slope. */
  two = 0;

  /** g = tan(pi f / sr), k = 0 to 4 (4 self-oscillates). Returns the four-pole output. */
  process(x: number, g: number, k: number): number {
    const r = 1 / (1 + g);
    const G = g * r;
    const S = (((this.s1 * G + this.s2) * G + this.s3) * G + this.s4) * r;
    const G2 = G * G;
    const u = soft((x * (1 + k * 0.55) - k * S) / (1 + k * G2 * G2));
    let v = (u - this.s1) * G;
    const y1 = v + this.s1;
    this.s1 = y1 + v;
    v = (y1 - this.s2) * G;
    const y2 = v + this.s2;
    this.s2 = y2 + v;
    this.two = y2;
    v = (y2 - this.s3) * G;
    const y3 = v + this.s3;
    this.s3 = y3 + v;
    v = (y3 - this.s4) * G;
    const y4 = v + this.s4;
    this.s4 = y4 + v;
    return y4;
  }
  reset(): void {
    this.s1 = this.s2 = this.s3 = this.s4 = 0;
  }
}

/**
 * Diode ladder in the style of the TB-303 filter, zero-delay feedback.
 * The stages load each other, which gives the softer slope and the rubbery resonance.
 */
export class DiodeLadder {
  private z1 = 0;
  private z2 = 0;
  private z3 = 0;
  private z4 = 0;
  private hpState = 0;
  private hpc = 0.01;
  private g = 0.1;
  private h = 0.05;
  private k = 0;
  private alpha = 0;
  private b1 = 1;
  private b2 = 1;
  private b3 = 1;
  private b4 = 1;
  private G2 = 0;
  private G3 = 0;
  private G4 = 0;
  private norm = 1;
  private in1 = 1;
  private in2 = 1;
  private in3 = 1;
  private makeup = 1;

  /** freq in Hz, resonance 0 to 1. Call every few samples while the cutoff moves. */
  set(freq: number, res: number, sr: number): void {
    // The resonant peak of this ladder sits at about 0.76 of the stage frequency.
    const g = Math.tan(Math.PI * Math.min(0.46, (freq * 1.3) / sr));
    const h = 0.5 * g;
    const k = res * 19.6;
    const G4 = h / (1 + g);
    const G3 = h / (1 + g - h * G4);
    const G2 = h / (1 + g - h * G3);
    const G1 = g / (1 + g - g * G2);
    this.g = g;
    this.h = h;
    this.k = k;
    this.alpha = g / (1 + g);
    this.b1 = 1 / (1 + g - g * G2);
    this.b2 = 1 / (1 + g - h * G3);
    this.b3 = 1 / (1 + g - h * G4);
    this.b4 = 1 / (1 + g);
    this.G2 = G2;
    this.G3 = G3;
    this.G4 = G4;
    this.norm = 1 / (1 + k * G4 * G3 * G2 * G1);
    this.in1 = 1 + G1 * G2;
    this.in2 = 1 + G2 * G3;
    this.in3 = 1 + G3 * G4;
    this.makeup = 1.25 + k * 0.3;
    this.hpc = Math.min(0.5, (Math.PI * 2 * 95) / sr);
  }
  process(x: number): number {
    const g = this.g;
    const h = this.h;
    const f4 = this.b4 * this.z4;
    const f3 = this.b3 * (this.z3 + f4 * h);
    const f2 = this.b2 * (this.z2 + f3 * h);
    const f1 = this.b1 * (this.z1 + f2 * g);
    let fb = this.G4 * (this.G3 * (this.G2 * f1 + f2) + f3) + f4;
    // The 303 couples its feedback through a capacitor, so resonance never booms.
    this.hpState += (fb - this.hpState) * this.hpc;
    fb -= this.hpState * 0.85;
    const u = soft((x - this.k * fb) * this.norm);

    let v = (u * this.in1 + f2 + this.G2 * f2 - this.z1) * this.alpha;
    const y1 = v + this.z1;
    this.z1 = y1 + v;
    v = (0.5 * (y1 * this.in2 + f3 + this.G3 * f3) - this.z2) * this.alpha;
    const y2 = v + this.z2;
    this.z2 = y2 + v;
    v = (0.5 * (y2 * this.in3 + f4 + this.G4 * f4) - this.z3) * this.alpha;
    const y3 = v + this.z3;
    this.z3 = y3 + v;
    v = (0.5 * y3 - this.z4) * this.alpha;
    const y4 = v + this.z4;
    this.z4 = y4 + v;
    return y4 * this.makeup;
  }
  reset(): void {
    this.z1 = this.z2 = this.z3 = this.z4 = this.hpState = 0;
  }
}

/** Two-to-one decimator: polyphase all-pass halfband, about 53 dB rejection. */
export class Halfband {
  private readonly x = new Float64Array(8);

  private stage(i: number, input: number, a: number): number {
    const x = this.x;
    // y[n] = x[n-1] + a * (x[n] - y[n-1])
    const y = (x[i] as number) + a * (input - (x[i + 1] as number));
    x[i] = input;
    x[i + 1] = y;
    return y;
  }
  /** Takes the older sample first. */
  process(older: number, newer: number): number {
    const p = this.stage(2, this.stage(0, newer, 0.12073211751675449), 0.6632020224193995);
    const q = this.stage(6, this.stage(4, older, 0.3903621872345006), 0.890786832653497);
    return (p + q) * 0.5;
  }
  reset(): void {
    this.x.fill(0);
  }
}

const IDLE = 0;
const ATTACK = 1;
const HOLD = 2;
const DECAY = 3;
const RELEASE = 4;

/** ADSR with exponential segments and an optional hold before the decay. */
export class Adsr {
  v = 0;
  stage = IDLE;
  private a = 1;
  private d = 0.01;
  private s = 0;
  private r = 0.01;
  private hold = 0;
  private count = 0;

  set(sr: number, atk: number, dec: number, sus: number, rel: number, hold = 0): void {
    this.a = 1 - Math.exp(-1.466 / Math.max(1, atk * sr));
    this.d = settle(dec, sr);
    this.s = sus;
    this.r = settle(rel, sr);
    this.hold = (hold * sr) | 0;
  }
  on(): void {
    this.stage = ATTACK;
  }
  off(): void {
    if (this.stage !== IDLE) this.stage = RELEASE;
  }
  /** Fade out within a few milliseconds, for stolen or choked voices. */
  kill(sr: number, seconds = 0.004): void {
    if (this.stage === IDLE) return;
    this.r = settle(seconds, sr);
    this.stage = RELEASE;
  }
  reset(): void {
    this.v = 0;
    this.stage = IDLE;
  }
  get active(): boolean {
    return this.stage !== IDLE;
  }
  next(): number {
    switch (this.stage) {
      case ATTACK:
        this.v += (1.3 - this.v) * this.a;
        if (this.v >= 1) {
          this.v = 1;
          this.count = this.hold;
          this.stage = this.hold > 0 ? HOLD : DECAY;
        }
        break;
      case HOLD:
        if (--this.count <= 0) this.stage = DECAY;
        break;
      case DECAY:
        this.v += (this.s - this.v) * this.d;
        if (this.s < 0.0005 && this.v < 0.0004) this.reset();
        break;
      case RELEASE:
        this.v -= this.v * this.r;
        if (this.v < 0.0004) this.reset();
        break;
      default:
        break;
    }
    return this.v;
  }
}

/** What a voice needs to know when it is triggered. Reused, never kept. */
export interface Hit {
  p: number;
  v: number;
  /** Gate length in samples. */
  gate: number;
  accent: boolean;
  slide: boolean;
  /** Pitch to slide from on channels that play chords. */
  from: number;
}

/** Shared per-block modulation: one value for every 32 samples. */
export interface ModBus {
  /** Cutoff offset in octaves. */
  cut: Float64Array;
  /** Pitch offset in semitones. */
  pitch: Float64Array;
}

export const CHUNK = 32;

export interface Voice {
  active: boolean;
  /** Larger is younger. Used for stealing. */
  age: number;
  trigger(hit: Hit, P: Float64Array): void;
  release(): void;
  kill(): void;
  /** Add samples [from, to) into the buffers. */
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void;
}
