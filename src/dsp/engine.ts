/**
 * The studio's sound engine: sequencer, instruments, mixer and master chain in one object.
 * It has no idea whether it runs in an AudioWorklet, a Worker or a Node test. Ask it for the next
 * block of samples and it works out which notes fall inside, down to the sample.
 */
import { CELL_STEPS, CHANNEL_IDS, CHANNELS, STEPS_PER_BAR } from '../core/types.ts';
import type { AutoPoint, Channel, ChannelId, ParamValues, Pattern, Section } from '../core/types.ts';
import { DELAY_TIMES, getMasterParam, MASTER_IDS, MASTER_INDEX as M, PARAM_INDEX as I } from '../core/params.ts';
import { chancePasses, swingPoint, swingUnwarp, swingWarp, heldLength } from '../core/timing.ts';
import { clamp, dbToGain, soft } from './basics.ts';
import { Band, Compressor, Delay, Limiter, Reverb } from './effects.ts';
import { PerfFx, PERF_OFF } from './perf.ts';
import type { PerfState } from './perf.ts';
import { BLOCK, Strip } from './strip.ts';
import type { SampleData } from './fx-voices.ts';

export { BLOCK };
export type PlayMode = 'loop' | 'song' | 'live';

/** The parts of a project the engine needs. */
export interface EngineProject {
  bpm: number;
  swing: number;
  seed: number;
  channels: Record<ChannelId, Channel>;
  patterns: Record<string, Pattern>;
  sections: Section[];
  master: ParamValues;
}

interface Compiled {
  len: number;
  n: number;
  t: Float64Array;
  d: Float64Array;
  p: Float64Array;
  v: Float64Array;
  c: Float64Array;
  f: Uint8Array;
}

interface Cell {
  start: number;
  end: number;
  base: number;
  section: number;
  pat: (Compiled | null)[];
}

interface Lane {
  strip: number;
  param: number;
  points: AutoPoint[];
}

interface CompiledSection {
  start: number;
  end: number;
  lanes: Lane[];
}

const NCH = CHANNEL_IDS.length;
const KICK = CHANNEL_IDS.indexOf('kick');
const CHH = CHANNEL_IDS.indexOf('chh');
const OHH = CHANNEL_IDS.indexOf('ohh');
const MASTER_SPECS = MASTER_IDS.map((id) => getMasterParam(id));

function compile(p: Pattern): Compiled {
  const notes = p.notes.filter((n) => n.t >= 0 && n.t < p.len).sort((a, b) => a.t - b.t || a.p - b.p);
  const n = notes.length;
  const out: Compiled = {
    len: Math.max(1, p.len), n, t: new Float64Array(n), d: new Float64Array(n), p: new Float64Array(n),
    v: new Float64Array(n), c: new Float64Array(n), f: new Uint8Array(n),
  };
  const mono = CHANNELS[p.ch].kind === 'mono';
  notes.forEach((note, i) => {
    out.t[i] = note.t;
    out.d[i] = heldLength(notes, i, p.len, mono);
    out.p[i] = note.p;
    out.v[i] = note.v;
    out.c[i] = note.c;
    out.f[i] = (note.a ? 1 : 0) | (note.s ? 2 : 0);
  });
  return out;
}

export class Engine {
  readonly sr: number;
  readonly strips: Strip[];
  /** Samples of delay added by the limiter. */
  readonly latency: number;
  playing = false;
  mode: PlayMode = 'loop';
  bpm = 130;
  /** True once the song has reached its end and stopped by itself. */
  ended = false;
  /** Louder of the two sides since the meters were last read. */
  peakL = 0;
  peakR = 0;
  /** When set, each strip's output and the two returns are copied here for stem export. */
  stems: { L: Float32Array; R: Float32Array }[] | null = null;

