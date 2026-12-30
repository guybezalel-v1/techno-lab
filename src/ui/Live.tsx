/** Performance view: launch patterns and scenes in time, and play the mix with both hands. */
import { useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { CHANNEL_IDS, CHANNELS, slotLetter } from '../core/types.ts';
import type { ChannelId } from '../core/types.ts';
import type { PerfState } from '../dsp/perf.ts';
import { audition, launch, launchScene, setPerf, setQuantize, toggleMute } from '../state/actions.ts';
import { set, useLab } from '../state/store.ts';
import { connectMidi, startLearning, stopLearning, useMidi } from '../midi/controllers.ts';
import { cx, Param, Segmented, Slider } from './controls.tsx';
import { useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

const QUANTIZE = [[1, 'Now'], [4, '1 beat'], [16, '1 bar'], [32, '2 bars'], [64, '4 bars']] as const;

export function Live(): ReactNode {
  const layout = useLayout();
  const [page, setPage] = useState<'launch' | 'play'>('launch');
  if (layout === 'phone') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="p-3 pb-2"><Segmented label="Live page" value={page} onChange={setPage} options={[['launch', 'Launch'], ['play', 'Perform']]} className="flex w-full [&>button]:flex-1" /></div>
        <div className="scroll-y min-h-0 flex-1 px-3 pb-4">{page === 'launch' ? <Launcher /> : <Performer />}</div>
      </div>
    );
  }
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(300px,380px)] gap-4 p-3">
      <div className="scroll-y min-h-0"><Launcher /></div>
      <div className="scroll-y min-h-0"><Performer /></div>
    </div>
  );
}

function Launcher(): ReactNode {
  const project = useLab((s) => s.project);
  const now = useLab((s) => s.liveNow);
  const next = useLab((s) => s.liveNext);
  const mode = useLab((s) => s.mode);
  const quantize = useLab((s) => s.quantize);
  const columns = Math.max(6, ...CHANNEL_IDS.map((c) => project.channels[c].slots.length));
  const live = mode === 'live';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-bold">Scenes</h2>
        <label className="flex items-center gap-2 text-fog">Change on
          <select className="field !w-[96px]" value={quantize} onChange={(e) => setQuantize(Number(e.target.value))}>{QUANTIZE.map(([v, n]) => <option key={v} value={v}>{v === 1 ? 'the step' : n}</option>)}</select>
        </label>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-1.5">
        {project.sections.map((s, i) => <button key={s.id} type="button" className="hold !min-h-10 truncate" onClick={() => launchScene(i)} title={`Send every channel to its ${s.name.toLowerCase()} pattern`}>{s.name}</button>)}
      </div>
      <h2 className="mt-1 text-[15px] font-bold">Patterns</h2>
      <div className="scroll-x">
        <div className="grid gap-1.5" style={{ gridTemplateColumns: `68px repeat(${columns}, minmax(27px, 1fr)) 32px` }}>
          {CHANNEL_IDS.map((ch) => <LaunchRow key={ch} ch={ch} columns={columns} now={live ? (now[ch] ?? null) : null} next={live ? next[ch] : undefined} />)}
        </div>
      </div>
      {!live && <p className="text-fog">Launching a pattern or a scene switches playback to Live.</p>}
    </div>
  );
}

function LaunchRow({ ch, columns, now, next }: { ch: ChannelId; columns: number; now: string | null; next: string | null | undefined }): ReactNode {
  const channel = useLab((s) => s.project.channels[ch]);
  const patterns = useLab((s) => s.project.patterns);
  const color = CHANNELS[ch].color;
  return (
    <>
      <button type="button" className={cx('flex min-h-9 items-center gap-1.5 truncate text-left font-semibold', channel.mute && 'text-[#6d7681] line-through')} onClick={() => toggleMute(ch)} title={channel.mute ? 'Switch on' : 'Mute'} aria-pressed={!channel.mute}>
        <span className="h-5 w-[4px] flex-none rounded-full" style={{ background: color, opacity: channel.mute ? 0.3 : 1 }} />{CHANNELS[ch].short}
      </button>
      {Array.from({ length: columns }, (_, i) => {
        const id = channel.slots[i];
        if (!id) return <span key={i} />;
        const on = now === id;
        const waiting = next === id;
        return (
          <button key={id} type="button" className="min-h-9 rounded-md font-bold transition-[background]" aria-pressed={on} title={patterns[id]?.name} onClick={() => launch(ch, id)}
            style={{ background: on ? color : `${color}26`, color: on ? '#101214' : color, boxShadow: waiting ? `inset 0 0 0 2px #fff` : on ? `0 0 14px -4px ${color}` : 'none' }}>
            {slotLetter(i)}
          </button>
        );
      })}
      <button type="button" className="grid min-h-9 place-items-center rounded-md bg-well text-fog hover:text-lamp" aria-label={`Stop ${CHANNELS[ch].name}`} title="Stop" onClick={() => launch(ch, null)} style={next === null ? { boxShadow: 'inset 0 0 0 2px #fff' } : undefined}><Icon name="stop" size={12} /></button>
    </>
  );
}

