/** What the generator writes: determinism, harmony, form and variety. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CELL_STEPS, cellCount, CHANNEL_IDS, CHANNELS, GENRE_IDS, isMelodic, SCALE_IDS } from '../src/core/types.ts';
import type { ChannelId, Note, Pattern, Project } from '../src/core/types.ts';
import { arrangeContext, composeProject, newTake, PART_STYLES, rearrange, rewriteChannel, specFor } from '../src/core/generate.ts';
import { GENRES } from '../src/core/genres.ts';
import { DEMOS, openDemo } from '../src/core/demos.ts';
import { resizeSection } from '../src/core/arrange.ts';
import { hash01, Rng } from '../src/core/rng.ts';
import { buildChord, degreeToMidi, euclid, inScale, mod, NOTE_NAMES, parseNote, SCALES, snapToScale, voiceLead } from '../src/core/theory.ts';
import { chancePasses, fullFrom, heldLength, nextEntry, songBars, songSeconds, swingPoint, swingUnwarp, swingWarp, unrollSong } from '../src/core/timing.ts';
import { euclidNotes, randomPattern, setLength, shiftNotes, varyPattern } from '../src/core/variation.ts';
import { note } from './helpers.ts';

const SEEDS = [1, 7, 42, 1234, 99991];
/** A project without the ids and dates that are new every time. */
function essence(p: Project): string {
  const order = new Map(Object.keys(p.patterns).map((id, i) => [id, `#${i}`]));
  const text = JSON.stringify({ ...p, id: '', createdAt: 0, updatedAt: 0, sections: p.sections.map((s) => ({ ...s, id: '' })) });
  return text.replace(/p[a-z0-9]{6,}/g, (id) => order.get(id) ?? id);
}
const notesOf = (p: Project, ch: ChannelId): Pattern[] => p.channels[ch].slots.map((id) => p.patterns[id] as Pattern);

test('the same seed always gives the same track, and another seed a different one', () => {
  for (const g of GENRE_IDS) {
    const a = composeProject(specFor(g, 5));
    const b = composeProject(specFor(g, 5));
    assert.equal(essence(a), essence(b));
    assert.notEqual(essence(a), essence(composeProject(specFor(g, 6))));
  }
});

test('every style keeps to its tempo range, length and valid notes', () => {
  for (const g of GENRE_IDS) for (const seed of SEEDS) {
    const p = composeProject(specFor(g, seed));
    const [lo, hi] = GENRES[g].bpm;
    assert.ok(p.bpm >= lo && p.bpm <= hi, `${g} at ${p.bpm}`);
    assert.ok(Math.abs(songSeconds(p) / 60 - 6) < 0.6, `${g} lasts ${songSeconds(p) / 60} minutes`);
    for (const pattern of Object.values(p.patterns)) {
      assert.ok(pattern.len >= 1 && pattern.len <= 64);
      for (const n of pattern.notes) {
        assert.ok(n.t >= 0 && n.t < pattern.len && n.d > 0, `${g} ${pattern.ch} note at ${n.t}`);
        assert.ok(n.v > 0 && n.v <= 1 && n.c > 0 && n.c <= 1);
        assert.ok(n.p >= 12 && n.p <= 108, `${g} ${pattern.ch} pitch ${n.p}`);
      }
    }
  }
});

test('melodic parts stay in the key', () => {
  for (const g of GENRE_IDS) for (const seed of SEEDS) {
    const p = composeProject(specFor(g, seed));
    let total = 0;
    let outside = 0;
    for (const ch of CHANNEL_IDS.filter(isMelodic)) for (const pattern of notesOf(p, ch)) for (const n of pattern.notes) {
      total++;
      if (!inScale(n.p, p.root, p.scale)) outside++;
    }
    assert.ok(total > 100);
    // Passing tones are allowed as spice, never as the rule.
    assert.ok(outside / total < 0.03, `${g} seed ${seed}: ${outside} of ${total} notes are outside ${NOTE_NAMES[p.root]} ${p.scale}`);
  }
});