  private seed = 1;
  private swing = 0.5;
  private readonly master = new Float64Array(MASTER_IDS.length);
  private readonly masterE = new Float64Array(MASTER_IDS.length);
  private readonly masterA = new Float64Array(MASTER_IDS.length);
  private patterns = new Map<string, Compiled>();
  private rawSections: Section[] = [];
  private rawChannels: Record<ChannelId, Channel> | null = null;
  private cells: Cell[] = [];
  private sections: CompiledSection[] = [];
  private songEnd = 0;
  private samples = new Map<string, SampleData>();

  private readonly loopPat: (Compiled | null)[] = new Array<Compiled | null>(NCH).fill(null);
  private readonly livePat: (string | null)[] = new Array<string | null>(NCH).fill(null);
  private readonly liveBase = new Float64Array(NCH);
  private readonly liveNext: (string | null | undefined)[] = new Array<string | null | undefined>(NCH).fill(undefined);
  /** Launch quantisation in steps. */
  quantize = STEPS_PER_BAR;
  loop = { on: false, start: 0, end: 0 };

  // The musical position is worked out from the sample clock, never accumulated, so it cannot drift.
  private clock = 0;
  private anchorClock = 0;
  private anchorPos = 0;
  private needChase = false;

  private duckEnv = 0;
  private duckT = 1e9;
  private readonly duck = new Float32Array(BLOCK);
  private readonly revL = new Float32Array(BLOCK);
  private readonly revR = new Float32Array(BLOCK);
  private readonly dlyL = new Float32Array(BLOCK);
  private readonly dlyR = new Float32Array(BLOCK);
  private readonly wetL = new Float32Array(BLOCK);
  private readonly wetR = new Float32Array(BLOCK);
  private readonly reverb: Reverb;
  private readonly delay: Delay;
  private readonly low = new Band();
  private readonly mid = new Band();
  private readonly high = new Band();
  private readonly glue = new Compressor();
  private readonly limiter: Limiter;
  private readonly perf: PerfFx;
  private echo = 0;
  private wash = 0;
  private masterFresh = true;
  private masterGain = 1;

  constructor(sr: number) {
    this.sr = sr;
    this.strips = CHANNEL_IDS.map((id) => new Strip(id, sr));
    this.reverb = new Reverb(sr);
    this.delay = new Delay(sr);
    this.limiter = new Limiter(sr);
    this.latency = this.limiter.latency;
    this.perf = new PerfFx(sr);
    MASTER_SPECS.forEach((p, i) => (this.master[i] = this.masterE[i] = p.def));
  }

  // ---------------------------------------------------------------- project

