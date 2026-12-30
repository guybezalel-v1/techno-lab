/** Promise-based access to the background worker, with a fallback for browsers that refuse to start one. */
import LabWorker from './worker.ts?worker';
import type { Project } from '../core/types.ts';
import type { SampleData } from '../dsp/fx-voices.ts';
import { balance } from './balance.ts';
import { createRender } from './render.ts';
import type { RenderedFile, RenderOptions } from './render.ts';
import type { Job, JobReply } from './worker.ts';

type Pending = { resolve: (r: JobReply) => void; reject: (e: Error) => void; progress?: (x: number) => void };
type NewJob = Job extends infer J ? (J extends { id: number } ? Omit<J, 'id'> : never) : never;

let worker: Worker | null | undefined;
let counter = 0;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new LabWorker();
    worker.onmessage = (e: MessageEvent<JobReply>): void => {
      const job = pending.get(e.data.id);
      if (!job) return;
      if (e.data.kind === 'progress') {
        job.progress?.(e.data.value);
        return;
      }
      pending.delete(e.data.id);
      if (e.data.kind === 'error') job.reject(new Error(e.data.message));
      else if (e.data.kind === 'cancelled') job.reject(new DOMException('Cancelled', 'AbortError'));
      else job.resolve(e.data);
    };
    worker.onerror = (e): void => {
      e.preventDefault?.();
      for (const job of pending.values()) job.reject(new Error(e.message || 'The background worker stopped'));
      pending.clear();
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

function send(job: NewJob, progress?: (x: number) => void, signal?: AbortSignal): Promise<JobReply> | null {
  const w = getWorker();
  if (!w) return null;
  const id = ++counter;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, ...(progress ? { progress } : {}) });
    signal?.addEventListener('abort', () => w.postMessage({ id: 0, kind: 'cancel', target: id } satisfies Job));
    w.postMessage({ ...job, id } as Job);
  });
}

const nextFrame = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** `fresh` sets every fader anew; without it the balance only corrects what the generator chose. */
export async function balanceInBackground(project: Project, fresh = false): Promise<Project> {
  const reply = await send({ kind: 'balance', project, fresh });
  if (reply?.kind === 'project') return reply.project;
  await nextFrame();
  return balance(project, { fresh });
}

export async function renderInBackground(
  project: Project, options: RenderOptions, fileName: string, samples: ReadonlyMap<string, SampleData>, progress: (x: number) => void, signal: AbortSignal,
): Promise<RenderedFile[]> {
  const reply = await send({ kind: 'render', project, options, fileName, samples: [...samples] }, progress, signal);
  if (reply?.kind === 'files') return reply.files;
  const job = createRender(project, options, fileName, samples);
  for (;;) {
    const x = job.step(40);
    progress(x);
    if (x >= 1) return job.finish();
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    await nextFrame();
  }
}
