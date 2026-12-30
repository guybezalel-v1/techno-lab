/**
 * Musical instructions: the one language that the built-in assistant and any AI model use to change a track.
 * Every instruction is checked against the schema before it touches a project.
 */
import { CHANNEL_IDS, CHANNELS, cellCount, GENRE_IDS, MAX_STEPS, SCALE_IDS, SECTION_TYPES, slotLetter } from './types.ts';
import type { Channel, ChannelId, GenreId, Note, Pattern, Project, ScaleId, Section, SectionType } from './types.ts';
import { validate } from './json-schema.ts';
import type { Schema } from './json-schema.ts';
import { clampParam, formatParam, fromNorm, getMasterParam, getParam, hasMasterParam, hasParam, MASTER_IDS, PARAM_IDS, paramsFor, toNorm } from './params.ts';
import { keyName, mod, NOTE_NAMES, parseNote, snapToScale } from './theory.ts';
import { newId, Rng } from './rng.ts';
import { arrangeContext, composeProject, newTake, rearrange, rewriteChannel, specFor } from './generate.ts';
import { SECTION_NAMES, writeSection } from './arrange.ts';
import { FX_SLOTS } from './patterns.ts';
import { varyPattern } from './variation.ts';

const channel: Schema = { type: 'string', enum: CHANNEL_IDS, description: 'Which channel' };
const section: Schema = { type: 'string', enum: SECTION_TYPES, description: 'Which kind of section' };
const sections: Schema = { type: 'array', items: section, minItems: 1, maxItems: 7 };
const words: Schema = { type: 'array', items: { type: 'string', maxLength: 24 }, maxItems: 8, description: 'Descriptive words such as dark, hypnotic, rolling' };
const change: Schema = { type: 'number', minimum: -1, maximum: 1, description: 'Change in knob travel: 0.1 is a small nudge, 0.3 is a lot' };
const value: Schema = { type: 'number', description: 'Exact value in the unit of the parameter' };
const dial: Schema = { type: 'number', minimum: 0, maximum: 1 };

const op = (name: string, description: string, properties: Record<string, Schema>, required: string[]): Schema => ({
  type: 'object', description, additionalProperties: false,
  properties: { op: { type: 'string', const: name }, ...properties }, required: ['op', ...required],
});

