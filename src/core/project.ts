/** Checking, repairing and copying projects. Imported files go through here before anything else sees them. */
import { cellCount, CHANNEL_IDS, CHORD_MOODS, GENRE_IDS, mapChannels, MAX_STEPS, SCALE_IDS, SECTION_TYPES } from './types.ts';
import type { AutoPoint, Channel, ChannelId, ChordMood, GenreId, MusicSpec, Note, Pattern, Project, ScaleId, Section, SectionType } from './types.ts';
import { clampParam, defaultMaster, defaultParams, getMasterParam, hasMasterParam, paramsFor } from './params.ts';
import { newId } from './rng.ts';
import { specFor } from './generate.ts';
import { SECTION_NAMES } from './arrange.ts';

export const FILE_KIND = 'techno-lab/project';

type Loose = Record<string, unknown>;
const obj = (x: unknown): Loose => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Loose) : {});
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const num = (x: unknown, fallback: number, lo: number, hi: number): number => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback);
const str = (x: unknown, fallback: string, max = 120): string => (typeof x === 'string' ? x.slice(0, max) : fallback);
const oneOf = <T extends string>(x: unknown, all: readonly T[], fallback: T): T => (all.includes(x as T) ? (x as T) : fallback);

export function cleanNote(x: unknown): Note | null {
  const n = obj(x);
  if (typeof n.t !== 'number' || !Number.isFinite(n.t) || n.t < 0) return null;
  return {
    t: Math.min(MAX_STEPS, n.t), d: num(n.d, 1, 0.05, 256), p: Math.round(num(n.p, 60, 0, 127)), v: num(n.v, 0.8, 0, 1), c: num(n.c, 1, 0, 1),
    ...(n.s ? { s: true } : {}), ...(n.a ? { a: true } : {}),
  };
}

export function cleanPattern(x: unknown, ch: ChannelId, id: string): Pattern {
  const p = obj(x);
  return { id, ch, name: str(p.name, 'Pattern', 40), len: Math.round(num(p.len, 16, 1, MAX_STEPS)), notes: arr(p.notes).slice(0, 2000).map(cleanNote).filter((n): n is Note => n !== null) };
}

/**
 * Accepts anything and returns a project that the engine and the editors can trust, or throws a message
 * that says what was wrong with the file.
 */