test('the bass agrees with the chords', () => {
  for (const g of ['melodic', 'progressive', 'peak'] as const) for (const seed of SEEDS) {
    const p = composeProject(specFor(g, seed));
    const pad = p.patterns[p.channels.pad.slots[0] as string] as Pattern;
    const bass = p.patterns[p.channels.bass.slots[0] as string] as Pattern;
    if (new Set(pad.notes.map((n) => n.t)).size < 2) continue;
    let clashes = 0;
    for (const n of bass.notes) {
      const chord = pad.notes.filter((c) => c.t <= n.t && c.t + c.d > n.t).map((c) => c.p);
      if (chord.some((c) => mod(c - n.p, 12) === 1)) clashes++;
    }
    assert.ok(clashes / bass.notes.length < 0.12, `${g} seed ${seed}: ${clashes} of ${bass.notes.length} bass notes rub against the chord`);
  }
});

test('songs have a shape: a beginning, a rise, a drop and an end', () => {
  for (const g of GENRE_IDS) for (const seed of SEEDS) {
    const p = composeProject(specFor(g, seed, { breakdown: 'normal' }));
    const types = p.sections.map((s) => s.type);
    assert.equal(types[0], 'intro');
    assert.equal(types.at(-1), 'outro');
    assert.ok(types.includes('drop') || types.includes('peak'));
    types.forEach((t, i) => t === 'build' && assert.ok(['drop', 'peak'].includes(types[i + 1] as string)));
    const kicks = (type: string): number => {
      const s = p.sections.find((x) => x.type === type);
      return s ? s.cells.kick.filter(Boolean).length / s.cells.kick.length : -1;
    };
    if (types.includes('breakdown')) assert.ok(kicks('breakdown') === 0, 'the kick leaves in the breakdown');
    assert.ok(kicks(types.includes('drop') ? 'drop' : 'peak') === 1, 'and never in the drop');
    for (const s of p.sections) for (const ch of CHANNEL_IDS) assert.equal(s.cells[ch].length, cellCount(s.bars));
  }
});