  load(p: EngineProject): void {
    this.bpm = p.bpm;
    this.seed = p.seed;
    this.swing = swingPoint(p.swing);
    this.patterns = new Map(Object.values(p.patterns).map((x) => [x.id, compile(x)]));
    this.setMaster(p.master);
    this.setChannels(p.channels);
    this.setSections(p.sections);
  }
  setGlobals(bpm: number, swing: number, seed: number): void {
    if (bpm !== this.bpm) {
      const pos = this.position;
      this.bpm = bpm;
      this.anchor(pos, this.clock);
    }
    this.swing = swingPoint(swing);
    this.seed = seed;
  }
  setPattern(p: Pattern): void {
    this.patterns.set(p.id, compile(p));
    this.relink();
  }
  removePattern(id: string): void {
    this.patterns.delete(id);
    this.relink();
  }
  setSections(sections: Section[]): void {
    this.rawSections = sections;
    this.cells = [];
    this.sections = [];
    let start = 0;
    sections.forEach((s, index) => {
      const total = s.bars * STEPS_PER_BAR;
      for (let k = 0, c = 0; k < total; k += CELL_STEPS, c++) {
        this.cells.push({
          start: start + k,
          end: start + Math.min(total, k + CELL_STEPS),
          base: start,
          section: index,
          pat: CHANNEL_IDS.map((id) => {
            const key = s.cells[id]?.[c];
            return (key && this.patterns.get(key)) || null;
          }),
        });
      }
      const lanes: Lane[] = [];
      for (const [key, points] of Object.entries(s.auto)) {
        const [target, param] = key.split('.') as [string, string];
        const strip = target === 'master' ? -1 : CHANNEL_IDS.indexOf(target as ChannelId);
        const pi = strip === -1 && target === 'master' ? M[param] : I[param];
        if (pi === undefined || (strip < 0 && target !== 'master') || !points.length) continue;
        lanes.push({ strip, param: pi, points: points.slice().sort((a, b) => a.x - b.x) });
      }
      this.sections.push({ start, end: start + total, lanes });
      start += total;
    });
    this.songEnd = start;
  }
  setChannels(channels: Record<ChannelId, Channel>): void {
    this.rawChannels = channels;
    for (const id of CHANNEL_IDS) this.setChannel(channels[id]);
  }
  setChannel(c: Channel): void {
    const strip = this.strips[CHANNEL_IDS.indexOf(c.id)]!;
    if (this.rawChannels) this.rawChannels = { ...this.rawChannels, [c.id]: c };
    for (const [id, v] of Object.entries(c.params)) {
      const i = I[id];
      if (i !== undefined) strip.P[i] = v;
    }
    strip.mute = c.mute;
    strip.solo = c.solo;
    strip.setSample((c.sample && this.samples.get(c.sample)) || null);
    this.loopPat[strip.index] = this.patterns.get(c.sel) ?? null;
  }
  setParam(ch: ChannelId, id: string, value: number): void {
    const i = I[id];
    if (i !== undefined) this.strips[CHANNEL_IDS.indexOf(ch)]!.P[i] = value;
  }
  setMaster(values: ParamValues): void {
    for (const [id, v] of Object.entries(values)) this.setMasterParam(id, v);
  }
  setMasterParam(id: string, value: number): void {
    const i = M[id];
    if (i !== undefined) this.master[i] = value;
  }
  setSampleData(id: string, data: SampleData | null): void {
    if (data) this.samples.set(id, data);
    else this.samples.delete(id);
    if (this.rawChannels) for (const c of Object.values(this.rawChannels)) if (c.sample === id) this.setChannel(c);
  }
  private relink(): void {
    this.setSections(this.rawSections);
    if (this.rawChannels) for (const id of CHANNEL_IDS) this.loopPat[CHANNEL_IDS.indexOf(id)] = this.patterns.get(this.rawChannels[id].sel) ?? null;
  }

  // -------------------------------------------------------------- transport

  /** Position in sixteenth-note steps. */
  get position(): number {
    return this.playing ? this.anchorPos + (this.clock - this.anchorClock) * this.stepsPerSample : this.anchorPos;
  }
  get stepsPerSample(): number {
    return (this.bpm * 4) / 60 / this.sr;
  }
  get length(): number {
    return this.songEnd;
  }
  private anchor(pos: number, clock: number): void {
    this.anchorPos = pos;
    this.anchorClock = clock;
  }
  play(from: number, mode: PlayMode = this.mode): void {
    this.mode = mode;
    this.ended = false;
    for (const s of this.strips) s.killAll();
    this.playing = true;
    this.anchor(Math.max(0, from), this.clock);
    this.needChase = true;
  }
  stop(): void {
    if (this.playing) this.anchorPos = this.position;
    this.playing = false;
    for (const s of this.strips) s.releaseAll();
  }
  seek(pos: number): void {
    const was = this.playing;
    if (was) for (const s of this.strips) s.killAll();
    this.anchor(Math.max(0, pos), this.clock);
    this.needChase = was;
  }
  setMode(mode: PlayMode): void {
    if (mode === this.mode) return;
    const pos = this.position;
    this.mode = mode;
    if (this.playing) {
      for (const s of this.strips) s.killAll();
      this.anchor(mode === 'song' && this.songEnd > 0 ? pos % this.songEnd : pos, this.clock);
      this.needChase = true;
    }
  }
  /** Queue a pattern (or silence) on a channel. It starts on the next quantise boundary. */
  launch(ch: ChannelId, pattern: string | null, now = false, base?: number): void {
    const i = CHANNEL_IDS.indexOf(ch);
    if (now || !this.playing) {
      this.livePat[i] = pattern;
      this.liveBase[i] = base ?? (this.playing ? Math.floor(this.position) : 0);
      this.liveNext[i] = undefined;
    } else this.liveNext[i] = pattern;
  }
  liveState(): { playing: (string | null)[]; queued: (string | null | undefined)[] } {
    return { playing: this.livePat.slice(), queued: this.liveNext.slice() };
  }
  setPerf(state: Partial<PerfState>): void {
    this.perf.state = { ...this.perf.state, ...state };
  }
  resetPerf(): void {
    this.perf.state = { ...PERF_OFF };
  }
  /** Play one note by hand, whether or not the transport runs. */
  audition(ch: ChannelId, pitch: number, velocity: number, steps: number): void {
    this.strips[CHANNEL_IDS.indexOf(ch)]!.push(0, pitch, velocity, Math.max(1, steps / this.stepsPerSample), false, false);
  }

