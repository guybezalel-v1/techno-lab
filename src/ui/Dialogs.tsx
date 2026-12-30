/** Export, settings, help, progress and messages. */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { CHANNEL_IDS } from '../core/types.ts';
import { songSeconds, stepSeconds } from '../core/timing.ts';
import type { BitDepth } from '../core/wav.ts';
import { exportAudio, exportMidi, exportProject, host, setEco } from '../state/actions.ts';
import { undo } from '../state/edit.ts';
import { dismiss, set, useLab } from '../state/store.ts';
import { saveModelSettings, useModel } from '../state/assistant.ts';
import { DEFAULTS, listModels } from '../ai/providers.ts';
import type { ProviderId } from '../ai/providers.ts';
import { hosted, willZip } from '../data/files.ts';
import { connectMidi, describeTarget, startLearning, stopLearning, unmap, useMidi } from '../midi/controllers.ts';
import { DialogBox, IconButton, Segmented } from './controls.tsx';
import { Icon } from './icons.tsx';

const close = (): void => set({ dialog: null });

export function Dialogs(): ReactNode {
  const dialog = useLab((s) => s.dialog);
  return (
    <>
      {dialog === 'export' && <ExportBox />}
      {dialog === 'settings' && <SettingsBox />}
      {dialog === 'help' && <HelpBox />}
      <Job />
      <Toasts />
    </>
  );
}

// -------------------------------------------------------------------- export

