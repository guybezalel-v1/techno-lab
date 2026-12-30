/** Reads a description of a track and turns it into musical settings. No AI model needed. */
import { CHANNELS } from './types.ts';
import type { ChannelId, ChannelWish, ChordMood, GenreId, MusicSpec, ScaleId } from './types.ts';
import { GENRES } from './genres.ts';
import { SOUND_WORDS, specFor } from './generate.ts';
import { keyName, parseNote, SCALES } from './theory.ts';
import { canonical, findInstruments, findSections, NUMBER, readNumber } from './words.ts';

const GENRE_WORDS: Record<GenreId, readonly string[]> = {
  dark: ['dark', 'warehouse', 'berlin', 'underground', 'brooding', 'sinister', 'menacing', 'gloomy'],
  melodic: ['melodic', 'emotional', 'emotive', 'euphoric', 'afterlife', 'dreamy', 'uplifting', 'anthemic'],
  acid: ['acid', '303', 'squelchy'],
  hard: ['hard', 'schranz', 'hardcore', 'rave', 'brutal', 'relentless', 'banging', 'gabber'],
  minimal: ['minimal', 'microhouse', 'stripped', 'reduced', 'sparse'],
  industrial: ['industrial', 'ebm', 'mechanical', 'factory', 'machinery', 'noise techno'],
  progressive: ['progressive', 'prog', 'journey', 'unfolding'],
  peak: ['peak time', 'peak-time', 'peaktime', 'festival', 'main stage', 'mainstage', 'big room', 'stadium', 'driving'],
  psy: ['psytrance', 'psy-trance', 'psy trance', 'psychedelic', 'goa', 'psy', 'full on', 'full-on'],
  house: ['tech house', 'tech-house', 'house', 'funky', 'groovy'],
};

type Dial = 'energy' | 'darkness' | 'atmosphere' | 'complexity' | 'randomness' | 'swing' | 'polyrhythm';
const MOODS: readonly (readonly [RegExp, Partial<Record<Dial, number>>])[] = [
  [/\b(dark|darker|sinister|menacing|ominous|brooding|gloomy|evil|haunting|eerie|cold|bleak)\b/, { darkness: 0.25 }],
  [/\b(bright|happy|uplifting|joyful|sunny|positive|hopeful|euphoric)\b/, { darkness: -0.35 }],
  [/\b(warm|soulful|emotional)\b/, { darkness: -0.12, atmosphere: 0.08 }],
  [/\b(energetic|high[- ]energy|intense|powerful|aggressive|relentless|banging|pumping|explosive|furious|hard|massive)\b/, { energy: 0.2 }],
  [/\b(driving|uptempo)\b/, { energy: 0.12 }],
  [/\b(calm|chill|chilled|relaxed|mellow|gentle|low[- ]energy|laid[- ]back|slow[- ]burning|subtle)\b/, { energy: -0.25 }],
  [/\b(atmospheric|ethereal|spacious|ambient|cinematic|dreamy|lush|airy|cosmic|deep)\b/, { atmosphere: 0.22 }],
  [/\b(dry|raw|stripped|bare)\b/, { atmosphere: -0.25 }],
  [/\b(complex|intricate|busy|detailed|dense|layered)\b/, { complexity: 0.28 }],
  [/\b(simple|minimal|stripped|sparse|reduced)\b/, { complexity: -0.22 }],
  [/\b(hypnotic|trippy|mesmeri[sz]ing|repetitive|trance[- ]inducing)\b/, { complexity: -0.06, atmosphere: 0.08, polyrhythm: 0.25 }],
  [/\b(poly-?rhythm(?:s|ic)?|poly-?met(?:er|ers|ric)|odd met(?:er|re)s?)\b/, { polyrhythm: 0.6 }],
  [/\b(experimental|unpredictable|glitch(?:y)?|chaotic|random|weird)\b/, { randomness: 0.4, complexity: 0.12 }],
  [/\b(swing(?:ing)?|shuffle[d]?|groovy|bouncy|funky)\b/, { swing: 0.25 }],
  [/\b(straight|rigid|mechanical)\b/, { swing: -0.4 }],
];

