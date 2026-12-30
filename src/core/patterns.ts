/**
 * Pattern writers. Each one turns a playing style into notes, using rhythm templates that DJs would
 * recognise, chord tones on strong beats, and motifs that repeat before they change.
 */
import { MAX_STEPS, STEPS_PER_BAR } from './types.ts';
import type { ChannelId, MusicSpec, Note, ScaleId } from './types.ts';
import type { Rng } from './rng.ts';
import { buildChord, euclid, inScale, mod, moveInScale, powerChord, snapToScale, stableProgression, voiceLead } from './theory.ts';
import type { Chord } from './theory.ts';

/** Jobs a pattern can do in the arrangement, in slot order. */
export const ROLES = ['main', 'answer', 'peak', 'sparse', 'build', 'fill'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_NAMES: Record<Role, string> = {
  main: 'Main', answer: 'Answer', peak: 'Peak', sparse: 'Sparse', build: 'Build', fill: 'Fill',
};

export interface Draft {
  name: string;
  len: number;
  notes: Note[];
}
export type PartSet = Partial<Record<Role, Draft>>;

export interface Harmony {
  root: number;
  scale: ScaleId;
  /** One chord per bar over eight bars. The first four belong to "main", the rest to "answer". */
  chords: Chord[];
  /** Do the chords move at all? */
  moving: boolean;
}

export interface PartContext {
  rng: Rng;
  spec: MusicSpec;
  harmony: Harmony;
  style: string;
  tags: readonly string[];
  bassFollows: boolean;
  /** Set when a part is written again: it may then leave the shape that suits a new track best. */
  take: boolean;
}

const BAR = STEPS_PER_BAR;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export const makeNote = (t: number, d: number, p: number, v: number, extra: Partial<Note> = {}): Note => ({
  t: round3(t), d: round3(d), p, v: round3(clamp01(v)), c: 1, ...extra,
});

/** "X" accented, "x" normal, "o" ghost, "." rest. One character per sixteenth. */
function hits(mask: string): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  [...mask].forEach((c, t) => {
    if (c === 'X') out.push({ t, v: 0.95 });
    else if (c === 'x') out.push({ t, v: 0.72 });
    else if (c === 'o') out.push({ t, v: 0.42 });
  });
  return out;
}
const bars = (list: readonly string[]): string => list.join('');
const drum = (mask: string, p = 60, scale = 1): Note[] => hits(mask).map((h) => makeNote(h.t, 1, p, h.v * scale));
const draft = (role: Role, notes: Note[], len = MAX_STEPS): Draft => ({ name: ROLE_NAMES[role], len, notes });
const has = (ctx: PartContext, ...words: string[]): boolean => words.some((w) => ctx.tags.includes(w));

/** Small, reproducible velocity changes so machine patterns still breathe. */
const humanise = (notes: Note[], rng: Rng, amount: number): Note[] =>
  notes.map((n) => ({ ...n, v: round3(clamp01(n.v * (1 + (rng.next() - 0.5) * amount))) }));

// ------------------------------------------------------------------- drums

function kick(ctx: PartContext): PartSet {
  const { rng, spec, style } = ctx;
  const four = 'X...X...X...X...';
  const end = rng.pick(['X...X...X...X.o.', 'X...X...X...X..o', 'X...X...X..oX...', 'X...X...X...X...']);
  let bar = four;
  let last = end;
  if (style === 'gallop') {
    bar = rng.pick(['X...X...X...X.xx', 'X..xX...X..xX...', 'X...X.x.X...X.x.']);
    last = 'X...X.x.X.x.X.xx';
  } else if (style === 'broken') {
    bar = rng.pick(['X..X..X...X..X..', 'X.....X...X..X..', 'X..x..X.X..x..X.', 'X...x.X...X..x..']);
    last = rng.pick(['X..X..X...X.X.X.', 'X.....X.X.X..X.x']);
  }
  const busy = spec.complexity > 0.6 && rng.chance(0.5);
  const fills = [
    [four, four, four, 'X...X...........'],
    [four, four, four, 'X...X...X.......'],
    [four, four, four, 'X...X..xX.x.....'],
    [four, four, four, 'X...X...X..x..x.'],
  ];
  return {
    main: draft('main', drum(bars([bar, bar, bar, last]))),
    answer: draft('answer', drum(bars([bar, last, bar, busy ? 'X...X..oX...X.x.' : last]))),
    peak: draft('peak', drum(bars([bar, bar, bar, rng.pick(['X...X...X...X.xx', 'X...X...X..xX.x.', last])]))),
    sparse: draft('sparse', drum(four), 16),
    build: draft('build', drum(four), 16),
    fill: draft('fill', drum(bars(rng.pick(fills)))),
  };
}

function clap(ctx: PartContext): PartSet {
  const { rng, spec, style } = ctx;
  const two = '....X.......X...';
  const base = style === 'sparse' ? '............X...' : two;
  const variant = style === 'double'
    ? rng.pick(['....X..o....X.o.', '....X.....o.X..o', '....X..o....X...'])
    : rng.pick(['....X.......X..o', '....X.......X...', '....X..o....X...']);
  const list = style === 'sparse' ? [base, '................', base, '............X..o'] : [base, base, base, variant];
  const roll = '....X...X.X.xXXX';
  const jitter = spec.randomness > 0.5 ? 0.12 : 0.05;
  return {
    main: draft('main', humanise(drum(bars(list)), rng, jitter)),
    answer: draft('answer', humanise(drum(bars([base, variant, base, rng.pick(['....X.......X.o.', variant])])), rng, jitter)),
    peak: draft('peak', humanise(drum(bars([two, variant, two, '....X..o....X.xo'])), rng, jitter)),
    sparse: draft('sparse', drum('............X...'), 16),
    build: draft('build', drum(bars([two, two, two, '....X.......X...']))),
    fill: draft('fill', drum(bars([two, two, two, roll]))),
  };
}

/** A roll that doubles its speed while it gets louder. */
function snareRoll(from: number, to: number, stages: readonly number[]): Note[] {
  const out: Note[] = [];
  const total = stages.length * BAR;
  stages.forEach((gap, bar) => {
    for (let t = 0; t < BAR; t += gap) {
      const x = (bar * BAR + t) / total;
      const beat = t % 4 === 0 ? 1.12 : 1;
      out.push(makeNote(bar * BAR + t, Math.min(1, gap), 60, (from + (to - from) * x) * beat));
    }
  });
  return out;
}