const Row = ({ label, children }: { label: string; children: ReactNode }): ReactNode => (
  <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1"><span className="text-mist">{label}</span>{children}</div>
);
const size = (bytes: number): string => (bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

function ExportBox(): ReactNode {
  const project = useLab((s) => s.project);
  const [what, setWhat] = useState<'song' | 'loop'>(project.sections.length ? 'song' : 'loop');
  const [bits, setBits] = useState<BitDepth>(24);
  const [rate, setRate] = useState(44100);
  const [repeats, setRepeats] = useState(2);
  // The loop is as long as the longest selected pattern.
  const loop = Math.max(16, ...CHANNEL_IDS.map((c) => project.patterns[project.channels[c].sel]?.len ?? 16)) * repeats;
  const seconds = what === 'song' ? songSeconds(project) : loop * stepSeconds(project.bpm);
  const bytes = (seconds + 4) * rate * 2 * (bits / 8);
  const audible = CHANNEL_IDS.filter((c) => !project.channels[c].mute).length;
  const options = { sampleRate: rate, bits, tail: what === 'song' ? 4 : 2, ...(what === 'loop' ? { loopSteps: loop } : {}) };
  const go = (fn: () => void) => (): void => {
    close();
    fn();
  };
  return (
    <DialogBox title="Export" onClose={close}>
      <h3 className="mb-1 font-bold">Audio</h3>
      <Row label="Part"><Segmented label="Part to export" value={what} onChange={setWhat} options={[['song', 'Whole song'], ['loop', 'Loop']]} /></Row>
      {what === 'loop' && <Row label="Repeats"><Segmented label="Repeats" value={repeats} onChange={setRepeats} options={[[1, '1'], [2, '2'], [4, '4'], [8, '8']]} /></Row>}
      <Row label="Bit depth"><Segmented label="Bit depth" value={bits} onChange={setBits} options={[[16, '16'], [24, '24'], [32, '32 float']]} /></Row>
      <Row label="Sample rate"><Segmented label="Sample rate" value={rate} onChange={setRate} options={[[44100, '44.1 kHz'], [48000, '48 kHz']]} /></Row>
      <div className="mt-3 grid gap-2 phone:grid-cols-2">
        <button type="button" className="btn btn-main !h-auto !min-h-12 flex-col !gap-0" onClick={go(() => void exportAudio({ ...options, mix: true, stems: false }, 'the mix'))}>Export WAV<span className="num text-[12px] font-medium opacity-65">{Math.floor(seconds / 60)}:{String(Math.round(seconds % 60)).padStart(2, '0')}, about {size(bytes)}</span></button>
        <button type="button" className="btn !h-auto !min-h-12 flex-col !gap-0" onClick={go(() => void exportAudio({ ...options, mix: false, stems: true }, 'the stems'))}>Export stems<span className="num text-[12px] font-medium text-fog">One WAV per channel, up to {size(bytes * (audible + 2))}</span></button>
      </div>
      <p className="mt-2 text-[12px] text-fog">Stems include reverb and delay as two extra files, and leave out the master effects.</p>
      <h3 className="mt-5 mb-2 font-bold">Notes and project</h3>
      <div className="grid gap-2 phone:grid-cols-2">
        <button type="button" className="btn" onClick={go(() => void exportMidi())}>Export MIDI</button>
        <button type="button" className="btn" onClick={go(() => void exportProject())}>Export project file</button>
      </div>
      {willZip('x.wav') && <p className="mt-3 rounded-lg bg-well px-3 py-2 text-[12px] text-mist">Here, WAV and MIDI files arrive inside a ZIP, because this viewer only passes on certain file types.</p>}
    </DialogBox>
  );
}

// ------------------------------------------------------------------ settings

function SettingsBox(): ReactNode {
  return (
    <DialogBox title="Settings" onClose={close}>
      <div className="flex flex-col gap-6">
        <ModelSection />
        <MidiSection />
        <AudioSection />
        <section>
          <h3 className="mb-1 font-bold">About</h3>
          <p className="text-mist">Techno Lab is free software under the MIT licence. Every sound is synthesised by its own engine, and the sample kit is made by code, so nothing here needs clearing. It uses React (MIT) and the typeface DM Sans (SIL Open Font Licence). Your tracks stay in this browser.</p>
        </section>
      </div>
    </DialogBox>
  );
}

function ModelSection(): ReactNode {
  const s = useModel((x) => x);
  const [models, setModels] = useState<string[]>([]);
  const [state, setState] = useState<{ busy: boolean; text: string; bad: boolean }>({ busy: false, text: '', bad: false });
  const local = s.provider === 'ollama' || s.provider === 'openai';
  const info = local ? DEFAULTS[s.provider as 'ollama' | 'openai'] : null;
  const choose = (provider: ProviderId): void => {
    setModels([]);
    setState({ busy: false, text: '', bad: false });
    saveModelSettings({ provider, url: provider === 'ollama' || provider === 'openai' ? DEFAULTS[provider].url : '', model: '' });
  };
  const connect = async (): Promise<void> => {
    setState({ busy: true, text: 'Connecting', bad: false });
    const stopper = new AbortController();
    const timer = setTimeout(() => stopper.abort(), 6000);
    try {
      const list = await listModels(s, stopper.signal);
      setModels(list);
      if (list.length && !list.includes(s.model)) saveModelSettings({ model: list[0] as string });
      setState({ busy: false, text: list.length ? `Connected. ${list.length} model${list.length === 1 ? '' : 's'} found.` : 'Connected, but no models are installed.', bad: !list.length });
    } catch (e) {
      setState({ busy: false, text: (e as Error).name === 'AbortError' ? 'The server took too long to answer.' : (e as Error).message, bad: true });
    } finally {
      clearTimeout(timer);
    }
  };
  return (
    <section>
      <h3 className="mb-1 font-bold">Assistant</h3>
      <p className="mb-2 text-mist">The built-in rules need no model and no connection. A language model understands freer wording; its answers are checked against a fixed schema before they touch your track.</p>
      <select className="field" aria-label="Who answers requests" value={s.provider} onChange={(e) => choose(e.target.value as ProviderId)}>
        <option value="builtin">Built-in rules</option>
        {s.claude && <option value="claude">Claude, on your own plan</option>}
        <option value="ollama">Ollama on this computer</option>
        <option value="openai">Other local server (OpenAI-compatible)</option>
      </select>
      {info && hosted() && <p className="mt-2 rounded-lg bg-well px-3 py-2 text-mist">This page is not allowed to reach programs on your computer. To use {info.name}, run Techno Lab from its source or from your own site.</p>}
      {info && (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex gap-2"><input className="field" aria-label="Server address" value={s.url} onChange={(e) => saveModelSettings({ url: e.target.value })} /><button type="button" className="btn" disabled={state.busy} onClick={() => void connect()}>{state.busy ? 'Connecting' : 'Connect'}</button></div>
          {models.length > 0 ? (
            <select className="field" aria-label="Model" value={s.model} onChange={(e) => saveModelSettings({ model: e.target.value })}>{models.map((m) => <option key={m}>{m}</option>)}</select>
          ) : <input className="field" aria-label="Model name" placeholder="Model name, for example llama3.1" value={s.model} onChange={(e) => saveModelSettings({ model: e.target.value })} />}
          {state.text ? <p role="status" className={state.bad ? 'text-alarm' : 'text-mist'}>{state.text}</p> : <p className="text-fog">{info.hint}</p>}
        </div>
      )}
      {s.provider === 'claude' && <p className="mt-2 text-fog">Requests you type are sent to Claude with a short description of the track, and count towards your own usage.</p>}
    </section>
  );
}

function MidiSection(): ReactNode {
  const midi = useMidi((s) => s);
  const maps = Object.entries(midi.map);
  return (
    <section>
      <h3 className="mb-1 font-bold">MIDI controllers</h3>
      {midi.status === 'unsupported' && <p className="text-mist">This browser has no MIDI support. Chrome, Edge, Opera and Firefox do.</p>}
      {midi.status === 'blocked' && <p className="text-mist">This viewer does not let pages use MIDI devices. Run Techno Lab from its source or from your own site to use one.</p>}
      {midi.status === 'off' && <button type="button" className="btn" onClick={() => void connectMidi()}><Icon name="knob" />Connect</button>}
      {midi.status === 'on' && (
        <div className="flex flex-col gap-2">
          <p className="text-mist">{midi.devices.length ? `Listening to ${midi.devices.join(', ')}.` : 'No device found. Plug one in and it will appear here.'} {midi.last && <span className="num text-fog">Last: {midi.last}</span>}</p>
          <Row label="Keys"><Segmented label="What keys do" value={midi.keys} onChange={(keys) => useMidi.setState({ keys })} options={[['play', 'Play the channel'], ['scenes', 'Launch scenes']]} /></Row>
          <button type="button" className="btn self-start" aria-pressed={midi.learning !== false} onClick={() => {
            if (midi.learning) stopLearning();
            else {
              startLearning();
              close();
            }
          }}>Map a control</button>
          {maps.length > 0 && <ul className="scroll-y max-h-40">{maps.map(([control, target]) => <li key={control} className="flex items-center justify-between"><span>Control {control.split('/')[1]}, channel {control.split('/')[0]}: {describeTarget(target)}</span><IconButton icon="trash" label="Remove this mapping" onClick={() => unmap(control)} /></li>)}</ul>}
        </div>
      )}
    </section>
  );
}

function AudioSection(): ReactNode {
  const eco = useLab((s) => s.eco);
  const audio = useLab((s) => s.audio);
  const driver = useLab((s) => s.driver);
  const [load, setLoad] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setLoad(host.state.load), 500);
    return () => clearInterval(t);
  }, []);
  return (
    <section>
      <h3 className="mb-1 font-bold">Audio</h3>
      <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#f5f7f9]" checked={eco} onChange={(e) => setEco(e.target.checked)} /><span><span className="font-semibold">Lighter playback</span><span className="block text-fog">Fewer voices and a simpler reverb while playing. Turn it on if the sound crackles. Exports always use full quality.</span></span></label>
      <p className="num mt-2 text-fog">{audio === 'on' && host.ctx ? `${host.ctx.sampleRate / 1000} kHz, ${driver === 'worklet' ? 'audio thread' : 'streamed from a worker'}, about ${Math.round((host.ctx.baseLatency + (host.ctx.outputLatency || 0)) * 1000)} ms delay, engine load ${Math.round(load * 100)}%` : 'Audio starts the first time you press play.'}</p>
    </section>
  );
}

