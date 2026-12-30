/** What makes each style itself: tempo, harmony, which instruments lead, how they play and how the track is built. */
import type { ChannelId, GenreId, ParamValues, ScaleId } from './types.ts';
import type { ProgressionMood } from './theory.ts';

export type Weighted<T> = readonly (readonly [T, number])[];

export interface Genre {
  id: GenreId;
  name: string;
  blurb: string;
  /** Lowest, highest and usual tempo. */
  bpm: readonly [number, number, number];
  scales: Weighted<ScaleId>;
  /** Straight to shuffled. */
  swing: readonly [number, number];
  harmony: Weighted<ProgressionMood>;
  /** Notes per chord, simple to rich. 2 is root and fifth. */
  chord: readonly [number, number];
  /** Does the bass follow the chords, or sit on the root? */
  bassFollows: boolean;
  /** How likely each channel is to be in the track. 1 is always. */
  use: Record<ChannelId, number>;
  /** Playing styles per channel. See patterns.ts for what each word means. */
  styles: Partial<Record<ChannelId, Weighted<string>>>;
  sounds: Record<ChannelId, readonly string[]>;
  /** Pitched channels in order of importance. */
  front: readonly ChannelId[];
  /** Fader changes against the neutral mix, in dB. */
  level: Partial<Record<ChannelId, number>>;
  master: ParamValues;
  feel: { energy: number; darkness: number; atmosphere: number; complexity: number };
  /** Starts on drums for DJs, or on atmosphere. */
  opening: 'drums' | 'air';
  breakdown: 'none' | 'short' | 'normal' | 'dramatic';
}

const use = (
  kick: number, sub: number, bass: number, rumble: number, clap: number, snare: number, chh: number, ohh: number,
  ride: number, perc: number, acid: number, lead: number, arp: number, pad: number, fx: number,
): Record<ChannelId, number> => ({ kick, sub, bass, rumble, clap, snare, chh, ohh, ride, perc, acid, lead, arp, pad, fx });

