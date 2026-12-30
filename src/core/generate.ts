/** From a musical wish to a finished, fully editable project. */
import { CHANNEL_IDS, isMelodic, mapChannels } from './types.ts';
import type { Channel, ChannelId, GenreId, MusicSpec, ParamValues, Pattern, Project, Section } from './types.ts';
import { newId, Rng } from './rng.ts';
import { mod, PROGRESSIONS } from './theory.ts';
import type { ProgressionMood } from './theory.ts';
import { GENRES } from './genres.ts';
import type { Genre, Weighted } from './genres.ts';
import { clampParam, defaultMaster, getMasterParam, getParam, hasParam, VOICE_PARAMS, COMMON_IDS } from './params.ts';
import { applyPreset, PRESETS } from './presets.ts';
import type { Preset } from './presets.ts';
import { FX_SLOTS, fxPatterns, planHarmony, ROLES, writePart } from './patterns.ts';
import type { Draft, FxSlot, Harmony, PartContext, Role } from './patterns.ts';
import { arrange, planForm } from './arrange.ts';
import type { ArrangeContext, PartIds } from './arrange.ts';

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const mix = (a: number, b: number, x: number): number => a + (b - a) * x;

/** Everything a genre implies when the user has not said otherwise. */
export function specFor(genre: GenreId, seed: number, wish: Partial<MusicSpec> = {}): MusicSpec {
  const g = GENRES[genre];
  const rng = new Rng(seed).fork('spec');
  const energy = wish.energy ?? g.feel.energy;
  // Roots from E to A give the sub its weight on most systems.
  const root = rng.weighted<number>([[4, 2], [5, 4], [6, 3], [7, 4], [8, 2], [9, 4], [10, 1], [0, 1], [2, 1]]);
  const drift = rng.range(-1, 1);
  const bpm = Math.round(clamp(g.bpm[2] + drift * 1.5 + (energy - g.feel.energy) * 6, g.bpm[0], g.bpm[1]));
  const base: MusicSpec = {
    genre, blend: null, bpm, root, scale: rng.weighted(g.scales), minutes: 6,
    energy, darkness: g.feel.darkness, atmosphere: g.feel.atmosphere, complexity: g.feel.complexity,
    randomness: 0.35, swing: rng.range(g.swing[0], g.swing[1]), polyrhythm: 0.25,
    chords: null, breakdown: g.breakdown, drops: 2, intro: 'normal', channels: {}, seed,
  };
  const spec = { ...base, ...wish, genre, seed };
  if (wish.drops === undefined) spec.drops = spec.minutes <= 3.6 ? 1 : spec.minutes <= 8 ? 2 : Math.max(3, Math.round(spec.minutes / 3.6));
  return spec;
}

/** Descriptive words that pick a playing style. */
const STYLE_WORDS: Partial<Record<ChannelId, Record<string, string>>> = {
  kick: { broken: 'broken', gallop: 'gallop', galloping: 'gallop', straight: 'four' },
  bass: {
    rolling: 'roll', driving: 'roll', offbeat: 'offbeat', gallop: 'gallop', galloping: 'gallop', syncopated: 'dotted', groovy: 'house',
    bouncy: 'house', funky: 'house', pulsing: 'pulse', psy: 'psy', riff: 'riff', melodic: 'riff',
  },
  sub: { offbeat: 'off', rolling: 'between', syncopated: 'skip', slow: 'half', long: 'long', drone: 'long' },
  rumble: { rolling: 'roll', pushing: 'push', offbeat: 'off' },
  clap: { sparse: 'sparse', busy: 'double' },
  snare: { broken: 'break', breakbeat: 'break', ghost: 'ghost' },
  chh: { offbeat: 'offbeat', fast: 'sixteenths', driving: 'sixteenths', shuffle: 'shuffle', groovy: 'shuffle', minimal: 'minimal', sparse: 'minimal' },
  ohh: { offbeat: 'offbeat', sparse: 'single' },
  perc: { tribal: 'toms', metallic: 'metal', industrial: 'metal', groovy: 'conga', conga: 'conga', shaker: 'shaker', minimal: 'clicks', polyrhythmic: 'poly', hypnotic: 'poly' },
  acid: { hypnotic: 'hypno', squelchy: 'squelch', busy: 'busy', driving: 'busy', sparse: 'sparse', minimal: 'sparse', deep: 'hypno' },
  lead: {
    stab: 'stab', dub: 'stab', chord: 'stab', riff: 'riff', driving: 'riff', powerful: 'riff', hoover: 'hoover', rave: 'hoover', melodic: 'melody',
    emotional: 'melody', soaring: 'melody', melody: 'melody', bell: 'bell', sparse: 'bell', hypnotic: 'bell', call: 'call',
  },
  arp: { hypnotic: 'poly3', polyrhythmic: 'poly3', pulsing: 'pulse', driving: 'pulse', rising: 'up', flowing: 'updown', broken: 'broken' },
  pad: { drone: 'drone', dark: 'drone', chord: 'chords', melodic: 'chords', emotional: 'chords', evolving: 'swell', stab: 'stabs' },
};

