/** The sound engine: timing, voices, levels and stability. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNEL_IDS } from '../src/core/types.ts';
import type { Section } from '../src/core/types.ts';
import { blankSection } from '../src/core/arrange.ts';
import { DEMOS, openDemo } from '../src/core/demos.ts';
import { MASTER_PARAMS, paramsFor } from '../src/core/params.ts';
import { unrollSong } from '../src/core/timing.ts';
import { BLOCK, Engine } from '../src/dsp/engine.ts';
import { Compressor, Limiter, Reverb } from '../src/dsp/effects.ts';
import { forEngine } from '../src/engine/sync.ts';
import { db, difference, finite, note, onsets, peak, play, rms, SR, tiny, tone } from './helpers.ts';

/** Very short, always identical kicks, so that onsets are easy to place to the sample. */
const TICK = { dec: 0.02, click: 0, punch: 1, atk: 0.0005, vsens: 0, rel: 0.005 };

test('notes start on the exact sample', () => {
  for (const bpm of [97.3, 128, 133.7, 174]) {
    const { L } = play(tiny({ kick: { notes: [note(0), note(4), note(8), note(12)], params: TICK } }, { bpm }), 20);
    const found = onsets(L, 0.05, 4000);
    const beat = (60 / bpm) * SR;
    assert.ok(found.length > 25);
    // Measured from the second beat, once the master compressor has settled.
    const start = found[1] as number;
    found.slice(1).forEach((at, i) => assert.ok(Math.abs(at - start - i * beat) <= 1.5, `beat ${i} at ${bpm} BPM is ${at - start - i * beat} samples off`));
  }
});

test('timing does not drift over a fifteen-minute song', () => {
  const engine = new Engine(SR);
  engine.load(tiny({ kick: { notes: [note(0)], params: TICK } }, { bpm: 131.7 }));
  engine.play(0);
  const L = new Float32Array(BLOCK);
  const R = new Float32Array(BLOCK);
  // Jump the clock forward by processing silence-cheap blocks: only the position matters here.
  const blocks = Math.floor((900 * SR) / BLOCK / 40);
  for (let b = 0; b < blocks; b++) engine.process(L, R, BLOCK);
  const expected = (blocks * BLOCK * 131.7 * 4) / 60 / SR;
  assert.ok(Math.abs(engine.position - expected) < 1e-6, `position ${engine.position}, expected ${expected}`);
});

test('swing delays every second sixteenth and nothing else', () => {
  const at = (swing: number): number[] => onsets(play(tiny({ kick: { notes: Array.from({ length: 16 }, (_, t) => note(t)), params: TICK } }, { swing, bpm: 120 }), 4).L, 0.05, 1500);
  const straight = at(0);
  const swung = at(1);
  const step = SR / 8;
  assert.equal(straight.length, swung.length);
  straight.forEach((x, i) => {
    const late = ((swung[i] as number) - x) / step;
    assert.ok(Math.abs(late - (i % 2 ? 0.5 : 0)) < 0.01, `step ${i} moved by ${late}`);
  });
});

test('patterns of different lengths drift against each other', () => {
  const { L } = play(tiny({ kick: { len: 3, notes: [note(0)], params: TICK } }, { bpm: 120 }), 6);
  const hits = onsets(L, 0.05, 2000).slice(1);
  assert.equal(hits.length, 15);
  hits.forEach((x, i) => assert.ok(Math.abs(x - (hits[0] as number) - (i * 3 * SR) / 8) <= 1.5));
});

test('the engine plays exactly the notes that MIDI export writes', () => {
  const project = openDemo(DEMOS[0] as (typeof DEMOS)[number], 0);
  // Listen to one drum of the real song, replaced by a tick, across the first two sections.
  for (const ch of ['kick', 'perc'] as const) {
    const p = forEngine(project);
    const channels = { ...p.channels };
    for (const id of CHANNEL_IDS) channels[id] = { ...channels[id], mute: id !== ch };
    const only = { ...p, channels };
    const engine = new Engine(SR);
    engine.load(only);
    engine.play(0, 'song');
    const strip = engine.strips[CHANNEL_IDS.indexOf(ch)];
    assert.ok(strip);
    const L = new Float32Array(BLOCK);
    const heard: number[] = [];
    let before = strip.hits;
    const seconds = 30;
    for (let b = 0; b < (seconds * SR) / BLOCK; b++) {
      engine.process(L, L, BLOCK);
      for (; before < strip.hits; before++) heard.push(b);
    }
    const last = (seconds * SR) / BLOCK - 40;
    const written = unrollSong(project, [ch]).map((n) => Math.floor((n.time * 60 * SR) / project.bpm / 4 / BLOCK)).filter((b) => b < last);
    const played = heard.filter((b) => b < last);
    assert.ok(played.length > 40);
    assert.equal(played.length, written.length, `${ch}: ${played.length} heard, ${written.length} written`);
    played.forEach((b, i) => assert.ok(Math.abs(b - (written[i] as number)) <= 1));
  }
});