function snare(ctx: PartContext): PartSet {
  const { rng, style } = ctx;
  const ghosts = ['.......o..o....o', '..o....o......o.', '.......o......o.', '...o......o....o'];
  const ghost = rng.pick(ghosts);
  const breaks = ['....X..o.o..X..o', '....X..x..o.X...', '...oX....o..X.o.', '....X.o...x.X..o'];
  let a: string;
  let b: string;
  if (style === 'break') {
    a = rng.pick(breaks);
    b = rng.pick(breaks);
  } else if (style === 'backbeat') {
    a = '....X.......X...';
    b = '....X.......X.o.';
  } else if (style === 'roll16') {
    a = '..............oo';
    b = '............ooxx';
  } else {
    a = ghost;
    b = rng.pick(ghosts);
  }
  return {
    main: draft('main', humanise(drum(bars([a, a, a, b])), rng, 0.15)),
    answer: draft('answer', humanise(drum(bars([a, b, a, '........o.o.xxXX'])), rng, 0.15)),
    peak: draft('peak', humanise(drum(bars([a, b, a, '....x...x.x.xXXX'])), rng, 0.1)),
    sparse: draft('sparse', drum(bars(['................', '..............o.']), 60), 32),
    build: draft('build', snareRoll(0.22, 0.58, [4, 4, 2, 2])),
    fill: draft('fill', snareRoll(0.45, 1, [2, 1, 1, 0.5]).filter((n) => n.t < 60)),
  };
}

function closedHat(ctx: PartContext): PartSet {
  const { rng, spec, style } = ctx;
  const busy = clamp01(spec.complexity * 0.6 + spec.energy * 0.4);
  const table: Record<string, string[]> = {
    offbeat: ['..X...X...X...X.', '..X...X...X...Xo', '..X..oX...X..oX.'],
    sixteenths: ['oxXxoxXxoxXxoxXx', '.xXo.xXo.xXo.xXo', 'o.Xxo.Xxo.Xxo.Xx', 'ooXoooXoooXoooXx'],
    shuffle: ['x.Xox.Xox.Xox.Xo', '..Xo.oXo..Xo.oXx', 'o.Xo.xXoo.Xo.xXo'],
    minimal: ['..X..o..X.o..X..', '..Xo..X...X.o.X.', '...X..X..o.X..X.', '..X.o...X..o..X.'],
  };
  let options = table[style];
  if (!options) {
    const k = 5 + Math.round(busy * 6);
    options = [0, 2, 3].map((r) => euclid(k, 16, r).map((on, i) => (on ? (i % 4 === 2 ? 'X' : i % 4 === 0 ? 'o' : 'x') : '.')).join(''));
  }
  const a = rng.pick(options);
  const b = rng.pick(options);
  const peakMask = 'oxXxoxXxoxXxoxXx';
  const ghosted = (mask: string): Note[] => {
    const notes = drum(mask);
    // Quiet extra hits that only sometimes play keep long stretches from sounding looped.
    for (let t = 1; t < MAX_STEPS; t += 2) {
      if (mask[t] === '.' && rng.chance(0.06 + spec.randomness * 0.16)) notes.push(makeNote(t, 1, 60, 0.3, { c: 0.5 }));
    }
    return notes;
  };
  const roll32 = (mask: string): Note[] => {
    const notes = drum(mask);
    const at = 48 + rng.pick([6, 10, 14]);
    notes.push(makeNote(at + 0.5, 0.5, 60, 0.5), makeNote(at + 1.5, 0.5, 60, 0.55));
    return notes;
  };
  return {
    main: draft('main', humanise(ghosted(bars([a, a, a, a])), rng, 0.14)),
    answer: draft('answer', humanise(ghosted(bars([a, b, a, b])), rng, 0.14)),
    peak: draft('peak', humanise(roll32(bars([peakMask, peakMask, peakMask, peakMask])), rng, 0.12)),
    sparse: draft('sparse', drum(style === 'minimal' ? '..X.......X.....' : '..X...X...X...X.', 60, 0.8), 16),
    build: draft('build', drum(bars([a, a, peakMask, peakMask]))),
    fill: draft('fill', roll32(bars([a, a, a, 'oxXxoxXxXXXXXXXX']))),
  };
}

function openHat(ctx: PartContext): PartSet {
  const { rng, style } = ctx;
  const off = '..X...X...X...X.';
  const single = rng.pick(['..........X.....', '..............X.', '......X.........']);
  const a = style === 'single' ? single : off;
  const b = style === 'single' ? rng.pick(['..........X...o.', '......X.......X.']) : rng.pick(['..X...X...X...Xo', '..X...X..oX...X.', off]);
  return {
    main: draft('main', drum(bars([a, a, a, b]))),
    answer: draft('answer', drum(bars([a, b, a, b]))),
    peak: draft('peak', drum(bars([off, off, off, '..X...X...X.x.X.']))),
    sparse: draft('sparse', drum('..............X.'), 16),
    build: draft('build', drum(off), 16),
    fill: draft('fill', drum(bars([a, a, a, '..X...X.........']))),
  };
}

function ride(ctx: PartContext): PartSet {
  const { rng, style } = ctx;
  const table: Record<string, string> = {
    offbeat: '..X...X...X...X.', quarters: 'X...X...X...X...', eighths: 'x.X.x.X.x.X.x.X.',
  };
  const a = table[style] ?? '..X...X...X...X.';
  return {
    main: draft('main', humanise(drum(a, 60, 0.85), rng, 0.1), 16),
    answer: draft('answer', humanise(drum(bars([a, a, a, rng.pick(['x.X.x.X.x.X.xxX.', '..X..oX...X..oXo'])])), rng, 0.1)),
    peak: draft('peak', humanise(drum(bars(['x.X.x.X.x.X.x.X.', 'x.X.x.X.x.X.xoX.'])), rng, 0.1), 32),
    sparse: draft('sparse', drum('........X.......', 60, 0.7), 16),
    build: draft('build', drum(a, 60, 0.7), 16),
    fill: draft('fill', drum(bars([a, a, a, 'X.X.X.X.XXXXXXXX']))),
  };
}

