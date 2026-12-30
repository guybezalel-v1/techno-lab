/** Projects, MIDI, WAV, ZIP, rendering and undo. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNEL_IDS, CHANNELS } from '../src/core/types.ts';
import type { Project } from '../src/core/types.ts';
import { composeProject, specFor } from '../src/core/generate.ts';
import { patternToMidi, songToMidi } from '../src/core/midi.ts';
import { duplicateProject, FILE_KIND, readProject, safeFileName, tidy } from '../src/core/project.ts';
import { renderKitSample, SAMPLE_KIT } from '../src/core/sample-kit.ts';
import { songSeconds, unrollSong } from '../src/core/timing.ts';
import { encodePcm, wavHeader } from '../src/core/wav.ts';
import { buildZip, crc32, textEntry } from '../src/core/zip.ts';
import { createRender } from '../src/engine/render.ts';
import type { RenderOptions } from '../src/engine/render.ts';
import { balance, LoudnessMeter } from '../src/engine/balance.ts';
import { diffProject } from '../src/engine/sync.ts';
import { finite, peak, rms, SR } from './helpers.ts';

const small = (): Project => composeProject(specFor('dark', 5, { minutes: 1 }));
const bytesOf = async (parts: readonly BlobPart[]): Promise<Uint8Array> => new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());

// ------------------------------------------------------------------ projects

test('a project survives saving and loading unchanged', () => {
  for (const g of ['dark', 'psy', 'house'] as const) {
    const p = composeProject(specFor(g, 3));
    const back = readProject(JSON.parse(JSON.stringify({ kind: FILE_KIND, project: p })));
    assert.deepEqual(back, p);
  }
});

test('damaged and foreign files are repaired or refused with a reason', () => {
  assert.throws(() => readProject({ hello: 1 }), /not a Techno Lab project/);
  assert.throws(() => readProject(null), /not a Techno Lab project/);
  assert.throws(() => readProject({ ...small(), v: 9 }), /newer version/);
  const p = JSON.parse(JSON.stringify(small())) as Record<string, never>;
  const broken = { ...p, bpm: 'quick', swing: 99, sections: [{ type: 'party', bars: -3, cells: { kick: ['missing'] } }, 7], channels: { kick: { params: { vol: 1e9, nonsense: 3 }, slots: ['nope'] } } };
  const fixed = readProject(broken);
  assert.ok(fixed.bpm >= 60 && fixed.bpm <= 200 && fixed.swing <= 1);
  assert.ok((fixed.channels.kick.params.vol as number) <= 6);
  assert.equal(fixed.channels.kick.slots.length, 1);
  for (const s of fixed.sections) for (const ch of CHANNEL_IDS) for (const id of s.cells[ch]) assert.ok(id === null || fixed.patterns[id]);
});

test('duplicating and tidying', () => {
  const p = small();
  const q = duplicateProject(p, 'Copy');
  assert.notEqual(q.id, p.id);
  assert.deepEqual(q.patterns, p.patterns);
  const stray = { ...p, patterns: { ...p.patterns, stray: { id: 'stray', ch: 'kick' as const, name: 'x', len: 16, notes: [] } } };
  assert.equal(tidy(stray).patterns.stray, undefined);
  assert.equal(safeFileName('Näċht / "303" : *?'), 'Näċht 303');
  assert.equal(safeFileName('///').length > 0, true);
});

// ---------------------------------------------------------------------- MIDI

interface MidiEvent {
  tick: number;
  status: number;
  a: number;
  b: number;
}
/** A strict reader: it fails on anything a sequencer would complain about. */
function readMidi(data: Uint8Array): { format: number; division: number; tracks: MidiEvent[][]; tempo: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const text = (at: number, n: number): string => String.fromCharCode(...data.subarray(at, at + n));
  assert.equal(text(0, 4), 'MThd');
  const count = view.getUint16(10);
  const out = { format: view.getUint16(8), division: view.getUint16(12), tracks: [] as MidiEvent[][], tempo: 0 };
  let at = 14;
  for (let t = 0; t < count; t++) {
    assert.equal(text(at, 4), 'MTrk');
    const end = at + 8 + view.getUint32(at + 4);
    at += 8;
    const events: MidiEvent[] = [];
    let tick = 0;
    let status = 0;
    let closed = false;
    const vlq = (): number => {
      let v = 0;
      for (;;) {
        const b = data[at++] as number;
        v = (v << 7) | (b & 127);
        if (!(b & 128)) return v;
      }
    };
    while (at < end) {
      tick += vlq();
      if ((data[at] as number) & 128) status = data[at++] as number;
      if (status === 0xff) {
        const type = data[at++] as number;
        const len = vlq();
        if (type === 0x51) out.tempo = ((data[at] as number) << 16) | ((data[at + 1] as number) << 8) | (data[at + 2] as number);
        if (type === 0x2f) closed = true;
        at += len;
      } else {
        const two = (status & 0xe0) !== 0xc0;
        events.push({ tick, status, a: data[at] as number, b: two ? (data[at + 1] as number) : 0 });
        at += two ? 2 : 1;
      }
    }
    assert.ok(closed && at === end, 'track does not end where it says');
    out.tracks.push(events);
  }
  assert.equal(at, data.length);
  return out;
}

