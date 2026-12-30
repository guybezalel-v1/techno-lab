/** Everything that shapes the selected channel, and the master with its shared reverb and delay. */
import { useMemo, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { CHANNELS } from '../core/types.ts';
import type { ChannelId } from '../core/types.ts';
import { getParam, VOICE_PARAMS } from '../core/params.ts';
import { PRESETS } from '../core/presets.ts';
import { newTake, PART_STYLES } from '../core/generate.ts';
import { newSeed } from '../core/rng.ts';
import { assignSample, loadPreset, openShelf, sampleName, savePreset, setParams, stepPreset } from '../state/actions.ts';
import { edit, endGesture } from '../state/edit.ts';
import { set, useLab } from '../state/store.ts';
import { DialogBox, IconButton, Menu, Param } from './controls.tsx';
import { fitCanvas, useFrame, useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

const Fold = ({ title, open = true, children }: { title: string; open?: boolean; children: ReactNode }): ReactNode => (
  <details className="fold border-t border-[#2a2e33]" open={open}>
    <summary>{title}<Icon name="chevron" size={12} /></summary>
    <div className="px-2.5 pb-3">{children}</div>
  </details>
);
const Grid = ({ ch, ids }: { ch: ChannelId | 'master'; ids: readonly string[] }): ReactNode => (
  <div className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] justify-items-center gap-x-1 gap-y-1.5 [&_select]:!w-full">{ids.map((id) => <Param key={id} ch={ch} id={id} />)}</div>
);

export function Sound(): ReactNode {
  const target = useLab((s) => s.soundFor);
  return target === 'master' ? <MasterSound /> : <ChannelSound />;
}

function ChannelSound(): ReactNode {
  const ch = useLab((s) => s.selected);
  const channel = useLab((s) => s.project.channels[ch]);
  const saved = useLab((s) => s.presets);
  const [naming, setNaming] = useState(false);
  const info = CHANNELS[ch];
  const own = saved.filter((p) => p.ch === ch);
  const known = PRESETS[ch].some((p) => p.name === channel.preset) || own.some((p) => p.name === channel.preset);
  const voice = VOICE_PARAMS[ch].filter((id) => getParam(id).group === 'voice');
  const filter = ['cut', 'res', ...VOICE_PARAMS[ch].filter((id) => getParam(id).group === 'filter')];
  const layout = useLayout();
  return (
    <div className="scroll-y h-full">
      <div className="flex flex-col gap-2.5 p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-center gap-2 text-[17px] font-bold tracking-tight"><span className="h-5 w-[5px] flex-none rounded-full" style={{ background: info.color }} /><span className="truncate">{info.name}</span></h2>
          <div className="flex">
            <IconButton icon="dice" label={`Write a new part and pick a new sound for ${info.name.toLowerCase()}`} disabled={ch === 'fx'} onClick={() => edit((p) => newTake(p, ch, { salt: String(newSeed()) }))} />
            {PART_STYLES[ch].length > 0 && (
              <Menu label={`Write a new ${info.name.toLowerCase()} part in a style you choose`} icon="wand"
                items={PART_STYLES[ch].map(([name, tag]) => ({ label: name, onSelect: () => edit((p) => newTake(p, ch, { salt: String(newSeed()), tags: [tag] })) }))} />
            )}
            <IconButton icon="save" label="Save this sound" onClick={() => setNaming(true)} />
          </div>
        </div>
        {channel.sample ? (
          <div className="flex items-center gap-2 rounded-lg bg-well p-1.5 pl-3">
            <span className="min-w-0 flex-1 truncate">Sample: {sampleName(channel.sample)}</span>
            <button type="button" className="btn" onClick={() => assignSample(ch, null)}>Back to synth</button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <IconButton icon="left" label="Previous sound" onClick={() => stepPreset(ch, -1)} />
            <select className="field min-w-0 flex-1 font-semibold" aria-label="Sound" value={known ? channel.preset : ''} onChange={(e) => {
              const p = PRESETS[ch].find((x) => x.name === e.target.value) ?? own.find((x) => x.name === e.target.value);
              if (p) loadPreset(ch, p);
            }}>
              {!known && <option value="">{channel.preset || 'Custom'}</option>}
              <optgroup label="Factory">{PRESETS[ch].map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</optgroup>
              {own.length > 0 && <optgroup label="Mine">{own.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}</optgroup>}
            </select>
            <IconButton icon="chevron" label="Next sound" onClick={() => stepPreset(ch, 1)} />
          </div>
        )}
      </div>
      {!channel.sample && voice.length > 0 && <Fold title={ch === 'acid' || CHANNELS[ch].kind !== 'drum' ? 'Oscillator' : 'Body'}><Grid ch={ch} ids={['tune', ...voice]} /></Fold>}
      {channel.sample && <Fold title="Pitch"><Grid ch={ch} ids={['tune']} /></Fold>}
      <Fold title="Filter"><Grid ch={ch} ids={filter} /></Fold>
      <Fold title="Envelope"><Envelope ch={ch} /><Grid ch={ch} ids={['atk', 'dec', 'sus', 'rel', 'vsens']} /></Fold>
      <Fold title="LFO" open={(channel.params.lfoTo ?? 0) > 0 || layout === 'desktop'}><Grid ch={ch} ids={['lfoTo', 'lfoRate', 'lfoAmt', 'lfoShape']} /></Fold>
      <Fold title="Equaliser"><EqGraph ch={ch} /><Grid ch={ch} ids={['hp', 'lp', 'eq2q', 'eq3q']} /></Fold>
      <Fold title="Sends and sidechain"><Grid ch={ch} ids={['rev', 'dly', 'duck']} /></Fold>
      <Fold title="Drive and movement"><Grid ch={ch} ids={['sat', 'dist', 'cho', 'choR', 'pha', 'phaR', 'width']} /></Fold>
      <Fold title="Compressor" open={(channel.params.cmpT ?? 0) < 0}><Grid ch={ch} ids={['cmpT', 'cmpR', 'cmpA', 'cmpL', 'cmpG']} /></Fold>
      <Fold title="Output" open={false}><Grid ch={ch} ids={['vol', 'pan', 'trim']} /></Fold>
      <div className="flex flex-wrap gap-2 border-t border-[#2a2e33] p-3">
        <button type="button" className="btn" onClick={() => openShelf('samples')}>Use a sample</button>
        <button type="button" className="btn btn-bare" onClick={() => set({ soundFor: 'master' })}>Master, reverb, delay</button>
      </div>
      {naming && <SaveBox initial={`My ${channel.preset || info.name}`} onClose={() => setNaming(false)} onSave={(n) => void savePreset(ch, n)} />}
    </div>
  );
}

export function SaveBox({ initial, onClose, onSave, title = 'Save sound', action = 'Save sound' }: { initial: string; onClose: () => void; onSave: (name: string) => void; title?: string; action?: string }): ReactNode {
  const [name, setName] = useState(initial);
  return (
    <DialogBox title={title} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        onSave(name);
        onClose();
      }}>
        <label className="mb-1 block text-mist" htmlFor="save-name">Name</label>
        <input id="save-name" className="field" value={name} maxLength={40} autoFocus onChange={(e) => setName(e.target.value)} />
        <div className="mt-5 flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" className="btn btn-main" disabled={!name.trim()}>{action}</button></div>
      </form>
    </DialogBox>
  );
}

