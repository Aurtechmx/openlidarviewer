/**
 * scalarFieldsLas.ts: a LAS 1.4 point format 6 writer with any Extra Bytes
 * layout, straight from the record layout in LAS 1.4 R15. It uses none of the
 * application's readers or writers.
 */

export interface FieldSpec {
  /** Data type as stored, 0 to 255. */
  readonly type: number;
  readonly name?: string;
  readonly description?: string;
  /** Options byte; for type 0 it is the width in bytes. */
  readonly options?: number;
  /** The no-data slot: a bigint as a 64-bit integer, a number as a double. */
  readonly noData?: bigint | number;
  readonly scale?: number;
  readonly offset?: number;
}

export const NO_DATA = 1;
export const SCALE = 8;
export const OFFSET = 16;

/** One 192-byte descriptor per field. */
export function descriptors(fields: readonly FieldSpec[]): Uint8Array {
  const out = new Uint8Array(192 * fields.length);
  const dv = new DataView(out.buffer);
  fields.forEach((f, i) => {
    const d = i * 192;
    out[d + 2] = f.type;
    out[d + 3] = f.options ?? 0;
    out.set(new TextEncoder().encode(f.name ?? '').subarray(0, 32), d + 4);
    if (typeof f.noData === 'bigint') dv.setBigInt64(d + 40, f.noData, true);
    else if (f.noData !== undefined) dv.setFloat64(d + 40, f.noData, true);
    if (f.scale !== undefined) dv.setFloat64(d + 112, f.scale, true);
    if (f.offset !== undefined) dv.setFloat64(d + 136, f.offset, true);
    out.set(new TextEncoder().encode(f.description ?? '').subarray(0, 32), d + 160);
  });
  return out;
}

export interface ScalarLas {
  /** The Extra Bytes record, or null for a file that declares none. */
  readonly record: Uint8Array | null;
  readonly width: number;
  readonly count: number;
  /** Stored X, Y, Z of record `i`. */
  readonly xyz: (i: number) => readonly [number, number, number];
  readonly extra: (i: number) => Uint8Array;
}

export const LAS_SCALE = 0.01;
export const LAS_OFFSET: readonly [number, number, number] = [500_000, 4_100_000, 0];

export function buildScalarLas(o: ScalarLas): Uint8Array {
  const at = 375 + (o.record ? 54 + o.record.length : 0);
  const len = 30 + o.width;
  const out = new Uint8Array(at + o.count * len);
  const dv = new DataView(out.buffer);
  out.set([0x4c, 0x41, 0x53, 0x46], 0);
  out[24] = 1;
  out[25] = 4;
  dv.setUint16(94, 375, true);
  dv.setUint32(96, at, true);
  dv.setUint32(100, o.record ? 1 : 0, true);
  out[104] = 6;
  dv.setUint16(105, len, true);
  dv.setBigUint64(247, BigInt(o.count), true);
  if (o.record) {
    out.set(new TextEncoder().encode('LASF_Spec'), 377);
    dv.setUint16(375 + 18, 4, true);
    dv.setUint16(375 + 20, o.record.length, true);
    out.set(o.record, 375 + 54);
  }
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < o.count; i++) {
    const p = at + i * len;
    o.xyz(i).forEach((v, k) => {
      dv.setInt32(p + k * 4, v, true);
      const world = v * LAS_SCALE + LAS_OFFSET[k]!;
      lo[k] = Math.min(lo[k]!, world);
      hi[k] = Math.max(hi[k]!, world);
    });
    dv.setUint16(p + 12, 100 + (i % 50), true);
    out[p + 14] = 0x11;
    out[p + 16] = 2;
    dv.setFloat64(p + 22, 1000 + i, true);
    out.set(o.extra(i), p + 30);
  }
  for (let k = 0; k < 3; k++) {
    dv.setFloat64(131 + k * 8, LAS_SCALE, true);
    dv.setFloat64(155 + k * 8, LAS_OFFSET[k]!, true);
    dv.setFloat64(179 + k * 16, hi[k]!, true);
    dv.setFloat64(187 + k * 16, lo[k]!, true);
  }
  return out;
}

/** Amplitude (u16, 0.01 steps, no-data 65535) and height above ground (f32). */
export const SURVEY_FIELDS: readonly FieldSpec[] = [
  { type: 3, name: 'amplitude', options: NO_DATA | SCALE, noData: 65535n, scale: 0.01, description: 'echo amplitude [dB]' },
  { type: 9, name: 'HeightAboveGround' },
];
export const SURVEY_WIDTH = 6;

/** Record `i` of the survey: amplitude `i / 100`, height `i / 4`; every record has its own values. */
export function surveyExtra(i: number): Uint8Array {
  const out = new Uint8Array(SURVEY_WIDTH);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, i, true);
  dv.setFloat32(2, i / 4, true);
  return out;
}

/** A survey of `count` points on a 100-wide grid. */
export function surveyLas(count: number, over: Partial<ScalarLas> = {}): Uint8Array {
  return buildScalarLas({
    record: descriptors(SURVEY_FIELDS), width: SURVEY_WIDTH, count,
    xyz: (i) => [1000 + (i % 100) * 50, 2000 + Math.floor(i / 100) * 50, 300 + (i % 7)],
    extra: surveyExtra, ...over,
  });
}
