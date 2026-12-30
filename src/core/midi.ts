/** Standard MIDI file export: one track per channel, section names as markers. */
import { CHANNELS, STEPS_PER_BAR, sounding } from './types.ts';
import type { ChannelId, Pattern, Project } from './types.ts';
import { sectionStarts, stepSeconds, swingPoint, swingWarp, unrollSong } from './timing.ts';
import type { SongNote } from './timing.ts';

const PPQ = 480;
const TICKS_PER_STEP = PPQ / 4;

interface Event {
  tick: number;
  /** Lower goes first when two events share a tick. */
  order: number;
  bytes: number[];
}

const vlq = (n: number): number[] => {
  const out = [n & 127];
  for (let v = n >> 7; v > 0; v >>= 7) out.unshift((v & 127) | 128);
  return out;
};
const text = (s: string): number[] => [...new TextEncoder().encode(s)];
const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const meta = (type: number, data: number[]): number[] => [0xff, type, ...vlq(data.length), ...data];

function track(events: Event[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const body: number[] = [];
  let last = 0;
  for (const e of events) {
    body.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes);
    last = e.tick;
  }
  body.push(0, 0xff, 0x2f, 0);
  return [...text('MTrk'), ...u32(body.length), ...body];
}

function file(tracks: number[][]): Uint8Array {
  const head = [...text('MThd'), ...u32(6), 0, 1, 0, tracks.length, (PPQ >> 8) & 255, PPQ & 255];
  const size = head.length + tracks.reduce((n, t) => n + t.length, 0);
  const out = new Uint8Array(size);
  out.set(head, 0);
  let at = head.length;
  for (const t of tracks) {
    out.set(t, at);
    at += t.length;
  }
  return out;
}

function tempoTrack(name: string, bpm: number, markers: { tick: number; name: string }[]): number[] {
  const us = Math.round(stepSeconds(bpm) * 4 * 1e6);
  return track([
    { tick: 0, order: 0, bytes: meta(0x03, text(name)) },
    { tick: 0, order: 1, bytes: meta(0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]) },
    { tick: 0, order: 2, bytes: meta(0x58, [4, 2, 24, 8]) },
    ...markers.map((m) => ({ tick: m.tick, order: 3, bytes: meta(0x06, text(m.name)) })),
  ]);
}

/** Drums share MIDI channel 10; every pitched part gets a channel of its own. */
function midiChannels(ids: readonly ChannelId[]): Map<ChannelId, number> {
  const map = new Map<ChannelId, number>();
  let next = 0;
  for (const id of ids) {
    if (CHANNELS[id].gm !== null) map.set(id, 9);
    else {
      if (next === 9) next++;
      map.set(id, next++ % 16);
    }
  }
  return map;
}

function noteTrack(id: ChannelId, channel: number, notes: readonly SongNote[]): number[] {
  const events: Event[] = [{ tick: 0, order: 0, bytes: meta(0x03, text(CHANNELS[id].name)) }];
  const gm = CHANNELS[id].gm;
  const mono = CHANNELS[id].kind === 'mono';
  notes.forEach((n, i) => {
    const start = Math.round(n.time * TICKS_PER_STEP);
    let end = Math.max(start + 1, Math.round((n.time + n.length) * TICKS_PER_STEP));
    // Slides become overlapping notes, which synths with legato glide will follow.
    const next = notes[i + 1];
    if (mono && next) end = next.slide ? Math.max(end, Math.round(next.time * TICKS_PER_STEP) + 10) : Math.min(end, Math.max(start + 1, Math.round(next.time * TICKS_PER_STEP)));
    const pitch = Math.max(0, Math.min(127, gm !== null ? (id === 'perc' ? gm + Math.max(-4, Math.min(12, n.pitch - 60)) : gm) : n.pitch));
    const vel = Math.max(1, Math.min(127, Math.round((n.accent ? Math.min(1, n.velocity * 1.2) : n.velocity) * 127)));
    events.push({ tick: start, order: 2, bytes: [0x90 | channel, pitch, vel] }, { tick: end, order: 1, bytes: [0x80 | channel, pitch, 0] });
  });
  return track(events);
}

/** The whole arrangement. Muted channels are left out. */
export function songToMidi(project: Project): Uint8Array {
  const ids = sounding(project.channels);
  const notes = unrollSong(project, ids);
  const used = ids.filter((id) => notes.some((n) => n.ch === id));
  const channels = midiChannels(used);
  const starts = sectionStarts(project.sections);
  const markers = project.sections.map((s, i) => ({ tick: (starts[i] as number) * STEPS_PER_BAR * TICKS_PER_STEP, name: s.name }));
  return file([
    tempoTrack(project.name, project.bpm, markers),
    ...used.map((id) => noteTrack(id, channels.get(id) as number, notes.filter((n) => n.ch === id))),
  ]);
}

/** A single pattern, once through. */
export function patternToMidi(project: Project, pattern: Pattern): Uint8Array {
  const s = swingPoint(project.swing);
  const notes: SongNote[] = pattern.notes.filter((n) => n.t < pattern.len).sort((a, b) => a.t - b.t).map((n) => {
    const time = swingWarp(n.t, s);
    return { ch: pattern.ch, time, length: Math.max(0.05, swingWarp(n.t + n.d, s) - time), pitch: n.p, velocity: n.v, accent: !!n.a, slide: !!n.s };
  });
  const channel = midiChannels([pattern.ch]).get(pattern.ch) as number;
  return file([tempoTrack(`${CHANNELS[pattern.ch].name} ${pattern.name}`, project.bpm, []), noteTrack(pattern.ch, channel, notes)]);
}
