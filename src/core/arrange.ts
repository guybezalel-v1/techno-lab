/**
 * The arrangement engine. It decides how long each section is, which part plays in every four-bar block,
 * and what moves between them: fills, risers, filter sweeps and layers that come and go.
 */
import { CELL_BARS, cellCount, mapChannels } from './types.ts';
import type { AutoPoint, ChannelId, MusicSpec, Section, SectionType } from './types.ts';
import { newId, Rng } from './rng.ts';
import type { Genre } from './genres.ts';
import type { FxSlot, Role } from './patterns.ts';

/** Pattern ids by job for every channel. */
export type PartIds = Record<ChannelId, Partial<Record<Role | FxSlot, string>>>;

export interface ArrangeContext {
  spec: MusicSpec;
  genre: Genre;
  parts: PartIds;
  /** Channels that are switched on. The others are still written, but they play second fiddle. */
  present: ReadonlySet<ChannelId>;
  /** Chords change, so harmony parts must alternate main and answer together. */
  moving: boolean;
  rng: Rng;
}

export const SECTION_NAMES: Record<SectionType, string> = {
  intro: 'Intro', groove: 'Groove', build: 'Build-up', breakdown: 'Breakdown', drop: 'Drop', peak: 'Peak', outro: 'Outro',
};

// All lengths here are in four-bar blocks.
const MIN: Record<SectionType, number> = { intro: 2, groove: 4, build: 1, breakdown: 2, drop: 4, peak: 4, outro: 2 };
const MAX: Record<SectionType, number> = { intro: 12, groove: 16, build: 4, breakdown: 12, drop: 16, peak: 16, outro: 12 };

export interface FormStep {
  type: SectionType;
  bars: number;
}

/** Lay out the sections so that they add up to the requested length. */
export function planForm(spec: MusicSpec): FormStep[] {
  const rng = new Rng(spec.seed).fork('form');
  const shape = rng.next();
  const target = Math.max(6, Math.round((spec.minutes * spec.bpm) / 4 / CELL_BARS));
  let cycles = Math.max(1, Math.round(spec.drops));
  for (;;) {
    const types = sequence(cycles, spec, shape);
    const most = types.reduce((n, t) => n + MAX[t], 0);
    if (most < target && cycles < 60) {
      cycles++;
      continue;
    }
    const least = types.reduce((n, t) => n + MIN[t], 0);
    if (least > target && cycles > 1) {
      cycles--;
      continue;
    }
    // Very short pieces keep the essentials: a way in, the drop, a way out.
    for (const t of ['breakdown', 'groove', 'build'] as const) {
      if (types.reduce((n, x) => n + MIN[x], 0) > target && types.includes(t)) types.splice(types.indexOf(t), 1);
    }
    return fit(types, target, spec, rng);
  }
}

function sequence(cycles: number, spec: MusicSpec, shape: number): SectionType[] {
  const out: SectionType[] = ['intro', 'groove'];
  const calm = spec.breakdown !== 'none';
  if (cycles === 2 && calm && shape > 0.55) {
    // Two other classic shapes: hold the first drop back, or arrive without a build-up.
    return shape > 0.78
      ? ['intro', 'groove', 'breakdown', 'build', 'drop', 'groove', 'build', 'peak', 'outro']
      : ['intro', 'groove', 'drop', 'breakdown', 'build', 'peak', 'outro'];
  }
  for (let i = 0; i < cycles; i++) {
    const last = i === cycles - 1;
    if (calm && (i > 0 || cycles === 1)) out.push('breakdown');
    if (!calm && i > 0) out.push('groove');
    out.push('build', last && cycles > 1 ? 'peak' : 'drop');
    if (!last && i > 0 && i % 2 === 1) out.push('groove');
  }
  out.push('outro');
  return out;
}

