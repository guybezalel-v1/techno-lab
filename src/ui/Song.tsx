/** The arrangement: sections to drag and stretch, a block for every channel, and automation curves underneath. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { CELL_BARS, cellCount, CELL_STEPS, CHANNEL_IDS, CHANNELS, SECTION_TYPES, slotLetter, STEPS_PER_BAR } from '../core/types.ts';
import type { AutoPoint, ChannelId, Pattern, Project, Section, SectionType } from '../core/types.ts';
import { formatParam, fromNorm, getMasterParam, getParam, MASTER_PARAMS, paramsFor, toNorm } from '../core/params.ts';
import { SECTION_NAMES } from '../core/arrange.ts';
import { sectionStarts, songBars, songSeconds, stepSeconds } from '../core/timing.ts';
import {
  addSection, autoArrange, clearAutomation, cuePosition, deleteSection, duplicateSection, host, moveSection, play, renameSection, resizeSongSection, rewriteSection, seek, select, setAutomation, setCell, setLoop, setView, toggleMute, toggleSolo,
} from '../state/actions.ts';
import { endGesture } from '../state/edit.ts';
import { get, set, useLab } from '../state/store.ts';
import { cx, IconButton, Menu, MuteSolo, NameField, NumberField, Pick } from './controls.tsx';
import { alpha, fitCanvas, useFrame, useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

const RULER = 34;
const HEAD = 34;
const AUTO = 92;
/** White light, brighter for the louder moments. */
const TONE: Record<SectionType, string> = { intro: '#4a525c', groove: '#66717d', build: '#87929e', breakdown: '#39404a', drop: '#c3cbd3', peak: '#f0f3f6', outro: '#4a525c' };
const INK: Record<SectionType, string> = { intro: '#f5f7f9', groove: '#f5f7f9', build: '#14161a', breakdown: '#f5f7f9', drop: '#14161a', peak: '#14161a', outro: '#f5f7f9' };

/** How busy each four-bar block is, for the outline behind the ruler. */
function outline(p: Project): number[] {
  const weight: Partial<Record<ChannelId, number>> = { kick: 3, rumble: 2, bass: 2, sub: 1.5, lead: 1.6, acid: 1.6, arp: 1.3, ride: 1.3, pad: 0.8, fx: 0.4 };
  const out: number[] = [];
  let top = 1;
  for (const s of p.sections) for (let c = 0; c < cellCount(s.bars); c++) {
    let e = 0;
    for (const ch of CHANNEL_IDS) if (s.cells[ch][c] && !p.channels[ch].mute) e += weight[ch] ?? 1;
    top = Math.max(top, e);
    out.push(e);
  }
  return out.map((e) => e / top);
}

const mini = new WeakMap<Pattern, { x: number; y: number; w: number }[]>();
/** Tiny picture of a pattern, worked out once. */
function preview(p: Pattern): { x: number; y: number; w: number }[] {
  const known = mini.get(p);
  if (known) return known;
  const ps = p.notes.map((n) => n.p);
  const lo = Math.min(...ps);
  const hi = Math.max(...ps);
  const list: { x: number; y: number; w: number }[] = [];
  for (let at = 0; at < CELL_STEPS; at += p.len) for (const n of p.notes) {
    if (n.t >= p.len || n.t + at >= CELL_STEPS) continue;
    list.push({ x: (n.t + at) / CELL_STEPS, y: hi === lo ? 0.5 : 1 - (n.p - lo) / (hi - lo), w: Math.min(CELL_STEPS - n.t - at, n.d) / CELL_STEPS });
  }
  mini.set(p, list);
  return list;
}

