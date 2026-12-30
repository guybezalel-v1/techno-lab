/** Faster-than-real-time rendering with the same engine that plays live. Runs in a worker or in Node. */
import { CHANNEL_IDS, CHANNELS, sounding } from '../core/types.ts';
import type { Project } from '../core/types.ts';
import { encodePcm, wavHeader } from '../core/wav.ts';
import type { BitDepth } from '../core/wav.ts';
import { crc32 } from '../core/zip.ts';
import type { ZipEntry } from '../core/zip.ts';
import { BLOCK, Engine } from '../dsp/engine.ts';
import type { SampleData } from '../dsp/fx-voices.ts';

export interface RenderOptions {
  sampleRate: number;
  bits: BitDepth;
  /** The finished mix. */
  mix: boolean;
  /** One file per channel plus the reverb and delay returns, taken before the master chain. */
  stems: boolean;
  /** First and last step. Defaults to the whole song. */
  from?: number;
  to?: number;
  /** Seconds to keep running so that echoes and reverb can fade. */
  tail: number;
  /** Render the loop of selected patterns instead of the song: this many steps. */
  loopSteps?: number;
}

export interface RenderedFile {
  name: string;
  entry: ZipEntry;
  seconds: number;
}

/** Samples gathered before they are encoded: about a second and a half. */
const CHUNK = BLOCK * 512;

class Writer {
  readonly parts: BlobPart[] = [];
  readonly name: string;
  private readonly L = new Float32Array(CHUNK);
  private readonly R = new Float32Array(CHUNK);
  private readonly bits: BitDepth;
  private at = 0;
  private crc = 0;
  private crcReady = false;
  frames = 0;
  peak = 0;
  private dither = 0x2545f491;

  constructor(name: string, bits: BitDepth, frames: number, sampleRate: number) {
    this.name = name;
    this.bits = bits;
    const head = wavHeader(frames, sampleRate, bits);
    this.crc = crc32(head);
    this.crcReady = true;
    this.parts.push(head as unknown as BlobPart);
  }
  private noise = (): number => {
    this.dither ^= this.dither << 13;
    this.dither ^= this.dither >>> 17;
    this.dither ^= this.dither << 5;
    return (this.dither >>> 0) / 4294967296;
  };
  push(l: Float32Array, r: Float32Array, from: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const a = l[from + i] as number;
      const b = r[from + i] as number;
      this.L[this.at] = a;
      this.R[this.at] = b;
      const m = Math.max(Math.abs(a), Math.abs(b));
      if (m > this.peak) this.peak = m;
      if (++this.at === CHUNK) this.flush();
    }
  }
  flush(): void {
    if (!this.at) return;
    const data = encodePcm(this.L, this.R, this.at, this.bits, this.noise);
    if (this.crcReady) this.crc = crc32(data, this.crc);
    // Blobs let the browser move finished audio out of memory.
    this.parts.push(typeof Blob === 'undefined' ? (data as unknown as BlobPart) : new Blob([data as unknown as BlobPart]));
    this.frames += this.at;
    this.at = 0;
  }
  entry(sampleRate: number): RenderedFile {
    this.flush();
    const size = 44 + this.frames * 2 * (this.bits / 8);
    return { name: this.name, entry: { name: this.name, parts: this.parts, size, crc: this.crc }, seconds: this.frames / sampleRate };
  }
}

export interface RenderJob {
  /** Do some work. Returns progress from 0 to 1; 1 means finished. */
  step(milliseconds: number): number;
  finish(): RenderedFile[];
  readonly seconds: number;
}

export function createRender(project: Project, o: RenderOptions, fileName: string, samples: ReadonlyMap<string, SampleData> = new Map()): RenderJob {
  const engine = new Engine(o.sampleRate);
  for (const [id, data] of samples) engine.setSampleData(id, data);
  engine.load(project);
  const loop = o.loopSteps !== undefined;
  const from = loop ? 0 : (o.from ?? 0);
  const to = loop ? (o.loopSteps as number) : Math.min(o.to ?? engine.length, engine.length);
  const sps = engine.stepsPerSample;
  const body = Math.max(BLOCK, Math.round((to - from) / sps));
  const frames = body + Math.round(o.tail * o.sampleRate);

  const heard = sounding(project.channels);
  const writers: { writer: Writer; source: number }[] = [];
  if (o.mix) writers.push({ writer: new Writer(`${fileName}.wav`, o.bits, frames, o.sampleRate), source: -1 });
  if (o.stems) {
    engine.stems = Array.from({ length: CHANNEL_IDS.length + 2 }, () => ({ L: new Float32Array(BLOCK), R: new Float32Array(BLOCK) }));
    let k = 1;
    CHANNEL_IDS.forEach((c, i) => {
      if (heard.includes(c)) writers.push({ writer: new Writer(`${fileName} - ${String(k++).padStart(2, '0')} ${CHANNELS[c].name}.wav`, o.bits, frames, o.sampleRate), source: i });
    });
    writers.push({ writer: new Writer(`${fileName} - ${String(k++).padStart(2, '0')} Delay return.wav`, o.bits, frames, o.sampleRate), source: CHANNEL_IDS.length });
    writers.push({ writer: new Writer(`${fileName} - ${String(k).padStart(2, '0')} Reverb return.wav`, o.bits, frames, o.sampleRate), source: CHANNEL_IDS.length + 1 });
  }

  const L = new Float32Array(BLOCK);
  const R = new Float32Array(BLOCK);
  // The limiter looks ahead; skip its delay so that the file starts exactly on the first beat. Stems are not delayed.
  const lead = engine.latency;
  let rendered = 0;
  let stopped = false;
  engine.play(from, loop ? 'loop' : 'song');
  const total = frames + lead;
  return {
    seconds: frames / o.sampleRate,
    step(ms: number): number {
      const t0 = Date.now();
      while (rendered < total && Date.now() - t0 < ms) {
        for (let b = 0; b < 32 && rendered < total; b++) {
          if (!stopped && rendered >= body) {
            engine.stop();
            stopped = true;
          }
          const n = stopped ? Math.min(BLOCK, total - rendered) : Math.min(BLOCK, total - rendered, body - rendered);
          engine.process(L, R, n);
          for (const { writer, source } of writers) {
            if (source < 0) {
              const skip = Math.min(n, Math.max(0, lead - rendered));
              if (skip < n) writer.push(L, R, skip, n - skip);
            } else if (rendered < frames) {
              const s = (engine.stems as { L: Float32Array; R: Float32Array }[])[source] as { L: Float32Array; R: Float32Array };
              writer.push(s.L, s.R, 0, Math.min(n, frames - rendered));
            }
          }
          rendered += n;
        }
      }
      return rendered / total;
    },
    finish: () => writers.filter((w) => w.source < 0 || w.writer.peak > 1e-5).map((w) => w.writer.entry(o.sampleRate)),
  };
}
