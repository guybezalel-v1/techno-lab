/**
 * The project model. Everything the studio can play, edit, save or export is described here
 * as plain JSON, so a project can be stored, diffed for undo, and sent to the audio thread as is.
 */

export const STEPS_PER_BEAT = 4;
export const STEPS_PER_BAR = 16;
/** The arrangement places patterns in blocks of four bars. */
export const CELL_BARS = 4;
export const CELL_STEPS = STEPS_PER_BAR * CELL_BARS;
export const MAX_STEPS = 64;

export const CHANNEL_IDS = [
  'kick', 'sub', 'bass', 'rumble', 'clap', 'snare', 'chh', 'ohh', 'ride', 'perc',
  'acid', 'lead', 'arp', 'pad', 'fx',
] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];

export const SECTION_TYPES = ['intro', 'groove', 'build', 'breakdown', 'drop', 'peak', 'outro'] as const;
export type SectionType = (typeof SECTION_TYPES)[number];

export const GENRE_IDS = [
  'dark', 'melodic', 'acid', 'hard', 'minimal', 'industrial', 'progressive', 'peak', 'psy', 'house',
] as const;
export type GenreId = (typeof GENRE_IDS)[number];

export const SCALE_IDS = [
  'minor', 'phrygian', 'dorian', 'harmonicMinor', 'phrygianDominant', 'locrian',
  'minorPentatonic', 'blues', 'melodicMinor', 'mixolydian', 'major',
] as const;
export type ScaleId = (typeof SCALE_IDS)[number];

/** One note. Times are sixteenth-note steps from the start of the pattern. */
export interface Note {
  /** Start in steps. Fractions are allowed: 3.5 is a 32nd after step 3. */
  t: number;
  /** Length in steps. */
  d: number;
  /** MIDI pitch. Drum channels treat 60 as "as tuned". */
  p: number;
  /** Velocity, 0 to 1. */
  v: number;
  /** Chance that the note plays, 0 to 1. */
  c: number;
  /** Slide into this note from the previous one. */
  s?: boolean;
  /** Accent. */
  a?: boolean;
}

export interface Pattern {
  id: string;
  ch: ChannelId;
  name: string;
  /** Loop length in steps, 1 to 64. Channels with different lengths drift against each other. */
  len: number;
  notes: Note[];
}

export type ParamValues = Record<string, number>;

export interface Channel {
  id: ChannelId;
  /** Name of the preset the sound started from. */
  preset: string;
  params: ParamValues;
  mute: boolean;
  solo: boolean;
  /** When set, this sample replaces the synthesised voice. */
  sample: string | null;
  /** Pattern ids in slot order (A, B, C ...). */
  slots: string[];
  /** The pattern shown in the editors and played in loop mode. */
  sel: string;
}

/** x runs 0 to 1 across the section. y is added to the knob position, in knob travel (-1 to 1). */
export interface AutoPoint {
  x: number;
  y: number;
}

export interface Section {
  id: string;
  type: SectionType;
  name: string;
  bars: number;
  /** One entry per four-bar block: the pattern to play, or null for silence. */
  cells: Record<ChannelId, (string | null)[]>;
  /** Automation keyed by "channel.param". */
  auto: Record<string, AutoPoint[]>;
}

export interface ChannelWish {
  /** true: must be there. false: must not. */
  on?: boolean;
  /** Free descriptive words that steer the pattern and the sound. */
  tags: readonly string[];
}

/** The feeling of the chord loop. "drone" stays on one chord. */
export const CHORD_MOODS = ['drone', 'dark', 'tense', 'melodic', 'hopeful', 'house'] as const;
export type ChordMood = (typeof CHORD_MOODS)[number];

/** What the user asked for, in musical terms. Prompts and AI models both end up here. */
export interface MusicSpec {
  genre: GenreId;
  /** A second genre to borrow from. */
  blend: GenreId | null;
  bpm: number;
  /** 0 = C ... 11 = B */
  root: number;
  scale: ScaleId;
  minutes: number;
  energy: number;
  darkness: number;
  atmosphere: number;
  complexity: number;
  randomness: number;
  swing: number;
  polyrhythm: number;
  /** null leaves the choice to the genre. */
  chords: ChordMood | null;
  breakdown: 'none' | 'short' | 'normal' | 'dramatic';
  drops: number;
  intro: 'short' | 'normal' | 'long';
  channels: Partial<Record<ChannelId, ChannelWish>>;
  seed: number;
}

export interface Project {
  v: 1;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  bpm: number;
  root: number;
  scale: ScaleId;
  /** 0 = straight, 1 = hard shuffle. */
  swing: number;
  seed: number;
  genre: GenreId;
  prompt: string;
  spec: MusicSpec;
  channels: Record<ChannelId, Channel>;
  patterns: Record<string, Pattern>;
  sections: Section[];
  master: ParamValues;
}

