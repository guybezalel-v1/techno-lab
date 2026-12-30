/** Optional language models. The studio works without any of them; each one only has to answer in JSON. */
import type { Schema } from '../core/json-schema.ts';

export type ProviderId = 'builtin' | 'ollama' | 'openai' | 'claude';

export interface ModelSettings {
  provider: ProviderId;
  /** Address of a server on this computer or network. */
  url: string;
  model: string;
}

export const DEFAULTS: Record<Exclude<ProviderId, 'builtin' | 'claude'>, { name: string; url: string; hint: string }> = {
  ollama: { name: 'Ollama', url: 'http://localhost:11434', hint: 'Start Ollama with OLLAMA_ORIGINS set to this page’s address, so the browser is allowed to talk to it.' },
  openai: { name: 'OpenAI-compatible server', url: 'http://localhost:1234', hint: 'Works with LM Studio, llama.cpp, vLLM and similar. Turn on CORS in the server settings.' },
};

export interface ModelRequest {
  system: string;
  user: string;
  schema: Schema;
  signal: AbortSignal;
}

type Sample = (input: string, options: { signal: AbortSignal; cache: false }) => Promise<{ text: string }>;
interface HostApi {
  use(name: string): Promise<unknown>;
}
const hostApi = (): HostApi | undefined => (globalThis as unknown as { claude?: HostApi }).claude;
let sampler: Promise<Sample | null> | null = null;
/** Claude, when the app is opened inside Claude. Resolves null anywhere else. */
export function claudeSampler(): Promise<Sample | null> {
  sampler ??= hostApi()?.use ? (hostApi() as HostApi).use('sample').then((s) => (typeof s === 'function' ? (s as Sample) : null), () => null) : Promise.resolve(null);
  return sampler;
}

const base = (url: string): string => url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');

async function json(url: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new Error(`No answer from ${new URL(url).host}. Check that the server is running and allows requests from this page.`);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`The model server answered ${response.status}${detail ? `: ${detail.slice(0, 140)}` : ''}`);
  }
  return response.json();
}

export async function listModels(s: ModelSettings, signal: AbortSignal): Promise<string[]> {
  if (s.provider === 'ollama') {
    const data = (await json(`${base(s.url)}/api/tags`, { signal })) as { models?: { name?: string }[] };
    return (data.models ?? []).map((m) => m.name ?? '').filter(Boolean);
  }
  if (s.provider === 'openai') {
    const data = (await json(`${base(s.url)}/v1/models`, { signal })) as { data?: { id?: string }[] };
    return (data.data ?? []).map((m) => m.id ?? '').filter(Boolean);
  }
  return [];
}

export async function ask(s: ModelSettings, r: ModelRequest): Promise<string> {
  const messages = [{ role: 'system', content: r.system }, { role: 'user', content: r.user }];
  const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: r.signal });
  if (s.provider === 'ollama') {
    const data = (await json(`${base(s.url)}/api/chat`, post({ model: s.model, stream: false, format: r.schema, options: { temperature: 0.4 }, messages }))) as { message?: { content?: string } };
    return data.message?.content ?? '';
  }
  if (s.provider === 'openai') {
    const url = `${base(s.url)}/v1/chat/completions`;
    const body = { model: s.model, temperature: 0.4, messages };
    type Reply = { choices?: { message?: { content?: string } }[] };
    try {
      const data = (await json(url, post({ ...body, response_format: { type: 'json_schema', json_schema: { name: 'instructions', schema: r.schema } } }))) as Reply;
      return data.choices?.[0]?.message?.content ?? '';
    } catch (e) {
      // Some servers do not know structured output. The prompt alone usually gets JSON out of them.
      if (!/answered 4\d\d/.test((e as Error).message)) throw e;
      const data = (await json(url, post(body))) as Reply;
      return data.choices?.[0]?.message?.content ?? '';
    }
  }
  if (s.provider === 'claude') {
    const sample = await claudeSampler();
    if (!sample) throw new Error('Claude is not available in this view.');
    try {
      return (await sample(`${r.system}\n\n${r.user}`, { signal: r.signal, cache: false })).text;
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'cancelled') throw new DOMException('Cancelled', 'AbortError');
      throw new Error(({
        not_granted: 'Claude was not allowed to answer here.', sampling_disabled: 'Claude is not available for this account.', rate_limited: 'Claude is busy or your usage limit is reached. Try again later.',
        refused: 'Claude declined that request.', session_expired: 'Sign in to Claude again to use this.',
      } as Record<string, string>)[code ?? ''] ?? 'Claude could not answer just now.');
    }
  }
  throw new Error('No model is selected.');
}

/** Models sometimes wrap JSON in a sentence or a code fence. */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1];
  for (const candidate of [t, fenced, t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1), t.slice(t.indexOf('['), t.lastIndexOf(']') + 1)]) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // Try the next reading.
    }
  }
  throw new Error('The model did not answer in the expected format.');
}