/** Ways to write each part, for menus: a name and the word that leads to it. */
export const PART_STYLES: Record<ChannelId, readonly (readonly [string, string])[]> = {
  kick: [['Four to the floor', 'straight'], ['Galloping', 'gallop'], ['Broken', 'broken']],
  sub: [['Off-beat', 'offbeat'], ['Between the kicks', 'rolling'], ['Syncopated', 'syncopated'], ['Half time', 'slow'], ['Long notes', 'long']],
  bass: [['Rolling', 'rolling'], ['Off-beat', 'offbeat'], ['Galloping', 'gallop'], ['Syncopated', 'syncopated'], ['Bouncing', 'bouncy'], ['Pulsing', 'pulsing'], ['Psy', 'psy'], ['Riff', 'riff']],
  rumble: [['Rolling', 'rolling'], ['Pushing', 'pushing'], ['Off-beat', 'offbeat']],
  clap: [['Sparse', 'sparse'], ['Busy', 'busy']],
  snare: [['Breakbeat', 'broken'], ['Ghost notes', 'ghost']],
  chh: [['Off-beat', 'offbeat'], ['Sixteenths', 'fast'], ['Shuffled', 'shuffle'], ['Minimal', 'minimal']],
  ohh: [['Off-beat', 'offbeat'], ['Sparse', 'sparse']],
  ride: [],
  perc: [['Toms', 'tribal'], ['Congas', 'conga'], ['Metal', 'metallic'], ['Shaker', 'shaker'], ['Clicks', 'minimal'], ['Polyrhythm', 'polyrhythmic']],
  acid: [['Hypnotic', 'hypnotic'], ['Squelching', 'squelchy'], ['Busy', 'busy'], ['Sparse', 'sparse']],
  lead: [['Stabs', 'stab'], ['Riff', 'riff'], ['Hoover', 'hoover'], ['Long melody', 'melody'], ['Bells', 'bell'], ['Call and answer', 'call']],
  arp: [['Rising', 'rising'], ['Up and down', 'flowing'], ['Broken', 'broken'], ['Pulse', 'pulsing'], ['Polyrhythm', 'polyrhythmic']],
  pad: [['Drone', 'drone'], ['Chords', 'chord'], ['Evolving', 'evolving'], ['Stabs', 'stab']],
  fx: [],
};

export function pickStyle(ch: ChannelId, genre: Genre, blend: Genre | null, tags: readonly string[], rng: Rng): string {
  const words = STYLE_WORDS[ch];
  if (words) for (const t of tags) if (words[t]) return words[t] as string;
  const own = genre.styles[ch] ?? ([['default', 1]] as Weighted<string>);
  const other = blend?.styles[ch];
  return rng.weighted(other ? [...own.map(([s, w]) => [s, w * 1.2] as const), ...other] : own);
}

/** Choose a sound: the genre's own shelf first, unless the words point somewhere better. Never the one called `avoid`. */
export function pickPreset(ch: ChannelId, genre: Genre, blend: Genre | null, tags: readonly string[], style: string, randomness: number, rng: Rng, avoid?: string): Preset {
  const shelf = genre.sounds[ch];
  const other = blend?.sounds[ch] ?? [];
  const words = [...tags, style];
  let best: Preset | null = null;
  let top = -Infinity;
  for (const p of PRESETS[ch]) {
    if (p.name === avoid) continue;
    const i = shelf.indexOf(p.name);
    const j = other.indexOf(p.name);
    let score = i >= 0 ? 3 - i * 0.35 : -2;
    if (j >= 0) score = Math.max(score, 2.4 - j * 0.35);
    for (const t of tags) if (p.tags.includes(t)) score += 2.6;
    if (words.includes(style) && (p.tags.includes(style) || p.name.toLowerCase().includes(style))) score += 1.2;
    score += rng.next() * (1.3 + randomness * 2.2);
    if (score > top) {
      top = score;
      best = p;
    }
  }
  return best as Preset;
}

