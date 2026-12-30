/** Channel strips, master strip, and the two displays that watch the output. */
import { memo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CHANNEL_IDS, CHANNELS } from '../core/types.ts';
import type { ChannelId } from '../core/types.ts';
import { formatParam, fromNorm, getMasterParam, getParam, toNorm } from '../core/params.ts';
import { host, rebalance, select, setMaster, setParam, toggleMute, toggleSolo } from '../state/actions.ts';
import { set, useLab } from '../state/store.ts';
import { cx, Fader, MuteSolo, Param, Segmented } from './controls.tsx';
import { alpha, fitCanvas, useFrame, useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

const VOL = getParam('vol');
const GAIN = getMasterParam('gain');

/** Meters move by transform only, so fifteen of them cost next to nothing. */
function Meter({ index, color }: { index: number; color: string }): ReactNode {
  const bar = useRef<HTMLDivElement>(null);
  const level = useRef(0);
  const seen = useRef<unknown>(null);
  useFrame(() => {
    const s = host.state;
    const fresh = s !== seen.current ? (s.peaks[index] ?? 0) : 0;
    seen.current = s;
    level.current = Math.max(fresh, level.current * 0.9);
    if (bar.current) bar.current.style.scale = `1 ${Math.min(1, level.current ** 0.55).toFixed(3)}`;
  });
  return (
    <div className="absolute inset-y-[13px] left-1/2 w-[10px] -translate-x-1/2 overflow-hidden rounded-[3px] bg-well">
      <div ref={bar} className="absolute inset-0 origin-bottom" style={{ background: `linear-gradient(to top, ${alpha(color, 0.55)}, ${color} 70%, #fff)`, scale: '1 0' }} />
    </div>
  );
}

const Strip = memo(function Strip({ ch, index }: { ch: ChannelId; index: number }): ReactNode {
  const info = CHANNELS[ch];
  const vol = useLab((s) => s.project.channels[ch].params.vol) ?? 0;
  const selected = useLab((s) => s.selected === ch);
  const mute = useLab((s) => s.project.channels[ch].mute);
  return (
    <div className={cx('flex max-w-[84px] min-w-[54px] flex-1 max-[759px]:min-w-[68px] flex-col items-center gap-1 rounded-lg px-0.5 pt-1.5 pb-1.5', selected && 'row-on')} onPointerDownCapture={() => select(ch)}>
      <button type="button" className={cx('w-full truncate text-center text-[12px] font-semibold', mute && 'text-[#6d7681]')} onClick={() => select(ch)} aria-pressed={selected}>{info.short}</button>
      <Param ch={ch} id="pan" label={`${info.name} pan`} size={26} bare />
      <Fader label={`${info.name} volume`} value={toNorm(VOL, vol)} text={formatParam(VOL, vol)} color={info.color} target={`${ch}.vol`} onChange={(n) => setParam(ch, 'vol', fromNorm(VOL, n))} onReset={() => setParam(ch, 'vol', VOL.def)}>
        <Meter index={index} color={info.color} />
      </Fader>
      <span className="num text-[11px] text-fog">{formatParam(VOL, vol).replace(' dB', '')}</span>
      <MuteSolo ch={ch} onMute={() => toggleMute(ch)} onSolo={(o) => toggleSolo(ch, o)} />
    </div>
  );
});

function MasterStrip(): ReactNode {
  const gain = useLab((s) => s.project.master.gain) ?? 0;
  const l = useRef<HTMLDivElement>(null);
  const r = useRef<HTMLDivElement>(null);
  const red = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const lv = useRef([0, 0, 0]);
  useFrame(() => {
    const s = host.state;
    lv.current = [Math.max(s.outL, (lv.current[0] ?? 0) * 0.92), Math.max(s.outR, (lv.current[1] ?? 0) * 0.92), Math.max(s.limiting, (lv.current[2] ?? 0) * 0.94)];
    const [a = 0, b = 0, g = 0] = lv.current;
    if (l.current) l.current.style.scale = `1 ${Math.min(1, a ** 0.6)}`;
    if (r.current) r.current.style.scale = `1 ${Math.min(1, b ** 0.6)}`;
    if (red.current) red.current.style.scale = `1 ${Math.min(1, g / 12)}`;
    const t = s.playing ? `-${g.toFixed(1)}` : '0.0';
    if (text.current && text.current.textContent !== t) text.current.textContent = t;
  });
  const focus = (): void => set({ rightOpen: true, tab: 'sound', soundFor: 'master' });
  return (
    <div className="flex w-[104px] flex-none flex-col items-center gap-1.5 rounded-lg bg-[#ffffff0a] px-2 pt-1.5 pb-2">
      <button type="button" className="w-full text-center text-[12px] font-bold" onClick={focus} title="Show master, reverb and delay controls">Master</button>
      <div className="flex min-h-0 w-full flex-1 gap-2">
        <Fader label="Master gain" value={toNorm(GAIN, gain)} text={formatParam(GAIN, gain)} color="#f5f7f9" target="master.gain" onChange={(n) => setMaster('gain', fromNorm(GAIN, n))} onReset={() => setMaster('gain', 0)}>
          <div className="absolute inset-y-[13px] left-1/2 flex w-[16px] -translate-x-1/2 gap-[2px]">
            {[l, r].map((ref, i) => <div key={i} className="relative flex-1 overflow-hidden rounded-[3px] bg-well"><div ref={ref} className="absolute inset-0 origin-bottom bg-gradient-to-t from-[#7f8a96] via-lamp to-[#ff6a5e]" style={{ scale: '1 0' }} /></div>)}
          </div>
        </Fader>
        <div className="flex w-[22px] flex-col items-center py-[13px]" title="How much the limiter is holding back, in dB">
          <div className="relative w-[8px] flex-1 overflow-hidden rounded-[3px] bg-well"><div ref={red} className="absolute inset-0 origin-top bg-[#ff6a5e]" style={{ scale: '1 0' }} /></div>
        </div>
      </div>
      <div className="num flex w-full justify-between text-[11px] text-fog"><span>{formatParam(GAIN, gain).replace(' dB', '')}</span><span ref={text} title="Limiter, dB">0.0</span></div>
      <button type="button" className="btn !min-h-[22px] w-full !px-1 text-[11px]" onClick={rebalance} title="Measure every channel and set the faders for this style">Auto mix</button>
    </div>
  );
}

export function Mixer(): ReactNode {
  return (
    <div className="scroll-x flex h-full min-h-0 min-w-0 flex-1 gap-0.5 p-2">
      {CHANNEL_IDS.map((ch, i) => <Strip key={ch} ch={ch} index={i} />)}
      <MasterStrip />
    </div>
  );
}

// ------------------------------------------------------------------- displays

/** Frequency display. Its colours are the channel colours, laid out from the lowest instrument to the highest. */
function Spectrum(): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const data = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const still = useRef(0);
  const hold = useRef<Float32Array | null>(null);
  useFrame(() => {
    const node = host.spectrum;
    const active = host.state.playing || host.state.outL > 0.0005;
    still.current = active ? 0 : still.current + 1;
    if (still.current > 90) return;
    const f = fitCanvas(canvas.current);
    if (!f) return;
    const { ctx: c, w, h } = f;
    c.clearRect(0, 0, w, h);
    c.font = '500 10px "DM Sans", sans-serif';
    c.textBaseline = 'bottom';
    const lo = Math.log(28);
    const span = Math.log(18000) - lo;
    for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = ((Math.log(hz) - lo) / span) * w;
      c.fillStyle = '#23272c';
      c.fillRect(x, 0, 1, h - 13);
      c.fillStyle = '#7d8791';
      if (w > 230 ? hz !== 200 && hz !== 2000 : [100, 1000, 10000].includes(hz)) c.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), x - 6, h);
    }
    if (!node || !host.ctx) return;
    data.current ??= new Uint8Array(node.frequencyBinCount);
    node.getByteFrequencyData(data.current);
    const bars = Math.max(24, Math.floor(w / 6));
    if (hold.current?.length !== bars) hold.current = new Float32Array(bars);
    const nyquist = host.ctx.sampleRate / 2;
    for (let i = 0; i < bars; i++) {
      const f0 = Math.exp(lo + (i / bars) * span);
      const f1 = Math.exp(lo + ((i + 1) / bars) * span);
      const a = Math.floor((f0 / nyquist) * data.current.length);
      const b = Math.max(a + 1, Math.ceil((f1 / nyquist) * data.current.length));
      let top = 0;
      for (let k = a; k < b && k < data.current.length; k++) top = Math.max(top, data.current[k] ?? 0);
      // Tilt the display 3 dB per octave so that a balanced mix looks level.
      const v = Math.min(1, Math.max(0, top / 255 + Math.log2(f0 / 60) * 0.032 - 0.05));
      const y = v * (h - 16);
      const color = CHANNELS[CHANNEL_IDS[Math.min(14, Math.floor((i / bars) * 15))] as ChannelId].color;
      c.fillStyle = alpha(color, 0.85);
      c.fillRect((i / bars) * w, h - 14 - y, w / bars - 1.5, y);
      const p = Math.max(y, (hold.current[i] ?? 0) - 0.7);
      hold.current[i] = p;
      c.fillStyle = '#f5f7f9';
      if (p > 2) c.fillRect((i / bars) * w, h - 15 - p, w / bars - 1.5, 1);
    }
  });
  return <canvas ref={canvas} className="h-full w-full" role="img" aria-label="Spectrum of the output" />;
}

