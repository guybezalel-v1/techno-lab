/**
 * Owns the AudioContext and talks to the engine. The app only ever sees this class: it does not know whether
 * the engine runs in an AudioWorklet or, on browsers without one, in a worker that streams audio blocks.
 */
import workletUrl from './worklet.ts?worker&url';
import LabWorker from './worker.ts?worker';
import type { Project } from '../core/types.ts';
import { stepSeconds } from '../core/timing.ts';
import type { SampleData } from '../dsp/fx-voices.ts';
import { diffProject, forEngine } from './sync.ts';
import type { EngineState, ToEngine } from './protocol.ts';
import type { LiveReply, LiveRequest } from './worker.ts';

export type Driver = 'worklet' | 'stream';

interface Backend {
  post(m: ToEngine): void;
  dispose(): void;
}

/** Audio blocks made in a worker and queued on the audio clock. */
class StreamBackend implements Backend {
  private readonly worker: Worker;
  private readonly ctx: AudioContext;
  private readonly out: AudioNode;
  private next: number;
  private waiting = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private static readonly FRAMES = 4096;
  private static readonly AHEAD = 0.28;

  constructor(ctx: AudioContext, out: AudioNode, onState: (s: EngineState) => void) {
    this.ctx = ctx;
    this.out = out;
    this.next = ctx.currentTime + 0.12;
    this.worker = new LabWorker();
    this.worker.onmessage = (e: MessageEvent<LiveReply>): void => {
      this.waiting--;
      const { L, R, states } = e.data;
      const at = (states[0]?.time ?? this.next) - (8 * 128) / ctx.sampleRate;
      const buffer = ctx.createBuffer(2, L.length, ctx.sampleRate);
      buffer.copyToChannel(L as Float32Array<ArrayBuffer>, 0);
      buffer.copyToChannel(R as Float32Array<ArrayBuffer>, 1);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(this.out);
      node.start(Math.max(ctx.currentTime, at));
      for (const s of states) onState(s);
      this.pump();
    };
    this.send({ live: 'start', sr: ctx.sampleRate });
    // The timer only keeps the queue topped up; every block is placed by the audio clock.
    this.timer = setInterval(() => this.pump(), 60);
    this.pump();
  }
  private send(m: LiveRequest): void {
    this.worker.postMessage(m);
  }
  private pump(): void {
    if (this.ctx.state !== 'running') return;
    if (this.next < this.ctx.currentTime + 0.01) this.next = this.ctx.currentTime + 0.12;
    while (this.next < this.ctx.currentTime + StreamBackend.AHEAD && this.waiting < 4) {
      this.waiting++;
      this.send({ live: 'pull', frames: StreamBackend.FRAMES, time: this.next });
      this.next += StreamBackend.FRAMES / this.ctx.sampleRate;
    }
  }
  post(message: ToEngine): void {
    this.send({ live: 'send', message });
  }
  dispose(): void {
    clearInterval(this.timer);
    this.worker.terminate();
  }
}

const QUIET: EngineState = {
  t: 'state', time: 0, pos: 0, playing: false, ended: false, mode: 'loop', peaks: new Float32Array(15), hits: new Uint8Array(15), reductions: new Float32Array(15),
  outL: 0, outR: 0, limiting: 0, load: 0, live: null,
};

export class AudioHost {
  ctx: AudioContext | null = null;
  driver: Driver | null = null;
  /** The newest report that has become audible. */
  state: EngineState = QUIET;
  scope: AnalyserNode | null = null;
  spectrum: AnalyserNode | null = null;
  onEnded: (() => void) | null = null;
  onStateChange: ((running: boolean) => void) | null = null;
  /** Called for every report, for meters and lights that must not miss a hit. */
  readonly listeners = new Set<(s: EngineState) => void>();

  private backend: Backend | null = null;
  private volume: GainNode | null = null;
  private level = 1;
  private starting: Promise<void> | null = null;
  private queue: EngineState[] = [];
  private project: Project | null = null;
  private bpm = 130;
  private readonly samples = new Map<string, SampleData>();

  get ready(): boolean {
    return this.backend !== null;
  }