test('arrangements evolve: no long stretch repeats unchanged', () => {
  for (const g of GENRE_IDS) {
    const p = composeProject(specFor(g, 11));
    const columns = p.sections.flatMap((s) => s.cells.kick.map((_, c) => CHANNEL_IDS.map((ch) => s.cells[ch][c] ?? '-').join('|')));
    let run = 1;
    let longest = 1;
    for (let i = 1; i < columns.length; i++) {
      run = columns[i] === columns[i - 1] ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    assert.ok(longest <= 2, `${g} repeats the same four bars ${longest} times`);
    assert.ok(new Set(columns).size > columns.length * 0.7);
  }
});

test('builds sweep up and lead into the drop', () => {
  const p = composeProject(specFor('peak', 3));
  const build = p.sections.find((s) => s.type === 'build');
  assert.ok(build);
  const rise = Object.entries(build.auto).filter(([k]) => k.endsWith('.cut') || k.endsWith('.hp') || k.endsWith('.rev'));
  assert.ok(rise.length >= 3);
  assert.ok(rise.every(([, pts]) => (pts.at(-1)?.y ?? 0) > (pts[0]?.y ?? 0)));
  assert.ok(build.cells.fx.some(Boolean), 'a riser');
});

test('length follows the wish, from one minute to fifteen and beyond', () => {
  for (const minutes of [1, 1.5, 2, 3, 5.5, 9, 15, 40]) {
    const p = composeProject(specFor('dark', 2, { minutes }));
    assert.ok(Math.abs(songSeconds(p) / 60 - minutes) < Math.max(0.35, minutes * 0.06), `asked for ${minutes}, got ${songSeconds(p) / 60}`);
  }
});

test('instruments that were asked for play a real part', () => {
  for (const ch of ['acid', 'lead', 'arp', 'pad', 'ride'] as const) for (const g of ['melodic', 'dark', 'hard'] as const) {
    const p = composeProject(specFor(g, 21, { channels: { [ch]: { on: true, tags: [] } } }));
    assert.equal(p.channels[ch].mute, false);
    const cells = p.sections.flatMap((s) => s.cells[ch]);
    assert.ok(cells.filter(Boolean).length / cells.length > 0.2, `${ch} plays in ${cells.filter(Boolean).length} of ${cells.length} blocks of ${g}`);
  }
  assert.equal(composeProject(specFor('melodic', 21, { channels: { pad: { on: false, tags: [] } } })).channels.pad.mute, true);
});

test('chords, bass and melody follow the wishes', () => {
  const chordsOf = (p: Project): number => new Set((p.patterns[p.channels.pad.slots[0] as string] as Pattern).notes.filter((n) => n.d > 8).map((n) => `${n.t}`)).size;
  for (const g of ['melodic', 'dark'] as const) for (const seed of SEEDS) {
    const still = composeProject(specFor(g, seed, { chords: 'drone', channels: { pad: { on: true, tags: ['chord'] } } }));
    assert.equal(chordsOf(still), 1, 'one chord means one chord');
    const moving = composeProject(specFor(g, seed, { chords: 'melodic', channels: { pad: { on: true, tags: ['chord'] } } }));
    assert.ok(chordsOf(moving) >= 2, 'melodic chords move');
    const bass = composeProject(specFor(g, seed, { channels: { bass: { on: true, tags: ['offbeat'] } } }));
    assert.ok((bass.patterns[bass.channels.bass.slots[0] as string] as Pattern).notes.every((n) => n.t % 4 === 2));
    const none = composeProject(specFor(g, seed, { channels: { lead: { on: false, tags: [] }, acid: { on: false, tags: [] }, arp: { on: false, tags: [] } } }));
    assert.ok(none.channels.lead.mute && none.channels.acid.mute && none.channels.arp.mute);
  }
  // Every entry in the style menus leads somewhere of its own.
  for (const ch of CHANNEL_IDS) {
    const p = composeProject(specFor('peak', 5));
    const takes = PART_STYLES[ch].map(([, tag]) => JSON.stringify(notesOf(rewriteChannel(p, ch, { salt: 'same', tags: [tag] }), ch).map((x) => x.notes)));
    assert.equal(new Set(takes).size, takes.length, `${ch} has two styles that sound the same`);
  }
});

test('there are at least five demos in different styles, and all of them open', () => {
  assert.ok(DEMOS.length >= 5);
  const projects = DEMOS.map((d) => openDemo(d, 0));
  assert.ok(new Set(projects.map((p) => p.genre)).size >= 5);
  for (const p of projects) assert.ok(songBars(p.sections) > 100);
});

test('rewriting one channel leaves the others and the arrangement alone', () => {
  const p = composeProject(specFor('acid', 4));
  const q = rewriteChannel(p, 'acid', { salt: 'x' });
  assert.notDeepEqual(notesOf(p, 'acid'), notesOf(q, 'acid'));
  assert.deepEqual(notesOf(p, 'bass'), notesOf(q, 'bass'));
  assert.deepEqual(p.sections, q.sections);
  assert.deepEqual(rewriteChannel(p, 'acid', { salt: 'x' }).patterns, q.patterns);
});

test('a new take always brings new notes, and another sound unless told to keep it', () => {
  const played = (p: Project, ch: ChannelId): string => JSON.stringify(notesOf(p, ch).map((x) => x.notes));
  for (const g of GENRE_IDS) {
    for (const ch of CHANNEL_IDS.filter((x) => x !== 'fx')) {
      let p = composeProject(specFor(g, 3));
      for (let k = 0; k < 6; k++) {
        const q = newTake(p, ch, { salt: String(k * 77) });
        assert.notEqual(played(q, ch), played(p, ch), `${g} ${ch} take ${k}`);
        assert.notEqual(q.channels[ch].preset, p.channels[ch].preset);
        if (isMelodic(ch)) assert.ok(notesOf(q, ch).every((x) => x.notes.every((n) => inScale(n.p, p.root, p.scale))), `${g} ${ch} stays in key`);
        p = q;
      }
      const kept = newTake(p, ch, { salt: 'kept', keepSound: true });
      assert.notEqual(played(kept, ch), played(p, ch));
      assert.deepEqual(kept.channels[ch].params, p.channels[ch].params);
      // The same style twice in a row still has to do something.
      for (const [name, tag] of PART_STYLES[ch]) {
        const once = newTake(p, ch, { salt: 'a', tags: [tag] });
        const twice = newTake(once, ch, { salt: 'b', tags: [tag] });
        assert.ok(played(twice, ch) !== played(once, ch) || twice.channels[ch].preset !== once.channels[ch].preset, `${g} ${ch} ${name}`);
      }
    }
  }
});

test('a new track starts where most parts play, and rows know when they come in', () => {
  for (const g of GENRE_IDS) for (const minutes of [1, 3, 6, 15]) for (let seed = 1; seed <= 8; seed++) {
    const p = composeProject(specFor(g, seed, { minutes }));
    const heard = CHANNEL_IDS.filter((c) => !p.channels[c].mute && c !== 'fx');
    const from = fullFrom(p);
    const blocks = p.sections.flatMap((s) => s.cells.kick.map((_, k) => heard.filter((c) => s.cells[c][k])));
    const at = blocks[from / CELL_STEPS] as ChannelId[];
    assert.ok(at.includes('kick') && at.length >= 0.55 * Math.max(...blocks.map((b) => b.length)), `${g} ${minutes} ${seed}`);
    assert.ok(at.length >= 4, `${g} ${minutes} ${seed}: only ${at.join(', ')}`);
    assert.ok((from * 15) / p.bpm <= Math.min(75, minutes * 40), `${g} ${minutes} ${seed} starts at ${(from * 15) / p.bpm} s`);
    for (const c of heard) {
      const first = blocks.findIndex((b) => b.includes(c));
      assert.equal(nextEntry(p.sections, c, 0, -1), first < 0 ? null : first * CELL_STEPS);
    }
  }
});

test('rearranging keeps every pattern and respects a new length', () => {
  const p = composeProject(specFor('peak', 8));
  const sections = rearrange(p, { ...p.spec, minutes: 3 }, 'b');
  assert.ok(Math.abs((songBars(sections) * 240) / p.bpm / 60 - 3) < 0.4);
  const known = new Set(Object.keys(p.patterns));
  for (const s of sections) for (const ch of CHANNEL_IDS) for (const id of s.cells[ch]) assert.ok(id === null || known.has(id));
  assert.ok(arrangeContext(p).present.has('kick'));
});

test('resizing a section keeps its blocks in place', () => {
  const s = composeProject(specFor('dark', 1)).sections[1];
  assert.ok(s);
  const longer = resizeSection(s, s.bars + 8);
  assert.equal(longer.cells.kick.length, cellCount(s.bars + 8));
  assert.deepEqual(longer.cells.kick.slice(0, s.cells.kick.length), s.cells.kick);
  assert.equal(resizeSection(s, 6).cells.kick.length, 2);
});

// ------------------------------------------------------------------- patterns

test('variation and randomise stay musical and repeatable', () => {
  const p = composeProject(specFor('melodic', 9));
  const o = { root: p.root, scale: p.scale, amount: 0.6, seed: 77 };
  for (const ch of CHANNEL_IDS) {
    const source = p.patterns[p.channels[ch].sel] as Pattern;
    const v = varyPattern(source, o);
    assert.deepEqual(v, varyPattern(source, o));
    assert.equal(v.len, source.len);
    const r = randomPattern(ch, 32, o);
    assert.deepEqual(r, randomPattern(ch, 32, o));
    assert.ok(r.length > 0 && r.every((n) => n.t >= 0 && n.t < 32));
    if (isMelodic(ch)) assert.ok([...v.notes, ...r].every((n) => inScale(n.p, p.root, p.scale) || source.notes.some((s) => s.p === n.p)));
  }
});

test('no generated pattern holds the same note twice', () => {
  for (const g of GENRE_IDS) for (let seed = 1; seed <= 6; seed++) for (const x of Object.values(composeProject(specFor(g, seed)).patterns)) {
    assert.equal(new Set(x.notes.map((n) => `${n.t}/${n.p}`)).size, x.notes.length, `${g} ${seed}: ${x.ch} ${x.name}`);
  }
});

test('a variation is never the same as its source', () => {
  const sparse: Partial<Record<ChannelId, Note[]>> = { kick: [note(0)], clap: [note(4), note(12)], pad: [57, 60, 64].map((p) => note(0, { p })), lead: [note(0, { p: 57 })], fx: [note(0)], sub: [note(0, { p: 33 })] };
  const p = composeProject(specFor('minimal', 4));
  const sources = Object.values(p.patterns).filter((x) => x.notes.length);
  for (const [ch, notes] of Object.entries(sparse)) for (const len of [1, 16, 64]) sources.push({ id: 'x', ch: ch as ChannelId, name: 'X', len, notes: notes.filter((n) => n.t < len) });
  for (const source of sources.filter((x) => x.notes.length)) {
    for (let seed = 1; seed <= 40; seed++) {
      const v = varyPattern(source, { root: 9, scale: 'minor', amount: 0.35, seed });
      assert.notDeepEqual(v.notes, source.notes, `${source.ch}, ${source.len} steps, seed ${seed}`);
      assert.ok(v.notes.length > 0 && v.notes.every((n) => n.t >= 0 && n.t < source.len));
      assert.equal(new Set(v.notes.map((n) => `${n.t}/${n.p}`)).size, v.notes.length, 'no note is doubled');
    }
  }
});

test('length, shift and euclid tools', () => {
  const p: Pattern = { id: 'a', ch: 'kick', name: 'A', len: 16, notes: [note(0), note(4), note(8), note(12)] };
  assert.equal(setLength(p, 32).notes.length, 8, 'doubling the length repeats the pattern');
  assert.equal(setLength(p, 32).len, 32);
  assert.equal(setLength(setLength(p, 8), 8).notes.filter((n) => n.t < 8).length, 2);
  assert.deepEqual(shiftNotes(p, 3).notes.map((n) => n.t), [3, 7, 11, 15]);
  assert.deepEqual(shiftNotes(p, -1).notes.map((n) => n.t).sort((a, b) => a - b), [3, 7, 11, 15]);
  assert.equal(euclidNotes('perc', 5, 16, 0).length, 5);
});

// --------------------------------------------------------------------- theory

test('scales, chords and voice leading', () => {
  for (const s of SCALE_IDS) {
    assert.equal(SCALES[s].steps[0], 0);
    for (let d = -7; d < 14; d++) assert.ok(inScale(degreeToMidi(9, s, d, 4), 9, s));
    for (let m = 30; m < 90; m++) assert.ok(inScale(snapToScale(m, 4, s), 4, s) && Math.abs(snapToScale(m, 4, s) - m) <= 3);
  }
  assert.deepEqual(buildChord(9, 'minor', 0).pcs.map((x) => mod(x, 12)), [9, 0, 4], 'A minor is A, C, E');
  const first = voiceLead(buildChord(9, 'minor', 0), null, 48, 72);
  const second = voiceLead(buildChord(9, 'minor', 5), first, 48, 72);
  assert.ok(second.reduce((n, x, i) => n + Math.abs(x - (first[i] as number)), 0) <= 9, 'voices move by small steps');
  assert.equal(parseNote('F#'), 6);
  assert.equal(parseNote('Bb'), 10);
});

test('euclidean rhythms spread their hits evenly', () => {
  for (const [k, n] of [[3, 8], [5, 16], [7, 16], [5, 13]] as const) {
    const on = euclid(k, n).flatMap((x, i) => (x ? [i] : []));
    assert.equal(on.length, k);
    const gaps = on.map((x, i) => mod((on[(i + 1) % k] as number) - x, n) || n);
    assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 1);
  }
});

