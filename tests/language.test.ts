/** Reading prompts, requests and model answers. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Project } from '../src/core/types.ts';
import { CHANNEL_IDS } from '../src/core/types.ts';
import { EXAMPLES, understand } from '../src/core/commands.ts';
import { composeProject, specFor } from '../src/core/generate.ts';
import { applyInstructions, checkInstructions, describeOperations, flatInstructionSchema, INSTRUCTION_SCHEMA, transposeProject } from '../src/core/instructions.ts';
import { validate } from '../src/core/json-schema.ts';
import { readPrompt } from '../src/core/prompt.ts';
import { inScale } from '../src/core/theory.ts';
import { extractJson } from '../src/ai/providers.ts';
import { buildSystem, buildUser } from '../src/ai/brief.ts';

const BRIEF = 'Create a dark melodic techno track at 135 BPM with a deep rolling bassline, atmospheric pads, hypnotic acid synths, a powerful kick, and a dramatic breakdown followed by an energetic drop.';
const track = (): Project => composeProject(specFor('melodic', 12, { channels: { acid: { on: true, tags: [] }, pad: { on: true, tags: [] } } }));
const run = (text: string, p = track()) => {
  const u = understand(text, p, 'kick');
  return { ...applyInstructions(p, u.instructions, 's'), before: p, instructions: u.instructions, reply: u.reply };
};

test('the example prompt becomes the track it describes', () => {
  const { spec, understood } = readPrompt(BRIEF, 7);
  assert.equal(spec.genre, 'melodic');
  assert.equal(spec.bpm, 135);
  assert.ok(spec.darkness > 0.6);
  assert.equal(spec.breakdown, 'dramatic');
  for (const ch of ['bass', 'pad', 'acid', 'kick'] as const) assert.equal(spec.channels[ch]?.on, true, ch);
  assert.ok(spec.channels.bass?.tags.includes('rolling'));
  assert.ok(understood.length >= 5);
  const p = composeProject(spec);
  assert.equal(p.bpm, 135);
  const types = p.sections.map((s) => s.type);
  assert.ok(types.indexOf('breakdown') < Math.max(types.lastIndexOf('drop'), types.lastIndexOf('peak')));
});

test('prompts: numbers, keys, styles and exclusions', () => {
  const a = readPrompt('hard industrial techno, 150bpm, 8 minutes, in G# phrygian, no pads, distorted kick', 1).spec;
  assert.deepEqual([a.bpm, a.minutes, a.root, a.scale], [150, 8, 8, 'phrygian']);
  assert.equal(a.channels.pad?.on, false);
  assert.ok(a.channels.kick?.tags.includes('distorted'));
  assert.equal(readPrompt('psytrance at 145', 1).spec.genre, 'psy');
  assert.equal(readPrompt('melodic techno with hopeful chords', 1).spec.chords, 'hopeful');
  assert.equal(readPrompt('dark techno on one chord', 1).spec.chords, 'drone');
  assert.equal(readPrompt('groovy tech house with congas', 1).spec.genre, 'house');
  assert.equal(readPrompt('minimal, hypnotic, 5 min', 1).spec.minutes, 5);
  assert.equal(readPrompt('', 1).spec.genre, readPrompt('', 1).spec.genre);
});

test('every suggestion in the interface is understood and changes the track', () => {
  for (const e of EXAMPLES) {
    const r = run(e);
    assert.ok(r.instructions.length > 0, `"${e}" was not understood`);
    assert.ok(r.changes.length > 0, `"${e}" changed nothing`);
    assert.notDeepEqual({ ...r.project, updatedAt: 0 }, { ...r.before, updatedAt: 0 });
  }
});

test('the requests from the brief do what they say', () => {
  const darker = run('Make the bassline darker');
  assert.ok((darker.project.channels.bass.params.cut as number) < (darker.before.channels.bass.params.cut as number));

  const melody = run('Generate a more hypnotic melody');
  assert.notDeepEqual(melody.project.channels.lead.slots.map((id) => melody.project.patterns[id]?.notes), melody.before.channels.lead.slots.map((id) => melody.before.patterns[id]?.notes));

  const acid = run('Add an acid sequence', composeProject(specFor('dark', 3, { channels: { acid: { on: false, tags: [] } } })));
  assert.equal(acid.before.channels.acid.mute, true);
  assert.equal(acid.project.channels.acid.mute, false);

  const five = run('Generate five variations of this pattern');
  assert.equal(five.project.channels.kick.slots.length, five.before.channels.kick.slots.length + 5);

  const calm = run('Make the breakdown more atmospheric');
  const wet = (p: Project): number => (p.channels.pad.params.rev as number) + p.sections.filter((s) => s.type === 'breakdown').flatMap((s) => Object.entries(s.auto).filter(([k]) => k.endsWith('.rev')).flatMap(([, pts]) => pts.map((x) => x.y))).reduce((a, b) => a + b, 0) + p.sections.filter((s) => s.type === 'breakdown').flatMap((s) => CHANNEL_IDS.flatMap((c) => s.cells[c])).filter(Boolean).length * 0.01;
  assert.notEqual(wet(calm.project), wet(calm.before));

  for (const q of ['Increase the energy before the drop', 'Create a smoother transition']) assert.ok(run(q).changes.length > 0, q);
});

test('plain requests about tempo, key, mute and length', () => {
  assert.equal(run('set the tempo to 140').project.bpm, 140);
  assert.equal(run('mute the clap').project.channels.clap.mute, true);
  const moved = run('change the key to D minor').project;
  assert.deepEqual([moved.root, moved.scale], [2, 'minor']);
  for (const id of moved.channels.lead.slots) assert.ok(moved.patterns[id]?.notes.every((n) => inScale(n.p, 2, 'minor')));
  assert.ok(understand('what is the meaning of life', track(), 'kick').reply.length > 10);
});

test('model answers must fit the schema', () => {
  const good = checkInstructions({ reply: 'Darker now.', instructions: [{ op: 'set_param', channel: 'bass', param: 'cut', change: -0.2 }, { op: 'set_tempo', bpm: 140 }] });
  assert.equal(good.problems.length, 0);
  assert.equal(good.instructions.length, 2);
  for (const bad of [
    { instructions: [{ op: 'format_disk' }] }, { instructions: [{ op: 'set_tempo', bpm: 'fast' }] }, { instructions: [{ op: 'set_tempo', bpm: 9000 }] },
    { instructions: [{ op: 'set_param', channel: 'tuba', param: 'cut', value: 1 }] }, 'nonsense', null, { instructions: 'none' },
  ]) {
    const r = checkInstructions(bad);
    assert.equal(r.instructions.length, 0, JSON.stringify(bad));
    assert.ok(r.problems.length > 0);
    assert.ok(r.problems.every((x) => x.length < 400));
  }
  // One bad instruction does not spoil the others.
  const mixed = checkInstructions({ instructions: [{ op: 'set_tempo', bpm: 128 }, { op: 'nope' }] });
  assert.deepEqual([mixed.instructions.length, mixed.problems.length], [1, 1]);
  assert.deepEqual(validate(INSTRUCTION_SCHEMA, { reply: '', instructions: [] }), []);
});

test('JSON is found inside whatever a model wraps around it', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('Sure! ```json\n{"a":{"b":[1,2]}}\n``` Enjoy.'), { a: { b: [1, 2] } });
  assert.throws(() => extractJson('no json here'));
});

test('the brief for a model names every operation and stays small', () => {
  const system = buildSystem();
  assert.ok(describeOperations().split('\n').length >= 10);
  assert.ok(system.includes('set_param'));
  assert.ok(system.length + buildUser(track(), 'make it darker', 'bass').length < 14000);
  assert.ok(JSON.stringify(flatInstructionSchema()).length < 8000);
});

test('transposing keeps the shape of a melody', () => {
  const p = track();
  const q = transposeProject(p, (p.root + 5) % 12, p.scale);
  const id = p.channels.lead.slots[0] as string;
  const steps = (x: Project): number[] => (x.patterns[id]?.notes ?? []).map((n, i, all) => n.p - (all[0]?.p ?? 0) + i * 0);
  assert.deepEqual(steps(q), steps(p));
  assert.equal(q.channels.kick.slots.length, p.channels.kick.slots.length);
});
