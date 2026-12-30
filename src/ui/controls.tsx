/** The hardware: knobs, faders, switches, menus and dialogs. */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { defaultFor, formatParam, fromNorm, getMasterParam, getParam, toNorm } from '../core/params.ts';
import type { ParamSpec } from '../core/params.ts';
import { CHANNELS } from '../core/types.ts';
import type { ChannelId } from '../core/types.ts';
import { setMaster, setParam } from '../state/actions.ts';
import { endGesture } from '../state/edit.ts';
import { useLab } from '../state/store.ts';
import { offerTarget, useMidi } from '../midi/controllers.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';

export const cx = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' ');
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

// ------------------------------------------------------------------- dragging

interface DragOptions {
  value: number;
  onChange: (norm: number) => void;
  /** Pixels for the full range. */
  travel?: number;
  vertical?: boolean;
}
/** Relative dragging with a fine mode on Shift. Nothing jumps when the finger lands. */
function useDrag({ value, onChange, travel = 170, vertical = false }: DragOptions): {
  busy: boolean;
  handlers: { onPointerDown: (e: PointerEvent<HTMLElement>) => void; onPointerMove: (e: PointerEvent<HTMLElement>) => void; onPointerUp: (e: PointerEvent<HTMLElement>) => void; onPointerCancel: (e: PointerEvent<HTMLElement>) => void };
} {
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ x: number; y: number; v: number } | null>(null);
  const now = useRef(value);
  now.current = value;
  const end = useCallback(() => {
    drag.current = null;
    setBusy(false);
    endGesture();
  }, []);
  return {
    busy,
    handlers: {
      onPointerDown: (e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, v: now.current };
        setBusy(true);
      },
      onPointerMove: (e) => {
        const d = drag.current;
        if (!d) return;
        const dx = vertical ? 0 : e.clientX - d.x;
        const move = (dx - (e.clientY - d.y)) / (travel * (e.shiftKey ? 5 : 1));
        d.x = e.clientX;
        d.y = e.clientY;
        d.v = clamp01(d.v + move);
        if (move !== 0) onChange(d.v);
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}
function keyStep(e: KeyboardEvent, value: number, step: number, set: (n: number) => void): void {
  const big = Math.max(step, 0.1);
  const moves: Record<string, number> = { ArrowUp: value + step, ArrowRight: value + step, ArrowDown: value - step, ArrowLeft: value - step, PageUp: value + big, PageDown: value - big, Home: 0, End: 1 };
  const next = moves[e.key];
  if (next === undefined) return;
  e.preventDefault();
  e.stopPropagation();
  set(clamp01(next));
}

// ----------------------------------------------------------------------- knob

const START = 135;
const SWEEP = 270;
const point = (deg: number, r: number): string => {
  const a = (deg * Math.PI) / 180;
  return `${(20 + Math.cos(a) * r).toFixed(2)} ${(20 + Math.sin(a) * r).toFixed(2)}`;
};
function arc(from: number, to: number, r: number): string {
  const [a, b] = from < to ? [from, to] : [to, from];
  return `M${point(a, r)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${point(b, r)}`;
}

export interface KnobProps {
  label: string;
  value: number;
  text: string;
  onChange: (norm: number) => void;
  onReset?: () => void;
  color?: string;
  bipolar?: boolean;
  step?: number;
  size?: number;
  hint?: string;
  /** Name for MIDI mapping. */
  target?: string;
  moving?: boolean;
  /** Leave the name out where the position on screen says it already. */
  bare?: boolean;
}

export const Knob = memo(function Knob({ label, value, text, onChange, onReset, color = 'var(--color-lamp)', bipolar = false, step = 0.01, size = 40, hint, target, moving = false, bare = false }: KnobProps): ReactNode {
  const { busy, handlers } = useDrag({ value, onChange });
  const learning = useMidi((s) => s.learning === target);
  const angle = START + SWEEP * value;
  const zero = START + (bipolar ? SWEEP / 2 : 0);
  return (
    <div
      className="knob" role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-valuetext={text}
      title={bare ? `${label} ${text}` : hint ? `${hint}. Double-click to reset` : undefined} data-busy={busy} data-target={target}
      onKeyDown={(e) => keyStep(e, value, step, onChange)} onDoubleClick={onReset}
      {...handlers}
      onPointerDown={(e) => {
        if (target) offerTarget(target);
        handlers.onPointerDown(e);
      }}
    >
      <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
        <path d={arc(START, START + SWEEP, 17)} fill="none" stroke="#3b4149" strokeWidth="3" strokeLinecap="round" />
        {Math.abs(angle - zero) > 1.5 && <path d={arc(zero, angle, 17)} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" />}
        <circle cx="20" cy="20" r="11.5" fill={busy ? '#4a5159' : '#363b42'} stroke={learning ? '#fff' : '#171a1d'} strokeWidth={learning ? 2 : 1} />
        <path d={`M${point(angle, 4.5)}L${point(angle, 10)}`} stroke="#f5f7f9" strokeWidth="2.2" strokeLinecap="round" />
        {moving && <circle cx="34" cy="35" r="2.4" fill={color} />}
      </svg>
      {!bare && <span className="knob-name num"><span className="knob-title">{label}</span><span className="knob-value">{text}</span></span>}
    </div>
  );
});

/** A knob or menu for any parameter in the table, on a channel or on the master. */
export function Param({ ch, id, size, label, bare = false }: { ch: ChannelId | 'master'; id: string; size?: number; label?: string; bare?: boolean }): ReactNode {
  const spec: ParamSpec = ch === 'master' ? getMasterParam(id) : getParam(id);
  const value = useLab((s) => (ch === 'master' ? s.project.master[id] : s.project.channels[ch].params[id])) ?? spec.def;
  const moving = useLab((s) => s.project.sections.some((x) => x.auto[`${ch}.${id}`]));
  const color = ch === 'master' ? '#f5f7f9' : CHANNELS[ch].color;
  const change = useCallback((n: number) => (ch === 'master' ? setMaster(id, fromNorm(spec, n)) : setParam(ch, id, fromNorm(spec, n))), [ch, id, spec]);
  const reset = useCallback(() => (ch === 'master' ? setMaster(id, spec.def) : setParam(ch, id, defaultFor(ch, id))), [ch, id, spec]);
  if (spec.options) {
    return (
      <Choice label={label ?? spec.label} value={Math.round(value)} options={spec.options.map((name, i) => [i, name] as const)} onChange={(v) => change(toNorm(spec, v))} hint={spec.hint} />
    );
  }
  const span = spec.max - spec.min;
  return (
    <Knob
      label={label ?? spec.label} value={toNorm(spec, value)} text={formatParam(spec, value)} onChange={change} onReset={reset} color={color} hint={spec.hint} moving={moving}
      bare={bare} bipolar={spec.min < 0 && spec.max > 0 && spec.curve === 'lin'} step={spec.curve === 'int' ? 1 / span : id === 'tune' ? 1 / span : 0.01} target={`${ch}.${id}`} {...(size ? { size } : {})}
    />
  );
}

export function Choice<T extends string | number>({ label, value, options, onChange, hint, className }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; hint?: string; className?: string;
}): ReactNode {
  const id = useId();
  return (
    <div className={cx('flex min-w-0 flex-col justify-end gap-1 py-1', className)} title={hint}>
      <select id={id} className="field !min-h-8 !pr-4 !pl-1.5 text-[12px]" value={value} onChange={(e) => onChange((typeof value === 'number' ? Number(e.target.value) : e.target.value) as T)}>
        {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </select>
      <label htmlFor={id} className="truncate text-center text-[11px] leading-[14px] text-fog">{label}</label>
    </div>
  );
}

// ---------------------------------------------------------------------- fader

export const Fader = memo(function Fader({ label, value, text, onChange, onReset, color, target, children }: {
  label: string; value: number; text: string; onChange: (n: number) => void; onReset?: () => void; color: string; target?: string; children?: ReactNode;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(120);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { busy, handlers } = useDrag({ value, onChange, travel: Math.max(60, height - 26), vertical: true });
  return (
    <div
      ref={box} role="slider" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-valuetext={text}
      className="relative min-h-0 w-full flex-1 cursor-ns-resize touch-none rounded-md select-none" title={text} data-target={target}
      onKeyDown={(e) => keyStep(e, value, 0.01, onChange)} onDoubleClick={onReset} {...handlers}
      onPointerDown={(e) => {
        if (target) offerTarget(target);
        handlers.onPointerDown(e);
      }}
    >
      {children}
      <div className="pointer-events-none absolute inset-x-0" style={{ bottom: `calc((100% - 26px) * ${value})` }}>
        <div className="mx-auto flex h-[26px] w-[30px] items-center justify-center rounded-[5px]" style={{ background: busy ? '#59616b' : '#454c55', boxShadow: '0 2px 6px #000a, inset 0 1px #ffffff26' }}>
          <div className="h-[2px] w-[20px] rounded" style={{ background: color }} />
        </div>
      </div>
    </div>
  );
});

export function Slider({ label, value, onChange, onEnd, min = 0, max = 1, step = 0.01, text, color, showLabel = true }: {
  label: string; value: number; onChange: (v: number) => void; onEnd?: () => void; min?: number; max?: number; step?: number; text?: string; color?: string; showLabel?: boolean;
}): ReactNode {
  const id = useId();
  const style: CSSProperties = { '--fill': `${((value - min) / (max - min)) * 100}%`, ...(color ? { '--c': color } : {}) };
  return (
    <div className="min-w-0">
      {showLabel && <div className="flex justify-between text-[12px]"><label htmlFor={id} className="text-mist">{label}</label><span className="num text-fog">{text}</span></div>}
      <input id={id} type="range" className="slider block" min={min} max={max} step={step} value={value} style={style} aria-label={showLabel ? undefined : label} aria-valuetext={text}
        onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onEnd} onKeyUp={onEnd} />
    </div>
  );
}

/** A number you can drag, nudge with the arrow keys, or click and type. */
export function NumberField({ label, value, onChange, min, max, step = 1, digits = 0, width = 64, suffix }: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; digits?: number; width?: number; suffix?: string;
}): ReactNode {
  const [text, setText] = useState<string | null>(null);
  const start = useRef<{ y: number; v: number; moved: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const commit = (): void => {
    const n = Number((text ?? '').replace(',', '.'));
    if (text !== null && text.trim() !== '' && Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
    setText(null);
    endGesture();
  };
  return (
    <div className="flex items-baseline gap-1">
      <input
        ref={input} aria-label={label} title={`${label}. Drag up or down, or type`} inputMode="decimal" className="field num cursor-ns-resize touch-none !px-2 text-center font-semibold" style={{ width }}
        value={text ?? value.toFixed(Number.isInteger(value) ? 0 : digits)} readOnly={text === null}
        onPointerDown={(e) => {
          if (text !== null) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { y: e.clientY, v: value, moved: false };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (!s) return;
          const steps = Math.round((s.y - e.clientY) / 4);
          if (steps !== 0) s.moved = true;
          if (s.moved) onChange(Math.min(max, Math.max(min, Math.round((s.v + steps * step) / step) * step)));
        }}
        onPointerUp={() => {
          const s = start.current;
          start.current = null;
          if (s && !s.moved) {
            setText(value.toFixed(Number.isInteger(value) ? 0 : digits));
            requestAnimationFrame(() => input.current?.select());
          } else endGesture();
        }}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') setText(null);
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setText(null);
            onChange(Math.min(max, Math.max(min, value + (e.key === 'ArrowUp' ? step : -step))));
          } else if (text === null && /^[\d.]$/.test(e.key)) {
            e.preventDefault();
            setText(e.key);
          }
        }}
      />
      {suffix && <span className="text-[12px] whitespace-nowrap text-fog">{suffix}</span>}
    </div>
  );
}

