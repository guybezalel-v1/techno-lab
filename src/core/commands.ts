/**
 * The built-in assistant. Turns requests such as "make the bassline darker" into the same instructions
 * an AI model would send, using musical rules instead of a model.
 */
import { CHANNEL_IDS, CHANNELS } from './types.ts';
import type { ChannelId, Project, ScaleId, SectionType } from './types.ts';
import { NOTE_NAMES } from './theory.ts';
import type { Instruction } from './instructions.ts';
import { SOUND_WORDS } from './generate.ts';
import { paramsFor } from './params.ts';
import { KNOWN_TAGS, readKey } from './prompt.ts';
import { canonical, findInstruments, findSections, NUMBER, readNumber } from './words.ts';

export interface Understanding {
  instructions: Instruction[];
  reply: string;
}

export const EXAMPLES = [
  'Make the bassline darker', 'Increase the energy before the drop', 'Generate a more hypnotic melody', 'Add an acid sequence',
  'Create a smoother transition into the drop', 'Make the breakdown more atmospheric', 'Generate five variations of this pattern', 'More reverb on the clap',
  'Longer breakdown', 'Change key to G phrygian', 'Take the hats out of the breakdown', 'Open the filter on the lead in the build-up',
] as const;

/** Words that name a knob, and which channel or master parameter they mean. */
const KNOBS: readonly (readonly [RegExp, string, string?])[] = [
  [/\breverbs?\b/, 'rev', 'revLvl'], [/\b(?:delays?|echo(?:es)?)\b/, 'dly', 'dlyLvl'], [/\b(?:cut-?off|filter)\b/, 'cut'], [/\bresonance\b/, 'res'],
  [/\b(?:distortion|overdrive)\b/, 'dist'], [/\bdrive\b/, 'drive', 'warm'], [/\bsaturation|warmth\b/, 'sat', 'warm'], [/\battack\b/, 'atk'], [/\bdecay\b/, 'dec'], [/\brelease\b/, 'rel'], [/\bsustain\b/, 'sus'],
  [/\bchorus\b/, 'cho'], [/\bphaser\b/, 'pha'], [/\b(?:side-?chain|ducking|pump(?:ing)?)\b/, 'duck'], [/\bdetune\b/, 'det'], [/\baccents?\b/, 'acc'], [/\bpunch\b/, 'punch'], [/\bclick\b/, 'click'],
  [/\b(?:width|stereo)\b/, 'width'], [/\b(?:volume|level|loudness)\b/, 'vol', 'gain'], [/\bpitch\b/, 'tune'], [/\benvelope\b/, 'env'], [/\bglide|slides?\b/, 'glide'], [/\bcompression\b/, 'cmpT', 'glue'],
  [/\b(?:highs|treble)\b/, 'eq4g', 'high'], [/\b(?:lows|low end)\b/, 'eq1g', 'low'], [/\bmids\b/, 'eq2g', 'mid'], [/\bsub\b/, 'sub'], [/\bnoise\b/, 'noise'],
];

const list = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const has = (t: string, re: RegExp): boolean => re.test(t);

export function understand(text: string, project: Project, selected: ChannelId): Understanding {
  const parts = text.split(/(?:[;\n]|\.\s|\.$|,?\s+(?:and then|then)\s+|(?:,\s*(?:and\s+)?|\s+and\s+)(?=(?:make|add|remove|mute|unmute|set|change|increase|decrease|open|close|take|bring|generate|give|turn|create)\b))/i).map((s) => s.trim()).filter(Boolean);
  const instructions: Instruction[] = [];
  for (const part of parts) instructions.push(...clause(part, project, selected));
  if (!instructions.length) {
    return { instructions, reply: 'I could not work out what to change. Name a part and what you want from it, such as "make the lead brighter" or "add a second breakdown".' };
  }
  return { instructions, reply: '' };
}

