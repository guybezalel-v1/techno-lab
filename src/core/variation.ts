/** Change a pattern without losing what makes it recognisable. */
import { CHANNELS, isMelodic, MAX_STEPS } from './types.ts';
import type { ChannelId, Note, Pattern, ScaleId } from './types.ts';
import { Rng } from './rng.ts';
import { euclid, moveInScale, snapToScale } from './theory.ts';

export interface VaryOptions {
  root: number;
  scale: ScaleId;
  /** 0 barely changes anything, 1 rewrites most of it. */
  amount: number;
  seed: number;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Everything about the notes that can be heard. */
const heard = (notes: Note[]): string => JSON.stringify(notes.map((n) => [n.t, n.d, n.p, n.v, n.c, !!n.a, !!n.s]));

/** A variation that is always different from its source, however few notes there are to work with. */
export function varyPattern(source: Pattern, o: VaryOptions): Pattern {
  const before = heard(source.notes);
  let next = varyOnce(source, o);
  // One pass can leave a sparse pattern exactly as it was, or empty. Try again, a little bolder each time.
  for (let k = 1; k <= 40 && source.notes.length && (!next.notes.length || heard(next.notes) === before); k++) {
    next = varyOnce(source, { ...o, amount: Math.min(1, o.amount + k * 0.06), seed: new Rng(o.seed).fork(`again${k}`).seed });
  }
  return next;
}

function varyOnce(source: Pattern, o: VaryOptions): Pattern {
  const rng = new Rng(o.seed);
  const melodic = isMelodic(source.ch);
  const mono = CHANNELS[source.ch].kind === 'mono';
  const a = Math.min(1, Math.max(0.05, o.amount));
  let notes: Note[] = source.notes.map((n) => ({ ...n }));
  const accents = (n: Note): void => {
    if (rng.chance(a * 0.3)) n.a = !n.a;
    if (rng.chance(a * 0.25)) n.s = !n.s;
  };

  // The first beat of the pattern is its anchor and stays put. A chord that is all there is keeps only its lowest note.
  const only = notes.every((n) => n.t < 1) && (CHANNELS[source.ch].kind === 'poly' || source.len === 1);
  const anchor = new Set(only ? (notes.length > 1 ? notes.slice(0, 1) : []) : notes.filter((n) => n.t < 1));
  notes = notes.filter((n) => only || anchor.has(n) || !rng.chance(a * 0.22) || n.v > 0.9);
  for (const n of notes) {
    if (anchor.has(n)) {
      if (source.ch === 'acid') accents(n);
      continue;
    }
    if (rng.chance(a * 0.5)) n.v = round3(Math.min(1, Math.max(0.2, n.v + rng.range(-0.25, 0.2))));
    if (melodic && rng.chance(a * 0.45)) {
      let p = rng.chance(0.25) ? n.p + rng.pick([12, -12]) : moveInScale(n.p, rng.pick([-2, -1, 1, 2]), o.root, o.scale);
      const base = CHANNELS[source.ch].basePitch;
      if (p > base + 40) p -= 12;
      if (p < base - 14) p += 12;
      // Two voices of one chord never land on the same key.
      if (!notes.some((m) => m !== n && m.p === p && Math.abs(m.t - n.t) < 0.5)) n.p = p;
    }
    if (source.ch === 'acid') accents(n);
  }
  const taken = new Set(notes.map((n) => Math.round(n.t)));
  for (let t = 1; t < source.len; t++) {
    if (taken.has(t) || !rng.chance(a * (t % 2 ? 0.16 : 0.1))) continue;
    if (melodic) {
      const near = notes.reduce<Note | null>((best, n) => (n.t <= t && (!best || n.t > best.t) ? n : best), null) ?? notes[0];
      if (!near || !mono) continue;
      notes.push({ t, d: 0.7, p: near.p, v: 0.6, c: 1 });
    } else notes.push({ t, d: 1, p: notes.length ? rng.pick(notes).p : 60, v: round3(rng.range(0.3, 0.55)), c: rng.chance(0.4) ? 0.6 : 1 });
  }
  // Bigger changes also rework the ending, where a phrase wants to be different.
  if (a > 0.45 && source.len >= 16) {
    const from = source.len - rng.pick([4, 8]);
    const shift = rng.pick([1, -1, 2]);
    notes = notes.map((n) => (n.t >= from ? { ...n, t: round3(from + ((n.t - from + shift + (source.len - from)) % (source.len - from))) } : n));
  }
  return { ...source, notes: notes.sort((x, y) => x.t - y.t || x.p - y.p) };
}

/** Fill a pattern from scratch with something that fits the channel. */
export function randomPattern(ch: ChannelId, len: number, o: VaryOptions): Note[] {
  const rng = new Rng(o.seed);
  const info = CHANNELS[ch];
  const density = 0.25 + o.amount * 0.45;
  const cycle = Math.min(16, len);
  const mask = euclid(Math.max(1, Math.round(cycle * density)), cycle, rng.int(0, 5));
  const home = snapToScale(info.basePitch + ((o.root - info.basePitch) % 12 + 12) % 12, o.root, o.scale);
  const shape = Array.from({ length: cycle }, () => rng.weighted<number>([[0, 5], [-1, 2], [1, 1.4], [2, 2], [4, 1.5], [7, 1]]));
  const notes: Note[] = [];
  for (let t = 0; t < len; t++) {
    const k = t % cycle;
    if (!mask[k]) continue;
    // The last quarter turns away from the repeat.
    const step = t >= len * 0.75 && rng.chance(0.4) ? rng.pick([-1, 2, 4]) : (shape[k] as number);
    const p = isMelodic(ch) ? moveInScale(home, step, o.root, o.scale) : 60;
    notes.push({ t, d: info.kind === 'poly' ? 1.4 : 0.8, p, v: round3(k % 4 === 0 ? 0.9 : rng.range(0.5, 0.85)), c: 1, ...(ch === 'acid' && rng.chance(0.3) ? { a: true } : {}), ...(ch === 'acid' && rng.chance(0.22) ? { s: true } : {}) });
  }
  return notes;
}

/** Hits spread as evenly as possible. */
export const euclidNotes = (ch: ChannelId, hits: number, len: number, rotate: number): Note[] =>
  euclid(hits, len, rotate).flatMap((on, t) => (on ? [{ t, d: 1, p: CHANNELS[ch].basePitch, v: t % 4 === 0 ? 0.92 : 0.72, c: 1 }] : []));

/** Rotate everything by whole steps, wrapping round. */
export const shiftNotes = (p: Pattern, by: number): Pattern => ({ ...p, notes: p.notes.map((n) => ({ ...n, t: round3((((n.t + by) % p.len) + p.len) % p.len) })) });

/** Change the loop length. Growing repeats what was there, so nothing goes quiet. */
export function setLength(p: Pattern, len: number): Pattern {
  const next = Math.max(1, Math.min(MAX_STEPS, Math.round(len)));
  if (next <= p.len) return { ...p, len: next };
  const notes = p.notes.filter((n) => n.t < p.len);
  const out: Note[] = [];
  for (let base = 0; base < next; base += p.len) for (const n of notes) if (n.t + base < next) out.push({ ...n, t: round3(n.t + base) });
  return { ...p, len: next, notes: out };
}
