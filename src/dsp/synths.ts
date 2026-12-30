/** Pitched voices: the general synth, the acid line and the rumble. */
import { Adsr, CHUNK, clamp, decayCoef, DiodeLadder, Halfband, Ladder, Noise, sin01, soft } from './basics.ts';
import type { Hit, ModBus, Voice } from './basics.ts';
import { FM_RATIOS, PARAM_INDEX as I } from '../core/params.ts';

const TUNE = I.tune!, VSENS = I.vsens!, ATK = I.atk!, DEC = I.dec!, SUS = I.sus!, REL = I.rel!;
const CUT = I.cut!, RES = I.res!, ENV = I.env!, FDEC = I.fdec!, TRACK = I.track!;
const WAVE = I.wave!, UNI = I.uni!, DET = I.det!, SUB = I.sub!, NOISE = I.noise!, FM = I.fm!, FMR = I.fmr!;
const GLIDE = I.glide!, DRIVE = I.drive!, ACC = I.acc!, TAIL = I.tail!, PUNCH = I.punch!;

const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** One oscillator block, band-limited with polyBLEP. Returns the new phase. */
function oscillate(
  wave: number, out: Float64Array, n: number, phase: number, inc: number, fm: Float64Array | null, index: number, pw: number,
): number {
  let p = phase;
  if (wave <= 0) {
    if (fm) {
      for (let i = 0; i < n; i++) {
        out[i] = sin01(p + fm[i]! * index);
        p += inc;
        if (p >= 1) p -= 1;
      }
    } else {
      for (let i = 0; i < n; i++) {
        out[i] = sin01(p);
        p += inc;
        if (p >= 1) p -= 1;
      }
    }
    return p;
  }
  if (wave === 1) {
    for (let i = 0; i < n; i++) {
      const q = fm ? p + fm[i]! * index * 0.5 : p;
      const r = q - Math.floor(q);
      out[i] = r < 0.5 ? 4 * r - 1 : 3 - 4 * r;
      p += inc;
      if (p >= 1) p -= 1;
    }
    return p;
  }
  for (let i = 0; i < n; i++) {
    const dt = fm ? Math.max(1e-5, inc * (1 + fm[i]! * index * 2)) : inc;
    let s: number;
    if (wave === 2) {
      s = 2 * p - 1;
      if (p < dt) {
        const t = p / dt;
        s -= t + t - t * t - 1;
      } else if (p > 1 - dt) {
        const t = (p - 1) / dt;
        s -= t * t + t + t + 1;
      }
    } else {
      s = p < pw ? 1 : -1;
      if (p < dt) {
        const t = p / dt;
        s += t + t - t * t - 1;
      } else if (p > 1 - dt) {
        const t = (p - 1) / dt;
        s += t * t + t + t + 1;
      }
      let q = p - pw;
      if (q < 0) q += 1;
      if (q < dt) {
        const t = q / dt;
        s -= t + t - t * t - 1;
      } else if (q > 1 - dt) {
        const t = (q - 1) / dt;
        s -= t * t + t + t + 1;
      }
      s -= (2 * pw - 1) * 0.9;
    }
    out[i] = s;
    p += dt;
    if (p >= 1) p -= 1;
  }
  return p;
}

/** Unison oscillators, sub, noise and FM into a ladder filter, with separate filter and amp envelopes. */
export class SynthVoice implements Voice {
  active = false;
  age = 0;
  /** Lower-quality mode for slow devices. */
  static maxUnison = 7;
  private readonly sr: number;
  private readonly level: number;
  /** Share of the filter's two-pole output: 0 is a steep slope, 1 a gentle one. */
  private readonly open: number;
  private readonly noise: Noise;
  private readonly env = new Adsr();
  private readonly fenv = new Adsr();
  private readonly fl = new Ladder();
  private readonly fr = new Ladder();
  private readonly ph = new Float64Array(7);
  private readonly ratio = new Float64Array(7);
  private readonly gl = new Float64Array(7);
  private readonly gr = new Float64Array(7);
  private readonly osc = new Float64Array(CHUNK);
  private readonly bl = new Float64Array(CHUNK);
  private readonly br = new Float64Array(CHUNK);
  private readonly fmBuf = new Float64Array(CHUNK);
  private n = 1;
  private stereo = false;
  private subPh = 0;
  private fmPh = 0;
  private pwPh = 0;
  private pitch = 0;
  private target = 0;
  private amp = 1;
  private bite = 1;
  private gate = 0;
  private g = -1;
  private stolen = false;
  private readonly poly: boolean;