  // ------------------------------------------------------------- sequencing

  private emit(strip: Strip, pat: Compiled, i: number, off: number, gateSteps: number): void {
    const f = pat.f[i]!;
    strip.push(off, pat.p[i]!, pat.v[i]!, Math.max(16, gateSteps / this.stepsPerSample), (f & 1) !== 0, (f & 2) !== 0);
  }

  /** Trigger the notes of one pattern whose written time falls in [q0, q1). */
  private notes(strip: Strip, pat: Compiled, base: number, q0: number, q1: number, p0: number, offset: number, limit: number): void {
    const { len, n, t, d, c } = pat;
    if (!n || q1 <= q0) return;
    const sps = this.stepsPerSample;
    const from = q0 - base;
    const to = q1 - base;
    for (let cycle = Math.floor(from / len); cycle * len < to; cycle++) {
      const shift = cycle * len;
      for (let i = 0; i < n; i++) {
        const at = shift + t[i]!;
        if (at < from) continue;
        if (at >= to) break;
        if (!chancePasses(this.seed, strip.index, base + at, c[i]!)) continue;
        const time = swingWarp(base + at, this.swing);
        const off = clamp(offset + Math.round((time - p0) / sps), offset, limit);
        this.emit(strip, pat, i, off, swingWarp(base + at + d[i]!, this.swing) - time);
      }
    }
  }

