/**
 * Every adjustable value in the studio, described once. Knobs, automation, MIDI mapping,
 * presets, the assistant and the audio engine all read this table.
 */
import type { ChannelId, ParamValues } from './types.ts';

export type Curve = 'lin' | 'log' | 'fader' | 'int' | 'enum';
export type ParamGroup = 'mix' | 'voice' | 'amp' | 'filter' | 'lfo' | 'eq' | 'comp' | 'drive' | 'mod' | 'space';

export interface ParamSpec {
  id: string;
  label: string;
  min: number;
  max: number;
  def: number;
  curve: Curve;
  unit: '' | 'dB' | 'Hz' | 's' | 'ms' | 'st' | 'ct' | '%';
  options?: readonly string[];
  group: ParamGroup;
  hint: string;
}

const spec = (
  id: string, label: string, group: ParamGroup, curve: Curve, min: number, max: number, def: number,
  unit: ParamSpec['unit'], hint: string, options?: readonly string[],
): ParamSpec => ({ id, label, group, curve, min, max, def, unit, hint, ...(options ? { options } : {}) });

/** LFO and delay times, as lengths in sixteenth-note steps. */
export const LFO_RATES = [
  ['8 bars', 128], ['4 bars', 64], ['2 bars', 32], ['1 bar', 16], ['1/2', 8], ['3/8', 6],
  ['1/4', 4], ['3/16', 3], ['1/8', 2], ['1/8T', 4 / 3], ['1/16', 1], ['1/16T', 2 / 3], ['1/32', 0.5],
] as const;
export const DELAY_TIMES = [
  ['1/16', 1], ['1/8T', 4 / 3], ['1/8', 2], ['3/16', 3], ['1/4T', 8 / 3], ['1/4', 4], ['5/16', 5], ['3/8', 6], ['1/2', 8],
] as const;
export const LFO_TARGETS = ['Off', 'Filter', 'Pitch', 'Volume', 'Pan'] as const;
export const LFO_SHAPES = ['Sine', 'Triangle', 'Ramp up', 'Ramp down', 'Square', 'Random'] as const;
export const WAVES = ['Sine', 'Triangle', 'Saw', 'Square', 'Pulse'] as const;
export const FM_RATIOS = [['1/2', 0.5], ['1', 1], ['1.41', 1.414], ['2', 2], ['3', 3], ['3.5', 3.5], ['5', 5], ['7.1', 7.07]] as const;
export const PERC_MODELS = ['Tom', 'Conga', 'Rim', 'Wood', 'Metal', 'Shaker', 'Cowbell', 'Blip'] as const;

const names = (table: readonly (readonly [string, number])[]): string[] => table.map(([n]) => n);