test('the MIDI file holds every note of the song, on time and with its end', () => {
  const p = small();
  const midi = readMidi(songToMidi(p));
  assert.equal(midi.format, 1);
  assert.ok(Math.abs(6e7 / midi.tempo - p.bpm) < 0.01);
  const on = midi.tracks.flat().filter((e) => (e.status & 0xf0) === 0x90 && e.b > 0);
  const off = midi.tracks.flat().filter((e) => (e.status & 0xf0) === 0x80 || ((e.status & 0xf0) === 0x90 && e.b === 0));
  assert.equal(on.length, off.length);
  const heard = unrollSong(p).filter((n) => !p.channels[n.ch].mute);
  assert.ok(on.length >= heard.length && on.length <= unrollSong(p).length);
  const kicks = unrollSong(p, ['kick']).map((n) => Math.round((n.time * midi.division) / 4));
  const written = new Set(on.map((e) => e.tick));
  assert.ok(kicks.every((t) => written.has(t)));
  const one = readMidi(patternToMidi(p, p.patterns[p.channels.bass.sel] as NonNullable<Project['patterns'][string]>));
  assert.ok(one.tracks.flat().length > 0);
});

// --------------------------------------------------------------- WAV and ZIP

test('WAV headers and samples', () => {
  for (const bits of [16, 24, 32] as const) {
    const h = new DataView(wavHeader(1000, 48000, bits).buffer);
    assert.equal(h.getUint32(24, true), 48000);
    const L = Float32Array.from([0, 0.5, -1, 1]);
    const pcm = encodePcm(L, L, 4, bits, () => 0.5);
    assert.equal(pcm.length, (4 * 2 * bits) / 8);
    const v = new DataView(pcm.buffer, pcm.byteOffset);
    const read = (i: number): number => (bits === 16 ? v.getInt16(i * 4, true) / 32768 : bits === 24 ? ((v.getUint8(i * 6) | (v.getUint8(i * 6 + 1) << 8) | (v.getInt8(i * 6 + 2) << 16)) / 8388608) : v.getFloat32(i * 8, true));
    [0, 0.5, -1, 1].forEach((x, i) => assert.ok(Math.abs(read(i) - x) < 0.001, `${bits}-bit sample ${i} is ${read(i)}`));
  }
});

test('ZIP files are well formed', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const zip = await bytesOf(buildZip([textEntry('a.txt', 'hello'), textEntry('é.txt', 'wörld')]));
  const v = new DataView(zip.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(v.getUint16(zip.length - 22 + 10, true), 2);
});

const OPTIONS: RenderOptions = { sampleRate: SR, bits: 16, mix: true, stems: false, tail: 1 };
async function render(p: Project, o: RenderOptions): Promise<{ name: string; bytes: Uint8Array }[]> {
  const job = createRender(p, o, 'Test');
  while (job.step(1000) < 1);
  return Promise.all(job.finish().map(async (f) => ({ name: f.name, bytes: await bytesOf(f.entry.parts) })));
}
const pcm = (b: Uint8Array): Float32Array => Float32Array.from(new Int16Array(b.buffer, b.byteOffset + 44, (b.length - 44) >> 1), (x) => x / 32768);

