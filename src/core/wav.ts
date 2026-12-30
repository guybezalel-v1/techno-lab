/** WAV encoding, a block at a time so that long exports never need the whole track in memory. */
export type BitDepth = 16 | 24 | 32;

export function wavHeader(frames: number, sampleRate: number, bits: BitDepth, channels = 2): Uint8Array {
  const bytes = (bits / 8) * channels;
  const size = frames * bytes;
  const out = new Uint8Array(44);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  v.setUint32(4, 36 + size, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, bits === 32 ? 3 : 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * bytes, true);
  v.setUint16(32, bytes, true);
  v.setUint16(34, bits, true);
  text(36, 'data');
  v.setUint32(40, size, true);
  return out;
}

/** Interleaved PCM. 16-bit gets a touch of triangular dither, which keeps fades smooth. */
export function encodePcm(L: Float32Array, R: Float32Array, n: number, bits: BitDepth, dither: () => number = Math.random): Uint8Array {
  const out = new Uint8Array(n * 2 * (bits / 8));
  if (bits === 32) {
    const v = new DataView(out.buffer);
    for (let i = 0; i < n; i++) {
      v.setFloat32(i * 8, L[i] as number, true);
      v.setFloat32(i * 8 + 4, R[i] as number, true);
    }
    return out;
  }
  if (bits === 16) {
    const v = new DataView(out.buffer);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 2; c++) {
        const x = (c ? R[i] : L[i]) as number;
        const s = x === 0 ? 0 : x * 32767 + dither() - dither();
        v.setInt16(i * 4 + c * 2, s < -32768 ? -32768 : s > 32767 ? 32767 : Math.round(s), true);
      }
    }
    return out;
  }
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 2; c++) {
      const x = (c ? R[i] : L[i]) as number;
      const s = Math.round(x < -1 ? -8388608 : x > 1 ? 8388607 : x * 8388607);
      out[k++] = s & 255;
      out[k++] = (s >> 8) & 255;
      out[k++] = (s >> 16) & 255;
    }
  }
  return out;
}
