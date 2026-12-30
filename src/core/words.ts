/** Shared vocabulary for prompts and assistant commands. */
import type { ChannelId, SectionType } from './types.ts';

/** Instrument names, longest first so that "sub bass" wins over "bass". */
const INSTRUMENTS: readonly (readonly [RegExp, readonly ChannelId[]])[] = [
  [/\brumbl(?:e|ing)(?:\s+(?:bass(?:line)?s?|low[- ]end))?\b/, ['rumble']],
  [/\bsub(?:[- ]?bass(?:line)?s?|s)?\b/, ['sub']],
  [/\b(?:kick|bass)[- ]?drums?\b|\bkicks?\b/, ['kick']],
  [/\b(?:acid|303)(?:\s+(?:synth(?:esi[sz]er)?s?|lines?|bass(?:line)?s?|sequences?|leads?|patterns?|riffs?))?\b/, ['acid']],
  [/\bbass[- ]?lines?\b|\bbass(?:es)?\b/, ['bass']],
  [/\bopen(?:[- ]hi)?[- ]?hats?\b/, ['ohh']],
  [/\bclosed(?:[- ]hi)?[- ]?hats?\b/, ['chh']],
  [/\bhi[- ]?hats?\b|\bhats?\b/, ['chh', 'ohh']],
  [/\bclaps?\b/, ['clap']],
  [/\bsnares?\b/, ['snare']],
  [/\brides?(?:\s+cymbals?)?\b|\bcymbals?\b/, ['ride']],
  [/\bpercussions?\b|\bpercs?\b|\btoms?\b|\bcongas?\b|\bbongos?\b|\bshakers?\b|\bcowbells?\b/, ['perc']],
  [/\barp(?:eggio|eggios|eggiator|eggiated|s)?\b|\bsequences?\b/, ['arp']],
  [/\bpads?\b|\bstrings?\b|\bdrones?\b|\bchords?\b|\bchoirs?\b|\batmospheres?\b|\bambien(?:ce|t layers?)\b/, ['pad']],
  [/\bleads?(?:\s+synths?)?\b|\bmelod(?:y|ies)\b|\briffs?\b|\bstabs?\b|\bhooks?\b|\bhoovers?\b|\bbells?\b|\bplucks?\b|\bsynth leads?\b/, ['lead']],
  [/\brisers?\b|\bfx\b|\bsound effects?\b|\bnoise sweeps?\b|\bsweeps?\b|\bimpacts?\b|\bdownlifters?\b/, ['fx']],
  [/\bdrums?\b|\bbeat\b|\brhythm section\b/, ['kick', 'clap', 'snare', 'chh', 'ohh', 'ride', 'perc']],
  [/\blow[- ]end\b/, ['sub', 'bass', 'rumble']],
  [/\bsynths?\b/, ['acid', 'lead', 'arp', 'pad']],
];

export interface Mention {
  channels: readonly ChannelId[];
  text: string;
  from: number;
  to: number;
}

/** Find instruments in a phrase. Overlapping matches keep the first, longest one. */
export function findInstruments(text: string): Mention[] {
  const found: Mention[] = [];
  for (const [re, channels] of INSTRUMENTS) {
    const all = new RegExp(re.source, 'g');
    for (let m = all.exec(text); m; m = all.exec(text)) {
      const from = m.index;
      const to = from + m[0].length;
      if (found.some((f) => from < f.to && to > f.from)) continue;
      found.push({ channels, text: m[0], from, to });
    }
  }
  return found.sort((a, b) => a.from - b.from);
}

const SECTIONS: readonly (readonly [RegExp, SectionType])[] = [
  [/\bbreak[- ]?downs?\b|\bbreaks?\b/, 'breakdown'],
  [/\bbuild(?:[- ]?ups?|s)?\b/, 'build'],
  [/\bintros?\b|\bopening\b|\bbeginning\b/, 'intro'],
  [/\boutros?\b|\bending\b|\bthe end\b/, 'outro'],
  [/\bpeaks?\b(?![- ]time)|\bclimax\b/, 'peak'],
  [/\bdrops?\b/, 'drop'],
  [/\bgrooves?\b|\bverses?\b|\bmain section\b/, 'groove'],
];