test('a rendered song has the right length, a safe level and no gaps', async () => {
  const p = small();
  const [file] = await render(p, OPTIONS);
  assert.ok(file);
  const x = pcm(file.bytes);
  assert.ok(finite(x));
  assert.ok(Math.abs(x.length / 2 / SR - songSeconds(p) - 1) < 0.1);
  assert.ok(peak(x) > 0.5 && peak(x) < 0.95);
  // The drop never falls silent.
  const drop = p.sections.findIndex((s) => s.type === 'drop' || s.type === 'peak');
  const from = p.sections.slice(0, drop).reduce((n, s) => n + s.bars, 0);
  const bar = (240 / p.bpm) * SR * 2;
  for (let b = from; b < from + 4; b++) assert.ok(rms(x, Math.floor(b * bar), Math.floor((b + 1) * bar)) > 0.05);
});

test('stems: one file per sounding channel plus the returns', async () => {
  const p = small();
  const files = await render(p, { ...OPTIONS, mix: false, stems: true, from: 0, to: 128 });
  const names = files.map((f) => f.name);
  const playing = CHANNEL_IDS.filter((c) => !p.channels[c].mute && unrollSong(p, [c]).some((n) => n.time < 120));
  for (const c of playing) assert.ok(names.some((n) => n.includes(CHANNELS[c].name)), `no stem for ${c}`);
  for (const f of files) assert.ok(peak(pcm(f.bytes)) > 0, `${f.name} is silent`);
});

// ------------------------------------------------------------------- the rest

test('automatic mixing reaches a sensible loudness and keeps the order of things', () => {
  const p = balance(composeProject(specFor('peak', 3, { minutes: 2 })));
  assert.ok(CHANNEL_IDS.every((c) => (p.channels[c].params.vol as number) <= 6 && (p.channels[c].params.vol as number) > -40));
  const meter = new LoudnessMeter(SR);
  const tone = Float32Array.from({ length: SR * 3 }, (_, i) => Math.sin((2 * Math.PI * 997 * i) / SR) * 0.1);
  for (let i = 0; i + 128 <= tone.length; i += 128) meter.add(tone.subarray(i, i + 128), tone.subarray(i, i + 128), 128);
  // A 997 Hz tone at -20 dBFS on both sides measures -20 LUFS.
  assert.ok(Math.abs(meter.value + 20) < 0.3, `measured ${meter.value}`);
});

test('only what changed is sent to the audio thread', () => {
  const p = small();
  assert.equal(diffProject(p, p).length, 0);
  const q = { ...p, channels: { ...p.channels, bass: { ...p.channels.bass, params: { ...p.channels.bass.params, cut: 400 } } } };
  const messages = diffProject(p, q);
  assert.ok(messages.length === 1 && JSON.stringify(messages).length < 400, JSON.stringify(messages).slice(0, 200));
  assert.ok(diffProject(null, p).length >= 1);
});

test('the sample kit is audible and clean', () => {
  for (const s of SAMPLE_KIT) {
    const x = renderKitSample(s.id);
    assert.ok(x && finite(x.L) && peak(x.L) > 0.2 && peak(x.L) <= 1, s.name);
  }
});

test('undo, redo and joined knob drags', async () => {
  const { get } = await import('../src/state/store.ts');
  const { edit, endGesture, redo, undo } = await import('../src/state/edit.ts');
  const start = get().project;
  for (let i = 1; i <= 20; i++) edit((p) => ({ ...p, bpm: 100 + i }), 'bpm');
  assert.equal(get().past.length, 1, 'one drag is one step');
  endGesture();
  edit((p) => ({ ...p, bpm: 150 }), 'bpm');
  assert.equal(get().past.length, 2);
  undo();
  assert.equal(get().project.bpm, 120);
  undo();
  assert.equal(get().project, start);
  redo();
  redo();
  assert.equal(get().project.bpm, 150);
  edit((p) => p);
  assert.equal(get().past.length, 2, 'a change that changes nothing leaves no step');
  while (get().past.length) undo();
});