  /**
   * Create the audio graph. Must be called from a click or key press the first time, because browsers
   * keep audio silent until the person has interacted with the page.
   */
  start(project: Project): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running') void this.ctx.resume();
    this.starting ??= this.open(project).catch((e: unknown) => {
      this.starting = null;
      throw e;
    });
    return this.starting;
  }

  private async open(project: Project): Promise<void> {
    const Ctx = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) throw new Error('This browser has no Web Audio support. Use a current version of Chrome, Edge, Firefox or Safari.');
    // On iPhones this lets music play even when the ring switch is set to silent.
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) {
      try {
        session.type = 'playback';
      } catch {
        // Not every version accepts this. The app still plays, just muted by the switch.
      }
    }
    const ctx = new Ctx({ latencyHint: 'balanced' });
    this.ctx = ctx;
    const resumed = ctx.resume();
    ctx.onstatechange = (): void => this.onStateChange?.(ctx.state === 'running');

    const volume = ctx.createGain();
    volume.gain.value = this.level;
    const scope = ctx.createAnalyser();
    scope.fftSize = 2048;
    const spectrum = ctx.createAnalyser();
    spectrum.fftSize = 8192;
    spectrum.smoothingTimeConstant = 0.78;
    spectrum.minDecibels = -96;
    spectrum.maxDecibels = -14;
    volume.connect(scope);
    volume.connect(spectrum);
    volume.connect(ctx.destination);
    this.volume = volume;
    this.scope = scope;
    this.spectrum = spectrum;

    this.backend = (await this.openWorklet(ctx, volume)) ?? this.openStream(ctx, volume);
    for (const [id, d] of this.samples) this.backend.post({ t: 'sample', id, sr: d.sr, L: d.L, R: d.R });
    this.project = project;
    this.bpm = project.bpm;
    this.backend.post({ t: 'load', project: forEngine(project) });
    await Promise.race([resumed, new Promise((r) => setTimeout(r, 1200))]);
  }

  private async openWorklet(ctx: AudioContext, out: AudioNode): Promise<Backend | null> {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return null;
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'techno-lab', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      node.port.onmessage = (e: MessageEvent<EngineState>): void => this.receive(e.data);
      node.connect(out);
      this.driver = 'worklet';
      return {
        post: (m) => node.port.postMessage(m),
        dispose: () => node.disconnect(),
      };
    } catch (e) {
      console.warn('Techno Lab: AudioWorklet is not available here, streaming from a worker instead.', e);
      return null;
    }
  }
  private openStream(ctx: AudioContext, out: AudioNode): Backend {
    this.driver = 'stream';
    return new StreamBackend(ctx, out, (s) => this.receive(s));
  }

  private receive(s: EngineState): void {
    this.queue.push(s);
    if (this.queue.length > 64) this.queue.shift();
    this.settle();
  }
  /** Promote queued reports whose moment has come. */
  private settle(): void {
    const now = this.audibleTime + 0.012;
    while (this.queue.length && ((this.queue[0] as EngineState).time <= now || this.queue.length > 40)) {
      const s = this.queue.shift() as EngineState;
      this.state = s;
      for (const fn of this.listeners) fn(s);
      if (s.ended) this.onEnded?.();
    }
  }

  /** The audio clock at the loudspeaker rather than at the processor. */
  private get audibleTime(): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const late = ctx.outputLatency || ctx.baseLatency || 0;
    return ctx.currentTime - (Number.isFinite(late) ? Math.min(late, 0.4) : 0);
  }

  /** Song position in steps, smooth between reports. */
  get position(): number {
    this.settle();
    const s = this.state;
    if (!s.playing || !this.ctx) return s.pos;
    const dt = Math.max(-0.05, Math.min(0.25, this.audibleTime - s.time));
    return Math.max(0, s.pos + dt / stepSeconds(this.bpm));
  }

  post(m: ToEngine): void {
    this.backend?.post(m);
  }

  /** Send whatever changed since the last call. */
  sync(project: Project): void {
    if (!this.backend) return;
    for (const m of diffProject(this.project, project)) this.backend.post(m);
    this.project = project;
    this.bpm = project.bpm;
  }

  addSample(id: string, data: SampleData): void {
    this.samples.set(id, data);
    this.post({ t: 'sample', id, sr: data.sr, L: data.L, R: data.R });
  }
  removeSample(id: string): void {
    this.samples.delete(id);
    this.post({ t: 'dropSample', id });
  }
  sampleMap(): ReadonlyMap<string, SampleData> {
    return this.samples;
  }

  /** Listening level. It never changes exports. */
  setVolume(gain: number): void {
    this.level = gain;
    if (this.volume && this.ctx) this.volume.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.015);
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume();
  }
}