const OPS: readonly Schema[] = [
  op('set_tempo', 'Change the tempo', { bpm: { type: 'number', minimum: 60, maximum: 200 } }, ['bpm']),
  op('set_key', 'Change the key and move every melodic part with it', { root: { type: 'string', enum: NOTE_NAMES }, scale: { type: 'string', enum: SCALE_IDS } }, []),
  op('set_swing', 'Swing, 0 straight to 1 hard shuffle', { amount: dial }, ['amount']),
  op('set_param', 'Turn a knob on a channel. Give either value or change', { channel, param: { type: 'string', enum: PARAM_IDS }, value, change }, ['channel', 'param']),
  op('set_master', 'Turn a knob on the master, reverb or delay. Give either value or change', { param: { type: 'string', enum: MASTER_IDS }, value, change }, ['param']),
  op('mute', 'Switch a channel off or on', { channel, muted: { type: 'boolean' } }, ['channel', 'muted']),
  op('rewrite', 'Write new patterns for a channel', { channel, character: words, keep_sound: { type: 'boolean' } }, ['channel']),
  op('variations', 'Add variations of the selected pattern as new slots', { channel, count: { type: 'integer', minimum: 1, maximum: 16 } }, ['channel', 'count']),
  op('write_notes', 'Write a pattern note by note into a new slot', {
    channel, name: { type: 'string', maxLength: 40 }, length: { type: 'integer', minimum: 1, maximum: MAX_STEPS },
    notes: {
      type: 'array', maxItems: 256,
      items: {
        type: 'object', additionalProperties: false, required: ['step', 'pitch'],
        properties: {
          step: { type: 'number', minimum: 0, maximum: MAX_STEPS }, length: { type: 'number', minimum: 0.1, maximum: 128 }, pitch: { type: 'integer', minimum: 0, maximum: 127 },
          velocity: dial, slide: { type: 'boolean' }, accent: { type: 'boolean' },
        },
      },
    },
  }, ['channel', 'length', 'notes']),
  op('feature', 'Bring a channel into some sections, or take it out of them', { channel, sections, on: { type: 'boolean' } }, ['channel', 'sections', 'on']),
  op('automate', 'Sweep a knob across every section of one kind. from and to are offsets from the knob position', { channel, param: { type: 'string', enum: PARAM_IDS }, section, from: change, to: change }, ['channel', 'param', 'section', 'from', 'to']),
  op('transition', 'Change how the music moves into a section', { into: section, style: { type: 'string', enum: ['smooth', 'dramatic', 'fill', 'cut'] } }, ['into', 'style']),
  op('feel', 'Shift the feel of the whole track or of one kind of section', { section, energy: change, darkness: change, atmosphere: change, complexity: change }, []),
  op('add_section', 'Insert a section', { type: section, bars: { type: 'integer', minimum: 1, maximum: 128 }, after: section }, ['type', 'bars']),
  op('remove_section', 'Remove the last section of this kind', { type: section }, ['type']),
  op('resize_section', 'Set the length of every section of this kind', { type: section, bars: { type: 'integer', minimum: 1, maximum: 128 } }, ['type', 'bars']),
  op('new_track', 'Compose a new track', {
    genre: { type: 'string', enum: GENRE_IDS }, bpm: { type: 'number', minimum: 60, maximum: 200 }, root: { type: 'string', enum: NOTE_NAMES }, scale: { type: 'string', enum: SCALE_IDS },
    minutes: { type: 'number', minimum: 1, maximum: 120 }, energy: dial, darkness: dial, atmosphere: dial, complexity: dial,
    breakdown: { type: 'string', enum: ['none', 'short', 'normal', 'dramatic'] }, drops: { type: 'integer', minimum: 1, maximum: 20 },
  }, ['genre']),
];

export const INSTRUCTION_SCHEMA: Schema = {
  type: 'object', additionalProperties: false, required: ['instructions'],
  properties: {
    reply: { type: 'string', maxLength: 400, description: 'One short sentence for the musician' },
    instructions: { type: 'array', maxItems: 40, items: { oneOf: OPS } },
  },
};

/**
 * The same schema with every operation merged into one object. Small local models follow this more reliably
 * than a long list of alternatives. The strict schema above still checks the answer.
 */
export function flatInstructionSchema(): Schema {
  const properties: Record<string, Schema> = {};
  for (const o of OPS) for (const [k, s] of Object.entries(o.properties as Record<string, Schema>)) if (k !== 'op') properties[k] ??= s;
  return {
    type: 'object', required: ['reply', 'instructions'],
    properties: {
      reply: { type: 'string' },
      instructions: {
        type: 'array', maxItems: 12,
        items: { type: 'object', required: ['op'], properties: { op: { type: 'string', enum: OPS.map((o) => (o.properties as Record<string, Schema>).op?.const as string) }, ...properties } },
      },
    },
  };
}

/** One line per operation, for model prompts and the docs. */
export const describeOperations = (): string => OPS.map((o) => {
  const props = o.properties as Record<string, Schema>;
  const need = o.required ?? [];
  const args = Object.keys(props).filter((k) => k !== 'op').map((k) => (need.includes(k) ? k : `${k}?`));
  return `${props.op?.const}(${args.join(', ')}): ${o.description}`;
}).join('\n');