/** Fader positions of a balanced techno mix, before genre and mood. */
export const FADERS: Record<ChannelId, number> = {
  kick: -2, sub: -6, bass: -5, rumble: -6, clap: -6, snare: -9, chh: -9, ohh: -9, ride: -12, perc: -8,
  acid: -5.5, lead: -5, arp: -7.5, pad: -9, fx: -11,
};
const SIDECHAIN: Record<ChannelId, number> = {
  kick: 0, sub: 0.85, bass: 0.7, rumble: 0.94, clap: 0, snare: 0, chh: 0, ohh: 0.12, ride: 0.15, perc: 0.1,
  acid: 0.38, lead: 0.4, arp: 0.42, pad: 0.62, fx: 0.3,
};
/** Low cuts that keep everything but the bass out of the bass. */
const LOW_CUT: Partial<Record<ChannelId, number>> = {
  clap: 260, snare: 120, chh: 3500, ohh: 2600, ride: 2600, perc: 90, lead: 170, arp: 220, pad: 170, fx: 45,
};
/** Frequency and gain of a broad presence lift. */
const PRESENCE: Partial<Record<ChannelId, readonly [number, number]>> = {
  kick: [3400, 3.5], clap: [3000, 4], snare: [3000, 3.5], perc: [3200, 4], acid: [2800, 3.5], lead: [3000, 5], arp: [3200, 4.5], pad: [2800, 3.5],
};
const REVERB: Partial<Record<ChannelId, number>> = { clap: 0.32, snare: 0.32, perc: 0.36, ohh: 0.12, ride: 0.16, acid: 0.2, chh: 0.06 };
const ECHO: Partial<Record<ChannelId, number>> = { perc: 0.24, acid: 0.26, clap: 0.08 };

/** Tune a drum's body to the key so that it belongs to the track. base is its natural MIDI pitch. */
function tuneTo(root: number, base: number, reach: number): number {
  let best = 0;
  let cost = Infinity;
  for (const [pc, penalty] of [[root, 0], [root + 7, 1.2]] as const) {
    for (let d = -reach; d <= reach; d++) {
      if (mod(Math.round(base) + d - pc, 12) === 0 && Math.abs(d) + penalty < cost) {
        cost = Math.abs(d) + penalty;
        best = d;
      }
    }
  }
  return best;
}

/** Words that shape a sound, as changes in knob travel. */
export const SOUND_WORDS: Record<string, Partial<Record<string, number>>> = {
  dark: { cut: -0.1, eq4g: -0.08 }, darker: { cut: -0.12, eq4g: -0.1 }, deep: { cut: -0.09, sub: 0.2 }, warm: { cut: -0.05, sat: 0.12 },
  bright: { cut: 0.12, eq4g: 0.08 }, brighter: { cut: 0.12, eq4g: 0.08 }, soft: { cut: -0.07, drive: -0.15 },
  aggressive: { drive: 0.22, res: 0.08, dist: 0.12 }, distorted: { drive: 0.3, dist: 0.25 }, raw: { drive: 0.15, dist: 0.12 }, dirty: { dist: 0.2, sat: 0.15 },
  powerful: { punch: 0.12, vol: 0.02 }, punchy: { punch: 0.15, click: 0.1, dec: -0.05 }, heavy: { dec: 0.06, drive: 0.12 }, tight: { dec: -0.12, rel: -0.1 },
  long: { dec: 0.12, rel: 0.1 }, atmospheric: { rev: 0.18, rel: 0.08, atk: 0.06 }, spacious: { rev: 0.2, dly: 0.12 }, wet: { rev: 0.2 }, dry: { rev: -0.4, dly: -0.4 },
  hypnotic: { dly: 0.14, res: 0.05 }, squelchy: { res: 0.12, env: 0.12 }, screaming: { res: 0.14, cut: 0.12, drive: 0.2 }, wide: { width: 0.15 },
  loud: { vol: 0.05 }, louder: { vol: 0.05 }, quiet: { vol: -0.08 }, subtle: { vol: -0.07 }, dub: { dly: 0.25, rev: 0.15 }, metallic: { metal: 0.25 },
  clean: { drive: -0.3, dist: -0.5, sat: -0.3 }, crisp: { cut: 0.08, eq4g: 0.1 },
};

