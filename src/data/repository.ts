/** Local storage in IndexedDB. If the browser refuses, everything still works, but only until the tab closes. */
import type { ChannelId, ParamValues, Pattern, Project } from '../core/types.ts';

export interface SavedPreset {
  id: string;
  ch: ChannelId;
  name: string;
  params: ParamValues;
  savedAt: number;
}
export interface SavedPattern {
  id: string;
  name: string;
  pattern: Pattern;
  /** Key the notes were written in, so they can be moved to the key of another track. */
  root: number;
  savedAt: number;
}
export interface SavedSample {
  id: string;
  name: string;
  sr: number;
  L: Float32Array;
  R: Float32Array;
  savedAt: number;
}
export interface ProjectSummary {
  id: string;
  name: string;
  genre: string;
  bpm: number;
  updatedAt: number;
}

interface Tables {
  projects: Project;
  presets: SavedPreset;
  patterns: SavedPattern;
  samples: SavedSample;
  settings: { id: string; value: unknown };
}
type Table = keyof Tables;
const TABLES: readonly Table[] = ['projects', 'presets', 'patterns', 'samples', 'settings'];

const memory: { [K in Table]: Map<string, Tables[K]> } = { projects: new Map(), presets: new Map(), patterns: new Map(), samples: new Map(), settings: new Map() };
let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    let settled = false;
    const done = (db: IDBDatabase | null): void => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      const request = indexedDB.open('techno-lab', 1);
      request.onupgradeneeded = (): void => {
        for (const t of TABLES) if (!request.result.objectStoreNames.contains(t)) request.result.createObjectStore(t, { keyPath: 'id' });
      };
      request.onsuccess = (): void => done(request.result);
      request.onerror = (): void => done(null);
      request.onblocked = (): void => done(null);
      setTimeout(() => done(null), 3000);
    } catch {
      done(null);
    }
  });
  return opening;
}

async function run<T>(table: Table, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(table, mode);
      const request = fn(tx.objectStore(table));
      if (mode === 'readonly') request.onsuccess = (): void => resolve(request.result);
      else tx.oncomplete = (): void => resolve(request.result);
      tx.onerror = tx.onabort = (): void => reject(tx.error ?? new Error('Storage failed'));
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

export const persistent = async (): Promise<boolean> => (await open()) !== null;

export async function put<K extends Table>(table: K, value: Tables[K]): Promise<void> {
  memory[table].set((value as { id: string }).id, value);
  await run(table, 'readwrite', (s) => s.put(value));
}
export async function get<K extends Table>(table: K, id: string): Promise<Tables[K] | undefined> {
  const found = await run<Tables[K]>(table, 'readonly', (s) => s.get(id) as IDBRequest<Tables[K]>).catch(() => undefined);
  return found ?? memory[table].get(id);
}
export async function all<K extends Table>(table: K): Promise<Tables[K][]> {
  const found = await run<Tables[K][]>(table, 'readonly', (s) => s.getAll() as IDBRequest<Tables[K][]>).catch(() => undefined);
  const merged = new Map(memory[table] as Map<string, Tables[K]>);
  for (const x of found ?? []) merged.set((x as { id: string }).id, x);
  return [...merged.values()];
}
export async function remove(table: Table, id: string): Promise<void> {
  memory[table].delete(id);
  await run(table, 'readwrite', (s) => s.delete(id));
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const list = await all('projects');
  return list.map((p) => ({ id: p.id, name: p.name, genre: p.genre, bpm: p.bpm, updatedAt: p.updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function getSetting<T>(id: string, fallback: T): Promise<T> {
  const x = await get('settings', id).catch(() => undefined);
  return x === undefined ? fallback : (x.value as T);
}
export const setSetting = (id: string, value: unknown): Promise<void> => put('settings', { id, value });