export type Instruction =
  | { op: 'set_tempo'; bpm: number }
  | { op: 'set_key'; root?: string; scale?: ScaleId }
  | { op: 'set_swing'; amount: number }
  | { op: 'set_param'; channel: ChannelId; param: string; value?: number; change?: number }
  | { op: 'set_master'; param: string; value?: number; change?: number }
  | { op: 'mute'; channel: ChannelId; muted: boolean }
  | { op: 'rewrite'; channel: ChannelId; character?: string[]; keep_sound?: boolean }
  | { op: 'variations'; channel: ChannelId; count: number }
  | { op: 'write_notes'; channel: ChannelId; name?: string; length: number; notes: { step: number; length?: number; pitch: number; velocity?: number; slide?: boolean; accent?: boolean }[] }
  | { op: 'feature'; channel: ChannelId; sections: SectionType[]; on: boolean }
  | { op: 'automate'; channel: ChannelId; param: string; section: SectionType; from: number; to: number }
  | { op: 'transition'; into: SectionType; style: 'smooth' | 'dramatic' | 'fill' | 'cut' }
  | { op: 'feel'; section?: SectionType; energy?: number; darkness?: number; atmosphere?: number; complexity?: number }
  | { op: 'add_section'; type: SectionType; bars: number; after?: SectionType }
  | { op: 'remove_section'; type: SectionType }
  | { op: 'resize_section'; type: SectionType; bars: number }
  | { op: 'new_track'; genre: GenreId; bpm?: number; root?: string; scale?: ScaleId; minutes?: number; energy?: number; darkness?: number; atmosphere?: number; complexity?: number; breakdown?: 'none' | 'short' | 'normal' | 'dramatic'; drops?: number };

export interface CheckedInstructions {
  reply: string;
  instructions: Instruction[];
  /** What was wrong with instructions that had to be left out. */
  problems: string[];
}

/** Validate an answer from a model. Good instructions are kept even if others are broken. */
export function checkInstructions(data: unknown): CheckedInstructions {
  const problems: string[] = [];
  let d = data;
  if (Array.isArray(d)) d = { instructions: d };
  if (typeof d !== 'object' || d === null) return { reply: '', instructions: [], problems: ['The answer was not a JSON object'] };
  const raw = d as { reply?: unknown; instructions?: unknown };
  if (!Array.isArray(raw.instructions)) return { reply: typeof raw.reply === 'string' ? raw.reply.slice(0, 400) : '', instructions: [], problems: ['The answer had no list of instructions'] };
  const good: Instruction[] = [];
  const item = (INSTRUCTION_SCHEMA.properties?.instructions as Schema).items as Schema;
  raw.instructions.slice(0, 40).forEach((x, i) => {
    // Models like to send null for things they mean to leave out.
    const clean = typeof x === 'object' && x !== null ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null)) : x;
    const errors = validate(item, clean, `instructions[${i}]`);
    const extra = errors.filter((e) => e.endsWith('is not allowed'));
    if (errors.length > extra.length) {
      problems.push(errors.find((e) => !e.endsWith('is not allowed')) as string);
      return;
    }
    const allowed = (item.oneOf as readonly Schema[]).find((s) => s.properties?.op?.const === (clean as { op: string }).op)?.properties ?? {};
    good.push(Object.fromEntries(Object.entries(clean as object).filter(([k]) => k in allowed)) as unknown as Instruction);
  });
  return { reply: typeof raw.reply === 'string' ? raw.reply.slice(0, 400) : '', instructions: good, problems };
}

export interface Applied {
  project: Project;
  /** Plain-language list of what changed. */
  changes: string[];
}

const name = (ch: ChannelId): string => CHANNELS[ch].name;

export function applyInstructions(project: Project, list: readonly Instruction[], salt = String(project.updatedAt)): Applied {
  let p = project;
  const changes: string[] = [];
  list.forEach((ins, i) => {
    const r = applyOne(p, ins, `${salt}/${i}`);
    p = r.project;
    if (r.change) changes.push(r.change);
  });
  return { project: p, changes };
}

const patchChannel = (p: Project, ch: ChannelId, patch: Partial<Channel>): Project => ({ ...p, channels: { ...p.channels, [ch]: { ...p.channels[ch], ...patch } } });
const mapSections = (p: Project, type: SectionType | null, fn: (s: Section, i: number) => Section): Project => ({
  ...p, sections: p.sections.map((s, i) => (type === null || s.type === type ? fn(s, i) : s)),
});

