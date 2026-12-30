/** Swing and song-position maths shared by the engine, MIDI export and the editors. */
import { CELL_STEPS, CHANNEL_IDS, CHANNELS, sounding, STEPS_PER_BAR } from './types.ts';
import type { ChannelId, Note, Pattern, Project, Section } from './types.ts';
import { hash01 } from './rng.ts';

/** Position of the off-beat sixteenth inside its pair: 0.5 is straight, 0.75 is the hardest shuffle. */
export const swingPoint = (swing: number): number => 0.5 + Math.min(1, Math.max(0, swing)) * 0.25;

/** Written step position to the time it is actually played at, both in steps. */
export function swingWarp(t: number, s: number): number {
  const k = Math.floor(t / 2) * 2;
  const u = (t - k) / 2;
  return k + 2 * (u < 0.5 ? u * 2 * s : s + (u - 0.5) * 2 * (1 - s));
}

/** The inverse of swingWarp. */
export function swingUnwarp(r: number, s: number): number {
  const k = Math.floor(r / 2) * 2;
  const u = (r - k) / 2;
  return k + 2 * (u < s ? u / (2 * s) : 0.5 + (u - s) / (2 * (1 - s)));
}

/** Whether a note with a chance below 1 plays this time round. Depends only on seed, channel and position. */
export const chancePasses = (seed: number, channel: number, step: number, chance: number): boolean =>
  chance >= 1 || hash01(seed, channel, Math.round(step * 48)) < chance;

export const stepSeconds = (bpm: number): number => 60 / bpm / 4;

export function sectionStarts(sections: readonly Section[]): number[] {
  const out: number[] = [];
  let bar = 0;
  for (const s of sections) {
    out.push(bar);
    bar += s.bars;
  }
  return out;
}
/** Seconds as minutes and seconds, such as 1:05. */
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/**
 * The step where a song has filled up: the first block in which at least three quarters of its busiest block plays, kick
 * included. Slow starters are not skipped by more than 75 seconds; they get the fullest block before that.
 */
export function fullFrom(p: Pick<Project, 'sections' | 'channels' | 'bpm'>): number {
  const on = sounding(p.channels).filter((ch) => ch !== 'fx');
  const starts = sectionStarts(p.sections);
  const blocks = p.sections.flatMap((s, i) => s.cells.kick.map((kick, k) => ({
    at: (starts[i] as number) * STEPS_PER_BAR + k * CELL_STEPS, kick: kick !== null || !on.includes('kick'), count: on.filter((ch) => s.cells[ch][k]).length,
  })));
  const most = Math.max(0, ...blocks.map((b) => b.count));
  const early = blocks.filter((b) => b.kick && b.at * stepSeconds(p.bpm) <= 75);
  const best = Math.max(0, ...early.map((b) => b.count));
  return early.find((b) => b.count >= Math.min(best, most * 0.75))?.at ?? 0;
}

/** The step where a channel next plays after the given block, or null if it stays silent to the end. */
export function nextEntry(sections: readonly Section[], ch: ChannelId, section: number, cell: number): number | null {
  const starts = sectionStarts(sections);
  for (let i = Math.max(0, section); i < sections.length; i++) {
    const row = (sections[i] as Section).cells[ch];
    for (let k = i === section ? cell + 1 : 0; k < row.length; k++) if (row[k]) return (starts[i] as number) * STEPS_PER_BAR + k * CELL_STEPS;
  }
  return null;
}

export const songBars = (sections: readonly Section[]): number => sections.reduce((n, s) => n + s.bars, 0);
export const songSeconds = (p: Pick<Project, 'sections' | 'bpm'>): number => songBars(p.sections) * STEPS_PER_BAR * stepSeconds(p.bpm);

/**
 * How long the i-th note of a pattern really sounds. On one-voice channels a note stops when the next one starts,
 * and a note that is slid out of holds until then. `notes` must be sorted by time and end before `len`.
 */
export function heldLength(notes: readonly Note[], i: number, len: number, mono: boolean): number {
  const note = notes[i] as Note;
  if (!mono || notes.length < 2) return note.d;
  const next = notes[(i + 1) % notes.length] as Note;
  const gap = i + 1 < notes.length ? next.t - note.t : next.t + len - note.t;
  return next.s ? Math.max(note.d, gap + 0.05) : Math.min(note.d, gap);
}

export interface SongNote {
  ch: ChannelId;
  /** Start in steps from the top of the song, swing included. */
  time: number;
  /** Length in steps. */
  length: number;
  pitch: number;
  velocity: number;
  accent: boolean;
  slide: boolean;
}

/** Every note of the arrangement in order: the list the MIDI export writes and the tests check the engine against. */
export function unrollSong(project: Project, channels: readonly ChannelId[] = CHANNEL_IDS): SongNote[] {
  const out: SongNote[] = [];
  const s = swingPoint(project.swing);
  const starts = sectionStarts(project.sections);
  project.sections.forEach((section, si) => {
    const base = (starts[si] as number) * STEPS_PER_BAR;
    const total = section.bars * STEPS_PER_BAR;
    for (const ch of channels) {
      const index = CHANNEL_IDS.indexOf(ch);
      const cells = section.cells[ch] ?? [];
      for (let from = 0, c = 0; from < total; from += CELL_STEPS, c++) {
        const id = cells[c];
        const pattern: Pattern | undefined = id ? project.patterns[id] : undefined;
        if (!pattern) continue;
        const to = Math.min(total, from + CELL_STEPS);
        const notes = pattern.notes.filter((n) => n.t >= 0 && n.t < pattern.len).sort((a, b) => a.t - b.t || a.p - b.p);
        const mono = CHANNELS[ch].kind === 'mono';
        for (let cycle = Math.floor(from / pattern.len); cycle * pattern.len < to; cycle++) {
          for (let i = 0; i < notes.length; i++) {
            const n = notes[i] as Note;
            const at = cycle * pattern.len + n.t;
            if (at < from || at >= to) continue;
            if (!chancePasses(project.seed, index, base + at, n.c)) continue;
            const time = swingWarp(base + at, s);
            out.push({
              ch, time, length: Math.max(0.05, swingWarp(base + at + heldLength(notes, i, pattern.len, mono), s) - time),
              pitch: n.p, velocity: n.v, accent: !!n.a, slide: !!n.s,
            });
          }
        }
      }
    }
  });
  return out.sort((a, b) => a.time - b.time || CHANNEL_IDS.indexOf(a.ch) - CHANNEL_IDS.indexOf(b.ch));
}
