/** The step sequencer: fifteen channels, up to 64 steps, and a lane for the finer points of each step. */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { CELL_STEPS, CHANNEL_IDS, CHANNELS, isMelodic, slotLetter, sounding } from '../core/types.ts';
import type { ChannelId, Pattern, Project } from '../core/types.ts';
import { clock, nextEntry, sectionStarts, stepSeconds } from '../core/timing.ts';
import {
  clearPattern, copyPattern, deletePattern, duplicatePattern, euclidFill, exportPatternMidi, host, newPattern, pastePattern, randomise, renamePattern, resizePattern, select, selectSlot,
  setStep, setStepField, setSwing, setView, shelvePattern, shiftPattern, toggleMute, toggleSolo, vary,
} from '../state/actions.ts';
import { endGesture } from '../state/edit.ts';
import { useNow } from '../state/session.ts';
import { get, set, useLab } from '../state/store.ts';
import type { Lane } from '../state/store.ts';
import { cx, DialogBox, IconButton, Menu, MuteSolo, NameField, NumberField, Pick, Segmented, Slider } from './controls.tsx';
import { useFrame, useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

/** The pattern a channel is sounding right now, or null when it rests. */
export function playingPattern(p: Project, ch: ChannelId): string | null {
  const { mode, liveNow } = get();
  if (mode === 'live') return liveNow[ch] ?? null;
  if (mode === 'loop') return p.channels[ch].sel;
  const { section, cell } = useNow.getState();
  return p.sections[section]?.cells[ch][cell] ?? null;
}

/** The pattern to show: what is playing if the view follows along, otherwise the selected slot. */
export function useShown(ch: ChannelId): { pattern: Pattern; resting: boolean; following: boolean } {
  const project = useLab((s) => s.project);
  const following = useLab((s) => s.follow && s.playing && s.mode !== 'loop');
  const live = useLab((s) => s.liveNow[ch]);
  const cell = useNow((s) => s.section * 1000 + s.cell);
  void live;
  void cell;
  const sel = project.channels[ch].sel;
  const id = following ? playingPattern(project, ch) : sel;
  return { pattern: (project.patterns[id ?? sel] ?? project.patterns[sel]) as Pattern, resting: following && id === null, following };
}

/** Step inside the pattern that the channel is on, or -1. */
function stepNow(p: Project, len: number): number {
  const s = host.state;
  if (!s.playing) return -1;
  const pos = host.position;
  if (s.mode === 'song') {
    const { section } = useNow.getState();
    const start = (sectionStarts(p.sections)[section] ?? 0) * 16;
    return Math.floor(pos - start) % len;
  }
  return Math.floor(pos) % len;
}

export function Steps(): ReactNode {
  const zoomWanted = useLab((s) => s.zoom);
  const page = useLab((s) => s.page);
  const layout = useLayout();
  const zoom = layout === 'phone' ? 16 : zoomWanted;
  const pages = CELL_STEPS / zoom;
  const from = Math.min(page, pages - 1) * zoom;
  const follow = useLab((s) => s.follow);

  // Turn the page with the music, but only while following and never under someone's finger.
  const busy = useRef(false);
  useFrame(() => {
    if (!get().follow || !host.state.playing || pages === 1 || busy.current) return;
    const { section } = useNow.getState();
    const { project, mode } = get();
    const start = mode === 'song' ? (sectionStarts(project.sections)[section] ?? 0) * 16 : 0;
    const want = Math.floor((((host.position - start) % CELL_STEPS) + CELL_STEPS) % CELL_STEPS / zoom);
    if (want !== get().page) set({ page: want });
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PatternBar />
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2">
        <div className="flex items-center gap-2">
          {layout !== 'phone' && <Segmented label="Steps shown" value={zoom} options={[[16, '16'], [32, '32'], [64, '64']]} onChange={(z) => set({ zoom: z as 16 | 32 | 64, page: 0 })} />}
          {pages > 1 && (
            <Segmented label="Bars shown" value={Math.min(page, pages - 1)} onChange={(p) => set({ page: p, follow: false })}
              options={Array.from({ length: pages }, (_, i) => [i, zoom === 16 ? `Bar ${i + 1}` : `Bars ${i * 2 + 1}-${i * 2 + 2}`] as const)} className="[&>button]:!px-2" />
          )}
        </div>
        <div className="flex flex-1 items-center justify-end gap-4">
          {layout !== 'phone' && <Swing />}
          <button type="button" className="btn btn-bare !px-2.5" aria-pressed={follow} onClick={() => set({ follow: !follow })} title="Show what each channel is playing (F)">Follow</button>
        </div>
      </div>
      <div className="scroll-y min-h-0 flex-1 px-1.5" onPointerDownCapture={() => (busy.current = true)} onPointerUpCapture={() => (busy.current = false)} onPointerCancelCapture={() => (busy.current = false)}>
        <div className="flex min-h-full flex-col gap-[2px] pb-1">
          {CHANNEL_IDS.map((ch) => <Row key={ch} ch={ch} from={from} zoom={zoom} />)}
        </div>
      </div>
      <StepLane from={from} zoom={zoom} />
    </div>
  );
}

function Swing(): ReactNode {
  const swing = useLab((s) => s.project.swing);
  return (
    <div className="flex items-center gap-2 text-fog" title="Pushes every second sixteenth note later">
      Swing<div className="w-[92px]"><Slider label="Swing" showLabel={false} value={swing} text={`${Math.round(swing * 100)}%`} onChange={setSwing} onEnd={endGesture} /></div><span className="num w-8">{Math.round(swing * 100)}%</span>
    </div>
  );
}

/** Why a row is silent, for the ones that are. */
function useSilence(ch: ChannelId, resting: boolean): string | null {
  const layout = useLayout();
  const muted = useLab((s) => s.project.channels[ch].mute);
  const heard = useLab((s) => sounding(s.project.channels).includes(ch));
  const plain = useLab((s) => s.mode === 'song' && !s.loop.on);
  const sections = useLab((s) => s.project.sections);
  const bpm = useLab((s) => s.project.bpm);
  const section = useNow((s) => s.section);
  const cell = useNow((s) => s.cell);
  // Wider screens show this with the M and S buttons.
  if (!heard) return layout === 'phone' ? (muted ? 'Switched off' : 'Another part is solo') : null;
  if (!resting || !plain) return null;
  const at = nextEntry(sections, ch, section, cell);
  return at === null ? 'Finished' : `Comes in at ${clock(at * stepSeconds(bpm))}`;
}

const Row = memo(function Row({ ch, from, zoom }: { ch: ChannelId; from: number; zoom: number }): ReactNode {
  const info = CHANNELS[ch];
  const selected = useLab((s) => s.selected === ch);
  const silent = useLab((s) => !sounding(s.project.channels).includes(ch));
  const { pattern, resting } = useShown(ch);
  const silence = useSilence(ch, resting);
  const slot = useLab((s) => slotLetter(s.project.channels[ch].slots.indexOf(pattern.id)));
  const pads = useRef<HTMLDivElement>(null);
  const lit = useRef<Element | null>(null);

  useFrame(() => {
    const step = resting ? -1 : stepNow(get().project, pattern.len);
    let el: Element | null = null;
    if (step >= 0 && pads.current) {
      // Short loops repeat across the view; light the copy nearest to the bar line position.
      const at = ((Math.floor(host.position) % CELL_STEPS) + CELL_STEPS) % CELL_STEPS;
      let best = -1;
      for (let g = step; g < CELL_STEPS; g += pattern.len) if (g >= from && g < from + zoom && (best < 0 || Math.abs(g - at) < Math.abs(best - at))) best = g;
      if (best >= 0) el = pads.current.children[best - from] ?? null;
    }
    if (el === lit.current) return;
    lit.current?.classList.remove('now');
    el?.classList.add('now');
    lit.current = el;
  });
  useEffect(() => () => lit.current?.classList.remove('now'), [from, zoom, pattern.id]);

  return (
    <div className={cx('flex min-h-[34px] flex-1 items-stretch gap-2 rounded-lg py-[3px] pr-1.5 pl-1 phone:min-h-[27px] phone:py-[2px]', selected && 'row-on')} style={{ '--c': info.color }}>
      <button type="button" className="flex w-[74px] flex-none items-center gap-2 text-left phone:w-[122px]" onClick={() => select(ch)} aria-pressed={selected} aria-label={`Select ${info.name}`}>
        <span className="h-5 w-[4px] flex-none rounded-full" style={{ background: info.color, opacity: silent ? 0.35 : 1 }} />
        <span className={cx('min-w-0 flex-1 truncate font-semibold', silent ? 'text-[#6d7681]' : 'text-lamp')}><span className="phone:hidden">{info.short}</span><span className="hidden phone:inline">{info.name}</span></span>
        <span className="num hidden w-3 text-[11px] font-bold text-fog phone:inline" title={`Pattern ${slot}: ${pattern.name}`}>{resting ? '' : slot}</span>
      </button>
      <div className="hidden items-center phone:flex"><MuteSolo ch={ch} onMute={() => toggleMute(ch)} onSolo={(only) => toggleSolo(ch, only)} /></div>
      <div className="relative flex min-w-0 flex-1 items-stretch">
        <Pads ref={pads} pattern={pattern} from={from} zoom={zoom} dim={silent || resting} label={info.name} />
        {silence && <span className="num pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md bg-[#101214e0] px-2 py-0.5 text-[12px] font-semibold text-mist">{silence}</span>}
      </div>
    </div>
  );
});

interface Cell {
  v: number;
  c: number;
  held: boolean;
}
export function cellsOf(p: Pattern): (Cell | null)[] {
  const out: (Cell | null)[] = new Array<Cell | null>(p.len).fill(null);
  const long = isMelodic(p.ch) || p.ch === 'fx';
  for (const n of p.notes) {
    if (n.t >= p.len) continue;
    const t = Math.round(n.t) % p.len;
    if (long) for (let k = 1; k < n.d - 0.3 && t + k < p.len; k++) out[t + k] ??= { v: 0, c: 1, held: true };
  }
  for (const n of p.notes) {
    if (n.t >= p.len) continue;
    const t = Math.round(n.t) % p.len;
    const old = out[t];
    out[t] = { v: Math.max(n.v, old && !old.held ? old.v : 0), c: Math.max(n.c, old && !old.held ? old.c : 0), held: false };
  }
  return out;
}

const Pads = memo(function Pads({ pattern, from, zoom, dim, label, ref }: { pattern: Pattern; from: number; zoom: number; dim: boolean; label: string; ref: { current: HTMLDivElement | null } }): ReactNode {
  const cells = useMemo(() => cellsOf(pattern), [pattern]);
  const paint = useRef<{ on: boolean; last: number; key: string } | null>(null);
  const stepAt = (e: PointerEvent): number => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return -1;
    const x = Math.floor(((e.clientX - box.left) / box.width) * zoom);
    return x < 0 || x >= zoom ? -1 : from + x;
  };
  const down = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const g = stepAt(e);
    if (g < 0) return;
    const step = g % pattern.len;
    select(pattern.ch);
    if (playingPattern(get().project, pattern.ch) !== pattern.id || !get().follow) selectIfNeeded(pattern);
    const cell = cells[step];
    const on = !(cell && !cell.held);
    paint.current = { on, last: g, key: `paint${performance.now()}` };
    setStep(pattern.id, step, on, 0.85, paint.current.key);
    if (e.pointerType === 'mouse') e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const p = paint.current;
    if (!p) return;
    const g = stepAt(e);
    if (g < 0 || g === p.last) return;
    p.last = g;
    setStep(pattern.id, g % pattern.len, p.on, 0.85, p.key);
  };
  const up = (): void => {
    paint.current = null;
    endGesture();
  };
  return (
    <div
      ref={ref} className={cx('pads min-w-0 flex-1', dim && 'dim')} role="group" aria-label={`${label} steps`} style={{ gridTemplateColumns: `repeat(${zoom}, minmax(0, 1fr))` }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
    >
      {Array.from({ length: zoom }, (_, i) => {
        const g = from + i;
        const c = cells[g % pattern.len];
        const on = !!c && !c.held;
        return (
          <button
            key={i} type="button" className="pad" tabIndex={-1} aria-label={`Step ${g + 1}`} aria-pressed={on} data-on={on} data-held={!!c?.held} data-strong={g % 4 === 0} data-off={g >= pattern.len && pattern.len < 16} data-rare={on && c.c < 1}
            style={{ ...(on ? { '--v': `${Math.round(28 + c.v * 72)}%`, '--rare': c.c } : {}), ...(i % 4 === 0 && i > 0 && zoom < 64 ? { marginLeft: 3 } : {}) }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              setStep(pattern.id, g % pattern.len, !on);
            }}
          />
        );
      })}
    </div>
  );
});
function selectIfNeeded(p: Pattern): void {
  if (get().project.channels[p.ch].sel !== p.id) selectSlot(p.ch, p.id);
}

