/**
 * Background work: balancing mixes, exporting audio, and, where the browser has no
 * AudioWorklet, running the live engine itself.
 */
import { BLOCK, Engine } from '../dsp/engine.ts';
import type { SampleData } from '../dsp/fx-voices.ts';
import type { Project } from '../core/types.ts';
import { balance } from './balance.ts';
import { handle, report } from './protocol.ts';
import type { EngineState, ToEngine } from './protocol.ts';
import { createRender } from './render.ts';
import type { RenderedFile, RenderOptions } from './render.ts';

export type Job =
  | { id: number; kind: 'balance'; project: Project; fresh: boolean }
  | { id: number; kind: 'render'; project: Project; options: RenderOptions; fileName: string; samples: [string, SampleData][] }
  | { id: number; kind: 'cancel'; target: number };

export type JobReply =
  | { id: number; kind: 'progress'; value: number }
  | { id: number; kind: 'project'; project: Project }
  | { id: number; kind: 'files'; files: RenderedFile[] }
  | { id: number; kind: 'cancelled' }
  | { id: number; kind: 'error'; message: string };

export type LiveRequest = { live: 'start'; sr: number } | { live: 'send'; message: ToEngine } | { live: 'pull'; frames: number; time: number };
export type LiveReply = { live: 'chunk'; L: Float32Array; R: Float32Array; states: EngineState[] };

const scope = self as unknown as { postMessage(m: JobReply | LiveReply, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<Job | LiveRequest>) => void) | null };
const cancelled = new Set<number>();
let live: Engine | null = null;

const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function run(job: Job): Promise<void> {
  if (job.kind === 'cancel') {
    cancelled.add(job.target);
    return;
  }
  try {
    if (job.kind === 'balance') {
      scope.postMessage({ id: job.id, kind: 'project', project: balance(job.project, { fresh: job.fresh }) });
    } else {
      const render = createRender(job.project, job.options, job.fileName, new Map(job.samples));
      for (;;) {
        const value = render.step(120);
        scope.postMessage({ id: job.id, kind: 'progress', value });
        if (value >= 1) break;
        await pause();
        if (cancelled.delete(job.id)) {
          scope.postMessage({ id: job.id, kind: 'cancelled' });
          return;
        }
      }
      scope.postMessage({ id: job.id, kind: 'files', files: render.finish() });
    }
  } catch (e) {
    scope.postMessage({ id: job.id, kind: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

function runLive(m: LiveRequest): void {
  if (m.live === 'start') live = new Engine(m.sr);
  else if (!live) return;
  else if (m.live === 'send') handle(live, m.message);
  else {
    const L = new Float32Array(m.frames);
    const R = new Float32Array(m.frames);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    const states: EngineState[] = [];
    const t0 = performance.now();
    for (let i = 0; i < m.frames; i += BLOCK) {
      live.process(l, r, BLOCK);
      L.set(l, i);
      R.set(r, i);
      if ((i / BLOCK) % 8 === 7) states.push(report(live, m.time + (i + BLOCK) / live.sr, 0));
    }
    const load = (performance.now() - t0) / ((m.frames / live.sr) * 1000);
    for (const s of states) s.load = load;
    scope.postMessage({ live: 'chunk', L, R, states }, [L.buffer, R.buffer]);
  }
}

scope.onmessage = (e): void => {
  if ('live' in e.data) runLive(e.data);
  else void run(e.data);
};
