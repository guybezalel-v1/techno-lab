/** The studio: transport on top, browser left, editors in the middle, sound right, mixer below. */
import { Component, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CHANNELS } from '../core/types.ts';
import { exportProject, importFiles, play, setTab, setView } from '../state/actions.ts';
import { set, useLab } from '../state/store.ts';
import type { Tab, View } from '../state/store.ts';
import { cx, IconButton, Segmented } from './controls.tsx';
import { useLayout } from './frame.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import { Dialogs } from './Dialogs.tsx';
import { Live } from './Live.tsx';
import { Displays, Mixer, MixPage } from './Mixer.tsx';
import { Notes } from './Notes.tsx';
import { Shelf } from './Shelf.tsx';
import { Song } from './Song.tsx';
import { Sound } from './Sound.tsx';
import { Steps } from './Steps.tsx';
import { TopBar } from './TopBar.tsx';

const VIEWS: readonly (readonly [View, string, IconName])[] = [['steps', 'Steps', 'steps'], ['notes', 'Notes', 'notes'], ['song', 'Song', 'song'], ['live', 'Live', 'live']];
const PAGES = { steps: Steps, notes: Notes, song: Song, live: Live, create: Shelf, mix: MixPage, sound: Sound } as const;

export function App(): ReactNode {
  const layout = useLayout();
  return (
    <DropZone>
      <div className="flex h-dvh flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        <TopBar />
        <AudioNotice />
        {layout === 'phone' ? <PhonePages /> : <Desk wide={layout === 'desktop'} />}
      </div>
      <Dialogs />
    </DropZone>
  );
}

function Desk({ wide }: { wide: boolean }): ReactNode {
  const view = useLab((s) => s.view);
  const left = useLab((s) => s.leftOpen);
  const right = useLab((s) => s.rightOpen);
  const bottom = useLab((s) => s.bottomOpen);
  const Page = PAGES[view];
  // On tablets the side panels lie over the editor, one at a time.
  const side = (which: 'left' | 'right') => (): void => {
    if (which === 'left') set((s) => ({ leftOpen: !s.leftOpen, ...(wide ? {} : { rightOpen: false }) }));
    else set((s) => ({ rightOpen: !s.rightOpen, ...(wide ? {} : { leftOpen: false }) }));
  };
  // There they start below the switches, so that the switch that opened one also closes it.
  const panel = (at: 'left' | 'right'): string => cx('unit min-h-0', wide ? 'w-[292px] flex-none' : `pop absolute top-[50px] bottom-0 z-20 w-[320px] shadow-[0_0_60px_#000] ${at === 'left' ? 'left-0' : 'right-0'}`);
  return (
    <main className="relative flex min-h-0 flex-1 flex-col gap-1.5 px-1.5 pb-[max(6px,env(safe-area-inset-bottom))]">
      <div className="relative flex min-h-0 flex-1 gap-1.5">
        {left && <aside className={panel('left')} aria-label="Browser"><Shelf /></aside>}
        <section className="@container unit flex min-w-0 flex-1 flex-col" aria-label="Editor">
          <div className="flex flex-none items-center justify-between gap-2 px-2 pt-2">
            <IconButton icon="sidebar" label={left ? 'Hide the browser' : 'Show the browser'} pressed={!wide && left} onClick={side('left')} />
            <Segmented label="Editor" value={view} onChange={setView} options={VIEWS.map(([v, name]) => [v, name] as const)} />
            <div className="flex">
              <IconButton icon="bottom" label={bottom ? 'Hide the mixer' : 'Show the mixer'} onClick={() => set({ bottomOpen: !bottom })} />
              <IconButton icon="right" label={right ? 'Hide the sound panel' : 'Show the sound panel'} pressed={!wide && right} onClick={side('right')} />
            </div>
          </div>
          <div className="min-h-0 flex-1"><Page /></div>
        </section>
        {right && <aside className={panel('right')} aria-label="Sound"><Sound /></aside>}
        {!wide && (left || right) && <button type="button" className="absolute inset-x-0 top-[50px] bottom-0 z-10 cursor-default rounded-[10px] bg-[#0b0c0e99]" aria-label="Close the panel" onClick={() => set({ leftOpen: false, rightOpen: false })} />}
      </div>
      {bottom && (
        <section className="flex h-[230px] flex-none gap-1.5" aria-label="Mixer">
          <div className="unit flex min-w-0 flex-1"><Mixer /></div>
          {wide && <Displays className="unit w-[min(28%,480px)] flex-none" />}
        </section>
      )}
    </main>
  );
}