export function findSections(text: string): { type: SectionType; from: number; to: number }[] {
  const out: { type: SectionType; from: number; to: number }[] = [];
  for (const [re, type] of SECTIONS) {
    const all = new RegExp(re.source, 'g');
    for (let m = all.exec(text); m; m = all.exec(text)) out.push({ type, from: m.index, to: m.index + m[0].length });
  }
  return out.sort((a, b) => a.from - b.from);
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, another: 1, single: 1, two: 2, couple: 2, double: 2, three: 3, few: 3, triple: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, twelve: 12, fifteen: 15, sixteen: 16, thirty: 30, 'thirty-two': 32,
};
export function readNumber(word: string | undefined): number | null {
  if (!word) return null;
  const w = word.toLowerCase();
  if (w in NUMBER_WORDS) return NUMBER_WORDS[w] as number;
  const n = Number(w.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}
export const NUMBER = '(\\d+(?:[.,]\\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|sixteen|thirty)';

/** Different words, one meaning. */
const SAME: Record<string, string> = {
  punch: 'punchy', punchier: 'punchy', harder: 'aggressive', hard: 'aggressive', harsher: 'aggressive', harsh: 'aggressive', brutal: 'aggressive',
  mean: 'aggressive', meaner: 'aggressive', gritty: 'dirty', grittier: 'dirty', dirtier: 'dirty', deeper: 'deep', warmer: 'warm', softer: 'soft', smooth: 'soft',
  smoother: 'soft', gentle: 'soft', mellow: 'soft', tighter: 'tight', short: 'tight', shorter: 'tight', snappy: 'tight', longer: 'long', sustained: 'long', wider: 'wide', huge: 'wide', massive: 'powerful',
  big: 'powerful', bigger: 'powerful', strong: 'powerful', stronger: 'powerful', thick: 'heavy', thicker: 'heavy', fat: 'heavy', fatter: 'heavy', heavier: 'heavy', pounding: 'powerful',
  ethereal: 'atmospheric', dreamy: 'atmospheric', spacey: 'spacious', lush: 'atmospheric', ambient: 'atmospheric', airy: 'atmospheric', floating: 'atmospheric', haunting: 'dark',
  hypnotising: 'hypnotic', hypnotizing: 'hypnotic', mesmerising: 'hypnotic', mesmerizing: 'hypnotic', trippy: 'hypnotic', repetitive: 'hypnotic', squelching: 'squelchy', squelch: 'squelchy',
  screechy: 'screaming', sinister: 'dark', ominous: 'dark', brooding: 'dark', cold: 'dark', menacing: 'dark', gloomy: 'dark', moody: 'dark', evil: 'dark',
  shiny: 'bright', sparkling: 'bright', shimmering: 'bright', glassy: 'bright', clear: 'crisp', sharp: 'crisp', sharper: 'crisp', cleaner: 'clean', roll: 'rolling', 'off-beat': 'offbeat',
  emotive: 'emotional', uplifting: 'emotional', euphoric: 'soaring', epic: 'soaring', funky: 'groovy', bouncing: 'bouncy', distortion: 'distorted', overdriven: 'distorted', crushed: 'distorted', crunchy: 'distorted',
  galloping: 'gallop', pulsating: 'pulsing', driven: 'driving', percussive: 'tight', polyrhythm: 'polyrhythmic', polymetric: 'polyrhythmic', syncopation: 'syncopated', moving: 'evolving',
  wetter: 'wet', dryer: 'dry', drier: 'dry', noisy: 'raw', rougher: 'raw', rough: 'raw', simple: 'sparse', simpler: 'sparse', sparser: 'sparse', stripped: 'sparse', busier: 'busy', complex: 'busy', intricate: 'busy',
};
export const canonical = (word: string): string => SAME[word] ?? word;
