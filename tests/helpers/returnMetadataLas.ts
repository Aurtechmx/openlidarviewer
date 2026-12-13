/**
 * returnMetadataLas.ts: small LAS 1.4 point format 6 and 7 sources for the
 * return, global encoding and acquisition field checks, and a byte reader for
 * the written results. Both follow the record layout in LAS 1.2 and LAS 1.4 R15
 * directly and use neither the application's reader nor its writer.
 */

export interface ReturnSourceOptions {
  /** Points in the one pulse, returns 1 to `returns`. */
  readonly returns: number;
  /** Write only the first return of that pulse: one point, return 1 of `returns`. */
  readonly firstOnly?: boolean;
  /** Point data record format of the source. */
  readonly pdrf?: 6 | 7;
  /** Global encoding bit 3: the return numbers were generated. */
  readonly synthetic?: boolean;
  /** OGC WKT written as the CRS record. */
  readonly wkt: string;
  /** Raw scan angle (0.006 degree units), scanner channel and edge of flight line per point. */
  readonly instrument?: { readonly scanAngle: readonly number[]; readonly channel: readonly number[]; readonly edge: readonly number[] };
}

const SCALE = 0.001;
const OFFSET = [500000, 4500000, 100] as const;

/** The stored RGB of point `i` for the format 7 source. */
export function sourceRgb(i: number): [number, number, number] {
  const base = [1024, 10000, 35000][i] ?? 0;
  return [base, base + 1, base + 2];
}

/**
 * One pulse of `returns` points (or only its first with `firstOnly`): X =
 * 100 i, Y = 50 i, Z = 100 (n - i) in integer units, return i + 1 of n, class 2, intensity 100 + i, user data
 * 10 + i, point source 371, scan direction i mod 2.
 */
export function buildReturnSource(o: ReturnSourceOptions): Uint8Array {
  const pulse = o.returns;
  const n = o.firstOnly ? 1 : pulse;
  const pdrf = o.pdrf ?? 6;
  const len = pdrf === 7 ? 36 : 30;
  const vlr = 54 + o.wkt.length + 1;
  const at = 375 + vlr;
  const out = new Uint8Array(at + n * len);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x41, 0x53, 0x46], 0);
  dv.setUint16(6, 0x11 | (o.synthetic ? 0x08 : 0), true);
  out[24] = 1;
  out[25] = 4;
  dv.setUint16(94, 375, true);
  dv.setUint32(96, at, true);
  dv.setUint32(100, 1, true);
  out[104] = pdrf;
  dv.setUint16(105, len, true);
  const raw = (i: number): [number, number, number] => [i * 100, i * 50, (pulse - i) * 100];
  for (let k = 0; k < 3; k++) {
    dv.setFloat64(131 + k * 8, SCALE, true);
    dv.setFloat64(155 + k * 8, OFFSET[k], true);
    const v = Array.from({ length: n }, (_, i) => raw(i)[k] * SCALE + OFFSET[k]);
    dv.setFloat64(179 + k * 16, Math.max(...v), true);
    dv.setFloat64(187 + k * 16, Math.min(...v), true);
  }
  dv.setBigUint64(247, BigInt(n), true);
  for (let r = 1; r <= Math.min(n, 15); r++) dv.setBigUint64(255 + (r - 1) * 8, 1n, true);
  out.set(new TextEncoder().encode('LASF_Projection'), 377);
  dv.setUint16(375 + 18, 2112, true);
  dv.setUint16(375 + 20, o.wkt.length + 1, true);
  out.set(new TextEncoder().encode(o.wkt), 375 + 54);
  for (let i = 0; i < n; i++) {
    const p = at + i * len;
    const [x, y, z] = raw(i);
    dv.setInt32(p, x, true);
    dv.setInt32(p + 4, y, true);
    dv.setInt32(p + 8, z, true);
    dv.setUint16(p + 12, 100 + i, true);
    out[p + 14] = ((i + 1) & 0x0f) | ((pulse & 0x0f) << 4);
    const ins = o.instrument;
    out[p + 15] = (((ins?.channel[i] ?? 0) & 0x03) << 4) | ((i % 2) << 6) | (((ins?.edge[i] ?? 0) & 1) << 7);
    out[p + 16] = 2;
    out[p + 17] = 10 + i;
    dv.setInt16(p + 18, ins?.scanAngle[i] ?? 0, true);
    dv.setUint16(p + 20, 371, true);
    dv.setFloat64(p + 22, 253000000.25, true);
    if (pdrf === 7) sourceRgb(i).forEach((v, c) => dv.setUint16(p + 30 + c * 2, v, true));
  }
  return out;
}

export interface ReturnRecord {
  readonly returnNumber: number;
  readonly returnCount: number;
  /** Raw scan angle: whole degrees (legacy) or 0.006 degree units (extended). */
  readonly scanAngle: number;
  /** Null in a legacy record, which has no channel field. */
  readonly channel: number | null;
  readonly scanDirection: number;
  readonly edge: number;
  readonly userData: number;
}

export interface ReturnRead {
  readonly version: string;
  readonly pdrf: number;
  readonly globalEncoding: number;
  /** The five legacy counts at offset 111. */
  readonly legacyBins: number[];
  /** The fifteen extended counts at offset 255; empty before LAS 1.4. */
  readonly extendedBins: number[];
  readonly records: ReturnRecord[];
  /** Text Area Description payloads. */
  readonly text: string;
}

/** Decode a written LAS 1.2 or 1.4 file from its bytes. */
export function readReturnLas(bytes: Uint8Array): ReturnRead {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minor = bytes[25];
  const pdrf = bytes[104];
  const len = dv.getUint16(105, true);
  const at = dv.getUint32(96, true);
  const extended = pdrf >= 6;
  const count = minor >= 4 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  const legacyBins = Array.from({ length: 5 }, (_, r) => dv.getUint32(111 + r * 4, true));
  const extendedBins = minor >= 4 ? Array.from({ length: 15 }, (_, r) => Number(dv.getBigUint64(255 + r * 8, true))) : [];
  let text = '';
  let p = dv.getUint16(94, true);
  for (let v = 0; v < dv.getUint32(100, true); v++) {
    const size = dv.getUint16(p + 20, true);
    if (dv.getUint16(p + 18, true) === 3) text += new TextDecoder().decode(bytes.subarray(p + 54, p + 54 + size));
    p += 54 + size;
  }
  const records = Array.from({ length: count }, (_, i): ReturnRecord => {
    const o = at + i * len;
    const b14 = bytes[o + 14];
    if (extended) {
      const b15 = bytes[o + 15];
      return {
        returnNumber: b14 & 0x0f, returnCount: b14 >> 4, scanAngle: dv.getInt16(o + 18, true),
        channel: (b15 >> 4) & 0x03, scanDirection: (b15 >> 6) & 1, edge: (b15 >> 7) & 1, userData: bytes[o + 17],
      };
    }
    return {
      returnNumber: b14 & 0x07, returnCount: (b14 >> 3) & 0x07, scanAngle: dv.getInt8(o + 16),
      channel: null, scanDirection: (b14 >> 6) & 1, edge: (b14 >> 7) & 1, userData: bytes[o + 17],
    };
  });
  return { version: `${bytes[24]}.${minor}`, pdrf, globalEncoding: dv.getUint16(6, true), legacyBins, extendedBins, records, text };
}

/** Records with exactly return number `r`. */
export function recordsWithReturn(read: ReturnRead, r: number): number {
  return read.records.filter((rec) => rec.returnNumber === r).length;
}