export function nudge(ch: ChannelId, params: ParamValues, id: string, travel: number): void {
  if (!hasParam(id) || (!COMMON_IDS.includes(id) && !VOICE_PARAMS[ch].includes(id))) return;
  const p = getParam(id);
  const now = params[id] ?? p.def;
  if (p.curve === 'enum') return;
  if (p.curve === 'log') params[id] = clampParam(p, now * (p.max / p.min) ** travel);
  else if (p.curve === 'fader') params[id] = clampParam(p, now + travel * 40);
  else params[id] = clampParam(p, now + travel * (p.max - p.min));
}

function soundAndMix(ch: ChannelId, preset: Preset, spec: MusicSpec, genre: Genre, tags: readonly string[], style: string, present: ReadonlySet<ChannelId>, rng: Rng): ParamValues {
  const params = applyPreset(ch, preset);
  const wet = 0.65 + spec.atmosphere * 0.6;
  params.vol = FADERS[ch] + (genre.level[ch] ?? 0);
  params.duck = SIDECHAIN[ch];
  params.hp = Math.max(params.hp ?? 20, LOW_CUT[ch] ?? 20);
  params.rev = clamp((preset.params.rev ?? REVERB[ch] ?? 0) * wet, 0, 1);
  params.dly = clamp((preset.params.dly ?? ECHO[ch] ?? 0) * wet, 0, 1);

  // Mood moves the whole mix a little rather than one sound a lot.
  const mood = (spec.darkness - 0.5) * -0.12;
  if (isMelodic(ch) && ch !== 'sub' && ch !== 'rumble') nudge(ch, params, 'cut', mood * (preset.params.cut && preset.params.cut > 4000 ? 0.5 : 1));
  if (ch === 'chh' || ch === 'ohh' || ch === 'ride') params.eq4g = (params.eq4g ?? 0) + (0.5 - spec.darkness) * 3;
  if (spec.energy > 0.7) {
    nudge(ch, params, 'drive', (spec.energy - 0.7) * 0.3);
    if (ch === 'ride' || ch === 'ohh') params.vol += 1;
  }

  // A little presence where the ear is keenest, so parts read on small speakers too.
  const lift = PRESENCE[ch];
  if (lift && !params.eq3g) {
    params.eq3f = lift[0];
    params.eq3g = lift[1];
    params.eq3q = 0.7;
  }

  // Place the parts. The low end stays in the middle.
  if (ch === 'perc') params.pan = rng.pick([-0.28, 0.28, 0.2, -0.2]);
  if (ch === 'chh') params.pan = rng.pick([0.1, -0.1]);
  if (ch === 'ride') params.pan = rng.pick([-0.16, 0.16]);
  if (ch === 'arp' && !preset.params.lfoTo) {
    params.lfoTo = 4;
    params.lfoRate = 2;
    params.lfoAmt = 0.32;
  }

  const lows = (['rumble', 'bass', 'sub'] as const).filter((c) => present.has(c));
  if (ch === 'bass' && lows.length > 1) params.hp = Math.max(params.hp, present.has('rumble') ? 95 : 62);
  if (ch === 'sub') params.lp = 160;
  if (ch === 'rumble' && present.has('bass')) params.vol -= 2;
  if (ch === 'acid' && lows.length) params.hp = Math.max(params.hp, 130);

  if (ch === 'kick') params.tune = tuneTo(spec.root, 31, 4);
  if (ch === 'perc') {
    const natural = [45, 57, 70, 86, 67, 0, 72, 75][Math.round(params.model ?? 0)] ?? 60;
    if (natural) params.tune = (params.tune ?? 0) + tuneTo(spec.root, natural + (params.tune ?? 0), 4);
  }
  if (style === 'hoover') {
    params.wave = 2;
    params.glide = 0.08;
    params.sus = Math.max(params.sus ?? 0, 0.6);
  }
  if (style === 'drone' && ch === 'pad') params.atk = Math.max(params.atk ?? 0, 0.6);

  for (const t of tags) for (const [id, d] of Object.entries(SOUND_WORDS[t] ?? {})) nudge(ch, params, id, d as number);
  for (const id of Object.keys(params)) params[id] = Math.round(clampParam(getParam(id), params[id] as number) * 10000) / 10000;
  return params;
}

