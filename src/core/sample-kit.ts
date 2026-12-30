/**
 * Built-in one-shots. Each is calculated from a formula the first time it is used, so the library needs no
 * downloads and carries no third-party rights: the sounds are original and free to use, like the rest of the code.
 */
import { Rng } from './rng.ts';

export interface KitSample {
  id: string;
  name: string;
  tags: string;
  seconds: number;
}

type Make = (t: number, i: number, s: State) => [number, number];
interface State {
  sr: number;
  noise: () => number;
  /** Scratch memory for filters. */
  z: Float64Array;
  /** One-pole low-pass using slot k. */
  lp: (k: number, x: number, hz: number) => number;
}
const TAU = Math.PI * 2;
const sin = (hz: number, t: number, ph = 0): number => Math.sin(TAU * hz * t + ph);
const fall = (t: number, seconds: number): number => Math.exp((-6.9 * t) / seconds);

const KIT: (KitSample & { make: Make })[] = [
  {
    id: 'kit-chord', name: 'Minor chord hit', tags: 'stab rave chord', seconds: 1.1,
    make: (t, _i, s) => {
      const e = fall(t, 0.9) * Math.min(1, t * 300);
      let l = 0;
      let r = 0;
      for (const [k, f] of [130.81, 155.56, 196, 261.63, 311.13].entries()) {
        const a = (t * f * 1.003 + k * 0.13) % 1;
        const b = (t * f * 0.997 + k * 0.31) % 1;
        l += 2 * a - 1;
        r += 2 * b - 1;
      }
      const hz = 500 + 5200 * fall(t, 0.35);
      return [s.lp(1, s.lp(0, l * 0.16, hz), hz) * e, s.lp(3, s.lp(2, r * 0.16, hz), hz) * e];
    },
  },
  {
    id: 'kit-voice', name: 'Vowel stab', tags: 'vocal stab house', seconds: 0.55,
    make: (t, i, s) => {
      const f0 = 174.6 * (1 + 0.012 * sin(5.5, t));
      const p = (t * f0) % 1;
      const buzz = (p < 0.12 ? 1 : -0.12) + s.noise() * 0.04;
      // Three resonances of an open "ah".
      let y = 0;
      for (const [k, [hz, g, bw]] of ([[730, 1, 90], [1090, 0.5, 110], [2440, 0.28, 160]] as const).entries()) {
        const r = Math.exp((-Math.PI * bw) / s.sr);
        const c = 2 * r * Math.cos((TAU * hz) / s.sr);
        const a = buzz * (1 - r) + c * s.z[k * 2 + 8]! - r * r * s.z[k * 2 + 9]!;
        s.z[k * 2 + 9] = s.z[k * 2 + 8]!;
        s.z[k * 2 + 8] = a;
        y += a * g;
      }
      void i;
      const e = Math.min(1, t * 90) * fall(Math.max(0, t - 0.12), 0.42);
      return [y * e * 3.2, y * e * 3.2];
    },
  },
  {
    id: 'kit-door', name: 'Steel door', tags: 'industrial metal hit', seconds: 1.8,
    make: (t, _i, s) => {
      let y = 0;
      for (const [k, f] of [87, 143, 231, 317, 498, 671, 1103, 1790].entries()) y += sin(f * (1 + 0.004 * fall(t, 0.1)), t, k) * fall(t, 1.6 / (1 + k * 0.35)) * (0.3 - k * 0.022);
      const hit = s.lp(0, s.noise(), 2600) * fall(t, 0.07) * 1.4;
      return [y * 0.62 + hit, y * 0.58 + hit];
    },
  },
  {
    id: 'kit-gong', name: 'Low gong', tags: 'dark long metal', seconds: 3.6,
    make: (t) => {
      let l = 0;
      let r = 0;
      for (const [k, f] of [58, 97, 131, 173, 219, 289, 402, 531].entries()) {
        const e = fall(t, 3.4 / (1 + k * 0.2)) * Math.min(1, t * (60 - k * 5));
        l += sin(f, t, k * 0.7) * e * 0.17;
        r += sin(f * 1.004, t, k * 1.1) * e * 0.17;
      }
      return [l, r];
    },
  },
  { id: 'kit-snap', name: 'Finger snap', tags: 'house minimal tight', seconds: 0.16, make: (t, _i, s) => {
    const n = s.noise();
    const y = (n - s.lp(0, n, 1500)) * fall(t, 0.05) * 0.8 + sin(1950, t) * fall(t, 0.03) * 0.5;
    return [y, y];
  } },
  { id: 'kit-tamb', name: 'Tambourine', tags: 'house groove metal', seconds: 0.3, make: (t, _i, s) => {
    const n = s.noise();
    const e = fall(t, 0.22) * (0.6 + 0.4 * Math.abs(sin(28, t)));
    const y = (n - s.lp(0, n, 6500)) * e * 0.8 + (sin(8200, t) + sin(9630, t) + sin(11350, t)) * e * 0.1;
    return [y, y * 0.94];
  } },
  { id: 'kit-stomp', name: 'Floor stomp', tags: 'kick body low', seconds: 0.5, make: (t, _i, s) => {
    const y = sin(46 + 52 * fall(t, 0.12), t) * fall(t, 0.36) * 0.95 + s.lp(0, s.noise(), 700) * fall(t, 0.09) * 1.3;
    return [y, y];
  } },
  { id: 'kit-drop', name: 'Water drop', tags: 'minimal blip', seconds: 0.25, make: (t) => {
    const f = 620 + 2400 * t * 5;
    const y = Math.sin(TAU * (620 * t + 6000 * t * t)) * fall(t, 0.16) * Math.min(1, t * 700) * 0.8;
    void f;
    return [y, y];
  } },
  { id: 'kit-glass', name: 'Glass tap', tags: 'bright bell minimal', seconds: 0.9, make: (t) => {
    const y = (sin(2093, t) * fall(t, 0.7) + sin(5277, t) * 0.4 * fall(t, 0.35) + sin(9012, t) * 0.2 * fall(t, 0.12)) * 0.5;
    return [y, y];
  } },
  { id: 'kit-static', name: 'Radio static', tags: 'noise texture industrial', seconds: 1.4, make: (t, i, s) => {
    if (i % 90 === 0) s.z[20] = s.noise();
    const gate = s.z[20]! > -0.2 ? 1 : 0.15;
    const e = Math.min(1, t * 30) * Math.min(1, (1.4 - t) * 8);
    const a = s.noise() * gate;
    const b = s.noise() * gate;
    return [(a - s.lp(0, a, 1800)) * e * 0.34, (b - s.lp(1, b, 1800)) * e * 0.34];
  } },
  { id: 'kit-vinyl', name: 'Vinyl crackle', tags: 'texture noise loop', seconds: 2, make: (_t, _i, s) => {
    const pop = Math.abs(s.noise()) > 0.99955 ? s.noise() * 0.9 : 0;
    const a = s.lp(0, pop, 6500) + s.lp(1, s.noise(), 3200) * 0.014;
    const pop2 = Math.abs(s.noise()) > 0.9997 ? s.noise() * 0.7 : 0;
    const b = s.lp(2, pop2, 6500) + s.lp(3, s.noise(), 3200) * 0.014;
    return [a, b];
  } },
  { id: 'kit-suck', name: 'Reverse breath', tags: 'transition reverse', seconds: 1.2, make: (t, _i, s) => {
    const x = t / 1.2;
    const e = x ** 3 * (x > 0.98 ? (1 - x) * 50 : 1) * 0.75;
    const a = s.noise();
    const b = s.noise();
    const hz = 600 + 7000 * x * x;
    return [s.lp(0, a, hz) * e, s.lp(1, b, hz) * e];
  } },
  { id: 'kit-laser', name: 'Laser zap', tags: 'psy zap', seconds: 0.35, make: (t) => {
    const ph = 80 * t + (5200 * 0.05) * (1 - Math.exp(-t / 0.05));
    const y = Math.sin(TAU * ph) * fall(t, 0.3) * 0.8;
    return [y, y];
  } },
  { id: 'kit-block', name: 'Hollow block', tags: 'percussion wood tribal', seconds: 0.2, make: (t) => {
    const y = (sin(523, t) * fall(t, 0.12) + sin(1267, t) * 0.5 * fall(t, 0.05)) * 0.8;
    return [y, y];
  } },
];

