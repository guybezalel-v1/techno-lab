/** Icons drawn for this app on a 16-unit grid. */
import type { ReactNode } from 'react';

const line = (d: string): ReactNode => <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />;
const solid = (d: string): ReactNode => <path d={d} fill="currentColor" />;

const SHAPES = {
  play: solid('M4.5 2.6c0-.8.9-1.3 1.6-.9l8 5.4c.6.4.6 1.3 0 1.7l-8 5.4c-.7.4-1.6 0-1.6-.8z'),
  stop: solid('M4 3.2h8a.8.8 0 0 1 .8.8v8a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8V4a.8.8 0 0 1 .8-.8z'),
  back: solid('M3 3h1.8v10H3zM13 3.6v8.8c0 .6-.7 1-1.2.6L6 8.6a.8.8 0 0 1 0-1.2L11.800 3c.5-.4 1.200 0 1.200.6z'),
  loop: line('M4.500 5.500h7a2.500 2.500 0 0 1 2.500 2.500M11.500 10.500h-7A2.500 2.500 0 0 1 2 8M9.500 3.300l2.200 2.200-2.200 2.200M6.500 12.700l-2.200-2.200 2.200-2.200'),
  undo: line('M5.500 3 2.500 6l3 3M2.800 6H10a3.500 3.500 0 0 1 0 7H7'),
  redo: line('m10.500 3 3 3-3 3M13.200 6H6a3.500 3.500 0 0 0 0 7h3'),
  down: line('M8 2.500v7.500M4.800 7 8 10.200 11.200 7M3 13.500h10'),
  more: solid('M3.300 6.700a1.300 1.300 0 1 1 0 2.600 1.300 1.300 0 0 1 0-2.600zm4.700 0a1.300 1.300 0 1 1 0 2.600 1.300 1.300 0 0 1 0-2.600zm4.700 0a1.300 1.300 0 1 1 0 2.600 1.300 1.300 0 0 1 0-2.600z'),
  chevron: line('m6 3.500 4.500 4.500L6 12.500'),
  left: line('M10 3.500 5.500 8l4.500 4.500'),
  close: line('m4 4 8 8M12 4l-8 8'),
  plus: line('M8 3v10M3 8h10'),
  minus: line('M3 8h10'),
  dice: <>{line('M3.500 3h9a.5.5 0 0 1 .5.5v9a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9a.5.5 0 0 1 .5-.5z')}{solid('M5.800 4.900a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM10.200 9.100a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM10.200 4.900a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM5.800 9.100a1 1 0 1 1 0 2 1 1 0 0 1 0-2z')}</>,
  copy: line('M6 5.500h6.500v7.500H6zM10 5.200V3H3.500v7.500H5.700'),
  paste: line('M5.500 3.500h-2v10h9v-10h-2M5.700 2.500h4.600v2.200H5.700z'),
  trash: line('M3 4.500h10M6 4.200V2.800h4v1.400M4.300 4.700l.6 8.500h6.200l.6-8.500'),
  gear: line('M8 5.700a2.300 2.300 0 1 0 0 4.600 2.300 2.300 0 0 0 0-4.600zM8 1.800v1.700M8 12.500v1.700M1.800 8h1.700M12.500 8h1.700M3.600 3.600l1.200 1.200M11.200 11.200l1.200 1.200M12.400 3.600l-1.200 1.200M4.800 11.200l-1.200 1.200'),
  help: line('M5.800 6.200A2.200 2.200 0 1 1 8.900 8.200c-.6.3-.9.700-.9 1.500M8 12.400v.1'),
  spark: line('M8 2.200 9.300 6.700 13.800 8l-4.500 1.300L8 13.800 6.700 9.300 2.200 8l4.500-1.300z'),
  steps: solid('M2 5h2.600v6H2zM5.200 5h2.600v6H5.200zM11.400 5H14v6h-2.600zM8.300 8.500h2.600V11H8.300z'),
  notes: solid('M2 3.500h5v2H2zM6 7h6v2H6zM9 10.500h5v2H9z'),
  song: solid('M2 3.500h4v3H2zM6.500 3.500H14v3H6.500zM2 9.500h7v3H2zM9.500 9.500H14v3H9.500z'),
  live: line('M2.500 2.500h4v4h-4zM9.500 2.500h4v4h-4zM2.500 9.500h4v4h-4zM9.500 9.500h4v4h-4z'),
  mix: line('M4 2.500v11M8 2.500v11M12 2.500v11M2.500 6h3M6.500 10h3M10.500 5h3'),
  sound: line('M1.800 8h1.700l1.500-4.500L8 12.500l2-7 1.300 2.500h2.900'),
  volume: line('M2.500 6.200v3.600h2.300L8 12.700V3.300L4.800 6.200zM10.500 6a2.800 2.800 0 0 1 0 4M12.300 4a5.500 5.500 0 0 1 0 8'),
  save: line('M3 3h8l2 2v8H3zM5.500 3v3.200h4.500V3M5.500 13V9.500h5V13'),
  folder: line('M2.500 4h4l1.300 1.500h5.700V12.500h-11z'),
  pencil: line('m3 13 .6-2.700L10.800 3l2.200 2.200L5.700 12.400z'),
  eraser: line('m6 12.500-3-3L9.500 3 13 6.500l-6 6zM6 12.500h7'),
  pointer: line('m4 2.800 8.500 4.500-3.700 1.200-1.500 3.800z'),
  wand: line('m3 13 7.500-7.500M11.800 2.200v2.600M10.500 3.500h2.600M13.200 7.200v1.600M5.500 2.800v1.600'),
  check: line('m3 8.500 3.200 3L13 4.500'),
  sidebar: line('M2.500 3h11v10h-11zM6 3v10'),
  bottom: line('M2.500 3h11v10h-11zM2.500 9.500h11'),
  right: line('M2.500 3h11v10h-11zM10 3v10'),
  upload: line('M8 10.200V2.800M4.800 6 8 2.800 11.200 6M3 13.500h10'),
  knob: line('M4 12.200a5.500 5.500 0 1 1 8 0M8 8 5.800 5.500'),
} as const;
export type IconName = keyof typeof SHAPES;

export const Icon = ({ name, size = 16 }: { name: IconName; size?: number }): ReactNode => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" style={{ flex: 'none' }}>{SHAPES[name]}</svg>
);
