/** The left panel: compose, ask for changes, and browse sounds, patterns, samples and tracks. */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CHANNEL_IDS, CHANNELS, GENRE_IDS, isDrum } from '../core/types.ts';
import type { ChannelId, ChordMood, GenreId, MusicSpec, ScaleId } from '../core/types.ts';
import { CHORD_MOODS, SCALE_IDS } from '../core/types.ts';
import { GENRES } from '../core/genres.ts';
import { DEMOS } from '../core/demos.ts';
import { EXAMPLES } from '../core/commands.ts';
import { PRESETS } from '../core/presets.ts';
import { newSeed } from '../core/rng.ts';
import { SAMPLE_KIT } from '../core/sample-kit.ts';
import { keyName, NOTE_NAMES, SCALES } from '../core/theory.ts';
import { PART_STYLES, specFor } from '../core/generate.ts';
import {
  assignSample, blankTrack, composeFromPrompt, composeTrack, deletePreset, deleteSample, deleteShelfPattern, deleteTrack, duplicateTrack, exportPatterns, exportPresets, exportProject, importFiles, loadPreset, openDemoTrack, openSaved,
  patternOf, previewSample, select, setTab, shelvePattern, useShelfPattern,
} from '../state/actions.ts';
import { request, stopThinking, useModel } from '../state/assistant.ts';
import { set, useLab } from '../state/store.ts';
import type { Shelf as ShelfName } from '../state/store.ts';
import { cx, IconButton, Menu, Segmented, Slider } from './controls.tsx';
import { useLayout } from './frame.ts';
import { Icon } from './icons.tsx';

const TABS: readonly (readonly [ShelfName, string])[] = [['create', 'Create'], ['sounds', 'Sounds'], ['patterns', 'Patterns'], ['samples', 'Samples'], ['tracks', 'Tracks']];

export function Shelf(): ReactNode {
  const shelf = useLab((s) => s.shelf);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-x no-bar flex-none p-2 pb-1"><Segmented label="Browser" value={shelf} options={TABS} onChange={(s) => set({ shelf: s })} className="flex w-full [&>button]:flex-1 [&>button]:!px-0.5 phone:text-[12px]" /></div>
      <div className="scroll-y min-h-0 flex-1 p-3 pt-2">
        {shelf === 'create' && <Create />}
        {shelf === 'sounds' && <Sounds />}
        {shelf === 'patterns' && <Patterns />}
        {shelf === 'samples' && <Samples />}
        {shelf === 'tracks' && <Tracks />}
      </div>
    </div>
  );
}

// -------------------------------------------------------------------- create

type Dials = Pick<MusicSpec, 'energy' | 'darkness' | 'atmosphere' | 'complexity' | 'randomness' | 'polyrhythm'>;
const DIALS: readonly (readonly [keyof Dials, string])[] = [['energy', 'Energy'], ['darkness', 'Darkness'], ['atmosphere', 'Atmosphere'], ['complexity', 'Complexity'], ['randomness', 'Surprise'], ['polyrhythm', 'Polyrhythm']];

interface Plan {
  text: string;
  genre: GenreId | null;
  minutes: number;
  dials: Partial<Dials>;
  key: number | null;
  scale: ScaleId | null;
  breakdown: MusicSpec['breakdown'] | null;
  chords: ChordMood | null;
  bass: string;
  melody: string;
  seed: string;
}

