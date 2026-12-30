/** Messages between the app and the audio thread. Everything here is plain data. */
import type { Channel, ChannelId, ParamValues, Pattern, Section } from '../core/types.ts';
import type { Engine, EngineProject, PlayMode } from '../dsp/engine.ts';
import { SynthVoice } from '../dsp/synths.ts';
import type { PerfState } from '../dsp/perf.ts';

export type ToEngine =
  | { t: 'load'; project: EngineProject }
  | { t: 'globals'; bpm: number; swing: number; seed: number }
  | { t: 'pattern'; pattern: Pattern }
  | { t: 'dropPattern'; id: string }
  | { t: 'channel'; channel: Channel }
  | { t: 'param'; ch: ChannelId; id: string; value: number }
  | { t: 'master'; values: ParamValues }
  | { t: 'sections'; sections: Section[] }
  | { t: 'play'; from: number; mode: PlayMode }
  | { t: 'stop' }
  | { t: 'seek'; to: number }
  | { t: 'mode'; mode: PlayMode }
  | { t: 'loop'; on: boolean; start: number; end: number }
  /** `base` is the step where the patterns are taken to have begun; without it they start when launched. */
  /** `base` is the step where the patterns are taken to have begun; without it they start when launched. */
  | { t: 'launch'; patterns: Partial<Record<ChannelId, string | null>>; now?: boolean; base?: number }
  | { t: 'quantize'; steps: number }
  | { t: 'perf'; state: Partial<PerfState> }
  | { t: 'audition'; ch: ChannelId; pitch: number; velocity: number; steps: number }
  | { t: 'sample'; id: string; sr: number; L: Float32Array; R: Float32Array }
  | { t: 'dropSample'; id: string }
  | { t: 'eco'; on: boolean };

export interface EngineState {
  t: 'state';
  /** Audio clock time that `pos` belongs to. */
  time: number;
  pos: number;
  playing: boolean;
  ended: boolean;
  mode: PlayMode;
  /** Peak per channel since the last message. */
  peaks: Float32Array;
  /** Notes started per channel since the last message. */
  hits: Uint8Array;
  /** Compressor gain reduction per channel, dB. */
  reductions: Float32Array;
  outL: number;
  outR: number;
  limiting: number;
  /** Share of the available time spent rendering, 0 to 1. */
  load: number;
  live: { playing: (string | null)[]; queued: (string | null | undefined)[] } | null;
}

export function handle(engine: Engine, m: ToEngine): void {
  switch (m.t) {
    case 'load': return engine.load(m.project);
    case 'globals': return engine.setGlobals(m.bpm, m.swing, m.seed);
    case 'pattern': return engine.setPattern(m.pattern);
    case 'dropPattern': return engine.removePattern(m.id);
    case 'channel': return engine.setChannel(m.channel);
    case 'param': return engine.setParam(m.ch, m.id, m.value);
    case 'master': return engine.setMaster(m.values);
    case 'sections': return engine.setSections(m.sections);
    case 'play': return engine.play(m.from, m.mode);
    case 'stop': return engine.stop();
    case 'seek': return engine.seek(m.to);
    case 'mode': return engine.setMode(m.mode);
    case 'loop':
      engine.loop = { on: m.on, start: m.start, end: m.end };
      return;
    case 'launch':
      for (const [ch, id] of Object.entries(m.patterns)) engine.launch(ch as ChannelId, id ?? null, m.now, m.base);
      return;
    case 'quantize':
      engine.quantize = m.steps;
      return;
    case 'perf': return engine.setPerf(m.state);
    case 'audition': return engine.audition(m.ch, m.pitch, m.velocity, m.steps);
    case 'sample': return engine.setSampleData(m.id, { sr: m.sr, L: m.L, R: m.R });
    case 'dropSample': return engine.setSampleData(m.id, null);
    case 'eco':
      SynthVoice.maxUnison = m.on ? 3 : 7;
      return;
  }
}

/** Snapshot for the UI. Resets the peak and hit counters. */
export function report(engine: Engine, time: number, load: number): EngineState {
  const n = engine.strips.length;
  const peaks = new Float32Array(n);
  const hits = new Uint8Array(n);
  const reductions = new Float32Array(n);
  engine.strips.forEach((s, i) => {
    peaks[i] = s.peak;
    hits[i] = Math.min(255, s.hits);
    reductions[i] = s.reduction;
    s.peak = 0;
    s.hits = 0;
  });
  const state: EngineState = {
    t: 'state', time, pos: engine.position, playing: engine.playing, ended: engine.ended, mode: engine.mode, peaks, hits, reductions,
    outL: engine.peakL, outR: engine.peakR, limiting: engine.limiting, load, live: engine.mode === 'live' ? engine.liveState() : null,
  };
  engine.peakL = engine.peakR = 0;
  engine.ended = false;
  return state;
}
