/** Everything the interface can do. Components call these and never touch the engine or storage themselves. */
import { CHANNEL_IDS, CHANNELS, isMelodic, slotLetter, STEPS_PER_BAR } from '../core/types.ts';
import type { AutoPoint, ChannelId, MusicSpec, Note, Pattern, Project, ScaleId, Section, SectionType } from '../core/types.ts';
import { clampParam, getMasterParam, getParam, isSoundParam, paramsFor } from '../core/params.ts';
import { applyPreset, PRESETS } from '../core/presets.ts';
import type { Preset } from '../core/presets.ts';
import { newId, newSeed } from '../core/rng.ts';
import { SCALES, snapToScale } from '../core/theory.ts';
import { arrangeContext, composeProject, rearrange } from '../core/generate.ts';
import { blankSection, resizeSection, SECTION_NAMES, writeSection } from '../core/arrange.ts';
import { applyInstructions, transposeProject } from '../core/instructions.ts';
import { readPrompt } from '../core/prompt.ts';
import { openDemo } from '../core/demos.ts';
import type { Demo } from '../core/demos.ts';
import { euclidNotes, randomPattern, setLength, shiftNotes, varyPattern } from '../core/variation.ts';
import { cleanPattern, duplicateProject, FILE_KIND, readProject, safeFileName, tidy } from '../core/project.ts';
import { patternToMidi, songToMidi } from '../core/midi.ts';
import { bytesEntry, textEntry } from '../core/zip.ts';
import { clock, fullFrom, sectionStarts, songBars, stepSeconds } from '../core/timing.ts';
import { renderKitSample, SAMPLE_KIT } from '../core/sample-kit.ts';
import type { SampleData } from '../dsp/fx-voices.ts';
import type { PlayMode } from '../dsp/engine.ts';
import { PERF_OFF } from '../dsp/perf.ts';
import type { PerfState } from '../dsp/perf.ts';
import { AudioHost } from '../engine/host.ts';
import { balanceInBackground, renderInBackground } from '../engine/jobs.ts';
import type { RenderOptions } from '../engine/render.ts';
import * as repo from '../data/repository.ts';
import { readJson, saveFiles } from '../data/files.ts';
import { edit, endGesture, quietly, withChannel, withParams, withPattern } from './edit.ts';
import { fail, get, set, toast } from './store.ts';
import type { Shelf, Tab, View } from './store.ts';

export const host = new AudioHost();

// ------------------------------------------------------------------ transport

async function ensureAudio(): Promise<boolean> {
  if (host.ready) {
    await host.resume();
    return true;
  }
  set({ audio: 'starting' });
  try {
    host.setVolume(volumeGain(get().volume));
    for (const c of Object.values(get().project.channels)) if (c.sample) loadSample(c.sample);
    await host.start(get().project);
    host.sync(get().project);
    host.post({ t: 'eco', on: get().eco });
    host.post({ t: 'quantize', steps: get().quantize });
    const { loop } = get();
    host.post({ t: 'loop', ...loop });
    set({ audio: 'on', driver: host.driver, audioError: '' });
    return true;
  } catch (e) {
    set({ audio: 'error', audioError: e instanceof Error ? e.message : String(e), playing: false });
    fail(e);
    return false;
  }
}

/** Where the next start begins, in steps. Kept here so that seeking works before audio is running. */
let cue = 0;
export const cuePosition = (): number => cue;

export async function play(from = cue): Promise<void> {
  if (!(await ensureAudio())) return;
  const { mode, project } = get();
  const total = songBars(project.sections) * STEPS_PER_BAR;
  if (mode === 'song' && !total) {
    toast('The song is empty. Add a section, or switch to Loop to play the patterns.');
    return;
  }
  const at = mode === 'song' ? (from >= total ? 0 : from) : 0;
  if (mode === 'live') {
    // The engine may have started only now, so tell it what is loaded.
    if (!Object.keys(get().liveNow).length) set({ liveNow: scenePatterns(0) });
    host.post({ t: 'launch', patterns: get().liveNow, now: true });
  }
  host.post({ t: 'play', from: at, mode });
  set({ playing: true });
}
export function stop(): void {
  if (get().playing) cue = get().mode === 'song' ? Math.floor(host.position / STEPS_PER_BAR) * STEPS_PER_BAR : 0;
  host.post({ t: 'stop' });
  set({ playing: false });
}
export const togglePlay = (): void => (get().playing ? stop() : void play());
export function rewind(): void {
  seek(get().loop.on ? get().loop.start : 0);
}
export function seek(step: number): void {
  cue = Math.max(0, step);
  if (get().mode !== 'song') setMode('song');
  host.post({ t: 'seek', to: cue });
}
export function setMode(mode: PlayMode): void {
  const { mode: from, playing, project } = get();
  if (mode === from) return;
  // Live takes over whatever is playing, in phase, so the music never stops for the change.
  let base = 0;
  if (mode === 'live' && playing) {
    const at = from === 'song' ? sectionAt(project, host.position) : null;
    const s = at ? project.sections[at.index] : undefined;
    if (at && s) base = (sectionStarts(project.sections)[at.index] as number) * STEPS_PER_BAR;
    const liveNow = Object.fromEntries(CHANNEL_IDS.map((ch) => [ch, at && s ? (s.cells[ch][at.cell] ?? null) : project.channels[ch].sel]));
    set({ mode, liveNow, liveNext: {} });
  } else set({ mode, ...(mode === 'live' && !Object.keys(get().liveNow).length ? { liveNow: scenePatterns(0) } : {}) });
  if (mode !== 'live') resetPerf();
  host.post({ t: 'mode', mode });
  if (mode === 'live') host.post({ t: 'launch', patterns: get().liveNow, now: true, base });
}
export function setLoop(loop: { on: boolean; start: number; end: number }): void {
  set({ loop });
  host.post({ t: 'loop', ...loop });
}
export const volumeGain = (v: number): number => (v <= 0.001 ? 0 : v ** 2 * 1.25);
export function setVolume(v: number): void {
  set({ volume: v });
  host.setVolume(volumeGain(v));
  void repo.setSetting('volume', v).catch(() => undefined);
}
export function setEco(on: boolean): void {
  set({ eco: on });
  host.post({ t: 'eco', on });
  void repo.setSetting('eco', on).catch(() => undefined);
}
export async function audition(ch: ChannelId, pitch: number, velocity = 0.85, steps = 2): Promise<void> {
  if (await ensureAudio()) host.post({ t: 'audition', ch, pitch, velocity, steps });
}

