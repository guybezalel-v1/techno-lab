/** Transport, tempo, key and output level. */
import { createElement, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { SCALE_IDS, STEPS_PER_BAR } from '../core/types.ts';
import type { ScaleId } from '../core/types.ts';
import { GENRES } from '../core/genres.ts';
import { keyName, NOTE_NAMES, SCALES } from '../core/theory.ts';
import { songSeconds, stepSeconds } from '../core/timing.ts';
import {
  cuePosition, duplicateTrack, exportProject, host, openShelf, readBar, renameTrack, rewind, setBpm, setKey, setLoop, setMode, setSwing, setVolume, togglePlay,
} from '../state/actions.ts';
import { endGesture, redo, undo } from '../state/edit.ts';
import { set, useLab } from '../state/store.ts';
import { hosted } from '../data/files.ts';
import { cx, DialogBox, IconButton, Menu, NameField, NumberField, Segmented, Slider } from './controls.tsx';
import { useFrame, useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

/** Four squares for four beats to the bar. The lit one follows the music. */
function Mark(): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(-1);
  useFrame(() => {
    const s = host.state;
    const beat = s.playing ? Math.floor(host.position / 4) % 4 : 0;
    const key = s.playing ? beat : -2;
    if (key === last.current || !box.current) return;
    last.current = key;
    [...box.current.children].forEach((el, i) => {
      (el as HTMLElement).style.background = i === beat ? '#f5f7f9' : '#4a515a';
    });
  });
  return (
    <div ref={box} className="flex gap-[3px]" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => <span key={i} className="h-[15px] w-[7px] rounded-[2px]" style={{ background: i ? '#4a515a' : '#f5f7f9' }} />)}
    </div>
  );
}

/** Share, comments and who is here, drawn by Claude when the studio is opened as an artifact. Nothing anywhere else. */
const HostTools = (): ReactNode => hosted() && <div className="flex items-center gap-1">{['claude-people', 'claude-comment', 'claude-share'].map((tag) => createElement(tag, { key: tag }))}</div>;

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function Position({ compact = false }: { compact?: boolean }): ReactNode {
  const bar = useRef<HTMLSpanElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const mode = useLab((s) => s.mode);
  const project = useLab((s) => s.project);
  useFrame(() => {
    const pos = host.state.playing ? host.position : mode === 'song' ? cuePosition() : 0;
    const b = readBar(pos);
    if (bar.current && bar.current.textContent !== b) bar.current.textContent = b;
    const t = clock(pos * stepSeconds(project.bpm));
    if (time.current && time.current.textContent !== t) time.current.textContent = t;
  });
  return (
    <div className={cx('num flex items-baseline', compact ? 'justify-end gap-1.5' : 'min-w-[112px] gap-2 min-[1180px]:max-[1279px]:min-w-0')} title="Bar and beat, and time">
      <span ref={bar} className={cx('font-bold tracking-tight', compact ? 'text-[15px]' : 'min-w-[54px] text-xl')}>1.1</span>
      <span className={cx('text-[12px] text-fog', !compact && 'min-[1180px]:max-[1279px]:hidden')}><span ref={time}>0:00</span>{mode === 'song' && !compact && ` / ${clock(songSeconds(project))}`}</span>
    </div>
  );
}

function PlayButton({ big = false }: { big?: boolean }): ReactNode {
  const playing = useLab((s) => s.playing);
  const audio = useLab((s) => s.audio);
  return (
    <button
      type="button" onClick={togglePlay} aria-label={playing ? 'Stop' : 'Play'} title={playing ? 'Stop (Space)' : 'Play (Space)'}
      className={cx('grid flex-none place-items-center rounded-full bg-lamp text-[#14161a] transition-transform active:scale-95', big ? 'h-12 w-12' : 'h-10 w-10')}
    >
      {audio === 'starting' ? <span className="spin block h-4 w-4 rounded-full border-2 border-[#14161a] border-r-transparent" /> : <Icon name={playing ? 'stop' : 'play'} size={18} />}
    </button>
  );
}

const MODES = [['loop', 'Loop', 'Repeat the selected patterns'], ['song', 'Song', 'Play the arrangement'], ['live', 'Live', 'Launch patterns by hand']] as const;