// ---------------------------------------------------------------------- help

const KEYS = [
  ['Space', 'Play or stop'], ['Enter', 'Play from the start'], ['Home', 'Back to the start'], ['1 2 3 4', 'Steps, Notes, Song, Live'], ['Up, Down', 'Change channel'], ['[ ]', 'Change pattern'], ['M, S', 'Mute, solo'], ['F', 'Follow the song'],
  ['Ctrl Z, Ctrl Y', 'Undo, redo'], ['Ctrl D', 'Duplicate the pattern'], ['Ctrl C, Ctrl V', 'Copy and paste a pattern, or notes'], ['Delete', 'Delete the selected notes'], ['Ctrl S', 'Save now'], ['E', 'Export'],
] as const;

function HelpBox(): ReactNode {
  return (
    <DialogBox title="Help" onClose={close} wide>
      <div className="grid gap-x-8 gap-y-5 phone:grid-cols-2">
        <div className="flex flex-col gap-3 text-mist">
          <p><b className="text-lamp">Create.</b> Describe a track or pick a style. You get a finished arrangement in which every note, sound and section can be changed.</p>
          <p><b className="text-lamp">Steps.</b> Tap to add or remove a step, drag to draw several. The lane underneath sets velocity, chance, timing and length for the selected channel.</p>
          <p><b className="text-lamp">Notes.</b> Draw, move and stretch notes for any channel. Hold Shift to select several.</p>
          <p><b className="text-lamp">Song.</b> Drag sections to reorder them and pull their right edge to resize. Paint blocks with a pattern letter; paint the same one again to clear it. The bottom lane draws automation around the knob’s own position.</p>
          <p><b className="text-lamp">Live.</b> Launch patterns and scenes in time, sweep the filter and throw effects.</p>
          <p><b className="text-lamp">Knobs.</b> Drag up or down, hold Shift for fine steps, double-click to reset.</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1.5">
          {KEYS.map(([k, what]) => <div key={k} className="contents"><dt className="num font-semibold whitespace-nowrap">{k}</dt><dd className="text-mist">{what}</dd></div>)}
        </dl>
      </div>
    </DialogBox>
  );
}