const COMMON: ParamSpec[] = [
  spec('vol', 'Volume', 'mix', 'fader', -60, 6, -6, 'dB', 'Channel fader'),
  spec('pan', 'Pan', 'mix', 'lin', -1, 1, 0, '', 'Left to right position'),
  spec('width', 'Width', 'mix', 'lin', 0, 2, 1, '%', 'Stereo width. 0 is mono'),
  spec('trim', 'Trim', 'mix', 'lin', -24, 18, 0, 'dB', 'Level of the sound itself. Presets set this so they match in loudness'),

  spec('tune', 'Pitch', 'voice', 'lin', -24, 24, 0, 'st', 'Pitch in semitones'),
  spec('vsens', 'Velocity', 'amp', 'lin', 0, 1, 0.8, '%', 'How much note velocity changes the level'),
  spec('atk', 'Attack', 'amp', 'log', 0.0005, 4, 0.001, 's', 'Time to reach full level'),
  spec('dec', 'Decay', 'amp', 'log', 0.01, 8, 0.3, 's', 'Time to fall to the sustain level'),
  spec('sus', 'Sustain', 'amp', 'lin', 0, 1, 0, '%', 'Level held while the note lasts'),
  spec('rel', 'Release', 'amp', 'log', 0.005, 8, 0.08, 's', 'Fade after the note ends'),

  spec('cut', 'Cutoff', 'filter', 'log', 40, 20000, 20000, 'Hz', 'Low-pass filter frequency'),
  spec('res', 'Resonance', 'filter', 'lin', 0, 1, 0, '%', 'Emphasis at the cutoff'),

  spec('lfoTo', 'LFO to', 'lfo', 'enum', 0, 4, 0, '', 'What the LFO moves', LFO_TARGETS),
  spec('lfoRate', 'Rate', 'lfo', 'enum', 0, LFO_RATES.length - 1, 3, '', 'One LFO cycle, locked to the tempo', names(LFO_RATES)),
  spec('lfoAmt', 'Depth', 'lfo', 'lin', 0, 1, 0.3, '%', 'How far the LFO moves the target'),
  spec('lfoShape', 'Shape', 'lfo', 'enum', 0, 5, 0, '', 'LFO waveform', LFO_SHAPES),

  spec('hp', 'Low cut', 'eq', 'log', 20, 4000, 20, 'Hz', 'High-pass filter: removes lows'),
  spec('lp', 'High cut', 'eq', 'log', 100, 20000, 20000, 'Hz', 'Low-pass filter: removes highs'),
  spec('eq1f', 'Low freq', 'eq', 'log', 30, 500, 90, 'Hz', 'Low shelf frequency'),
  spec('eq1g', 'Low gain', 'eq', 'lin', -18, 18, 0, 'dB', 'Low shelf gain'),
  spec('eq2f', 'Low-mid freq', 'eq', 'log', 80, 3000, 350, 'Hz', 'Low-mid bell frequency'),
  spec('eq2g', 'Low-mid gain', 'eq', 'lin', -18, 18, 0, 'dB', 'Low-mid bell gain'),
  spec('eq2q', 'Low-mid Q', 'eq', 'log', 0.3, 8, 1, '', 'Low-mid bell sharpness'),
  spec('eq3f', 'High-mid freq', 'eq', 'log', 500, 12000, 2500, 'Hz', 'High-mid bell frequency'),
  spec('eq3g', 'High-mid gain', 'eq', 'lin', -18, 18, 0, 'dB', 'High-mid bell gain'),
  spec('eq3q', 'High-mid Q', 'eq', 'log', 0.3, 8, 1, '', 'High-mid bell sharpness'),
  spec('eq4f', 'High freq', 'eq', 'log', 2000, 16000, 8000, 'Hz', 'High shelf frequency'),
  spec('eq4g', 'High gain', 'eq', 'lin', -18, 18, 0, 'dB', 'High shelf gain'),

  spec('cmpT', 'Threshold', 'comp', 'lin', -48, 0, 0, 'dB', 'Level where compression starts. 0 dB turns it off'),
  spec('cmpR', 'Ratio', 'comp', 'log', 1, 20, 4, '', 'Compression ratio'),
  spec('cmpA', 'Attack', 'comp', 'log', 0.1, 100, 10, 'ms', 'How fast the compressor clamps down'),
  spec('cmpL', 'Release', 'comp', 'log', 20, 1000, 120, 'ms', 'How fast it lets go'),
  spec('cmpG', 'Make-up', 'comp', 'lin', 0, 18, 0, 'dB', 'Gain after compression'),
  spec('duck', 'Sidechain', 'comp', 'lin', 0, 1, 0, '%', 'How hard each kick pushes this channel down'),

  spec('sat', 'Saturation', 'drive', 'lin', 0, 1, 0, '%', 'Warm, soft clipping'),
  spec('dist', 'Distortion', 'drive', 'lin', 0, 1, 0, '%', 'Hard, gritty clipping'),

  spec('cho', 'Chorus', 'mod', 'lin', 0, 1, 0, '%', 'Chorus amount'),
  spec('choR', 'Chorus rate', 'mod', 'log', 0.05, 5, 0.6, 'Hz', 'Chorus speed'),
  spec('pha', 'Phaser', 'mod', 'lin', 0, 1, 0, '%', 'Phaser amount'),
  spec('phaR', 'Phaser rate', 'mod', 'log', 0.02, 4, 0.2, 'Hz', 'Phaser speed'),

  spec('rev', 'Reverb', 'space', 'lin', 0, 1, 0, '%', 'Send to the shared reverb'),
  spec('dly', 'Delay', 'space', 'lin', 0, 1, 0, '%', 'Send to the shared delay'),
];