  /** Collect events for real positions [p0, p1), which start at sample `offset` of this block. */
  private collect(p0: number, p1: number, offset: number, limit: number): void {
    const q0 = swingUnwarp(p0, this.swing);
    const q1 = swingUnwarp(p1, this.swing);
    if (this.mode === 'song') {
      const cells = this.cells;
      for (let k = this.cellAt(q0); k < cells.length && cells[k]!.start < q1; k++) {
        const cell = cells[k]!;
        const a = Math.max(q0, cell.start);
        const b = Math.min(q1, cell.end);
        for (let ch = 0; ch < NCH; ch++) {
          const pat = cell.pat[ch];
          if (pat) this.notes(this.strips[ch]!, pat, cell.base, a, b, p0, offset, limit);
        }
      }
      return;
    }
    for (let ch = 0; ch < NCH; ch++) {
      const pat = this.mode === 'loop' ? this.loopPat[ch] : this.livePattern(ch);
      if (pat) this.notes(this.strips[ch]!, pat, this.mode === 'loop' ? 0 : this.liveBase[ch]!, q0, q1, p0, offset, limit);
    }
  }
  private livePattern(ch: number): Compiled | null {
    const id = this.livePat[ch];
    return (id && this.patterns.get(id)) || null;
  }
  private cellAt(pos: number): number {
    let lo = 0;
    let hi = this.cells.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cells[mid]!.end <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Starting in the middle of a held chord should sound it: find long notes already under way. */
  private chase(pos: number, offset: number): void {
    const q = swingUnwarp(pos, this.swing);
    for (let ch = 0; ch < NCH; ch++) {
      const id = CHANNEL_IDS[ch]!;
      const kind = CHANNELS[id].kind;
      if (kind !== 'poly' && kind !== 'mono') continue;
      let pat: Compiled | null = null;
      let base = 0;
      if (this.mode === 'song') {
        const cell = this.cells[this.cellAt(q)];
        if (cell && cell.start <= q) {
          pat = cell.pat[ch] ?? null;
          base = cell.base;
        }
      } else if (this.mode === 'loop') pat = this.loopPat[ch] ?? null;
      else {
        pat = this.livePattern(ch);
        base = this.liveBase[ch]!;
      }
      if (!pat) continue;
      const local = (((q - base) % pat.len) + pat.len) % pat.len;
      for (let i = 0; i < pat.n; i++) {
        const gone = local - pat.t[i]!;
        const left = pat.d[i]! - gone;
        if (gone > 0.01 && pat.d[i]! > 2 && left > 0.5) this.emit(this.strips[ch]!, pat, i, offset, left);
      }
    }
  }

  private schedule(n: number): void {
    const sps = this.stepsPerSample;
    let done = 0;
    let guard = 0;
    while (done < n && this.playing && guard++ < 16) {
      const p0 = this.anchorPos + (this.clock + done - this.anchorClock) * sps;
      if (this.needChase) {
        this.needChase = false;
        this.chase(p0, done);
      }
      let edge = Infinity;
      let action: 'loop' | 'end' | 'launch' | null = null;
      if (this.mode === 'song') {
        if (this.loop.on && this.loop.end > this.loop.start && p0 < this.loop.end) {
          edge = this.loop.end;
          action = 'loop';
        } else {
          edge = this.songEnd;
          action = 'end';
        }
      } else if (this.mode === 'live' && this.liveNext.some((x) => x !== undefined)) {
        edge = Math.ceil(p0 / this.quantize - 1e-7) * this.quantize;
        action = 'launch';
      }
      const p1 = p0 + (n - done) * sps;
      if (p1 < edge) {
        this.collect(p0, p1, done, n - 1);
        return;
      }
      const k = clamp(Math.ceil((edge - p0) / sps - 1e-7), 0, n - done);
      if (k > 0) this.collect(p0, edge, done, done + k - 1);
      done += k;
      if (action === 'loop') {
        for (const s of this.strips) if (CHANNELS[s.id].kind !== 'drum') s.releaseAll();
        this.anchor(this.loop.start, this.clock + done);
        this.needChase = true;
      } else if (action === 'end') {
        this.anchorPos = this.songEnd;
        this.playing = false;
        this.ended = true;
        for (const s of this.strips) s.releaseAll();
      } else {
        this.anchor(edge, this.clock + done);
        for (let ch = 0; ch < NCH; ch++) {
          const next = this.liveNext[ch];
          if (next === undefined) continue;
          this.livePat[ch] = next;
          this.liveBase[ch] = edge;
          this.liveNext[ch] = undefined;
          if (CHANNELS[CHANNEL_IDS[ch]!].kind !== 'drum') this.strips[ch]!.releaseAll();
        }
      }
    }
  }

  private automate(pos: number): void {
    for (const s of this.strips) {
      if (s.automated) s.A.fill(0);
      s.automated = false;
    }
    this.masterA.fill(0);
    if (this.mode !== 'song' || !this.playing) return;
    for (const s of this.sections) {
      if (pos < s.start || pos >= s.end) continue;
      const x = (pos - s.start) / (s.end - s.start);
      for (const lane of s.lanes) {
        const y = evalPoints(lane.points, x);
        if (lane.strip < 0) this.masterA[lane.param] = y;
        else {
          const strip = this.strips[lane.strip]!;
          strip.A[lane.param] = y;
          strip.automated = true;
        }
      }
      return;
    }
  }

  // ----------------------------------------------------------------- render

  /** Fill n samples, at most BLOCK. */
  process(outL: Float32Array, outR: Float32Array, n: number): void {
    const { strips, duck, revL, revR, dlyL, dlyR, wetL, wetR } = this;
    const pos = this.playing ? this.anchorPos + (this.clock - this.anchorClock) * this.stepsPerSample : this.anchorPos + (this.clock % 1e9) * this.stepsPerSample;
    const sps = this.stepsPerSample;

    this.automate(pos);
    if (this.playing) this.schedule(n);
    for (const s of strips) s.update();
    this.updateMaster();
    const E = this.masterE;

    let anySolo = false;
    for (const s of strips) if (s.solo) anySolo = true;
    const audible = (s: Strip): boolean => !s.mute && (!anySolo || s.solo);

    // A closed hat chokes the open one.
    const ch = strips[CHH]!;
    if (ch.count > 0) strips[OHH]!.killAll();

    this.renderDuck(strips[KICK]!, audible(strips[KICK]!), n, E[M.duckT!]!);

    outL.fill(0, 0, n);
    outR.fill(0, 0, n);
    revL.fill(0, 0, n);
    revR.fill(0, 0, n);
    dlyL.fill(0, 0, n);
    dlyR.fill(0, 0, n);
    for (const s of strips) {
      s.process(n, pos, sps, audible(s), duck, outL, outR, revL, revR, dlyL, dlyR, 1, 1);
      if (this.stems) {
        const st = this.stems[s.index]!;
        st.L.set(n === BLOCK ? s.L : s.L.subarray(0, n));
        st.R.set(n === BLOCK ? s.R : s.R.subarray(0, n));
      }
    }

    // Live throws feed the whole mix into the sends.
    const ps = this.perf.state;
    if (ps.echo > 0 || ps.wash > 0 || this.echo > 0.001 || this.wash > 0.001) {
      for (let i = 0; i < n; i++) {
        this.echo += (ps.echo - this.echo) * 0.0015;
        this.wash += (ps.wash - this.wash) * 0.0015;
        dlyL[i]! += outL[i]! * this.echo * 0.8;
        dlyR[i]! += outR[i]! * this.echo * 0.8;
        revL[i]! += outL[i]! * this.wash * 0.7;
        revR[i]! += outR[i]! * this.wash * 0.7;
      }
    }

    wetL.fill(0, 0, n);
    wetR.fill(0, 0, n);
    const step = 60 / this.bpm / 4;
    const fb = Math.min(0.95, E[M.dlyFb!]! + ps.echo * 0.3);
    this.delay.process(dlyL, dlyR, wetL, wetR, n, DELAY_TIMES[E[M.dlyT!]! | 0]![1] * step, fb, E[M.dlyTone!]!, 1);
    const dl = dbToGain(E[M.dlyLvl!]!);
    for (let i = 0; i < n; i++) {
      // Echoes sit in the same room as everything else.
      revL[i]! += wetL[i]! * 0.22;
      revR[i]! += wetR[i]! * 0.22;
      wetL[i]! *= dl;
      wetR[i]! *= dl;
      outL[i]! += wetL[i]!;
      outR[i]! += wetR[i]!;
    }
    if (this.stems) {
      this.stems[NCH]!.L.set(wetL.subarray(0, n));
      this.stems[NCH]!.R.set(wetR.subarray(0, n));
    }
    wetL.fill(0, 0, n);
    wetR.fill(0, 0, n);
    this.reverb.process(revL, revR, wetL, wetR, n, E[M.revSize!]!, E[M.revDec!]!, E[M.revDamp!]!, E[M.revPre!]!, dbToGain(E[M.revLvl!]!) * 2.4);
    for (let i = 0; i < n; i++) {
      // The room breathes with the kick, a little.
      const g = 1 - duck[i]! * 0.35;
      wetL[i]! *= g;
      wetR[i]! *= g;
      outL[i]! += wetL[i]!;
      outR[i]! += wetR[i]!;
    }
    if (this.stems) {
      this.stems[NCH + 1]!.L.set(wetL.subarray(0, n));
      this.stems[NCH + 1]!.R.set(wetR.subarray(0, n));
    }

    this.perf.process(outL, outR, n, pos, sps);
    this.renderMaster(outL, outR, n);
    this.clock += n;
  }

  private updateMaster(): void {
    const k = this.masterFresh ? 1 : 0.25;
    this.masterFresh = false;
    for (let i = 0; i < this.master.length; i++) {
      const p = MASTER_SPECS[i]!;
      let t = this.master[i]!;
      const a = this.masterA[i]!;
      if (a !== 0) t = p.curve === 'log' ? clamp(t * (p.max / p.min) ** a, p.min, p.max) : clamp(t + a * (p.max - p.min), p.min, p.max);
      if (p.curve === 'enum') this.masterE[i] = Math.round(t);
      else this.masterE[i]! += (t - this.masterE[i]!) * k;
    }
  }

  private renderDuck(kick: Strip, audible: boolean, n: number, seconds: number): void {
    const { duck, sr } = this;
    const hold = 0.018 * sr;
    const len = seconds * sr;
    const on = audible && kick.E[I.vol!]! > -50;
    let next = 0;
    for (let i = 0; i < n; i++) {
      if (on && next < kick.count && i >= kick.evOff[next]!) {
        this.duckT = 0;
        next++;
      }
      const x = (this.duckT - hold) / len;
      const want = x <= 0 ? 1 : x >= 1 ? 0 : (1 - x) * (1 - x * x);
      // A 1.5 ms approach keeps the gain change free of clicks.
      this.duckEnv += (want - this.duckEnv) * (want > this.duckEnv ? 0.018 : 0.2);
      duck[i] = this.duckEnv;
      this.duckT++;
    }
  }

  private renderMaster(L: Float32Array, R: Float32Array, n: number): void {
    const { masterE: E, sr } = this;
    const g1 = dbToGain(E[M.gain!]!);
    const dg = (g1 - this.masterGain) / n;
    for (let i = 0; i < n; i++) {
      this.masterGain += dg;
      L[i]! *= this.masterGain;
      R[i]! *= this.masterGain;
    }
    this.low.lowShelf(110, E[M.low!]!, sr);
    this.mid.bell(1000, E[M.mid!]!, 0.6, sr);
    this.high.highShelf(7000, E[M.high!]!, sr);
    this.low.process(L, R, n);
    this.mid.process(L, R, n);
    this.high.process(L, R, n);

    const glue = E[M.glue!]!;
    if (glue > 0.01) this.glue.process(L, R, n, sr, -5 - glue * 15, 1.6 + glue * 1.4, 28, 160, glue * 3.2);
    const warm = E[M.warm!]!;
    if (warm > 0.005) {
      const pre = 1 + warm * 1.6;
      const post = 1 / (1 + warm * 1.05);
      for (let i = 0; i < n; i++) {
        L[i] = soft(L[i]! * pre) * post;
        R[i] = soft(R[i]! * pre) * post;
      }
    }
    const push = dbToGain(E[M.limit!]!);
    for (let i = 0; i < n; i++) {
      L[i]! *= push;
      R[i]! *= push;
    }
    this.limiter.process(L, R, n, sr, dbToGain(E[M.ceil!]!));
    let { peakL, peakR } = this;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(L[i]!);
      const b = Math.abs(R[i]!);
      if (a > peakL) peakL = a;
      if (b > peakR) peakR = b;
    }
    this.peakL = peakL;
    this.peakR = peakR;
  }
  get limiting(): number {
    return this.limiter.reduction;
  }
}

function evalPoints(points: readonly AutoPoint[], x: number): number {
  const n = points.length;
  const first = points[0]!;
  if (x <= first.x) return first.y;
  for (let i = 1; i < n; i++) {
    const b = points[i]!;
    if (x < b.x) {
      const a = points[i - 1]!;
      return a.y + ((b.y - a.y) * (x - a.x)) / Math.max(1e-6, b.x - a.x);
    }
  }
  return points[n - 1]!.y;
}