export function Song(): ReactNode {
  const project = useLab((s) => s.project);
  const selected = useLab((s) => s.selected);
  const target = useLab((s) => s.automation);
  const loop = useLab((s) => s.loop);
  const layout = useLayout();
  const [zoom, setZoom] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [brush, setBrush] = useState<number | 'erase'>(0);
  const scroller = useRef<HTMLDivElement>(null);
  const outer = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 800, h: 500 });
  const bars = songBars(project.sections);
  const starts = useMemo(() => sectionStarts(project.sections), [project.sections]);

  useLayoutEffect(() => {
    const el = scroller.current;
    const out = outer.current;
    if (!el || !out) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: out.clientHeight }));
    ro.observe(el);
    ro.observe(out);
    return () => ro.disconnect();
  }, []);

  // Zoom 0 fits the song; each step after that doubles the detail.
  const fit = Math.max(layout === 'phone' ? 3.2 : 1.6, (box.w - 24) / Math.max(16, bars));
  const ppb = Math.min(40, fit * 1.6 ** zoom);
  const width = Math.max(box.w, bars * ppb + 24);
  const rowH = Math.max(layout === 'phone' ? 24 : 20, Math.floor((box.h - RULER - HEAD - AUTO - 8) / CHANNEL_IDS.length));
  const lanesH = rowH * CHANNEL_IDS.length;
  const labelW = layout === 'phone' ? 76 : 168;
  const section = project.sections.find((s) => s.id === picked) ?? null;

  const playhead = useRef<HTMLDivElement>(null);
  const touching = useRef(false);
  useFrame(() => {
    const el = scroller.current;
    const line = playhead.current;
    if (!el || !line) return;
    const live = host.state.playing && host.state.mode === 'song';
    const x = ((live ? host.position : cuePosition()) / STEPS_PER_BAR) * ppb;
    line.style.translate = `${x}px 0`;
    if (live && get().follow && !touching.current) {
      const at = x - el.scrollLeft;
      if (at > el.clientWidth * 0.86 || at < 0) el.scrollLeft = Math.max(0, x - el.clientWidth * 0.15);
    }
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pt-3 pb-2.5">
        <Brush brush={brush} setBrush={setBrush} />
        <div className="ml-auto flex items-center gap-1">
          <span className="num mr-1 text-[12px] text-fog max-[759px]:hidden">{bars} bars, {Math.floor(songSeconds(project) / 60)}:{String(Math.round(songSeconds(project) % 60)).padStart(2, '0')}</span>
          <IconButton icon="minus" label="Zoom out" onClick={() => setZoom((z) => Math.max(0, z - 1))} disabled={zoom === 0} />
          <IconButton icon="plus" label="Zoom in" onClick={() => setZoom((z) => Math.min(8, z + 1))} disabled={ppb >= 40} />
          <Menu label="Add section" className="btn" items={SECTION_TYPES.map((t) => ({
            label: SECTION_NAMES[t], onSelect: () => {
              const at = section ? project.sections.indexOf(section) + 1 : project.sections.length;
              addSection(t, t === 'build' ? 8 : t === 'intro' || t === 'outro' ? 16 : 32, at);
              setPicked(get().project.sections[at]?.id ?? null);
            },
          }))}><Icon name="plus" />Section</Menu>
          <button type="button" className="btn" onClick={() => autoArrange()} title="Lay the song out again with the patterns you have"><Icon name="wand" />Rearrange</button>
        </div>
      </div>
      {section && <SectionBar section={section} index={project.sections.indexOf(section)} target={target} onClose={() => setPicked(null)} />}
      <div ref={outer} className="scroll-y min-h-0 flex-1">
        <div className="flex" style={{ minHeight: RULER + HEAD + lanesH + AUTO }}>
          <Labels width={labelW} rowH={rowH} target={target} />
          <div
            ref={scroller} className="scroll-x relative min-w-0 flex-1"
            onPointerDownCapture={() => (touching.current = true)} onPointerUpCapture={() => (touching.current = false)} onPointerCancelCapture={() => (touching.current = false)}
          >
            <div className="relative" style={{ width, height: RULER + HEAD + lanesH + AUTO }}>
              <Ruler project={project} ppb={ppb} view={box.w} scroller={scroller} loop={loop} />
              <div className="absolute inset-x-0" style={{ top: RULER, height: HEAD }}>
                {project.sections.map((s, i) => (
                  <Head key={s.id} section={s} index={i} left={(starts[i] ?? 0) * ppb} ppb={ppb} picked={picked === s.id} onPick={() => setPicked(picked === s.id ? null : s.id)} starts={starts} />
                ))}
              </div>
              <Lanes project={project} selected={selected} ppb={ppb} rowH={rowH} view={box.w} top={RULER + HEAD} scroller={scroller} brush={brush} picked={picked} />
              <Automation project={project} target={target} ppb={ppb} view={box.w} top={RULER + HEAD + lanesH} scroller={scroller} picked={picked} />
              <div ref={playhead} className="pointer-events-none absolute top-0 left-0 z-10 w-[1.5px] bg-lamp" style={{ height: RULER + HEAD + lanesH + AUTO }} />
            </div>
          </div>
        </div>
        {!project.sections.length && <p className="px-4 py-6 text-mist">This song has no sections yet. Add one, or press Rearrange to have a full song written from your patterns.</p>}
      </div>
    </div>
  );
}