function percussion(ctx: PartContext): PartSet {
  const { rng, spec, style } = ctx;
  const density = clamp01(spec.complexity * 0.7 + spec.energy * 0.2);
  /** Give a rhythm two or three drums' worth of pitches that always fall the same way. */
  const tuned = (mask: string, pitches: readonly number[], scale = 1): Note[] =>
    hits(mask).map((h, i) => makeNote(h.t, 1, 60 + (pitches[i % pitches.length] as number), h.v * scale));
  const poly = spec.polyrhythm > 0.35 || style === 'poly';
  let a: string;
  let b: string;
  let pitches: readonly number[] = [0];
  let len = 16;
  switch (style) {
    case 'conga':
      a = rng.pick(['..x..xX...x..xX.', '...x..X..x.x..X.', '..Xx..x...Xx.x..']);
      b = rng.pick(['..x..xX..x.x.xXx', '...x..X..xXx..Xo']);
      pitches = rng.pick([[0, 0, 5, 0, 7], [5, 0, 0, 7, 0], [0, 5, 0]]);
      break;
    case 'shaker':
      a = 'oxXxoxXxoxXxoxXx';
      b = 'oxXxoxXxoxXxoXXX';
      break;
    case 'toms':
      a = rng.pick(['...x..X....x..X.', 'x..x..x...x..x..', '......X..X....X.']);
      b = rng.pick(['...x..X..x.x..Xx', 'x..x..x.x.x.x.xx']);
      pitches = rng.pick([[0, 3, 0, 7], [0, -2, 5], [7, 3, 0]]);
      break;
    case 'metal':
      a = rng.pick(['......X.........', '..........X..x..', '...X......X.....', '.....x.......X..']);
      b = rng.pick(['......X....x....', '...X..x...X.....', '.....x.......X.x']);
      pitches = rng.pick([[0], [0, 1], [0, -5]]);
      break;
    default: {
      const k = 3 + Math.round(density * 5);
      const make = (r: number, n = 16): string => euclid(k, n, r).map((on, i) => (on ? (i % 8 === 3 ? 'X' : 'x') : '.')).join('');
      a = make(rng.int(1, 5));
      b = make(rng.int(1, 5));
      pitches = rng.pick([[0, 7, 0], [0, 3, 5, 0], [0, 12, 0, 7], [0]]);
    }
  }
  if (poly) {
    // An odd-length loop slides across the bar and only lines up again after several bars.
    len = rng.pick([12, 20, 24, 28, 14, 10]);
    const k = Math.max(2, Math.round(len * (0.2 + density * 0.18)));
    a = euclid(k, len, rng.int(0, 4)).map((on, i) => (on ? (i % 6 === 0 ? 'X' : 'x') : '.')).join('');
  }
  const main = humanise(tuned(poly ? a : bars([a, a, a, b]), pitches), rng, 0.2);
  const alt = humanise(tuned(bars([a.padEnd(16, '.').slice(0, 16), b, a.padEnd(16, '.').slice(0, 16), b]), pitches), rng, 0.2);
  const fillBar = rng.pick(['x..x..x.x.x.xXXX', '......x.x.xXx.XX', 'x.x...X.x.xxXxXX']);
  return {
    main: draft('main', main, poly ? len : MAX_STEPS),
    answer: draft('answer', alt),
    peak: draft('peak', humanise(tuned(bars([b, b, b, fillBar]), pitches), rng, 0.15)),
    sparse: draft('sparse', tuned(bars(['................', a.padEnd(16, '.').slice(0, 16)]), pitches, 0.8), 32),
    build: draft('build', tuned(bars([a.padEnd(16, '.').slice(0, 16), b, b, fillBar]), pitches)),
    fill: draft('fill', tuned(bars(['................', '................', a.padEnd(16, '.').slice(0, 16), fillBar]), [...pitches, 5, 3])),
  };
}

// --------------------------------------------------------------- low end

/** Root of the key somewhere from E1 to D#2, where a bass still speaks on club systems. */
export function bassRoot(root: number): number {
  const m = 24 + mod(root, 12);
  return m < 28 ? m + 12 : m;
}
const chordAt = (h: Harmony, answer: boolean, bar: number): Chord => h.chords[(answer ? 4 : 0) + (bar % 4)] as Chord;
const chordRootNear = (chord: Chord, near: number): number => {
  const pc = chord.pcs[0] as number;
  let p = Math.floor(near / 12) * 12 + pc;
  while (p > near + 6) p -= 12;
  while (p < near - 5) p += 12;
  return p;
};