const VOICE: ParamSpec[] = [
  // Kick
  spec('punch', 'Punch', 'voice', 'lin', 0, 1, 0.6, '%', 'Depth of the pitch drop'),
  spec('sweep', 'Sweep', 'voice', 'log', 0.008, 0.2, 0.04, 's', 'Length of the pitch drop'),
  spec('click', 'Click', 'voice', 'lin', 0, 1, 0.3, '%', 'Attack transient'),
  spec('drive', 'Drive', 'voice', 'lin', 0, 1, 0.2, '%', 'Overdrive inside the voice'),
  // Rumble
  spec('tail', 'Tail', 'voice', 'lin', 0, 1, 0.55, '%', 'Length of the rumble tail'),
  // Clap and snare
  spec('spread', 'Spread', 'voice', 'lin', 0, 1, 0.45, '%', 'Time between the hands of the clap'),
  spec('snap', 'Snap', 'voice', 'lin', 0, 1, 0.5, '%', 'Bright noise against body'),
  // Cymbals
  spec('metal', 'Metal', 'voice', 'lin', 0, 1, 0.5, '%', 'Ringing metal against plain noise'),
  // Percussion
  spec('model', 'Model', 'voice', 'enum', 0, PERC_MODELS.length - 1, 0, '', 'Percussion body', PERC_MODELS),
  spec('bend', 'Bend', 'voice', 'lin', 0, 1, 0.3, '%', 'Pitch drop on each hit'),
  // Synths
  spec('wave', 'Wave', 'voice', 'enum', 0, WAVES.length - 1, 2, '', 'Oscillator waveform', WAVES),
  spec('uni', 'Voices', 'voice', 'int', 1, 7, 1, '', 'Stacked oscillators per note'),
  spec('det', 'Detune', 'voice', 'lin', 0, 60, 12, 'ct', 'Spread between stacked oscillators'),
  spec('sub', 'Sub', 'voice', 'lin', 0, 1, 0, '%', 'Sine one octave below'),
  spec('noise', 'Noise', 'voice', 'lin', 0, 1, 0, '%', 'White noise in the oscillator mix'),
  spec('fm', 'FM', 'voice', 'lin', 0, 1, 0, '%', 'Frequency modulation depth'),
  spec('fmr', 'FM ratio', 'voice', 'enum', 0, FM_RATIOS.length - 1, 3, '', 'Modulator pitch against the note', names(FM_RATIOS)),
  spec('glide', 'Glide', 'voice', 'log', 0.001, 0.6, 0.03, 's', 'Time to slide from one note to the next. On the basses and acid, only into notes marked Slide'),
  spec('env', 'Env amount', 'filter', 'lin', 0, 1, 0, '%', 'How far the envelope opens the filter'),
  spec('fdec', 'Env decay', 'filter', 'log', 0.02, 6, 0.3, 's', 'How fast the filter closes again'),
  spec('track', 'Key follow', 'filter', 'lin', 0, 1, 0.3, '%', 'Higher notes open the filter'),
  // Acid
  spec('acc', 'Accent', 'voice', 'lin', 0, 1, 0.6, '%', 'Extra bite on accented notes'),
  // FX
  spec('tone', 'Tone', 'voice', 'lin', 0, 1, 0.5, '%', 'Dark to bright'),
  spec('motion', 'Motion', 'voice', 'lin', 0, 1, 0.5, '%', 'How far the sweep travels'),
];

export const PARAMS: readonly ParamSpec[] = [...COMMON, ...VOICE];
export const PARAM_IDS: readonly string[] = PARAMS.map((p) => p.id);
const BY_ID = new Map(PARAMS.map((p) => [p.id, p]));
/** Position of each parameter in the engine's flat arrays. */
export const PARAM_INDEX: Record<string, number> = Object.fromEntries(PARAM_IDS.map((id, i) => [id, i]));