  constructor(sr: number, seed: number, mono: boolean) {
    this.sr = sr;
    this.poly = !mono;
    this.level = mono ? 0.62 : 0.3;
    // Basses get the steep ladder; chords and leads keep some air above the cutoff.
    this.open = mono ? 0.14 : 0.42;
    this.noise = new Noise(seed);
  }

  /** True while the note is held, so a tied note can glide from it. */
  get held(): boolean {
    return this.active && !this.stolen && this.gate > -this.sr * 0.03;
  }

  private velocity(hit: Hit, P: Float64Array): void {
    const s = P[VSENS]!;
    const v = hit.accent ? Math.min(1, hit.v * 1.15 + 0.08) : hit.v;
    this.amp = 1 - s + s * v * v;
    this.bite = (0.55 + 0.45 * v) * (hit.accent ? 1.2 : 1);
  }

  trigger(hit: Hit, P: Float64Array): void {
    const wasActive = this.active;
    this.active = true;
    this.stolen = false;
    this.target = hit.p;
    this.pitch = this.poly && P[GLIDE]! > 0.002 ? hit.from : hit.p;
    this.gate = hit.gate;
    this.velocity(hit, P);
    const n = clamp(Math.min(Math.round(P[UNI]!), SynthVoice.maxUnison), 1, 7);
    this.n = n;
    this.stereo = n > 1;
    const norm = 1 / Math.sqrt(n);
    for (let u = 0; u < n; u++) {
      const x = n === 1 ? 0 : (u / (n - 1)) * 2 - 1;
      // Voices bunch towards the centre, which keeps wide detunes musical.
      this.ratio[u] = 2 ** ((x * (0.55 + 0.45 * Math.abs(x)) * P[DET]!) / 1200);
      const side = (u & 1 ? 1 : -1) * Math.abs(x) * 0.85;
      this.gl[u] = norm * Math.sqrt(0.5 * (1 - side)) * Math.SQRT2;
      this.gr[u] = norm * Math.sqrt(0.5 * (1 + side)) * Math.SQRT2;
      // Single oscillators restart in phase, so every bass note hits the same way.
      if (!wasActive) this.ph[u] = n === 1 ? 0 : this.noise.unit();
    }
    if (!wasActive) {
      this.subPh = 0;
      this.fmPh = 0;
      this.fl.reset();
      this.fr.reset();
      this.env.reset();
      this.fenv.reset();
      this.g = -1;
    }
    // Synth decays are measured to the point where they stop mattering (about -22 dB), not to silence.
    this.env.set(this.sr, P[ATK]!, P[DEC]! * 1.7, P[SUS]!, P[REL]! * 1.4);
    this.fenv.set(this.sr, Math.max(0.0008, P[ATK]!), P[FDEC]! * 1.8, P[SUS]! * 0.35, Math.max(P[REL]!, P[FDEC]!) * 1.5);
    this.env.on();
    this.fenv.on();
  }

