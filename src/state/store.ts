/** All application state. Audio lives elsewhere; this only describes what the person sees and edits. */
import { create } from './create-store.ts';
import type { ChannelId, Note, Pattern, Project } from '../core/types.ts';
import type { Instruction } from '../core/instructions.ts';
import type { PlayMode } from '../dsp/engine.ts';
import { PERF_OFF } from '../dsp/perf.ts';
import type { PerfState } from '../dsp/perf.ts';
import type { Driver } from '../engine/host.ts';
import type { ProjectSummary, SavedPattern, SavedPreset, SavedSample } from '../data/repository.ts';
import { DEMOS, openDemo } from '../core/demos.ts';
import type { Demo } from '../core/demos.ts';

export type View = 'steps' | 'notes' | 'song' | 'live';
/** Phones show one of these at a time. */
export type Tab = View | 'create' | 'mix' | 'sound';
export type Shelf = 'create' | 'sounds' | 'patterns' | 'samples' | 'tracks';
export type Lane = 'velocity' | 'chance' | 'timing' | 'length';
export type Dialog = 'export' | 'help' | 'settings' | null;

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error';
  undo?: boolean;
  action?: { label: string; run: () => void };
}

export interface LogEntry {
  id: number;
  who: 'you' | 'lab';
  text: string;
  changes?: string[];
  instructions?: Instruction[];
  source?: string;
}

export interface LabState {
  project: Project;
  past: Project[];
  future: Project[];
  /** Changed since it was opened, so it belongs in local storage. */
  dirty: boolean;
  saved: 'saved' | 'saving' | 'unsaved' | 'memory';

  view: View;
  tab: Tab;
  shelf: Shelf;
  leftOpen: boolean;
  rightOpen: boolean;
  bottomOpen: boolean;
  selected: ChannelId;
  /** What the sound panel shows. */
  soundFor: 'channel' | 'master';
  dialog: Dialog;

  /** Steps shown across the sequencer. */
  zoom: 16 | 32 | 64;
  page: number;
  lane: Lane;
  /** In song mode, show the pattern each channel is playing now. */
  follow: boolean;
  automation: string;

  audio: 'off' | 'starting' | 'on' | 'error';
  audioError: string;
  driver: Driver | null;
  playing: boolean;
  mode: PlayMode;
  loop: { on: boolean; start: number; end: number };
  volume: number;
  eco: boolean;

  perf: PerfState;
  quantize: number;
  liveNow: Partial<Record<ChannelId, string | null>>;
  liveNext: Partial<Record<ChannelId, string | null>>;

  clipboard: { pattern: Pattern | null; notes: Note[] | null };
  toasts: Toast[];
  log: LogEntry[];
  thinking: boolean;
  balancing: boolean;
  job: { label: string; value: number; cancel: () => void } | null;

  presets: SavedPreset[];
  patternShelf: SavedPattern[];
  samples: SavedSample[];
  tracks: ProjectSummary[];
}

const first = DEMOS[0] as Demo;

export const useLab = create<LabState>(() => ({
  project: openDemo(first, 0),
  past: [],
  future: [],
  dirty: false,
  saved: 'unsaved',

  view: 'steps',
  tab: 'steps',
  shelf: 'create',
  leftOpen: true,
  rightOpen: true,
  bottomOpen: true,
  selected: 'kick',
  soundFor: 'channel',
  dialog: null,

  zoom: 16,
  page: 0,
  lane: 'velocity',
  follow: true,
  automation: 'acid.cut',

  audio: 'off',
  audioError: '',
  driver: null,
  playing: false,
  mode: 'song',
  loop: { on: false, start: 0, end: 0 },
  volume: 0.8,
  eco: false,

  perf: { ...PERF_OFF },
  quantize: 16,
  liveNow: {},
  liveNext: {},

  clipboard: { pattern: null, notes: null },
  toasts: [],
  log: [],
  thinking: false,
  balancing: false,
  job: null,

  presets: [],
  patternShelf: [],
  samples: [],
  tracks: [],
}));

export const get = useLab.getState;
export const set = useLab.setState;

let ids = 0;
export const uid = (): number => ++ids;

export function toast(text: string, options: { tone?: Toast['tone']; undo?: boolean; action?: Toast['action'] } = {}): void {
  const t: Toast = { id: uid(), text, tone: options.tone ?? 'info', ...(options.undo ? { undo: true } : {}), ...(options.action ? { action: options.action } : {}) };
  set((s) => ({ toasts: [...s.toasts.slice(-2), t] }));
  setTimeout(() => dismiss(t.id), t.tone === 'error' || t.action ? 9000 : 4200);
}
export const dismiss = (id: number): void => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
export const fail = (e: unknown): void => toast(e instanceof Error ? e.message : String(e), { tone: 'error' });