function bassline(ctx: PartContext): PartSet {
  const { rng, spec, harmony, style, bassFollows } = ctx;
  const home = bassRoot(harmony.root);
  const long = has(ctx, 'long', 'sustained');
  const masks: Record<string, readonly string[]> = {
    offbeat: ['..X...X...X...X.'],
    roll: ['.xXx.xXx.xXx.xXx', '.oXx.oXx.oXx.oXx'],
    gallop: ['..xX..xX..xX..xX'],
    dotted: ['..X..X....X..X..', '...X..X...X..X..', '..X..X..X...X.X.'],
    psy: ['.XxX.XxX.XxX.XxX'],
    house: ['..X..x.X..X...x.', 'X..x..X...X..x..', '..Xx..X..x.X..x.', 'X..X..x.X...X.x.'],
    pulse: ['x.X.x.X.x.X.x.X.'],
    riff: ['X..X..X...X..X..', '..X..X.X..X..X..', 'X...X..X..X.X...'],
  };
  const pool = masks[style] ?? (masks.offbeat as readonly string[]);
  const base = rng.pick(pool);
  const gate = { offbeat: 1.5, roll: 0.82, gallop: 0.85, dotted: 1.4, psy: 0.72, house: 0.95, pulse: 1.3, riff: 1.6 }[style] ?? 1;
  const seventh = snapToScale(home - 2, harmony.root, harmony.scale);
  const second = snapToScale(home + 1, harmony.root, harmony.scale);
  const third = snapToScale(home + 3, harmony.root, harmony.scale);
  const fifth = snapToScale(home + 7, harmony.root, harmony.scale);
  // Passing notes, weighted by mood. Darker tracks lean on the flat second.
  const tension = (): number => rng.weighted<number>([[seventh, 3], [second, 1 + spec.darkness * 3], [third, 2.5], [fifth, 1.5], [home + 12, 1.5]]);
  const melodic = style === 'house' || style === 'riff';
  const cell = melodic ? Array.from({ length: 8 }, (_, i) => (i === 0 ? home : rng.weighted<number>([[home, 5], [seventh, 2], [third, 2], [home + 12, 1.6], [fifth, 1.4]]))) : null;

  const write = (answer: boolean, move: number, dense: boolean): Note[] => {
    const out: Note[] = [];
    for (let bar = 0; bar < 4; bar++) {
      const chord = chordAt(harmony, answer, bar);
      const shift = bassFollows ? chordRootNear(chord, home) - home : 0;
      const line = hits(base);
      line.forEach((h, i) => {
        let p = cell ? (cell[i % cell.length] as number) : home;
        if (p !== home && shift) p = snapToScale(p + shift, harmony.root, harmony.scale);
        else p += shift;
        const lastBar = bar === 3;
        const tail = lastBar && i >= line.length - 2;
        if (tail && rng.chance(move)) p = snapToScale(tension() + shift, harmony.root, harmony.scale);
        else if (!cell && dense && rng.chance(0.1)) p += 12;
        const extra: Partial<Note> = {};
        if (melodic && i > 0 && rng.chance(0.14)) extra.s = true;
        out.push(makeNote(bar * BAR + h.t, long ? gate * 1.6 : gate, p, h.v, extra));
      });
      if (dense && style !== 'psy' && rng.chance(0.6) && !out.some((n) => n.t === bar * BAR + 15)) out.push(makeNote(bar * BAR + 15, 0.7, home + shift, 0.5));
    }
    return out;
  };
  const main = write(false, 0.45, false);
  const answer = write(true, 0.8, false);
  return {
    main: draft('main', main),
    answer: draft('answer', answer),
    peak: draft('peak', write(false, 0.9, true)),
    sparse: draft('sparse', main.filter((n) => n.t % 8 >= 2 && n.t % 8 < 4)),
    build: draft('build', main),
    fill: draft('fill', main.filter((n) => n.t < 56)),
  };
}

/** Where the sub plays in a bar: step and length. All of them leave room for the kick. */
const SUB_SHAPES: Record<string, readonly (readonly [number, number])[]> = {
  off: [[2, 1.8], [6, 1.8], [10, 1.8], [14, 1.8]],
  between: [[1, 2.8], [5, 2.8], [9, 2.8], [13, 2.8]],
  skip: [[3, 1.8], [6, 1.8], [11, 1.8], [14, 1.8]],
  half: [[2, 5.6], [10, 5.6]],
  long: [[0, BAR * 0.98]],
};

function subBass(ctx: PartContext): PartSet {
  const { rng, harmony, style, bassFollows } = ctx;
  const home = bassRoot(harmony.root);
  const shape = SUB_SHAPES[style] ?? (ctx.take ? rng.pick(Object.values(SUB_SHAPES)) : (SUB_SHAPES.off as readonly (readonly [number, number])[]));
  const write = (answer: boolean, held: boolean): Note[] => {
    const out: Note[] = [];
    for (let bar = 0; bar < 4; bar++) {
      const p = bassFollows ? chordRootNear(chordAt(harmony, answer, bar), home) : home;
      for (const [t, d] of held ? (SUB_SHAPES.long as typeof shape) : shape) out.push(makeNote(bar * BAR + t, d, p, 0.85));
    }
    return out;
  };
  return {
    main: draft('main', write(false, false)),
    answer: draft('answer', write(true, false)),
    peak: draft('peak', write(false, false)),
    sparse: draft('sparse', write(false, true)),
    build: draft('build', write(false, false)),
    fill: draft('fill', write(false, false).filter((n) => n.t < 56)),
  };
}

function rumble(ctx: PartContext): PartSet {
  const { rng, harmony, style, spec } = ctx;
  const home = bassRoot(harmony.root);
  const masks: Record<string, readonly string[]> = {
    roll: ['.oxX.oxX.oxX.oxX', '.xxX.xxX.xxX.xxX'],
    push: ['..xX..xX..xX..xX', '..Xx..Xx..Xx..Xx'],
    off: ['..X...X...X...X.'],
  };
  const a = rng.pick(masks[style] ?? (masks.roll as readonly string[]));
  const b = rng.pick(['.oxX.oxX.oxX.xXX', '.oxX..xX.oxX..xX', a]);
  const dip = snapToScale(home + (spec.darkness > 0.6 ? 1 : -2), harmony.root, harmony.scale);
  const write = (list: readonly string[], bend: boolean): Note[] =>
    hits(bars(list)).map((h) => makeNote(h.t, 0.95, bend && h.t >= 60 ? dip : home, h.v));
  return {
    main: draft('main', write([a, a, a, a], false)),
    answer: draft('answer', write([a, a, a, b], true)),
    peak: draft('peak', write([a, b, a, b], true)),
    sparse: draft('sparse', write(['..o...o...o...o.'], false), 16),
    build: draft('build', write([a, a, a, a], false)),
    fill: draft('fill', write([a, a, a, '.oxX.oxX........'], false)),
  };
}

// ------------------------------------------------------------------- acid