test('the same project always renders the same samples', () => {
  const p = forEngine(openDemo(DEMOS[1] as (typeof DEMOS)[number], 0));
  const a = play(p, 6, { mode: 'song', from: 64 * 6 });
  const b = play(p, 6, { mode: 'song', from: 64 * 6 });
  assert.deepEqual(a.L, b.L);
  assert.deepEqual(a.R, b.R);
});

test('nothing gets past the limiter, however hard it is pushed', () => {
  const p = forEngine(openDemo(DEMOS[4] as (typeof DEMOS)[number], 0));
  const loud = { ...p, master: { ...p.master, gain: 12, limit: 12, ceil: -1, low: 12, high: 12 }, channels: Object.fromEntries(Object.entries(p.channels).map(([k, c]) => [k, { ...c, params: { ...c.params, vol: 6 } }])) as typeof p.channels };
  const { L, R } = play(loud, 8, { mode: 'song', from: 64 * 12 });
  assert.ok(finite(L) && finite(R));
  const ceiling = 10 ** (-1 / 20);
  assert.ok(peak(L) <= ceiling + 1e-4 && peak(R) <= ceiling + 1e-4, `peaks ${peak(L)} and ${peak(R)}`);
  assert.ok(rms(L) > 0.2, 'the loud version should really be loud');
});

test('silent until played, and quiet again after stop', () => {
  const p = tiny({ kick: { notes: [note(0), note(4)] } });
  const engine = new Engine(SR);
  engine.load(p);
  const L = new Float32Array(BLOCK);
  for (let i = 0; i < 100; i++) {
    engine.process(L, L, BLOCK);
    assert.equal(peak(L), 0);
  }
  engine.play(0);
  let top = 0;
  for (let i = 0; i < 400; i++) {
    engine.process(L, L, BLOCK);
    top = Math.max(top, peak(L));
  }
  assert.ok(top > 0.1);
  engine.stop();
  for (let i = 0; i < SR / BLOCK * 6; i++) engine.process(L, L, BLOCK);
  assert.ok(peak(L) < 1e-4, `still ${peak(L)} six seconds after stop`);
});

test('mute, solo and pan', () => {
  const p = tiny({ kick: { notes: [note(0), note(8)] }, chh: { notes: [note(4), note(12)] } });
  const set = (patch: Partial<Record<'kick' | 'chh', object>>) => play({ ...p, channels: { ...p.channels, kick: { ...p.channels.kick, ...patch.kick }, chh: { ...p.channels.chh, ...patch.chh } } }, 2);
  const none = set({ kick: { mute: true }, chh: { mute: true } });
  assert.ok(peak(none.L) < 1e-6);
  const muted = set({ kick: { mute: true } });
  const soloed = set({ chh: { solo: true } });
  assert.ok(difference(muted, soloed) < 0.05, 'muting the kick and soloing the hat leave the same sound');
  const left = set({ kick: { params: { ...p.channels.kick.params, pan: -1 } }, chh: { mute: true } });
  assert.ok(db(rms(left.L)) - db(rms(left.R)) > 40);
});

test('launched patterns wait for the bar line', () => {
  const p = tiny({ kick: { notes: [note(0), note(4), note(8), note(12)], params: TICK } }, { bpm: 120 });
  const { L } = play(p, 5, {
    mode: 'live',
    each: (e, b) => {
      // Ask in the middle of the second bar. A bar lasts two seconds.
      if (b === Math.floor((2.7 * SR) / BLOCK)) e.launch('kick', 'kick');
    },
  });
  const first = onsets(L, 0.05, 4000)[0] as number;
  assert.ok(Math.abs(first / SR - 4) < 0.01, `started at ${first / SR} s`);
});

test('live mode takes over a running song without missing a beat', () => {
  const s: Section = blankSection('groove', 8);
  s.cells.kick = ['kick', 'kick'];
  const p = tiny({ kick: { notes: [note(0), note(4), note(8), note(12)], params: TICK } }, { bpm: 120, sections: [s] });
  const { L } = play(p, 6, {
    mode: 'song',
    each: (e, b) => {
      if (b !== Math.floor((2.6 * SR) / BLOCK)) return;
      e.setMode('live');
      e.launch('kick', 'kick', true, 0);
    },
  });
  const hits = onsets(L, 0.05, 4000).slice(1);
  assert.equal(hits.length, 11);
  hits.forEach((x, i) => assert.ok(Math.abs(x - (hits[0] as number) - i * 0.5 * SR) <= 2, `beat ${i} moved`));
});

test('a loop region repeats without a gap', () => {
  const s: Section = blankSection('groove', 8);
  s.cells.kick = ['kick', null];
  const p = tiny({ kick: { notes: [note(0), note(4), note(8), note(12)], params: TICK } }, { bpm: 120, sections: [s] });
  // The second four bars are empty, so a kick on every beat for 20 s proves that the first bar repeats.
  const { L } = play(p, 20, { mode: 'song', prepare: (e) => (e.loop = { on: true, start: 0, end: 16 }) });
  const hits = onsets(L, 0.05, 4000).slice(1);
  assert.equal(hits.length, 39);
  hits.forEach((x, i) => assert.ok(Math.abs(x - (hits[0] as number) - i * 0.5 * SR) <= 2, `beat ${i} is ${x - (hits[0] as number) - i * 0.5 * SR} samples off`));
});