interface Plan {
  genre: Genre;
  blend: Genre | null;
  harmony: Harmony;
  present: Set<ChannelId>;
  rng: Rng;
}

const tagsOf = (spec: MusicSpec, ch: ChannelId): readonly string[] => spec.channels[ch]?.tags ?? [];

/** The decisions that every part of a track shares. The same spec always leads to the same plan. */
function plan(spec: MusicSpec): Plan {
  const genre = GENRES[spec.genre];
  const blend = spec.blend && spec.blend !== spec.genre ? GENRES[spec.blend] : null;
  const rng = new Rng(spec.seed);

  const choose = rng.fork('channels');
  const present = new Set<ChannelId>();
  for (const ch of CHANNEL_IDS) {
    const wish = spec.channels[ch]?.on;
    let p = genre.use[ch];
    if (blend) p = Math.max(p * 0.9, blend.use[ch] * 0.75);
    if (ch === 'ride') p += (spec.energy - 0.6) * 0.6;
    if (ch === 'pad') p += (spec.atmosphere - 0.5) * 0.5;
    if (ch === 'perc' || ch === 'snare') p += (spec.complexity - 0.5) * 0.4;
    const roll = choose.next();
    if (wish ?? roll < p) present.add(ch);
  }
  const says = (ch: ChannelId): boolean | undefined => spec.channels[ch]?.on;
  if (says('kick') !== false) present.add('kick');
  // One clear owner for the low end, unless the user asked for more.
  const lows = (['rumble', 'bass', 'sub'] as const).filter((c) => present.has(c));
  if (lows.length === 3 && says('sub') !== true) present.delete('sub');
  if (!lows.length) {
    const c = (['bass', 'rumble', 'sub'] as const).filter((x) => says(x) !== false).sort((a, b) => genre.use[b] - genre.use[a])[0];
    if (c) present.add(c);
  }
  if (!(['lead', 'acid', 'arp'] as const).some((c) => present.has(c))) {
    const c = genre.front.find((x) => says(x) !== false);
    if (c) present.add(c);
  }

  const h = rng.fork('harmony');
  let mood = h.weighted<ProgressionMood>(genre.harmony);
  if (blend && h.chance(0.5)) mood = h.weighted<ProgressionMood>(blend.harmony);
  if (spec.darkness < 0.35 && mood === 'dark') mood = 'melodic';
  if (spec.darkness > 0.8 && mood === 'hopeful') mood = 'melodic';
  if (spec.chords) mood = spec.chords;
  const progression = h.pick<readonly number[]>(PROGRESSIONS[mood]);
  const size = Math.round(clamp(mix(genre.chord[0], genre.chord[1], spec.complexity * 0.7 + h.next() * 0.4), 2, 5));
  return { genre, blend, harmony: planHarmony(h, spec, progression, size, genre.bassFollows), present, rng };
}

export interface PartResult {
  style: string;
  preset: Preset;
  drafts: [string, Draft][];
}

function partFor(ch: ChannelId, spec: MusicSpec, p: Plan, salt = '', avoid?: string): PartResult {
  const rng = p.rng.fork(`part-${ch}${salt}`);
  const tags = tagsOf(spec, ch);
  const style = pickStyle(ch, p.genre, p.blend, tags, rng);
  const preset = pickPreset(ch, p.genre, p.blend, tags, style, spec.randomness, rng.fork('sound'), avoid);
  const ctx: PartContext = { rng: rng.fork('notes'), spec, harmony: p.harmony, style, tags, bassFollows: p.genre.bassFollows, take: salt !== '' };
  if (ch === 'fx') {
    const set = fxPatterns(ctx);
    return { style, preset, drafts: FX_SLOTS.map((s) => [s, set[s]]) };
  }
  const set = writePart(ch, ctx);
  return { style, preset, drafts: ROLES.flatMap((r) => (set[r] ? [[r, set[r]] as [string, Draft]] : [])) };
}