export function transposeProject(p: Project, root: number, scale: ScaleId): Project {
  const up = mod(root - p.root, 12);
  const shift = up > 6 ? up - 12 : up;
  if (!shift && scale === p.scale) return { ...p, root, scale };
  const patterns: Record<string, Pattern> = {};
  for (const [id, x] of Object.entries(p.patterns)) {
    const kind = CHANNELS[x.ch].kind;
    patterns[id] = kind === 'mono' || kind === 'poly'
      ? { ...x, notes: x.notes.map((n) => ({ ...n, p: scale === p.scale ? n.p + shift : snapToScale(n.p + shift, root, scale) })) }
      : x;
  }
  let next: Project = { ...p, root, scale, patterns, spec: { ...p.spec, root, scale } };
  const tune = p.channels.kick.params.tune ?? 0;
  const moved = tune + shift;
  next = patchChannel(next, 'kick', { params: { ...next.channels.kick.params, tune: moved > 5 ? moved - 12 : moved < -7 ? moved + 12 : moved } });
  return next;
}

/** Make sure a channel can be heard and has something to play in the given sections. */
function bringIn(p: Project, ch: ChannelId, types: readonly SectionType[]): Project {
  const c = p.channels[ch];
  const [main, answer] = [c.slots[0] ?? null, c.slots[1] ?? c.slots[0] ?? null];
  let next = c.mute ? patchChannel(p, ch, { mute: false }) : p;
  next = {
    ...next,
    sections: next.sections.map((s) => {
      if (!types.includes(s.type)) return s;
      const old = s.cells[ch];
      if (old.every(Boolean)) return s;
      return { ...s, cells: { ...s.cells, [ch]: old.map((id, k) => id ?? (ch === 'fx' ? null : k % 2 ? answer : main)) } };
    }),
  };
  return next;
}

const pct = (x: number): string => `${Math.round(Math.abs(x) * 100)}%`;