function fit(types: SectionType[], target: number, spec: MusicSpec, rng: Rng): FormStep[] {
  const calm = { none: 0.4, short: 0.65, normal: 1.05, dramatic: 1.5 }[spec.breakdown];
  const intro = { short: 0.55, normal: 1, long: 1.7 }[spec.intro];
  const weight: Record<SectionType, number> = {
    intro: 1.1 * intro, groove: 1.5, build: spec.breakdown === 'dramatic' ? 0.6 : 0.42, breakdown: calm, drop: 1.7, peak: 2, outro: 1.1,
  };
  // No two seeds share the same proportions.
  for (const t of ['intro', 'groove', 'breakdown', 'drop', 'peak', 'outro'] as const) weight[t] *= rng.range(0.78, 1.28);
  const total = types.reduce((n, t) => n + weight[t], 0);
  // Phrases come in eight bars, except builds, which may be four.
  const snap = (t: SectionType, n: number): number => {
    const c = Math.max(MIN[t], Math.min(MAX[t], n));
    return t === 'build' ? (c < 1.5 ? 1 : c < 3 ? 2 : 4) : Math.max(2, Math.round(c / 2) * 2);
  };
  const cells = types.map((t) => snap(t, (weight[t] / total) * target));
  const rank: SectionType[] = ['peak', 'drop', 'groove', 'intro', 'outro', 'breakdown'];
  for (let guard = 0; guard < 400; guard++) {
    const diff = target - cells.reduce((a, b) => a + b, 0);
    if (Math.abs(diff) < 2) break;
    const step = diff > 0 ? 2 : -2;
    // Give or take from the section that is furthest from its ideal share.
    let best = -1;
    let score = -Infinity;
    types.forEach((t, i) => {
      if (t === 'build') return;
      const next = (cells[i] as number) + step;
      if (next < MIN[t] || next > MAX[t]) return;
      const ideal = (weight[t] / total) * target;
      const s = (ideal - (cells[i] as number)) * Math.sign(diff) - rank.indexOf(t) * 0.01;
      if (s > score) {
        score = s;
        best = i;
      }
    });
    if (best < 0) break;
    cells[best] = (cells[best] as number) + step;
  }
  return types.map((type, i) => ({ type, bars: (cells[i] as number) * CELL_BARS }));
}

type Grid = Record<ChannelId, (string | null)[]>;
type Auto = Record<string, AutoPoint[]>;

const LOW: readonly ChannelId[] = ['rumble', 'bass', 'sub'];
const HARMONY: readonly ChannelId[] = ['pad', 'arp', 'lead', 'sub', 'bass'];

export interface SectionPlace {
  /** Which appearance of this section type it is, from 0. */
  nth: number;
  previous: SectionType | null;
  next: SectionType | null;
}