const CHORD_WORDS: readonly (readonly [RegExp, ChordMood, string])[] = [
  [/\b(?:one|single|1)[- ]chord\b|\bno chord changes?\b|\bstatic harmony\b/, 'drone', 'One chord'],
  [/\b(?:hopeful|uplifting|euphoric|bright|major)\s+(?:chords?|chord progression|progression|harmon(?:y|ies))\b/, 'hopeful', 'Hopeful chords'],
  [/\b(?:tense|dissonant|ominous|uneasy)\s+(?:chords?|chord progression|progression|harmon(?:y|ies))\b/, 'tense', 'Tense chords'],
  [/\b(?:dark|sinister|brooding)\s+(?:chords?|chord progression|progression|harmon(?:y|ies))\b/, 'dark', 'Dark chords'],
  [/\b(?:melodic|emotional|melancholic|moving|sad|beautiful)\s+(?:chords?|chord progression|progression|harmon(?:y|ies))\b/, 'melodic', 'Melodic chords'],
  [/\b(?:house|housey|jazzy)\s+(?:chords?|chord progression|progression)\b/, 'house', 'House chords'],
];

export interface Reading {
  spec: MusicSpec;
  /** What was understood, in the order a musician would say it. */
  understood: string[];
}

export function readPrompt(text: string, seed: number, base: Partial<MusicSpec> & { genre?: GenreId } = {}): Reading {
  const raw = ` ${text.replace(/[“”]/g, '"').replace(/[’]/g, "'")} `;
  const t = raw.toLowerCase();
  const wish: Partial<MusicSpec> = { ...base };
  const heard: string[] = [];
  const channels: Partial<Record<ChannelId, ChannelWish>> = { ...base.channels };

  // --- genre
  const scores: Partial<Record<GenreId, number>> = {};
  const instruments = findInstruments(t);
  for (const [id, words] of Object.entries(GENRE_WORDS) as [GenreId, readonly string[]][]) {
    for (const w of words) {
      const re = new RegExp(`(?<![a-z-])${w.replace(/[- ]/g, '[- ]')}(?![a-z])`, 'g');
      for (let m = re.exec(t); m; m = re.exec(t)) {
        const after = t.slice(m.index + m[0].length, m.index + m[0].length + 14);
        const naming = /^\s*(techno|trance|house|track|tune|banger|set)\b/.test(after) || w.includes(' ') || w === 'psytrance';
        // "acid synths" asks for an instrument; "acid techno" asks for a genre.
        const inPart = instruments.some((i) => (m?.index ?? 0) >= i.from - 28 && (m?.index ?? 0) < i.to && !/[,.;]/.test(t.slice(m?.index ?? 0, i.from)));
        scores[id] = Math.max(scores[id] ?? 0, 0) + (naming ? 5 : inPart ? 0.6 : 2);
      }
    }
  }
  const ranked = (Object.entries(scores) as [GenreId, number][]).sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  let genre: GenreId = base.genre ?? 'dark';
  if (top && top[1] >= 1.9) {
    genre = top[0];
    const second = ranked[1];
    if (second && second[1] >= 1.9) wish.blend = second[0];
  }
  const g = GENRES[genre];
  heard.push(wish.blend ? `${g.name} with ${GENRES[wish.blend].name.toLowerCase()}` : g.name);

  // --- tempo
  const range = /(\d{2,3})\s*(?:-|to|–)\s*(\d{2,3})\s*bpm/.exec(t);
  const bpm = /(\d{2,3}(?:\.\d+)?)\s*(?:bpm|beats per minute)/.exec(t) ?? /\b(?:bpm|tempo)(?:\s+(?:of|at|to|is))?\s*[:=]?\s*(\d{2,3})/.exec(t) ?? /\bat\s+(\d{3})\b(?!\s*(?:%|hz|seconds|minutes|bars))/.exec(t);
  if (range) wish.bpm = Math.round((Number(range[1]) + Number(range[2])) / 2);
  else if (bpm) wish.bpm = Number(bpm[1]);
  if (wish.bpm !== undefined) wish.bpm = Math.min(200, Math.max(60, wish.bpm));
  if ((range || bpm) && wish.bpm) heard.push(`${wish.bpm} BPM`);

  // --- key
  const key = readKey(raw);
  if (key.root !== null) wish.root = key.root;
  if (key.scale) wish.scale = key.scale;
  if (key.root !== null) heard.push(keyName(key.root, key.scale ?? wish.scale ?? 'minor'));
  else if (key.scale) heard.push(SCALES[key.scale].name);
  if (key.root !== null && !key.scale && wish.scale === undefined) wish.scale = 'minor';

  // --- length
  const clock = /\b(\d{1,2}):([0-5]\d)\b/.exec(t);
  const minutes = new RegExp(`\\b${NUMBER}(?:\\s+and a half)?[\\s-]*(?:minutes?|mins?)\\b`).exec(t);
  const seconds = /\b(\d{2,4})\s*(?:seconds?|secs?)\b/.exec(t);
  if (clock) wish.minutes = Number(clock[1]) + Number(clock[2]) / 60;
  else if (minutes) wish.minutes = (readNumber(minutes[1]) ?? 6) + (minutes[0].includes('half') ? 0.5 : 0);
  else if (seconds) wish.minutes = Number(seconds[1]) / 60;
  else if (/\bextended\b|\blong track\b/.test(t)) wish.minutes = 8;
  else if (/\bradio edit\b|\bshort track\b/.test(t)) wish.minutes = 3.5;
  if (clock || minutes || seconds) {
    wish.minutes = Math.min(120, Math.max(1, wish.minutes as number));
    const m = Math.floor(wish.minutes);
    const s = Math.round((wish.minutes - m) * 60);
    heard.push(s ? `${m}:${String(s).padStart(2, '0')} long` : `${m} minute${m === 1 ? '' : 's'}`);
  }

  // --- mood dials, starting from the genre's own feel
  const start = specFor(genre, seed, {});
  const dials: Record<Dial, number> = {
    energy: base.energy ?? start.energy, darkness: base.darkness ?? start.darkness, atmosphere: base.atmosphere ?? start.atmosphere,
    complexity: base.complexity ?? start.complexity, randomness: base.randomness ?? start.randomness, swing: base.swing ?? start.swing, polyrhythm: base.polyrhythm ?? start.polyrhythm,
  };
  const moved: Partial<Record<Dial, boolean>> = {};
  for (const [re, change] of MOODS) {
    if (!re.test(t)) continue;
    for (const [dial, d] of Object.entries(change) as [Dial, number][]) {
      dials[dial] = Math.min(1, Math.max(0, dials[dial] + d));
      moved[dial] = true;
    }
  }
  for (const dial of Object.keys(moved) as Dial[]) wish[dial] = Math.round(dials[dial] * 100) / 100;
  if (wish.blend === 'dark' || genre === 'dark') wish.darkness = Math.max(wish.darkness ?? 0, 0.7);
  const says = (d: Dial, low: string, high: string): void => {
    if (moved[d]) heard.push(dials[d] > start[d] ? high : low);
  };
  says('darkness', 'Brighter mood', 'Dark mood');
  says('energy', 'Lower energy', 'High energy');
  says('atmosphere', 'Drier', 'Atmospheric');
  says('complexity', 'Simple patterns', 'Detailed patterns');
  says('polyrhythm', 'Straight loops', 'Polyrhythms');
  if (/\bswing|shuffle|groovy/.test(t)) heard.push('Swing');

  // --- harmony
  const harmony = CHORD_WORDS.find(([re]) => re.test(t));
  if (harmony) {
    wish.chords = harmony[1];
    heard.push(harmony[2]);
  }

  // --- instruments and the words around them
  const sections = findSections(t);
  for (const i of instruments) {
    // "bass drum"-style overlaps are already gone; now read the clause the word sits in.
    const before = t.slice(0, i.from);
    const cut = Math.max(before.lastIndexOf(','), before.lastIndexOf('.'), before.lastIndexOf(';'), before.lastIndexOf(' with '), before.lastIndexOf(' plus '), before.lastIndexOf(' then '));
    const previous = instruments.filter((o) => o.to <= i.from).pop();
    const from = Math.max(cut, previous ? previous.to : 0, i.from - 60);
    const clause = t.slice(from, i.from);
    const tail = /^\s+(?:that (?:is|are|sounds?)|which (?:is|are))\s+([a-z -]+)/.exec(t.slice(i.to, i.to + 60))?.[1] ?? '';
    const negative = /\b(no|without|minus|skip|remove|avoid|don't want|not any)\b[^,.;]*$/.test(clause) || (previous !== undefined && /^\s*(?:or|and|nor)\s*$/.test(clause) && channels[previous.channels[0] as ChannelId]?.on === false);
    const words = `${clause} ${i.text} ${tail}`.replace(/off-beat/g, 'offbeat').split(/[^a-z0-9-]+/).filter(Boolean).map(canonical);
    const tags = [...new Set(words.filter((w) => TAG_WORDS.has(w)))];
    for (const ch of i.channels) {
      const old = channels[ch]?.tags ?? [];
      // "Drums" and "synths" describe a family; they do not force every member into the track.
      const on = i.channels.length > 2 ? channels[ch]?.on : true;
      channels[ch] = negative ? { on: false, tags: [] } : { ...(on === undefined ? {} : { on }), tags: [...new Set([...old, ...tags])] };
    }
    const label = i.channels.length > 2 ? i.text : i.channels.map((c) => CHANNELS[c].name).join(' and ').replace(/^Closed hat and Open hat$/, 'Hats');
    const shown = tags.filter((w) => !label.toLowerCase().includes(w)).map((w) => (w === 'gallop' ? 'galloping' : w));
    heard.push(negative ? `No ${label.toLowerCase()}` : shown.length ? `${cap(shown.join(', '))} ${label.toLowerCase()}` : cap(label));
  }
  if (Object.keys(channels).length) wish.channels = channels;

  // --- structure
  for (const s of sections) {
    const around = t.slice(Math.max(0, s.from - 32), s.from);
    if (s.type === 'breakdown') {
      if (/\b(no|without|skip)\b[^,.;]*$/.test(around)) wish.breakdown = 'none';
      else if (/\b(dramatic|long|huge|epic|emotional|big|massive|extended|deep|cinematic)\b[^,.;]*$/.test(around)) wish.breakdown = 'dramatic';
      else if (/\b(short|quick|brief|small)\b[^,.;]*$/.test(around)) wish.breakdown = 'short';
      else if (wish.breakdown === undefined || wish.breakdown === 'none') wish.breakdown = 'normal';
      heard.push(wish.breakdown === 'none' ? 'No breakdown' : `${cap(wish.breakdown === 'normal' ? '' : wish.breakdown)} breakdown`.trim().replace(/^b/, 'B'));
    } else if (s.type === 'drop') {
      const n = new RegExp(`${NUMBER}\\s+(?:\\w+\\s+)?$`).exec(around);
      const count = n ? readNumber(n[1]) : null;
      if (count && count > 1 && count <= 12) {
        wish.drops = count;
        heard.push(`${count} drops`);
      } else if (/\b(energetic|huge|massive|big|powerful|explosive|heavy|hard)\b[^,.;]*$/.test(around)) heard.push('Energetic drop');
    } else if (s.type === 'intro') {
      if (/\b(long|extended|slow|dj)\b[^,.;]*$/.test(around)) wish.intro = 'long';
      else if (/\b(short|quick|no|without)\b[^,.;]*$/.test(around)) wish.intro = 'short';
      if (wish.intro && wish.intro !== 'normal') heard.push(`${cap(wish.intro)} intro`);
    }
  }
  if (/\bdj[- ]friendly\b/.test(t)) wish.intro = 'long';
  const seedText = /\bseed\s*[:#=]?\s*(\d{1,9})\b/.exec(t);
  const finalSeed = seedText ? Number(seedText[1]) : seed;
  if (seedText) heard.push(`Seed ${finalSeed}`);

  return { spec: specFor(genre, finalSeed, wish), understood: [...new Set(heard)] };
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const EXTRA_TAGS = [
  'rolling', 'driving', 'offbeat', 'gallop', 'syncopated', 'groovy', 'bouncy', 'pulsing', 'riff', 'melodic', 'pushing', 'sparse', 'busy', 'broken', 'breakbeat', 'ghost',
  'shuffle', 'minimal', 'tribal', 'industrial', 'conga', 'shaker', 'polyrhythmic', 'stab', 'chord', 'hoover', 'rave', 'emotional', 'soaring', 'melody', 'bell', 'call', 'rising', 'flowing',
  'drone', 'evolving', 'acid', 'classic', 'house', 'psy', 'round', 'fast', 'eerie', 'airy', 'pluck', 'moving', 'metallic',
];
const TAG_WORDS = new Set([...Object.keys(SOUND_WORDS), ...EXTRA_TAGS]);
/** Words the assistant can apply to a part. */
export const KNOWN_TAGS: ReadonlySet<string> = TAG_WORDS;

const SCALE_WORDS: readonly (readonly [RegExp, ScaleId])[] = [
  [/phrygian dominant|freygish|hijaz/, 'phrygianDominant'], [/harmonic minor/, 'harmonicMinor'], [/melodic minor/, 'melodicMinor'],
  [/minor pentatonic|pentatonic/, 'minorPentatonic'], [/phrygian/, 'phrygian'], [/dorian/, 'dorian'], [/locrian/, 'locrian'], [/mixolydian/, 'mixolydian'],
  [/blues(?: scale)?/, 'blues'], [/major/, 'major'], [/minor/, 'minor'],
];

/** Find a key such as "F# minor", "in A phrygian" or "Gm". A lone "a minor" only counts as a key in context. */
export function readKey(text: string): { root: number | null; scale: ScaleId | null } {
  const lower = text.toLowerCase();
  let scale: ScaleId | null = null;
  for (const [re, id] of SCALE_WORDS) if (re.test(lower)) {
    scale = id;
    break;
  }
  const names = '(?:natural |harmonic |melodic )?(?:minor pentatonic|minor|major|phrygian dominant|phrygian|dorian|locrian|mixolydian|pentatonic|blues)';
  const re = new RegExp(`\\b([A-Ga-g])\\s?(#|♯|b|♭|[- ]?sharp|[- ]?flat)?\\s+(${names})\\b(\\s+key)?`, 'gi');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const letter = m[1] as string;
    const acc = (m[2] ?? '').replace(/[- ]/g, '').toLowerCase();
    const context = /(?:\bin|\bkey(?:\s+(?:of|is|to))?|\bto|:)\s*$/i.test(text.slice(0, m.index));
    if (letter === 'a' && !acc && (m[4] || !context)) continue;
    const root = parseNote(letter + acc);
    if (root !== null) return { root, scale };
  }
  const short = /\b([A-G])(#|b)?(m|min|maj)\b/.exec(text);
  if (short) {
    const root = parseNote((short[1] as string) + (short[2] ?? ''));
    return { root, scale: scale ?? (short[3] === 'maj' ? 'major' : 'minor') };
  }
  const lone = /\bkey\s*(?:of|is|to|:)?\s*([A-Ga-g])\s?(#|b|sharp|flat)?(?![a-z])/i.exec(text) ?? /\bin\s+([A-G])(#|b)?(?![a-z])/.exec(text);
  if (lone) return { root: parseNote((lone[1] as string) + (lone[2] ?? '')), scale };
  return { root: null, scale };
}