// -------------------------------------------------------------------- buttons

export function IconButton({ icon, label, onClick, pressed, disabled, className, size }: {
  icon: IconName; label: string; onClick: () => void; pressed?: boolean; disabled?: boolean; className?: string; size?: number;
}): ReactNode {
  return (
    <button type="button" className={cx('icon-btn', className)} aria-label={label} title={label} onClick={onClick} aria-pressed={pressed} disabled={disabled}>
      <Icon name={icon} {...(size ? { size } : {})} />
    </button>
  );
}

export function Segmented<T extends string | number>({ label, value, options, onChange, className }: {
  label: string; value: T; options: readonly (readonly [T, ReactNode, string?])[]; onChange: (v: T) => void; className?: string;
}): ReactNode {
  return (
    <div className={cx('seg', className)} role="group" aria-label={label}>
      {options.map(([v, name, title]) => <button key={v} type="button" aria-pressed={v === value} title={title} onClick={() => onChange(v)}>{name}</button>)}
    </div>
  );
}

export function MuteSolo({ ch, onMute, onSolo, stacked = false }: { ch: ChannelId; onMute: () => void; onSolo: (only: boolean) => void; stacked?: boolean }): ReactNode {
  const mute = useLab((s) => s.project.channels[ch].mute);
  const solo = useLab((s) => s.project.channels[ch].solo);
  const name = CHANNELS[ch].name;
  return (
    <div className={cx('flex gap-1', stacked && 'flex-col')}>
      <button type="button" className="ms ms-m" aria-pressed={mute} aria-label={`Mute ${name}`} title="Mute" onClick={onMute}>M</button>
      <button type="button" className="ms ms-s" aria-pressed={solo} aria-label={`Solo ${name}`} title="Solo. Shift-click for this channel only" onClick={(e) => onSolo(e.shiftKey)}>S</button>
    </div>
  );
}