  /** Glide to a new note without restarting the envelopes. */
  tie(hit: Hit, P: Float64Array): void {
    this.target = hit.p;
    this.gate = hit.gate;
    this.velocity(hit, P);
  }
  release(): void {
    this.gate = 0;
    this.env.off();
    this.fenv.off();
  }
  kill(): void {
    this.stolen = true;
    this.env.kill(this.sr);
  }

  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void {
    const sr = this.sr;
    const wave = P[WAVE]! | 0;
    const subG = P[SUB]!;
    const noiseG = P[NOISE]!;
    const fm = P[FM]!;
    const fmRatio = FM_RATIOS[P[FMR]! | 0]![1];
    const drive = P[DRIVE]!;
    const pre = 1 + drive * drive * 9 + drive;
    const post = (1 + drive * 0.18) / Math.min(pre, 1 + drive * 2.2);
    const res = P[RES]!;
    const k = res * 3.92;
    const env = P[ENV]!;
    const track = P[TRACK]!;
    const cut = P[CUT]!;
    const { osc, bl, br, fmBuf, n } = this;
    const glideK = 1 - Math.exp(-CHUNK / (Math.max(0.0005, P[GLIDE]! * 0.33) * sr));
    const gain = this.level;

    let i = from;
    while (i < to) {
      const end = Math.min(to, (i | (CHUNK - 1)) + 1);
      const len = end - i;
      const slot = i >> 5;

      if (this.gate > 0) {
        this.gate -= len;
        if (this.gate <= 0) {
          this.env.off();
          this.fenv.off();
        }
      } else this.gate -= len;

      this.pitch += (this.target - this.pitch) * glideK;
      const note = this.pitch + P[TUNE]! + mod.pitch[slot]!;
      const inc = Math.min(0.45, hz(note) / sr);

      let fmBufOrNull: Float64Array | null = null;
      let index = 0;
      if (fm > 0.001) {
        const mi = Math.min(0.45, inc * fmRatio);
        for (let j = 0; j < len; j++) {
          fmBuf[j] = sin01(this.fmPh);
          this.fmPh += mi;
          if (this.fmPh >= 1) this.fmPh -= 1;
        }
        fmBufOrNull = fmBuf;
        index = fm * fm * 1.5 * (0.25 + 0.75 * this.fenv.v);
      }

      let pw = 0.5;
      if (wave === 4) {
        this.pwPh += (len / sr) * 0.31;
        pw = 0.27 + 0.13 * sin01(this.pwPh);
      }
      for (let j = 0; j < len; j++) bl[j] = br[j] = 0;
      for (let u = 0; u < n; u++) {
        this.ph[u] = oscillate(wave, osc, len, this.ph[u]!, inc * this.ratio[u]!, fmBufOrNull, index, pw);
        const a = this.gl[u]!;
        const b = this.gr[u]!;
        for (let j = 0; j < len; j++) {
          bl[j]! += osc[j]! * a;
          br[j]! += osc[j]! * b;
        }
      }
      if (subG > 0.001) {
        for (let j = 0; j < len; j++) {
          const s = sin01(this.subPh) * subG * 1.1;
          this.subPh += inc * 0.5;
          if (this.subPh >= 1) this.subPh -= 1;
          bl[j]! += s;
          br[j]! += s;
        }
      }
      if (noiseG > 0.001) {
        for (let j = 0; j < len; j++) {
          const s = this.noise.next() * noiseG * 0.8;
          bl[j]! += s;
          br[j]! += s;
        }
      }

      // Filter: the cutoff is worked out at the chunk's end and approached in a straight line.
      for (let j = 1; j < len; j++) this.fenv.next();
      const fe = this.fenv.next();
      const oct = env * 7 * fe * this.bite + mod.cut[slot]! + ((note - 57) / 12) * track;
      const fc = clamp(cut * 2 ** oct, 25, Math.min(19500, sr * 0.44));
      const g1 = Math.tan((Math.PI * fc) / sr);
      let g = this.g < 0 ? g1 : this.g;
      const dg = (g1 - g) / len;
      this.g = g1;

      const { fl, fr, open } = this;
      const shut = 1 - open;
      const amp = this.amp * gain;
      if (this.stereo) {
        for (let j = 0; j < len; j++) {
          g += dg;
          const e = this.env.next() * amp;
          const a = fl.process(bl[j]! * 0.5, g, k) * shut + fl.two * open;
          const b = fr.process(br[j]! * 0.5, g, k) * shut + fr.two * open;
          L[i + j]! += soft(a * 2 * pre) * post * e;
          R[i + j]! += soft(b * 2 * pre) * post * e;
        }
      } else {
        for (let j = 0; j < len; j++) {
          g += dg;
          const a = fl.process(bl[j]! * 0.5, g, k) * shut + fl.two * open;
          const y = soft(a * 2 * pre) * post * this.env.next() * amp;
          L[i + j]! += y;
          R[i + j]! += y;
        }
      }
      if (!this.env.active) {
        this.active = false;
        return;
      }
      i = end;
    }
  }
}

/** The acid line: one oscillator, a diode ladder, accents that build up, and real slides. */
export class AcidVoice implements Voice {
  active = false;
  age = 0;
  private readonly sr: number;
  private readonly env = new Adsr();
  private readonly filter = new DiodeLadder();
  private readonly half = new Halfband();
  private readonly osc = new Float64Array(CHUNK * 2);
  private ph = 0;
  private pitch = 45;
  private target = 45;
  private gate = 0;
  private meg = 0;
  private megK = 0.999;
  private accent = false;
  private accCap = 0;
  private amp = 1;
  private dc = 0;
  private stolen = false;

