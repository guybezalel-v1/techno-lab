/**
 * Automatic mix balance. Plays a few bars of the busiest section through the real engine, measures how loud
 * each channel is to the ear, and sets the faders so that every part sits where it should against the kick.
 */
import { CHANNEL_IDS, STEPS_PER_BAR } from '../core/types.ts';
import type { ChannelId, Project } from '../core/types.ts';
import { GENRES } from '../core/genres.ts';
import { clampParam, getMasterParam, getParam } from '../core/params.ts';
import { FADERS, SOUND_WORDS } from '../core/generate.ts';
import { sectionStarts } from '../core/timing.ts';
import { BLOCK, Engine } from '../dsp/engine.ts';
import { Band } from '../dsp/effects.ts';

/** Where each part should sit, in loudness units below the kick. */
const TARGET: Record<ChannelId, number> = {
  kick: 0, sub: -7, bass: -6.5, rumble: -8.5, clap: -8, snare: -11.5, chh: -12.5, ohh: -11, ride: -14, perc: -11.5,
  acid: -6.5, lead: -6.5, arp: -9, pad: -11, fx: -12,
};

/** Integrated loudness goal per genre, measured on the loudest section. */
const LOUDNESS: Record<string, number> = {
  dark: -9, melodic: -9.5, acid: -8.8, hard: -7.6, minimal: -10.5, industrial: -8, progressive: -9.8, peak: -8, psy: -8.8, house: -9,
};

/** Ear-weighted loudness meter: K-weighting, 400 ms windows, loudest windows only. */
export class LoudnessMeter {
  private readonly sr: number;
  private readonly shelf = new Band();
  private readonly cut = new Band();
  private readonly l = new Float32Array(BLOCK);
  private readonly r = new Float32Array(BLOCK);
  private sum = 0;
  private count = 0;
  private readonly windows: number[] = [];

  constructor(sr: number) {
    this.sr = sr;
    this.shelf.highShelf(1500, 4, sr);
    this.cut.lowCut(38, sr, 0.5);
  }
  add(L: Float32Array, R: Float32Array, n: number): void {
    this.l.set(L.subarray(0, n));
    this.r.set(R.subarray(0, n));
    this.shelf.process(this.l, this.r, n);
    this.cut.process(this.l, this.r, n);
    for (let i = 0; i < n; i++) this.sum += this.l[i]! ** 2 + this.r[i]! ** 2;
    this.count += n;
    if (this.count >= this.sr * 0.4) {
      this.windows.push(this.sum / this.count);
      this.sum = 0;
      this.count = 0;
    }
  }
  /** LUFS over the windows within 10 LU of the loudest. -Infinity when silent. */
  get value(): number {
    const top = Math.max(0, ...this.windows);
    if (top < 1e-9) return -Infinity;
    const kept = this.windows.filter((w) => w > top * 0.1);
    return -0.691 + 10 * Math.log10(kept.reduce((a, b) => a + b, 0) / kept.length);
  }
}

/** The bar where the most channels play at once: that is where balance matters. */
export function busiestBar(project: Project): number {
  const starts = sectionStarts(project.sections);
  let best = 0;
  let score = -1;
  project.sections.forEach((s, i) => {
    const cells = Math.ceil(s.bars / 4);
    for (let c = 0; c < cells; c++) {
      let n = s.type === 'peak' || s.type === 'drop' ? 1.5 : 0;
      for (const ch of CHANNEL_IDS) if (s.cells[ch][c] && !project.channels[ch].mute) n += ch === 'kick' ? 3 : 1;
      if (n > score) {
        score = n;
        best = (starts[i] as number) + c * 4;
      }
    }
  });
  return best;
}

export interface Measurement {
  channels: Record<ChannelId, number>;
  master: number;
}

