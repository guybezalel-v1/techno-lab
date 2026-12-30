/** Hardware controllers through the Web MIDI API: play notes, map knobs, launch scenes. */
import { getMasterParam, getParam, fromNorm } from '../core/params.ts';
import { CHANNEL_IDS } from '../core/types.ts';
import type { ChannelId } from '../core/types.ts';
import { getSetting, setSetting } from '../data/repository.ts';
import { audition, launchScene, setMaster, setParam, setPerf } from '../state/actions.ts';
import { create } from '../state/create-store.ts';
import { get, toast } from '../state/store.ts';
import type { PerfState } from '../dsp/perf.ts';

/** What a hardware knob turns: "kick.vol", "master.gain" or "perf.filter". */
export type Target = string;

interface MidiState {
  status: 'off' | 'on' | 'blocked' | 'unsupported';
  devices: string[];
  /** Waiting for a knob in the app to be touched, then for a control on the device. */
  learning: false | 'knob' | Target;
  map: Record<string, Target>;
  /** Keys play the selected instrument, or launch scenes from middle C up. */
  keys: 'play' | 'scenes';
  last: string;
}

/** Inside some pages, Claude's viewer among them, the browser never allows MIDI. */
function support(): MidiState['status'] {
  if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') return 'unsupported';
  const policy = (document as unknown as { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy;
  return policy && !policy.allowsFeature('midi') ? 'blocked' : 'off';
}

export const useMidi = create<MidiState>(() => ({ status: support(), devices: [], learning: false, map: {}, keys: 'play', last: '' }));
const st = useMidi.getState;

export async function connectMidi(): Promise<void> {
  if (st().status === 'blocked' || st().status === 'unsupported') return;
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    const refresh = (): void => {
      const inputs = [...access.inputs.values()];
      for (const i of inputs) i.onmidimessage = (e): void => receive(e.data);
      useMidi.setState({ status: 'on', devices: inputs.map((i) => i.name ?? 'MIDI device') });
    };
    access.onstatechange = refresh;
    refresh();
    const map = await getSetting<Record<string, Target>>('midi', {});
    useMidi.setState({ map });
  } catch {
    useMidi.setState({ status: 'off' });
    toast('The browser did not allow access to MIDI devices.', { tone: 'error' });
  }
}

export const startLearning = (): void => useMidi.setState({ learning: 'knob' });
export const stopLearning = (): void => useMidi.setState({ learning: false });
/** Called by every knob when it is touched. */
export function offerTarget(target: Target): void {
  if (st().learning) useMidi.setState({ learning: target });
}
export function unmap(control: string): void {
  const map = { ...st().map };
  delete map[control];
  useMidi.setState({ map });
  void setSetting('midi', map);
}

export function receive(data: Uint8Array | null | undefined): void {
  if (!data || data.length < 2) return;
  const [status = 0, a = 0, b = 0] = data;
  const kind = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  if (kind === 0xb0) {
    const control = `${channel}/${a}`;
    const { learning, map } = st();
    useMidi.setState({ last: `Control ${a}, channel ${channel}` });
    if (learning && learning !== 'knob') {
      const next = { ...map, [control]: learning };
      useMidi.setState({ map: next, learning: false });
      void setSetting('midi', next);
      toast(`Control ${a} now turns ${describeTarget(learning)}`);
      return;
    }
    const target = map[control];
    if (target) turn(target, b / 127);
  } else if (kind === 0x90 && b > 0) {
    useMidi.setState({ last: `Note ${a}, channel ${channel}` });
    if (st().keys === 'scenes') launchScene(Math.max(0, a - 60));
    else {
      const ch = get().selected;
      void audition(ch, ch === 'fx' ? 60 + (a % 9) : a, b / 127, 4);
    }
  }
}

export function turn(target: Target, norm: number): void {
  const [who, id] = target.split('.') as [string, string];
  if (who === 'master') setMaster(id, fromNorm(getMasterParam(id), norm));
  else if (who === 'perf') setPerf({ [id]: id === 'filter' ? norm * 2 - 1 : norm } as Partial<PerfState>);
  else if (CHANNEL_IDS.includes(who as ChannelId)) setParam(who as ChannelId, id, fromNorm(getParam(id), norm));
}
export function describeTarget(target: Target): string {
  const [who, id] = target.split('.') as [string, string];
  if (who === 'master') return `master ${getMasterParam(id).label.toLowerCase()}`;
  if (who === 'perf') return `live ${id}`;
  return `${who} ${getParam(id).label.toLowerCase()}`;
}