/** Fill one section with parts and automation. */
export function writeSection(type: SectionType, bars: number, ctx: ArrangeContext, place: SectionPlace): Pick<Section, 'cells' | 'auto'> {
  const { spec, genre, parts, present, moving } = ctx;
  const rng = ctx.rng.fork(`${type}${place.nth}`);
  const n = cellCount(bars);
  const grid: Grid = mapChannels(() => new Array<string | null>(n).fill(null));
  const energy = spec.energy;
  const air = spec.atmosphere;

  // The leading voices: those someone asked for by name, then the style's own, then the ones that are switched off.
  // Every second pass through the track swaps the first two.
  const fronts = [...genre.front, ...(['lead', 'acid', 'arp'] as const).filter((c) => !genre.front.includes(c))];
  const rank = (c: ChannelId): number => (present.has(c) ? 0 : 2) + (spec.channels[c]?.on ? 0 : 1);
  const ordered = [...fronts].sort((a, b) => rank(a) - rank(b));
  if (place.nth % 2 === 1 && ordered.filter((c) => present.has(c)).length > 1 && type !== 'peak') {
    const [a, b, ...rest] = ordered as [ChannelId, ChannelId, ...ChannelId[]];
    ordered.splice(0, ordered.length, b, a, ...rest);
  }
  const [one, two, three] = ordered as [ChannelId, ChannelId, ChannelId];
  const asked = (c: ChannelId): boolean => spec.channels[c]?.on === true && present.has(c);

  const at = (f: number): number => Math.min(n - 1, Math.max(0, Math.floor(f * n + 1e-6)));
  const set = (ch: ChannelId, c: number, role: Role | FxSlot | null): void => {
    if (c < 0 || c >= n) return;
    grid[ch][c] = role === null ? null : (parts[ch][role] ?? parts[ch].main ?? null);
  };
  /** Each channel has its own phrase shape, so changes never all fall on the same bar. */
  const cycles: Role[][] = [
    ['main', 'main', 'main', 'answer'], ['main', 'main', 'answer', 'main'], ['main', 'answer'], ['main', 'answer', 'main', 'peak'],
  ];
  const cycle = mapChannels((ch): Role[] => (moving && HARMONY.includes(ch) ? ['main', 'answer'] : (rng.pick(cycles) as Role[])));
  const run = (ch: ChannelId, from: number, to: number, roles: readonly Role[] = cycle[ch]): void => {
    for (let c = Math.max(0, from); c < Math.min(n, to); c++) set(ch, c, roles[c % roles.length] as Role);
  };
  const lows = LOW.filter((c) => present.has(c));
  const low = (from: number, to: number): void => LOW.forEach((c) => run(c, from, to));
  const fill = (c: number, chs: readonly ChannelId[]): void => chs.forEach((ch) => {
    if (grid[ch][c]) set(ch, c, 'fill');
  });
  /** Every sixteen bars the drums take a breath. */
  const breaths = (from = 0): void => {
    for (let c = from + 3; c < n - 1; c += 4) if (rng.chance(0.75)) fill(c, rng.pick([['kick', 'perc'], ['kick', 'clap'], ['perc', 'chh'], ['kick', 'rumble', 'bass']] as const));
  };

  /** Strip the tops away for four bars, so that their return lifts the room without anything getting louder. */
  const pullBack = (c: number): void => {
    if (c < 1 || c >= n - 1) return;
    for (const ch of rng.pick([['clap', 'ohh', 'ride'], ['ohh', 'ride', 'snare'], ['chh', 'perc', 'ride']] as const)) grid[ch][c] = null;
  };

  switch (type) {
    case 'intro': {
      if (genre.opening === 'drums') {
        run('kick', 0, at(0.5), ['sparse']);
        run('kick', at(0.5), n, ['main']);
        run('chh', at(0.25), at(0.5), ['sparse']);
        run('chh', at(0.5), n);
        run('perc', at(0.3), n);
        low(at(0.5), n);
        run('ohh', at(0.6), n);
        run('clap', at(0.6), n, ['sparse', 'main']);
        run(one, at(0.75), n, ['sparse']);
        run('pad', at(0.35), n, ['sparse']);
      } else {
        run('pad', 0, n);
        run(one, at(0.2), n, ['sparse']);
        run('perc', at(0.25), n);
        run('kick', at(0.4), n, ['sparse', 'main']);
        run('chh', at(0.5), n, ['sparse', 'main']);
        low(at(0.65), n);
        run('ohh', at(0.75), n, ['sparse']);
        run('clap', at(0.75), n, ['sparse']);
      }
      if (air > 0.3) set('fx', 0, 'air');
      if (n > 1) set('fx', n - 1, 'reverse');
      fill(n - 1, ['perc', 'chh']);
      break;
    }
    case 'groove': {
      const first = place.nth === 0;
      run('kick', 0, n);
      low(0, n);
      run('chh', 0, n);
      run('perc', 0, n);
      run('ohh', first ? at(0.2) : 0, n);
      run('clap', first ? at(0.15) : 0, n);
      run('snare', at(0.5), n);
      if (energy > 0.75 || asked('ride')) run('ride', at(asked('ride') ? 0.4 : 0.75), n);
      run(one, first ? at(0.25) : 0, at(0.5), ['sparse']);
      run(one, at(0.5), n);
      run(two, at(0.75), n, ['sparse', 'main']);
      if (asked(three)) run(three, at(0.6), n, ['sparse']);
      if (air > 0.35 || !present.has(two) || asked('pad')) run('pad', at(0.25), n);
      if (!first) set('fx', 0, 'fall');
      set('fx', n - 1, 'reverse');
      breaths();
      if (n >= 6) pullBack(at(0.5) - 1);
      fill(n - 1, ['kick', 'clap', 'perc']);
      break;
    }
    case 'build': {
      run('kick', 0, n, ['build']);
      if (energy < 0.6 && n > 2) run('kick', 0, at(0.5), ['sparse']);
      low(0, n - 1);
      run('clap', 0, n, ['build']);
      run('snare', 0, n, ['build']);
      run('chh', 0, n, ['peak']);
      run('ohh', 0, n - 1);
      run('perc', 0, n, ['build']);
      run(one, 0, n, moving ? ['main', 'answer'] : ['build']);
      run(two, at(0.5), n, moving ? ['main', 'answer'] : ['build']);
      run('pad', 0, n);
      if (n === 1) set('fx', 0, 'riser');
      else set('fx', n - 2, 'riser8');
      ['kick', 'clap', 'snare', 'chh', 'perc'].forEach((ch) => set(ch as ChannelId, n - 1, 'fill'));
      if (n === 1) lows.forEach((c) => set(c, 0, 'fill'));
      break;
    }
    case 'drop': {
      run('kick', 0, n);
      low(0, n);
      run('clap', 0, n);
      run('chh', 0, n);
      run('ohh', 0, n);
      run('perc', at(0.25), n);
      run('snare', asked('snare') ? 0 : at(0.25), n);
      if (energy > 0.45 || asked('ride')) run('ride', asked('ride') ? 0 : at(0.5), n);
      run(one, 0, n);
      run(two, at(0.5), n);
      if (asked(three)) run(three, at(0.75), n);
      if (moving || air > 0.5 || asked('pad')) run('pad', moving ? 0 : at(0.25), n);
      set('fx', 0, 'impact');
      if (n > 4) set('fx', at(0.5), 'accent');
      if (n > 2) set('fx', n - 1, 'reverse');
      breaths();
      if (n >= 6) pullBack(at(0.5) - 1);
      fill(n - 1, ['kick', 'clap', 'perc', 'chh']);
      break;
    }
    case 'peak': {
      run('kick', 0, n, ['main', 'main', 'main', 'peak']);
      low(0, n);
      run('clap', 0, n, ['main', 'peak']);
      run('chh', 0, n, energy > 0.5 ? ['peak', 'main'] : ['main', 'answer']);
      run('ohh', 0, n, ['main', 'answer', 'main', 'peak']);
      run('perc', 0, n);
      run('snare', 0, n);
      if (energy > 0.3 || asked('ride')) run('ride', energy > 0.6 || asked('ride') ? 0 : at(0.5), n);
      run(one, 0, n, moving ? ['main', 'answer'] : ['main', 'peak', 'answer', 'peak']);
      run(two, at(0.25), n);
      if (energy > 0.55 || asked(three)) run(three, at(0.6), n);
      if (moving || air > 0.4 || asked('pad')) run('pad', 0, n);
      // Take the leading voice away for a moment so that its return means something.
      if (n >= 6 && present.has(two)) set(one, at(0.5), null);
      set('fx', 0, 'impact');
      for (let c = 4; c < n; c += 4) set('fx', c, c % 8 === 0 ? 'impact' : 'accent');
      set('fx', n - 1, 'reverse');
      breaths();
      if (n >= 6) pullBack(at(0.5) - 1);
      if (n >= 10) pullBack(at(0.75));
      fill(n - 1, ['kick', 'clap', 'perc', 'chh']);
      break;
    }
    case 'breakdown': {
      const deep = spec.breakdown === 'dramatic';
      run('pad', 0, n);
      run(one, deep ? at(0.2) : 0, at(0.45), ['sparse']);
      run(one, at(0.45), n);
      run(two, at(0.65), n, moving ? ['main', 'answer'] : ['sparse', 'main']);
      if (genre.bassFollows) run('sub', at(0.25), n, ['sparse']);
      run('perc', at(0.35), n, ['sparse', 'main']);
      if (!deep) run('chh', at(0.5), n, ['sparse']);
      else run('chh', at(0.75), n, ['sparse']);
      run('clap', at(0.5), n, ['sparse']);
      set('fx', 0, 'drop');
      if (n > 2) set('fx', 1, 'air');
      if (n > 5) set('fx', at(0.5), 'air');
      if (place.next !== 'build') set('fx', n - 1, 'reverse');
      break;
    }
    case 'outro': {
      run('kick', 0, at(0.75), ['main', 'main', 'answer', 'main']);
      run('kick', at(0.75), n, ['sparse']);
      low(0, at(0.6));
      run('chh', 0, at(0.75));
      run('chh', at(0.75), n, ['sparse']);
      run('perc', 0, at(0.85));
      run('ohh', 0, at(0.5));
      run('clap', 0, at(0.6));
      run(one, 0, at(0.4), ['sparse']);
      run('pad', 0, at(0.5));
      set('fx', 0, 'fall');
      if (n > 3) set('fx', at(0.5), 'air');
      break;
    }
  }
  return { cells: grid, auto: writeAutomation(type, n, grid, { one, two, lows }, ctx, rng, place) };
}