function acidLine(ctx: PartContext): PartSet {
  const { rng, spec, harmony, style } = ctx;
  const home = bassRoot(harmony.root) + 12;
  const { root, scale } = harmony;
  const deg = (steps: number): number => moveInScale(home, steps, root, scale);
  const flatSecond = inScale(home + 1, root, scale);

  // Rhythm: a busy line with a few well-placed rests, chosen from phrases that work on the machine.
  const rhythms: Record<string, readonly string[]> = {
    busy: ['xxxXx.xxXxx.xXxx', 'xx.xxXx.xxXxx.Xx', 'Xxx.xxX.xXxxx.xX', 'xxXx.xxXx.xxXx.x'],
    squelch: ['X..x.xX..x.X..x.', 'x.Xx..x.X.xx..X.', 'X.x..Xx..x.X.x.x', '..Xx.X..x.X..xX.'],
    hypno: ['X..X..X..X..X.X.', 'x.xXx.xXx.xXx.xX', 'X.x.X.xxX.x.X.xx', 'xx.xxx.xxx.xxx.x'],
    sparse: ['X.....x...X.....', '..X..x....X..x..', 'X..x......x..X..'],
  };
  const mask = rng.pick(rhythms[style] ?? (rhythms.busy as readonly string[]));

  // Pitch: the root is home, and everything else pulls away from it and back.
  const palette: [number, number][] = [
    [home, 6], [home + 12, 2.4], [deg(-1), 1.6], [deg(2), 2], [snapToScale(home + 7, root, scale), 1.2],
    [flatSecond ? home + 1 : deg(1), 0.6 + spec.darkness * 1.6], [deg(3), 0.8], [home - 12, 0.7],
  ];
  // Fewer different notes make a line hypnotic; more make it chatty.
  const size = style === 'hypno' ? 3 : 4 + Math.round(spec.complexity * 3);
  const chosen: [number, number][] = [palette[0] as [number, number]];
  while (chosen.length < size) {
    const next = rng.weighted(palette.map((x) => [x, chosen.includes(x) ? 0 : x[1]] as const));
    if (chosen.includes(next)) break;
    chosen.push(next);
  }
  const slideP = 0.16 + spec.complexity * 0.16;
  const accentGrid = rng.pick([euclid(5, 16, 0), euclid(3, 8, 0).concat(euclid(3, 8, 0)), euclid(6, 16, 2), euclid(4, 16, 2)]);

  const cell = (m: string): Note[] => {
    const out: Note[] = [];
    let previous = home;
    hits(m).forEach((h, i) => {
      const strong = h.t % 8 === 0;
      let p = strong && rng.chance(0.75) ? home : rng.weighted(chosen);
      // No more than two big leaps in a row, or the line stops being singable.
      if (Math.abs(p - previous) > 12) p = home;
      const slide = i > 0 && p !== previous && rng.chance(slideP);
      out.push(makeNote(h.t, 0.62, p, 0.72 + (h.v - 0.72) * 0.6, { ...(slide ? { s: true } : {}), ...(accentGrid[h.t] ? { a: true } : {}) }));
      previous = p;
    });
    return out;
  };
  const one = cell(mask);
  /** Keep the front of the bar, answer with a different ending. */
  const ending = (notes: Note[], from: number): Note[] => {
    const tail = cell(mask).filter((n) => n.t >= from);
    return [...notes.filter((n) => n.t < from), ...tail];
  };
  const two = ending(one, rng.pick([8, 10, 12]));
  const turn = ending(one, 12).map((n) => (n.t >= 12 ? { ...n, p: rng.chance(0.4) ? n.p + 12 : n.p, a: true } : n));
  const at = (notes: Note[], bar: number, up = 0): Note[] => notes.map((n) => ({ ...n, t: round3(n.t + bar * BAR), p: n.p + up }));
  const lift = harmony.moving ? (chordAt(harmony, true, 2).pcs[0] as number) - mod(root, 12) : 0;
  const liftN = snapToScale(home + (lift > 6 ? lift - 12 : lift), root, scale) - home;
  const main = [...at(one, 0), ...at(two, 1), ...at(one, 2), ...at(turn, 3)];
  const answer = [...at(one, 0), ...at(two, 1), ...at(one, 2).map((n) => ({ ...n, p: snapToScale(n.p + liftN, root, scale) })), ...at(turn, 3)];
  const dense = cell('xXxxxXxxxXxxXxxX');
  const high = dense.map((n, i) => (i % 5 === 3 ? { ...n, p: Math.min(home + 24, n.p + 12), s: true } : n));
  return {
    main: draft('main', main),
    answer: draft('answer', answer),
    peak: draft('peak', [...at(dense, 0), ...at(two, 1), ...at(high, 2), ...at(turn, 3)]),
    sparse: draft('sparse', at(one.filter((n) => n.t % 4 !== 1 && n.t % 4 !== 3), 0), 16),
    build: draft('build', [...at(one, 0), ...at(one, 1), ...at(dense, 2), ...at(high, 3)]),
    fill: draft('fill', [...at(one, 0), ...at(two, 1), ...at(one, 2), ...at(high.filter((n) => n.t < 12), 3)]),
  };
}

// ------------------------------------------------------------ chords & pads

const voicing = (chord: Chord, previous: number[] | null, low: number, high: number, voices: number): number[] =>
  voiceLead(chord, previous, low, high, Math.max(2, Math.min(voices, chord.pcs.length + 1)));