function applyOne(p: Project, ins: Instruction, salt: string): { project: Project; change: string | null } {
  switch (ins.op) {
    case 'set_tempo': {
      const bpm = Math.round(ins.bpm * 10) / 10;
      return { project: { ...p, bpm, spec: { ...p.spec, bpm } }, change: `Tempo is now ${bpm} BPM` };
    }
    case 'set_key': {
      const root = ins.root ? (parseNote(ins.root) ?? p.root) : p.root;
      const scale = ins.scale ?? p.scale;
      return { project: transposeProject(p, root, scale), change: `Key is now ${keyName(root, scale)}` };
    }
    case 'set_swing':
      return { project: { ...p, swing: ins.amount, spec: { ...p.spec, swing: ins.amount } }, change: `Swing at ${pct(ins.amount)}` };
    case 'set_param': {
      if (!hasParam(ins.param) || !paramsFor(ins.channel).some((x) => x.id === ins.param)) return { project: p, change: null };
      const spec = getParam(ins.param);
      const c = p.channels[ins.channel];
      const old = c.params[ins.param] ?? spec.def;
      const next = ins.value !== undefined ? clampParam(spec, ins.value) : clampParam(spec, fromNorm(spec, toNorm(spec, old) + (ins.change ?? 0)));
      if (next === old) return { project: p, change: null };
      return {
        project: patchChannel(p, ins.channel, { params: { ...c.params, [ins.param]: next } }),
        change: `${name(ins.channel)}: ${spec.label.toLowerCase()} ${formatParam(spec, old)} to ${formatParam(spec, next)}`,
      };
    }
    case 'set_master': {
      if (!hasMasterParam(ins.param)) return { project: p, change: null };
      const spec = getMasterParam(ins.param);
      const old = p.master[ins.param] ?? spec.def;
      const next = ins.value !== undefined ? clampParam(spec, ins.value) : clampParam(spec, fromNorm(spec, toNorm(spec, old) + (ins.change ?? 0)));
      if (next === old) return { project: p, change: null };
      return { project: { ...p, master: { ...p.master, [ins.param]: next } }, change: `Master: ${spec.label.toLowerCase()} ${formatParam(spec, old)} to ${formatParam(spec, next)}` };
    }
    case 'mute': {
      if (p.channels[ins.channel].mute === ins.muted) return { project: p, change: null };
      return { project: patchChannel(p, ins.channel, { mute: ins.muted, solo: false }), change: `${name(ins.channel)} ${ins.muted ? 'switched off' : 'switched on'}` };
    }
    case 'rewrite': {
      if (ins.channel === 'fx') return { project: p, change: null };
      const project = newTake(p, ins.channel, { salt, ...(ins.character?.length ? { tags: ins.character } : {}), ...(ins.keep_sound ? { keepSound: true } : {}) });
      const sound = project.channels[ins.channel].preset;
      return { project, change: `${name(ins.channel)}: new ${ins.character?.length ? `${ins.character.join(', ')} ` : ''}patterns${sound === p.channels[ins.channel].preset ? '' : `, sound is now ${sound}`}` };
    }
    case 'variations': {
      const c = p.channels[ins.channel];
      const source = p.patterns[c.sel];
      if (!source) return { project: p, change: null };
      const patterns = { ...p.patterns };
      const slots = c.slots.slice();
      for (let k = 0; k < ins.count; k++) {
        const id = newId('p');
        patterns[id] = { ...varyPattern(source, { root: p.root, scale: p.scale, amount: 0.2 + 0.1 * k, seed: new Rng(p.seed).fork(`${salt}v${k}`).seed }), id, name: `${source.name} v${k + 2}` };
        slots.push(id);
      }
      const first = slotLetter(c.slots.length);
      const last = slotLetter(slots.length - 1);
      return {
        project: { ...patchChannel(p, ins.channel, { slots, sel: slots[c.slots.length] as string }), patterns },
        change: `${name(ins.channel)}: ${ins.count} variation${ins.count === 1 ? '' : 's'} of ${source.name} in slot${ins.count === 1 ? ` ${first}` : `s ${first} to ${last}`}`,
      };
    }
    case 'write_notes': {
      const melodic = CHANNELS[ins.channel].kind === 'mono' || CHANNELS[ins.channel].kind === 'poly';
      const notes: Note[] = ins.notes.filter((n) => n.step < ins.length).map((n) => ({
        t: n.step, d: n.length ?? 1, p: melodic ? snapToScale(n.pitch, p.root, p.scale) : n.pitch, v: n.velocity ?? 0.8, c: 1, ...(n.slide ? { s: true } : {}), ...(n.accent ? { a: true } : {}),
      }));
      if (!notes.length) return { project: p, change: null };
      const id = newId('p');
      const c = p.channels[ins.channel];
      const slots = [...c.slots, id];
      return {
        project: { ...patchChannel(p, ins.channel, { slots, sel: id, mute: false }), patterns: { ...p.patterns, [id]: { id, ch: ins.channel, name: ins.name ?? 'Written', len: ins.length, notes } } },
        change: `${name(ins.channel)}: new pattern in slot ${slotLetter(slots.length - 1)}`,
      };
    }
    case 'feature': {
      const where = ins.sections.map((s) => SECTION_NAMES[s].toLowerCase()).join(', ');
      if (ins.on) return { project: bringIn(p, ins.channel, ins.sections), change: `${name(ins.channel)} plays in: ${where}` };
      const project = { ...p, sections: p.sections.map((s) => (ins.sections.includes(s.type) ? { ...s, cells: { ...s.cells, [ins.channel]: s.cells[ins.channel].map(() => null) } } : s)) };
      return { project, change: `${name(ins.channel)} rests in: ${where}` };
    }
    case 'automate': {
      if (!paramsFor(ins.channel).some((x) => x.id === ins.param) || !p.sections.some((s) => s.type === ins.section)) return { project: p, change: null };
      const key = `${ins.channel}.${ins.param}`;
      return {
        project: mapSections(p, ins.section, (s) => ({ ...s, auto: { ...s.auto, [key]: [{ x: 0, y: ins.from }, { x: 1, y: ins.to }] } })),
        change: `${name(ins.channel)}: ${getParam(ins.param).label.toLowerCase()} sweeps through the ${SECTION_NAMES[ins.section].toLowerCase()}`,
      };
    }
    case 'transition':
      return { project: applyTransition(p, ins.into, ins.style), change: `${cap(ins.style)} transition into the ${SECTION_NAMES[ins.into].toLowerCase()}` };
    case 'feel':
      return applyFeel(p, ins);
    case 'add_section': {
      let at = ins.after ? p.sections.map((s) => s.type).lastIndexOf(ins.after) : -1;
      if (at < 0) at = p.sections.findIndex((s) => s.type === 'outro') - 1;
      if (at < -1 || p.sections.length === 0) at = p.sections.length - 1;
      const ctx = arrangeContext(p, p.spec, salt);
      const nth = p.sections.filter((s) => s.type === ins.type).length;
      const body = writeSection(ins.type, ins.bars, ctx, { nth, previous: p.sections[at]?.type ?? null, next: p.sections[at + 1]?.type ?? null });
      const s: Section = { id: newId('s'), type: ins.type, name: nth ? `${SECTION_NAMES[ins.type]} ${nth + 1}` : SECTION_NAMES[ins.type], bars: ins.bars, ...body };
      return { project: { ...p, sections: [...p.sections.slice(0, at + 1), s, ...p.sections.slice(at + 1)] }, change: `Added a ${SECTION_NAMES[ins.type].toLowerCase()} of ${ins.bars} bars` };
    }
    case 'remove_section': {
      const at = p.sections.map((s) => s.type).lastIndexOf(ins.type);
      if (at < 0 || p.sections.length < 2) return { project: p, change: null };
      return { project: { ...p, sections: p.sections.filter((_, i) => i !== at) }, change: `Removed ${(p.sections[at] as Section).name}` };
    }
    case 'resize_section': {
      if (!p.sections.some((s) => s.type === ins.type)) return { project: p, change: null };
      const ctx = arrangeContext(p, p.spec, salt);
      let nth = 0;
      const project = mapSections(p, ins.type, (s, i) => ({
        ...s, bars: ins.bars, ...writeSection(ins.type, ins.bars, ctx, { nth: nth++, previous: p.sections[i - 1]?.type ?? null, next: p.sections[i + 1]?.type ?? null }),
      }));
      return { project, change: `${SECTION_NAMES[ins.type]} is now ${ins.bars} bars` };
    }
    case 'new_track': {
      const { op: _op, genre, root, ...rest } = ins;
      void _op;
      const r = root ? parseNote(root) : null;
      const wish = Object.fromEntries(Object.entries({ ...rest, ...(r !== null ? { root: r } : {}) }).filter(([, v]) => v !== undefined));
      const made = composeProject(specFor(genre, new Rng(p.seed).fork(salt).seed % 1000000, wish), { now: p.updatedAt });
      return { project: { ...made, id: p.id, createdAt: p.createdAt }, change: `New track: ${made.name}` };
    }
  }
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Rework the last block before a section. */
function applyTransition(p: Project, into: SectionType, style: 'smooth' | 'dramatic' | 'fill' | 'cut'): Project {
  const fx = (slot: (typeof FX_SLOTS)[number]): string | null => p.channels.fx.slots[FX_SLOTS.indexOf(slot)] ?? null;
  const fill = (ch: ChannelId): string | null => p.channels[ch].slots[5] ?? null;
  return {
    ...p,
    sections: p.sections.map((s, i) => {
      const next = p.sections[i + 1];
      const isEntry = s.type === into;
      const isBefore = next?.type === into;
      if (!isEntry && !isBefore) return s;
      const cells = { ...s.cells };
      const auto = { ...s.auto };
      const n = cellCount(s.bars);
      const put = (ch: ChannelId, at: number, id: string | null): void => {
        cells[ch] = cells[ch].map((x, k) => (k === at ? id : x));
      };
      if (isBefore) {
        const last = n - 1;
        if (style === 'smooth') {
          for (const ch of ['kick', 'clap', 'perc', 'chh', 'snare'] as const) if (cells[ch][last] && cells[ch][last] === fill(ch)) put(ch, last, p.channels[ch].slots[0] ?? null);
          put('fx', last, fx('reverse'));
          for (const ch of ['pad', 'lead', 'arp', 'acid'] as const) if (cells[ch].some(Boolean)) auto[`${ch}.rev`] = [{ x: 0, y: 0 }, { x: 0.6, y: 0.08 }, { x: 1, y: 0.28 }];
          for (const ch of ['chh', 'ohh', 'clap'] as const) if (cells[ch].some(Boolean)) auto[`${ch}.vol`] = [{ x: 0.5, y: 0 }, { x: 1, y: -0.16 }];
          auto['master.gain'] = [{ x: 0, y: auto['master.gain']?.[0]?.y ?? 0 }, { x: 1, y: -0.05 }];
        } else if (style === 'dramatic') {
          if (n > 1) put('fx', last - 1, fx('riser8'));
          put('fx', last, n > 1 ? null : fx('riser'));
          for (const ch of ['kick', 'clap', 'snare', 'perc', 'chh'] as const) put(ch, last, fill(ch));
          for (const ch of ['rumble', 'bass', 'sub'] as const) put(ch, last, null);
          auto['kick.hp'] = [{ x: 0.5, y: 0 }, { x: 1, y: 0.45 }];
          auto['master.gain'] = [{ x: 0, y: -0.03 }, { x: 1, y: -0.16 }];
        } else if (style === 'fill') {
          for (const ch of ['kick', 'clap', 'snare', 'perc'] as const) if (cells[ch][last] || ch === 'snare') put(ch, last, fill(ch));
        } else {
          for (const ch of CHANNEL_IDS) if (ch !== 'fx') put(ch, last, cells[ch][last] ? (p.channels[ch].slots[0] ?? null) : null);
          put('fx', last, null);
          for (const key of Object.keys(auto)) if (/\.(rev|hp)$/.test(key) || key === 'master.gain') delete auto[key];
        }
      }
      if (isEntry) {
        if (style === 'dramatic') put('fx', 0, fx('impact'));
        else if (style === 'smooth') {
          put('fx', 0, null);
          auto['master.gain'] = [{ x: 0, y: -0.05 }, { x: 0.12, y: 0 }, { x: 1, y: auto['master.gain']?.at(-1)?.y ?? 0 }];
        }
      }
      return { ...s, cells, auto };
    }),
  };
}

const lean = (p: Project, ch: ChannelId, id: string, travel: number): Project => applyOne(p, { op: 'set_param', channel: ch, param: id, change: travel }, '').project;

function applyFeel(p: Project, ins: Extract<Instruction, { op: 'feel' }>): { project: Project; change: string | null } {
  const { energy = 0, darkness = 0, atmosphere = 0, complexity = 0 } = ins;
  if (!energy && !darkness && !atmosphere && !complexity) return { project: p, change: null };
  const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
  const spec = {
    ...p.spec, energy: clamp01(p.spec.energy + energy), darkness: clamp01(p.spec.darkness + darkness), atmosphere: clamp01(p.spec.atmosphere + atmosphere), complexity: clamp01(p.spec.complexity + complexity),
  };
  const said = [
    energy && (energy > 0 ? 'more energy' : 'less energy'), darkness && (darkness > 0 ? 'darker' : 'brighter'),
    atmosphere && (atmosphere > 0 ? 'more atmosphere' : 'drier'), complexity && (complexity > 0 ? 'busier' : 'simpler'),
  ].filter(Boolean).join(', ');
  const parts: readonly ChannelId[] = ['pad', 'lead', 'arp', 'acid'];

  if (!ins.section) {
    let next: Project = { ...p, spec };
    for (const ch of ['bass', 'acid', 'lead', 'arp', 'pad'] as const) next = lean(next, ch, 'cut', -darkness * 0.25);
    if (darkness) next = applyOne(next, { op: 'set_master', param: 'high', change: -darkness * 0.15 }, '').project;
    for (const ch of [...parts, 'clap', 'perc'] as const) next = lean(next, ch, 'rev', atmosphere * 0.35);
    if (energy) {
      next = applyOne(next, { op: 'set_master', param: 'limit', change: energy * 0.2 }, '').project;
      for (const ch of ['chh', 'ohh', 'ride'] as const) next = lean(next, ch, 'vol', energy * 0.12);
      next = { ...next, sections: rearrange(next, spec, `feel${energy}`).map((s, i) => ({ ...s, bars: p.sections[i]?.type === s.type ? (p.sections[i] as Section).bars : s.bars })).map((s) => fitCells(s)) };
    }
    if (complexity) for (const ch of ['chh', 'perc', 'acid', 'arp'] as const) next = rewriteChannel(next, ch, { salt: `feel${complexity}`, keepSound: true, spec });
    return { project: next, change: `Whole track: ${said}` };
  }

  const type = ins.section;
  if (!p.sections.some((s) => s.type === type)) return { project: p, change: null };
  let next = mapSections(p, type, (s) => {
    const auto = { ...s.auto };
    const cells = { ...s.cells };
    const shift = (key: string, dy: number): void => {
      const [ch] = key.split('.') as [ChannelId];
      if (!cells[ch]?.some(Boolean)) return;
      const old = auto[key] ?? [{ x: 0, y: 0 }, { x: 1, y: 0 }];
      auto[key] = old.map((q) => ({ x: q.x, y: Math.max(-1, Math.min(1, q.y + dy)) }));
    };
    for (const ch of parts) {
      if (darkness) shift(`${ch}.cut`, -darkness * 0.35);
      if (atmosphere) {
        shift(`${ch}.rev`, atmosphere * 0.5);
        shift(`${ch}.dly`, atmosphere * 0.35);
      }
    }
    const fill = (ch: ChannelId, from: number, slot: number): void => {
      const id = p.channels[ch].slots[slot] ?? null;
      cells[ch] = cells[ch].map((x, k) => (k >= from ? (x ?? id) : x));
    };
    const n = cellCount(s.bars);
    if (atmosphere > 0) {
      fill('pad', 0, 0);
      const air = p.channels.fx.slots[FX_SLOTS.indexOf('air')] ?? null;
      cells.fx = cells.fx.map((x, k) => x ?? (k % 2 ? null : air));
    }
    if (energy > 0) {
      fill('ride', Math.floor(n / 2), 0);
      fill('chh', 0, 2);
      if (type === 'build' || type === 'breakdown') fill('snare', Math.floor(n / 2), 4);
      if (type === 'build') cells.fx = cells.fx.map((x, k) => (k === Math.max(0, n - 2) ? (p.channels.fx.slots[FX_SLOTS.indexOf(n > 1 ? 'riser8' : 'riser')] ?? x) : x));
      for (const ch of ['lead', 'acid', 'arp'] as const) shift(`${ch}.cut`, energy * 0.25);
      auto['master.gain'] = (auto['master.gain'] ?? [{ x: 0, y: 0 }, { x: 1, y: 0 }]).map((q) => ({ x: q.x, y: q.y + energy * 0.08 }));
    } else if (energy < 0) {
      cells.ride = cells.ride.map(() => null);
      if (n > 1) cells.ohh = cells.ohh.map((x, k) => (k < n / 2 ? null : x));
      for (const ch of ['lead', 'acid', 'arp'] as const) shift(`${ch}.cut`, energy * 0.25);
    }
    return { ...s, auto, cells };
  });
  if (energy > 0) for (const ch of ['ride', 'snare'] as const) if (next.channels[ch].mute) next = patchChannel(next, ch, { mute: false });
  if (atmosphere > 0 && next.channels.pad.mute) next = patchChannel(next, 'pad', { mute: false });
  return { project: next, change: `${SECTION_NAMES[type]}: ${said}` };
}

function fitCells(s: Section): Section {
  const n = cellCount(s.bars);
  const cells = Object.fromEntries(CHANNEL_IDS.map((ch) => [ch, Array.from({ length: n }, (_, i) => s.cells[ch][i % Math.max(1, s.cells[ch].length)] ?? null)])) as Section['cells'];
  return { ...s, cells };
}
