/** Describes a project to a language model, briefly enough for a small local one. */
import { CHANNEL_IDS, CHANNELS, isMelodic } from '../core/types.ts';
import type { ChannelId, Project } from '../core/types.ts';
import { formatParam, getParam, MASTER_PARAMS, paramsFor } from '../core/params.ts';
import { keyName, noteName, SCALES } from '../core/theory.ts';
import { GENRES } from '../core/genres.ts';
import { describeOperations } from '../core/instructions.ts';

const KNOBS = ['vol', 'cut', 'res', 'env', 'drive', 'dist', 'rev', 'dly', 'duck', 'dec'];

export function buildSystem(): string {
  return [
    'You are the assistant in a techno studio. Change the current track by answering with JSON only, in this shape:',
    '{"reply": "one short sentence", "instructions": [{"op": "...", ...}]}',
    '',
    'Operations:',
    describeOperations(),
    '',
    `Channels: ${CHANNEL_IDS.map((c) => `${c} (${CHANNELS[c].name.toLowerCase()})`).join(', ')}.`,
    `Knobs on every channel: ${paramsFor('kick').filter((p) => !['punch', 'sweep', 'click'].includes(p.id)).map((p) => p.id).join(', ')}. Synths also have ${['wave', 'uni', 'det', 'sub', 'fm', 'env', 'fdec', 'glide'].join(', ')}. The kick has punch, sweep, click. Acid has acc.`,
    `Master knobs: ${MASTER_PARAMS.map((p) => p.id).join(', ')}.`,
    `Scales: ${Object.keys(SCALES).join(', ')}. Sections: intro, groove, build, breakdown, drop, peak, outro.`,
    '',
    'Rules:',
    '- "change" and the "from"/"to" of automate are knob travel: 0.1 is subtle, 0.3 is strong. Prefer change over value.',
    '- Use as few instructions as the request needs, rarely more than six. Touch only what was asked for.',
    '- Darker means lower cutoff (cut). Hypnotic means fewer notes that repeat, with more delay (dly).',
    '- write_notes: step counts sixteenths from 0, pitch is MIDI (acid and bass 28 to 52, lead and arp 52 to 80), notes must fit the key.',
    '- If the request is not about the music, return an empty list and say so in reply.',
  ].join('\n');
}

export function buildUser(project: Project, request: string, selected: ChannelId): string {
  const p = project;
  const channels = CHANNEL_IDS.map((ch) => {
    const c = p.channels[ch];
    const knobs = KNOBS.filter((id) => c.params[id] !== undefined && paramsFor(ch).some((x) => x.id === id)).map((id) => `${id} ${formatParam(getParam(id), c.params[id] as number)}`).join(', ');
    return `- ${ch}${c.mute ? ' (off)' : ''}: ${c.sample ? 'sample' : c.preset}; ${knobs}`;
  }).join('\n');
  const pattern = p.patterns[p.channels[selected].sel];
  const notes = pattern?.notes.filter((n) => n.t < 32).slice(0, 48).map((n) => `${n.t}${isMelodic(selected) ? `:${noteName(n.p)}` : ''}${n.a ? '!' : ''}${n.s ? '~' : ''}`).join(' ');
  return [
    `Track: ${GENRES[p.genre].name}, ${p.bpm} BPM, ${keyName(p.root, p.scale)}, swing ${Math.round(p.swing * 100)}%.`,
    `Song: ${p.sections.map((s) => `${s.type} ${s.bars}`).join(', ')} (bars).`,
    'Channels:', channels,
    `Selected: ${selected}, pattern "${pattern?.name}", ${pattern?.len} steps: ${notes || 'empty'}`,
    '',
    `Request: ${request}`,
  ].join('\n');
}