function pads(ctx: PartContext): PartSet {
  const { rng, spec, harmony, style } = ctx;
  // The chords belong to the track, so a new take voices them differently instead of changing them.
  const low = 50 - Math.round(spec.darkness * 5) + (ctx.take ? rng.pick([-4, -2, 0, 3, 5]) : 0);
  const voices = (style === 'drone' ? 3 : 4) + (ctx.take ? rng.pick([0, 0, 1, -1]) : 0);
  let previous: number[] | null = null;
  const phrase = (answer: boolean): number[][] => {
    const out: number[][] = [];
    for (let bar = 0; bar < 4; bar++) {
      const c = chordAt(harmony, answer, bar);
      previous = voicing(c, previous, low, low + 26, voices);
      out.push(previous);
    }
    return out;
  };
  const sustain = (chords: number[][], vel: number): Note[] => {
    const out: Note[] = [];
    let bar = 0;
    while (bar < 4) {
      let span = 1;
      while (bar + span < 4 && String(chords[bar + span]) === String(chords[bar])) span++;
      for (const p of chords[bar] as number[]) out.push(makeNote(bar * BAR, span * BAR * 0.99, p, vel));
      bar += span;
    }
    return out;
  };
  const stabs = (chords: number[][]): Note[] => {
    const mask = rng.pick(['..X...x...X..x..', '..X..x....X.....', '...X..x...X...x.']);
    return chords.flatMap((c, bar) => hits(mask).flatMap((h) => c.map((p) => makeNote(bar * BAR + h.t, 1.4, p, h.v * 0.85))));
  };
  const a = phrase(false);
  const b = phrase(true);
  if (style === 'stabs') {
    return {
      main: draft('main', stabs(a)), answer: draft('answer', stabs(b)), peak: draft('peak', stabs(a)),
      sparse: draft('sparse', sustain(a, 0.6)), build: draft('build', sustain(a, 0.7)), fill: draft('fill', stabs(a).filter((n) => n.t < 52)),
    };
  }
  /** A slow melody on top of the chord: one note moves while the rest hold. */
  const moving = (chords: number[][], vel: number): Note[] => {
    const base = sustain(chords, vel);
    if (style === 'drone' && spec.darkness > 0.5) {
      const top = Math.max(...(chords[0] as number[]));
      const colour = snapToScale(top + (spec.darkness > 0.7 ? 1 : 2), harmony.root, harmony.scale);
      base.push(makeNote(40, 22, colour, vel * 0.7));
    } else if (style === 'swell') {
      for (let bar = 0; bar < 4; bar += 2) {
        const c = chords[bar] as number[];
        const top = c[c.length - 1] as number;
        let p = moveInScale(top, rng.pick([1, 2, 3]), harmony.root, harmony.scale);
        // Held this long, the note right above the root would grind.
        if (mod(p - harmony.root, 12) === 1) p = moveInScale(p, 1, harmony.root, harmony.scale);
        base.push(makeNote(bar * BAR + 8, 14, p, vel * 0.75));
      }
    }
    return base;
  };
  return {
    main: draft('main', moving(a, 0.72)),
    answer: draft('answer', moving(b, 0.72)),
    peak: draft('peak', sustain(a, 0.85)),
    sparse: draft('sparse', sustain(a.map((c) => c.slice(0, 2)), 0.6)),
    build: draft('build', sustain(a, 0.8)),
    fill: draft('fill', sustain(b, 0.8).map((n) => ({ ...n, d: Math.min(n.d, Math.max(1, 60 - n.t)) })).filter((n) => n.t < 60)),
  };
}

// -------------------------------------------------------------------- lead

/** A short idea: rhythm plus contour in scale steps, later fitted to whichever chord is sounding. */
interface Motif {
  t: number;
  d: number;
  step: number;
  v: number;
}

function motif(ctx: PartContext, mask: string, reach: number): Motif[] {
  const { rng } = ctx;
  const list = hits(mask);
  let step = rng.pick([0, 2, 4]);
  let run = 0;
  return list.map((h, i) => {
    if (i > 0) {
      // Mostly steps, some thirds, and a leap is answered by moving back the other way.
      const back = Math.abs(run) >= 3 ? -Math.sign(run) : 0;
      const move = back || rng.weighted<number>([[1, 3], [-1, 3.4], [2, 1.6], [-2, 1.6], [0, 1.4], [4, 0.5], [-3, 0.6]]);
      run = Math.sign(move) === Math.sign(run) ? run + move : move;
      step = Math.max(-reach, Math.min(reach, step + move));
    }
    const next = list[i + 1]?.t ?? BAR;
    return { t: h.t, d: next - h.t, step, v: h.v };
  });
}

function leadLine(ctx: PartContext): PartSet {
  const { rng, spec, harmony, style } = ctx;
  const { root, scale } = harmony;
  const centre = snapToScale(64 - Math.round(spec.darkness * 5), root, scale);

  if (style === 'stab') return stabLine(ctx);
  if (style === 'riff' || style === 'hoover') return riffLine(ctx);

  const masks = style === 'bell'
    ? ['X.....x.........', '....X.....x.....', 'X.........x.....', '..X.....X.......']
    : style === 'call'
      ? ['X.xx.xX.x.X.....', 'x.X.xxX...X.x...', 'XxX.x.Xx........', 'X..x.xX.xxX.....']
      : ['X.....x...X.....', 'X...x.X.....x...', 'X.......x..xX...', '..X..x..X.....x.', 'X..x..X...x.....'];
  const legato = style === 'melody' && !has(ctx, 'pluck', 'short');
  const reach = 4 + Math.round(spec.complexity * 3);
  const idea = motif(ctx, rng.pick(masks), reach);
  const reply = motif(ctx, rng.pick(masks), reach);

  const place = (m: Motif[], bar: number, answer: boolean, shift: number, last: boolean): Note[] => {
    const chord = chordAt(harmony, answer, bar);
    return m.map((x, i) => {
      let p = moveInScale(centre, x.step + shift, root, scale);
      // Strong beats and long notes land on the chord.
      const strong = x.t % 8 === 0 || x.d >= 4;
      if (strong) p = nearestOf(p, chord.pcs);
      if (last && i === m.length - 1) p = nearestOf(p, [chord.pcs[0] as number, chord.pcs[chord.pcs.length - 1] as number]);
      const d = legato ? Math.min(x.d * 0.96, 12) : Math.min(x.d * 0.7, style === 'bell' ? 6 : 1.4);
      return makeNote(bar * BAR + x.t, Math.max(0.5, d), p, x.v * 0.95);
    });
  };
  const thin = (m: Motif[]): Motif[] => m.filter((_, i) => i % 2 === 0 || i === m.length - 1);
  const rest: Motif[] = [];
  // Idea, answer, idea again a step away, and a cadence: the shape listeners expect.
  const sequence = rng.pick([1, -1, 2]);
  const write = (answer: boolean, up: number): Note[] => [
    ...place(idea, 0, answer, up, false),
    ...place(style === 'call' ? rest : reply, 1, answer, up, false),
    ...place(idea, 2, answer, up + sequence, false),
    ...place(style === 'call' ? thin(idea) : thin(reply), 3, answer, up, true),
  ];
  const main = write(false, 0);
  return {
    main: draft('main', main),
    answer: draft('answer', write(true, rng.pick([0, 0, 1, -1]))),
    peak: draft('peak', [...write(false, 0), ...(spec.energy > 0.6 ? main.filter((n) => n.t % 16 === 0).map((n) => ({ ...n, p: n.p + 12, v: n.v * 0.7 })) : [])]),
    sparse: draft('sparse', [...place(thin(idea), 0, false, 0, false), ...place(thin(idea), 2, false, sequence, true)]),
    build: draft('build', write(false, 2)),
    fill: draft('fill', write(true, 0).filter((n) => n.t < 52)),
  };
}