function writeAutomation(
  type: SectionType, n: number, grid: Grid, who: { one: ChannelId; two: ChannelId; lows: ChannelId[] },
  ctx: ArrangeContext, rng: Rng, place: SectionPlace,
): Auto {
  const { spec, present } = ctx;
  const auto: Auto = {};
  const line = (key: string, ...points: [number, number][]): void => {
    const [ch] = key.split('.') as [ChannelId | 'master'];
    if (ch !== 'master' && !grid[ch].some(Boolean)) return;
    auto[key] = points.map(([x, y]) => ({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }));
  };
  /** A sweep with a wandering middle: someone's hand on the knob, not a ruler. */
  const sweep = (key: string, from: number, to: number, wander: number): void => {
    const steps = Math.max(2, Math.min(8, n));
    const points: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      const w = i === 0 || i === steps ? 0 : (rng.next() - 0.5) * 2 * wander;
      points.push([x, from + (to - from) * x + w]);
    }
    line(key, ...points);
  };
  const { one, two, lows } = who;
  const wild = 0.05 + spec.randomness * 0.06;
  const acidMove = present.has('acid') ? 0.1 : 0.05;
  const each = (chs: readonly ChannelId[], fn: (c: ChannelId) => void): void => [...new Set(chs)].forEach(fn);

  // The whole mix leans in towards the peak and steps back before each drop. 0.1 is 2.4 dB.
  const push: Record<SectionType, [number, number]> = {
    intro: [-0.1, -0.06], groove: [-0.06, -0.03], build: [-0.12, -0.19], breakdown: [-0.1, -0.14], drop: [0, 0], peak: [0.02, 0.04], outro: [-0.02, -0.1],
  };
  line('master.gain', [0, push[type][0]], [1, push[type][1]]);

  switch (type) {
    case 'intro':
      sweep(`${one}.cut`, -0.34, -0.14, wild * 0.5);
      line('pad.vol', [0, ctx.genre.opening === 'air' ? -0.04 : -0.22], [0.6, -0.04], [1, 0]);
      each(lows, (c) => line(`${c}.cut`, [0, -0.2], [0.5, -0.2], [1, 0]));
      break;
    case 'groove':
      sweep(`${one}.cut`, place.nth ? -0.08 : -0.22, 0, one === 'acid' ? acidMove : wild);
      sweep(`${two}.cut`, -0.24, -0.06, wild);
      sweep('pad.cut', -0.12, 0.03, wild);
      line('chh.dec', [0, 0], [0.5, 0.05], [1, 0]);
      break;
    case 'build':
      each([one, two], (c) => {
        sweep(`${c}.cut`, -0.06, 0.24, 0.02);
        line(`${c}.rev`, [0, 0], [0.5, 0.06], [1, 0.32]);
      });
      line('pad.cut', [0, -0.04], [1, 0.22]);
      // The low end drains away, which is what makes the drop feel heavy.
      line('kick.hp', [0, 0], [0.55, 0], [1, 0.42]);
      each(lows, (c) => line(`${c}.hp`, [0, 0], [0.4, 0.05], [1, 0.45]));
      line('clap.rev', [0, 0], [0.5, 0.08], [1, 0.34]);
      line('snare.rev', [0, 0], [1, 0.26]);
      line('snare.vol', [0, -0.12], [1, -0.04]);
      break;
    case 'drop':
      sweep(`${one}.cut`, 0, 0.07, one === 'acid' ? acidMove : wild);
      sweep(`${two}.cut`, -0.12, 0.05, two === 'acid' ? acidMove : wild);
      sweep('pad.cut', -0.05, 0.05, wild);
      break;
    case 'peak':
      sweep(`${one}.cut`, 0.03, 0.13, one === 'acid' ? acidMove * 1.2 : wild);
      sweep(`${two}.cut`, -0.06, 0.1, two === 'acid' ? acidMove : wild);
      sweep('pad.cut', 0, 0.1, wild);
      line('ride.vol', [0, -0.06], [0.5, 0], [1, 0.03]);
      break;
    case 'breakdown':
      sweep(`${one}.cut`, -0.3, 0.06, wild * 0.6);
      sweep(`${two}.cut`, -0.3, 0, wild * 0.6);
      line('pad.cut', [0, -0.16], [0.6, 0.02], [1, 0.16]);
      line('pad.vol', [0, 0], [0.4, 0.07], [1, 0.05]);
      each([one, two], (c) => {
        line(`${c}.rev`, [0, 0.22], [0.7, 0.14], [1, 0.2]);
        line(`${c}.dly`, [0, 0.18], [1, 0.1]);
      });
      line('perc.rev', [0, 0.25], [1, 0.15]);
      line('clap.rev', [0, 0.35], [1, 0.3]);
      break;
    case 'outro':
      sweep(`${one}.cut`, -0.05, -0.36, wild * 0.5);
      line('pad.vol', [0, 0], [1, -0.45]);
      each(lows, (c) => line(`${c}.cut`, [0, 0], [0.6, -0.26], [1, -0.3]));
      line('ohh.vol', [0, 0], [0.5, -0.18], [1, -0.3]);
      break;
  }
  return auto;
}