function clause(raw: string, project: Project, selected: ChannelId): Instruction[] {
  const t = ` ${raw.toLowerCase().replace(/’/g, "'").replace(/[!?."]/g, ' ').replace(/off-beat/g, 'offbeat')} `;
  const out: Instruction[] = [];
  const sections = findSections(t);
  const section = sections[0]?.type;
  // "the drop" is a section, but "a more melodic drop" still is; instruments win only when they are named.
  const mentions = findInstruments(t).filter((m) => !(m.channels.includes('kick') && m.channels.length > 2 && /beat/.test(m.text) && /\bon the beat\b/.test(t)));
  const audible = (c: ChannelId): boolean => !project.channels[c].mute;
  let channels: ChannelId[] = [];
  for (const m of mentions) {
    // "melody" means whichever voice carries the tune in this track.
    if (/melod|hook|riff/.test(m.text) && !audible('lead') && audible('arp')) channels.push('arp');
    else if (m.channels.length > 2) channels.push(...m.channels.filter(audible));
    else channels.push(...m.channels);
  }
  channels = [...new Set(channels)];
  const whole = has(t, /\b(track|song|everything|whole|overall|mix|it all|entire)\b/);
  const pointing = has(t, /\b(this|that|it|selected|current)\b/) && !whole;
  const targets = channels.length ? channels : pointing && !section ? [selected] : [];
  const up = has(t, /\b(more|increase|raise|boost|add|up|higher|turn up|longer|stronger|extra|open)\b/);
  const down = has(t, /\b(less|decrease|reduce|lower|down|cut back|turn down|shorter|fewer|weaker|close)\b/);
  const size = has(t, /\b(a lot|much|way|far|really|heavily|massively)\b/) ? 1.8 : has(t, /\b(slightly|a bit|a little|a touch|somewhat|subtly)\b/) ? 0.5 : 1;

  // --- tempo, key, swing
  const bpm = /(\d{2,3})\s*bpm/.exec(t) ?? /\b(?:tempo|speed)\b[^0-9]*(\d{2,3})/.exec(t);
  if (bpm) out.push({ op: 'set_tempo', bpm: Math.min(200, Math.max(60, Number(bpm[1]))) });
  else if (has(t, /\bfaster\b|\bspeed (?:it )?up\b/)) out.push({ op: 'set_tempo', bpm: Math.min(200, project.bpm + Math.round(4 * size)) });
  else if (has(t, /\bslower\b|\bslow (?:it )?down\b/)) out.push({ op: 'set_tempo', bpm: Math.max(60, project.bpm - Math.round(4 * size)) });
  const semis = new RegExp(`\\b(?:transpose|shift|move)\\b.*?\\b(up|down)\\b\\s*(?:by\\s*)?${NUMBER}?`).exec(t);
  if (semis && !channels.length) {
    const n = (readNumber(semis[2]) ?? 1) * (semis[1] === 'up' ? 1 : -1);
    out.push({ op: 'set_key', root: NOTE_NAMES[(((project.root + n) % 12) + 12) % 12] as string });
  } else {
    const key = readKey(raw);
    if (key.root !== null || (key.scale && has(t, /\b(key|scale|mode)\b/))) {
      out.push({ op: 'set_key', ...(key.root !== null ? { root: NOTE_NAMES[key.root] as string } : {}), ...(key.scale ? { scale: key.scale as ScaleId } : {}) });
    }
  }
  if (has(t, /\bswing\b|\bshuffle\b/)) {
    const pct = /(\d{1,3})\s*%/.exec(t);
    out.push({ op: 'set_swing', amount: Math.min(1, Math.max(0, pct ? Number(pct[1]) / 100 : has(t, /\bno swing\b|\bstraight\b/) ? 0 : project.swing + (down ? -0.15 : 0.15) * size)) });
  }
  if (out.length) return out;

  // --- variations
  if (has(t, /\bvariations?\b|\bversions?\b|\bvary\b/)) {
    const n = new RegExp(`\\b${NUMBER}\\s+(?:\\w+\\s+){0,2}(?:variations?|versions?)`).exec(t);
    const count = Math.min(16, Math.max(1, Math.round(n ? (readNumber(n[1]) ?? 1) : has(t, /\bvariations\b|\bversions\b/) ? 4 : 1)));
    return (channels.length ? channels : [selected]).map((c) => ({ op: 'variations', channel: c, count }));
  }

  // --- transitions
  if (has(t, /\btransitions?\b/)) {
    const style = has(t, /\b(smooth|smoother|gentle|gradual|seamless|soft|softer|subtle)\b/) ? 'smooth' : has(t, /\b(hard cut|cut|abrupt|sudden)\b/) ? 'cut' : has(t, /\bfills?\b/) ? 'fill' : 'dramatic';
    const into = sections[sections.length - 1]?.type;
    if (into) return [{ op: 'transition', into, style }];
    const all: SectionType[] = ['drop', 'peak'];
    return all.filter((s) => project.sections.some((x) => x.type === s)).map((s) => ({ op: 'transition', into: s, style }));
  }

  // --- section length and number
  if (section && !channels.length) {
    const bars = new RegExp(`\\b${NUMBER}[\\s-]*bars?\\b`).exec(t);
    const n = bars ? Math.round(readNumber(bars[1]) ?? 16) : null;
    if (has(t, /\b(remove|delete|drop the|cut the|get rid of|no|without)\b/) && !has(t, /\bbefore|after\b/) && !(section === 'drop' && !has(t, /\b(remove|delete)\b/))) return [{ op: 'remove_section', type: section }];
    if (has(t, /\b(add|insert|another|second|extra|new)\b/) && !has(t, /\b(energy|atmospher|more)\b/)) {
      const after = sections[1]?.type;
      return [{ op: 'add_section', type: section, bars: n ?? { intro: 16, groove: 32, build: 8, breakdown: 24, drop: 32, peak: 32, outro: 16 }[section], ...(after && has(t, /\bafter\b/) ? { after } : {}) }];
    }
    const current = project.sections.find((s) => s.type === section)?.bars ?? 16;
    if (n) return [{ op: 'resize_section', type: section, bars: n }];
    if (has(t, /\b(longer|extend|lengthen)\b/)) return [{ op: 'resize_section', type: section, bars: Math.min(128, Math.max(current + 8, Math.round((current * 1.5) / 8) * 8)) }];
    if (has(t, /\b(shorter|shorten|trim)\b/)) return [{ op: 'resize_section', type: section, bars: Math.max(4, Math.round((current * 0.6) / 4) * 4) }];
  }

  // "No reverb on the lead" is about the reverb, not the lead.
  const knobOff = KNOBS.some(([re]) => new RegExp(`\\b(?:no|without|remove|kill|lose)\\s+(?:the\\s+|any\\s+)?(?:${re.source})`).test(t));

  // --- taking parts out
  if (channels.length && !knobOff && has(t, /\b(remove|mute|delete|kill|silence|take|without|drop the|lose|no)\b/) && !up && !has(t, /\b(take it|bring)\b/)) {
    const types = sections.map((s) => s.type).filter((s) => !(s === 'drop' && /\bdrop the\b/.test(t)));
    if (types.length) return channels.map((c) => ({ op: 'feature', channel: c, sections: [...new Set(types)], on: false }));
    return channels.map((c) => ({ op: 'mute', channel: c, muted: true }));
  }
  if (channels.length && has(t, /\b(unmute|bring back|switch on|turn on|enable)\b/)) {
    if (section) return channels.map((c) => ({ op: 'feature', channel: c, sections: sections.map((s) => s.type), on: true }));
    return channels.map((c) => ({ op: 'mute', channel: c, muted: false }));
  }

  // --- a named knob
  const knob = KNOBS.find(([re, id]) => re.test(t) && !(id === 'sub' && channels.includes('sub')));
  if (knob && (up || down || has(t, /\b(set|to \d|sweep|open|close|no|dry|remove)\b/))) {
    const [, id, masterId] = knob;
    const exact = /\bto\s+(-?\d+(?:\.\d+)?)\s*(%|hz|khz|ms|db|s)?\b/.exec(t);
    const off = has(t, /\b(no|remove|without|kill)\b/);
    const sign = off ? -1 : id === 'cmpT' ? (down ? 1 : -1) : down ? -1 : 1;
    const travel = off ? -1 : sign * (id === 'vol' ? 0.07 : 0.16) * size;
    const chosen = targets.length ? targets : [];
    if (section && chosen.length && ['cut', 'rev', 'dly', 'res', 'vol', 'dist', 'drive', 'pha', 'cho'].includes(id)) {
      const sweep = has(t, /\b(open|close|sweep|rise|rising|gradually|slowly|build|automate)\b/);
      const far = sign * 0.32 * size;
      return chosen.filter((c) => paramsFor(c).some((x) => x.id === id)).map((c) => ({
        op: 'automate', channel: c, param: id, section, from: sweep ? (sign > 0 ? -0.1 : 0) : clampTravel(far), to: clampTravel(far),
      }));
    }
    if (chosen.length && id === 'dist' && sign < 0) {
      // Grit can come from three places; turn down whichever is up.
      return chosen.flatMap((c) => ['dist', 'drive', 'sat'].filter((k) => (project.channels[c].params[k] ?? 0) > 0.01).map((k): Instruction => ({ op: 'set_param', channel: c, param: k, change: clampTravel(travel) })));
    }
    if (chosen.length) {
      return chosen.filter((c) => paramsFor(c).some((x) => x.id === id)).map((c) => (exact && !down && !up
        ? { op: 'set_param', channel: c, param: id, value: scaleUnit(Number(exact[1]), exact[2]) }
        : { op: 'set_param', channel: c, param: id, change: clampTravel(travel) }));
    }
    if (masterId) return [{ op: 'set_master', param: masterId, change: clampTravel(off ? -1 : travel) }];
    if (pointing || !section) return paramsFor(selected).some((x) => x.id === id) ? [{ op: 'set_param', channel: selected, param: id, change: clampTravel(travel) }] : [];
  }

  // --- energy and mood of a section or the whole track
  const words = t.split(/[^a-z0-9-]+/).filter(Boolean).map((w) => canonical(COMPARATIVE[w] ?? w));
  const tags = [...new Set(words.filter((w) => KNOWN_TAGS.has(w)))];
  const feel = readFeel(t, up, down, size, tags);
  if (!channels.length && feel && (section || whole || (!pointing && !has(t, /\bpattern\b/)))) {
    // "Before the drop" is the build-up; if there is none, it is whatever leads there.
    const before = /\b(?:before|into|leading (?:up )?to|towards)\s+(?:the\s+)?(?:drop|peak|breakdown)/.test(t);
    let where = section;
    if (before && section) {
      const i = project.sections.findIndex((s) => s.type === section);
      where = project.sections[i - 1]?.type ?? 'build';
      if (project.sections.some((s) => s.type === 'build') && section !== 'breakdown') where = 'build';
    }
    const list: Instruction[] = [{ op: 'feel', ...(where ? { section: where } : {}), ...feel }];
    if (before && (feel.energy ?? 0) > 0 && section) list.push({ op: 'transition', into: section, style: 'dramatic' });
    return list;
  }

  // --- new or changed parts
  const wantsNew = has(t, /\b(generate|create|write|compose|new|another|different|regenerate|rewrite|change|replace|give me|make me|come up with|add|try)\b/);
  const adding = has(t, /\b(add|bring in|introduce|include|insert|layer)\b/);
  if (channels.length && adding) {
    const where: SectionType[] = sections.length ? sections.map((s) => s.type) : (['groove', 'drop', 'peak'] as const).filter((s) => project.sections.some((x) => x.type === s));
    return channels.flatMap((c): Instruction[] => [
      ...(tags.length || !audible(c) ? [{ op: 'rewrite', channel: c, ...(tags.length ? { character: tags } : {}) } as Instruction] : []),
      { op: 'mute', channel: c, muted: false },
      { op: 'feature', channel: c, sections: where, on: true },
    ]);
  }
  const patternWord = has(t, /\b(patterns?|lines?|melod(?:y|ies)|sequences?|rhythms?|notes|basslines?|parts?|riffs?|grooves?|loops?|beats?|chords?)\b/);
  if ((channels.length || pointing || patternWord) && wantsNew && (patternWord || !tags.some((w) => SOUND_WORDS[w]))) {
    return (channels.length ? channels : [selected]).filter((c) => c !== 'fx').map((c) => ({ op: 'rewrite', channel: c, ...(tags.length ? { character: tags } : {}) }));
  }

  // --- describing words on a part: change the sound, and the notes when the word is about playing
  const louder = has(t, /\b(louder|turn up|too quiet)\b/);
  const quieter = has(t, /\b(quieter|softer|turn down|too loud)\b/);
  const who = targets.length ? targets : tags.length || louder || quieter ? (whole ? CHANNEL_IDS.filter(audible) : [selected]) : [];
  for (const c of who) {
    if (louder || quieter) {
      out.push({ op: 'set_param', channel: c, param: 'vol', change: (louder ? 0.07 : -0.07) * size });
      continue;
    }
    const less = down && !up;
    for (const w of tags) {
      const moves = SOUND_WORDS[w];
      if (moves) {
        for (const [id, d] of Object.entries(moves)) {
          if (!paramsFor(c).some((x) => x.id === id)) continue;
          const travel = id === 'vol' ? (d as number) * 1.2 : (d as number) * 1.25;
          out.push({ op: 'set_param', channel: c, param: id, change: clampTravel(travel * size * (less ? -1 : 1)) });
        }
      }
      if (PLAYING.has(w) && c !== 'fx') out.push({ op: 'rewrite', channel: c, character: [w], keep_sound: true });
    }
  }
  return dedupe(out);
}

