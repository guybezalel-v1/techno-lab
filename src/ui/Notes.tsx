/** Piano roll: draw, move, stretch and shade notes, with the key marked on the grid. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { CHANNEL_IDS, CHANNELS, FX_KINDS, isMelodic } from '../core/types.ts';
import type { Note, Pattern } from '../core/types.ts';
import { inScale, keyName, mod, moveInScale, noteName, snapToScale } from '../core/theory.ts';
import { sectionStarts } from '../core/timing.ts';
import { audition, host, selectSlot, setNotes, stepPitch } from '../state/actions.ts';
import { endGesture } from '../state/edit.ts';
import { useNow } from '../state/session.ts';
import { get, set, useLab } from '../state/store.ts';
import { IconButton, Segmented, Slider } from './controls.tsx';
import { alpha, fitCanvas, useFrame, useLayout } from './frame.ts';
import { Icon } from './icons.tsx';
import { PatternBar, useShown } from './Steps.tsx';

type Tool = 'draw' | 'select' | 'erase';
const SNAPS = [[4, '1/4'], [2, '1/8'], [1, '1/16'], [0.5, '1/32'], [4 / 3, '1/8T'], [2 / 3, '1/16T']] as const;
const KEYS = 50;
const RULER = 20;
const LANE = 62;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

interface Drag {
  kind: 'move' | 'stretch' | 'marquee' | 'scroll' | 'lane' | 'erase' | 'pan';
  x: number;
  y: number;
  /** Notes as they were when the drag began. */
  from: Note[];
  base: number;
  key: string;
  heard: number;
  moved: boolean;
  bx: number;
  by: number;
}