test('swing can be undone, and never reorders notes', () => {
  for (const s of [0, 0.3, 1].map(swingPoint)) {
    let last = -1;
    for (let t = 0; t < 16; t += 0.25) {
      const w = swingWarp(t, s);
      assert.ok(w > last);
      last = w;
      assert.ok(Math.abs(swingUnwarp(w, s) - t) < 1e-9);
    }
    assert.equal(swingWarp(4, s), 4);
  }
});

test('note chance is fair, repeatable and independent of the channel', () => {
  let n = 0;
  for (let i = 0; i < 4000; i++) if (chancePasses(9, 3, i, 0.3)) n++;
  assert.ok(Math.abs(n / 4000 - 0.3) < 0.03);
  assert.equal(hash01(1, 2, 3), hash01(1, 2, 3));
  assert.notEqual(hash01(1, 2, 3), hash01(1, 3, 3));
  const a = new Rng(5);
  const b = new Rng(5);
  assert.deepEqual(Array.from({ length: 20 }, () => a.next()), Array.from({ length: 20 }, () => b.next()));
});

test('slides hold the note before them, and one-voice parts never overlap', () => {
  const line = [note(0, { d: 0.6 }), note(3, { d: 0.6, s: true }), note(6, { d: 4 }), note(8)];
  assert.ok(heldLength(line, 0, 16, true) > 3);
  assert.equal(heldLength(line, 2, 16, true), 2);
  assert.equal(heldLength(line, 2, 16, false), 4);
});

test('the unrolled song only holds notes of channels that play', () => {
  const p = composeProject(specFor('minimal', 2));
  const all = unrollSong(p);
  assert.ok(all.length > 1000);
  assert.ok(all.every((n, i) => i === 0 || n.time >= (all[i - 1] as { time: number }).time));
  assert.ok(all.every((n) => n.time < songBars(p.sections) * 16));
  assert.ok(CHANNELS.kick.name === 'Kick' && CELL_STEPS === 64);
});