// ------------------------------------------------------------------- the lane

const LANES: Record<Lane, { name: string; field: 'v' | 'c' | 'm' | 'd'; read: (n: { t: number; d: number; v: number; c: number }) => number; write: (x: number) => number; text: (x: number) => string; mid?: boolean }> = {
  velocity: { name: 'Velocity', field: 'v', read: (n) => n.v, write: (x) => Math.max(0.05, Math.round(x * 100) / 100), text: (x) => `${Math.round(x * 100)}%` },
  chance: { name: 'Chance', field: 'c', read: (n) => n.c, write: (x) => Math.max(0.05, Math.round(x * 20) / 20), text: (x) => `${Math.round(x * 100)}% of the time` },
  timing: { name: 'Timing', field: 'm', read: (n) => n.t - Math.round(n.t) + 0.5, write: (x) => Math.max(-0.45, Math.min(0.45, Math.round((x - 0.5) * 20) / 20)), text: (x) => (Math.abs(x) < 0.01 ? 'On the grid' : `${Math.abs(Math.round(x * 100))}% ${x < 0 ? 'early' : 'late'}`), mid: true },
  length: { name: 'Length', field: 'd', read: (n) => Math.min(1, Math.sqrt(n.d / 16)), write: (x) => Math.max(0.1, Math.round(x * x * 16 * 4) / 4), text: (x) => `${x} step${x === 1 ? '' : 's'}` },
};

