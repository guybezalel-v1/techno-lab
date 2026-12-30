/** One animation loop shared by every moving part, and the screen-size switch. */
import { useEffect, useRef, useSyncExternalStore } from 'react';

const jobs = new Set<(now: number) => void>();
let running = 0;
function tick(now: number): void {
  for (const job of jobs) job(now);
  running = jobs.size ? requestAnimationFrame(tick) : 0;
}
/** Run something on every frame while the component is mounted. */
export function useFrame(fn: (now: number) => void, active = true): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    const job = (now: number): void => latest.current(now);
    jobs.add(job);
    if (!running) running = requestAnimationFrame(tick);
    return () => {
      jobs.delete(job);
    };
  }, [active]);
}

export type Layout = 'phone' | 'tablet' | 'desktop';
const phone = matchMedia('(max-width: 759px)');
const small = matchMedia('(max-width: 1179px)');
const subscribe = (fn: () => void): (() => void) => {
  phone.addEventListener('change', fn);
  small.addEventListener('change', fn);
  return () => {
    phone.removeEventListener('change', fn);
    small.removeEventListener('change', fn);
  };
};
const read = (): Layout => (phone.matches ? 'phone' : small.matches ? 'tablet' : 'desktop');
export const useLayout = (): Layout => useSyncExternalStore(subscribe, read, read);

/** Match a canvas to its element and the screen's pixel density. Returns null while it has no size. */
export function fitCanvas(canvas: HTMLCanvasElement | null): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  if (!canvas) return null;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

export const alpha = (hex: string, a: number): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};