  constructor(sr: number) {
    this.sr = sr;
  }
  get held(): boolean {
    return this.active && !this.stolen && this.gate > -this.sr * 0.03;
  }
  private note(hit: Hit, P: Float64Array): void {
    this.target = hit.p;
    this.gate = hit.gate;
    this.accent = hit.accent;
    const s = P[VSENS]!;
    this.amp = 1 - s + s * hit.v * hit.v;
  }
  trigger(hit: Hit, P: Float64Array): void {
    if (!this.active) {
      this.ph = 0;
      this.filter.reset();
      this.half.reset();
      this.env.reset();
      this.dc = 0;
    }
    this.active = true;
    this.stolen = false;
    this.note(hit, P);
    this.pitch = hit.p;
    this.env.set(this.sr, Math.max(0.0015, P[ATK]!), Math.max(0.05, P[DEC]!), P[SUS]!, Math.max(0.006, P[REL]!));
    this.env.on();
    this.meg = 1;
    // An accent shortens the filter decay, just like the original.
    this.megK = decayCoef((hit.accent ? Math.min(0.2, P[FDEC]!) : P[FDEC]!) * 0.42, this.sr);
  }
  tie(hit: Hit, P: Float64Array): void {
    this.note(hit, P);
  }
  release(): void {
    this.gate = 0;
    this.env.off();
  }
  kill(): void {
    this.stolen = true;
    this.env.kill(this.sr);
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void {
    const sr = this.sr;
    const sr2 = sr * 2;
    const wave = P[WAVE]! | 0;
    const drive = P[DRIVE]!;
    const pre = 1 + drive * drive * 16 + drive * 2;
    const post = 0.62 / (1 + drive * 0.55);
    const res = P[RES]!;
    const acc = P[ACC]!;
    const envAmt = P[ENV]!;
    const cut = P[CUT]!;
    const track = P[TRACK]!;
    const glideK = 1 - Math.exp(-8 / (Math.max(0.001, P[GLIDE]! * 0.4) * sr));
    const capK = 1 - Math.exp(-8 / (0.028 * sr));
    const { osc, filter, half } = this;

    let i = from;
    while (i < to) {
      const end = Math.min(to, (i | 7) + 1);
      const len = end - i;
      const slot = i >> 5;
      if (this.gate > 0) {
        this.gate -= len;
        if (this.gate <= 0) this.env.off();
      } else this.gate -= len;

      this.pitch += (this.target - this.pitch) * glideK;
      const note = this.pitch + P[TUNE]! + mod.pitch[slot]!;
      const inc = Math.min(0.4, hz(note) / sr2);
      for (let j = 0; j < len; j++) this.meg *= this.megK;
      // Accents charge a capacitor that takes a moment to drain, so runs of accents climb.
      this.accCap += ((this.accent ? this.meg : 0) - this.accCap) * capK;
      const oct = envAmt * 5.2 * this.meg - envAmt * 0.9 + acc * 2.1 * this.accCap + mod.cut[slot]! + ((note - 45) / 12) * track;
      filter.set(clamp(cut * 2 ** oct, 40, 15000), Math.min(1, res * (0.94 + 0.08 * acc * this.accCap)), sr2);

      this.ph = oscillate(wave, osc, len * 2, this.ph, inc, null, 0, wave === 3 ? 0.46 : 0.28);
      const amp = this.amp * (this.accent ? 1 + acc * 0.55 : 1 - acc * 0.16) * post;
      for (let j = 0; j < len; j++) {
        // A modest level into the ladder leaves room for the resonance to sing before it saturates.
        const a = soft(filter.process(osc[j * 2]! * 0.2) * pre * 3.4);
        const b = soft(filter.process(osc[j * 2 + 1]! * 0.2) * pre * 3.4);
        let y = half.process(a, b);
        this.dc += (y - this.dc) * 0.004;
        y = (y - this.dc) * this.env.next() * amp;
        L[i + j]! += y;
        R[i + j]! += y;
      }
      if (!this.env.active) {
        this.active = false;
        return;
      }
      i = end;
    }
  }
}

/**
 * Techno rumble: low thumps feed a short, dark, diffuse echo chamber, then a steep low-pass and overdrive.
 * The chamber keeps ringing between notes, and the sidechain carves the kick out of it.
 */
export class RumbleVoice implements Voice {
  active = false;
  age = 0;
  private readonly sr: number;
  private readonly ap: Float64Array[];
  private readonly apPos = new Int32Array(4);
  private readonly d1: Float64Array;
  private readonly d2: Float64Array;
  private p1 = 0;
  private p2 = 0;
  private lp1 = 0;
  private lp2 = 0;
  private ph = 0;
  private f = 50;
  private pe = 0;
  private pk = 0.99;
  private amp = 0;
  private readonly env = new Adsr();
  private readonly ladder = new Ladder();
  private hp = 0;
  private energy = 0;
  private out = 1;
  private gate = 0;