export interface ChannelInfo {
  id: ChannelId;
  name: string;
  short: string;
  /** drum: one-shots on a step grid. mono / poly: pitched parts with a piano roll. */
  kind: 'drum' | 'mono' | 'poly' | 'fx';
  /** Where new notes land. */
  basePitch: number;
  /** General MIDI drum note for MIDI export, or null for pitched channels. */
  gm: number | null;
  color: string;
}

/** Colours run through the spectrum from the lowest-sounding channel to the highest. */
export const CHANNELS: Record<ChannelId, ChannelInfo> = {
  kick:   { id: 'kick',   name: 'Kick',         short: 'Kick',   kind: 'drum', basePitch: 60, gm: 36,   color: '#ff4b3e' },
  sub:    { id: 'sub',    name: 'Sub bass',     short: 'Sub',    kind: 'mono', basePitch: 33, gm: null, color: '#ff7a2f' },
  bass:   { id: 'bass',   name: 'Rolling bass', short: 'Bass',   kind: 'mono', basePitch: 33, gm: null, color: '#ffa024' },
  rumble: { id: 'rumble', name: 'Rumble bass',  short: 'Rumble', kind: 'mono', basePitch: 33, gm: null, color: '#ffc62e' },
  clap:   { id: 'clap',   name: 'Clap',         short: 'Clap',   kind: 'drum', basePitch: 60, gm: 39,   color: '#f2ee3b' },
  snare:  { id: 'snare',  name: 'Snare',        short: 'Snare',  kind: 'drum', basePitch: 60, gm: 38,   color: '#c4f53a' },
  chh:    { id: 'chh',    name: 'Closed hat',   short: 'Closed', kind: 'drum', basePitch: 60, gm: 42,   color: '#7df24a' },
  ohh:    { id: 'ohh',    name: 'Open hat',     short: 'Open',   kind: 'drum', basePitch: 60, gm: 46,   color: '#35ee78' },
  ride:   { id: 'ride',   name: 'Ride',         short: 'Ride',   kind: 'drum', basePitch: 60, gm: 51,   color: '#1fe9b0' },
  perc:   { id: 'perc',   name: 'Percussion',   short: 'Perc',   kind: 'drum', basePitch: 60, gm: 64,   color: '#27dfe6' },
  acid:   { id: 'acid',   name: 'Acid synth',   short: 'Acid',   kind: 'mono', basePitch: 45, gm: null, color: '#36bcff' },
  lead:   { id: 'lead',   name: 'Lead synth',   short: 'Lead',   kind: 'poly', basePitch: 57, gm: null, color: '#6a97ff' },
  arp:    { id: 'arp',    name: 'Arpeggiator',  short: 'Arp',    kind: 'poly', basePitch: 57, gm: null, color: '#9a7bff' },
  pad:    { id: 'pad',    name: 'Pads',         short: 'Pads',   kind: 'poly', basePitch: 57, gm: null, color: '#d067ff' },
  fx:     { id: 'fx',     name: 'Noise and FX', short: 'FX',     kind: 'fx',   basePitch: 60, gm: 57,   color: '#ff5fc4' },
};

/** On the FX channel, pitch chooses the effect. */
export const FX_KINDS = [
  { p: 60, name: 'Riser' },
  { p: 61, name: 'Downlifter' },
  { p: 62, name: 'Impact' },
  { p: 63, name: 'Reverse swell' },
  { p: 64, name: 'Crash' },
  { p: 65, name: 'Zap' },
  { p: 66, name: 'Sub drop' },
  { p: 67, name: 'Air texture' },
  { p: 68, name: 'Siren' },
] as const;

export const isMelodic = (ch: ChannelId): boolean => CHANNELS[ch].kind === 'mono' || CHANNELS[ch].kind === 'poly';
export const isDrum = (ch: ChannelId): boolean => CHANNELS[ch].kind === 'drum';
export const cellCount = (bars: number): number => Math.max(1, Math.ceil(bars / CELL_BARS));
/** The channels that can be heard: not muted, and soloed if anything is. */
export function sounding(channels: Readonly<Record<ChannelId, Pick<Channel, 'mute' | 'solo'>>>): ChannelId[] {
  const solo = CHANNEL_IDS.some((c) => channels[c].solo);
  return CHANNEL_IDS.filter((c) => !channels[c].mute && (!solo || channels[c].solo));
}
export const slotLetter = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : String(i + 1));

export const mapChannels = <T>(fn: (id: ChannelId) => T): Record<ChannelId, T> =>
  Object.fromEntries(CHANNEL_IDS.map((id) => [id, fn(id)])) as Record<ChannelId, T>;
