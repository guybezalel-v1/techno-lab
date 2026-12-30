/** Scales, chords, progressions and voice leading. */
import type { ScaleId } from './types.ts';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

interface ScaleDef {
  name: string;
  steps: readonly number[];
  /** Seven-note scale used to build chords when the scale itself has gaps. */
  harmony?: ScaleId;
}

export const SCALES: Record<ScaleId, ScaleDef> = {
  minor:            { name: 'Minor',             steps: [0, 2, 3, 5, 7, 8, 10] },
  phrygian:         { name: 'Phrygian',          steps: [0, 1, 3, 5, 7, 8, 10] },
  dorian:           { name: 'Dorian',            steps: [0, 2, 3, 5, 7, 9, 10] },
  harmonicMinor:    { name: 'Harmonic minor',    steps: [0, 2, 3, 5, 7, 8, 11] },
  phrygianDominant: { name: 'Phrygian dominant', steps: [0, 1, 4, 5, 7, 8, 10] },
  locrian:          { name: 'Locrian',           steps: [0, 1, 3, 5, 6, 8, 10] },
  minorPentatonic:  { name: 'Minor pentatonic',  steps: [0, 3, 5, 7, 10], harmony: 'minor' },
  blues:            { name: 'Blues',             steps: [0, 3, 5, 6, 7, 10], harmony: 'dorian' },
  melodicMinor:     { name: 'Melodic minor',     steps: [0, 2, 3, 5, 7, 9, 11] },
  mixolydian:       { name: 'Mixolydian',        steps: [0, 2, 4, 5, 7, 9, 10] },
  major:            { name: 'Major',             steps: [0, 2, 4, 5, 7, 9, 11] },
};

export const mod = (n: number, m: number): number => ((n % m) + m) % m;

export const noteName = (midi: number): string => `${NOTE_NAMES[mod(Math.round(midi), 12)]}${Math.floor(Math.round(midi) / 12) - 1}`;
export const keyName = (root: number, scale: ScaleId): string => `${NOTE_NAMES[mod(root, 12)]} ${SCALES[scale].name.toLowerCase()}`;
export const midiToHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Scale degree to MIDI. Degree 7 of a seven-note scale is the root an octave up; negatives go down. */
export function degreeToMidi(root: number, scale: ScaleId, degree: number, octave: number): number {
  const steps = SCALES[scale].steps;
  const n = steps.length;
  const oct = Math.floor(degree / n);
  return 12 * (octave + 1) + mod(root, 12) + (steps[mod(degree, n)] as number) + 12 * oct;
}

export function inScale(midi: number, root: number, scale: ScaleId): boolean {
  return SCALES[scale].steps.includes(mod(midi - root, 12));
}

/** Nearest note of the scale; ties go down, which keeps minor-key lines dark. */
export function snapToScale(midi: number, root: number, scale: ScaleId): number {
  for (let k = 0; k < 12; k++) {
    if (inScale(midi - k, root, scale)) return midi - k;
    if (inScale(midi + k, root, scale)) return midi + k;
  }
  return midi;
}

/** Move a pitch by scale steps rather than semitones. */
export function moveInScale(midi: number, steps: number, root: number, scale: ScaleId): number {
  let p = snapToScale(midi, root, scale);
  const dir = Math.sign(steps);
  for (let i = 0; i < Math.abs(steps); i++) {
    do p += dir;
    while (!inScale(p, root, scale));
  }
  return p;
}

export interface Chord {
  /** Scale degree of the chord root, 0-based. */
  degree: number;
  /** Pitch classes, root first. */
  pcs: number[];
}

/**
 * Stack thirds on a scale degree. Size 3 is a triad, 4 a seventh, 5 a ninth. A diminished fifth and a flat ninth
 * are left out: they turn a chord that should rest into one that wants to go somewhere else.
 */
export function buildChord(root: number, scale: ScaleId, degree: number, size = 3): Chord {
  const h = SCALES[scale].harmony ?? scale;
  const steps = SCALES[h].steps;
  const pcs: number[] = [];
  for (let i = 0; i < size; i++) {
    const pc = mod(root + (steps[mod(degree + i * 2, steps.length)] as number), 12);
    const above = mod(pc - (pcs[0] ?? pc), 12);
    if ((i === 2 && above === 6) || (i === 4 && above === 1)) continue;
    pcs.push(pc);
  }
  return { degree, pcs };
}

/** Root and fifth only: the hollow, ambiguous sound of darker techno. Where the key has no such fifth, root and third. */
export function powerChord(root: number, scale: ScaleId, degree: number): Chord {
  const h = SCALES[scale].harmony ?? scale;
  const steps = SCALES[h].steps;
  const r = mod(root + (steps[mod(degree, steps.length)] as number), 12);
  const fifth = mod(r + 7, 12);
  return { degree, pcs: [r, inScale(fifth, root, h) ? fifth : mod(root + (steps[mod(degree + 2, steps.length)] as number), 12)] };
}