const COMPARATIVE: Record<string, string> = {
  darker: 'dark', brighter: 'bright', wetter: 'wet', louder: 'loud', quieter: 'quiet', heavier: 'heavy', busier: 'busy', groovier: 'groovy', funkier: 'groovy', faster: 'fast', rawer: 'raw', crisper: 'crisp', bouncier: 'bouncy',
};
/** Words about how a part plays, not how it sounds. */
const PLAYING = new Set(['rolling', 'driving', 'offbeat', 'gallop', 'syncopated', 'groovy', 'bouncy', 'pulsing', 'sparse', 'busy', 'broken', 'breakbeat', 'shuffle', 'minimal', 'tribal', 'polyrhythmic', 'hypnotic', 'melodic', 'emotional', 'soaring', 'evolving', 'drone', 'rising', 'flowing']);

const clampTravel = (x: number): number => Math.round(Math.max(-1, Math.min(1, x)) * 1000) / 1000;
const scaleUnit = (n: number, unit: string | undefined): number => (unit === '%' ? n / 100 : unit === 'khz' ? n * 1000 : unit === 'ms' ? n / 1000 : n);

interface Feel {
  energy?: number;
  darkness?: number;
  atmosphere?: number;
  complexity?: number;
}

function readFeel(t: string, up: boolean, down: boolean, size: number, tags: readonly string[]): Feel | null {
  const f: Feel = {};
  const s = 0.3 * size;
  const sign = down && !up ? -1 : 1;
  const tag = (...w: string[]): boolean => w.some((x) => tags.includes(x));
  if (/\b(energy|energetic|intense|intensity|exciting|powerful|driving|tension|harder|heavier|bigger|hype)\b/.test(t)) f.energy = s * sign;
  if (/\b(calmer|calm|chill|relaxed|mellow|mellower|gentler|easier)\b/.test(t)) f.energy = -s;
  if (tag('dark') || /\bdarkness\b/.test(t)) f.darkness = s * sign;
  if (tag('bright', 'brighter') || /\b(happier|uplifting|lighter)\b/.test(t)) f.darkness = -s * sign;
  if (tag('atmospheric', 'spacious', 'wet') || /\b(atmosphere|space|depth|ambient|ambience|dreamier)\b/.test(t)) f.atmosphere = s * sign;
  if (tag('dry')) f.atmosphere = -s * sign;
  if (tag('busy') || /\b(complexity|detail|detailed|interesting|movement|variation)\b/.test(t)) f.complexity = s * sign;
  if (tag('sparse') || /\b(simpler|cleaner|minimal|less busy)\b/.test(t)) f.complexity = -s;
  for (const k of Object.keys(f) as (keyof Feel)[]) f[k] = clampTravel(f[k] as number);
  return Object.keys(f).length ? f : null;
}

function dedupe(items: Instruction[]): Instruction[] {
  const seen = new Map<string, Instruction>();
  for (const i of items) {
    const key = i.op === 'set_param' ? `p${i.channel}${i.param}` : JSON.stringify(i);
    const old = seen.get(key);
    if (old && old.op === 'set_param' && i.op === 'set_param') old.change = clampTravel((old.change ?? 0) + (i.change ?? 0));
    else seen.set(key, i.op === 'set_param' ? { ...i } : i);
  }
  return [...seen.values()];
}

/** A summary for the log when several channels changed. */
export const channelList = (ids: readonly ChannelId[]): string => list(ids.map((c) => CHANNELS[c].name));