const TABS: readonly (readonly [Tab, string, IconName])[] = [['create', 'Create', 'spark'], ...VIEWS.slice(0, 3), ['mix', 'Mix', 'mix'], ['sound', 'Sound', 'sound'], ['live', 'Live', 'live']];

function PhonePages(): ReactNode {
  const tab = useLab((s) => s.tab);
  const color = useLab((s) => CHANNELS[s.selected].color);
  const Page = PAGES[tab];
  return (
    <>
      <main className="min-h-0 flex-1 overflow-hidden rounded-t-xl bg-panel"><Page /></main>
      <nav className="grid flex-none grid-cols-7 bg-booth pb-[env(safe-area-inset-bottom)]" aria-label="Pages">
        {TABS.map(([t, name, icon]) => (
          <button key={t} type="button" aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)} className={cx('flex min-h-[54px] flex-col items-center justify-center gap-1 text-[11px] font-semibold', tab === t ? 'text-lamp' : 'text-[#8a939d]')}>
            <span style={tab === t && t === 'sound' ? { color } : undefined}><Icon name={icon} size={19} /></span>{name}
          </button>
        ))}
      </nav>
    </>
  );
}

/** What went wrong with audio, and the way back. */
function AudioNotice(): ReactNode {
  const audio = useLab((s) => s.audio);
  const text = useLab((s) => s.audioError);
  if (audio !== 'error') return null;
  return (
    <div role="alert" className="mx-3 mb-2 flex flex-wrap items-center gap-3 rounded-lg bg-[#4a1f1b] px-3 py-2 text-[#ffd9d4]">
      <span className="min-w-0 flex-1">Audio could not start. {text}</span>
      <button type="button" className="btn" onClick={() => void play()}>Try again</button>
    </div>
  );
}

/** Drop project files, sounds, patterns or audio anywhere. */
function DropZone({ children }: { children: ReactNode }): ReactNode {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent): void => {
      if (files(e) && ++depth === 1) setOver(true);
    };
    const leave = (e: DragEvent): void => {
      if (files(e) && --depth <= 0) {
        depth = 0;
        setOver(false);
      }
    };
    const hover = (e: DragEvent): void => {
      if (files(e)) e.preventDefault();
    };
    const drop = (e: DragEvent): void => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      void importFiles([...(e.dataTransfer?.files ?? [])]);
    };
    addEventListener('dragenter', enter);
    addEventListener('dragleave', leave);
    addEventListener('dragover', hover);
    addEventListener('drop', drop);
    return () => {
      removeEventListener('dragenter', enter);
      removeEventListener('dragleave', leave);
      removeEventListener('dragover', hover);
      removeEventListener('drop', drop);
    };
  }, []);
  return (
    <>
      {children}
      {over && <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-[#0f1113d9] text-2xl font-bold tracking-tight">Drop to import a project, sounds or audio</div>}
    </>
  );
}

/** Keeps the track safe if the interface ever breaks. */
export class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }
  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="grid h-dvh place-items-center p-6">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">The interface stopped working</h1>
          <p className="mt-2 text-mist">Your track is still in memory. Save it to a file first, then reload the page.</p>
          <p className="mt-2 wrap-break-word text-fog">{error.message}</p>
          <div className="mt-4 flex gap-2"><button type="button" className="btn btn-main" onClick={() => void exportProject()}>Save project file</button><button type="button" className="btn" onClick={() => this.setState({ error: null })}>Continue</button></div>
        </div>
      </div>
    );
  }
}