function Brush({ brush, setBrush }: { brush: number | 'erase'; setBrush: (b: number | 'erase') => void }): ReactNode {
  const ch = useLab((s) => s.selected);
  const channel = useLab((s) => s.project.channels[ch]);
  const patterns = useLab((s) => s.project.patterns);
  const color = CHANNELS[ch].color;
  useEffect(() => {
    if (brush !== 'erase' && brush >= channel.slots.length) setBrush(0);
  }, [brush, channel.slots.length, setBrush]);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="flex-none font-bold" style={{ color }}>{CHANNELS[ch].name}</span>
      <div className="scroll-x no-bar flex min-w-0 gap-1" role="group" aria-label="Pattern to paint with">
        {channel.slots.map((id, i) => (
          <button key={id} type="button" aria-pressed={brush === i} title={`Paint with ${patterns[id]?.name}`} onClick={() => setBrush(i)} className={cx('grid h-8 min-w-8 flex-none place-items-center rounded-md px-1.5 font-bold', brush === i ? 'text-[#101214]' : 'bg-well text-mist hover:bg-raised')} style={brush === i ? { background: color } : undefined}>{slotLetter(i)}</button>
        ))}
        <IconButton icon="eraser" label="Erase blocks" pressed={brush === 'erase'} onClick={() => setBrush('erase')} />
      </div>
    </div>
  );
}

function Labels({ width, rowH, target }: { width: number; rowH: number; target: string }): ReactNode {
  const selected = useLab((s) => s.selected);
  const channels = useLab((s) => s.project.channels);
  const layout = useLayout();
  const [who, id] = target.split('.') as [string, string];
  const list = who === 'master' ? MASTER_PARAMS : paramsFor(who as ChannelId);
  return (
    <div className="flex-none" style={{ width, paddingTop: RULER + HEAD }}>
      {CHANNEL_IDS.map((ch) => (
        <div key={ch} className={cx('flex items-center gap-1.5 pr-1.5 pl-2', selected === ch && 'row-on')} style={{ height: rowH }}>
          <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => select(ch)} onDoubleClick={() => setView('steps')} aria-pressed={selected === ch}>
            <span className="h-[60%] w-[3px] flex-none rounded-full" style={{ background: CHANNELS[ch].color, opacity: channels[ch].mute ? 0.3 : 1 }} />
            <span className={cx('truncate text-[12px] font-semibold', channels[ch].mute && 'text-[#6d7681]')}>{layout === 'phone' ? CHANNELS[ch].short : CHANNELS[ch].name}</span>
          </button>
          {layout !== 'phone' && rowH >= 22 && <div className="scale-[.82]"><MuteSolo ch={ch} onMute={() => toggleMute(ch)} onSolo={(o) => toggleSolo(ch, o)} /></div>}
        </div>
      ))}
      <div className="flex flex-col gap-1 p-1.5 pt-2" style={{ height: AUTO }}>
        <Pick label="Channel to automate" className="!min-h-[28px]" value={who} onChange={(c) => set({ automation: `${c}.${c === 'master' ? 'gain' : paramsFor(c as ChannelId).some((p) => p.id === id) ? id : 'vol'}` })}
          options={[...CHANNEL_IDS.map((c) => [c as string, layout === 'phone' ? CHANNELS[c].short : CHANNELS[c].name] as const), ['master', 'Master'] as const]} />
        <Pick label="Control to automate" className="!min-h-[28px]" value={id} onChange={(p) => set({ automation: `${who}.${p}` })} options={list.filter((p) => p.curve !== 'enum' && p.curve !== 'int').map((p) => [p.id, p.label] as const)} />
        <button type="button" className="truncate text-left text-[11px] text-fog underline decoration-edge underline-offset-2 hover:text-lamp" onClick={() => clearAutomation(target)}>Clear curve</button>
      </div>
    </div>
  );
}

type Scroller = { current: HTMLDivElement | null };
/** Redraw when React says so, when the view scrolls, and when the canvas changes size. */
function useDraw(draw: (left: number) => void, scroller: Scroller): void {
  const last = useRef({ left: -1, draw: null as unknown });
  useFrame(() => {
    const left = scroller.current?.scrollLeft ?? 0;
    if (last.current.left === left && last.current.draw === draw) return;
    last.current = { left, draw };
    draw(left);
  });
}

