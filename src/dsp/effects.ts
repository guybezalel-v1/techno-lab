/** Channel, send and master effects. All of them process stereo blocks in place. */
import { clamp, dbToGain, gainToDb, sin01, soft } from './basics.ts';

type Buf = Float32Array;

/** One stereo filter band: bell, shelf or cut. */
export class Band {
  on = false;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private m0 = 1;
  private m1 = 0;
  private m2 = 0;
  private l1 = 0;
  private l2 = 0;
  private r1 = 0;
  private r2 = 0;
  private key = '';
  private kf = 0;
  private kg = 0;
  private kq = 0;

  private core(g: number, k: number): void {
    this.a1 = 1 / (1 + g * (g + k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
  /** Returns true when the coefficients have to be worked out again. */
  private changed(type: string, f: number, g: number, q: number): boolean {
    if (this.key === type && this.kf === f && this.kg === g && this.kq === q) return false;
    this.key = type;
    this.kf = f;
    this.kg = g;
    this.kq = q;
    return true;
  }
  bell(f: number, db: number, q: number, sr: number): void {
    this.on = Math.abs(db) > 0.05;
    if (!this.on || !this.changed('bell', f, db, q)) return;
    const A = 10 ** (db / 40);
    const k = 1 / (q * A);
    this.core(Math.tan(Math.PI * Math.min(f / sr, 0.48)), k);
    this.m0 = 1;
    this.m1 = k * (A * A - 1);
    this.m2 = 0;
  }
  lowShelf(f: number, db: number, sr: number): void {
    this.on = Math.abs(db) > 0.05;
    if (!this.on || !this.changed('low', f, db, 1)) return;
    const A = 10 ** (db / 40);
    const k = Math.SQRT2;
    this.core(Math.tan(Math.PI * Math.min(f / sr, 0.48)) / Math.sqrt(A), k);
    this.m0 = 1;
    this.m1 = k * (A - 1);
    this.m2 = A * A - 1;
  }
  highShelf(f: number, db: number, sr: number): void {
    this.on = Math.abs(db) > 0.05;
    if (!this.on || !this.changed('high', f, db, 1)) return;
    const A = 10 ** (db / 40);
    const k = Math.SQRT2;
    this.core(Math.tan(Math.PI * Math.min(f / sr, 0.48)) * Math.sqrt(A), k);
    this.m0 = A * A;
    this.m1 = k * (1 - A) * A;
    this.m2 = 1 - A * A;
  }
  lowCut(f: number, sr: number, q = 0.707): void {
    this.on = f > 20.5;
    if (!this.on || !this.changed('hp', f, 0, q)) return;
    const k = 1 / q;
    this.core(Math.tan(Math.PI * Math.min(f / sr, 0.48)), k);
    this.m0 = 1;
    this.m1 = -k;
    this.m2 = -1;
  }
  highCut(f: number, sr: number, q = 0.707): void {
    this.on = f < 19800;
    if (!this.on || !this.changed('lp', f, 0, q)) return;
    this.core(Math.tan(Math.PI * Math.min(f / sr, 0.48)), 1 / q);
    this.m0 = 0;
    this.m1 = 0;
    this.m2 = 1;
  }
  process(L: Buf, R: Buf, n: number, from = 0): void {
    if (!this.on) return;
    const { a1, a2, a3, m0, m1, m2 } = this;
    let { l1, l2, r1, r2 } = this;
    for (let i = from; i < n; i++) {
      let x = L[i]!;
      let v3 = x - l2;
      let v1 = a1 * l1 + a2 * v3;
      let v2 = l2 + a2 * l1 + a3 * v3;
      l1 = 2 * v1 - l1;
      l2 = 2 * v2 - l2;
      L[i] = m0 * x + m1 * v1 + m2 * v2;
      x = R[i]!;
      v3 = x - r2;
      v1 = a1 * r1 + a2 * v3;
      v2 = r2 + a2 * r1 + a3 * v3;
      r1 = 2 * v1 - r1;
      r2 = 2 * v2 - r2;
      R[i] = m0 * x + m1 * v1 + m2 * v2;
    }
    this.l1 = flush(l1);
    this.l2 = flush(l2);
    this.r1 = flush(r1);
    this.r2 = flush(r2);
  }
  reset(): void {
    this.l1 = this.l2 = this.r1 = this.r2 = 0;
  }
}

/** Very small numbers cost a lot of processor time on some chips. */
const flush = (x: number): number => (x < 1e-15 && x > -1e-15 ? 0 : x);

/** Feed-forward compressor with a soft knee and stereo-linked detection. */
export class Compressor {
  /** Current gain reduction in dB, for the meter. */
  reduction = 0;
  private env = 0;

  process(L: Buf, R: Buf, n: number, sr: number, threshold: number, ratio: number, attackMs: number, releaseMs: number, makeupDb: number): void {
    const at = 1 - Math.exp(-1000 / (Math.max(0.05, attackMs) * sr));
    const rt = 1 - Math.exp(-1000 / (Math.max(5, releaseMs) * sr));
    const slope = 1 - 1 / Math.max(1, ratio);
    const makeup = dbToGain(makeupDb);
    const knee = 6;
    let env = this.env;
    let last = 1;
    let red = 0;
    // The detector runs per sample; the dB maths runs every four samples.
    for (let i = 0; i < n; i++) {
      const a = Math.abs(L[i]!);
      const b = Math.abs(R[i]!);
      const x = a > b ? a : b;
      env += (x - env) * (x > env ? at : rt);
      if ((i & 3) === 0) {
        const over = gainToDb(env) - threshold;
        red = over <= -knee / 2 ? 0 : over >= knee / 2 ? over * slope : (slope * (over + knee / 2) ** 2) / (2 * knee);
        last = 10 ** (-red / 20) * makeup;
      }
      L[i]! *= last;
      R[i]! *= last;
    }
    this.env = flush(env);
    this.reduction = red;
  }
}

/** Two modulated delay taps per side. */
export class Chorus {
  private readonly buf: Float32Array;
  private readonly mask: number;
  private pos = 0;
  private ph = 0;

  constructor(sr: number) {
    const size = 2 ** Math.ceil(Math.log2(sr * 0.05));
    this.buf = new Float32Array(size * 2);
    this.mask = size - 1;
  }
  process(L: Buf, R: Buf, n: number, sr: number, mix: number, rate: number): void {
    const { buf, mask } = this;
    const base = 0.0085 * sr;
    const depth = 0.0036 * sr;
    const inc = rate / sr;
    const dry = 1 - mix * 0.35;
    const wet = mix * 0.75;
    for (let i = 0; i < n; i++) {
      const w = this.pos;
      buf[w * 2] = L[i]!;
      buf[w * 2 + 1] = R[i]!;
      this.ph += inc;
      if (this.ph >= 1) this.ph -= 1;
      const m1 = sin01(this.ph);
      const m2 = sin01(this.ph + 0.27);
      const l = this.tap(w, base + depth * m1, 0) * 0.65 + this.tap(w, base * 1.7 - depth * m2, 1) * 0.35;
      const r = this.tap(w, base * 1.13 - depth * m1, 1) * 0.65 + this.tap(w, base * 1.53 + depth * m2, 0) * 0.35;
      L[i] = L[i]! * dry + l * wet;
      R[i] = R[i]! * dry + r * wet;
      this.pos = (w + 1) & mask;
    }
  }
  private tap(w: number, delay: number, ch: number): number {
    const { buf, mask } = this;
    const x = w - delay + mask + 1;
    const k = x | 0;
    const f = x - k;
    const a = buf[(k & mask) * 2 + ch]!;
    return a + (buf[((k + 1) & mask) * 2 + ch]! - a) * f;
  }
}

/** Six all-pass stages with feedback, left and right in quadrature. */
export class Phaser {
  private readonly z = new Float64Array(12);
  private ph = 0;
  private fbL = 0;
  private fbR = 0;

  process(L: Buf, R: Buf, n: number, sr: number, mix: number, rate: number): void {
    const z = this.z;
    let i = 0;
    while (i < n) {
      const end = Math.min(n, i + 16);
      this.ph += (rate * (end - i)) / sr;
      if (this.ph >= 1) this.ph -= 1;
      const ta = Math.tan((Math.PI * 260 * 2 ** ((sin01(this.ph) * 0.5 + 0.5) * 4.2)) / sr);
      const tb = Math.tan((Math.PI * 260 * 2 ** ((sin01(this.ph + 0.25) * 0.5 + 0.5) * 4.2)) / sr);
      const ca = (ta - 1) / (ta + 1);
      const cb = (tb - 1) / (tb + 1);
      for (; i < end; i++) {
        let a = L[i]! + this.fbL * 0.55 * mix;
        let b = R[i]! + this.fbR * 0.55 * mix;
        for (let s = 0; s < 6; s++) {
          const ya = ca * a + z[s]!;
          z[s] = a - ca * ya;
          a = ya;
          const yb = cb * b + z[s + 6]!;
          z[s + 6] = b - cb * yb;
          b = yb;
        }
        this.fbL = a;
        this.fbR = b;
        L[i] = L[i]! * (1 - mix * 0.5) + a * mix * 0.6;
        R[i] = R[i]! * (1 - mix * 0.5) + b * mix * 0.6;
      }
    }
    for (let s = 0; s < 12; s++) z[s] = flush(z[s]!);
  }
}

/** A mono delay line with integer and interpolated reads. */
class Line {
  readonly buf: Float32Array;
  readonly mask: number;
  constructor(max: number) {
    const size = 2 ** Math.ceil(Math.log2(max + 4));
    this.buf = new Float32Array(size);
    this.mask = size - 1;
  }
}

/** Plate reverb after Jon Dattorro (1997), with pre-delay, low cut and size control. */
export class Reverb {
  private readonly sr: number;
  private readonly pre: Line;
  private readonly d: Line[];
  private readonly len = new Float64Array(12);
  private w = 0;
  private bw = 0;
  private dampL = 0;
  private dampR = 0;
  private hp = 0;
  private hp2 = 0;
  private ph = 0;
  private tankL = 0;
  private tankR = 0;
  private size = -1;
  private scale = 1;
  private readonly taps = new Int32Array(14);

  // Delay lengths in samples at the paper's 29761 Hz.
  private static readonly BASE = [142, 107, 379, 277, 672, 4453, 1800, 3720, 908, 4217, 2656, 3163];
  private static readonly TAPS = [266, 2974, 1913, 1996, 1990, 187, 1066, 353, 3627, 1228, 2673, 2111, 335, 121];

  constructor(sr: number) {
    this.sr = sr;
    const k = (sr / 29761) * 1.65;
    this.pre = new Line(sr * 0.13);
    this.d = Reverb.BASE.map((n) => new Line(n * k + 64));
  }
  /** Adds the wet signal into outL and outR. */
  process(inL: Buf, inR: Buf, outL: Buf, outR: Buf, n: number, size: number, decay: number, damp: number, preMs: number, gain: number): void {
    const { d, len, taps, sr } = this;
    const want = 0.55 + size * 1.05;
    if (this.size < 0 || Math.abs(want - this.size) > 0.004) {
      this.size = want;
      this.scale = (sr / 29761) * want;
      for (let i = 0; i < 12; i++) len[i] = Math.round(Reverb.BASE[i]! * (i < 4 ? sr / 29761 : this.scale));
      for (let i = 0; i < 14; i++) taps[i] = Math.round(Reverb.TAPS[i]! * this.scale);
    }
    // Loop gain for the requested 60 dB decay time. Half the tank takes about 0.36 s at size 1
    // and applies the gain twice.
    const loop = ((672 + 4453 + 1800 + 3720) * this.scale) / sr;
    const dg = clamp(10 ** ((-1.5 * loop) / Math.max(0.1, decay)), 0, 0.985);
    const dd1 = 0.7;
    const dd2 = clamp(dg + 0.15, 0.25, 0.5);
    const dc = 1 - damp * 0.78;
    const preN = Math.max(1, Math.round((preMs / 1000) * sr));
    const hpc = (Math.PI * 2 * 190) / sr;
    const exc = 9 * (sr / 29761);
    let w = this.w;
    const b0 = d[0]!, b1 = d[1]!, b2 = d[2]!, b3 = d[3]!, b4 = d[4]!, b5 = d[5]!, b6 = d[6]!, b7 = d[7]!;
    const b8 = d[8]!, b9 = d[9]!, b10 = d[10]!, b11 = d[11]!;
    const n0 = len[0]!, n1 = len[1]!, n2 = len[2]!, n3 = len[3]!, n4 = len[4]!, n5 = len[5]!, n6 = len[6]!, n7 = len[7]!;
    const n8 = len[8]!, n9 = len[9]!, n10 = len[10]!, n11 = len[11]!;

    for (let i = 0; i < n; i++, w = (w + 1) & 0x3fffffff) {
      let x = (inL[i]! + inR[i]!) * 0.5;
      this.hp += (x - this.hp) * hpc;
      x -= this.hp;
      this.hp2 += (x - this.hp2) * hpc;
      x -= this.hp2;
      this.pre.buf[w & this.pre.mask] = x;
      x = this.pre.buf[(w - preN) & this.pre.mask]!;
      this.bw += (x - this.bw) * 0.72;
      x = this.bw;

      // Input diffusion
      let z = b0.buf[(w - n0) & b0.mask]!;
      let v = x - 0.75 * z;
      b0.buf[w & b0.mask] = v;
      x = z + 0.75 * v;
      z = b1.buf[(w - n1) & b1.mask]!;
      v = x - 0.75 * z;
      b1.buf[w & b1.mask] = v;
      x = z + 0.75 * v;
      z = b2.buf[(w - n2) & b2.mask]!;
      v = x - 0.625 * z;
      b2.buf[w & b2.mask] = v;
      x = z + 0.625 * v;
      z = b3.buf[(w - n3) & b3.mask]!;
      v = x - 0.625 * z;
      b3.buf[w & b3.mask] = v;
      x = z + 0.625 * v;

      this.ph += 0.71 / sr;
      if (this.ph >= 1) this.ph -= 1;
      const m1 = n4 + exc * sin01(this.ph);
      const m2 = n8 + exc * sin01(this.ph * 1 + 0.25);

      // Left half of the tank
      let q = w - m1 + b4.mask + 1;
      let k = Math.floor(q);
      let f = q - k;
      z = b4.buf[k & b4.mask]! * (1 - f) + b4.buf[(k + 1) & b4.mask]! * f;
      v = x + this.tankR * dg + dd1 * z;
      b4.buf[w & b4.mask] = v;
      b5.buf[w & b5.mask] = z - dd1 * v;
      z = b5.buf[(w - n5) & b5.mask]!;
      this.dampL += (z - this.dampL) * dc;
      let y = this.dampL * dg;
      z = b6.buf[(w - n6) & b6.mask]!;
      v = y - dd2 * z;
      b6.buf[w & b6.mask] = v;
      b7.buf[w & b7.mask] = z + dd2 * v;
      const tl = b7.buf[(w - n7) & b7.mask]!;

      // Right half
      q = w - m2 + b8.mask + 1;
      k = Math.floor(q);
      f = q - k;
      z = b8.buf[k & b8.mask]! * (1 - f) + b8.buf[(k + 1) & b8.mask]! * f;
      v = x + this.tankL * dg + dd1 * z;
      b8.buf[w & b8.mask] = v;
      b9.buf[w & b9.mask] = z - dd1 * v;
      z = b9.buf[(w - n9) & b9.mask]!;
      this.dampR += (z - this.dampR) * dc;
      y = this.dampR * dg;
      z = b10.buf[(w - n10) & b10.mask]!;
      v = y - dd2 * z;
      b10.buf[w & b10.mask] = v;
      b11.buf[w & b11.mask] = z + dd2 * v;
      this.tankR = flush(b11.buf[(w - n11) & b11.mask]!);
      this.tankL = flush(tl);

      const l = b9.buf[(w - taps[0]!) & b9.mask]! + b9.buf[(w - taps[1]!) & b9.mask]! - b10.buf[(w - taps[2]!) & b10.mask]!
        + b11.buf[(w - taps[3]!) & b11.mask]! - b5.buf[(w - taps[4]!) & b5.mask]! - b6.buf[(w - taps[5]!) & b6.mask]!
        - b7.buf[(w - taps[6]!) & b7.mask]!;
      const r = b5.buf[(w - taps[7]!) & b5.mask]! + b5.buf[(w - taps[8]!) & b5.mask]! - b6.buf[(w - taps[9]!) & b6.mask]!
        + b7.buf[(w - taps[10]!) & b7.mask]! - b9.buf[(w - taps[11]!) & b9.mask]! - b10.buf[(w - taps[12]!) & b10.mask]!
        - b11.buf[(w - taps[13]!) & b11.mask]!;
      outL[i]! += l * gain * 0.62;
      outR[i]! += r * gain * 0.62;
    }
    this.w = w;
  }
}

/** Ping-pong delay with filtered, gently saturated repeats. */
export class Delay {
  private readonly sr: number;
  private readonly a: Line;
  private readonly b: Line;
  private w = 0;
  private time = -1;
  private lpL = 0;
  private lpR = 0;
  private hpL = 0;
  private hpR = 0;

  constructor(sr: number) {
    this.sr = sr;
    this.a = new Line(sr * 2.2);
    this.b = new Line(sr * 2.2);
  }
  /** seconds = echo spacing. Output replaces outL and outR's content by adding. */
  process(inL: Buf, inR: Buf, outL: Buf, outR: Buf, n: number, seconds: number, feedback: number, tone: number, gain: number): void {
    const { a, b, sr } = this;
    const target = clamp(seconds * sr, 32, sr * 2.1);
    if (this.time < 0) this.time = target;
    const lpk = 1 - Math.exp((-Math.PI * 2 * tone) / sr);
    const hpk = 1 - Math.exp((-Math.PI * 2 * 180) / sr);
    let w = this.w;
    for (let i = 0; i < n; i++) {
      this.time += (target - this.time) * 0.00022;
      const q = w - this.time + a.mask + 1;
      const k = Math.floor(q);
      const f = q - k;
      let l = a.buf[k & a.mask]! * (1 - f) + a.buf[(k + 1) & a.mask]! * f;
      let r = b.buf[k & b.mask]! * (1 - f) + b.buf[(k + 1) & b.mask]! * f;
      this.lpL += (l - this.lpL) * lpk;
      this.lpR += (r - this.lpR) * lpk;
      this.hpL += (this.lpL - this.hpL) * hpk;
      this.hpR += (this.lpR - this.hpR) * hpk;
      l = this.lpL - this.hpL;
      r = this.lpR - this.hpR;
      const x = (inL[i]! + inR[i]!) * 0.5;
      // Dry signal enters on the left; each repeat crosses to the other side.
      a.buf[w & a.mask] = soft(x * 0.85 + inL[i]! * 0.15 + r * feedback);
      b.buf[w & b.mask] = soft(inR[i]! * 0.15 + l * feedback * 0.96 + x * 0.12);
      outL[i]! += (l * 0.85 + r * 0.25) * gain;
      outR[i]! += (r * 0.85 + l * 0.25) * gain;
      w = (w + 1) & 0x3fffffff;
    }
    this.w = w;
    this.lpL = flush(this.lpL);
    this.lpR = flush(this.lpR);
    this.hpL = flush(this.hpL);
    this.hpR = flush(this.hpR);
  }
}

/**
 * Look-ahead limiter. The gain is a sliding minimum followed by a moving average of the same length,
 * so it has always arrived before the peak does. Half-sample peaks are estimated too.
 */
export class Limiter {
  /** Gain reduction in dB, for the meter. */
  reduction = 0;
  readonly latency: number;
  private readonly dl: Float32Array;
  private readonly dr: Float32Array;
  private readonly gains: Float64Array;
  private readonly dqV: Float64Array;
  private readonly dqI: Float64Array;
  private readonly size: number;
  private head = 0;
  private tail = 0;
  private t = 0;
  private sum: number;
  private rel = 1;
  private readonly hl = new Float64Array(3);
  private readonly hr = new Float64Array(3);

  constructor(sr: number) {
    this.latency = Math.round(sr * 0.0032);
    const n = this.latency;
    this.size = n + 2;
    this.dl = new Float32Array(n + 2);
    this.dr = new Float32Array(n + 2);
    this.gains = new Float64Array(n).fill(1);
    this.sum = n;
    this.dqV = new Float64Array(this.size + 2);
    this.dqI = new Float64Array(this.size + 2);
  }
  process(L: Buf, R: Buf, n: number, sr: number, ceiling: number): void {
    const { dl, dr, gains, dqV, dqI, hl, hr, latency } = this;
    const cap = dqV.length;
    const ring = dl.length;
    const relK = 1 - Math.exp(-1 / (0.085 * sr));
    let worst = 1;
    for (let i = 0; i < n; i++) {
      const l = L[i]!;
      const r = R[i]!;
      let peak = Math.max(Math.abs(l), Math.abs(r));
      // Estimate between-sample peaks from the last four samples.
      const ml = Math.abs((-hl[2]! + 9 * hl[1]! + 9 * hl[0]! - l) * 0.0625);
      const mr = Math.abs((-hr[2]! + 9 * hr[1]! + 9 * hr[0]! - r) * 0.0625);
      if (ml > peak) peak = ml;
      if (mr > peak) peak = mr;
      hl[2] = hl[1]!;
      hl[1] = hl[0]!;
      hl[0] = l;
      hr[2] = hr[1]!;
      hr[1] = hr[0]!;
      hr[0] = r;
      const want = peak > ceiling ? ceiling / peak : 1;

      // Sliding minimum over the look-ahead window.
      while (this.head !== this.tail) {
        const back = (this.tail + cap - 1) % cap;
        if (dqV[back]! >= want) this.tail = back;
        else break;
      }
      dqV[this.tail] = want;
      dqI[this.tail] = this.t;
      this.tail = (this.tail + 1) % cap;
      if (dqI[this.head]! <= this.t - latency - 1) this.head = (this.head + 1) % cap;
      const low = dqV[this.head]!;
      this.rel = low < this.rel ? low : this.rel + (low - this.rel) * relK;

      const gi = this.t % latency;
      this.sum += this.rel - gains[gi]!;
      gains[gi] = this.rel;
      const g = this.sum / latency;
      if (g < worst) worst = g;

      const w = this.t % ring;
      const rd = (this.t + ring - latency) % ring;
      dl[w] = l;
      dr[w] = r;
      L[i] = clamp(dl[rd]! * g, -ceiling, ceiling);
      R[i] = clamp(dr[rd]! * g, -ceiling, ceiling);
      this.t++;
    }
    this.reduction = -gainToDb(worst);
  }
}