// ------------------------------------------------------------------ interface

export const setView = (view: View): void => set({ view, tab: view });
export function setTab(tab: Tab): void {
  set(tab === 'steps' || tab === 'notes' || tab === 'song' || tab === 'live' ? { tab, view: tab } : { tab });
}
export const openShelf = (shelf: Shelf): void => set({ shelf, leftOpen: true, tab: 'create' });
export function select(ch: ChannelId): void {
  set({ selected: ch, soundFor: 'channel' });
}

// ------------------------------------------------------------------- channels

export function setParam(ch: ChannelId, id: string, value: number): void {
  const v = clampParam(getParam(id), value);
  if (get().project.channels[ch].params[id] === v) return;
  edit((p) => withParams(p, ch, { [id]: v }), `${ch}.${id}`);
}
export const setParams = (ch: ChannelId, values: Record<string, number>, key: string): void => edit((p) => withParams(p, ch, values), key);
export function setMaster(id: string, value: number): void {
  const v = clampParam(getMasterParam(id), value);
  if (get().project.master[id] === v) return;
  edit((p) => ({ ...p, master: { ...p.master, [id]: v } }), `master.${id}`);
}
export const toggleMute = (ch: ChannelId): void => edit((p) => withChannel(p, ch, { mute: !p.channels[ch].mute }));
export function toggleSolo(ch: ChannelId, only = false): void {
  edit((p) => {
    // Solo means "let me hear this one", so it also switches a muted channel on.
    if (!only) return withChannel(p, ch, p.channels[ch].solo ? { solo: false } : { solo: true, mute: false });
    const on = !p.channels[ch].solo || CHANNEL_IDS.some((c) => c !== ch && p.channels[c].solo);
    let next = p;
    for (const c of CHANNEL_IDS) next = withChannel(next, c, { solo: c === ch && on, ...(c === ch && on ? { mute: false } : {}) });
    return next;
  });
}
export function setKey(root: number, scale: ScaleId): void {
  edit((p) => transposeProject(p, root, scale));
}
export const setBpm = (bpm: number): void => {
  const v = Math.round(Math.min(200, Math.max(60, bpm)) * 10) / 10;
  if (Number.isFinite(v)) edit((p) => (p.bpm === v ? p : { ...p, bpm: v, spec: { ...p.spec, bpm: v } }), 'bpm');
};
export const setSwing = (swing: number): void => edit((p) => ({ ...p, swing: Math.min(1, Math.max(0, swing)) }), 'swing');

export function loadPreset(ch: ChannelId, preset: Pick<Preset, 'name' | 'params'>): void {
  edit((p) => withChannel(p, ch, { preset: preset.name, sample: null, params: applyPreset(ch, { ...preset, tags: [] }, p.channels[ch].params) }), `preset.${ch}`);
  if (!get().playing) void audition(ch, previewPitch(ch));
}
export function stepPreset(ch: ChannelId, by: number): void {
  const list = [...PRESETS[ch].map((x) => ({ name: x.name, params: x.params })), ...get().presets.filter((x) => x.ch === ch)];
  const now = list.findIndex((x) => x.name === get().project.channels[ch].preset);
  const next = list[(now + by + list.length * 2) % list.length];
  if (next) loadPreset(ch, next);
}
export function previewPitch(ch: ChannelId): number {
  const { project } = get();
  if (ch === 'fx') return 62;
  if (!isMelodic(ch)) return 60;
  const base = CHANNELS[ch].basePitch;
  return base + ((((project.root - base) % 12) + 12) % 12);
}
export async function savePreset(ch: ChannelId, name: string): Promise<void> {
  const params = Object.fromEntries(Object.entries(get().project.channels[ch].params).filter(([id]) => isSoundParam(id) || id === 'rev' || id === 'dly'));
  const preset: repo.SavedPreset = { id: newId('u'), ch, name: name.trim().slice(0, 40) || 'My sound', params, savedAt: Date.now() };
  await repo.put('presets', preset).catch(fail);
  set((s) => ({ presets: [...s.presets, preset] }));
  quietly((p) => withChannel(p, ch, { preset: preset.name }));
  toast(`Saved the sound "${preset.name}"`);
}
export async function deletePreset(id: string): Promise<void> {
  await repo.remove('presets', id).catch(fail);
  set((s) => ({ presets: s.presets.filter((p) => p.id !== id) }));
}