function Ruler({ project, ppb, view, scroller, loop }: { project: Project; ppb: number; view: number; scroller: Scroller; loop: { on: boolean; start: number; end: number } }): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shape = useMemo(() => outline(project), [project]);
  const cells = useMemo(() => {
    const out: { x: number; w: number }[] = [];
    let bar = 0;
    for (const s of project.sections) {
      for (let c = 0; c < cellCount(s.bars); c++) out.push({ x: bar + c * CELL_BARS, w: Math.min(CELL_BARS, s.bars - c * CELL_BARS) });
      bar += s.bars;
    }
    return out;
  }, [project.sections]);
  const draw = useMemo(() => (left: number): void => {
    const f = fitCanvas(canvas.current);
    if (!f) return;
    const { ctx: c, w, h } = f;
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#31363d';
    cells.forEach((cell, i) => {
      const e = shape[i] ?? 0;
      c.fillRect(cell.x * ppb - left, h - 3 - e * (h - 16), cell.w * ppb + 0.6, e * (h - 16) + 3);
    });
    if (loop.on) {
      c.fillStyle = '#f5f7f9';
      c.fillRect((loop.start / 16) * ppb - left, 0, ((loop.end - loop.start) / 16) * ppb, 3);
    }
    const every = [4, 8, 16, 32, 64, 128].find((n) => n * ppb > 46) ?? 256;
    c.font = '600 11px "DM Sans", sans-serif';
    c.fillStyle = '#9aa3ad';
    c.textBaseline = 'top';
    const total = songBars(project.sections);
    const sec = stepSeconds(project.bpm) * 16;
    for (let b = Math.floor(left / ppb / every) * every; b * ppb < left + w && b <= total; b += every) {
      const x = b * ppb - left;
      c.fillText(String(b + 1), x + 3, 5);
      if (every * ppb > 92) {
        const t = b * sec;
        c.globalAlpha = 0.6;
        c.fillText(`${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`, x + 34, 5);
        c.globalAlpha = 1;
      }
      c.fillRect(x, 0, 1, 6);
    }
  }, [cells, shape, ppb, loop, project.sections, project.bpm, view]);
  useDraw(draw, scroller);
  const go = (e: PointerEvent<HTMLCanvasElement>): void => {
    const b = e.currentTarget.getBoundingClientRect();
    const bar = Math.floor((e.clientX - b.left + (scroller.current?.scrollLeft ?? 0)) / ppb / 4) * 4;
    if (bar < songBars(project.sections)) seek(Math.max(0, bar) * 16);
  };
  return <canvas ref={canvas} className="sticky left-0 block cursor-pointer" style={{ width: view, height: RULER }} onClick={go as never} title="Jump to this point" role="img" aria-label="Timeline. Click to move the playhead" />;
}

function Head({ section, index, left, ppb, picked, onPick, starts }: { section: Section; index: number; left: number; ppb: number; picked: boolean; onPick: () => void; starts: number[] }): ReactNode {
  const width = section.bars * ppb;
  const drag = useRef<{ kind: 'move' | 'size'; x: number; bars: number; moved: boolean; key: string } | null>(null);
  const [lift, setLift] = useState(0);
  const onDown = (kind: 'move' | 'size') => (e: PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind, x: e.clientX, bars: section.bars, moved: false, key: `size${performance.now()}` };
  };
  const onMove = (e: PointerEvent<HTMLElement>): void => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 6) return;
    d.moved = true;
    if (d.kind === 'size') {
      const step = e.shiftKey ? 1 : CELL_BARS;
      resizeSongSection(section.id, Math.max(step, Math.round((d.bars + dx / ppb) / step) * step), d.key);
      return;
    }
    // The dragged block follows the pointer; the others make room once it passes their middle.
    const { sections } = get().project;
    const centre = left + width / 2 + dx;
    let to = index;
    if (dx > 0) while (to < sections.length - 1 && centre > ((starts[to + 1] ?? 0) + (sections[to + 1]?.bars ?? 0) / 2) * ppb) to++;
    else while (to > 0 && centre < ((starts[to - 1] ?? 0) + (sections[to - 1]?.bars ?? 0) / 2) * ppb) to--;
    if (to !== index) {
      moveSection(section.id, to);
      const now = sectionStarts(get().project.sections)[to] ?? 0;
      d.x += now * ppb - left;
      setLift(e.clientX - d.x);
    } else setLift(dx);
  };
  const onUp = (): void => {
    const d = drag.current;
    drag.current = null;
    setLift(0);
    endGesture();
    if (d && !d.moved && d.kind === 'move') onPick();
  };
  return (
    <div className={cx('absolute top-[2px] bottom-[2px] pr-[2px]', lift !== 0 && 'z-20')} style={{ left: left + lift, width }}>
      <button
        type="button" aria-pressed={picked} aria-label={`${section.name}, ${section.bars} bars. Arrow keys move it`} title="Drag to move, drag the right edge to resize, click for options"
        className="flex h-full w-full touch-none items-center gap-2 overflow-hidden rounded-md px-2 text-left text-[12px] font-bold"
        style={{ background: TONE[section.type], color: INK[section.type], boxShadow: picked ? '0 0 0 2px #15171a, 0 0 0 4px #f5f7f9' : lift ? '0 6px 20px #000b' : 'none' }}
        onPointerDown={onDown('move')} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onPick();
          else if (e.key === 'ArrowLeft') moveSection(section.id, index - 1);
          else if (e.key === 'ArrowRight') moveSection(section.id, index + 1);
          else if (e.key === 'Delete') deleteSection(section.id);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <span className="truncate">{section.name}</span>
        {width > 86 && <span className="num ml-auto pr-2 font-semibold opacity-60">{section.bars}</span>}
      </button>
      <span className="absolute inset-y-0 right-0 w-3 cursor-ew-resize touch-none" onPointerDown={onDown('size')} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
    </div>
  );
}