const CHORDS: Record<ChordMood, string> = { drone: 'One chord', dark: 'Dark chords', tense: 'Tense chords', melodic: 'Melodic chords', hopeful: 'Hopeful chords', house: 'House chords' };
/** The low end and the leading voice, as wishes about channels. */
const BASS: readonly (readonly [string, MusicSpec['channels']])[] = [
  ...PART_STYLES.bass.map(([name, tag]) => [`${name} bass`, { bass: { on: true, tags: [tag] } }] as const),
  ['Rumble only', { rumble: { on: true, tags: [] }, bass: { on: false, tags: [] } }], ['Sub only', { sub: { on: true, tags: [] }, bass: { on: false, tags: [] }, rumble: { on: false, tags: [] } }],
];
const MELODY: readonly (readonly [string, MusicSpec['channels']])[] = [
  ...PART_STYLES.lead.map(([name, tag]) => [name, { lead: { on: true, tags: [tag] } }] as const),
  ['Acid line', { acid: { on: true, tags: [] } }], ['Arpeggio', { arp: { on: true, tags: [] } }],
  ['No melody', { lead: { on: false, tags: [] }, acid: { on: false, tags: [] }, arp: { on: false, tags: [] } }],
];

function Create(): ReactNode {
  const [mode, setMode] = useState<'new' | 'change'>('new');
  return (
    <div className="flex flex-col gap-4">
      <Segmented label="What to do" value={mode} onChange={setMode} options={[['new', 'New track'], ['change', 'Change this track']]} className="flex w-full [&>button]:flex-1" />
      {mode === 'new' ? <NewTrack /> : <Assistant />}
    </div>
  );
}

/** What was typed and understood, kept while other pages are open. */
let kept: Plan | null = null;
let keptHeard: string[] = [];