test('the sidechain dips with the kick and comes back', () => {
  const pad = { notes: [note(0, { d: 16 })], params: { sus: 1, wave: 0, duck: 1, atk: 0.001, cut: 20000 } };
  const p = tiny({ kick: { notes: [note(8)], params: { vol: -45 } }, pad }, { bpm: 120, master: { glue: 0, warm: 0, limit: 0 } });
  const { L } = play(p, 2);
  const level = (s: number): number => rms(L, Math.floor(s * SR), Math.floor((s + 0.02) * SR));
  assert.ok(db(level(1.02)) < db(level(0.9)) - 12, 'no dip on the kick');
  assert.ok(Math.abs(db(level(1.6)) - db(level(0.9))) < 1.5, 'the level did not recover');
});

test('notes play at the right pitch', () => {
  for (const [ch, p] of [['sub', 33], ['bass', 45], ['lead', 69], ['pad', 57]] as const) {
    const { L } = play(tiny({ [ch]: { notes: [note(0, { p, d: 16 })], params: { wave: 0, sus: 1, cut: 20000, uni: 1, sub: 0 } } }), 1.5);
    const hz = 440 * 2 ** ((p - 69) / 12);
    const own = tone(L, hz, SR / 4, SR);
    for (const cents of [-60, 60]) assert.ok(own > tone(L, hz * 2 ** (cents / 1200), SR / 4, SR) * 1.15, `${ch} is out of tune`);
  }
});

test('the reverb decays in the time that the knob says', () => {
  for (const seconds of [1.2, 2.6, 6]) {
    const reverb = new Reverb(SR);
    const inL = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    const env: number[] = [];
    for (let b = 0; b < (seconds * 1.2 * SR) / BLOCK; b++) {
      inL.fill(0);
      if (b === 0) inL[0] = 1;
      outL.fill(0);
      outR.fill(0);
      reverb.process(inL, inL, outL, outR, BLOCK, 0.55, seconds, 0, 0, 1);
      env.push(rms(outL) ** 2 + rms(outR) ** 2);
    }
    // Energy decay curve, read between -5 and -25 dB.
    const left = env.slice();
    for (let i = left.length - 2; i >= 0; i--) left[i] = (left[i] as number) + (left[i + 1] as number);
    const total = left[0] as number;
    const at = (d: number): number => left.findIndex((x) => 10 * Math.log10(x / total) < d) * (BLOCK / SR);
    const rt = (at(-25) - at(-5)) * 3;
    assert.ok(rt > seconds * 0.7 && rt < seconds * 1.35, `asked for ${seconds} s, measured ${rt.toFixed(2)} s`);
  }
});

test('extreme settings never break the signal', () => {
  for (const pick of [0, 1] as const) {
    const parts = Object.fromEntries(CHANNEL_IDS.map((ch) => [ch, {
      notes: ch === 'fx' ? [note(0, { p: 60 + pick * 8, d: 8 })] : [note(0, { p: 24 + pick * 80, d: 4, a: true }), note(6, { p: 40, d: 2, s: true }), note(12, { p: 100, d: 4 })],
      params: Object.fromEntries(paramsFor(ch).filter((p) => p.id !== 'vol').map((p) => [p.id, pick ? p.max : p.min])),
    }]));
    const { L, R } = play(tiny(parts, { master: Object.fromEntries(MASTER_PARAMS.map((p) => [p.id, pick ? p.max : p.min])) }), 6);
    assert.ok(finite(L) && finite(R));
    assert.ok(peak(L) <= 1 && peak(R) <= 1);
  }
});

test('compressor and limiter hold their promises', () => {
  const limiter = new Limiter(SR);
  const size = 344 * BLOCK;
  const L = new Float32Array(size);
  for (let i = 0; i < size; i++) L[i] = Math.sin((2 * Math.PI * 80 * i) / SR) * (i > size / 2 ? 6 : 0.3);
  const R = L.slice();
  for (let i = 0; i < size; i += BLOCK) limiter.process(L.subarray(i, i + BLOCK), R.subarray(i, i + BLOCK), BLOCK, SR, 0.8);
  assert.ok(peak(L) <= 0.8001);

  // A steady tone 20 dB over the threshold at 4:1 comes out 15 dB quieter.
  const comp = new Compressor();
  const x = Float32Array.from({ length: size }, (_, i) => Math.sin((2 * Math.PI * 300 * i) / SR));
  const y = x.slice();
  const z = x.slice();
  for (let i = 0; i < size; i += BLOCK) comp.process(y.subarray(i, i + BLOCK), z.subarray(i, i + BLOCK), BLOCK, SR, -20, 4, 5, 100, 0);
  const change = db(rms(y, size / 2)) - db(rms(x, size / 2));
  assert.ok(change < -11 && change > -17, `gain reduction was ${change.toFixed(1)} dB`);
});