function Lanes({ project, selected, ppb, rowH, view, top, scroller, brush, picked }: {
  project: Project; selected: ChannelId; ppb: number; rowH: number; view: number; top: number; scroller: Scroller; brush: number | 'erase'; picked: string | null;
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const starts = useMemo(() => sectionStarts(project.sections), [project.sections]);
  const height = rowH * CHANNEL_IDS.length;
  const draw = useMemo(() => (left: number): void => {
    const f = fitCanvas(canvas.current);
    if (!f) return;
    const { ctx: c, w } = f;
    c.clearRect(0, 0, w, height);
    CHANNEL_IDS.forEach((ch, r) => {
      c.fillStyle = ch === selected ? '#262a2f' : r % 2 ? '#1a1d20' : '#1c1f23';
      c.fillRect(0, r * rowH, w, rowH);
    });
    c.textBaseline = 'middle';
    c.font = '700 11px "DM Sans", sans-serif';
    project.sections.forEach((s, si) => {
      const x0 = (starts[si] ?? 0) * ppb - left;
      const sw = s.bars * ppb;
      if (x0 > w || x0 + sw < 0) return;
      if (picked === s.id) {
        c.fillStyle = '#ffffff0d';
        c.fillRect(x0, 0, sw, height);
      }
      const n = cellCount(s.bars);
      CHANNEL_IDS.forEach((ch, r) => {
        const color = CHANNELS[ch].color;
        const off = project.channels[ch].mute;
        const y = r * rowH;
        for (let k = 0; k < n; k++) {
          const id = s.cells[ch][k];
          const x = x0 + k * CELL_BARS * ppb;
          const cw = Math.min(CELL_BARS, s.bars - k * CELL_BARS) * ppb;
          if (!id || x > w || x + cw < 0) continue;
          const joined = s.cells[ch][k - 1] === id;
          c.fillStyle = alpha(color, off ? 0.1 : 0.24);
          c.fillRect(x + (joined ? 0 : 1), y + 1.5, cw - (s.cells[ch][k + 1] === id ? 0 : 1), rowH - 3);
          const p = project.patterns[id];
          if (!p) continue;
          c.fillStyle = alpha(color, off ? 0.3 : 0.95);
          if (!joined) c.fillRect(x + 1, y + 1.5, 2, rowH - 3);
          const roomy = cw > 26;
          const pad = roomy ? 4 : 3;
          const inner = rowH - 3 - pad * 2;
          for (const m of preview(p)) c.fillRect(x + 1 + m.x * cw, y + 1.5 + pad + m.y * (inner - 2), Math.max(1, m.w * cw - 0.6), 2);
          if (!joined && cw > 20) {
            const slot = slotLetter(project.channels[ch].slots.indexOf(id));
            c.fillStyle = '#101214cc';
            c.fillRect(x + 4, y + rowH / 2 - 7, 12, 14);
            c.fillStyle = off ? '#9aa3ad' : color;
            c.fillText(slot, x + 6.5, y + rowH / 2 + 0.5);
          }
        }
      });
      c.fillStyle = '#0f1113';
      c.fillRect(x0 + sw - 1, 0, 2, height);
    });
  }, [project, selected, ppb, rowH, height, starts, picked, view]);
  useDraw(draw, scroller);

  const paint = useRef<{ x: number; y: number; id: string | null; last: string; key: string; moved: boolean; touch: boolean } | null>(null);
  const cellAt = (e: PointerEvent): { s: Section; ch: ChannelId; k: number } | null => {
    const b = canvas.current?.getBoundingClientRect();
    if (!b) return null;
    const bar = (e.clientX - b.left + (scroller.current?.scrollLeft ?? 0)) / ppb;
    const ch = CHANNEL_IDS[Math.floor((e.clientY - b.top) / rowH)];
    const i = project.sections.findIndex((s, k) => bar >= (starts[k] ?? 0) && bar < (starts[k] ?? 0) + s.bars);
    const s = project.sections[i];
    return ch && s ? { s, ch, k: Math.floor((bar - (starts[i] ?? 0)) / CELL_BARS) } : null;
  };
  const wanted = (ch: ChannelId): string | null => (brush === 'erase' ? null : (project.channels[ch].slots[brush] ?? project.channels[ch].slots[0] ?? null));
  const put = (e: PointerEvent, first: boolean): void => {
    const at = cellAt(e);
    const p = paint.current;
    if (!at || !p) return;
    const tag = `${at.s.id}/${at.ch}/${at.k}`;
    if (!first && tag === p.last) return;
    p.last = tag;
    if (first) {
      select(at.ch);
      const want = wanted(at.ch);
      // Painting over the same pattern takes it away again.
      p.id = at.s.cells[at.ch][at.k] === want ? null : want;
    }
    const slot = p.id === null ? null : (project.channels[at.ch].slots.includes(p.id) ? p.id : wanted(at.ch));
    setCell(at.s.id, at.ch, at.k, slot, p.key);
  };
  return (
    <canvas
      ref={canvas} className="sticky left-0 block cursor-cell" style={{ width: view, height, position: 'sticky', marginTop: HEAD }} role="img"
      aria-label={`Arrangement blocks. ${project.sections.length} sections, ${CHANNEL_IDS.length} channels`} data-top={top}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        paint.current = { x: e.clientX, y: e.clientY, id: null, last: '', key: `cells${performance.now()}`, moved: false, touch: e.pointerType !== 'mouse' };
        if (e.pointerType === 'mouse') {
          e.currentTarget.setPointerCapture(e.pointerId);
          put(e, true);
        }
      }}
      onPointerMove={(e) => {
        const p = paint.current;
        if (!p) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) p.moved = true;
        if (!p.touch) put(e, false);
      }}
      onPointerUp={(e) => {
        // A finger that moved was scrolling, not painting.
        if (paint.current?.touch && !paint.current.moved) put(e, true);
        paint.current = null;
        endGesture();
      }}
      onPointerCancel={() => (paint.current = null)}
    />
  );
}