  constructor(sr: number) {
    this.sr = sr;
    const len = (s: number): Float64Array => new Float64Array(Math.max(8, Math.round(s * sr)));
    this.ap = [len(0.0047), len(0.0083), len(0.0131), len(0.0197)];
    this.d1 = len(0.0437);
    this.d2 = len(0.0613);
  }
  trigger(hit: Hit, P: Float64Array): void {
    this.active = true;
    this.out = 1;
    this.energy = 1;
    this.ph = 0;
    this.f = hz(hit.p + P[TUNE]!);
    this.pe = 0.25 + P[PUNCH]! * 1.6;
    this.pk = decayCoef(0.016, this.sr);
    const s = P[VSENS]!;
    this.amp = (1 - s + s * hit.v * hit.v) * (hit.accent ? 1.2 : 1);
    this.gate = hit.gate;
    this.env.reset();
    this.env.set(this.sr, Math.max(0.002, P[ATK]!), P[DEC]!, P[SUS]!, P[REL]!, 0.012);
    this.env.on();
  }
  release(): void {
    this.env.off();
  }
  kill(): void {
    this.env.kill(this.sr);
    this.out = 0.999;
  }
  render(L: Float32Array, R: Float32Array, from: number, to: number, P: Float64Array, mod: ModBus): void {
    const sr = this.sr;
    const inv = 1 / sr;
    const fb = 0.36 + P[TAIL]! * 0.56;
    const drive = P[DRIVE]!;
    const pre = 1 + drive * drive * 12 + drive * 2;
    const post = 0.8 / (1 + drive * 0.5);
    const k = P[RES]! * 3.6;
    const g = Math.tan((Math.PI * clamp(P[CUT]! * 2 ** mod.cut[from >> 5]!, 40, 4000)) / sr);
    const { ap, apPos, d1, d2 } = this;
    let peak = 0;
    for (let i = from; i < to; i++) {
      if (this.gate > 0 && --this.gate <= 0 && P[SUS]! > 0.001) this.env.off();
      const f = this.f * (1 + this.pe) * (1 + mod.pitch[i >> 5]! * 0.0594631);
      this.pe *= this.pk;
      this.ph += f * inv;
      if (this.ph >= 1) this.ph -= 1;
      const dry = sin01(this.ph) * this.env.next() * this.amp;
      let x = dry * 0.55;
      for (let a = 0; a < 4; a++) {
        const buf = ap[a]!;
        const pos = apPos[a]!;
        const z = buf[pos]!;
        const v = x - z * 0.62;
        buf[pos] = v;
        x = z + v * 0.62;
        apPos[a] = pos + 1 >= buf.length ? 0 : pos + 1;
      }
      const a = d1[this.p1]!;
      const b = d2[this.p2]!;
      this.lp1 += (a - this.lp1) * 0.045;
      this.lp2 += (b - this.lp2) * 0.045;
      d1[this.p1] = x + this.lp2 * fb;
      d2[this.p2] = x * 0.7 - this.lp1 * fb;
      if (++this.p1 >= d1.length) this.p1 = 0;
      if (++this.p2 >= d2.length) this.p2 = 0;
      let y = dry * 0.7 + a * 0.75 + b * 0.75;
      y = this.ladder.process(y * 0.6, g, k) * 1.6;
      y = soft(y * pre) * post;
      this.hp += (y - this.hp) * 0.0038;
      y -= this.hp;
      if (this.out < 1) this.out *= 0.992;
      y *= this.out;
      L[i]! += y;
      R[i]! += y;
      const m = y < 0 ? -y : y;
      if (m > peak) peak = m;
    }
    this.energy = Math.max(peak, this.energy * 0.97);
    if (this.energy < 0.0006 && !this.env.active) {
      this.active = false;
      d1.fill(0);
      d2.fill(0);
      for (const buf of ap) buf.fill(0);
      this.lp1 = this.lp2 = this.hp = 0;
      this.ladder.reset();
    }
  }
}