function StepLane({ from, zoom }: { from: number; zoom: number }): ReactNode {
  const ch = useLab((s) => s.selected);
  const lane = useLab((s) => s.lane);
  const { pattern } = useShown(ch);
  const [hint, setHint] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const L = LANES[lane];
  const dragging = useRef(false);
  const color = CHANNELS[ch].color;
  const values = useMemo(() => {
    const m = new Map<number, number>();
    for (const n of pattern.notes) if (n.t < pattern.len) m.set(Math.round(n.t) % pattern.len, L.read(n));
    return m;
  }, [pattern, L]);
  const apply = (e: PointerEvent): void => {
    const b = box.current?.getBoundingClientRect();
    if (!b) return;
    const i = Math.floor(((e.clientX - b.left) / b.width) * zoom);
    if (i < 0 || i >= zoom) return;
    const step = (from + i) % pattern.len;
    if (!values.has(step)) return;
    const v = L.write(Math.min(1, Math.max(0, 1 - (e.clientY - b.top) / b.height)));
    selectIfNeeded(pattern);
    setStepField(pattern.id, step, L.field, v);
    setHint(`Step ${step + 1}: ${L.text(v)}`);
  };
  return (
    <div className="flex items-stretch gap-2 border-t border-[#2a2e33] px-2.5 pt-2 pb-2.5">
      <div className="flex w-[74px] flex-none flex-col justify-between phone:w-[174px]">
        <Pick label="What the bars show" value={lane} onChange={(l) => set({ lane: l })} options={(Object.keys(LANES) as Lane[]).map((l) => [l, LANES[l].name] as const)} />
        <span className="hidden truncate text-[11px] text-fog phone:block" aria-live="polite">{hint || `${CHANNELS[ch].name}, ${pattern.name}`}</span>
      </div>
      <div
        ref={box} className="pads relative !h-[52px] min-w-0 flex-1 touch-none" style={{ gridTemplateColumns: `repeat(${zoom}, minmax(0, 1fr))` }} role="group" aria-label={`${L.name} per step`}
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          apply(e);
        }}
        onPointerMove={(e) => dragging.current && apply(e)}
        onPointerUp={() => {
          dragging.current = false;
          endGesture();
        }}
        onPointerCancel={() => (dragging.current = false)}
      >
        {Array.from({ length: zoom }, (_, i) => {
          const v = values.get((from + i) % pattern.len);
          return (
            <div key={i} className="relative overflow-hidden rounded-[3px] bg-well" style={i % 4 === 0 && i > 0 && zoom < 64 ? { marginLeft: 3 } : undefined}>
              {v !== undefined && (L.mid
                ? <div className="absolute inset-x-0" style={{ background: color, bottom: `${Math.min(v, 0.5) * 100}%`, height: `max(2px, ${Math.abs(v - 0.5) * 100}%)` }} />
                : <div className="absolute inset-x-0 bottom-0 rounded-[2px]" style={{ background: color, height: `${Math.max(4, v * 100)}%`, opacity: 0.85 }} />)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- pattern bar

/** Slots and tools for the selected channel's pattern. Shared with the piano roll. */
export function PatternBar({ children }: { children?: ReactNode }): ReactNode {
  const ch = useLab((s) => s.selected);
  const channel = useLab((s) => s.project.channels[ch]);
  const patterns = useLab((s) => s.project.patterns);
  const { pattern, following } = useShown(ch);
  const [euclid, setEuclid] = useState(false);
  const info = CHANNELS[ch];
  const pick = useCallback((id: string) => selectSlot(ch, id), [ch]);
  const layout = useLayout();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pt-3 pb-2.5" style={{ '--c': info.color }}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-6 w-[5px] flex-none rounded-full" style={{ background: info.color }} />
        <select className="field !w-auto !bg-transparent !pl-1 text-[15px] font-bold" aria-label="Channel" value={ch} onChange={(e) => select(e.target.value as ChannelId)}>
          {CHANNEL_IDS.map((c) => <option key={c} value={c}>{CHANNELS[c].name}</option>)}
        </select>
      </div>
      <div className="scroll-x no-bar flex min-w-0 items-center gap-1 max-[759px]:order-last max-[759px]:w-full" role="group" aria-label="Pattern slots">
        {channel.slots.map((id, i) => {
          const on = id === pattern.id;
          return (
            <button key={id} type="button" aria-pressed={on} title={patterns[id]?.name} onClick={() => pick(id)} className={cx('grid h-8 min-w-8 flex-none place-items-center rounded-md px-1.5 font-bold', on ? 'text-[#101214]' : 'bg-well text-mist hover:bg-raised')} style={on ? { background: info.color } : undefined}>
              {slotLetter(i)}
            </button>
          );
        })}
        <IconButton icon="plus" label="New empty pattern" onClick={() => newPattern(ch)} />
      </div>
      <NameField label="Pattern name" value={pattern.name} onChange={(v) => renamePattern(pattern.id, v)} className="w-[92px] text-mist max-[759px]:hidden @max-[820px]:w-[70px]" />
      <div className="flex items-center gap-1 @max-[820px]:[&_span]:hidden" title="Loop length in steps. Odd lengths drift against the other channels">
        <NumberField label="Pattern length in steps" value={pattern.len} min={1} max={64} onChange={(v) => resizePattern(pattern.id, v)} width={46} suffix={layout === 'desktop' ? 'steps' : ''} />
        {layout !== 'phone' && [16, 32, 64].map((n) => <button key={n} type="button" className="btn btn-bare !min-h-7 !px-1.5 text-[12px] @max-[820px]:hidden" aria-pressed={pattern.len === n} onClick={() => resizePattern(pattern.id, n)}>{n}</button>)}
      </div>
      <div className="ml-auto flex items-center gap-1">
        {children}
        <IconButton icon="wand" label="Vary this pattern a little" disabled={!pattern.notes.length} onClick={() => vary(pattern.id, 0.35)} />
        <IconButton icon="dice" label="Write a random pattern in key" onClick={() => randomise(pattern.id, 0.5)} />
        <Menu label="Pattern tools" items={[
          { label: 'Duplicate to a new slot', icon: 'copy', onSelect: () => duplicatePattern(ch, pattern.id) },
          { label: 'Copy', icon: 'copy', onSelect: () => copyPattern(pattern.id) },
          { label: 'Paste here', icon: 'paste', onSelect: () => pastePattern(pattern.id) },
          { label: 'Shift one step left', icon: 'left', onSelect: () => shiftPattern(pattern.id, -1), split: true },
          { label: 'Shift one step right', icon: 'chevron', onSelect: () => shiftPattern(pattern.id, 1) },
          { label: 'Spread hits evenly', icon: 'steps', onSelect: () => setEuclid(true) },
          { label: 'Vary a lot', icon: 'wand', disabled: !pattern.notes.length, onSelect: () => vary(pattern.id, 0.8) },
          ...(get().view === 'steps' ? [{ label: 'Open in piano roll', icon: 'notes' as const, onSelect: () => setView('notes') }] : []),
          { label: 'Add to my library', icon: 'save', onSelect: () => void shelvePattern(pattern.id, `${info.short} ${pattern.name}`), split: true },
          { label: 'Export as MIDI', icon: 'down', onSelect: () => void exportPatternMidi(pattern.id) },
          { label: 'Clear', icon: 'eraser', onSelect: () => clearPattern(pattern.id), split: true },
          { label: 'Delete pattern', icon: 'trash', danger: true, onSelect: () => deletePattern(ch, pattern.id) },
        ]} />
      </div>
      {following && <span className="sr-only">Following playback</span>}
      {euclid && <EuclidBox pattern={pattern} onClose={() => setEuclid(false)} />}
    </div>
  );
}

function EuclidBox({ pattern, onClose }: { pattern: Pattern; onClose: () => void }): ReactNode {
  const [hits, setHits] = useState(Math.max(1, Math.min(pattern.len, new Set(pattern.notes.map((n) => Math.round(n.t))).size || 4)));
  const [turn, setTurn] = useState(0);
  const go = (h: number, r: number): void => {
    setHits(h);
    setTurn(r);
    euclidFill(pattern.id, h, r);
  };
  return (
    <DialogBox title="Spread hits evenly" onClose={onClose}>
      <p className="mb-4 max-w-prose text-mist">Places the hits as far apart as they will go. Try 5 or 7 over 16, or change the pattern length to 12 or 20 for a rhythm that rolls across the bar.</p>
      <div className="grid gap-4">
        <Slider label="Hits" value={hits} min={1} max={pattern.len} step={1} text={`${hits} of ${pattern.len}`} onChange={(v) => go(v, turn)} color={CHANNELS[pattern.ch].color} />
        <Slider label="Rotate" value={turn} min={0} max={Math.max(1, pattern.len - 1)} step={1} text={`${turn} steps`} onChange={(v) => go(hits, v)} color={CHANNELS[pattern.ch].color} />
      </div>
      <div className="mt-5 flex justify-end"><button type="button" className="btn btn-main" onClick={onClose}><Icon name="check" />Done</button></div>
    </DialogBox>
  );
}