const SHAPES: readonly (readonly [string, AutoPoint[]])[] = [
  ['Flat', []], ['Rise', [{ x: 0, y: -0.25 }, { x: 1, y: 0.25 }]], ['Fall', [{ x: 0, y: 0.25 }, { x: 1, y: -0.25 }]],
  ['Swell', [{ x: 0, y: -0.15 }, { x: 0.5, y: 0.25 }, { x: 1, y: -0.15 }]], ['Dip', [{ x: 0, y: 0 }, { x: 0.5, y: -0.35 }, { x: 1, y: 0 }]], ['Last moment', [{ x: 0, y: 0 }, { x: 0.75, y: 0 }, { x: 1, y: 0.35 }]],
];

function SectionBar({ section, index, target, onClose }: { section: Section; index: number; target: string; onClose: () => void }): ReactNode {
  const start = useLab((s) => (sectionStarts(s.project.sections)[index] ?? 0) * STEPS_PER_BAR);
  const loop = useLab((s) => s.loop);
  const looped = loop.on && loop.start === start && loop.end === start + section.bars * STEPS_PER_BAR;
  const [who, id] = target.split('.') as [string, string];
  const label = `${who === 'master' ? 'Master' : CHANNELS[who as ChannelId].name} ${(who === 'master' ? getMasterParam(id) : getParam(id)).label.toLowerCase()}`;
  return (
    <div className="pop mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-raised px-2.5 py-2">
      <NameField label="Section name" value={section.name} onChange={(v) => renameSection(section.id, v)} className="w-[110px] font-bold" />
      <select className="field !w-[116px]" aria-label="Section type" value={section.type} onChange={(e) => rewriteSection(section.id, e.target.value as SectionType)}>
        {SECTION_TYPES.map((t) => <option key={t} value={t}>{SECTION_NAMES[t]}</option>)}
      </select>
      <NumberField label="Length in bars" value={section.bars} min={1} max={256} step={section.bars % 4 ? 1 : 4} onChange={(v) => resizeSongSection(section.id, v, `bars${section.id}`)} width={52} suffix="bars" />
      <Menu label={`Shape the ${label} curve in this section`} className="btn" align="left" items={SHAPES.map(([n, points]) => ({ label: n, onSelect: () => setAutomation(section.id, target, points) }))}>{label}<Icon name="chevron" size={12} /></Menu>
      <div className="ml-auto flex items-center">
        <IconButton icon="play" label="Play from here" onClick={() => {
          seek(start);
          if (!get().playing) void play();
        }} />
        <IconButton icon="loop" label={looped ? 'Stop repeating this section' : 'Repeat this section'} pressed={looped} onClick={() => setLoop(looped ? { ...loop, on: false } : { on: true, start, end: start + section.bars * STEPS_PER_BAR })} />
        <IconButton icon="wand" label="Write this section again" onClick={() => rewriteSection(section.id)} />
        <IconButton icon="copy" label="Duplicate section" onClick={() => duplicateSection(section.id)} />
        <IconButton icon="trash" label="Delete section" onClick={() => deleteSection(section.id)} />
        <IconButton icon="close" label="Close section options" onClick={onClose} />
      </div>
    </div>
  );
}