function KeySelect(): ReactNode {
  const root = useLab((s) => s.project.root);
  const scale = useLab((s) => s.project.scale);
  return (
    <div className="flex gap-1">
      <select className="field !w-[54px] !pr-1 !pl-2 font-semibold" aria-label="Key" value={root} onChange={(e) => setKey(Number(e.target.value), scale)}>
        {NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
      </select>
      <select className="field !w-[104px]" aria-label="Scale" value={scale} onChange={(e) => setKey(root, e.target.value as ScaleId)}>
        {SCALE_IDS.map((s) => <option key={s} value={s}>{SCALES[s].name}</option>)}
      </select>
    </div>
  );
}

function OutputMeter({ className }: { className?: string }): ReactNode {
  const l = useRef<HTMLDivElement>(null);
  const r = useRef<HTMLDivElement>(null);
  const level = useRef([0, 0]);
  useFrame(() => {
    const s = host.state;
    const next = [s.outL, s.outR].map((x, i) => Math.max(x, (level.current[i] ?? 0) * 0.9));
    level.current = next;
    [l, r].forEach((ref, i) => {
      if (ref.current) ref.current.style.scale = `${Math.min(1, (next[i] ?? 0) ** 0.6)} 1`;
    });
  });
  return (
    <div className={cx('flex flex-col gap-[2px]', className)} aria-hidden="true">
      {[l, r].map((ref, i) => (
        <div key={i} className="h-[3px] overflow-hidden rounded bg-well"><div ref={ref} className="h-full origin-left rounded bg-gradient-to-r from-[#8f99a4] via-lamp to-[#ff6a5e]" style={{ scale: '0 1' }} /></div>
      ))}
    </div>
  );
}

function SaveState(): ReactNode {
  const saved = useLab((s) => s.saved);
  const dirty = useLab((s) => s.dirty);
  const balancing = useLab((s) => s.balancing);
  const genre = useLab((s) => s.project.genre);
  const text = balancing ? 'Balancing the mix' : saved === 'memory' ? 'Kept until you close the tab' : saved === 'saving' || dirty ? 'Saving' : saved === 'saved' ? 'Saved in this browser' : GENRES[genre].name;
  return <span className="truncate text-[12px] text-fog" aria-live="polite">{text}</span>;
}

export function TopBar(): ReactNode {
  const layout = useLayout();
  return layout === 'phone' ? <PhoneBar /> : <WideBar roomy={layout === 'desktop'} />;
}

function WideBar({ roomy }: { roomy: boolean }): ReactNode {
  const name = useLab((s) => s.project.name);
  const bpm = useLab((s) => s.project.bpm);
  const mode = useLab((s) => s.mode);
  const loop = useLab((s) => s.loop);
  const volume = useLab((s) => s.volume);
  const canUndo = useLab((s) => s.past.length > 0);
  const canRedo = useLab((s) => s.future.length > 0);
  return (
    <header className="flex min-h-[60px] flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2">
      <div className="flex min-w-0 items-center gap-3">
        <Mark />
        {roomy && <span className="text-[17px] font-extrabold tracking-[-0.03em] whitespace-nowrap max-[1430px]:hidden">Techno Lab</span>}
        <div className="flex min-w-0 flex-col">
          <NameField label="Track name" value={name} onChange={renameTrack} className="w-[144px] font-semibold" />
          <div className="h-[16px] w-[144px] truncate pl-1.5 leading-[16px]"><SaveState /></div>
        </div>
      </div>
      <div className="flex items-center gap-2.5">
        <IconButton icon="back" label="Back to the start" onClick={rewind} />
        <PlayButton />
        <IconButton icon="loop" label={loop.on ? 'Stop repeating this part of the song' : 'Repeat part of the song'} pressed={loop.on} onClick={toggleSongLoop} />
        <Position />
        <Segmented label="What plays" value={mode} options={MODES} onChange={setMode} />
      </div>
      <div className="flex items-center gap-2.5">
        <NumberField label="Tempo" value={bpm} min={60} max={200} onChange={setBpm} digits={1} width={54} suffix="BPM" />
        <KeySelect />
        <div className="w-[88px] min-[1180px]:max-[1279px]:w-[64px]" title="Listening volume. It does not change exports">
          <Slider label="Volume" showLabel={false} value={volume} onChange={setVolume} text={`${Math.round(volume * 100)}%`} />
          <OutputMeter className="-mt-1" />
        </div>
        <div className="flex">
          <IconButton icon="undo" label="Undo (Ctrl Z)" onClick={undo} disabled={!canUndo} />
          <IconButton icon="redo" label="Redo (Ctrl Shift Z)" onClick={redo} disabled={!canRedo} />
          <IconButton icon="gear" label="Settings" onClick={() => set({ dialog: 'settings' })} />
          <IconButton icon="help" label="Help and shortcuts" onClick={() => set({ dialog: 'help' })} />
        </div>
        <button type="button" className="btn btn-main" onClick={() => set({ dialog: 'export' })}><Icon name="down" />Export</button>
        <HostTools />
      </div>
    </header>
  );
}

/** Loop the section under the playhead, or stop looping. */
export function toggleSongLoop(): void {
  const { loop, project } = useLab.getState();
  if (loop.on) {
    setLoop({ ...loop, on: false });
    return;
  }
  const pos = host.state.playing ? host.position : cuePosition();
  let start = 0;
  for (const s of project.sections) {
    const end = start + s.bars * STEPS_PER_BAR;
    if (pos < end) {
      setLoop({ on: true, start, end });
      return;
    }
    start = end;
  }
}

function PhoneBar(): ReactNode {
  const [open, setOpen] = useState(false);
  const project = useLab((s) => s.project);
  const mode = useLab((s) => s.mode);
  const canUndo = useLab((s) => s.past.length > 0);
  return (
    <header className="flex items-center gap-3 px-3 pt-2 pb-2">
      <PlayButton big />
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(true)} aria-label={`${project.name}. Tempo, key and more`}>
        <div className="truncate text-[15px] font-bold tracking-tight">{project.name}</div>
        <div className="num truncate text-[12px] text-fog">{project.bpm} BPM, {keyName(project.root, project.scale)}</div>
      </button>
      <div className="text-right"><Position compact /><div className="mt-1 ml-auto w-[72px]"><OutputMeter /></div></div>
      <IconButton icon="undo" label="Undo" onClick={undo} disabled={!canUndo} />
      <Menu label="More" items={[
        { label: 'Tempo, key and volume', icon: 'knob', onSelect: () => setOpen(true) },
        { label: 'Redo', icon: 'redo', onSelect: redo },
        { label: 'Export', icon: 'down', onSelect: () => set({ dialog: 'export' }) },
        { label: 'My tracks and demos', icon: 'folder', onSelect: () => openShelf('tracks') },
        { label: 'Settings', icon: 'gear', onSelect: () => set({ dialog: 'settings' }), split: true },
        { label: 'Help', icon: 'help', onSelect: () => set({ dialog: 'help' }) },
      ]} />
      {open && (
        <DialogBox title="Track" onClose={() => setOpen(false)}>
          <div className="grid gap-5">
            <NameField label="Track name" value={project.name} onChange={renameTrack} className="field !bg-well text-[16px] font-semibold" />
            <Segmented label="What plays" value={mode} options={MODES} onChange={setMode} className="[&>button]:flex-1" />
            <div className="flex items-center justify-between"><span className="text-mist">Tempo</span><NumberField label="Tempo" value={project.bpm} min={60} max={200} digits={1} onChange={setBpm} width={84} suffix="BPM" /></div>
            <div className="flex items-center justify-between"><span className="text-mist">Key</span><KeySelect /></div>
            <Slider label="Swing" value={project.swing} text={`${Math.round(project.swing * 100)}%`} onChange={setSwing} onEnd={endGesture} />
            <VolumeRow />
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn" onClick={duplicateTrack}><Icon name="copy" />Work on a copy</button>
              <button type="button" className="btn" onClick={() => void exportProject()}><Icon name="save" />Project file</button>
            </div>
            <div className="flex items-center justify-between gap-2"><SaveState /><HostTools /></div>
          </div>
        </DialogBox>
      )}
    </header>
  );
}
function VolumeRow(): ReactNode {
  const volume = useLab((s) => s.volume);
  return <Slider label="Listening volume" value={volume} text={`${Math.round(volume * 100)}%`} onChange={setVolume} />;
}