export interface MenuItem {
  label: string;
  icon?: IconName | undefined;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Draw a line above this item. */
  split?: boolean;
}

/** A button that opens a list of commands. Flips and slides to stay on screen. */
export function Menu({ label, name, items, icon = 'more', children, className, align = 'right' }: { label: string; name?: string; items: readonly MenuItem[]; icon?: IconName; children?: ReactNode; className?: string; align?: 'left' | 'right' }): ReactNode {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    const b = button.current.getBoundingClientRect();
    const h = list.current.offsetHeight;
    const w = list.current.offsetWidth;
    const top = b.bottom + 4 + h > innerHeight - 8 ? Math.max(8, b.top - h - 4) : b.bottom + 4;
    const left = Math.max(8, Math.min(innerWidth - w - 8, align === 'right' ? b.right - w : b.left));
    setPlace({ top, left });
  }, [open, align]);
  // Only a visible element can take the focus, so this waits for the place above.
  useLayoutEffect(() => {
    if (open && place.visibility !== 'hidden') (list.current?.querySelector('button:not(:disabled)') as HTMLElement | null)?.focus({ preventScroll: true });
  }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event): void => {
      if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      removeEventListener('resize', close);
      setPlace({ visibility: 'hidden' });
    };
  }, [open]);
  const move = (by: number): void => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + by + all.length) % all.length]?.focus();
  };
  return (
    <>
      <button ref={button} type="button" className={className ?? 'icon-btn'} aria-label={name ?? (children ? undefined : label)} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {children ?? <Icon name={icon} />}
      </button>
      {open && (
        <div
          ref={list} role="menu" aria-label={label} className="pop scroll-y fixed z-50 max-h-[min(70vh,480px)] min-w-48 rounded-lg bg-raised p-1 shadow-[0_12px_40px_#000c]" style={place}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || e.key === 'Tab') {
              setOpen(false);
              button.current?.focus();
            } else if (e.key === 'ArrowDown') move(1);
            else if (e.key === 'ArrowUp') move(-1);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {items.map((i) => (
            <button key={i.label} type="button" role="menuitem" disabled={i.disabled} className={cx('flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-[#ffffff14] focus:bg-[#ffffff14] focus:outline-none', i.danger && 'text-alarm', i.split && 'mt-1 border-t border-edge')}
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                i.onSelect();
              }}>
              <span className="grid w-4 place-items-center text-fog">{i.icon && <Icon name={i.icon} />}</span>{i.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** A short list to choose from, for places too narrow for a native select. */
export function Pick<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; className?: string }): ReactNode {
  return (
    <Menu label={label} name={`${label}: ${options.find(([v]) => v === value)?.[1] ?? ''}`} align="left" className={cx('flex min-h-8 w-full items-center justify-between gap-0.5 rounded-md bg-well px-1.5 text-left text-[12px] font-semibold phone:px-2', className)} items={options.map(([v, name]) => ({ label: name, icon: v === value ? 'check' : undefined, onSelect: () => onChange(v) }))}>
      <span className="truncate">{options.find(([v]) => v === value)?.[1]}</span><span className="rotate-90 text-fog"><Icon name="chevron" size={10} /></span>
    </Menu>
  );
}

export function DialogBox({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-[#0a0b0cc4] phone:items-center phone:p-6" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        className={cx('sheet scroll-y max-h-[88dvh] w-full rounded-t-2xl bg-panel p-5 pb-[max(20px,env(safe-area-inset-bottom))] shadow-[0_24px_80px_#000] outline-none phone:rounded-2xl phone:pb-5', wide ? 'phone:max-w-3xl' : 'phone:max-w-lg')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
          if (e.key !== 'Tab') return;
          const all = [...(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, a[href], [tabindex="0"]') ?? [])];
          const first = all[0];
          const last = all[all.length - 1];
          if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id={id} className="text-xl font-bold tracking-tight">{title}</h2>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}

/** Type a name in place. Enter or leaving the field keeps it, Escape does not. */
export function NameField({ value, onChange, label, className }: { value: string; onChange: (v: string) => void; label: string; className?: string }): ReactNode {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      aria-label={label} className={cx('min-w-0 rounded-md bg-transparent px-1.5 py-0.5 hover:bg-[#ffffff10] focus:bg-well focus:outline-none', className)} value={text ?? value} maxLength={60}
      onChange={(e) => setText(e.target.value)} onFocus={(e) => e.currentTarget.select()}
      onBlur={() => {
        if (text !== null && text.trim()) onChange(text.trim());
        setText(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setText(null);
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
      }}
    />
  );
}