function Automation({ project, target, ppb, view, top, scroller, picked }: { project: Project; target: string; ppb: number; view: number; top: number; scroller: Scroller; picked: string | null }): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const starts = useMemo(() => sectionStarts(project.sections), [project.sections]);
  const [who, id] = target.split('.') as [ChannelId | 'master', string];
  const spec = who === 'master' ? getMasterParam(id) : getParam(id);
  const base = toNorm(spec, (who === 'master' ? project.master[id] : project.channels[who].params[id]) ?? spec.def);
  const color = who === 'master' ? '#f5f7f9' : CHANNELS[who].color;
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ s: Section; i: number; points: AutoPoint[]; key: string; x: number; left: number; pan: boolean; moved: boolean } | null>(null);
  const added = useRef(0);
  // The middle line is the knob; a full lane up or down is half the knob's travel.
  const Y = (y: number): number => AUTO / 2 - y * (AUTO - 14);
  const fromY = (py: number): number => Math.max(-0.5, Math.min(0.5, (AUTO / 2 - py) / (AUTO - 14)));

  const draw = useMemo(() => (left: number): void => {
    const f = fitCanvas(canvas.current);
    if (!f) return;
    const { ctx: c, w, h } = f;
    c.fillStyle = '#131518';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#3b4149';
    c.setLineDash([3, 4]);
    c.beginPath();
    c.moveTo(0, h / 2);
    c.lineTo(w, h / 2);
    c.stroke();
    c.setLineDash([]);
    project.sections.forEach((s, i) => {
      const x0 = (starts[i] ?? 0) * ppb - left;
      const sw = s.bars * ppb;
      if (x0 > w || x0 + sw < 0) return;
      if (picked === s.id) {
        c.fillStyle = '#ffffff0d';
        c.fillRect(x0, 0, sw, h);
      }
      c.fillStyle = '#2a2e33';
      c.fillRect(x0 + sw - 1, 0, 1, h);
      const points = s.auto[target];
      if (!points?.length) return;
      const first = points[0] as AutoPoint;
      const last = points[points.length - 1] as AutoPoint;
      const path = (): void => {
        c.beginPath();
        c.moveTo(x0, Y(first.y));
        for (const p of points) c.lineTo(x0 + p.x * sw, Y(p.y));
        c.lineTo(x0 + sw, Y(last.y));
      };
      path();
      c.lineTo(x0 + sw, h / 2);
      c.lineTo(x0, h / 2);
      c.fillStyle = alpha(color, 0.16);
      c.fill();
      path();
      c.strokeStyle = color;
      c.lineWidth = 2;
      c.stroke();
      c.lineWidth = 1;
      c.fillStyle = color;
      for (const p of points) {
        c.beginPath();
        c.arc(x0 + p.x * sw, Y(p.y), 4, 0, 7);
        c.fill();
      }
    });
  }, [project, starts, ppb, target, color, picked, view]);
  useDraw(draw, scroller);

  const locate = (e: PointerEvent | { clientX: number; clientY: number }): { s: Section; i: number; x: number; y: number; near: number } | null => {
    const b = canvas.current?.getBoundingClientRect();
    if (!b) return null;
    const px = e.clientX - b.left + (scroller.current?.scrollLeft ?? 0);
    const py = e.clientY - b.top;
    const i = project.sections.findIndex((s, k) => px / ppb >= (starts[k] ?? 0) && px / ppb < (starts[k] ?? 0) + s.bars);
    const s = project.sections[i];
    if (!s) return null;
    const x = (px / ppb - (starts[i] ?? 0)) / s.bars;
    let near = -1;
    let dist = 15;
    (s.auto[target] ?? []).forEach((p, k) => {
      const d = Math.hypot((p.x - x) * s.bars * ppb, Y(p.y) - py);
      if (d < dist) {
        dist = d;
        near = k;
      }
    });
    return { s, i, x: Math.max(0, Math.min(1, x)), y: fromY(py), near };
  };
  const text = (y: number): string => `${spec.label} ${formatParam(spec, fromNorm(spec, base + y))}`;
  return (
    <div className="absolute left-0" style={{ top, width: '100%', height: AUTO }}>
      <canvas
        ref={canvas} className="sticky left-0 block touch-none" style={{ width: view, height: AUTO }} role="img" aria-label={`Automation curve for ${text(0)}. Click to add a point, double-click a point to remove it`}
        onPointerDown={(e) => {
          const at = locate(e);
          if (!at || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const points = (at.s.auto[target] ?? []).slice();
          drag.current = { s: at.s, i: at.near, points, key: `auto${performance.now()}`, x: e.clientX, left: scroller.current?.scrollLeft ?? 0, pan: at.near < 0, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          const at = locate(e);
          if (!d) {
            setHover(at && at.near >= 0 ? text(at.s.auto[target]?.[at.near]?.y ?? 0) : null);
            return;
          }
          if (Math.abs(e.clientX - d.x) > 5) d.moved = true;
          if (d.pan) {
            if (d.moved && scroller.current) scroller.current.scrollLeft = d.left - (e.clientX - d.x);
            return;
          }
          d.moved = true;
          const b = canvas.current?.getBoundingClientRect();
          if (!b) return;
          const start = starts[project.sections.findIndex((s) => s.id === d.s.id)] ?? 0;
          const x = Math.max(0, Math.min(1, ((e.clientX - b.left + (scroller.current?.scrollLeft ?? 0)) / ppb - start) / d.s.bars));
          const lo = d.points[d.i - 1]?.x ?? 0;
          const hi = d.points[d.i + 1]?.x ?? 1;
          const y = Math.round(fromY(e.clientY - b.top) * 100) / 100;
          const next = d.points.map((p, k) => (k === d.i ? { x: Math.round(Math.max(lo, Math.min(hi, x)) * 1000) / 1000, y: Math.abs(y) < 0.02 ? 0 : y } : p));
          setAutomation(d.s.id, target, next, d.key);
          setHover(text(y));
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          endGesture();
          if (!d || !d.pan || d.moved) return;
          const at = locate(e);
          if (at) added.current = performance.now();
          if (at) setAutomation(at.s.id, target, [...(at.s.auto[target] ?? []), { x: Math.round(at.x * 1000) / 1000, y: Math.round(at.y * 100) / 100 }]);
        }}
        onPointerCancel={() => (drag.current = null)} onPointerLeave={() => setHover(null)}
        onDoubleClick={(e) => {
          // The first click of this pair may just have placed the point.
          if (performance.now() - added.current < 600) return;
          const at = locate(e);
          if (at && at.near >= 0) setAutomation(at.s.id, target, (at.s.auto[target] ?? []).filter((_, k) => k !== at.near));
        }}
      />
      {hover && <span className="num pointer-events-none sticky left-2 z-10 -mt-[86px] ml-2 block w-fit rounded bg-[#000a] px-2 py-0.5 text-[11px]">{hover}</span>}
    </div>
  );
}