// ------------------------------------------------------------------- patterns

export const patternOf = (p: Project, ch: ChannelId): Pattern => p.patterns[p.channels[ch].sel] as Pattern;

export function selectSlot(ch: ChannelId, id: string): void {
  quietly((p) => withChannel(p, ch, { sel: id }));
  if (get().mode === 'song' && get().playing) set({ follow: false });
}
export const updatePattern = (id: string, fn: (p: Pattern) => Pattern, key = ''): void => edit((p) => {
  const old = p.patterns[id];
  if (!old) return p;
  const next = fn(old);
  return next === old ? p : withPattern(p, next);
}, key);
export const setNotes = (id: string, notes: Note[], key = ''): void => updatePattern(id, (p) => ({ ...p, notes }), key);

/** The pitch a new step should get: whatever the pattern already leans on. */
export function stepPitch(p: Pattern, project: Project, step: number): number {
  if (!isMelodic(p.ch)) return p.ch === 'fx' ? 65 : (p.notes[0]?.p ?? CHANNELS[p.ch].basePitch);
  let near: Note | null = null;
  for (const n of p.notes) if (n.t <= step && (!near || n.t > near.t)) near = n;
  if (near) return near.p;
  if (p.notes[0]) return p.notes[0].p;
  const base = CHANNELS[p.ch].basePitch;
  return base + ((((project.root - base) % 12) + 12) % 12);
}
export const notesAt = (p: Pattern, step: number): Note[] => p.notes.filter((n) => n.t < p.len && Math.round(n.t) % p.len === step);

export function setStep(patternId: string, step: number, on: boolean, velocity = 0.85, key = ''): void {
  updatePattern(patternId, (p) => {
    const has = p.notes.some((n) => Math.round(n.t) === step);
    if (has === on) return p;
    if (!on) return { ...p, notes: p.notes.filter((n) => Math.round(n.t) !== step) };
    const melodic = isMelodic(p.ch);
    const note: Note = { t: step, d: p.ch === 'pad' ? 8 : melodic ? 0.9 : p.ch === 'fx' ? 8 : 1, p: stepPitch(p, get().project, step), v: velocity, c: 1 };
    return { ...p, notes: [...p.notes, note] };
  }, key);
}
export function setStepField(patternId: string, step: number, field: 'v' | 'c' | 'm' | 'd', value: number): void {
  updatePattern(patternId, (p) => ({
    ...p,
    notes: p.notes.map((n) => {
      if (Math.round(n.t) !== step) return n;
      if (field === 'm') return { ...n, t: Math.max(0, Math.round((step + value) * 1000) / 1000) };
      if (field === 'd') return { ...n, d: value };
      return { ...n, [field]: value };
    }),
  }), `${patternId}.${field}.${step}`);
}

