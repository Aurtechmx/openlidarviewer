/**
 * spectralLas.ts: a LAS 1.4 writer for point formats 7, 8 and 10 and a byte
 * reader for the written results, both straight from the record layout in LAS
 * 1.4 R15. Neither uses the application's reader or writer.
 */

export interface SpectralPoint {
  readonly x: number; readonly y: number; readonly z: number;
  readonly rgb: readonly [number, number, number];
  readonly nir?: number;
  readonly cls?: number;
  readonly flags?: number;
}

const RECORD = { 7: 36, 8: 38, 10: 67 } as const;

/** Extra bytes of point `i`: one byte per column, a pattern no reader invents. */
export function extraBytesOf(i: number, width: number): number[] {
  return Array.from({ length: width }, (_, k) => (i * 7 + k * 31 + 3) & 0xff);
}

/** One Extra Bytes descriptor (LAS 1.4 R15 Table 24): an unsigned char column per byte. */
export function extraBytesDescriptor(width: number): Uint8Array {
  const out = new Uint8Array(192 * width);
  for (let k = 0; k < width; k++) {
    out[k * 192 + 2] = 1; // data type: unsigned char
    out.set(new TextEncoder().encode(`col${k}`), k * 192 + 4);
  }
  return out;
}

export function buildSpectralLas(pdrf: 7 | 8 | 10, points: readonly SpectralPoint[], wkt = '', extra = 0): Uint8Array {
  const ebVlr = extra > 0 ? 54 + 192 * extra : 0;
  const vlr = (wkt ? 54 + wkt.length + 1 : 0) + ebVlr;
  const at = 375 + vlr;
  const len = RECORD[pdrf] + extra;
  const out = new Uint8Array(at + points.length * len);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x41, 0x53, 0x46], 0);
  dv.setUint16(6, wkt ? 0x11 : 1, true);
  out[24] = 1;
  out[25] = 4;
  dv.setUint16(94, 375, true);
  dv.setUint32(96, at, true);
  dv.setUint32(100, (wkt ? 1 : 0) + (extra > 0 ? 1 : 0), true);
  out[104] = pdrf;
  dv.setUint16(105, len, true);
  dv.setBigUint64(247, BigInt(points.length), true);
  const offset = [500000, 4100000, 0];
  for (let k = 0; k < 3; k++) {
    dv.setFloat64(131 + k * 8, 0.001, true);
    dv.setFloat64(155 + k * 8, offset[k], true);
    const v = points.map((p) => (k === 0 ? p.x : k === 1 ? p.y : p.z));
    dv.setFloat64(179 + k * 16, v.reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY), true);
    dv.setFloat64(187 + k * 16, v.reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY), true);
  }
  if (wkt) {
    out.set(new TextEncoder().encode('LASF_Projection'), 377);
    dv.setUint16(375 + 18, 2112, true);
    dv.setUint16(375 + 20, wkt.length + 1, true);
    out.set(new TextEncoder().encode(wkt), 375 + 54);
  }
  if (extra > 0) {
    const v = at - ebVlr;
    out.set(new TextEncoder().encode('LASF_Spec'), v + 2);
    dv.setUint16(v + 18, 4, true);
    dv.setUint16(v + 20, 192 * extra, true);
    out.set(extraBytesDescriptor(extra), v + 54);
  }
  points.forEach((p, i) => {
    const o = at + i * len;
    dv.setInt32(o, Math.round((p.x - offset[0]) * 1000), true);
    dv.setInt32(o + 4, Math.round((p.y - offset[1]) * 1000), true);
    dv.setInt32(o + 8, Math.round((p.z - offset[2]) * 1000), true);
    dv.setUint16(o + 12, 100 + i % 50, true);
    out[o + 14] = 0x11;
    out[o + 15] = p.flags ?? 0;
    out[o + 16] = p.cls ?? 2;
    dv.setFloat64(o + 22, 1000 + i, true);
    p.rgb.forEach((v, c) => dv.setUint16(o + 30 + c * 2, v, true));
    if (pdrf !== 7) dv.setUint16(o + 36, p.nir ?? 0, true);
    if (pdrf === 10) {
      out[o + 38] = 1;
      dv.setUint32(o + 47, 256, true);
    }
    if (extra > 0) out.set(extraBytesOf(i, extra), o + RECORD[pdrf]);
  });
  return out;
}

export interface SpectralRead {
  readonly version: string;
  readonly pdrf: number;
  readonly recordLength: number;
  readonly count: number;
  /** Text Area Description records. */
  readonly text: string;
  /** The Extra Bytes record (LASF_Spec 4) payload, or null. */
  readonly extraVlr: Uint8Array | null;
  readonly points: ReadonlyArray<{ xyz: [number, number, number]; rgb: [number, number, number] | null; nir: number | null; cls: number; extra: number[] }>;
}

/** Read a LAS file's records straight from its bytes. */
export function readSpectralLas(bytes: Uint8Array): SpectralRead {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minor = bytes[25];
  const pdrf = bytes[104];
  const len = dv.getUint16(105, true);
  const at = dv.getUint32(96, true);
  const count = minor >= 4 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  let text = '';
  let extraVlr: Uint8Array | null = null;
  let p = dv.getUint16(94, true);
  for (let v = 0; v < dv.getUint32(100, true); v++) {
    const size = dv.getUint16(p + 20, true);
    const user = new TextDecoder().decode(bytes.subarray(p + 2, p + 18)).replace(/\0+$/, '');
    if (dv.getUint16(p + 18, true) === 3) text += new TextDecoder().decode(bytes.subarray(p + 54, p + 54 + size));
    if (user === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) extraVlr = bytes.slice(p + 54, p + 54 + size);
    p += 54 + size;
  }
  const core = ({ 0: 20, 1: 28, 2: 26, 3: 34, 6: 30, 7: 36, 8: 38 } as Record<number, number>)[pdrf] ?? len;
  const rgbAt = ({ 2: 20, 3: 28, 7: 30, 8: 30 } as Record<number, number>)[pdrf];
  const points = Array.from({ length: count }, (_, i) => {
    const o = at + i * len;
    const axis = (k: number): number => dv.getInt32(o + k * 4, true) * dv.getFloat64(131 + k * 8, true) + dv.getFloat64(155 + k * 8, true);
    const u16 = (b: number): number => dv.getUint16(o + b, true);
    return {
      xyz: [axis(0), axis(1), axis(2)] as [number, number, number],
      rgb: rgbAt === undefined ? null : [u16(rgbAt), u16(rgbAt + 2), u16(rgbAt + 4)] as [number, number, number],
      nir: pdrf === 8 ? u16(36) : null,
      cls: bytes[o + (pdrf >= 6 ? 16 : 15)],
      extra: Array.from(bytes.subarray(o + core, o + len)),
    };
  });
  return { version: `${bytes[24]}.${minor}`, pdrf, recordLength: len, count, text, extraVlr, points };
}

/** A 1 m grid of `side` by `side` points with 5 RGB triplets one step apart and 13 NIR values. */
export function spectralGrid(side = 20): SpectralPoint[] {
  return Array.from({ length: side * side }, (_, i) => ({
    x: 500010 + (i % side), y: 4100010 + Math.floor(i / side), z: 100 + (i % 7) * 0.1,
    rgb: [10000 + (i % 5), 20000 + (i % 5), 30000 + (i % 5)],
    nir: 4000 + (i % 13) * 321,
  }));
}