// ------------------------------------------------------------------- playing

/** Active while held; a second touch on Hold keeps it on. */
function Pad({ label, on, set: apply, latch, color, hint }: { label: string; on: boolean; set: (on: boolean) => void; latch: boolean; color?: string; hint?: string }): ReactNode {
  const style: CSSProperties | undefined = color ? { '--c': color } : undefined;
  return (
    <button
      type="button" className="hold" data-on={on} aria-pressed={on} style={style} title={hint}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        apply(latch ? !on : true);
      }}
      onPointerUp={() => !latch && apply(false)} onPointerCancel={() => !latch && apply(false)}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          apply(!on);
        }
      }}
    >{label}</button>
  );
}

function FilterPad({ latch }: { latch: boolean }): ReactNode {
  const filter = useLab((s) => s.perf.filter);
  const res = useLab((s) => s.perf.res);
  const box = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const move = (e: PointerEvent): void => {
    const b = box.current?.getBoundingClientRect();
    if (!b) return;
    const x = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * 2 - 1;
    const y = 1 - Math.max(0, Math.min(1, (e.clientY - b.top) / b.height));
    setPerf({ filter: Math.abs(x) < 0.06 ? 0 : Math.round(x * 1000) / 1000, res: Math.round(y * 1000) / 1000 });
  };
  const text = filter === 0 ? 'Open' : filter < 0 ? `Lows only, ${Math.round(-filter * 100)}%` : `Highs only, ${Math.round(filter * 100)}%`;
  return (
    <div
      ref={box} role="slider" tabIndex={0} aria-label="Filter sweep" aria-valuemin={-100} aria-valuemax={100} aria-valuenow={Math.round(filter * 100)} aria-valuetext={text}
      className="relative h-[148px] cursor-crosshair touch-none overflow-hidden rounded-xl bg-well select-none"
      onPointerDown={(e) => {
        held.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => held.current && move(e)}
      onPointerUp={() => {
        held.current = false;
        if (!latch) setPerf({ filter: 0 });
      }}
      onPointerCancel={() => (held.current = false)} onDoubleClick={() => setPerf({ filter: 0 })}
      onKeyDown={(e) => {
        const d = e.key === 'ArrowLeft' ? -0.05 : e.key === 'ArrowRight' ? 0.05 : 0;
        if (!d) return;
        e.preventDefault();
        e.stopPropagation();
        setPerf({ filter: Math.round(Math.max(-1, Math.min(1, filter + d)) * 100) / 100 });
      }}
    >
      <div className="absolute inset-y-0" style={{ background: '#ffffff14', left: filter < 0 ? 0 : `${50 + filter * 50}%`, right: filter < 0 ? `${50 - filter * 50}%` : 0, opacity: filter === 0 ? 0.35 : 1 }} />
      <div className="absolute inset-y-0 left-1/2 w-px bg-edge" />
      <div className="absolute h-7 w-7 -translate-x-1/2 translate-y-1/2 rounded-full bg-lamp shadow-[0_0_24px_-2px_#fff]" style={{ left: `${50 + filter * 50}%`, bottom: `${res * 100}%` }} />
      <span className="absolute bottom-2 left-3 text-[12px] text-fog">Lows</span><span className="absolute right-3 bottom-2 text-[12px] text-fog">Highs</span>
      <span className="num absolute top-2 left-3 text-[12px] font-semibold">{text}</span>
    </div>
  );
}

const REPEATS = [[4, '1/4'], [2, '1/8'], [1, '1/16'], [0.5, '1/32']] as const;
const SHOTS = [[60, 'Riser', 64], [62, 'Impact', 8], [64, 'Crash', 8], [66, 'Sub drop', 12], [61, 'Fall', 32], [65, 'Zap', 2], [68, 'Siren', 32], [63, 'Swell', 16]] as const;
const MACROS: readonly (readonly [ChannelId | 'master', string, string])[] = [
  ['kick', 'dec', 'Kick decay'], ['bass', 'cut', 'Bass filter'], ['rumble', 'tail', 'Rumble tail'], ['acid', 'cut', 'Acid filter'], ['acid', 'res', 'Acid reso'],
  ['lead', 'cut', 'Lead filter'], ['arp', 'cut', 'Arp filter'], ['pad', 'vol', 'Pad level'], ['chh', 'dec', 'Hat decay'], ['master', 'dlyFb', 'Echo feed'], ['master', 'revLvl', 'Reverb'], ['master', 'dlyLvl', 'Delay'],
];

function Performer(): ReactNode {
  const perf = useLab((s) => s.perf);
  const [latch, setLatch] = useState(false);
  const toggle = (id: keyof PerfState, on: number) => (v: boolean): void => setPerf({ [id]: v ? on : 0 });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-bold">Effects</h2>
        <button type="button" className="btn" aria-pressed={latch} onClick={() => setLatch(!latch)} title="Keep effects on after you let go">Hold</button>
      </div>
      <FilterPad latch={latch} />
      <div className="grid grid-cols-4 gap-1.5">
        {REPEATS.map(([v, n]) => <Pad key={v} label={n} hint={`Repeat the last ${n} note`} on={perf.repeat === v} set={(on) => setPerf({ repeat: on ? v : 0 })} latch={latch} color="#36bcff" />)}
        <Pad label="Gate" hint="Chop the mix into sixteenths" on={perf.gate > 0} set={toggle('gate', 1)} latch={latch} color="#7df24a" />
        <Pad label="Echo" hint="Throw the mix into the delay" on={perf.echo > 0} set={toggle('echo', 0.9)} latch={latch} color="#9a7bff" />
        <Pad label="Wash" hint="Throw the mix into the reverb" on={perf.wash > 0} set={toggle('wash', 0.9)} latch={latch} color="#d067ff" />
        <Pad label="Tape stop" hint="Slow the music to a halt" on={perf.stop > 0} set={toggle('stop', 1)} latch={latch} color="#ff6a5e" />
      </div>
      <Slider label="Crush" value={perf.crush} text={`${Math.round(perf.crush * 100)}%`} onChange={(v) => setPerf({ crush: v })} />
      <div className="grid grid-cols-3 gap-1.5">
        <Pad label="Kill lows" on={perf.killLow > 0} set={toggle('killLow', 1)} latch={latch} color="#ffa024" />
        <Pad label="Kill mids" on={perf.killMid > 0} set={toggle('killMid', 1)} latch={latch} color="#ffa024" />
        <Pad label="Kill highs" on={perf.killHigh > 0} set={toggle('killHigh', 1)} latch={latch} color="#ffa024" />
      </div>
      <h2 className="mt-1 text-[15px] font-bold">One-shots</h2>
      <div className="grid grid-cols-4 gap-1.5">
        {SHOTS.map(([p, n, d]) => <button key={p} type="button" className="hold" onPointerDown={() => void audition('fx', p, 0.95, d)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !e.repeat && void audition('fx', p, 0.95, d)}>{n}</button>)}
      </div>
      <h2 className="mt-1 text-[15px] font-bold">Hands on</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(74px,1fr))] justify-items-center gap-y-1">{MACROS.map(([ch, id, name]) => <Param key={`${ch}.${id}`} ch={ch} id={id} label={name} size={46} />)}</div>
      <MidiRow />
    </div>
  );
}

function MidiRow(): ReactNode {
  const midi = useMidi((s) => s);
  if (midi.status === 'unsupported') return null;
  if (midi.status === 'blocked') return <p className="text-fog">MIDI controllers work when you run Techno Lab on your own page. This viewer does not let pages use MIDI devices.</p>;
  if (midi.status === 'off') return <button type="button" className="btn self-start" onClick={() => void connectMidi()}><Icon name="knob" />Connect a MIDI controller</button>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn" aria-pressed={midi.learning !== false} onClick={midi.learning ? stopLearning : startLearning}>{midi.learning === 'knob' ? 'Touch a knob on screen' : midi.learning ? 'Now move a control on your device' : 'Map a control'}</button>
      <button type="button" className="btn btn-bare" onClick={() => set({ dialog: 'settings' })}>{midi.devices.length ? midi.devices.join(', ') : 'No device found'}</button>
    </div>
  );
}