function addPattern(ch: ChannelId, make: (p: Project) => Omit<Pattern, 'id' | 'ch'>): void {
  const id = newId('p');
  edit((p) => {
    const c = p.channels[ch];
    return { ...withChannel(p, ch, { slots: [...c.slots, id], sel: id }), patterns: { ...p.patterns, [id]: { ...make(p), id, ch } } };
  });
  if (get().mode === 'song') set({ follow: false });
}
export const newPattern = (ch: ChannelId): void => addPattern(ch, (p) => ({ name: 'New', len: patternOf(p, ch).len > 16 ? patternOf(p, ch).len : 16, notes: [] }));
export function duplicatePattern(ch: ChannelId, id: string): void {
  addPattern(ch, (p) => {
    const src = p.patterns[id] as Pattern;
    return { name: `${src.name} copy`.slice(0, 40), len: src.len, notes: src.notes };
  });
}
export function deletePattern(ch: ChannelId, id: string): void {
  const c = get().project.channels[ch];
  if (c.slots.length < 2) return toast('A channel needs at least one pattern. Clear it instead.');
  edit((p) => {
    const slots = p.channels[ch].slots.filter((x) => x !== id);
    const at = p.channels[ch].slots.indexOf(id);
    const sel = p.channels[ch].sel === id ? (slots[Math.max(0, at - 1)] as string) : p.channels[ch].sel;
    return tidy({
      ...withChannel(p, ch, { slots, sel }),
      sections: p.sections.map((s) => (s.cells[ch].includes(id) ? { ...s, cells: { ...s.cells, [ch]: s.cells[ch].map((x) => (x === id ? null : x)) } } : s)),
    });
  });
  toast(`Deleted a ${CHANNELS[ch].name.toLowerCase()} pattern`, { undo: true });
}
export const clearPattern = (id: string): void => updatePattern(id, (p) => (p.notes.length ? { ...p, notes: [] } : p));
export const renamePattern = (id: string, name: string): void => updatePattern(id, (p) => ({ ...p, name: name.slice(0, 40) || p.name }), `rename.${id}`);
export const resizePattern = (id: string, len: number): void => updatePattern(id, (p) => setLength(p, len), `len.${id}`);
export const shiftPattern = (id: string, by: number): void => updatePattern(id, (p) => shiftNotes(p, by), `shift.${id}`);
export const vary = (id: string, amount: number): void => updatePattern(id, (p) => varyPattern(p, { root: get().project.root, scale: get().project.scale, amount, seed: newSeed() }));
export const randomise = (id: string, amount: number): void => updatePattern(id, (p) => ({ ...p, notes: randomPattern(p.ch, p.len, { root: get().project.root, scale: get().project.scale, amount, seed: newSeed() }) }));
export const euclidFill = (id: string, hits: number, rotate: number): void => updatePattern(id, (p) => {
  const notes = euclidNotes(p.ch, hits, p.len, rotate);
  return { ...p, notes: isMelodic(p.ch) ? notes.map((n) => ({ ...n, d: 0.9, p: stepPitch(p, get().project, n.t) })) : notes };
}, `euclid.${id}`);
export function copyPattern(id: string): void {
  const p = get().project.patterns[id];
  if (!p) return;
  set((s) => ({ clipboard: { ...s.clipboard, pattern: p } }));
  toast(`Copied ${CHANNELS[p.ch].name.toLowerCase()} pattern ${p.name}`);
}
/** Notes from another kind of channel are fitted: drums become the root note, melodies become hits. */
export function pastePattern(id: string): void {
  const src = get().clipboard.pattern;
  if (!src) return toast('Copy a pattern first');
  updatePattern(id, (p) => {
    const from = CHANNELS[src.ch].kind;
    const to = CHANNELS[p.ch].kind;
    const convert = (n: Note): Note => {
      if (isMelodic(src.ch) && isMelodic(p.ch)) {
        const shift = Math.round((CHANNELS[p.ch].basePitch - CHANNELS[src.ch].basePitch) / 12) * 12;
        return { ...n, p: n.p + shift };
      }
      if (from === to) return n;
      return isMelodic(p.ch) ? { ...n, p: stepPitch({ ...p, notes: [] }, get().project, 0), d: 0.9 } : { ...n, p: p.ch === 'fx' ? 65 : 60, d: 1 };
    };
    return { ...p, len: src.len, notes: src.notes.map(convert) };
  });
}

export async function shelvePattern(id: string, name: string): Promise<void> {
  const { project } = get();
  const pattern = project.patterns[id];
  if (!pattern) return;
  const item: repo.SavedPattern = { id: newId('l'), name: name.trim().slice(0, 40) || pattern.name, pattern, root: project.root, savedAt: Date.now() };
  await repo.put('patterns', item).catch(fail);
  set((s) => ({ patternShelf: [...s.patternShelf, item] }));
  toast(`Added "${item.name}" to your pattern library`);
}
export function useShelfPattern(item: repo.SavedPattern): void {
  const { project } = get();
  const ch = item.pattern.ch;
  const shift = (((project.root - item.root) % 12) + 18) % 12 - 6;
  addPattern(ch, () => ({
    name: item.name, len: item.pattern.len,
    notes: isMelodic(ch) ? item.pattern.notes.map((n) => ({ ...n, p: snapToScale(n.p + shift, project.root, project.scale) })) : item.pattern.notes,
  }));
  select(ch);
  toast(`${item.name} is in ${CHANNELS[ch].name.toLowerCase()} slot ${slotLetter(get().project.channels[ch].slots.length - 1)}`);
}
export async function deleteShelfPattern(id: string): Promise<void> {
  await repo.remove('patterns', id).catch(fail);
  set((s) => ({ patternShelf: s.patternShelf.filter((p) => p.id !== id) }));
}

// ------------------------------------------------------------------------ song

const mapSection = (id: string, fn: (s: Section, p: Project) => Section, key = ''): void => edit((p) => ({ ...p, sections: p.sections.map((s) => (s.id === id ? fn(s, p) : s)) }), key);