/**
 * Place a chord near the previous one so that each voice moves as little as possible.
 * Every inversion inside the range is tried and the smoothest wins.
 */
export function voiceLead(chord: Chord, previous: readonly number[] | null, low: number, high: number, voices = chord.pcs.length): number[] {
  const wanted = Array.from({ length: voices }, (_, i) => chord.pcs[i % chord.pcs.length] as number);
  let best: number[] = [];
  let bestCost = Infinity;
  const n = wanted.length;
  for (let inv = 0; inv < n; inv++) {
    for (let base = low; base < low + 12; base++) {
      const first = wanted[inv] as number;
      if (mod(base, 12) !== first) continue;
      const notes = [base];
      for (let i = 1; i < n; i++) {
        const pc = wanted[(inv + i) % n] as number;
        let p = (notes[i - 1] as number) + 1;
        while (mod(p, 12) !== pc) p++;
        notes.push(p);
      }
      if ((notes[n - 1] as number) > high) continue;
      let cost: number;
      if (previous && previous.length) {
        cost = 0;
        for (let i = 0; i < n; i++) {
          let near = Infinity;
          for (const q of previous) near = Math.min(near, Math.abs(q - (notes[i] as number)));
          cost += near;
        }
        cost += Math.abs((notes[n - 1] as number) - (previous[previous.length - 1] as number)) * 0.5;
      } else {
        cost = Math.abs((notes[0] as number) - low - 4) + inv * 2;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = notes;
      }
    }
  }
  if (best.length) return best;
  return wanted.map((pc) => {
    let p = low;
    while (mod(p, 12) !== pc) p++;
    return p;
  });
}

/** Four-chord loops as scale degrees, sorted by feeling. */
export const PROGRESSIONS = {
  drone: [[0, 0, 0, 0]],
  dark: [[0, 0, 1, 0], [0, 0, 5, 1], [0, 1, 0, 6], [0, 0, 0, 1], [0, 3, 1, 0]],
  tense: [[0, 1, 0, 1], [0, 0, 6, 1], [0, 4, 1, 0]],
  melodic: [[0, 5, 2, 6], [0, 5, 3, 4], [0, 2, 6, 5], [0, 3, 5, 4], [5, 6, 0, 0], [0, 6, 5, 6], [0, 5, 0, 6]],
  hopeful: [[0, 2, 5, 6], [0, 5, 2, 6], [5, 2, 6, 0], [0, 3, 2, 6]],
  house: [[0, 0, 3, 3], [0, 3, 0, 4], [0, 0, 0, 3], [0, 6, 3, 0]],
} as const;
export type ProgressionMood = keyof typeof PROGRESSIONS;

/**
 * Chords that sound unstable in a scale (diminished and augmented triads) and what to play instead.
 * A loop has to feel at home after sixty repeats, so these are swapped for the nearest relative.
 */
const STAND_INS: Partial<Record<ScaleId, Partial<Record<number, number>>>> = {
  minor: { 1: 5 }, phrygian: { 4: 5 }, dorian: { 5: 3 }, harmonicMinor: { 1: 5, 2: 5, 6: 4 }, phrygianDominant: { 2: 1, 4: 6, 5: 3 },
  melodicMinor: { 2: 3, 5: 3, 6: 4 }, mixolydian: { 2: 3 }, major: { 6: 4 },
};
export function stableProgression(progression: readonly number[], scale: ScaleId): number[] {
  const swap = STAND_INS[SCALES[scale].harmony ?? scale] ?? {};
  return progression.map((d) => swap[d] ?? d);
}

/** Euclidean rhythm: k hits spread as evenly as possible over n steps, rotated by r. */
export function euclid(k: number, n: number, r = 0): boolean[] {
  const out: boolean[] = [];
  const hits = Math.max(0, Math.min(n, Math.round(k)));
  for (let i = 0; i < n; i++) {
    const j = mod(i + r, n);
    out.push(hits > 0 && mod(j * hits, n) < hits);
  }
  return out;
}

const KEY_WORDS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** Parse "F#", "Bb", "e flat", "C sharp". Returns null if it is not a note. */
export function parseNote(text: string): number | null {
  const m = /^([a-g])\s*(#|♯|sharp|b|♭|flat)?$/i.exec(text.trim());
  if (!m) return null;
  const base = KEY_WORDS[(m[1] as string).toLowerCase()] as number;
  const acc = (m[2] ?? '').toLowerCase();
  if (acc === '#' || acc === '♯' || acc === 'sharp') return mod(base + 1, 12);
  if (acc === 'b' || acc === '♭' || acc === 'flat') return mod(base - 1, 12);
  return base;
}
