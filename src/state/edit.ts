/** Changing the project, with undo. */
import type { Channel, ChannelId, ParamValues, Pattern, Project } from '../core/types.ts';
import { get, set, toast } from './store.ts';

const HISTORY = 200;
let lastKey = '';
let lastTime = 0;

/**
 * Apply a change. Edits that share a key and follow each other closely, such as one knob drag,
 * become a single undo step.
 */
export function edit(fn: (p: Project) => Project, key = ''): void {
  const { project, past } = get();
  const next = fn(project);
  if (next === project) return;
  const now = performance.now();
  const joined = key !== '' && key === lastKey && now - lastTime < 900 && past.length > 0;
  lastKey = key;
  lastTime = now;
  set({
    project: { ...next, updatedAt: Date.now() },
    past: joined ? past : [...past.slice(-HISTORY + 1), project],
    future: [],
    dirty: true,
    saved: 'unsaved',
  });
}

/** Change something that is not worth an undo step, such as which pattern is selected. */
export const quietly = (fn: (p: Project) => Project): void => set((s) => ({ project: fn(s.project) }));

/** End the current drag, so that the next change starts a new undo step. */
export const endGesture = (): void => {
  lastKey = '';
};

export function undo(): void {
  const { past, project, future } = get();
  const previous = past[past.length - 1];
  if (!previous) return toast('Nothing to undo');
  endGesture();
  set({ project: previous, past: past.slice(0, -1), future: [project, ...future], dirty: true, saved: 'unsaved' });
}
export function redo(): void {
  const { past, project, future } = get();
  const next = future[0];
  if (!next) return toast('Nothing to redo');
  endGesture();
  set({ project: next, past: [...past, project], future: future.slice(1), dirty: true, saved: 'unsaved' });
}

export const withChannel = (p: Project, ch: ChannelId, patch: Partial<Channel>): Project => ({ ...p, channels: { ...p.channels, [ch]: { ...p.channels[ch], ...patch } } });
export const withParams = (p: Project, ch: ChannelId, params: ParamValues): Project => withChannel(p, ch, { params: { ...p.channels[ch].params, ...params } });
export const withPattern = (p: Project, pattern: Pattern): Project => ({ ...p, patterns: { ...p.patterns, [pattern.id]: pattern } });