function MasterSound(): ReactNode {
  return (
    <div className="scroll-y h-full">
      <div className="flex items-center justify-between p-3">
        <h2 className="text-[17px] font-bold tracking-tight">Master</h2>
        <button type="button" className="btn btn-bare !px-2" onClick={() => set({ soundFor: 'channel' })}>Back to channel</button>
      </div>
      <Fold title="Level and limiter"><Grid ch="master" ids={['gain', 'limit', 'ceil', 'glue', 'warm']} /></Fold>
      <Fold title="Tone"><Grid ch="master" ids={['low', 'mid', 'high']} /></Fold>
      <Fold title="Reverb"><Grid ch="master" ids={['revSize', 'revDec', 'revDamp', 'revPre', 'revLvl']} /></Fold>
      <Fold title="Delay"><Grid ch="master" ids={['dlyT', 'dlyFb', 'dlyTone', 'dlyLvl']} /></Fold>
      <Fold title="Sidechain"><p className="px-1 pb-2 text-fog">Every kick pushes the other channels down for this long. How far is set per channel.</p><Grid ch="master" ids={['duckT']} /></Fold>
    </div>
  );
}

function Envelope({ ch }: { ch: ChannelId }): ReactNode {
  const p = useLab((s) => s.project.channels[ch].params);
  const w = (t: number): number => Math.min(1, Math.max(0.04, Math.log10(1 + t * 60) / 2.4));
  const a = w(p.atk ?? 0.001) * 62;
  const d = a + w(p.dec ?? 0.3) * 72;
  const s = 38 - (p.sus ?? 0) * 34;
  const hold = d + 40;
  const r = Math.min(256, hold + w(p.rel ?? 0.1) * 72);
  const color = CHANNELS[ch].color;
  return (
    <svg viewBox="0 0 260 44" className="mb-1.5 h-11 w-full rounded-md bg-well" preserveAspectRatio="none" aria-hidden="true">
      <path d={`M2 40Q${a * 0.5} 8 ${a + 2} 4Q${a + (d - a) * 0.25} ${s} ${d} ${s}L${hold} ${s}Q${hold + (r - hold) * 0.25} 40 ${r} 40`} fill={`${color}2a`} stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ------------------------------------------------------------------ equaliser

const BANDS = [['eq1f', 'eq1g', 'Low shelf'], ['eq2f', 'eq2g', 'Low-mid'], ['eq3f', 'eq3g', 'High-mid'], ['eq4f', 'eq4g', 'High shelf']] as const;
const F0 = 25;
const F1 = 18000;
const xOf = (hz: number): number => Math.log(hz / F0) / Math.log(F1 / F0);
const hzOf = (x: number): number => F0 * (F1 / F0) ** x;

/** Response of the channel's cuts, shelves and bells at one frequency, in dB. Same shapes as the engine's filters. */
function response(p: Record<string, number>, hz: number): number {
  const bell = (f: number, db: number, q: number): number => {
    const A = 10 ** (db / 40);
    const w = hz / f;
    const n = (1 - w * w) ** 2;
    return 10 * Math.log10((n + ((w * A) / q) ** 2) / (n + (w / (A * q)) ** 2));
  };
  const shelf = (f: number, db: number, high: boolean): number => {
    const A = 10 ** (db / 40);
    const w = high ? f / hz : hz / f;
    const side = 2 * A * w * w;
    return 20 * Math.log10(A) + 10 * Math.log10(((A - w * w) ** 2 + side) / ((1 - A * w * w) ** 2 + side));
  };
  const cut = (f: number, low: boolean): number => {
    const w = low ? f / hz : hz / f;
    return -10 * Math.log10(1 + w ** 4);
  };
  let y = 0;
  if ((p.hp ?? 20) > 20.5) y += cut(p.hp as number, true);
  if ((p.lp ?? 20000) < 19800) y += cut(p.lp as number, false);
  y += shelf(p.eq1f ?? 90, p.eq1g ?? 0, false) + bell(p.eq2f ?? 350, p.eq2g ?? 0, p.eq2q ?? 1) + bell(p.eq3f ?? 2500, p.eq3g ?? 0, p.eq3q ?? 1) + shelf(p.eq4f ?? 8000, p.eq4g ?? 0, true);
  return y;
}

function EqGraph({ ch }: { ch: ChannelId }): ReactNode {
  const params = useLab((s) => s.project.channels[ch].params);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [held, setHeld] = useState(-1);
  const color = CHANNELS[ch].color;
  const last = useRef<unknown>(null);
  const tag = useMemo(() => ({ params, held }), [params, held]);
  useFrame(() => {
    if (last.current === tag) return;
    const f = fitCanvas(canvas.current);
    if (!f) return;
    last.current = tag;
    const { ctx: c, w, h } = f;
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#23272c';
    for (const hz of [100, 1000, 10000]) c.fillRect(xOf(hz) * w, 0, 1, h);
    c.fillRect(0, h / 2, w, 1);
    const Y = (db: number): number => h / 2 - (db / 20) * (h / 2 - 4);
    c.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const y = Y(Math.max(-24, response(params, hzOf(x / w))));
      if (x) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.strokeStyle = color;
    c.lineWidth = 2;
    c.stroke();
    c.lineTo(w, h);
    c.lineTo(0, h);
    c.fillStyle = `${color}22`;
    c.fill();
    BANDS.forEach(([fid, gid], i) => {
      c.beginPath();
      c.arc(xOf(params[fid] ?? 100) * w, Y(params[gid] ?? 0), i === held ? 8 : 6, 0, 7);
      c.fillStyle = i === held ? '#fff' : color;
      c.fill();
      c.strokeStyle = '#0f1113';
      c.lineWidth = 2;
      c.stroke();
    });
  });
  const move = (e: PointerEvent<HTMLCanvasElement>, band: number): void => {
    const b = e.currentTarget.getBoundingClientRect();
    const [fid, gid] = BANDS[band] as (typeof BANDS)[number];
    const spec = getParam(fid);
    const hz = Math.min(spec.max, Math.max(spec.min, hzOf(Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)))));
    const db = Math.max(-18, Math.min(18, ((b.height / 2 - (e.clientY - b.top)) / (b.height / 2 - 4)) * 20));
    setParams(ch, { [fid]: hz, [gid]: Math.abs(db) < 0.6 ? 0 : Math.round(db * 10) / 10 }, `eq${band}.${ch}`);
  };
  return (
    <canvas
      ref={canvas} className="mb-1.5 h-[112px] w-full cursor-grab touch-none rounded-md bg-well" role="img" aria-label="Equaliser curve. Drag a point to change its frequency and gain, double-click to flatten it"
      onPointerDown={(e) => {
        const b = e.currentTarget.getBoundingClientRect();
        let near = 0;
        let dist = Infinity;
        BANDS.forEach(([fid, gid], i) => {
          const d = Math.hypot(xOf(params[fid] ?? 100) * b.width - (e.clientX - b.left), b.height / 2 - ((params[gid] ?? 0) / 20) * (b.height / 2 - 4) - (e.clientY - b.top));
          if (d < dist) {
            dist = d;
            near = i;
          }
        });
        if (dist > 34) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setHeld(near);
      }}
      onPointerMove={(e) => held >= 0 && move(e, held)}
      onPointerUp={() => {
        setHeld(-1);
        endGesture();
      }}
      onPointerCancel={() => setHeld(-1)}
      onDoubleClick={(e) => {
        const b = e.currentTarget.getBoundingClientRect();
        BANDS.forEach(([fid, gid]) => {
          if (Math.abs(xOf(params[fid] ?? 100) * b.width - (e.clientX - b.left)) < 20) setParams(ch, { [gid]: 0 }, '');
        });
      }}
    />
  );
}
