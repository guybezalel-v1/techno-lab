/** Shared by the tests: small projects, renders and measurements. */
import { CHANNEL_IDS, mapChannels } from '../src/core/types.ts';
import type { ChannelId, Note, ParamValues, Pattern, Section } from '../src/core/types.ts';
import { defaultMaster, defaultParams } from '../src/core/params.ts';
import { BLOCK, Engine } from '../src/dsp/engine.ts';
import type { EngineProject, PlayMode } from '../src/dsp/engine.ts';

export const SR = 44100;

export const note = (t: number, extra: Partial<Note> = {}): Note => ({ t, d: 1, p: 60, v: 0.9, c: 1, ...extra });

export interface Part {
  notes: Note[];
  len?: number;
  params?: ParamValues;
}

/** A loop project with one pattern per channel. Channels that are not named stay silent. */
export function tiny(parts: Partial<Record<ChannelId, Part>>, options: { bpm?: number; swing?: number; master?: ParamValues; sections?: Section[]; seed?: number } = {}): EngineProject {
  const patterns: Record<string, Pattern> = {};
  for (const id of CHANNEL_IDS) patterns[id] = { id, ch: id, name: 'A', len: parts[id]?.len ?? 16, notes: parts[id]?.notes ?? [] };
  return {
    bpm: options.bpm ?? 120, swing: options.swing ?? 0, seed: options.seed ?? 1, patterns, sections: options.sections ?? [], master: { ...defaultMaster(), ...options.master },
    channels: mapChannels((id) => ({ id, preset: '', params: { ...defaultParams(id), ...parts[id]?.params }, mute: false, solo: false, sample: null, slots: [id], sel: id })),
  };
}

export interface Take {
  L: Float32Array;
  R: Float32Array;
  engine: Engine;
}

export function play(project: EngineProject, seconds: number, options: { mode?: PlayMode; from?: number; prepare?: (e: Engine) => void; each?: (e: Engine, block: number) => void } = {}): Take {
  const engine = new Engine(SR);
  engine.load(project);
  options.prepare?.(engine);
  engine.play(options.from ?? 0, options.mode ?? 'loop');
  const blocks = Math.ceil((seconds * SR) / BLOCK);
  const L = new Float32Array(blocks * BLOCK);
  const R = new Float32Array(blocks * BLOCK);
  for (let b = 0; b < blocks; b++) {
    options.each?.(engine, b);
    engine.process(L.subarray(b * BLOCK, (b + 1) * BLOCK), R.subarray(b * BLOCK, (b + 1) * BLOCK), BLOCK);
  }
  return { L, R, engine };
}

export const peak = (x: Float32Array, from = 0, to = x.length): number => {
  let m = 0;
  for (let i = from; i < to; i++) m = Math.max(m, Math.abs(x[i] as number));
  return m;
};
export const rms = (x: Float32Array, from = 0, to = x.length): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += (x[i] as number) ** 2;
  return Math.sqrt(s / Math.max(1, to - from));
};
export const db = (x: number): number => 20 * Math.log10(Math.max(1e-9, x));
export const finite = (x: Float32Array): boolean => x.every(Number.isFinite);

/** Samples at which the signal first rises above a threshold after a quiet stretch. */
export function onsets(x: Float32Array, threshold: number, quiet: number): number[] {
  const out: number[] = [];
  let calm = quiet;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i] as number) > threshold) {
      if (calm >= quiet) out.push(i);
      calm = 0;
    } else calm++;
  }
  return out;
}

/** How different two signals are, relative to their level: 0 is identical, 1 is a different sound. */
export function difference(a: Take, b: Take): number {
  let d = 0;
  let s = 0;
  for (const side of ['L', 'R'] as const) {
    const x = a[side];
    const y = b[side];
    for (let i = 0; i < x.length; i++) {
      d += ((x[i] as number) - (y[i] as number)) ** 2;
      s += (x[i] as number) ** 2 + (y[i] as number) ** 2;
    }
  }
  return s ? Math.sqrt((2 * d) / s) : 0;
}

/** Level at one frequency, by correlation with a sine. */
export function tone(x: Float32Array, hz: number, from = 0, to = x.length): number {
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - from)) / (to - from));
    re += (x[i] as number) * w * Math.cos((2 * Math.PI * hz * i) / SR);
    im += (x[i] as number) * w * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return (4 * Math.hypot(re, im)) / (to - from);
}