function NewTrack(): ReactNode {
  const prompt = useLab((s) => s.project.prompt);
  const layout = useLayout();
  const [plan, setPlanState] = useState<Plan>(() => kept ?? { text: prompt, genre: null, minutes: 6, dials: {}, key: null, scale: null, breakdown: null, chords: null, bass: '', melody: '', seed: '' });
  const [heard, setHeardState] = useState<string[]>(keptHeard);
  const setHeard = (h: string[]): void => setHeardState((keptHeard = h));
  const [more, setMore] = useState(false);
  const setPlan = (p: Partial<Plan>): void => setPlanState((old) => (kept = { ...old, ...p }));
  const shown = useMemo(() => specFor(plan.genre ?? 'dark', 1), [plan.genre]);

  const go = (): void => {
    const seed = plan.seed.trim() ? Math.abs(Math.round(Number(plan.seed))) || newSeed() : newSeed();
    const wish: Partial<MusicSpec> = {
      ...plan.dials, minutes: plan.minutes, ...(plan.key !== null ? { root: plan.key } : {}), ...(plan.scale ? { scale: plan.scale } : {}), ...(plan.breakdown ? { breakdown: plan.breakdown } : {}),
      ...(plan.chords ? { chords: plan.chords } : {}), channels: { ...BASS.find(([n]) => n === plan.bass)?.[1], ...MELODY.find(([n]) => n === plan.melody)?.[1] },
    };
    if (plan.text.trim()) setHeard(composeFromPrompt(plan.text, { ...wish, ...(plan.genre ? { genre: plan.genre } : {}) }, seed));
    else {
      const p = composeTrack(specFor(plan.genre ?? 'dark', seed, wish));
      setHeard([GENRES[p.genre].name, `${p.bpm} BPM`, keyName(p.root, p.scale)]);
    }
  };
  const seedNow = useLab((s) => s.project.seed);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor="prompt" className="mb-1.5 block font-semibold">Describe your track</label>
        <textarea id="prompt" className="field" rows={4} value={plan.text} placeholder="Dark techno at 132 BPM with a rolling rumble and a long breakdown" onChange={(e) => setPlan({ text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go();
          }} />
      </div>
      <div>
        <div className="mb-1.5 flex items-baseline justify-between"><span className="font-semibold">Style</span><span className="text-[12px] text-fog">{plan.genre ? `${GENRES[plan.genre].bpm[0]} to ${GENRES[plan.genre].bpm[1]} BPM` : plan.text.trim() ? 'From your words' : 'Dark techno'}</span></div>
        <div className="grid grid-cols-2 gap-1.5">
          {GENRE_IDS.map((g) => (
            <button key={g} type="button" className="btn !justify-start !px-2.5 text-left" aria-pressed={plan.genre === g} title={GENRES[g].blurb} onClick={() => setPlan({ genre: plan.genre === g ? null : g })}>{GENRES[g].name.replace(/ techno$/, '')}</button>
          ))}
        </div>
      </div>
      <Slider label="Length" value={plan.minutes} min={1} max={15} step={0.5} text={`${plan.minutes} min`} onChange={(v) => setPlan({ minutes: v })} />
      <details className="fold rounded-lg bg-[#ffffff08]" open={more}>
        <summary onClick={(e) => {
          e.preventDefault();
          setMore(!more);
        }}>Mood, parts, key and structure<Icon name="chevron" size={12} /></summary>
        <div className="flex flex-col gap-2.5 px-3 pb-3">
          {DIALS.map(([id, name]) => <Slider key={id} label={name} value={plan.dials[id] ?? shown[id]} text={plan.dials[id] === undefined ? 'Auto' : `${Math.round((plan.dials[id] as number) * 100)}%`} onChange={(v) => setPlan({ dials: { ...plan.dials, [id]: v } })} />)}
          <div className="grid grid-cols-2 gap-2">
            <select className="field" aria-label="Key" value={plan.key ?? ''} onChange={(e) => setPlan({ key: e.target.value === '' ? null : Number(e.target.value) })}><option value="">Any key</option>{NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}</select>
            <select className="field" aria-label="Scale" value={plan.scale ?? ''} onChange={(e) => setPlan({ scale: (e.target.value || null) as ScaleId | null })}><option value="">Any scale</option>{SCALE_IDS.map((s) => <option key={s} value={s}>{SCALES[s].name}</option>)}</select>
            <select className="field" aria-label="Breakdown" value={plan.breakdown ?? ''} onChange={(e) => setPlan({ breakdown: (e.target.value || null) as Plan['breakdown'] })}><option value="">Any breakdown</option><option value="none">No breakdown</option><option value="short">Short breakdown</option><option value="normal">Normal breakdown</option><option value="dramatic">Dramatic breakdown</option></select>
            <select className="field" aria-label="Chords" value={plan.chords ?? ''} onChange={(e) => setPlan({ chords: (e.target.value || null) as ChordMood | null })}><option value="">Any chords</option>{CHORD_MOODS.map((c) => <option key={c} value={c}>{CHORDS[c]}</option>)}</select>
            <select className="field" aria-label="Bass" value={plan.bass} onChange={(e) => setPlan({ bass: e.target.value })}><option value="">Any bass</option>{BASS.map(([n]) => <option key={n}>{n}</option>)}</select>
            <select className="field" aria-label="Melody" value={plan.melody} onChange={(e) => setPlan({ melody: e.target.value })}><option value="">Any melody</option>{MELODY.map(([n]) => <option key={n}>{n}</option>)}</select>
            <input className="field num" aria-label="Seed" title="The same seed and settings always give the same track" inputMode="numeric" placeholder="Seed: random" value={plan.seed} onChange={(e) => setPlan({ seed: e.target.value.replace(/\D/g, '').slice(0, 9) })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-bare !px-2" onClick={() => setPlan({ seed: String(seedNow) })}>Use this track’s seed ({seedNow})</button>
            {Object.keys(plan.dials).length > 0 && <button type="button" className="btn btn-bare !px-2" onClick={() => setPlan({ dials: {} })}>Reset the sliders</button>}
          </div>
        </div>
      </details>
      {heard.length > 0 && (
        <div aria-live="polite">
          <p className="mb-1.5 text-fog">Heard as</p>
          <ul className="flex flex-wrap gap-1.5">{heard.map((h) => <li key={h} className="rounded-md bg-raised px-2 py-1 text-[12px] font-semibold">{h}</li>)}</ul>
        </div>
      )}
      <div className="sticky -bottom-3 z-10 -mx-3 -mb-3 bg-gradient-to-t from-panel from-75% to-transparent px-3 pt-4 pb-3">
        <button type="button" className="btn btn-main !min-h-11 w-full text-[15px]" onClick={() => {
          go();
          if (layout === 'phone') setTab('song');
        }}><Icon name="spark" />Create track</button>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- assistant

function Assistant(): ReactNode {
  const log = useLab((s) => s.log);
  const thinking = useLab((s) => s.thinking);
  const model = useModel((s) => s);
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // No return value: newer browsers answer with a promise, which React would take for a clean-up function.
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [log.length, thinking]);
  const send = (q: string): void => {
    setText('');
    void request(q);
  };
  const source = { builtin: 'Built-in rules', ollama: `Ollama, ${model.model || 'no model chosen'}`, openai: model.model || 'Local server', claude: 'Claude' }[model.provider];
  return (
    <div className="flex flex-col gap-3">
      <form className="flex flex-col gap-2" onSubmit={(e) => {
        e.preventDefault();
        send(text);
      }}>
        <label htmlFor="ask" className="font-semibold">Ask for a change</label>
        <div className="flex gap-1.5">
          <input id="ask" className="field" value={text} placeholder="Make the bassline darker" onChange={(e) => setText(e.target.value)} autoComplete="off" enterKeyHint="send" />
          {thinking ? <button type="button" className="btn" onClick={stopThinking}>Stop</button> : <button type="submit" className="btn btn-main" disabled={!text.trim()}>Go</button>}
        </div>
      </form>
      <div className="flex items-center justify-between text-[12px] text-fog"><span>Answers: {source}</span><button type="button" className="underline decoration-edge underline-offset-2 hover:text-lamp" onClick={() => set({ dialog: 'settings' })}>Change</button></div>
      {log.length > 0 && (
        <div className="scroll-y flex max-h-[300px] flex-col gap-2 rounded-lg bg-well p-2.5" aria-live="polite">
          {log.map((m) => (
            <div key={m.id} className={cx('max-w-[94%]', m.who === 'you' ? 'self-end rounded-lg bg-raised px-2.5 py-1.5' : '')}>
              <p className="wrap-break-word">{m.text}</p>
              {m.changes && m.changes.length > 0 && <ul className="mt-1 flex flex-col gap-0.5 text-[12px] text-mist">{m.changes.map((c, i) => <li key={i} className="flex gap-1.5"><span className="mt-[3px] text-fog"><Icon name="check" size={10} /></span>{c}</li>)}</ul>}
            </div>
          ))}
          {thinking && <p className="text-fog">Thinking...</p>}
          <div ref={end} />
        </div>
      )}
      <div>
        <p className="mb-1.5 text-fog">Try one</p>
        <div className="flex flex-wrap gap-1.5">{EXAMPLES.map((e) => <button key={e} type="button" className="rounded-md bg-raised px-2 py-1.5 text-left text-[12px] hover:bg-[#353a41]" disabled={thinking} onClick={() => send(e)}>{e}</button>)}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ browsers

const Search = ({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }): ReactNode => (
  <input type="search" className="field" value={value} placeholder={label} aria-label={label} onChange={(e) => onChange(e.target.value)} />
);
const Item = ({ on = false, onClick, title, note, color, children }: { on?: boolean; onClick: () => void; title: string; note?: string; color?: string; children?: ReactNode }): ReactNode => (
  <li className={cx('group flex items-center rounded-md', on ? 'bg-raised' : 'hover:bg-[#ffffff0d]')}>
    <button type="button" className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 px-2 py-1 text-left" onClick={onClick} aria-current={on || undefined}>
      {color && <span className="h-5 w-[4px] flex-none rounded-full" style={{ background: color }} />}
      <span className="min-w-0"><span className="block truncate font-semibold">{title}</span>{note && <span className="block truncate text-[12px] text-fog">{note}</span>}</span>
    </button>
    {children}
  </li>
);
const Files = ({ label, accept, children }: { label: string; accept: string; children?: ReactNode }): ReactNode => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="btn" onClick={() => input.current?.click()}><Icon name="upload" />{children ?? label}</button>
      <input ref={input} type="file" multiple hidden accept={accept} aria-label={label} onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = '';
        void importFiles(files);
      }} />
    </>
  );
};