export function setCell(sectionId: string, ch: ChannelId, cell: number, pattern: string | null, key = ''): void {
  const s = get().project.sections.find((x) => x.id === sectionId);
  if (!s || s.cells[ch][cell] === pattern) return;
  mapSection(sectionId, (x) => ({ ...x, cells: { ...x.cells, [ch]: x.cells[ch].map((v, i) => (i === cell ? pattern : v)) } }), key);
}
export const resizeSongSection = (id: string, bars: number, key = ''): void => mapSection(id, (s) => (s.bars === bars ? s : resizeSection(s, Math.max(1, Math.min(256, bars)))), key);
export function moveSection(id: string, to: number): void {
  edit((p) => {
    const from = p.sections.findIndex((s) => s.id === id);
    const at = Math.max(0, Math.min(p.sections.length - 1, to));
    if (from < 0 || from === at) return p;
    const list = p.sections.slice();
    const [s] = list.splice(from, 1);
    list.splice(at, 0, s as Section);
    return { ...p, sections: list };
  }, `move.${id}`);
}
export function duplicateSection(id: string): void {
  edit((p) => {
    const at = p.sections.findIndex((s) => s.id === id);
    const s = p.sections[at];
    if (!s) return p;
    return { ...p, sections: [...p.sections.slice(0, at + 1), { ...s, id: newId('s'), name: `${s.name} copy`.slice(0, 40) }, ...p.sections.slice(at + 1)] };
  });
}
export function deleteSection(id: string): void {
  const s = get().project.sections.find((x) => x.id === id);
  if (!s) return;
  edit((p) => ({ ...p, sections: p.sections.filter((x) => x.id !== id) }));
  toast(`Deleted ${s.name}`, { undo: true });
}
export function addSection(type: SectionType, bars: number, at: number, empty = false): void {
  edit((p) => {
    const nth = p.sections.filter((s) => s.type === type).length;
    const body = empty ? null : writeSection(type, bars, arrangeContext(p, p.spec, `add${p.updatedAt}`), { nth, previous: p.sections[at - 1]?.type ?? null, next: p.sections[at]?.type ?? null });
    const s: Section = { ...blankSection(type, bars), name: nth ? `${SECTION_NAMES[type]} ${nth + 1}` : SECTION_NAMES[type], ...(body ?? {}) };
    return { ...p, sections: [...p.sections.slice(0, at), s, ...p.sections.slice(at)] };
  });
}
/** Write a section again, optionally as another type. */
export function rewriteSection(id: string, type?: SectionType): void {
  edit((p) => {
    const at = p.sections.findIndex((s) => s.id === id);
    const s = p.sections[at];
    if (!s) return p;
    const t = type ?? s.type;
    const nth = p.sections.slice(0, at).filter((x) => x.type === t).length;
    const body = writeSection(t, s.bars, arrangeContext(p, p.spec, `again${p.updatedAt}`), { nth, previous: p.sections[at - 1]?.type ?? null, next: p.sections[at + 1]?.type ?? null });
    const named = type && type !== s.type ? { name: nth ? `${SECTION_NAMES[t]} ${nth + 1}` : SECTION_NAMES[t] } : {};
    return { ...p, sections: p.sections.map((x) => (x.id === id ? { ...s, ...named, type: t, ...body } : x)) };
  });
}
export const renameSection = (id: string, name: string): void => mapSection(id, (s) => ({ ...s, name: name.slice(0, 40) }), `rename.${id}`);
export function setAutomation(sectionId: string, target: string, points: AutoPoint[], key = ''): void {
  mapSection(sectionId, (s) => {
    const auto = { ...s.auto };
    if (points.length) auto[target] = points.slice().sort((a, b) => a.x - b.x);
    else delete auto[target];
    return { ...s, auto };
  }, key);
}
export function clearAutomation(target: string): void {
  edit((p) => ({ ...p, sections: p.sections.map((s) => {
    if (!s.auto[target]) return s;
    const auto = { ...s.auto };
    delete auto[target];
    return { ...s, auto };
  }) }));
}
/** Arrange the whole track again around the patterns that are there. */
export function autoArrange(minutes?: number): void {
  edit((p) => {
    const spec: MusicSpec = { ...p.spec, seed: newSeed(), ...(minutes ? { minutes } : {}) };
    return { ...p, sections: rearrange(p, { ...spec, seed: p.spec.seed }, `auto${spec.seed}`), spec: { ...p.spec, minutes: spec.minutes } };
  });
  toast('Wrote a new arrangement from your patterns', { undo: true });
}

// ------------------------------------------------------------------------ live

/** Playing something by hand means wanting to hear it, so a launch also starts the music. */
function send(patterns: Partial<Record<ChannelId, string | null>>): void {
  if (get().mode !== 'live') setMode('live');
  if (get().playing) {
    set((s) => ({ liveNext: { ...s.liveNext, ...patterns } }));
    host.post({ t: 'launch', patterns, now: false });
    return;
  }
  set((s) => ({ liveNow: { ...s.liveNow, ...patterns }, liveNext: {} }));
  if (Object.values(patterns).some(Boolean)) void play();
}
export const launch = (ch: ChannelId, pattern: string | null): void => send({ [ch]: pattern });
/** What every channel plays in a section. */
function scenePatterns(index: number): Record<ChannelId, string | null> {
  const { project } = get();
  const s = project.sections[index];
  return Object.fromEntries(CHANNEL_IDS.map((ch) => {
    if (ch === 'fx') return [ch, s?.cells.fx[0] ?? null];
    // Many sections fade parts in, so take the first block where the channel plays.
    return [ch, s ? (s.cells[ch].find(Boolean) ?? null) : project.channels[ch].sel];
  })) as Record<ChannelId, string | null>;
}
export const launchScene = (index: number): void => {
  if (index < Math.max(1, get().project.sections.length)) send(scenePatterns(index));
};
export function setQuantize(steps: number): void {
  set({ quantize: steps });
  host.post({ t: 'quantize', steps });
}
export function setPerf(state: Partial<PerfState>): void {
  set((s) => ({ perf: { ...s.perf, ...state } }));
  host.post({ t: 'perf', state });
}
export function resetPerf(): void {
  set({ perf: { ...PERF_OFF } });
  host.post({ t: 'perf', state: { ...PERF_OFF } });
}

// --------------------------------------------------------------------- samples