/** Turn a form into finished sections. */
export function arrange(form: readonly FormStep[], ctx: ArrangeContext): Section[] {
  const seen: Partial<Record<SectionType, number>> = {};
  const totals: Partial<Record<SectionType, number>> = {};
  for (const f of form) totals[f.type] = (totals[f.type] ?? 0) + 1;
  return form.map((f, i) => {
    const nth = seen[f.type] ?? 0;
    seen[f.type] = nth + 1;
    const place: SectionPlace = { nth, previous: form[i - 1]?.type ?? null, next: form[i + 1]?.type ?? null };
    const name = (totals[f.type] ?? 1) > 1 ? `${SECTION_NAMES[f.type]} ${nth + 1}` : SECTION_NAMES[f.type];
    return { id: newId('s'), type: f.type, name, bars: f.bars, ...writeSection(f.type, f.bars, ctx, place) };
  });
}

/** An empty section to fill by hand. */
export const blankSection = (type: SectionType, bars: number): Section => ({
  id: newId('s'), type, name: SECTION_NAMES[type], bars,
  cells: mapChannels(() => new Array<string | null>(cellCount(bars)).fill(null)), auto: {},
});

/** Keep cells in step with the section length. New blocks continue the pattern before them. */
export function resizeSection(section: Section, bars: number): Section {
  const n = cellCount(bars);
  const cells = mapChannels((ch) => {
    const old = section.cells[ch] ?? [];
    return Array.from({ length: n }, (_, i) => (i < old.length ? (old[i] ?? null) : (old[old.length - 1 - ((i - old.length) % Math.min(2, Math.max(1, old.length)))] ?? null)));
  });
  return { ...section, bars, cells };
}