export function measure(project: Project, bar: number, bars: number, sr = 44100, mode: 'song' | 'loop' = 'song'): Measurement {
  const engine = new Engine(sr);
  engine.load(project);
  engine.stems = Array.from({ length: CHANNEL_IDS.length + 2 }, () => ({ L: new Float32Array(BLOCK), R: new Float32Array(BLOCK) }));
  const meters = CHANNEL_IDS.map(() => new LoudnessMeter(sr));
  const out = new LoudnessMeter(sr);
  const L = new Float32Array(BLOCK);
  const R = new Float32Array(BLOCK);
  engine.play(bar * STEPS_PER_BAR, mode);
  const blocks = Math.floor(((bars * STEPS_PER_BAR) / engine.stepsPerSample) / BLOCK);
  for (let b = 0; b < blocks; b++) {
    engine.process(L, R, BLOCK);
    engine.stems.forEach((s, i) => meters[i]?.add(s.L, s.R, BLOCK));
    out.add(L, R, BLOCK);
  }
  return {
    channels: Object.fromEntries(CHANNEL_IDS.map((id, i) => [id, (meters[i] as LoudnessMeter).value])) as Record<ChannelId, number>,
    master: out.value,
  };
}

/**
 * Set the faders and the master drive. Returns a new project; nothing else about it changes.
 * `fresh` starts over from the kick's own level, for mixes that someone has pulled out of shape.
 */
export function balance(given: Project, options: { reach?: number; sr?: number; fresh?: boolean } = {}): Project {
  const reach = options.reach ?? (options.fresh ? 60 : 10);
  const sr = options.sr ?? 44100;
  const genre = GENRES[given.genre];
  const project = options.fresh
    ? { ...given, master: { ...given.master, gain: 0 }, channels: { ...given.channels, kick: { ...given.channels.kick, params: { ...given.channels.kick.params, vol: FADERS.kick + (genre.level.kick ?? 0) } } } }
    : given;
  const hasSong = project.sections.length > 0;
  const bar = hasSong ? busiestBar(project) : 0;
  // Listen with every part switched on, so parts that are muted for now are ready too.
  const open: Project = { ...project, channels: { ...project.channels } };
  for (const ch of CHANNEL_IDS) open.channels[ch] = { ...project.channels[ch], mute: false, solo: false };
  const heard = measure(open, bar, 4, sr, hasSong ? 'song' : 'loop');
  const missing = CHANNEL_IDS.filter((ch) => !Number.isFinite(heard.channels[ch]));
  // Parts that rest in that section are measured on their own loop instead.
  if (missing.length && hasSong) {
    const extra = measure(open, 0, 4, sr, 'loop');
    for (const ch of missing) heard.channels[ch] = extra.channels[ch];
  }

  const kick = Number.isFinite(heard.channels.kick) ? heard.channels.kick : -14;
  const channels = { ...project.channels };
  for (const ch of CHANNEL_IDS) {
    const now = heard.channels[ch];
    // Effects come and go, so a snapshot says little about them; they keep their fader.
    if (ch === 'kick' || ch === 'fx' || !Number.isFinite(now)) continue;
    let want = kick + TARGET[ch] + (genre.level[ch] ?? 0);
    if (ch === 'bass' && !project.channels.rumble.mute) want -= 2;
    // Respect "louder", "subtle" and friends from the prompt.
    for (const t of project.spec.channels[ch]?.tags ?? []) want += (SOUND_WORDS[t]?.vol ?? 0) * 40;
    const change = Math.max(-reach, Math.min(reach, want - now));
    const c = project.channels[ch];
    channels[ch] = { ...c, params: { ...c.params, vol: Math.round(clampParam(getParam('vol'), (c.params.vol as number) + change) * 10) / 10 } };
  }
  const mixed = { ...project, channels };
  const loud = measure(mixed, bar, 2, sr, hasSong ? 'song' : 'loop').master;
  if (!Number.isFinite(loud)) return mixed;
  const goal = LOUDNESS[project.genre] ?? -9;
  const limit = clampParam(getMasterParam('limit'), (project.master.limit as number) + Math.max(-4, Math.min(5, goal - loud)));
  return { ...mixed, master: { ...project.master, limit: Math.round(limit * 10) / 10 } };
}
