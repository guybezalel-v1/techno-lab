/** Just enough ZIP to bundle exports: files are stored, not compressed, because audio does not compress. */
const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  TABLE[n] = c >>> 0;
}

/** Running CRC-32. Start with 0 and feed it chunks in order. */
export function crc32(data: Uint8Array, crc = 0): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) c = ((TABLE[(c ^ (data[i] as number)) & 255] as number) ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  /** Content in any number of pieces. */
  parts: BlobPart[];
  size: number;
  crc: number;
}

export const textEntry = (name: string, text: string): ZipEntry => bytesEntry(name, new TextEncoder().encode(text));
export const bytesEntry = (name: string, data: Uint8Array): ZipEntry => ({ name, parts: [data as unknown as BlobPart], size: data.length, crc: crc32(data) });

export const ZIP_LIMIT = 0xffffffff;

export function buildZip(entries: readonly ZipEntry[], when = new Date()): BlobPart[] {
  const out: BlobPart[] = [];
  const central: Uint8Array[] = [];
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  let offset = 0;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name);
    if (offset + e.size > ZIP_LIMIT) throw new Error('This export is larger than 4 GB, which a ZIP file cannot hold. Export fewer stems at a time.');
    const local = new Uint8Array(30 + name.length);
    const a = new DataView(local.buffer);
    a.setUint32(0, 0x04034b50, true);
    a.setUint16(4, 20, true);
    a.setUint16(6, 0x0800, true);
    a.setUint16(10, time, true);
    a.setUint16(12, date, true);
    a.setUint32(14, e.crc, true);
    a.setUint32(18, e.size, true);
    a.setUint32(22, e.size, true);
    a.setUint16(26, name.length, true);
    local.set(name, 30);
    out.push(local as unknown as BlobPart, ...e.parts);
    const c = new Uint8Array(46 + name.length);
    const b = new DataView(c.buffer);
    b.setUint32(0, 0x02014b50, true);
    b.setUint16(4, 20, true);
    b.setUint16(6, 20, true);
    b.setUint16(8, 0x0800, true);
    b.setUint16(12, time, true);
    b.setUint16(14, date, true);
    b.setUint32(16, e.crc, true);
    b.setUint32(20, e.size, true);
    b.setUint32(24, e.size, true);
    b.setUint16(28, name.length, true);
    b.setUint32(42, offset, true);
    c.set(name, 46);
    central.push(c);
    offset += local.length + e.size;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const d = new DataView(end.buffer);
  d.setUint32(0, 0x06054b50, true);
  d.setUint16(8, entries.length, true);
  d.setUint16(10, entries.length, true);
  d.setUint32(12, size, true);
  d.setUint32(16, offset, true);
  out.push(...(central as unknown as BlobPart[]), end as unknown as BlobPart);
  return out;
}