function toPatterns(ch: ChannelId, drafts: [string, Draft][]): { patterns: Pattern[]; ids: Partial<Record<Role | FxSlot, string>> } {
  const ids: Partial<Record<Role | FxSlot, string>> = {};
  const patterns = drafts.map(([role, d]) => {
    const id = newId('p');
    ids[role as Role] = id;
    return { id, ch, name: d.name, len: d.len, notes: d.notes };
  });
  return { patterns, ids };
}

/** Compose a complete track. */
export function composeProject(spec: MusicSpec, options: { name?: string; prompt?: string; now?: number } = {}): Project {
  const p = plan(spec);
  const patterns: Record<string, Pattern> = {};
  const parts = {} as PartIds;
  const channels = {} as Record<ChannelId, Channel>;

  for (const ch of CHANNEL_IDS) {
    const part = partFor(ch, spec, p);
    const made = toPatterns(ch, part.drafts);
    for (const x of made.patterns) patterns[x.id] = x;
    parts[ch] = made.ids;
    channels[ch] = {
      id: ch,
      preset: part.preset.name,
      params: soundAndMix(ch, part.preset, spec, p.genre, tagsOf(spec, ch), part.style, p.present, p.rng.fork(`mix-${ch}`)),
      mute: !p.present.has(ch),
      solo: false,
      sample: null,
      slots: made.patterns.map((x) => x.id),
      sel: (ch === 'fx' ? made.ids.accent : made.ids.main) as string,
    };
  }

  const ctx: ArrangeContext = { spec, genre: p.genre, parts, present: p.present, moving: p.harmony.moving, rng: p.rng.fork('arrange') };
  const sections = arrange(planForm(spec), ctx);
  const now = options.now ?? Date.now();
  const master: ParamValues = { ...defaultMaster(), ...p.genre.master };
  master.revDec = clampParam(getMasterParam('revDec'), (master.revDec as number) * (0.75 + spec.atmosphere * 0.5));
  return {
    v: 1, id: newId('t'), name: options.name ?? trackName(spec), createdAt: now, updatedAt: now,
    bpm: spec.bpm, root: spec.root, scale: spec.scale, swing: Math.round(spec.swing * 1000) / 1000, seed: spec.seed, genre: spec.genre,
    prompt: options.prompt ?? '', spec, channels, patterns, sections, master,
  };
}

/** Which job each of a channel's patterns does, judged by slot position. */
export function partIds(project: Project): PartIds {
  return mapChannels((ch) => {
    const names: readonly string[] = ch === 'fx' ? FX_SLOTS : ROLES;
    const ids: Partial<Record<Role | FxSlot, string>> = {};
    project.channels[ch].slots.forEach((id, i) => {
      const role = names[i];
      if (role) ids[role as Role] = id;
    });
    return ids;
  });
}

const audible = (project: Project): Set<ChannelId> => new Set(CHANNEL_IDS.filter((c) => !project.channels[c].mute));

/** The context for writing new sections into an existing project. */
export function arrangeContext(project: Project, spec: MusicSpec = project.spec, salt = ''): ArrangeContext {
  const p = plan(spec);
  return { spec, genre: p.genre, parts: partIds(project), present: audible(project), moving: p.harmony.moving, rng: p.rng.fork(`arrange${salt}`) };
}

/** Lay the whole track out again, keeping every pattern and sound. */
export function rearrange(project: Project, spec: MusicSpec, salt = ''): Section[] {
  const ctx = arrangeContext(project, spec, salt);
  return arrange(planForm(spec), ctx);
}

export interface TakeOptions {
  /** Makes a take of its own; the same salt gives the same take. */
  salt: string;
  tags?: string[];
  keepSound?: boolean;
  spec?: MusicSpec;
  /** The name of a sound not to pick. */
  avoid?: string;
}

/**
 * Something new for a channel: notes that differ from what is there and, unless told to keep it, another sound.
 * Some parts have only a few ways to be written in a style, so this draws again until it finds one.
 */