const nearestOf = (p: number, pcs: readonly number[]): number => {
  for (let k = 0; k < 12; k++) {
    if (pcs.includes(mod(p - k, 12))) return p - k;
    if (pcs.includes(mod(p + k, 12))) return p + k;
  }
  return p;
};

/** Chord stabs in one fixed shape, the way a sampled chord would move. */
function stabLine(ctx: PartContext): PartSet {
  const { rng, spec, harmony } = ctx;
  const { root, scale } = harmony;
  const low = 55 - Math.round(spec.darkness * 5);
  const sparse = spec.energy < 0.5 || has(ctx, 'dub', 'deep', 'hypnotic');
  const masks = sparse
    ? ['...X......x.....', '..X..x..........', '......X...x.....', '...X............', '.......X......x.']
    : ['X..X..X.........', '..X..X..x..X....', '...X..X...X..x..', 'X..x..X..X......', '..X..X....X..X..'];
  const a = rng.pick(masks);
  const b = rng.pick(masks.filter((m) => m !== a));
  const size = spec.complexity > 0.55 ? 4 : 3;
  // The shape is a chord on the root, kept parallel as the harmony moves.
  const shape = voiceLead(buildChord(root, scale, 0, size), null, low, low + 24);
  const chord = (answer: boolean, bar: number): number[] => {
    const d = chordRootNear(chordAt(harmony, answer, bar), low + 4) - chordRootNear({ degree: 0, pcs: [mod(root, 12)] }, low + 4);
    return shape.map((p) => snapToScale(p + d, root, scale));
  };
  const write = (answer: boolean, list: readonly string[]): Note[] =>
    list.flatMap((m, bar) => hits(m).flatMap((h) => [...new Set(chord(answer, bar))].map((p) => makeNote(bar * BAR + h.t, 1.2, p, h.v))));
  return {
    main: draft('main', write(false, [a, a, a, b])),
    answer: draft('answer', write(true, [a, b, a, b])),
    peak: draft('peak', write(false, ['X..X..X..X..X...', a, 'X..X..X..X..X...', b])),
    sparse: draft('sparse', write(false, [a, '................', a.slice(0, 8).padEnd(16, '.'), '................'])),
    build: draft('build', write(false, [a, a, 'X...X...X...X...', 'X.X.X.X.XXXX....'])),
    fill: draft('fill', write(true, [a, b, a, '................'])),
  };
}

/** Peak-time riffs: one bar that drills in, with a twist at the end of the phrase. */
function riffLine(ctx: PartContext): PartSet {
  const { rng, spec, harmony, style } = ctx;
  const { root, scale } = harmony;
  const home = bassRoot(root) + 24;
  const deg = (n: number): number => moveInScale(home, n, root, scale);
  const hoover = style === 'hoover';
  const masks = hoover
    ? ['X.......X..X....', 'X.....X.....X...', 'X...X.....X.X...']
    : ['X..X..X.X..X..X.', 'X.xX.xX.X.xX.xX.', '..X..X..X..X..X.', 'X.X..X.X.X..X.X.', 'XxX.XxX.XxX.X.X.'];
  const mask = rng.pick(masks);
  const line = hits(mask);
  // Two or three pitches carry the riff. The last one creates the pull back to the start.
  const pull = rng.weighted<number>([[deg(1), 1 + spec.darkness * 2], [deg(-1), 2], [deg(2), 2], [deg(5) > home + 9 ? deg(4) : deg(5), 1]]);
  const colour = rng.pick([deg(2), deg(4), home]);
  const shape = line.map((_, i) => {
    const x = i / Math.max(1, line.length - 1);
    return x < 0.5 ? home : x < 0.8 ? colour : pull;
  });
  const write = (answer: boolean, up: number, chordal: boolean): Note[] => {
    const out: Note[] = [];
    for (let bar = 0; bar < 4; bar++) {
      const move = harmony.moving ? chordRootNear(chordAt(harmony, answer, bar), home) - home : 0;
      line.forEach((h, i) => {
        let p = (shape[i] as number) + move + up;
        if (bar === 3 && i >= line.length - 2) p = deg(rng.pick([1, 2, 3, -1])) + move + up;
        p = snapToScale(p, root, scale);
        const next = line[i + 1]?.t ?? BAR;
        const d = hoover ? (next - h.t) * 0.92 : Math.min(1.1, (next - h.t) * 0.8);
        out.push(makeNote(bar * BAR + h.t, d, p, h.v));
        if (chordal && h.v > 0.8 && inScale(p + 7, root, scale)) out.push(makeNote(bar * BAR + h.t, d, p + 7, h.v * 0.8));
      });
    }
    return out;
  };
  const main = write(false, 0, spec.energy > 0.6);
  return {
    main: draft('main', main),
    answer: draft('answer', write(true, 0, spec.energy > 0.6)),
    peak: draft('peak', [...write(false, 0, true), ...main.filter((n) => n.t % 4 === 0).map((n) => ({ ...n, p: n.p + 12, v: n.v * 0.65 }))]),
    sparse: draft('sparse', main.filter((n) => n.t % 16 < 7)),
    build: draft('build', main),
    fill: draft('fill', main.filter((n) => n.t < 52)),
  };
}

// --------------------------------------------------------------------- arp