export function readProject(data: unknown): Project {
  let raw = obj(data);
  if (raw.kind === FILE_KIND) raw = obj(raw.project);
  if (!raw.channels || !raw.patterns) throw new Error('This file is not a Techno Lab project.');
  if (typeof raw.v === 'number' && raw.v > 1) throw new Error('This project was made with a newer version of Techno Lab.');

  const patterns: Record<string, Pattern> = {};
  for (const [id, x] of Object.entries(obj(raw.patterns)).slice(0, 4000)) {
    const ch = obj(x).ch;
    if (CHANNEL_IDS.includes(ch as ChannelId)) patterns[id] = cleanPattern(x, ch as ChannelId, id);
  }
  const channels = mapChannels((ch): Channel => {
    const c = obj(obj(raw.channels)[ch]);
    const params = defaultParams(ch);
    const given = obj(c.params);
    for (const p of paramsFor(ch)) if (typeof given[p.id] === 'number') params[p.id] = clampParam(p, given[p.id] as number);
    let slots = arr(c.slots).filter((id): id is string => typeof id === 'string' && patterns[id]?.ch === ch);
    slots = [...new Set(slots)];
    if (!slots.length) {
      const id = newId('p');
      patterns[id] = { id, ch, name: 'Main', len: 16, notes: [] };
      slots = [id];
    }
    return {
      id: ch, preset: str(c.preset, ''), params, mute: c.mute === true, solo: c.solo === true, sample: typeof c.sample === 'string' ? c.sample : null,
      slots, sel: slots.includes(c.sel as string) ? (c.sel as string) : (slots[0] as string),
    };
  });
  const genre = oneOf<GenreId>(raw.genre, GENRE_IDS, 'dark');
  const seed = Math.round(num(raw.seed, 1, 0, 2 ** 32));
  const root = Math.round(num(raw.root, 9, 0, 11));
  const scale = oneOf<ScaleId>(raw.scale, SCALE_IDS, 'minor');
  const bpm = num(raw.bpm, 130, 40, 240);
  const master = defaultMaster();
  for (const [id, v] of Object.entries(obj(raw.master))) if (hasMasterParam(id) && typeof v === 'number') master[id] = clampParam(getMasterParam(id), v);
  const sections = arr(raw.sections).slice(0, 400).map((x): Section => {
    const s = obj(x);
    const type = oneOf<SectionType>(s.type, SECTION_TYPES, 'groove');
    const bars = Math.round(num(s.bars, 16, 1, 512));
    const n = cellCount(bars);
    const auto: Record<string, AutoPoint[]> = {};
    for (const [key, points] of Object.entries(obj(s.auto)).slice(0, 200)) {
      const [target, param] = key.split('.') as [string, string | undefined];
      const known = target === 'master' ? hasMasterParam(param ?? '') : CHANNEL_IDS.includes(target as ChannelId) && paramsFor(target as ChannelId).some((p) => p.id === param);
      const clean = arr(points).slice(0, 200).map(obj).filter((q) => typeof q.x === 'number' && typeof q.y === 'number').map((q) => ({ x: num(q.x, 0, 0, 1), y: num(q.y, 0, -1, 1) }));
      if (known && clean.length) auto[key] = clean;
    }
    return {
      id: str(s.id, newId('s'), 40), type, name: str(s.name, SECTION_NAMES[type], 40), bars, auto,
      cells: mapChannels((ch) => {
        const row = arr(obj(s.cells)[ch]);
        return Array.from({ length: n }, (_, i) => (typeof row[i] === 'string' && channels[ch].slots.includes(row[i] as string) ? (row[i] as string) : null));
      }),
    };
  });
  const ids = new Set<string>();
  for (const s of sections) {
    if (ids.has(s.id)) s.id = newId('s');
    ids.add(s.id);
  }
  const now = Date.now();
  const base = specFor(genre, seed, { root, scale, bpm });
  const given = obj(raw.spec);
  const dials = Object.fromEntries((['minutes', 'energy', 'darkness', 'atmosphere', 'complexity', 'randomness', 'swing', 'polyrhythm', 'drops'] as const)
    .filter((k) => typeof given[k] === 'number').map((k) => [k, num(given[k], base[k], 0, k === 'minutes' ? 240 : k === 'drops' ? 60 : 1)]));
  const wishes: MusicSpec['channels'] = {};
  for (const ch of CHANNEL_IDS) {
    const w = obj(obj(given.channels)[ch]);
    if (Array.isArray(w.tags)) wishes[ch] = { ...(typeof w.on === 'boolean' ? { on: w.on } : {}), tags: w.tags.filter((t): t is string => typeof t === 'string').slice(0, 12) };
  }
  const spec: MusicSpec = {
    ...base, ...dials, channels: wishes,
    blend: GENRE_IDS.includes(given.blend as GenreId) ? (given.blend as GenreId) : null,
    chords: CHORD_MOODS.includes(given.chords as ChordMood) ? (given.chords as ChordMood) : null,
    breakdown: oneOf(given.breakdown, ['none', 'short', 'normal', 'dramatic'] as const, base.breakdown),
    intro: oneOf(given.intro, ['short', 'normal', 'long'] as const, base.intro),
  };
  return {
    v: 1, id: str(raw.id, newId('t'), 40), name: str(raw.name, 'Imported track'), createdAt: num(raw.createdAt, now, 0, 1e14), updatedAt: num(raw.updatedAt, now, 0, 1e14),
    bpm, root, scale, swing: num(raw.swing, 0, 0, 1), seed, genre, prompt: str(raw.prompt, '', 2000), spec, channels, patterns, sections, master,
  };
}

export const duplicateProject = (p: Project, name: string): Project => ({ ...p, id: newId('t'), name, createdAt: Date.now(), updatedAt: Date.now() });

/** Drop patterns that no slot refers to. */
export function tidy(p: Project): Project {
  const used = new Set(CHANNEL_IDS.flatMap((c) => p.channels[c].slots));
  const kept = Object.entries(p.patterns).filter(([id]) => used.has(id));
  return kept.length === Object.keys(p.patterns).length ? p : { ...p, patterns: Object.fromEntries(kept) };
}

export const safeFileName = (name: string): string => name.replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim() || 'Techno Lab track';
