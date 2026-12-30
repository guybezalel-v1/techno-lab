/** Requests in plain language: to the built-in rules, or to a model if one is set up. */
import { ask, claudeSampler, extractJson } from '../ai/providers.ts';
import type { ModelSettings } from '../ai/providers.ts';
import { buildSystem, buildUser } from '../ai/brief.ts';
import { understand } from '../core/commands.ts';
import { applyInstructions, checkInstructions, flatInstructionSchema } from '../core/instructions.ts';
import type { Instruction } from '../core/instructions.ts';
import { newSeed } from '../core/rng.ts';
import { getSetting, setSetting } from '../data/repository.ts';
import { composeFromPrompt } from './actions.ts';
import { create } from './create-store.ts';
import { edit } from './edit.ts';
import { get, set, uid } from './store.ts';
import type { LogEntry } from './store.ts';

export const useModel = create<ModelSettings & { claude: boolean }>(() => ({ provider: 'builtin', url: '', model: '', claude: false }));

export async function loadModelSettings(): Promise<void> {
  const stored = await getSetting<ModelSettings | null>('model', null);
  if (stored && ['builtin', 'ollama', 'openai', 'claude'].includes(stored.provider)) useModel.setState(stored);
  void claudeSampler().then((s) => {
    useModel.setState({ claude: s !== null });
    if (!s && useModel.getState().provider === 'claude') useModel.setState({ provider: 'builtin' });
  });
}
export function saveModelSettings(s: Partial<ModelSettings>): void {
  useModel.setState(s);
  const { provider, url, model } = useModel.getState();
  void setSetting('model', { provider, url, model }).catch(() => undefined);
}

const say = (entry: Omit<LogEntry, 'id'>): void => set((s) => ({ log: [...s.log.slice(-60), { ...entry, id: uid() }] }));
const WANTS_TRACK = /\b(create|make|generate|compose|write|build|start|give me)\b[^.]*\b(track|song|tune|banger|techno|psytrance|tech house)\b/i;
const CHANGES_TRACK = /\b(the|this|whole|entire|current)\s+(whole\s+)?(track|song|tune)\b/i;

let running: AbortController | null = null;
export const stopThinking = (): void => running?.abort();

function apply(instructions: Instruction[], reply: string, source: string, problems: string[] = []): void {
  let changes: string[] = [];
  edit((p) => {
    const r = applyInstructions(p, instructions);
    changes = r.changes;
    return r.changes.length ? r.project : p;
  });
  const nothing = instructions.length > 0 && !changes.length;
  const text = nothing ? 'Nothing changed: those settings are already there, or the track has no such part.' : reply || (changes.length ? 'Done.' : 'There was nothing to change.');
  say({ who: 'lab', text: problems.length && !changes.length ? `${text} (${problems[0]})` : text, changes, instructions, source });
}

export async function request(text: string): Promise<void> {
  const q = text.trim();
  if (!q || get().thinking) return;
  say({ who: 'you', text: q });
  if (WANTS_TRACK.test(q) && !CHANGES_TRACK.test(q)) {
    const understood = composeFromPrompt(q, {}, newSeed());
    say({ who: 'lab', text: `Wrote "${get().project.name}".`, changes: understood, source: 'Built-in' });
    return;
  }
  const settings = useModel.getState();
  if (settings.provider === 'builtin') {
    const u = understand(q, get().project, get().selected);
    if (u.instructions.length) apply(u.instructions, '', 'Built-in');
    else say({ who: 'lab', text: u.reply, source: 'Built-in' });
    return;
  }
  running = new AbortController();
  set({ thinking: true });
  try {
    const answer = await ask(settings, { system: buildSystem(), user: buildUser(get().project, q, get().selected), schema: flatInstructionSchema(), signal: running.signal });
    const checked = checkInstructions(extractJson(answer));
    if (checked.instructions.length || checked.reply) {
      apply(checked.instructions, checked.reply, settings.provider === 'claude' ? 'Claude' : settings.model, checked.problems);
      return;
    }
    throw new Error(checked.problems[0] ?? 'The model gave an empty answer.');
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      say({ who: 'lab', text: 'Stopped.' });
      return;
    }
    // A model that fails must never leave the person stuck.
    const u = understand(q, get().project, get().selected);
    const why = e instanceof Error ? e.message : String(e);
    if (u.instructions.length) apply(u.instructions, `${why} I used the built-in rules instead.`, 'Built-in');
    else say({ who: 'lab', text: `${why} The built-in rules did not recognise the request either.` });
  } finally {
    running = null;
    set({ thinking: false });
  }
}