function Sounds(): ReactNode {
  const ch = useLab((s) => s.selected);
  const now = useLab((s) => s.project.channels[ch].preset);
  const saved = useLab((s) => s.presets);
  const [q, setQ] = useState('');
  const match = (name: string, tags = ''): boolean => `${name} ${tags}`.toLowerCase().includes(q.toLowerCase().trim());
  const own = saved.filter((p) => p.ch === ch && match(p.name));
  return (
    <div className="flex flex-col gap-3">
      <ChannelPicker />
      <Search value={q} onChange={setQ} label="Search sounds" />
      <ul className="flex flex-col gap-0.5">
        {own.map((p) => <Item key={p.id} on={p.name === now} color={CHANNELS[ch].color} title={p.name} note="Yours" onClick={() => loadPreset(ch, p)}><IconButton icon="trash" label={`Delete ${p.name}`} onClick={() => void deletePreset(p.id)} /></Item>)}
        {PRESETS[ch].filter((p) => match(p.name, p.tags.join(' '))).map((p) => <Item key={p.name} on={p.name === now} color={CHANNELS[ch].color} title={p.name} note={p.tags.slice(0, 3).join(', ')} onClick={() => loadPreset(ch, p)} />)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Files label="Import sounds" accept=".json" />
        {saved.length > 0 && <button type="button" className="btn" onClick={() => void exportPresets()}><Icon name="down" />Export mine</button>}
      </div>
    </div>
  );
}

const ChannelPicker = (): ReactNode => {
  const ch = useLab((s) => s.selected);
  return (
    <select className="field font-semibold" aria-label="Channel" value={ch} style={{ boxShadow: `inset 4px 0 0 ${CHANNELS[ch].color}` }} onChange={(e) => select(e.target.value as ChannelId)}>
      {CHANNEL_IDS.map((c) => <option key={c} value={c}>{CHANNELS[c].name}</option>)}
    </select>
  );
};

function Patterns(): ReactNode {
  const shelf = useLab((s) => s.patternShelf);
  const ch = useLab((s) => s.selected);
  const project = useLab((s) => s.project);
  const [q, setQ] = useState('');
  const list = shelf.filter((p) => `${p.name} ${CHANNELS[p.pattern.ch].name}`.toLowerCase().includes(q.toLowerCase().trim())).sort((a, b) => Number(b.pattern.ch === ch) - Number(a.pattern.ch === ch) || b.savedAt - a.savedAt);
  const current = patternOf(project, ch);
  return (
    <div className="flex flex-col gap-3">
      <button type="button" className="btn" onClick={() => void shelvePattern(current.id, `${CHANNELS[ch].short} ${current.name}`)}><Icon name="save" />Add {CHANNELS[ch].name.toLowerCase()} “{current.name}”</button>
      {shelf.length > 0 && <Search value={q} onChange={setQ} label="Search patterns" />}
      {shelf.length ? (
        <ul className="flex flex-col gap-0.5">
          {list.map((p) => <Item key={p.id} color={CHANNELS[p.pattern.ch].color} title={p.name} note={`${CHANNELS[p.pattern.ch].name}, ${p.pattern.len} steps`} onClick={() => useShelfPattern(p)}><IconButton icon="trash" label={`Delete ${p.name}`} onClick={() => void deleteShelfPattern(p.id)} /></Item>)}
        </ul>
      ) : <p className="text-fog">Patterns you add here can be used in any track. Melodies move to the new track’s key.</p>}
      <div className="flex flex-wrap gap-2">
        <Files label="Import patterns" accept=".json" />
        {shelf.length > 0 && <button type="button" className="btn" onClick={() => void exportPatterns()}><Icon name="down" />Export</button>}
      </div>
    </div>
  );
}

function Samples(): ReactNode {
  const samples = useLab((s) => s.samples);
  const selected = useLab((s) => s.selected);
  const used = useLab((s) => s.project.channels[s.selected].sample);
  const [q, setQ] = useState('');
  const hit = (n: string): boolean => n.toLowerCase().includes(q.toLowerCase().trim());
  const row = (id: string, name: string, note: string, own: boolean): ReactNode => (
    <Item key={id} on={used === id} title={name} note={note} onClick={() => void previewSample(id)}>
      <button type="button" className="btn !min-h-8 !px-2 text-[12px]" onClick={() => assignSample(selected, used === id ? null : id)}>{used === id ? 'Remove' : 'Use'}</button>
      {own && <IconButton icon="trash" label={`Delete ${name}`} onClick={() => void deleteSample(id)} />}
    </Item>
  );
  return (
    <div className="flex flex-col gap-3">
      <div><p className="mb-1.5 text-fog">Tap a sample to hear it. Use puts it on</p><ChannelPicker /></div>
      {!isDrum(selected) && <p className="text-[12px] text-fog">On a melodic channel the sample follows the notes, with middle C as recorded.</p>}
      <Search value={q} onChange={setQ} label="Search samples" />
      <ul className="flex flex-col gap-0.5">
        {samples.filter((s) => hit(s.name)).map((s) => row(s.id, s.name, `Yours, ${(s.L.length / s.sr).toFixed(1)} s`, true))}
        {SAMPLE_KIT.filter((s) => hit(`${s.name} ${s.tags}`)).map((s) => row(s.id, s.name, s.tags.split(' ').slice(0, 2).join(', '), false))}
      </ul>
      <Files label="Add audio files" accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aif,.aiff" />
      <p className="text-[12px] text-fog">You can also drop audio files anywhere. They stay in this browser and travel inside exported project files.</p>
    </div>
  );
}

function Tracks(): ReactNode {
  const tracks = useLab((s) => s.tracks);
  const project = useLab((s) => s.project);
  const layout = useLayout();
  const open = (fn: () => void) => (): void => {
    fn();
    if (layout === 'phone') setTab('steps');
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="btn" onClick={open(blankTrack)}><Icon name="plus" />Empty track</button>
        <Files label="Open file" accept=".json,application/json" />
        <button type="button" className="btn" onClick={duplicateTrack}><Icon name="copy" />Duplicate</button>
        <button type="button" className="btn" onClick={() => void exportProject()}><Icon name="save" />Save file</button>
      </div>
      <div>
        <h3 className="mb-1 font-semibold">In this browser</h3>
        {tracks.length ? (
          <ul className="flex flex-col gap-0.5">
            {tracks.map((t) => (
              <Item key={t.id} on={t.id === project.id} title={t.name} note={`${GENRES[t.genre as GenreId]?.name ?? ''}, ${t.bpm} BPM`} onClick={open(() => void openSaved(t.id))}>
                <Menu label={`Options for ${t.name}`} items={[{ label: 'Delete from this browser', icon: 'trash', danger: true, onSelect: () => void deleteTrack(t.id) }]} />
              </Item>
            ))}
          </ul>
        ) : <p className="text-fog">Tracks you make or change are saved here by themselves.</p>}
      </div>
      <div>
        <h3 className="mb-1 font-semibold">Demos</h3>
        <ul className="flex flex-col gap-0.5">{DEMOS.map((d) => <Item key={d.id} on={project.name === d.name && project.prompt === d.prompt} title={d.name} note={d.prompt} onClick={open(() => openDemoTrack(d))} />)}</ul>
      </div>
    </div>
  );
}
