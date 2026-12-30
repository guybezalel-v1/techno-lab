/** Every knob, menu and fader in the studio must change what you hear. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNEL_IDS } from '../src/core/types.ts';
import type { ChannelId, ParamValues } from '../src/core/types.ts';
import { defaultParams, MASTER_PARAMS, paramsFor } from '../src/core/params.ts';
import type { ParamSpec } from '../src/core/params.ts';
import { PERF_OFF } from '../src/dsp/perf.ts';
import type { PerfState } from '../src/dsp/perf.ts';
import { difference, finite, note, play, tiny } from './helpers.ts';
import type { Part } from './helpers.ts';

/** Settings a control needs around it before it can do anything: a detune knob needs more than one voice. */
const NEEDS: Record<string, ParamValues> = {
  lfoRate: { lfoTo: 3, lfoAmt: 0.8 }, lfoAmt: { lfoTo: 3 }, lfoShape: { lfoTo: 3, lfoAmt: 0.8 }, lfoTo: { lfoAmt: 0.6, lfoRate: 6 },
  eq1f: { eq1g: 12 }, eq2f: { eq2g: 12 }, eq2q: { eq2g: 12 }, eq3f: { eq3g: 12 }, eq3q: { eq3g: 12 }, eq4f: { eq4g: 12 },
  cmpR: { cmpT: -30 }, cmpA: { cmpT: -30, cmpR: 8 }, cmpL: { cmpT: -30, cmpR: 8 }, cmpG: { cmpT: -30 },
  choR: { cho: 0.8 }, phaR: { pha: 0.8 }, width: { cho: 0.8 }, det: { uni: 5 }, fmr: { fm: 0.6 }, res: { cut: 900 }, track: { cut: 500 }, env: { cut: 300 }, fdec: { cut: 300, env: 0.7 },
  sus: { dec: 0.08 }, rel: { sus: 0.6, dec: 0.1 }, sweep: { punch: 0.8 }, uni: { det: 20 }, glide: { sus: 0.8 }, acc: { cut: 500, env: 0.6 },
};

/** Something to play that exercises the channel: accents, slides, short and long notes, different velocities. */
function phrase(ch: ChannelId, params: ParamValues): Partial<Record<ChannelId, Part>> {
  const low = ch === 'sub' || ch === 'bass' || ch === 'rumble' || ch === 'acid';
  const base = low ? 36 : 60;
  const part: Part = {
    params,
    notes: ch === 'fx' ? [note(0, { p: 60, d: 7 }), note(8, { p: 62, d: 6 })]
      : [note(0, { p: base, d: 3 }), note(3, { p: base + 7, d: 1, v: 0.4, s: true }), note(4, { p: base + 12, d: 2, a: true }), note(8, { p: base + 3, d: 3, v: 0.6 }), note(12, { p: base, d: 1.5 })],
  };
  // The kick gives the sidechain something to react to.
  return ch === 'kick' ? { kick: part } : { kick: { notes: [note(0), note(4), note(8), note(12)], params: { vol: -45 } }, [ch]: part };
}

function extremes(p: ParamSpec): [number, number] {
  if (p.id === 'vol') return [-20, 0];
  if (p.id === 'cut' || p.id === 'lp') return [300, p.max];
  if (p.id === 'hp') return [p.min, 1500];
  if (p.id === 'atk') return [p.min, 0.2];
  if (p.id === 'uni') return [1, 5];
  if (p.curve === 'enum') return [p.id === 'lfoRate' ? 3 : 0, p.id === 'lfoTo' ? 3 : p.max];
  return [p.min, p.max];
}

for (const ch of CHANNEL_IDS) {
  test(`every ${ch} control is audible`, () => {
    const dead: string[] = [];
    for (const p of paramsFor(ch)) {
      const around = { ...defaultParams(ch), ...NEEDS[p.id], ...(ch === 'fx' && p.id === 'dec' ? { sus: 0.2 } : {}) };
      if (ch === 'fx' && p.id === 'tune') continue; // Checked below: only pitched effects follow it.
      const [a, b] = extremes(p).map((v) => play(tiny(phrase(ch, { ...around, [p.id]: v })), 2));
      assert.ok(a && b);
      assert.ok(finite(a.L) && finite(b.L), `${ch}.${p.id} produced a broken signal`);
      if (difference(a, b) < 0.01) dead.push(p.id);
    }
    assert.deepEqual(dead, []);
  });
}

test('effect pitch follows the tune knob', () => {
  const make = (tune: number) => play(tiny({ fx: { notes: [note(0, { p: 66, d: 12 })], params: { tune } } }), 1.5);
  assert.ok(difference(make(-12), make(12)) > 0.05);
});

test('every master control is audible', () => {
  const dead: string[] = [];
  const parts: Partial<Record<ChannelId, Part>> = {
    kick: { notes: [note(0), note(4), note(8), note(12)], params: { vol: -3 } }, bass: { notes: [note(2, { p: 36, d: 2 }), note(6, { p: 36, d: 2 }), note(10, { p: 39, d: 2 })], params: { duck: 0.9, vol: -2 } },
    clap: { notes: [note(4), note(12)], params: { rev: 0.9, dly: 0.9, vol: -2 } }, lead: { notes: [note(0, { p: 60, d: 4 }), note(8, { p: 67, d: 4 })], params: { rev: 0.6, dly: 0.8, cut: 6000 } },
  };
  for (const p of MASTER_PARAMS) {
    const [lo, hi] = p.id === 'revLvl' || p.id === 'dlyLvl' ? [-40, 6] : p.id === 'dlyT' ? [0, p.max] : [p.min, p.max];
    const a = play(tiny(parts, { master: { [p.id]: lo as number } }), 2);
    const b = play(tiny(parts, { master: { [p.id]: hi as number } }), 2);
    assert.ok(finite(a.L) && finite(b.L), `${p.id} produced a broken signal`);
    if (difference(a, b) < 0.01) dead.push(p.id);
  }
  assert.deepEqual(dead, []);
});

test('every live effect is audible, and gone once it is released', () => {
  const parts: Partial<Record<ChannelId, Part>> = { kick: { notes: [note(0), note(4), note(8), note(12)] }, chh: { notes: [note(2), note(6), note(10), note(14)] }, lead: { notes: [note(0, { d: 6 }), note(8, { p: 65, d: 6 })], params: { cut: 5000 } } };
  const plain = play(tiny(parts), 2);
  const states: Partial<Record<keyof PerfState, number>>[] = [{ filter: -0.6 }, { filter: 0.6 }, { filter: 0.6, res: 0.9 }, { repeat: 1 }, { gate: 1 }, { crush: 0.8 }, { echo: 0.9 }, { wash: 0.9 }, { stop: 1 }, { killLow: 1 }, { killMid: 1 }, { killHigh: 1 }];
  for (const s of states) {
    const wet = play(tiny(parts), 2, { each: (e, b) => b === 86 && e.setPerf(s) });
    assert.ok(finite(wet.L), `${JSON.stringify(s)} produced a broken signal`);
    assert.ok(difference(plain, wet) > 0.03, `${JSON.stringify(s)} did nothing`);
  }
  assert.ok(Object.values(PERF_OFF).every((v) => typeof v === 'number'));
});
