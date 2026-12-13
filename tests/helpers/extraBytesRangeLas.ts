/**
 * A five point LAS 1.4 point format 6 source with two Extra Bytes columns: an
 * unsigned 16-bit `quality` and a 32-bit float `residual`, with or without
 * declared ranges. Plus a byte reader, independent of the app, for the
 * descriptor ranges and the column values of a written file.
 */

export const QUALITY = [1, 20, 45, 70, 100];
export const RESIDUAL = [-8, -1.5, 0, 2.5, 16];
/** Raw X of each point; with scale 0.001 the points sit at x = 0, 2, 4, 6, 8. */
const RAW_X = [0, 2000, 4000, 6000, 8000];
const SCALE = 0.001;
const OFFSET = [500000, 4500000, 100];
const DESCRIPTOR = 192;
const EXTRA = 6;

function descriptor(out: Uint8Array, at: number, type: number, name: string, range: [number, number] | null): void {
  const dv = new DataView(out.buffer, out.byteOffset);
  out[at + 2] = type;
  out.set(new TextEncoder().encode(name), at + 4);
  if (!range) return;
  out[at + 3] = 0x06;
  if (type === 9) {
    dv.setFloat64(at + 64, range[0], true);
    dv.setFloat64(at + 88, range[1], true);
  } else {
    dv.setBigUint64(at + 64, BigInt(range[0]), true);
    dv.setBigUint64(at + 88, BigInt(range[1]), true);
  }
}

/** `wkt`, when given, is written as an OGC WKT record ahead of the Extra Bytes record. */
export function buildExtraRangeSource(declared: boolean, wkt = ''): Uint8Array {
  const n = QUALITY.length;
  const len = 30 + EXTRA;
  const wktVlr = wkt ? 54 + wkt.length + 1 : 0;
  const eb = 375 + wktVlr;
  const at = eb + 54 + 2 * DESCRIPTOR;
  const out = new Uint8Array(at + n * len);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x41, 0x53, 0x46], 0);
  dv.setUint16(6, wkt ? 0x11 : 0x01, true);
  out[24] = 1;
  out[25] = 4;
  dv.setUint16(94, 375, true);
  dv.setUint32(96, at, true);
  dv.setUint32(100, wkt ? 2 : 1, true);
  out[104] = 6;
  dv.setUint16(105, len, true);
  const raw = (i: number): [number, number, number] => [RAW_X[i], [1000, 2000, 3000, 2000, 1000][i], [1000, 3000, 2000, 3000, 1000][i]];
  for (let k = 0; k < 3; k++) {
    dv.setFloat64(131 + k * 8, SCALE, true);
    dv.setFloat64(155 + k * 8, OFFSET[k], true);
    const v = Array.from({ length: n }, (_, i) => raw(i)[k] * SCALE + OFFSET[k]);
    dv.setFloat64(179 + k * 16, Math.max(...v), true);
    dv.setFloat64(187 + k * 16, Math.min(...v), true);
  }
  dv.setBigUint64(247, BigInt(n), true);
  dv.setBigUint64(255, BigInt(n), true);
  if (wkt) {
    out.set(new TextEncoder().encode('LASF_Projection'), 377);
    dv.setUint16(375 + 18, 2112, true);
    dv.setUint16(375 + 20, wkt.length + 1, true);
    out.set(new TextEncoder().encode(wkt), 375 + 54);
  }
  out.set(new TextEncoder().encode('LASF_Spec'), eb + 2);
  dv.setUint16(eb + 18, 4, true);
  dv.setUint16(eb + 20, 2 * DESCRIPTOR, true);
  descriptor(out, eb + 54, 3, 'quality', declared ? [1, 100] : null);
  descriptor(out, eb + 54 + DESCRIPTOR, 9, 'residual', declared ? [-8, 16] : null);
  for (let i = 0; i < n; i++) {
    const p = at + i * len;
    const [x, y, z] = raw(i);
    dv.setInt32(p, x, true);
    dv.setInt32(p + 4, y, true);
    dv.setInt32(p + 8, z, true);
    dv.setUint16(p + 12, 300 + i, true);
    out[p + 14] = 0x11;
    out[p + 16] = i + 1;
    out[p + 17] = 10 + i;
    dv.setUint16(p + 20, 420 + i, true);
    dv.setFloat64(p + 22, 300000000 + i / 4, true);
    dv.setUint16(p + 30, QUALITY[i], true);
    dv.setFloat32(p + 32, RESIDUAL[i], true);
  }
  return out;
}

export interface ExtraRangeRead {
  readonly count: number;
  readonly quality: number[];
  readonly residual: number[];
  /** The declared [min, max] of each column, or null when its bits are clear. */
  readonly qualityRange: [number, number] | null;
  readonly residualRange: [number, number] | null;
  readonly names: string[];
}

export function readExtraRange(bytes: Uint8Array): ExtraRangeRead {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = dv.getUint16(94, true);
  const dataAt = dv.getUint32(96, true);
  const vlrs = dv.getUint32(100, true);
  const len = dv.getUint16(105, true);
  const count = Number(dv.getBigUint64(247, true));
  let p = headerSize;
  let rec: number | null = null;
  for (let v = 0; v < vlrs; v++) {
    const size = dv.getUint16(p + 20, true);
    const user = new TextDecoder().decode(bytes.subarray(p + 2, p + 18)).replace(/\0.*$/s, '');
    if (user === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) rec = p + 54;
    p += 54 + size;
  }
  if (rec === null) throw new Error('no Extra Bytes record');
  const range = (d: number, float: boolean): [number, number] | null => ((bytes[d + 3] & 6) !== 6 ? null
    : float ? [dv.getFloat64(d + 64, true), dv.getFloat64(d + 88, true)]
      : [Number(dv.getBigUint64(d + 64, true)), Number(dv.getBigUint64(d + 88, true))]);
  const name = (d: number) => new TextDecoder().decode(bytes.subarray(d + 4, d + 36)).replace(/\0.*$/s, '');
  const base = len - EXTRA;
  const quality: number[] = [];
  const residual: number[] = [];
  for (let i = 0; i < count; i++) {
    quality.push(dv.getUint16(dataAt + i * len + base, true));
    residual.push(dv.getFloat32(dataAt + i * len + base + 2, true));
  }
  return {
    count, quality, residual,
    qualityRange: range(rec, false), residualRange: range(rec + DESCRIPTOR, true),
    names: [name(rec), name(rec + DESCRIPTOR)],
  };
}
