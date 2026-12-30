/** Saving files. In a normal browser tab this is a download; inside Claude it goes through the host's save dialog. */
import { buildZip } from '../core/zip.ts';
import type { ZipEntry } from '../core/zip.ts';

interface Downloads {
  save(request: { filename: string; data: Blob }): Promise<{ status: string }>;
}
interface HostApi {
  use(name: string): Promise<unknown>;
}
const host = (): HostApi | undefined => (globalThis as unknown as { claude?: HostApi }).claude;

/** Types that Claude's save dialog accepts as they are. Everything else travels inside a ZIP. */
const PLAIN = new Set(['json', 'zip', 'txt', 'md', 'csv', 'png', 'svg', 'mp3', 'm4a', 'webm', 'mp4']);

let downloads: Promise<Downloads | null> | null = null;
export const hosted = (): boolean => typeof host()?.use === 'function';
function hostDownloads(): Promise<Downloads | null> {
  downloads ??= hosted() ? (host() as HostApi).use('downloads').then((d) => (d as Downloads | null) ?? null, () => null) : Promise.resolve(null);
  return downloads;
}
/** Ask early, so that the answer is ready by the time someone presses Export. */
export const prepareFiles = (): void => void hostDownloads();

export const extension = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
/** Will this file be wrapped in a ZIP where the app is running now? */
export const willZip = (name: string): boolean => hosted() && !PLAIN.has(extension(name));

const MESSAGES: Record<string, string> = {
  declined: 'Nothing was saved.',
  too_large: 'This file is too large to save here. Try 16-bit, or export fewer stems.',
  rate_limited: 'Another save is still waiting for an answer. Finish that one first.',
  host_unavailable: 'This app cannot save files. Open the page in a browser to export.',
};

/** Offer one or more files. Several files, or a type the host refuses, are bundled into a ZIP. */
export async function saveFiles(entries: readonly ZipEntry[], bundleName: string): Promise<string> {
  const [only] = entries;
  if (!only) throw new Error('There is nothing to export: every channel is silent.');
  const bundle = entries.length > 1 || willZip(only.name);
  const filename = bundle ? `${bundleName}.zip` : only.name;
  const blob = new Blob(bundle ? buildZip(entries) : only.parts, { type: bundle ? 'application/zip' : mime(only.name) });
  if (hosted()) {
    const api = await hostDownloads();
    if (!api) throw new Error('Saving files is not available in this view. Open the page from your own Claude account to export.');
    try {
      await api.save({ filename, data: blob });
      return filename;
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      throw new Error(MESSAGES[code] ?? 'The file could not be saved. Try again, or open the page in a browser.');
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return filename;
}

const mime = (name: string): string => ({ wav: 'audio/wav', mid: 'audio/midi', json: 'application/json', zip: 'application/zip' })[extension(name)] ?? 'application/octet-stream';

export const readJson = async (file: File): Promise<unknown> => {
  try {
    return JSON.parse(await file.text()) as unknown;
  } catch {
    throw new Error(`${file.name} is not valid JSON.`);
  }
};