const SYNTH_VOICE = ['wave', 'uni', 'det', 'sub', 'noise', 'fm', 'fmr', 'glide', 'drive', 'env', 'fdec', 'track'];
/** Parameters that belong to each instrument, beyond the ones every channel has. */
export const VOICE_PARAMS: Record<ChannelId, readonly string[]> = {
  kick: ['punch', 'sweep', 'click', 'drive'],
  sub: SYNTH_VOICE,
  bass: SYNTH_VOICE,
  rumble: ['tail', 'punch', 'drive'],
  clap: ['spread', 'snap'],
  snare: ['snap', 'punch'],
  chh: ['metal'],
  ohh: ['metal'],
  ride: ['metal'],
  perc: ['model', 'bend'],
  acid: ['wave', 'acc', 'glide', 'drive', 'env', 'fdec', 'track'],
  lead: SYNTH_VOICE,
  arp: SYNTH_VOICE,
  pad: SYNTH_VOICE,
  fx: ['tone', 'motion'],
};

export const COMMON_IDS: readonly string[] = COMMON.map((p) => p.id);
export const paramsFor = (ch: ChannelId): ParamSpec[] =>
  PARAMS.filter((p) => COMMON_IDS.includes(p.id) || VOICE_PARAMS[ch].includes(p.id));

export const MASTER_PARAMS: readonly ParamSpec[] = [
  spec('gain', 'Gain', 'mix', 'lin', -12, 12, 0, 'dB', 'Level into the master chain'),
  spec('low', 'Low', 'eq', 'lin', -12, 12, 0, 'dB', 'Everything below about 120 Hz'),
  spec('mid', 'Mid', 'eq', 'lin', -12, 12, 0, 'dB', 'Around 1 kHz'),
  spec('high', 'High', 'eq', 'lin', -12, 12, 0, 'dB', 'Everything above about 7 kHz'),
  spec('glue', 'Glue', 'comp', 'lin', 0, 1, 0.35, '%', 'Gentle compression over the whole mix'),
  spec('warm', 'Warmth', 'drive', 'lin', 0, 1, 0.2, '%', 'Tape-style saturation'),
  spec('limit', 'Limiter', 'comp', 'lin', 0, 12, 3, 'dB', 'Extra level pushed into the limiter'),
  spec('ceil', 'Ceiling', 'comp', 'lin', -6, -0.1, -1, 'dB', 'Nothing gets louder than this'),
  spec('duckT', 'Sidechain time', 'comp', 'log', 0.04, 0.6, 0.2, 's', 'How long the sidechain takes to recover'),
  spec('revSize', 'Reverb size', 'space', 'lin', 0, 1, 0.55, '%', 'Room size'),
  spec('revDec', 'Reverb decay', 'space', 'log', 0.3, 15, 2.6, 's', 'How long the room rings'),
  spec('revDamp', 'Reverb damping', 'space', 'lin', 0, 1, 0.45, '%', 'Darker tail'),
  spec('revPre', 'Pre-delay', 'space', 'lin', 0, 120, 18, 'ms', 'Gap before the reverb starts'),
  spec('revLvl', 'Reverb level', 'space', 'fader', -60, 6, -4, 'dB', 'Reverb return'),
  spec('dlyT', 'Delay time', 'space', 'enum', 0, DELAY_TIMES.length - 1, 3, '', 'Echo spacing', names(DELAY_TIMES)),
  spec('dlyFb', 'Delay feedback', 'space', 'lin', 0, 0.95, 0.45, '%', 'Number of repeats'),
  spec('dlyTone', 'Delay tone', 'space', 'log', 300, 12000, 3200, 'Hz', 'Repeats get darker than this'),
  spec('dlyLvl', 'Delay level', 'space', 'fader', -60, 6, -4, 'dB', 'Delay return'),
];
export const MASTER_IDS: readonly string[] = MASTER_PARAMS.map((p) => p.id);
export const MASTER_INDEX: Record<string, number> = Object.fromEntries(MASTER_IDS.map((id, i) => [id, i]));
const MASTER_BY_ID = new Map(MASTER_PARAMS.map((p) => [p.id, p]));

