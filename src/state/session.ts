/** Starts the app: restores the last session, keeps storage and the engine in step, and listens for shortcuts. */
import { CHANNEL_IDS } from '../core/types.ts';
import type { ChannelId, Project } from '../core/types.ts';
import { readProject } from '../core/project.ts';
import * as repo from '../data/repository.ts';
import { prepareFiles } from '../data/files.ts';
import { create } from './create-store.ts';
import {
  copyPattern, cuePosition, duplicatePattern, host, pastePattern, patternOf, play, refreshTracks, rewind, sectionAt, select, selectSlot, setView, stop, toggleMute, togglePlay, toggleSolo, volumeGain,
} from './actions.ts';
import { loadModelSettings } from './assistant.ts';
import { redo, undo } from './edit.ts';
import { get, set, useLab } from './store.ts';

/** Where the music is, updated only when a new block or a new launch begins. */
export const useNow = create<{ section: number; cell: number }>(() => ({ section: -1, cell: -1 }));

let saving: ReturnType<typeof setTimeout> | undefined;
async function save(): Promise<void> {
  const { project, dirty } = get();
  if (!dirty) return;
  set({ saved: 'saving' });
  try {
    await repo.put('projects', project);
    await repo.setSetting('last', project.id);
    if (get().project === project) set({ dirty: false, saved: (await repo.persistent()) ? 'saved' : 'memory' });
    void refreshTracks();
  } catch {
    set({ saved: 'memory' });
  }
}
export const saveNow = (): Promise<void> => {
  clearTimeout(saving);
  return save();
};

/** Claude's viewer swaps in new versions of a page while it is open, and hands the state across. */
interface Hot {
  snapshot(fn: () => unknown): void;
  ready?(fn: (data: unknown) => void): void;
  data?: unknown;
}
const handedOver = (hot: Hot | undefined): Promise<unknown> => new Promise((resolve) => {
  if (!hot?.ready) return resolve(hot?.data);
  hot.ready(resolve);
  setTimeout(() => resolve(hot.data), 1500);
});

export async function startSession(): Promise<void> {
  listen();
  prepareFiles();
  const hot = (globalThis as unknown as { claude?: { hot?: Hot } }).claude?.hot;
  const carried = (await handedOver(hot)) as { project?: unknown } | null | undefined;
  try {
    if (carried?.project) set({ project: readProject(carried.project), dirty: true });
    else {
      const last = await repo.getSetting<string | null>('last', null);
      const stored = last ? await repo.get('projects', last) : undefined;
      // Someone may already have started editing while storage was opening.
      if (stored && !get().dirty && !get().playing) set({ project: readProject(stored), saved: 'saved' });
    }
  } catch {
    // A damaged save must not stop the app from opening; the demo stays.
  }
  hot?.snapshot(() => ({ project: get().project }));

  const [presets, patternShelf, samples, volume, eco] = await Promise.all([
    repo.all('presets').catch(() => []), repo.all('patterns').catch(() => []), repo.all('samples').catch(() => []), repo.getSetting('volume', 0.8), repo.getSetting('eco', false),
  ]);
  set({ presets, patternShelf, samples, volume, eco });
  host.setVolume(volumeGain(volume));
  await Promise.all([refreshTracks(), loadModelSettings()]);
}

/** Everything that must be in place before the first click. */
function listen(): void {
  useLab.subscribe((s, before) => {
    if (s.project !== before.project) host.sync(s.project);
    if (s.dirty && s.project !== before.project) {
      clearTimeout(saving);
      saving = setTimeout(() => void save(), 900);
    }
  });
  host.onEnded = (): void => {
    if (get().playing) {
      stop();
      rewind();
    }
  };
  host.listeners.add((m) => {
    const { project, mode, liveNow, liveNext } = get();
    if (m.live) {
      const now = Object.fromEntries(CHANNEL_IDS.map((c, i) => [c, m.live?.playing[i] ?? null]));
      const next = Object.fromEntries(CHANNEL_IDS.flatMap((c, i) => (m.live?.queued[i] === undefined ? [] : [[c, m.live?.queued[i]]]))) as Partial<Record<ChannelId, string | null>>;
      if (CHANNEL_IDS.some((c) => (liveNow[c] ?? null) !== now[c])) set({ liveNow: now });
      if (JSON.stringify(next) !== JSON.stringify(liveNext)) set({ liveNext: next });
    }
    const at = mode === 'song' ? sectionAt(project, m.playing ? m.pos : cuePosition()) : null;
    useNow.setState({ section: at?.index ?? -1, cell: at?.cell ?? -1 });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void saveNow();
    else if (get().playing) void host.resume();
  });
  // Phones pause audio for calls; the next touch brings it back.
  document.addEventListener('pointerdown', () => {
    if (get().playing && host.ctx && host.ctx.state !== 'running') void host.resume();
  }, { capture: true });
  document.addEventListener('keydown', onKey);
}

const typing = (e: KeyboardEvent): boolean => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && (t as HTMLInputElement).type !== 'range';
};

function onKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.altKey) return;
  const cmd = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  if (cmd && key === 's') {
    e.preventDefault();
    void saveNow();
    return;
  }
  // An open dialog has the keyboard to itself.
  if (typing(e) || document.querySelector('[aria-modal="true"]')) return;
  const { selected, project, view } = get();
  if (cmd) {
    const act: Record<string, () => void> = {
      z: () => (e.shiftKey ? redo() : undo()), y: redo, d: () => duplicatePattern(selected, project.channels[selected].sel),
      ...(view === 'steps' ? { c: () => copyPattern(project.channels[selected].sel), v: () => pastePattern(project.channels[selected].sel) } : {}),
    };
    if (act[key]) {
      e.preventDefault();
      act[key]?.();
    }
    return;
  }
  if (e.key === ' ' && !/^(BUTTON|A)$/.test((e.target as HTMLElement | null)?.tagName ?? '')) {
    e.preventDefault();
    togglePlay();
    return;
  }
  const i = CHANNEL_IDS.indexOf(selected);
  const slots = project.channels[selected].slots;
  const slot = slots.indexOf(project.channels[selected].sel);
  const act: Record<string, () => void> = {
    enter: () => void play(0), home: rewind, 1: () => setView('steps'), 2: () => setView('notes'), 3: () => setView('song'), 4: () => setView('live'),
    m: () => toggleMute(selected), s: () => toggleSolo(selected), '[': () => slots[slot - 1] && selectSlot(selected, slots[slot - 1] as string), ']': () => slots[slot + 1] && selectSlot(selected, slots[slot + 1] as string),
    '?': () => set({ dialog: 'help' }), e: () => set({ dialog: 'export' }), f: () => set((s) => ({ follow: !s.follow })),
    ...(view !== 'notes' && view !== 'song' ? { arrowdown: () => select(CHANNEL_IDS[Math.min(CHANNEL_IDS.length - 1, i + 1)] as ChannelId), arrowup: () => select(CHANNEL_IDS[Math.max(0, i - 1)] as ChannelId) } : {}),
  };
  const target = e.target as HTMLElement | null;
  if (target?.getAttribute('role') === 'slider' && /^arrow|home|end|page/.test(key)) return;
  if (key === 'enter' && /^(BUTTON|A)$/.test(target?.tagName ?? '')) return;
  if (act[key]) {
    e.preventDefault();
    act[key]?.();
  }
}

export const currentPattern = (p: Project, ch: ChannelId): ReturnType<typeof patternOf> => patternOf(p, ch);