export function sampleData(id: string): SampleData | null {
  const own = get().samples.find((s) => s.id === id);
  if (own) return { sr: own.sr, L: own.L, R: own.R };
  return renderKitSample(id);
}
function loadSample(id: string): void {
  if (host.sampleMap().has(id)) return;
  const d = sampleData(id);
  if (d) host.addSample(id, d);
}
export const sampleName = (id: string): string => get().samples.find((s) => s.id === id)?.name ?? SAMPLE_KIT.find((s) => s.id === id)?.name ?? 'Missing sample';
export function assignSample(ch: ChannelId, id: string | null): void {
  if (id) loadSample(id);
  edit((p) => {
    const c = p.channels[ch];
    if (!id) return withChannel(p, ch, { sample: null });
    // Samples play in full by default; the envelope and filter can shape them from there.
    return withChannel(p, ch, { sample: id, params: { ...c.params, atk: 0.0005, dec: 4, sus: 1, rel: 0.12, cut: 20000, res: 0, trim: 0, hp: Math.min(c.params.hp ?? 20, 120) } });
  });
  if (id && !get().playing) void audition(ch, 60);
}
/** Play a sample on its own, straight to the output. */
export async function previewSample(id: string): Promise<void> {
  if (!(await ensureAudio()) || !host.ctx) return;
  const d = sampleData(id);
  if (!d) return;
  const buffer = host.ctx.createBuffer(2, d.L.length, d.sr);
  buffer.copyToChannel(d.L as Float32Array<ArrayBuffer>, 0);
  buffer.copyToChannel(d.R as Float32Array<ArrayBuffer>, 1);
  const node = host.ctx.createBufferSource();
  const gain = host.ctx.createGain();
  gain.gain.value = 0.7 * volumeGain(get().volume);
  node.buffer = buffer;
  node.connect(gain).connect(host.ctx.destination);
  node.start();
}
const MAX_SAMPLE_SECONDS = 30;
export async function importSamples(files: Iterable<File>): Promise<void> {
  for (const file of files) {
    try {
      const data = await file.arrayBuffer();
      // Decoding and resampling go through an OfflineAudioContext at the engine's own rate.
      const sr = host.ctx?.sampleRate ?? 44100;
      const decoded = await new OfflineAudioContext(2, 1, sr).decodeAudioData(data);
      const n = Math.min(decoded.length, Math.round(MAX_SAMPLE_SECONDS * decoded.sampleRate));
      const L = decoded.getChannelData(0).slice(0, n);
      const R = decoded.numberOfChannels > 1 ? decoded.getChannelData(1).slice(0, n) : L.slice();
      const sample: repo.SavedSample = { id: newId('w'), name: file.name.replace(/\.[^.]+$/, '').slice(0, 60), sr: decoded.sampleRate, L, R, savedAt: Date.now() };
      await repo.put('samples', sample).catch(fail);
      set((s) => ({ samples: [...s.samples, sample] }));
      toast(decoded.length > n ? `${sample.name}: kept the first ${MAX_SAMPLE_SECONDS} seconds` : `Added ${sample.name}`);
    } catch {
      toast(`${file.name} could not be read. Use WAV, MP3, OGG, FLAC or M4A.`, { tone: 'error' });
    }
  }
}
export async function deleteSample(id: string): Promise<void> {
  const users = CHANNEL_IDS.filter((c) => get().project.channels[c].sample === id);
  if (users.length) edit((p) => users.reduce((q, c) => withChannel(q, c, { sample: null }), p));
  await repo.remove('samples', id).catch(fail);
  host.removeSample(id);
  set((s) => ({ samples: s.samples.filter((x) => x.id !== id) }));
}

// ---------------------------------------------------------------------- tracks

function openProject(project: Project, options: { dirty: boolean; stored?: boolean; from?: number }): void {
  endGesture();
  const { project: old, past, playing } = get();
  for (const c of Object.values(project.channels)) if (c.sample) loadSample(c.sample);
  cue = options.from ?? 0;
  set({
    project, past: [...past.slice(-60), old], future: [], dirty: options.dirty, saved: options.stored ? 'saved' : 'unsaved', liveNow: {}, liveNext: {}, follow: true,
    loop: { on: false, start: 0, end: 0 }, mode: 'song', automation: `${(['acid', 'lead', 'arp', 'pad'] as const).find((c) => !project.channels[c].mute) ?? 'bass'}.cut`,
  });
  host.post({ t: 'loop', on: false, start: 0, end: 0 });
  resetPerf();
  if (playing) void play();
}