function arpLine(ctx: PartContext): PartSet {
  const { rng, spec, harmony, style } = ctx;
  const low = 57 - Math.round(spec.darkness * 5);
  const span = spec.complexity > 0.5 ? 2 : 1;
  const orders: Record<string, readonly number[][]> = {
    up: [[0, 1, 2, 3, 4, 5], [0, 1, 2, 3]],
    updown: [[0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 1, 3, 2, 4, 3, 1]],
    broken: [[0, 3, 1, 4, 2, 5, 3, 1], [0, 4, 2, 5, 1, 3, 2, 4], [0, 2, 4, 1, 3, 5, 4, 2]],
    poly3: [[0, 2, 4], [0, 3, 5], [0, 1, 4]],
    pulse: [[0, 0, 3, 0, 2, 0, 3, 1], [0, 0, 0, 3, 0, 0, 2, 0], [0, 3, 0, 0, 2, 0, 3, 0]],
  };
  const order = rng.pick(orders[style] ?? (orders.up as readonly number[][]));
  const gaps = style === 'poly3' || spec.complexity > 0.75
    ? 'xxxxxxxxxxxxxxxx'
    : rng.pick(['xxxxxxxxxxxxxxxx', 'x.xxx.xxx.xxx.xx', 'xxx.xxx.xxx.xxx.', 'x.xx.xx.x.xx.xx.']);
  const accent = rng.pick([3, 4, 6]);
  let previous: number[] | null = null;
  const write = (answer: boolean, mask: string, up: number): Note[] => {
    const out: Note[] = [];
    let k = 0;
    for (let bar = 0; bar < 4; bar++) {
      const chord = chordAt(harmony, answer, bar);
      previous = voicing(chord, previous, low, low + 19, 3);
      const tones = [...previous];
      for (let o = 1; o <= span; o++) tones.push(...previous.map((p) => p + 12 * o));
      // The cycle runs on over the bar line, so three-note shapes roll against the beat.
      if (style !== 'poly3') k = 0;
      for (let t = 0; t < BAR; t++) {
        const i = order[k++ % order.length] as number;
        if (mask[t] !== 'x') continue;
        const p = tones[i % tones.length] as number;
        const v = (bar * BAR + t) % accent === 0 ? 0.92 : 0.62;
        out.push(makeNote(bar * BAR + t, 0.7, p + up, v));
      }
    }
    return out;
  };
  const main = write(false, gaps, 0);
  previous = null;
  const answer = write(true, gaps, 0);
  previous = null;
  const peak = write(false, 'xxxxxxxxxxxxxxxx', 0).map((n, i) => (i % 8 === 7 ? { ...n, p: n.p + 12 } : n));
  return {
    main: draft('main', humanise(main, rng, 0.12)),
    answer: draft('answer', humanise(answer, rng, 0.12)),
    peak: draft('peak', humanise(peak, rng, 0.1)),
    sparse: draft('sparse', main.filter((n) => n.t % 4 === 0 || n.t % 8 === 3)),
    build: draft('build', main.map((n) => ({ ...n, v: round3(0.5 + (n.t / 64) * 0.45) }))),
    fill: draft('fill', main.filter((n) => n.t < 56)),
  };
}

// ---------------------------------------------------------------------- fx

/** The FX channel's slots have fixed jobs, so the arranger can call them by name. */
export const FX_SLOTS = ['riser', 'riser8', 'impact', 'fall', 'reverse', 'air', 'drop', 'accent'] as const;
export type FxSlot = (typeof FX_SLOTS)[number];

export function fxPatterns(ctx: PartContext): Record<FxSlot, Draft> {
  const { rng, spec } = ctx;
  const make = (name: string, notes: Note[]): Draft => ({ name, len: MAX_STEPS, notes });
  return {
    riser: make('Riser, 4 bars', [makeNote(0, 63.5, 60, 0.9)]),
    riser8: make('Riser, 8 bars', [makeNote(0, 127.5, 60, 0.9)]),
    impact: make('Impact', [makeNote(0, 8, 62, 0.95), makeNote(0, 16, 64, 0.8)]),
    fall: make('Fall away', [makeNote(0, 56, 61, 0.75), makeNote(0, 8, 62, 0.7)]),
    reverse: make('Reverse swell', [makeNote(48, 15.8, 63, 0.85)]),
    air: make('Air texture', [makeNote(0, 63, 67, 0.55)]),
    drop: make('Sub drop', [makeNote(0, 12, 66, 0.85), makeNote(0, 40, 61, 0.55)]),
    accent: make('Accents', [makeNote(rng.pick([22, 30, 38]), 4, spec.energy > 0.75 ? 68 : 65, 0.5), makeNote(56, 7.8, 63, 0.6)]),
  };
}

/** Write the full set of patterns for a channel. */
export function writePart(ch: ChannelId, ctx: PartContext): PartSet {
  switch (ch) {
    case 'kick': return kick(ctx);
    case 'clap': return clap(ctx);
    case 'snare': return snare(ctx);
    case 'chh': return closedHat(ctx);
    case 'ohh': return openHat(ctx);
    case 'ride': return ride(ctx);
    case 'perc': return percussion(ctx);
    case 'sub': return subBass(ctx);
    case 'bass': return bassline(ctx);
    case 'rumble': return rumble(ctx);
    case 'acid': return acidLine(ctx);
    case 'lead': return leadLine(ctx);
    case 'arp': return arpLine(ctx);
    case 'pad': return pads(ctx);
    case 'fx': return {};
  }
}

/** Build the eight-bar chord plan for a track. */
export function planHarmony(rng: Rng, spec: MusicSpec, progression: readonly number[], size: number, bassFollows: boolean): Harmony {
  const { root, scale } = spec;
  const make = (d: number): Chord => {
    const chord = size <= 2 ? powerChord(root, scale, d) : buildChord(root, scale, d, size);
    // Over a bass that stays on the root, a note one semitone above it grinds. Only the flat-second chord may do that.
    if (!bassFollows && d !== 1) chord.pcs = [...new Set(chord.pcs.map((pc) => (pc === mod(root + 1, 12) ? mod(root, 12) : pc)))];
    return chord;
  };
  const loop = stableProgression(progression, scale);
  // Over a bass that stays put, one visit to the flat second late in the loop is tension; more is a wrong note.
  if (!bassFollows && loop.includes(1)) {
    const at = Math.max(2, loop.indexOf(1));
    loop.forEach((d, i) => (loop[i] = i === at ? 1 : d === 1 ? 0 : d));
  }
  const moving = new Set(loop).size > 1;
  // Slow changes breathe more: two bars per chord, so the full loop takes eight bars.
  const slow = !moving || rng.chance(0.7);
  const chords = Array.from({ length: 8 }, (_, bar) => make(loop[slow ? Math.floor(bar / 2) % 4 : bar % 4] as number));
  return { root, scale, chords, moving };
}