export const GENRES: Record<GenreId, Genre> = {
  dark: {
    id: 'dark', name: 'Dark techno', blurb: 'Rumbling low end, cold stabs, long shadows',
    bpm: [128, 138, 132],
    scales: [['phrygian', 4], ['minor', 3], ['locrian', 1], ['harmonicMinor', 1]],
    swing: [0, 0.12],
    harmony: [['drone', 3], ['dark', 5], ['tense', 2]],
    chord: [2, 3], bassFollows: false,
    use: use(1, 0, 0.5, 1, 0.8, 0.25, 1, 0.85, 0.55, 0.95, 0.25, 0.9, 0.2, 0.95, 1),
    styles: {
      kick: [['four', 1]], bass: [['offbeat', 2], ['dotted', 2], ['roll', 1]], rumble: [['roll', 3], ['push', 2]],
      clap: [['backbeat', 2], ['sparse', 2]], chh: [['sixteenths', 3], ['offbeat', 1], ['euclid', 2]], ohh: [['offbeat', 3], ['single', 1]],
      ride: [['offbeat', 2], ['quarters', 1]], perc: [['metal', 2], ['toms', 2], ['poly', 2]],
      acid: [['hypno', 2], ['sparse', 1]], lead: [['stab', 4], ['bell', 2]], arp: [['pulse', 1]], pad: [['drone', 3], ['chords', 2]],
    },
    sounds: {
      kick: ['Warehouse 909', 'Sub boom'], sub: ['Gritty sub', 'Pure sine'], bass: ['Rolling mono', 'Reese'], rumble: ['Warehouse rumble', 'Long tunnel'],
      clap: ['909 clap', 'Tight clap'], snare: ['Rim snare', '909 snare'], chh: ['909 closed', 'Crisp', '808 tick'], ohh: ['909 open', 'Short open'],
      ride: ['Dark ride', '909 ride'], perc: ['Metal clang', 'Low tom', 'Rimshot'], acid: ['Deep acid', 'Drip'], lead: ['Dub stab', 'Dark bell'],
      arp: ['Muted sequence'], pad: ['Dark drone', 'Hollow choir', 'Fog'], fx: ['Dark sweeps'],
    },
    front: ['lead', 'acid', 'arp'],
    level: { pad: 1, rumble: 1 },
    master: { mid: 0.8, high: 2, revDec: 3.6, revDamp: 0.6, revSize: 0.68, dlyT: 3, dlyFb: 0.55, dlyTone: 2200, warm: 0.28 },
    feel: { energy: 0.65, darkness: 0.85, atmosphere: 0.55, complexity: 0.45 },
    opening: 'drums', breakdown: 'normal',
  },
  melodic: {
    id: 'melodic', name: 'Melodic techno', blurb: 'Emotional chords, rolling bass, soaring breakdowns',
    bpm: [120, 126, 123],
    scales: [['minor', 6], ['dorian', 2], ['harmonicMinor', 1]],
    swing: [0, 0.08],
    harmony: [['melodic', 6], ['hopeful', 2]],
    chord: [3, 4], bassFollows: true,
    use: use(1, 0.9, 1, 0, 0.9, 0.1, 1, 0.95, 0.3, 0.85, 0.1, 1, 1, 1, 1),
    styles: {
      kick: [['four', 1]], bass: [['roll', 3], ['offbeat', 2], ['pulse', 2]], clap: [['backbeat', 1]],
      chh: [['offbeat', 1], ['sixteenths', 3]], ohh: [['offbeat', 1]], ride: [['offbeat', 1]], perc: [['clicks', 2], ['toms', 1], ['poly', 1]],
      acid: [['hypno', 1]], lead: [['melody', 4], ['bell', 1]], arp: [['updown', 2], ['broken', 3], ['up', 1], ['poly3', 2]], pad: [['chords', 3], ['swell', 1]],
    },
    sounds: {
      kick: ['Deep round', 'Warehouse 909'], sub: ['Pure sine', 'Warm triangle'], bass: ['Deep roller', 'Rolling mono'], rumble: ['Soft swell'],
      clap: ['Room clap', 'Soft clap'], snare: ['Noise snare'], chh: ['Noise hat', '909 closed'], ohh: ['Sizzle', 'Short open'],
      ride: ['Wash'], perc: ['Woodblock', 'Rimshot', 'Low tom'], acid: ['Deep acid'], lead: ['Melodic saw', 'Glass pluck'],
      arp: ['Pluck', 'Wide saw', 'Soft keys'], pad: ['Warm strings', 'Super wide', 'Glass air'], fx: ['Huge space'],
    },
    front: ['arp', 'lead'],
    level: { pad: 2, lead: 0.5 },
    master: { mid: 1.5, high: 3, revDec: 4.2, revDamp: 0.35, revSize: 0.75, dlyT: 3, dlyFb: 0.5, dlyTone: 4200, warm: 0.16 },
    feel: { energy: 0.55, darkness: 0.45, atmosphere: 0.8, complexity: 0.5 },
    opening: 'air', breakdown: 'dramatic',
  },
  acid: {
    id: 'acid', name: 'Acid techno', blurb: 'Squelching 303 lines over tough drum-machine grooves',
    bpm: [130, 142, 137],
    scales: [['minor', 3], ['phrygian', 3], ['minorPentatonic', 2], ['blues', 1]],
    swing: [0, 0.15],
    harmony: [['drone', 6], ['dark', 2]],
    chord: [2, 3], bassFollows: false,
    use: use(1, 0, 0.4, 0.6, 1, 0.55, 1, 1, 0.75, 0.7, 1, 0.35, 0, 0.4, 1),
    styles: {
      kick: [['four', 1]], bass: [['offbeat', 3], ['dotted', 1]], rumble: [['push', 1], ['off', 1]], clap: [['backbeat', 3], ['double', 1]],
      snare: [['ghost', 2], ['roll16', 1]], chh: [['sixteenths', 3], ['offbeat', 1]], ohh: [['offbeat', 1]], ride: [['offbeat', 1], ['eighths', 1]],
      perc: [['conga', 1], ['poly', 1], ['clicks', 1]], acid: [['busy', 3], ['squelch', 3], ['hypno', 2]], lead: [['stab', 1]], pad: [['drone', 1]],
    },
    sounds: {
      kick: ['Warehouse 909', 'Tight punch'], sub: ['Pure sine'], bass: ['Off-beat stab', 'Rolling mono'], rumble: ['Tight rumble', 'Warehouse rumble'],
      clap: ['909 clap'], snare: ['909 snare', 'Rim snare'], chh: ['909 closed', '808 tick'], ohh: ['909 open', 'Long open'],
      ride: ['909 ride'], perc: ['Conga', 'Cowbell', 'Rimshot'], acid: ['Classic 303', 'Square acid', 'Screamer'], lead: ['Dub stab', 'Rave stab'],
      arp: ['Muted sequence'], pad: ['Dark drone', 'Fog'], fx: ['Standard sweeps'],
    },
    front: ['acid', 'lead'],
    level: { acid: 2, ohh: 1, rumble: -2 },
    master: { mid: 0.8, high: 2, revDec: 2.2, revDamp: 0.5, revSize: 0.5, dlyT: 3, dlyFb: 0.42, dlyTone: 3000, warm: 0.3 },
    feel: { energy: 0.8, darkness: 0.55, atmosphere: 0.3, complexity: 0.65 },
    opening: 'drums', breakdown: 'short',
  },
  hard: {
    id: 'hard', name: 'Hard techno', blurb: 'Distorted kicks, rave stabs and relentless pace',
    bpm: [145, 160, 150],
    scales: [['phrygian', 4], ['minor', 3], ['harmonicMinor', 2]],
    swing: [0, 0.05],
    harmony: [['dark', 4], ['drone', 3], ['tense', 2]],
    chord: [2, 3], bassFollows: false,
    use: use(1, 0, 0.45, 0.85, 0.95, 0.6, 1, 1, 0.8, 0.6, 0.45, 1, 0.1, 0.55, 1),
    styles: {
      kick: [['four', 3], ['gallop', 1]], bass: [['offbeat', 3], ['gallop', 1]], rumble: [['push', 2], ['roll', 2]], clap: [['backbeat', 2], ['double', 1]],
      snare: [['roll16', 1], ['ghost', 1]], chh: [['offbeat', 1], ['sixteenths', 2]], ohh: [['offbeat', 1]], ride: [['offbeat', 1], ['quarters', 2]],
      perc: [['metal', 1], ['toms', 1], ['clicks', 1]], acid: [['busy', 1], ['squelch', 1]], lead: [['riff', 3], ['hoover', 3], ['stab', 2]], pad: [['drone', 1], ['chords', 1]],
    },
    sounds: {
      kick: ['Hard distort', 'Concrete'], sub: ['Gritty sub'], bass: ['Driven bass', 'Off-beat stab'], rumble: ['Distorted rumble'],
      clap: ['Dirty clap', '909 clap'], snare: ['Industrial hit', 'Roll snare'], chh: ['Dirty hat', '909 closed'], ohh: ['Dirty open', 'Long open'],
      ride: ['909 ride'], perc: ['Metal clang', 'Low tom'], acid: ['Screamer', 'Overdriven'], lead: ['Rave stab', 'Hoover', 'Screech'],
      arp: ['Digital'], pad: ['Dark drone', 'Super wide'], fx: ['Broken machine', 'Bright sweeps'],
    },
    front: ['lead', 'acid'],
    level: { kick: 1, lead: 0.5, pad: -1 },
    master: { mid: 0.3, high: 1, revDec: 2.2, revDamp: 0.45, revSize: 0.5, dlyT: 3, dlyFb: 0.35, dlyTone: 3400, warm: 0.45, glue: 0.5, limit: 4.5 },
    feel: { energy: 0.95, darkness: 0.7, atmosphere: 0.3, complexity: 0.5 },
    opening: 'drums', breakdown: 'normal',
  },
  minimal: {
    id: 'minimal', name: 'Minimal techno', blurb: 'Few parts, tiny details, deep swing',
    bpm: [122, 128, 125],
    scales: [['minor', 3], ['dorian', 3], ['minorPentatonic', 2], ['phrygian', 1]],
    swing: [0.14, 0.42],
    harmony: [['drone', 5], ['house', 1], ['dark', 1]],
    chord: [2, 4], bassFollows: false,
    use: use(1, 0.75, 1, 0, 0.8, 0.3, 1, 0.6, 0.15, 1, 0.1, 0.75, 0.25, 0.4, 0.8),
    styles: {
      kick: [['four', 1]], bass: [['riff', 3], ['dotted', 2]], clap: [['sparse', 1], ['backbeat', 2]], snare: [['ghost', 1]],
      chh: [['minimal', 3], ['euclid', 2]], ohh: [['single', 2], ['offbeat', 1]], ride: [['offbeat', 1]], perc: [['clicks', 3], ['poly', 3], ['conga', 1]],
      acid: [['sparse', 1]], lead: [['stab', 2], ['bell', 2]], arp: [['pulse', 1], ['poly3', 1]], pad: [['drone', 1], ['stabs', 1]],
    },
    sounds: {
      kick: ['Tight punch', 'Deep round'], sub: ['Plucked sub', 'Pure sine'], bass: ['Deep roller', 'House pluck'], rumble: ['Tight rumble'],
      clap: ['Tight clap', 'Soft clap'], snare: ['Rim snare'], chh: ['Crisp', '808 tick'], ohh: ['Short open'],
      ride: ['Tight ride'], perc: ['Blip', 'Woodblock', 'Rimshot'], acid: ['Drip'], lead: ['Hollow square', 'Dub stab', 'Dark bell'],
      arp: ['Muted sequence', 'Soft keys'], pad: ['Fog', 'Hollow choir'], fx: ['Dark sweeps', 'Huge space'],
    },
    front: ['lead', 'arp'],
    level: { perc: 1.5, clap: -1, pad: -2, lead: -0.5 },
    master: { mid: 1.2, high: 2.5, revDec: 1.8, revDamp: 0.55, revSize: 0.42, dlyT: 3, dlyFb: 0.52, dlyTone: 2600, warm: 0.12, limit: 2 },
    feel: { energy: 0.4, darkness: 0.55, atmosphere: 0.4, complexity: 0.55 },
    opening: 'drums', breakdown: 'short',
  },
  industrial: {
    id: 'industrial', name: 'Industrial techno', blurb: 'Broken machinery, crushed drums, menace',
    bpm: [130, 145, 138],
    scales: [['phrygian', 3], ['locrian', 3], ['minor', 1]],
    swing: [0, 0.08],
    harmony: [['drone', 5], ['tense', 3]],
    chord: [2, 3], bassFollows: false,
    use: use(1, 0, 0.45, 1, 0.6, 0.9, 1, 0.75, 0.5, 1, 0.3, 0.85, 0, 1, 1),
    styles: {
      kick: [['four', 3], ['broken', 2]], bass: [['dotted', 1], ['riff', 1], ['offbeat', 1]], rumble: [['roll', 3], ['push', 1]], clap: [['sparse', 1], ['double', 1]],
      snare: [['break', 3], ['backbeat', 1]], chh: [['sixteenths', 2], ['euclid', 2]], ohh: [['single', 1], ['offbeat', 1]], ride: [['quarters', 1], ['offbeat', 1]],
      perc: [['metal', 4], ['poly', 2], ['toms', 1]], acid: [['hypno', 1], ['squelch', 1]], lead: [['stab', 2], ['bell', 1], ['riff', 2]], pad: [['drone', 1]],
    },
    sounds: {
      kick: ['Concrete', 'Hard distort'], sub: ['Gritty sub'], bass: ['FM growl', 'Driven bass'], rumble: ['Distorted rumble', 'Warehouse rumble'],
      clap: ['Dirty clap'], snare: ['Industrial hit'], chh: ['Dirty hat', '808 tick'], ohh: ['Dirty open'],
      ride: ['Dark ride', '909 ride'], perc: ['Factory pipe', 'Metal clang'], acid: ['Overdriven'], lead: ['Screech', 'Dark bell'],
      arp: ['Digital'], pad: ['Dark drone', 'Hollow choir', 'Fog'], fx: ['Broken machine', 'Dark sweeps'],
    },
    front: ['lead', 'acid'],
    level: { perc: 1.5, pad: 1, snare: 1, lead: -1 },
    master: { mid: 1.2, high: 2, revDec: 3, revDamp: 0.62, revSize: 0.6, dlyT: 3, dlyFb: 0.48, dlyTone: 1900, warm: 0.5, glue: 0.45, limit: 4 },
    feel: { energy: 0.8, darkness: 0.95, atmosphere: 0.55, complexity: 0.6 },
    opening: 'drums', breakdown: 'normal',
  },
  progressive: {
    id: 'progressive', name: 'Progressive techno', blurb: 'Patient layers that unfold over long arcs',
    bpm: [121, 127, 124],
    scales: [['minor', 4], ['dorian', 4]],
    swing: [0, 0.14],
    harmony: [['melodic', 5], ['hopeful', 3]],
    chord: [3, 5], bassFollows: true,
    use: use(1, 0.85, 1, 0, 0.9, 0.1, 1, 0.95, 0.4, 1, 0.1, 0.8, 1, 1, 1),
    styles: {
      kick: [['four', 1]], bass: [['pulse', 3], ['roll', 2], ['dotted', 1]], clap: [['backbeat', 1]], chh: [['sixteenths', 2], ['offbeat', 1]],
      ohh: [['offbeat', 1]], ride: [['offbeat', 1]], perc: [['conga', 2], ['clicks', 1], ['poly', 1]], acid: [['hypno', 1]],
      lead: [['melody', 2], ['bell', 2]], arp: [['broken', 2], ['pulse', 2], ['updown', 1], ['poly3', 1]], pad: [['chords', 2], ['swell', 2]],
    },
    sounds: {
      kick: ['Deep round', 'House thump'], sub: ['Pure sine', 'Warm triangle'], bass: ['Rolling mono', 'Deep roller'], rumble: ['Soft swell'],
      clap: ['Soft clap', '909 clap'], snare: ['Noise snare'], chh: ['909 closed', 'Noise hat'], ohh: ['Short open', 'Sizzle'],
      ride: ['Wash', '909 ride'], perc: ['Conga', 'Woodblock', 'Shaker'], acid: ['Deep acid'], lead: ['Glass pluck', 'Melodic saw', 'Dark bell'],
      arp: ['Muted sequence', 'Pluck', 'Soft keys'], pad: ['Warm strings', 'Glass air', 'Hollow choir'], fx: ['Huge space'],
    },
    front: ['arp', 'lead'],
    level: { pad: 1.5, perc: 0.5 },
    master: { mid: 1.5, high: 3, revDec: 3.8, revDamp: 0.42, revSize: 0.72, dlyT: 3, dlyFb: 0.55, dlyTone: 3600, warm: 0.18 },
    feel: { energy: 0.5, darkness: 0.45, atmosphere: 0.7, complexity: 0.6 },
    opening: 'drums', breakdown: 'normal',
  },
  peak: {
    id: 'peak', name: 'Peak time techno', blurb: 'Big riffs, rolling low end, festival drops',
    bpm: [130, 138, 134],
    scales: [['minor', 4], ['phrygian', 3], ['harmonicMinor', 2]],
    swing: [0, 0.08],
    harmony: [['dark', 4], ['drone', 2], ['melodic', 2]],
    chord: [2, 3], bassFollows: false,
    use: use(1, 0.2, 0.75, 0.85, 1, 0.45, 1, 1, 0.95, 0.8, 0.3, 1, 0.35, 0.85, 1),
    styles: {
      kick: [['four', 1]], bass: [['offbeat', 3], ['gallop', 2], ['roll', 1]], rumble: [['roll', 2], ['push', 2]], clap: [['backbeat', 1]],
      snare: [['ghost', 1]], chh: [['sixteenths', 3], ['offbeat', 1]], ohh: [['offbeat', 1]], ride: [['offbeat', 2], ['eighths', 1], ['quarters', 1]],
      perc: [['toms', 2], ['clicks', 1], ['poly', 1]], acid: [['busy', 1], ['hypno', 1]], lead: [['riff', 5], ['stab', 2], ['hoover', 1]],
      arp: [['pulse', 1], ['poly3', 1]], pad: [['chords', 2], ['drone', 1]],
    },
    sounds: {
      kick: ['Warehouse 909', 'Tight punch'], sub: ['Gritty sub', 'Pure sine'], bass: ['Off-beat stab', 'Rolling mono'], rumble: ['Warehouse rumble', 'Tight rumble'],
      clap: ['909 clap', 'Room clap'], snare: ['909 snare'], chh: ['909 closed', 'Crisp'], ohh: ['909 open', 'Long open'],
      ride: ['909 ride', 'Wash'], perc: ['Low tom', 'Rimshot'], acid: ['Classic 303', 'Screamer'], lead: ['Drive riff', 'Rave stab'],
      arp: ['Wide saw', 'Muted sequence'], pad: ['Super wide', 'Dark drone'], fx: ['Bright sweeps', 'Standard sweeps'],
    },
    front: ['lead', 'arp', 'acid'],
    level: { lead: 1, ride: 1 },
    master: { mid: 0.8, high: 1.5, revDec: 2.8, revDamp: 0.4, revSize: 0.6, dlyT: 3, dlyFb: 0.42, dlyTone: 3600, warm: 0.3, glue: 0.42, limit: 4 },
    feel: { energy: 0.88, darkness: 0.6, atmosphere: 0.45, complexity: 0.5 },
    opening: 'drums', breakdown: 'dramatic',
  },
  psy: {
    id: 'psy', name: 'Psytrance', blurb: 'Galloping bass, liquid sequences, exotic scales',
    bpm: [138, 148, 143],
    scales: [['phrygianDominant', 4], ['phrygian', 3], ['harmonicMinor', 2], ['minor', 1]],
    swing: [0, 0],
    harmony: [['drone', 5], ['tense', 2], ['dark', 1]],
    chord: [2, 3], bassFollows: false,
    use: use(1, 0, 1, 0, 0.8, 0.5, 1, 1, 0.3, 0.8, 1, 0.85, 0.95, 0.85, 1),
    styles: {
      kick: [['four', 1]], bass: [['psy', 1]], clap: [['backbeat', 1]], snare: [['ghost', 1], ['backbeat', 1]], chh: [['offbeat', 1], ['sixteenths', 1]],
      ohh: [['offbeat', 1]], ride: [['offbeat', 1]], perc: [['clicks', 1], ['toms', 1], ['poly', 1]], acid: [['squelch', 3], ['busy', 2]],
      lead: [['call', 3], ['melody', 1]], arp: [['up', 1], ['broken', 2], ['poly3', 2]], pad: [['drone', 1], ['swell', 1]],
    },
    sounds: {
      kick: ['Psy click'], sub: ['Plucked sub'], bass: ['Psy roller'], rumble: ['Tight rumble'],
      clap: ['Tight clap', '909 clap'], snare: ['Roll snare'], chh: ['Crisp', '909 closed'], ohh: ['Short open', 'Sizzle'],
      ride: ['Tight ride'], perc: ['Blip', 'Woodblock', 'Low tom'], acid: ['Drip', 'Classic 303'], lead: ['Glass pluck', 'Hollow square', 'Screech'],
      arp: ['Digital', 'Crystal'], pad: ['Glass air', 'Hollow choir'], fx: ['Bright sweeps', 'Huge space'],
    },
    front: ['acid', 'arp', 'lead'],
    level: { bass: 1.5, acid: -0.5, pad: -1 },
    master: { mid: 0.8, high: 2, revDec: 2.6, revDamp: 0.35, revSize: 0.55, dlyT: 3, dlyFb: 0.5, dlyTone: 4200, warm: 0.18, duckT: 0.09 },
    feel: { energy: 0.85, darkness: 0.5, atmosphere: 0.55, complexity: 0.75 },
    opening: 'air', breakdown: 'normal',
  },
  house: {
    id: 'house', name: 'Tech house', blurb: 'Bouncing bass, congas and shuffle for the floor',
    bpm: [124, 130, 127],
    scales: [['dorian', 4], ['minor', 3], ['minorPentatonic', 2], ['blues', 1]],
    swing: [0.18, 0.46],
    harmony: [['house', 6], ['drone', 2]],
    chord: [4, 5], bassFollows: true,
    use: use(1, 0.45, 1, 0, 1, 0.35, 1, 1, 0.25, 1, 0.1, 1, 0.1, 0.7, 0.9),
    styles: {
      kick: [['four', 1]], bass: [['house', 1]], clap: [['backbeat', 2], ['double', 2]], snare: [['ghost', 1]], chh: [['shuffle', 3], ['sixteenths', 1]],
      ohh: [['offbeat', 1]], ride: [['offbeat', 1]], perc: [['conga', 4], ['shaker', 2]], acid: [['sparse', 1]],
      lead: [['stab', 1]], arp: [['pulse', 1]], pad: [['stabs', 2], ['chords', 1]],
    },
    sounds: {
      kick: ['House thump', 'Tight punch'], sub: ['Plucked sub', 'Warm triangle'], bass: ['House pluck', 'Off-beat stab'], rumble: ['Tight rumble'],
      clap: ['909 clap', 'Room clap'], snare: ['Rim snare'], chh: ['Loose hat', 'Noise hat'], ohh: ['909 open', 'Short open'],
      ride: ['Tight ride'], perc: ['Conga', 'Cowbell', 'Shaker'], acid: ['Square acid'], lead: ['Organ stab', 'Dub stab', 'Hollow square'],
      arp: ['Soft keys'], pad: ['House chords'], fx: ['Standard sweeps'],
    },
    front: ['lead', 'acid'],
    level: { perc: 1, bass: 1, clap: 1 },
    master: { mid: 0.8, high: 2, revDec: 1.6, revDamp: 0.45, revSize: 0.4, dlyT: 3, dlyFb: 0.35, dlyTone: 3600, warm: 0.2, limit: 3.5 },
    feel: { energy: 0.65, darkness: 0.3, atmosphere: 0.35, complexity: 0.55 },
    opening: 'drums', breakdown: 'short',
  },
};