/** Compose at once, then let the worker set the faders. Hands off if they were moved meanwhile. */
export function composeTrack(spec: MusicSpec, prompt = ''): Project {
  const project = composeProject(spec, { prompt });
  // An intro can be a kick on its own for a while, which sounds like a fault right after pressing Create.
  const from = fullFrom(project);
  openProject(project, { dirty: true, from });
  const intro = (): void => {
    rewind();
    if (!get().playing) void play();
  };
  toast(from ? `Wrote "${project.name}". It starts at ${clock(from * stepSeconds(project.bpm))}, with most parts in.` : `Wrote "${project.name}"`, { undo: true, ...(from ? { action: { label: 'Play the intro', run: intro } } : {}) });
  set({ balancing: true });
  balanceInBackground(project).then((mixed) => {
    const now = get().project;
    if (now.id !== project.id) return;
    quietly((p) => {
      let next = p;
      for (const ch of CHANNEL_IDS) {
        const before = project.channels[ch].params.vol;
        if (p.channels[ch].params.vol === before) next = withParams(next, ch, { vol: mixed.channels[ch].params.vol as number });
      }
      return p.master.limit === project.master.limit ? { ...next, master: { ...next.master, limit: mixed.master.limit as number } } : next;
    });
    set({ dirty: true, saved: 'unsaved' });
  }).catch(fail).finally(() => set({ balancing: false }));
  return project;
}
export function composeFromPrompt(text: string, base: Partial<MusicSpec>, seed: number): string[] {
  const { spec, understood } = readPrompt(text, seed, base);
  composeTrack(spec, text.trim());
  return understood;
}
export function rebalance(): void {
  set({ balancing: true });
  const before = get().project;
  balanceInBackground(before, true).then((mixed) => {
    if (get().project.id !== before.id) return;
    edit((p) => {
      let next = p;
      for (const ch of CHANNEL_IDS) next = withParams(next, ch, { vol: mixed.channels[ch].params.vol as number });
      return { ...next, master: { ...next.master, limit: mixed.master.limit as number, gain: mixed.master.gain as number } };
    });
    toast('Balanced the mix', { undo: true });
  }).catch(fail).finally(() => set({ balancing: false }));
}
export const openDemoTrack = (demo: Demo): void => openProject(openDemo(demo), { dirty: false });
export function blankTrack(): void {
  const { project } = get();
  const base = composeProject({ ...project.spec, seed: newSeed() }, { name: 'Untitled' });
  const patterns: Record<string, Pattern> = {};
  const channels = { ...base.channels };
  for (const ch of CHANNEL_IDS) {
    const id = newId('p');
    patterns[id] = { id, ch, name: 'Main', len: 16, notes: ch === 'kick' ? [0, 4, 8, 12].map((t) => ({ t, d: 1, p: 60, v: 0.95, c: 1 })) : [] };
    channels[ch] = { ...channels[ch], slots: [id], sel: id, mute: false };
  }
  openProject({ ...base, channels, patterns, sections: [{ ...blankSection('groove', 16), cells: { ...blankSection('groove', 16).cells, kick: [0, 1, 2, 3].map(() => channels.kick.sel) } }] }, { dirty: true });
  set({ mode: 'loop' });
}
export async function openSaved(id: string): Promise<void> {
  const p = await repo.get('projects', id);
  if (!p) return toast('That track is no longer in this browser', { tone: 'error' });
  try {
    openProject(readProject(p), { dirty: false, stored: true });
  } catch (e) {
    fail(e);
  }
}
export function duplicateTrack(): void {
  openProject(duplicateProject(get().project, `${get().project.name} copy`), { dirty: true });
  toast('You are now working on a copy');
}
export const renameTrack = (name: string): void => edit((p) => ({ ...p, name: name.slice(0, 80) || p.name }), 'name');
export async function deleteTrack(id: string): Promise<void> {
  await repo.remove('projects', id).catch(fail);
  await refreshTracks();
  if (get().project.id === id) set({ dirty: false });
}
export const refreshTracks = async (): Promise<void> => set({ tracks: await repo.listProjects().catch(() => []) });

// --------------------------------------------------------------- import, export

const fileName = (): string => safeFileName(get().project.name);
/** Only the samples a project really uses travel with it. */
function embedded(p: Project): Record<string, { name: string; sr: number; L: string; R: string }> {
  const out: Record<string, { name: string; sr: number; L: string; R: string }> = {};
  for (const c of Object.values(p.channels)) {
    const s = c.sample ? get().samples.find((x) => x.id === c.sample) : undefined;
    if (s) out[s.id] = { name: s.name, sr: s.sr, L: toBase64(s.L), R: toBase64(s.R) };
  }
  return out;
}
function toBase64(x: Float32Array): string {
  const pcm = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round((x[i] as number) * 32767)));
  const bytes = new Uint8Array(pcm.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}
function fromBase64(text: string): Float32Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const pcm = new Int16Array(bytes.buffer);
  return Float32Array.from(pcm, (v) => v / 32767);
}

export async function exportProject(): Promise<void> {
  const p = tidy(get().project);
  const file = { kind: FILE_KIND, project: p, samples: embedded(p) };
  await saved(saveFiles([textEntry(`${fileName()}.json`, JSON.stringify(file))], fileName()));
}
export const exportMidi = (): Promise<void> => saved(saveFiles([bytesEntry(`${fileName()}.mid`, songToMidi(get().project))], `${fileName()} MIDI`));
export async function exportPatternMidi(id: string): Promise<void> {
  const { project } = get();
  const p = project.patterns[id];
  if (p) await saved(saveFiles([bytesEntry(`${fileName()} ${CHANNELS[p.ch].name} ${safeFileName(p.name)}.mid`, patternToMidi(project, p))], `${fileName()} pattern`));
}
async function saved(result: Promise<string>): Promise<void> {
  try {
    toast(`Exported ${await result}`);
  } catch (e) {
    if ((e as Error).message === 'Nothing was saved.') toast('Nothing was saved.');
    else fail(e);
  }
}