export function getParam(id: string): ParamSpec {
  const p = BY_ID.get(id);
  if (!p) throw new Error(`Unknown parameter: ${id}`);
  return p;
}
export function getMasterParam(id: string): ParamSpec {
  const p = MASTER_BY_ID.get(id);
  if (!p) throw new Error(`Unknown master parameter: ${id}`);
  return p;
}
export const hasParam = (id: string): boolean => BY_ID.has(id);
export const hasMasterParam = (id: string): boolean => MASTER_BY_ID.has(id);

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Value to knob position, 0 to 1. */
export function toNorm(p: ParamSpec, value: number): number {
  const v = clamp(value, p.min, p.max);
  if (p.curve === 'log') return Math.log(v / p.min) / Math.log(p.max / p.min);
  if (p.curve === 'fader') return clamp(1 - ((p.max - v) / (p.max - p.min)) ** (1 / 1.5), 0, 1);
  return (v - p.min) / (p.max - p.min);
}

/** Knob position, 0 to 1, to value. */
export function fromNorm(p: ParamSpec, norm: number): number {
  const n = clamp(norm, 0, 1);
  if (p.curve === 'log') return p.min * (p.max / p.min) ** n;
  if (p.curve === 'fader') return p.max - (p.max - p.min) * (1 - n) ** 1.5;
  const v = p.min + (p.max - p.min) * n;
  return p.curve === 'int' || p.curve === 'enum' ? Math.round(v) : v;
}

export function clampParam(p: ParamSpec, value: number): number {
  const v = clamp(Number.isFinite(value) ? value : p.def, p.min, p.max);
  return p.curve === 'int' || p.curve === 'enum' ? Math.round(v) : v;
}

export function formatParam(p: ParamSpec, value: number): string {
  if (p.options) return p.options[Math.round(value)] ?? '';
  switch (p.unit) {
    case 'dB': return value <= p.min + 0.05 && p.curve === 'fader' ? 'Off' : `${value > 0 ? '+' : ''}${value.toFixed(1)} dB`;
    case 'Hz': return value >= 1000 ? `${(value / 1000).toFixed(value >= 10000 ? 1 : 2)} kHz` : value < 10 ? `${value.toFixed(2)} Hz` : `${Math.round(value)} Hz`;
    case 's': return value >= 1 ? `${value.toFixed(2)} s` : value >= 0.1 ? `${Math.round(value * 1000)} ms` : `${(value * 1000).toFixed(1)} ms`;
    case 'ms': return `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;
    case 'st': return `${value > 0 ? '+' : ''}${Math.abs(value - Math.round(value)) < 0.005 ? Math.round(value) : value.toFixed(2)} st`;
    case 'ct': return `${Math.round(value)} ct`;
    case '%': return `${Math.round(value * 100)}%`;
    default:
      if (p.id === 'pan') return Math.abs(value) < 0.005 ? 'Centre' : `${Math.round(Math.abs(value) * 100)}${value < 0 ? 'L' : 'R'}`;
      if (p.id === 'cmpR') return `${value.toFixed(1)}:1`;
      return p.curve === 'int' ? String(Math.round(value)) : value.toFixed(2);
  }
}

/** Where a channel's neutral setting differs from the table: chords do not slide, and sweeps hold their level. */
const OWN_DEFAULTS: Partial<Record<ChannelId, ParamValues>> = { lead: { glide: 0.001 }, arp: { glide: 0.001 }, pad: { glide: 0.001 }, fx: { sus: 1 } };
export const defaultFor = (ch: ChannelId, id: string): number => OWN_DEFAULTS[ch]?.[id] ?? getParam(id).def;
export const defaultParams = (ch: ChannelId): ParamValues =>
  Object.fromEntries(paramsFor(ch).map((p) => [p.id, defaultFor(ch, p.id)]));
export const defaultMaster = (): ParamValues => Object.fromEntries(MASTER_PARAMS.map((p) => [p.id, p.def]));

/** What a sound preset stores. Fader, pan and sends stay with the mix. */
const MIX_ONLY = new Set(['vol', 'pan', 'duck', 'rev', 'dly', 'tune']);
export const isSoundParam = (id: string): boolean => !MIX_ONLY.has(id);
