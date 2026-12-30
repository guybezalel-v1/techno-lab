/**
 * Loudness-match the factory presets. Renders each one with a typical phrase, measures it, and writes
 * the trim that brings it to the reference for its channel. Run after changing a preset or a voice:
 *   node scripts/calibrate.ts
 */
import { writeFileSync } from 'node:fs';
import { BLOCK, Engine } from '../src/dsp/engine.ts';
import { Band } from '../src/dsp/effects.ts';
import { CHANNEL_IDS, mapChannels } from '../src/core/types.ts';
import type { ChannelId, Note, Pattern } from '../src/core/types.ts';
import { defaultMaster, defaultParams } from '../src/core/params.ts';
import { applyPreset, PRESETS } from '../src/core/presets.ts';

const SR = 44100;
const n = (t: number, d: number, p: number, v = 0.85): Note => ({ t, d, p, v, c: 1 });
const every = (steps: number[], d: number, p: number): Note[] => steps.map((t) => n(t, d, p));

/** Reference loudness (dB) with the fader at 0. Low channels use plain RMS, the rest are ear-weighted. */
const REF: Record<ChannelId, { db: number; low: boolean; notes: Note[] }> = {
  kick:   { db: -12.5, low: true, notes: every([0, 4, 8, 12], 1, 60) },
  sub:    { db: -12.5, low: true, notes: every([2, 6, 10, 14], 1.6, 33) },
  bass:   { db: -13.5, low: true, notes: every([1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15], 0.8, 33) },
  rumble: { db: -12.5, low: true, notes: every([1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15], 1, 33) },
  clap:   { db: -20.5, low: false, notes: every([4, 12], 1, 60) },
  snare:  { db: -19.5, low: false, notes: every([4, 12], 1, 60) },
  chh:    { db: -21.5, low: false, notes: every(Array.from({ length: 16 }, (_, i) => i), 1, 60) },
  ohh:    { db: -20.5, low: false, notes: every([2, 6, 10, 14], 1, 60) },
  ride:   { db: -20.5, low: false, notes: every([2, 6, 10, 14], 1, 60) },
  perc:   { db: -19.5, low: false, notes: every([3, 6, 11, 14], 1, 60) },
  acid:   { db: -14.5, low: false, notes: [0, 1, 3, 4, 6, 7, 8, 10, 11, 12, 14, 15].map((t, i) => ({ ...n(t, 0.7, 45 + [0, 12, 3, 0, 7, 0][i % 6]!), a: i % 3 === 0, s: i % 5 === 2 })) },
  lead:   { db: -14.5, low: false, notes: [0, 3, 6, 10].flatMap((t) => [57, 60, 64].map((p) => n(t, 1.5, p))) },
  arp:    { db: -15.5, low: false, notes: Array.from({ length: 16 }, (_, t) => n(t, 0.7, 57 + [0, 3, 7, 12][t % 4]!)) },
  pad:    { db: -16, low: false, notes: [53, 57, 60, 64].map((p) => n(0, 16, p)) },
  fx:     { db: -17, low: false, notes: [n(0, 32, 60)] },
};

function measure(ch: ChannelId, params: Record<string, number>): number {
  const ref = REF[ch];
  const len = ch === 'fx' ? 32 : 16;
  const pats: Record<string, Pattern> = Object.fromEntries(
    CHANNEL_IDS.map((id) => [id, { id, ch: id, name: 'A', len, notes: id === ch ? ref.notes : [] }]),
  );
  const engine = new Engine(SR);
  engine.load({
    bpm: 132, swing: 0, seed: 1, patterns: pats, sections: [],
    master: { ...defaultMaster(), glue: 0, warm: 0, limit: 0, revLvl: -60, dlyLvl: -60, ceil: -0.1 },
    channels: mapChannels((id) => ({
      id, preset: '', params: id === ch ? { ...params, trim: 0, vol: 0, pan: 0, duck: 0 } : defaultParams(id),
      mute: false, solo: false, sample: null, slots: [id], sel: id,
    })),
  });
  engine.stems = Array.from({ length: CHANNEL_IDS.length + 2 }, () => ({ L: new Float32Array(BLOCK), R: new Float32Array(BLOCK) }));
  engine.play(0, 'loop');
  const L = new Float32Array(BLOCK);
  const R = new Float32Array(BLOCK);
  const tap = engine.stems[CHANNEL_IDS.indexOf(ch)]!;
  const shelf = new Band();
  const cut = new Band();
  const windows: number[] = [];
  let sum = 0;
  let count = 0;
  const total = 7.3 * SR;
  for (let i = 0; i < total; i += BLOCK) {
    engine.process(L, R, BLOCK);
    const a = tap.L.slice();
    const b = tap.R.slice();
    if (!ref.low) {
      shelf.highShelf(1500, 4, SR);
      cut.lowCut(60, SR);
      shelf.process(a, b, BLOCK);
      cut.process(a, b, BLOCK);
    }
    if (i < 1.8 * SR) continue;
    for (let k = 0; k < BLOCK; k++) sum += (a[k]! ** 2 + b[k]! ** 2) / 2;
    count += BLOCK;
    if (count >= 0.4 * SR) {
      windows.push(sum / count);
      sum = 0;
      count = 0;
    }
  }
  windows.sort((x, y) => y - x);
  const top = windows.slice(0, Math.ceil(windows.length * 0.6));
  return 10 * Math.log10(top.reduce((x, y) => x + y, 0) / top.length + 1e-12);
}

const lines: string[] = [];
for (const ch of CHANNEL_IDS) {
  for (const preset of PRESETS[ch]) {
    const db = measure(ch, applyPreset(ch, preset));
    const trim = Math.max(-24, Math.min(18, REF[ch].db - db));
    lines.push(`  '${ch}/${preset.name}': ${trim.toFixed(1)},`);
    console.log(ch.padEnd(7), preset.name.padEnd(18), 'measured', db.toFixed(1), 'trim', trim.toFixed(1));
  }
}
writeFileSync(
  new URL('../src/core/preset-trims.ts', import.meta.url),
  `/** Written by scripts/calibrate.ts: the gain in dB that brings each factory sound to its channel's reference loudness. */
export const PRESET_TRIMS: Record<string, number> = {\n${lines.join('\n')}\n};\n`,
);