export async function exportAudio(options: RenderOptions, what: string): Promise<void> {
  const { project } = get();
  if (options.loopSteps === undefined && !project.sections.length) return toast('The song is empty. Add a section first, or export the loop.', { tone: 'error' });
  const stopper = new AbortController();
  set({ job: { label: `Rendering ${what}`, value: 0, cancel: () => stopper.abort() } });
  try {
    for (const c of Object.values(project.channels)) if (c.sample) loadSample(c.sample);
    const used = new Map([...host.sampleMap()].filter(([id]) => Object.values(project.channels).some((c) => c.sample === id)));
    const files = await renderInBackground(project, options, fileName(), used, (value) => set((s) => (s.job ? { job: { ...s.job, value } } : {})), stopper.signal);
    set((s) => (s.job ? { job: { ...s.job, label: 'Saving', value: 1 } } : {}));
    await saved(saveFiles(files.map((f) => f.entry), options.stems ? `${fileName()} stems` : fileName()));
  } catch (e) {
    if ((e as Error).name !== 'AbortError') fail(e);
    else toast('Export cancelled');
  } finally {
    set({ job: null });
  }
}

/** Accepts project, sound and pattern files, in any mix. */
export async function importFiles(files: Iterable<File>): Promise<void> {
  const audio: File[] = [];
  for (const file of files) {
    if (/^audio\//.test(file.type) || /\.(wav|mp3|ogg|flac|m4a|aif+)$/i.test(file.name)) {
      audio.push(file);
      continue;
    }
    try {
      const data = (await readJson(file)) as { kind?: string; items?: unknown[]; samples?: Record<string, { name: string; sr: number; L: string; R: string }> };
      if (data.kind === 'techno-lab/presets') await importPresets(data.items ?? []);
      else if (data.kind === 'techno-lab/patterns') await importPatterns(data.items ?? []);
      else {
        const project = readProject(data);
        for (const [id, s] of Object.entries(data.samples ?? {})) {
          if (get().samples.some((x) => x.id === id)) continue;
          const sample: repo.SavedSample = { id, name: String(s.name).slice(0, 60), sr: Number(s.sr) || 44100, L: fromBase64(s.L), R: fromBase64(s.R), savedAt: Date.now() };
          await repo.put('samples', sample).catch(fail);
          set((st) => ({ samples: [...st.samples, sample] }));
        }
        const clash = (await repo.get('projects', project.id)) !== undefined;
        openProject(clash ? { ...project, id: newId('t') } : project, { dirty: true });
        toast(`Opened ${project.name}`);
      }
    } catch (e) {
      fail(e);
    }
  }
  if (audio.length) await importSamples(audio);
}
async function importPresets(items: unknown[]): Promise<void> {
  let n = 0;
  for (const x of items.slice(0, 500)) {
    const i = x as Partial<repo.SavedPreset>;
    if (!i.ch || !CHANNEL_IDS.includes(i.ch) || typeof i.params !== 'object') continue;
    const params = Object.fromEntries(paramsFor(i.ch).filter((p) => typeof i.params?.[p.id] === 'number').map((p) => [p.id, clampParam(p, i.params?.[p.id] as number)]));
    const preset: repo.SavedPreset = { id: newId('u'), ch: i.ch, name: String(i.name ?? 'Sound').slice(0, 40), params, savedAt: Date.now() };
    await repo.put('presets', preset);
    set((s) => ({ presets: [...s.presets, preset] }));
    n++;
  }
  toast(`Imported ${n} sound${n === 1 ? '' : 's'}`);
}
async function importPatterns(items: unknown[]): Promise<void> {
  let n = 0;
  for (const x of items.slice(0, 500)) {
    const i = x as Partial<repo.SavedPattern>;
    const ch = i.pattern?.ch;
    if (!ch || !CHANNEL_IDS.includes(ch)) continue;
    const item: repo.SavedPattern = { id: newId('l'), name: String(i.name ?? 'Pattern').slice(0, 40), pattern: cleanPattern(i.pattern, ch, newId('p')), root: Number(i.root) || 0, savedAt: Date.now() };
    await repo.put('patterns', item);
    set((s) => ({ patternShelf: [...s.patternShelf, item] }));
    n++;
  }
  toast(`Imported ${n} pattern${n === 1 ? '' : 's'}`);
}
export const exportPresets = (): Promise<void> => saved(saveFiles([textEntry('Techno Lab sounds.json', JSON.stringify({ kind: 'techno-lab/presets', items: get().presets }))], 'Techno Lab sounds'));
export const exportPatterns = (): Promise<void> => saved(saveFiles([textEntry('Techno Lab patterns.json', JSON.stringify({ kind: 'techno-lab/patterns', items: get().patternShelf }))], 'Techno Lab patterns'));

/** Bar and beat of a step position, counted from one. */
export function readBar(pos: number): string {
  const bar = Math.floor(pos / STEPS_PER_BAR) + 1;
  const beat = Math.floor((pos % STEPS_PER_BAR) / 4) + 1;
  return `${bar}.${beat}`;
}
export function sectionAt(project: Project, step: number): { index: number; cell: number } | null {
  const starts = sectionStarts(project.sections);
  for (let i = starts.length - 1; i >= 0; i--) {
    const start = (starts[i] as number) * STEPS_PER_BAR;
    if (step >= start && step < start + (project.sections[i] as Section).bars * STEPS_PER_BAR) return { index: i, cell: Math.floor((step - start) / (STEPS_PER_BAR * 4)) };
  }
  return null;
}

export { applyInstructions, SCALES };