// ------------------------------------------------------- progress and messages

function Job(): ReactNode {
  const job = useLab((s) => s.job);
  if (!job) return null;
  return (
    <div className="pop fixed inset-x-3 bottom-[84px] z-30 mx-auto max-w-sm rounded-xl bg-raised p-3 shadow-[0_12px_40px_#000c] phone:bottom-5" role="status">
      <div className="flex items-center justify-between gap-3"><span className="font-semibold">{job.label}</span><span className="num text-fog">{Math.round(job.value * 100)}%</span><button type="button" className="btn btn-bare !min-h-7 !px-2" onClick={job.cancel}>Cancel</button></div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-well"><div className="h-full origin-left rounded-full bg-lamp" style={{ scale: `${job.value} 1` }} /></div>
    </div>
  );
}

function Toasts(): ReactNode {
  const toasts = useLab((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-[84px] z-50 flex flex-col items-center gap-2 phone:bottom-5" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`pop pointer-events-auto flex max-w-md items-center gap-2 rounded-lg py-1.5 pr-1.5 pl-3.5 font-semibold shadow-[0_8px_30px_#000b] ${t.tone === 'error' ? 'bg-[#4a1f1b] text-[#ffd9d4]' : 'bg-lamp text-[#14161a]'}`}>
          <span className="min-w-0 wrap-break-word">{t.text}</span>
          {t.action && <button type="button" className="flex-none rounded-md px-2 py-1 underline underline-offset-2" onClick={() => {
            t.action?.run();
            dismiss(t.id);
          }}>{t.action.label}</button>}
          {t.undo && <button type="button" className="rounded-md px-2 py-1 underline underline-offset-2" onClick={() => {
            undo();
            dismiss(t.id);
          }}>Undo</button>}
          <button type="button" className="grid h-7 w-7 flex-none place-items-center rounded-md opacity-60 hover:opacity-100" aria-label="Dismiss" onClick={() => dismiss(t.id)}><Icon name="close" size={12} /></button>
        </div>
      ))}
    </div>
  );
}