export function Notes(): ReactNode {
  const ch = useLab((s) => s.selected);
  const project = useLab((s) => s.project);
  const { pattern } = useShown(ch);
  const layout = useLayout();
  const [tool, setTool] = useState<Tool>('draw');
  const [snap, setSnap] = useState<number>(1);
  const [inKey, setInKey] = useState(true);
  const [ghost, setGhost] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const view = useRef({ low: 40, x: 0, width: 16, row: 15, length: 1 });
  const dirty = useRef(true);
  const color = CHANNELS[ch].color;
  const melodic = isMelodic(ch);
  const fxRows = ch === 'fx';
  dirty.current = true;

  // Bring the notes into view whenever another pattern opens.
  useEffect(() => {
    const v = view.current;
    v.row = layout === 'phone' ? 17 : 15;
    const h = (canvas.current?.clientHeight ?? 420) - RULER - LANE;
    const rows = Math.max(6, Math.floor(h / v.row));
    const pitches = pattern.notes.map((n) => n.p);
    const lo = pitches.length ? Math.min(...pitches) : CHANNELS[ch].basePitch - 4;
    const hi = pitches.length ? Math.max(...pitches) : CHANNELS[ch].basePitch + 12;
    v.low = fxRows ? 59 : Math.round((lo + hi) / 2 - rows / 2);
    v.x = 0;
    v.width = pattern.len;
    setPicked(new Set());
    dirty.current = true;
  }, [pattern.id, ch, layout, fxRows]); // eslint-disable-line react-hooks/exhaustive-deps

  const ghosts = useMemo(() => (ghost ? CHANNEL_IDS.filter((c) => c !== ch && isMelodic(c) && !project.channels[c].mute).map((c) => ({ color: CHANNELS[c].color, pattern: project.patterns[project.channels[c].sel] as Pattern })) : []), [ghost, project, ch]);

  const geometry = (): { w: number; h: number; gx: number; gw: number; gh: number; px: number } => {
    const el = canvas.current;
    const w = el?.clientWidth ?? 600;
    const h = el?.clientHeight ?? 400;
    const gw = w - KEYS;
    return { w, h, gx: KEYS, gw, gh: h - RULER - LANE, px: gw / view.current.width };
  };
  const toX = (t: number): number => KEYS + (t - view.current.x) * geometry().px;
  const toY = (p: number): number => RULER + geometry().gh - (p - view.current.low + 1) * view.current.row;
  const timeAt = (x: number): number => (x - KEYS) / geometry().px + view.current.x;
  const pitchAt = (y: number): number => Math.floor((RULER + geometry().gh - y) / view.current.row) + view.current.low;

  const save = (notes: Note[], key: string): void => {
    if (get().project.channels[ch].sel !== pattern.id) selectSlot(ch, pattern.id);
    set({ follow: false });
    setNotes(pattern.id, notes, key);
  };
  const hit = (x: number, y: number, touch: boolean): { i: number; edge: boolean } | null => {
    const slack = touch ? 7 : 2;
    for (let i = pattern.notes.length - 1; i >= 0; i--) {
      const n = pattern.notes[i] as Note;
      const a = toX(n.t);
      const b = toX(Math.min(n.t + n.d, pattern.len));
      const top = toY(n.p);
      if (x < a - slack || x > Math.max(b, a + 6) + slack || y < top - (touch ? 3 : 0) || y > top + view.current.row + (touch ? 3 : 0)) continue;
      const grip = Math.min(touch ? 14 : 8, (b - a) * 0.4);
      return { i, edge: x > b - grip };
    }
    return null;
  };
  const grid = (t: number): number => Math.max(0, Math.floor(t / snap + 1e-6) * snap);

  const onDown = (e: PointerEvent<HTMLCanvasElement>): void => {
    if (e.button === 2) return;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const b = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - b.left;
    const y = e.clientY - b.top;
    const g = geometry();
    const start: Drag = { kind: 'move', x, y, from: pattern.notes, base: 0, key: `notes${performance.now()}`, heard: -1, moved: false, bx: x, by: y };
    drag.current = start;
    if (y > RULER + g.gh) {
      start.kind = 'lane';
      shade(x, y, start.key);
      return;
    }
    if (x < KEYS) {
      start.kind = 'scroll';
      start.base = view.current.low;
      return;
    }
    if (y < RULER || e.button === 1) {
      start.kind = 'pan';
      start.base = view.current.x;
      return;
    }
    const h = hit(x, y, e.pointerType !== 'mouse');
    if (tool === 'erase') {
      start.kind = 'erase';
      if (h) erase(h.i, start.key);
      return;
    }
    if (h) {
      let next = picked;
      if (e.shiftKey) {
        const copy = new Set(picked);
        if (copy.has(h.i)) copy.delete(h.i);
        else copy.add(h.i);
        next = copy;
      } else if (!picked.has(h.i)) next = new Set([h.i]);
      setPicked(next);
      start.kind = h.edge ? 'stretch' : 'move';
      const n = pattern.notes[h.i] as Note;
      start.heard = n.p;
      view.current.length = n.d;
      if (!get().playing) void audition(ch, n.p, n.v, Math.min(2, n.d));
      return;
    }
    if (tool === 'select') {
      start.kind = 'marquee';
      if (!e.shiftKey) setPicked(new Set());
      return;
    }
    const t = grid(timeAt(x));
    if (t >= pattern.len) return;
    let p = pitchAt(y);
    if (inKey && melodic) p = snapToScale(p, project.root, project.scale);
    if (fxRows) p = Math.min(68, Math.max(60, p));
    const note: Note = { t: round3(t), d: round3(Math.max(snap, view.current.length)), p, v: 0.85, c: 1 };
    const notes = [...pattern.notes, note];
    start.from = notes;
    start.kind = 'stretch';
    start.heard = p;
    save(notes, start.key);
    setPicked(new Set([notes.length - 1]));
    if (!get().playing) void audition(ch, p, 0.85, Math.min(2, note.d));
  };

  const onMove = (e: PointerEvent<HTMLCanvasElement>): void => {
    const b = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - b.left;
    const y = e.clientY - b.top;
    const d = drag.current;
    if (!d) {
      if (e.pointerType === 'mouse') {
        const h = y > RULER && y < RULER + geometry().gh && x > KEYS ? hit(x, y, false) : null;
        e.currentTarget.style.cursor = h ? (tool === 'erase' ? 'pointer' : h.edge ? 'ew-resize' : 'move') : x < KEYS ? 'ns-resize' : tool === 'draw' ? 'crosshair' : 'default';
      }
      return;
    }
    if (!d.moved && Math.hypot(x - d.x, y - d.y) < (e.pointerType === 'mouse' ? 3 : 7)) return;
    d.moved = true;
    const g = geometry();
    if (d.kind === 'scroll') {
      view.current.low = Math.max(0, Math.min(120, Math.round(d.base + (y - d.y) / view.current.row)));
      dirty.current = true;
    } else if (d.kind === 'pan') {
      view.current.x = Math.max(0, Math.min(Math.max(0, pattern.len - view.current.width), d.base - (x - d.x) / g.px));
      dirty.current = true;
    } else if (d.kind === 'lane') shade(x, y, d.key);
    else if (d.kind === 'erase') {
      const h = hit(x, y, e.pointerType !== 'mouse');
      if (h) erase(h.i, d.key);
    } else if (d.kind === 'marquee') {
      d.bx = x;
      d.by = y;
      const [t0, t1] = [timeAt(Math.min(x, d.x)), timeAt(Math.max(x, d.x))];
      const [p0, p1] = [pitchAt(Math.max(y, d.y)), pitchAt(Math.min(y, d.y))];
      setPicked(new Set(pattern.notes.flatMap((n, i) => (n.t + n.d > t0 && n.t < t1 && n.p >= p0 && n.p <= p1 ? [i] : []))));
    } else if (d.kind === 'stretch') {
      const dt = (x - d.x) / g.px;
      const fine = e.shiftKey ? 0.01 : snap;
      save(d.from.map((n, i) => {
        if (!picked.has(i) && !(picked.size === 0 && i === d.from.length - 1)) return n;
        const len = Math.max(Math.min(fine, 0.25), Math.round((n.d + dt) / fine) * fine);
        view.current.length = len;
        return { ...n, d: round3(len) };
      }), d.key);
    } else {
      const fine = e.shiftKey ? 0.01 : snap;
      const dt = Math.round((x - d.x) / g.px / fine) * fine;
      const dp = Math.round((d.y - y) / view.current.row);
      const moving = d.from.filter((_, i) => picked.has(i));
      const low = Math.min(...moving.map((n) => n.t));
      const shift = Math.max(-low, dt);
      const notes = d.from.map((n, i) => {
        if (!picked.has(i)) return n;
        let p = n.p + dp;
        if (dp && inKey && melodic) p = snapToScale(p, project.root, project.scale);
        if (fxRows) p = Math.min(68, Math.max(60, p));
        return { ...n, t: round3(Math.min(pattern.len - 0.05, n.t + shift)), p: Math.max(0, Math.min(127, p)) };
      });
      save(notes, d.key);
      const lead = notes[[...picked][0] ?? 0];
      if (lead && lead.p !== d.heard) {
        d.heard = lead.p;
        if (!get().playing) void audition(ch, lead.p, lead.v, 1);
      }
    }
  };
  const onUp = (e: PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current;
    drag.current = null;
    dirty.current = true;
    endGesture();
    if (d?.kind === 'scroll' && !d.moved) {
      const b = e.currentTarget.getBoundingClientRect();
      void audition(ch, fxRows ? Math.min(68, Math.max(60, pitchAt(e.clientY - b.top))) : pitchAt(e.clientY - b.top));
    }
  };
  function erase(i: number, key: string): void {
    save(pattern.notes.filter((_, k) => k !== i), key);
    setPicked(new Set());
  }
  /** Drag across the bottom lane to draw velocities. */
  function shade(x: number, y: number, key: string): void {
    const g = geometry();
    const v = Math.max(0.05, Math.min(1, 1 - (y - RULER - g.gh - 6) / (LANE - 10)));
    const t = timeAt(x);
    let near = Infinity;
    for (const n of pattern.notes) near = Math.min(near, Math.abs(n.t - t));
    if (near > Math.max(0.6, 10 / g.px)) return;
    save(pattern.notes.map((n, i) => (Math.abs(n.t - t) <= near + 0.01 && (picked.size === 0 || picked.has(i)) ? { ...n, v: Math.round(v * 100) / 100 } : n)), key);
  }

  const change = (fn: (n: Note) => Note, key = ''): void => save(pattern.notes.map((n, i) => (picked.has(i) ? fn(n) : n)), key);
  const remove = (): void => {
    if (!picked.size) return;
    save(pattern.notes.filter((_, i) => !picked.has(i)), '');
    setPicked(new Set());
  };
  const repeat = (): void => {
    const list = pattern.notes.filter((_, i) => picked.has(i));
    if (!list.length) return;
    const from = Math.min(...list.map((n) => n.t));
    const span = Math.max(snap, Math.ceil((Math.max(...list.map((n) => n.t + n.d)) - from) / 4 - 0.01) * 4);
    const added = list.map((n) => ({ ...n, t: round3(n.t + span) })).filter((n) => n.t < pattern.len);
    save([...pattern.notes, ...added], '');
    setPicked(new Set(added.map((_, i) => pattern.notes.length + i)));
  };
  const paste = (): void => {
    const list = get().clipboard.notes;
    if (!list?.length) return;
    const added = list.filter((n) => n.t < pattern.len);
    save([...pattern.notes, ...added], '');
    setPicked(new Set(added.map((_, i) => pattern.notes.length + i)));
  };
  const onKey = (e: KeyboardEvent<HTMLCanvasElement>): void => {
    const cmd = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const v = view.current;
    const pitch = (by: number) => (n: Note): Note => ({ ...n, p: Math.max(0, Math.min(127, inKey && melodic && Math.abs(by) === 1 ? moveInScale(n.p, by, project.root, project.scale) : n.p + by)) });
    let used = true;
    if (cmd && key === 'a') setPicked(new Set(pattern.notes.map((_, i) => i)));
    else if (cmd && key === 'c') set((s) => ({ clipboard: { ...s.clipboard, notes: pattern.notes.filter((_, i) => picked.has(i)) } }));
    else if (cmd && key === 'x') {
      set((s) => ({ clipboard: { ...s.clipboard, notes: pattern.notes.filter((_, i) => picked.has(i)) } }));
      remove();
    } else if (cmd && key === 'v') paste();
    else if (cmd && key === 'd') repeat();
    else if (key === 'delete' || key === 'backspace') remove();
    else if (key === 'escape') setPicked(new Set());
    else if (key === 'arrowup') picked.size ? change(pitch(e.shiftKey ? 12 : 1)) : (v.low = Math.min(120, v.low + 2));
    else if (key === 'arrowdown') picked.size ? change(pitch(e.shiftKey ? -12 : -1)) : (v.low = Math.max(0, v.low - 2));
    else if (key === 'arrowleft' && picked.size) change((n) => ({ ...n, t: round3(Math.max(0, n.t - snap)) }));
    else if (key === 'arrowright' && picked.size) change((n) => ({ ...n, t: round3(Math.min(pattern.len - snap, n.t + snap)) }));
    else if (key === 'b') setTool('draw');
    else if (key === 'v' && !cmd) setTool('select');
    else used = false;
    dirty.current = true;
    if (used) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // React attaches wheel listeners as passive, so this one is added by hand.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent): void => {
      e.preventDefault();
      const v = view.current;
      if (e.ctrlKey || e.metaKey) {
        const at = timeAt(e.offsetX);
        v.width = Math.max(4, Math.min(pattern.len, v.width * (e.deltaY > 0 ? 1.15 : 1 / 1.15)));
        v.x = Math.max(0, Math.min(pattern.len - v.width, at - ((e.offsetX - KEYS) / geometry().gw) * v.width));
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) v.x = Math.max(0, Math.min(Math.max(0, pattern.len - v.width), v.x + ((e.deltaX || e.deltaY) / geometry().px)));
      else v.low = Math.max(0, Math.min(120, v.low - Math.sign(e.deltaY) * 2));
      dirty.current = true;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const zoomBy = (f: number): void => {
    const v = view.current;
    v.width = Math.max(4, Math.min(pattern.len, v.width * f));
    v.x = Math.max(0, Math.min(pattern.len - v.width, v.x));
    dirty.current = true;
  };

  const size = useRef('');
  useFrame(() => {
    const el = canvas.current;
    const playing = host.state.playing;
    const now = el ? `${el.clientWidth}x${el.clientHeight}` : '';
    if (now !== size.current) {
      size.current = now;
      dirty.current = true;
    }
    if (!dirty.current && !playing) return;
    dirty.current = playing;
    const fit = fitCanvas(el);
    if (!fit) return;
    const { ctx: c, w, h } = fit;
    const v = view.current;
    const g = geometry();
    c.fillStyle = '#131518';
    c.fillRect(0, 0, w, h);
    const rows = Math.ceil(g.gh / v.row) + 1;
    c.save();
    c.beginPath();
    c.rect(0, RULER, w, g.gh);
    c.clip();
    c.font = '600 10px "DM Sans", sans-serif';
    c.textBaseline = 'middle';
    for (let r = 0; r < rows; r++) {
      const p = v.low + r;
      const y = toY(p);
      const root = mod(p - project.root, 12) === 0;
      const ok = !melodic || inScale(p, project.root, project.scale);
      const usable = !fxRows || (p >= 60 && p <= 68);
      c.fillStyle = !usable ? '#101214' : melodic && root ? alpha(color, 0.13) : ok ? '#1b1e22' : '#141619';
      c.fillRect(KEYS, y, w, v.row - 1);
      const black = [1, 3, 6, 8, 10].includes(mod(p, 12));
      c.fillStyle = fxRows ? '#22262b' : black ? '#24282d' : '#cfd5db';
      c.fillRect(0, y, KEYS - 4, v.row - 1);
      const label = fxRows ? (FX_KINDS.find((k) => k.p === p)?.name ?? '') : melodic ? (root || mod(p, 12) === 0 || v.row > 16 ? noteName(p) : '') : p === 60 ? 'Tuned' : p > 60 ? `+${p - 60}` : String(p - 60);
      if (label) {
        c.fillStyle = fxRows || black ? '#c9d0d7' : '#1b1e22';
        c.fillText(label, 5, y + v.row / 2, KEYS - 11);
      }
    }
    for (let s = Math.floor(v.x); s <= v.x + v.width; s++) {
      const x = Math.round(toX(s)) + 0.5;
      c.strokeStyle = s % 16 === 0 ? '#59616b' : s % 4 === 0 ? '#3b4149' : '#262a2f';
      if (g.px < 5 && s % 4) continue;
      c.beginPath();
      c.moveTo(x, RULER);
      c.lineTo(x, RULER + g.gh);
      c.stroke();
    }
    c.beginPath();
    c.rect(KEYS, RULER, g.gw, g.gh);
    c.clip();
    for (const gh of ghosts) {
      c.fillStyle = alpha(gh.color, 0.25);
      for (let at = 0; at < pattern.len; at += gh.pattern.len) for (const n of gh.pattern.notes) if (n.t < gh.pattern.len) c.fillRect(toX(n.t + at), toY(n.p) + 3, Math.max(3, n.d * g.px - 1), v.row - 7);
    }
    pattern.notes.forEach((n, i) => {
      if (n.t >= pattern.len) return;
      const x = toX(n.t);
      const nw = Math.max(4, Math.min(n.d, pattern.len - n.t) * g.px - 1);
      const y = toY(n.p);
      const on = picked.has(i);
      c.globalAlpha = 0.45 + 0.55 * n.v;
      c.fillStyle = on ? '#f5f7f9' : color;
      c.beginPath();
      c.roundRect(x, y + 1, nw, v.row - 3, 3);
      c.fill();
      c.globalAlpha = 1;
      if (n.c < 1) {
        c.fillStyle = '#131518aa';
        c.fillRect(x + nw * n.c, y + v.row - 6, nw * (1 - n.c), 4);
      }
      if (n.a) {
        c.fillStyle = on ? '#14161a' : '#fff';
        c.fillRect(x + 2, y + 3, 3, v.row - 7);
      }
      if (n.s) {
        c.strokeStyle = on ? '#fff' : color;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(x - Math.min(10, g.px * 0.6), y + v.row - 3);
        c.quadraticCurveTo(x - 2, y + v.row - 3, x + 2, y + v.row / 2);
        c.stroke();
        c.lineWidth = 1;
      }
    });
    const d = drag.current;
    if (d?.kind === 'marquee' && d.moved) {
      c.fillStyle = '#ffffff1c';
      c.strokeStyle = '#ffffff88';
      c.fillRect(d.x, d.y, d.bx - d.x, d.by - d.y);
      c.strokeRect(d.x, d.y, d.bx - d.x, d.by - d.y);
    }
    c.restore();

    // Ruler
    c.fillStyle = '#1e2125';
    c.fillRect(0, 0, w, RULER);
    c.fillStyle = '#9aa3ad';
    c.font = '600 11px "DM Sans", sans-serif';
    c.textBaseline = 'middle';
    for (let s = Math.ceil(v.x / 4) * 4; s < v.x + v.width; s += 4) if (s % 16 === 0 || g.px > 9) c.fillText(s % 16 === 0 ? `${s / 16 + 1}` : `${Math.floor(s / 16) + 1}.${(s % 16) / 4 + 1}`, toX(s) + 4, RULER / 2);

    // Velocity lane
    const top = RULER + g.gh;
    c.fillStyle = '#1e2125';
    c.fillRect(0, top, w, 1);
    c.fillStyle = '#9aa3ad';
    c.font = '500 11px "DM Sans", sans-serif';
    c.fillText('Velocity', 5, top + LANE / 2);
    c.save();
    c.beginPath();
    c.rect(KEYS, top, g.gw, LANE);
    c.clip();
    pattern.notes.forEach((n, i) => {
      const x = toX(n.t);
      const vh = n.v * (LANE - 12);
      c.fillStyle = picked.has(i) ? '#f5f7f9' : color;
      c.fillRect(x, h - 4 - vh, 3, vh);
      c.beginPath();
      c.arc(x + 1.5, h - 4 - vh, 3.5, 0, 7);
      c.fill();
    });
    c.restore();

    if (playing) {
      const { section } = useNow.getState();
      const start = host.state.mode === 'song' ? (sectionStarts(get().project.sections)[section] ?? 0) * 16 : 0;
      const x = toX((((host.position - start) % pattern.len) + pattern.len) % pattern.len);
      if (x > KEYS) {
        c.fillStyle = '#f5f7f9';
        c.fillRect(x, 0, 1.5, h);
      }
    }
  });

  const chosen = [...picked].map((i) => pattern.notes[i]).filter((n): n is Note => !!n);
  const lead = chosen[0];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PatternBar />
      <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
        <Segmented label="Tool" value={tool} onChange={setTool} options={[['draw', <Icon key="d" name="pencil" />, 'Draw (B)'], ['select', <Icon key="s" name="pointer" />, 'Select (V)'], ['erase', <Icon key="e" name="eraser" />, 'Erase']]} />
        <select className="field !w-[84px]" aria-label="Grid" title="Grid" value={String(snap)} onChange={(e) => setSnap(Number(e.target.value))}>
          {SNAPS.map(([v, n]) => <option key={n} value={String(v)}>{n}</option>)}
        </select>
        {melodic && <button type="button" className="btn btn-bare !px-2.5" aria-pressed={inKey} onClick={() => setInKey(!inKey)} title={`Only place notes from ${keyName(project.root, project.scale)}`}>In key</button>}
        {melodic && <button type="button" className="btn btn-bare !px-2.5" aria-pressed={ghost} onClick={() => setGhost(!ghost)} title="Show the other melodic parts behind this one">Other parts</button>}
        <div className="flex items-center">
          <IconButton icon="minus" label="Zoom out" onClick={() => zoomBy(1.5)} />
          <IconButton icon="plus" label="Zoom in" onClick={() => zoomBy(1 / 1.5)} />
        </div>
      </div>
      <canvas
        ref={canvas} tabIndex={0} className="min-h-0 w-full flex-1 touch-none outline-none focus-visible:shadow-[inset_0_0_0_2px_#fff8]" role="application"
        aria-label={`Piano roll, ${CHANNELS[ch].name}, ${pattern.notes.length} notes. Arrow keys move selected notes, Delete removes them`}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey}
        onDoubleClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          const h = hit(e.clientX - b.left, e.clientY - b.top, false);
          if (h) erase(h.i, '');
        }}
      />
      {/* A fixed height, so that the grid stays still when a note is selected. */}
      <div className="scroll-y flex h-[60px] flex-none flex-wrap content-center items-center gap-x-4 gap-y-1 border-t border-[#2a2e33] px-3 max-[759px]:h-[124px]">
        {lead ? (
          <>
            <span className="num min-w-[84px] font-semibold">{chosen.length > 1 ? `${chosen.length} notes` : fxRows ? FX_KINDS.find((k) => k.p === lead.p)?.name : melodic ? noteName(lead.p) : `Pitch ${lead.p - 60 >= 0 ? '+' : ''}${lead.p - 60}`}</span>
            <div className="w-[104px]"><Slider label="Velocity" value={lead.v} min={0.05} text={`${Math.round(lead.v * 100)}%`} color={color} onChange={(v) => change((n) => ({ ...n, v }), 'note.v')} onEnd={endGesture} /></div>
            <div className="w-[104px]"><Slider label="Chance" value={lead.c} min={0.05} step={0.05} text={`${Math.round(lead.c * 100)}%`} color={color} onChange={(c) => change((n) => ({ ...n, c }), 'note.c')} onEnd={endGesture} /></div>
            <button type="button" className="btn" aria-pressed={!!lead.a} onClick={() => change((n) => ({ ...n, a: !lead.a }))}>Accent</button>
            {CHANNELS[ch].kind === 'mono' && <button type="button" className="btn" aria-pressed={!!lead.s} onClick={() => change((n) => ({ ...n, s: !lead.s }))} title="Glide into this note from the one before">Slide</button>}
            <div className="flex">
              {!fxRows && <button type="button" className="btn btn-bare !px-2" onClick={() => change((n) => ({ ...n, p: Math.min(127, n.p + 12) }))}>+Oct</button>}
              {!fxRows && <button type="button" className="btn btn-bare !px-2" onClick={() => change((n) => ({ ...n, p: Math.max(0, n.p - 12) }))}>-Oct</button>}
              <button type="button" className="btn btn-bare !px-2" onClick={() => change((n) => ({ ...n, t: round3(Math.min(pattern.len - snap, Math.round(n.t / snap) * snap)) }))} title="Move to the nearest grid line">Quantise</button>
              <IconButton icon="copy" label="Repeat selected notes" onClick={repeat} />
              <IconButton icon="trash" label="Delete selected notes" onClick={remove} />
            </div>
          </>
        ) : (
          <span className="text-fog">{pattern.notes.length ? 'Select notes to change their velocity, chance, accent and slide.' : `Nothing here yet. Draw on the grid, starting from ${fxRows ? 'any effect' : noteName(stepPitch(pattern, project, 0))}.`}</span>
        )}
      </div>
    </div>
  );
}