function Wave(): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const data = useRef<Float32Array<ArrayBuffer> | null>(null);
  const still = useRef(0);
  useFrame(() => {
    const node = host.scope;
    const active = host.state.playing || host.state.outL > 0.0005;
    still.current = active ? 0 : still.current + 1;
    if (still.current > 30) return;
    const f = fitCanvas(canvas.current);
    if (!f) return;
    const { ctx: c, w, h } = f;
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#2a2e33';
    c.fillRect(0, h / 2, w, 1);
    if (!node) return;
    data.current ??= new Float32Array(node.fftSize);
    node.getFloatTimeDomainData(data.current);
    const d = data.current;
    // Start at a rising zero crossing so that the wave stands still.
    let start = 0;
    for (let i = 1; i < d.length / 3; i++) if ((d[i - 1] ?? 0) <= 0 && (d[i] ?? 0) > 0) {
      start = i;
      break;
    }
    const n = Math.floor(d.length * 0.62);
    c.strokeStyle = '#f5f7f9';
    c.lineWidth = 1.6;
    c.beginPath();
    for (let x = 0; x <= w; x += 1.5) {
      const v = d[start + Math.floor((x / w) * n)] ?? 0;
      const y = h / 2 - v * h * 0.46;
      if (x === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  });
  return <canvas ref={canvas} className="h-full w-full" role="img" aria-label="Waveform of the output" />;
}

export function Displays({ className }: { className?: string }): ReactNode {
  const [show, setShow] = useState<'both' | 'wave' | 'spectrum'>('both');
  const layout = useLayout();
  return (
    <div className={cx('flex min-w-0 flex-col gap-1.5 p-2.5', className)}>
      <div className="flex min-h-0 flex-1 gap-2 max-[759px]:flex-col">
        {show !== 'spectrum' && <div className="min-h-0 min-w-0 flex-1 rounded-lg bg-well p-1.5"><Wave /></div>}
        {show !== 'wave' && <div className="min-h-0 min-w-0 flex-[1.5] rounded-lg bg-well p-1.5"><Spectrum /></div>}
      </div>
      {layout === 'desktop' && <Segmented label="Display" value={show} onChange={setShow} options={[['both', 'Both'], ['wave', 'Waveform'], ['spectrum', 'Spectrum']]} className="self-end [&>button]:!min-h-[22px] [&>button]:!px-2 [&>button]:text-[11px]" />}
    </div>
  );
}

/** The mixer as a full page on phones. */
export function MixPage(): ReactNode {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <Displays className="h-[190px] flex-none" />
      <div className="flex items-center justify-between px-3 pb-1">
        <span className="text-[15px] font-bold">Mixer</span>
        <button type="button" className="btn btn-bare !px-2" onClick={() => set({ tab: 'sound', soundFor: 'master' })}>Reverb, delay, master<Icon name="chevron" size={12} /></button>
      </div>
      <div className="min-h-0 flex-1"><Mixer /></div>
    </div>
  );
}