export const SAMPLE_KIT: readonly KitSample[] = KIT.map(({ id, name, tags, seconds }) => ({ id, name, tags, seconds }));

const cache = new Map<string, { sr: number; L: Float32Array; R: Float32Array }>();

export function renderKitSample(id: string, sr = 44100): { sr: number; L: Float32Array; R: Float32Array } | null {
  const found = cache.get(id);
  if (found) return found;
  const k = KIT.find((x) => x.id === id);
  if (!k) return null;
  const n = Math.round(k.seconds * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rng = new Rng(4711);
  const z = new Float64Array(32);
  const state: State = {
    sr, z, noise: () => rng.next() * 2 - 1,
    lp: (slot, x, hz) => {
      const a = 1 - Math.exp((-TAU * hz) / sr);
      z[slot] = z[slot]! + (x - z[slot]!) * a;
      return z[slot]!;
    },
  };
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const [l, r] = k.make(i / sr, i, state);
    const fade = Math.min(1, (n - i) / (sr * 0.008));
    L[i] = l * fade;
    R[i] = r * fade;
    peak = Math.max(peak, Math.abs(L[i]!), Math.abs(R[i]!));
  }
  if (peak > 0) for (let i = 0; i < n; i++) {
    L[i]! *= 0.85 / peak;
    R[i]! *= 0.85 / peak;
  }
  const out = { sr, L, R };
  cache.set(id, out);
  return out;
}