export function newTake(project: Project, ch: ChannelId, options: TakeOptions): Project {
  const notes = (p: Project): string => JSON.stringify(p.channels[ch].slots.map((id) => p.patterns[id]?.notes));
  const before = notes(project);
  const avoid = project.channels[ch].preset;
  let fallback: Project | null = null;
  for (let k = 0; k < 24; k++) {
    // A style someone asked for may need the sound that is already there, so look for new notes first.
    const swap = !options.keepSound && (!options.tags || k >= 12);
    const take = rewriteChannel(project, ch, { ...options, salt: k ? `${options.salt}+${k}` : options.salt, ...(swap ? { avoid } : {}) });
    if (notes(take) !== before) return take;
    fallback = take;
  }
  return fallback ?? project;
}

/** Write a channel's patterns again. Pattern ids stay the same, so the arrangement keeps working. */
export function rewriteChannel(project: Project, ch: ChannelId, options: TakeOptions): Project {
  const base = options.spec ?? project.spec;
  const spec: MusicSpec = {
    ...base, root: project.root, scale: project.scale, bpm: project.bpm,
    channels: options.tags ? { ...base.channels, [ch]: { ...base.channels[ch], tags: options.tags } } : base.channels,
  };
  const p = plan(spec);
  p.present = audible(project);
  const part = partFor(ch, spec, p, options.salt, options.avoid);
  const channel = project.channels[ch];
  const patterns = { ...project.patterns };
  const slots = channel.slots.slice();
  part.drafts.forEach(([, d], i) => {
    const id = slots[i] ?? newId('p');
    slots[i] = id;
    patterns[id] = { id, ch, name: d.name, len: d.len, notes: d.notes };
  });
  let next: Channel = { ...channel, slots };
  if (!options.keepSound) {
    const params = soundAndMix(ch, part.preset, spec, p.genre, options.tags ?? tagsOf(spec, ch), part.style, p.present, p.rng.fork(`mix-${ch}`));
    next = { ...next, preset: part.preset.name, params: { ...params, vol: channel.params.vol as number, pan: channel.params.pan as number }, sample: null };
  }
  return { ...project, spec, patterns, channels: { ...project.channels, [ch]: next } };
}

const NOUNS: Record<GenreId, readonly string[]> = {
  dark: ['Undertow', 'Cellar', 'Eclipse', 'Ash', 'Catacomb', 'Night Shift', 'Obsidian', 'Low Ceiling'],
  melodic: ['Afterglow', 'Horizon', 'Tides', 'Constellation', 'Slow Dawn', 'Meridian', 'Open Water', 'Halcyon'],
  acid: ['Resin', 'Corrosion', 'Silver Box', 'pH 2', 'Solvent', 'Litmus', 'Drip Feed', 'Etching'],
  hard: ['Breaker', 'Overload', 'Hammerhead', 'Red Zone', 'Impact Test', 'Full Pressure', 'Steel Toe', 'Alarm'],
  minimal: ['Dot Matrix', 'Pinhole', 'Quiet Machine', 'Grain', 'Half Step', 'Paperclip', 'Negative Space', 'Ticker'],
  industrial: ['Smelter', 'Press Hall', 'Rust Belt', 'Turbine', 'Furnace', 'Scrapyard', 'Conveyor', 'Slag'],
  progressive: ['Long Exposure', 'Drift Line', 'Passage', 'Unfolding', 'Slow Orbit', 'Causeway', 'Tessellate', 'Far Shore'],
  peak: ['Main Room', 'Floodlight', 'Lift Off', 'Voltage', 'Strobe', 'Summit', 'Grand Hall', 'Surge'],
  psy: ['Third Moon', 'Spiral', 'Liquid Sky', 'Mycelium', 'Oracle', 'Kaleido', 'Sun Temple', 'Hyperfold'],
  house: ['Corner Booth', 'Shuffle Club', 'Warm Circuit', 'Side Door', 'Rubber', 'Basement Heat', 'Late Table', 'Swing Shift'],
};
const PLACES = ['Hall 7', 'Sector 9', 'Warehouse', 'Room 303', 'Level 4', 'Platform', 'Tunnel', 'Annex'];

export function trackName(spec: MusicSpec): string {
  const rng = new Rng(spec.seed).fork('name');
  const noun = rng.pick(NOUNS[spec.genre]);
  return rng.chance(0.3) ? `${noun} (${rng.pick(PLACES)})` : noun;
}
