/**
 * The `intensity_valid`, `rgb_valid` and `gps_time_valid` Extra Bytes fields
 * are read by their physical value: raw * scale + offset where the descriptor
 * declares a scale or an offset, and with the declared no-data value set
 * apart (LAS 1.4 R15, Extra Bytes). The same mask stored three legal ways
 * loads the same, a field whose physical values are not only 0 and 1 is not a
 * mask, and a LAS 1.4 save keeps the stored bytes and descriptors, or writes
 * a changed flag in a form its descriptor reads back.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import { ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';
import { buildColorLegend } from '../src/render/colorLegend';
import { readLas14 } from './helpers/las14Fields';

const I = ATTR_INTENSITY_INVALID;
const C = ATTR_COLOUR_INVALID;
const T = ATTR_TIME_INVALID;
const REC = 36; // PDRF 7

const INTENSITY = [100, 200, 0, 300];
const GPS = [0, 0, 5, 7];
const RGB = [[10, 20, 30], [0, 0, 0], [0, 0, 0], [40, 50, 60]];
/** Physical flags: point 1 intensity missing, point 2 colour missing, point 1 GPS time invalid (point 0 holds a valid zero). */
const INTENSITY_FLAG = [1, 0, 1, 1];
const RGB_FLAG = [1, 1, 0, 1];
const TIME_FLAG = [1, 0, 1, 1];
const MASK = [0, I | T, C, 0];

interface Encoding {
  readonly label: string;
  readonly options: number;
  readonly scale?: number;
  readonly offset?: number;
  readonly noData?: number;
  readonly raw: (flag: number) => number;
}

const PLAIN: Encoding = { label: 'plain bytes', options: 0, raw: (f) => f };
const INVERSE: Encoding = { label: 'scale -1, offset +1', options: 8 | 16, scale: -1, offset: 1, raw: (f) => 1 - f };
const HALF: Encoding = { label: 'scale 0.5', options: 8, scale: 0.5, raw: (f) => 2 * f };
const ENCODINGS = [PLAIN, INVERSE, HALF];

interface Column {
  readonly name: string;
  readonly type: number;
  readonly enc?: Encoding;
  /** Raw stored value per point (bytes for type 1, u16 for type 3). */
  readonly values: readonly number[];
}

const WIDTH: Record<number, number> = { 1: 1, 3: 2 };

function descriptor(c: Column): Uint8Array {
  const d = new Uint8Array(192);
  const dv = new DataView(d.buffer);
  d[2] = c.type;
  d[3] = c.enc?.options ?? 0;
  d.set(new TextEncoder().encode(c.name), 4);
  if (c.enc?.noData !== undefined) dv.setBigUint64(40, BigInt(c.enc.noData), true);
  if (c.enc?.scale !== undefined) dv.setFloat64(112, c.enc.scale, true);
  if (c.enc?.offset !== undefined) dv.setFloat64(136, c.enc.offset, true);
  return d;
}

/** A LAS 1.4 PDRF 7 file of four points with the given Extra Bytes columns. */
function buildLas(columns: readonly Column[]): ArrayBuffer {
  const n = INTENSITY.length;
  const extra = columns.reduce((s, c) => s + WIDTH[c.type], 0);
  const len = REC + extra;
  const vlr = columns.length * 192;
  const start = 375 + 54 + vlr;
  const buffer = new ArrayBuffer(start + n * len);
  const v = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const ascii = (at: number, t: string): void => t.split('').forEach((ch, k) => v.setUint8(at + k, ch.charCodeAt(0)));
  ascii(0, 'LASF');
  v.setUint8(24, 1);
  v.setUint8(25, 4);
  v.setUint16(94, 375, true);
  v.setUint32(96, start, true);
  v.setUint32(100, 1, true);
  v.setUint8(104, 7);
  v.setUint16(105, len, true);
  for (let a = 0; a < 3; a++) v.setFloat64(131 + a * 8, 0.01, true);
  v.setFloat64(155, 500000, true);
  v.setFloat64(163, 4100000, true);
  v.setFloat64(179, 500000 + n, true);
  v.setFloat64(187, 500000, true);
  v.setFloat64(195, 4100000 + 1, true);
  v.setFloat64(203, 4100000, true);
  v.setFloat64(211, 1, true);
  v.setFloat64(219, 0, true);
  v.setBigUint64(247, BigInt(n), true);
  v.setBigUint64(255, BigInt(n), true);
  ascii(375 + 2, 'LASF_Spec');
  v.setUint16(375 + 18, 4, true);
  v.setUint16(375 + 20, vlr, true);
  columns.forEach((c, k) => u8.set(descriptor(c), 375 + 54 + k * 192));
  for (let i = 0; i < n; i++) {
    const p = start + i * len;
    v.setInt32(p, i * 100, true);
    v.setInt32(p + 4, (i % 2) * 100, true);
    v.setInt32(p + 8, i * 10, true);
    v.setUint16(p + 12, INTENSITY[i], true);
    v.setUint8(p + 14, 0x11);
    v.setUint8(p + 16, 1);
    v.setFloat64(p + 22, GPS[i], true);
    RGB[i].forEach((c, k) => v.setUint16(p + 30 + k * 2, c * 257, true));
    let at = p + REC;
    for (const c of columns) {
      if (c.type === 1) v.setUint8(at, c.values[i]);
      else v.setUint16(at, c.values[i], true);
      at += WIDTH[c.type];
    }
  }
  return buffer;
}

const flagColumn = (name: string, enc: Encoding, flags: readonly number[]): Column =>
  ({ name, type: 1, enc, values: flags.map(enc.raw) });

/** All three flags in one encoding, an unrelated byte field and a same-name 16-bit field. */
function source(enc: Encoding): Column[] {
  return [
    { name: 'gps_time_valid', type: 3, values: [500, 7, 9, 3] },
    flagColumn('intensity_valid', enc, INTENSITY_FLAG),
    { name: 'label', type: 1, values: [7, 8, 9, 250] },
    flagColumn('rgb_valid', enc, RGB_FLAG),
    flagColumn('gps_time_valid', enc, TIME_FLAG),
  ];
}

const open = (bytes: ArrayBuffer | Uint8Array, pointSemantics: boolean) => {
  const b = bytes instanceof Uint8Array ? (bytes.slice().buffer as ArrayBuffer) : bytes.slice(0);
  return loadLas(b, 'las', 'validity.las', 1, undefined, pointSemantics);
};

function las14(pc: PointCloud, allowSpectralLoss = false): Uint8Array {
  const { file, report } = convertCloud(pc, { format: 'las14', allowSpectralLoss });
  expect(report.ok, JSON.stringify(report.log)).toBe(true);
  return file!.bytes;
}

const intensityExtent = (pc: PointCloud) =>
  buildColorLegend({ firstStaticCloud: () => pc, streaming: () => null } as never).intensityExtent();

/** The Extra Bytes descriptors of a written file, read from its bytes. */
function descriptors(bytes: Uint8Array): Uint8Array[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (b: Uint8Array) => new TextDecoder().decode(b).replace(/\0.*$/s, '');
  let p = dv.getUint16(94, true);
  const vlrs = dv.getUint32(100, true);
  for (let k = 0; k < vlrs; k++) {
    const size = dv.getUint16(p + 20, true);
    if (text(bytes.subarray(p + 2, p + 18)) === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) {
      return Array.from({ length: size / 192 }, (_, d) => bytes.slice(p + 54 + d * 192, p + 54 + (d + 1) * 192));
    }
    p += 54 + size;
  }
  return [];
}

/** The physical value of each stored byte under the descriptor of `name` (first u8 one), read from the bytes. */
function physical(bytes: Uint8Array, name: string, raw: readonly (number | bigint)[]): number[] {
  const d = descriptors(bytes).find((x) => x[2] === 1 && new TextDecoder().decode(x.subarray(4, 36)).replace(/\0.*$/s, '') === name)!;
  const dv = new DataView(d.buffer);
  const scale = d[3] & 8 ? dv.getFloat64(112, true) : 1;
  const offset = d[3] & 16 ? dv.getFloat64(136, true) : 0;
  return raw.map((r) => Number(r) * scale + offset);
}

/** The values of the first u8 field named `name` (readLas14 keeps the last one by name). */
function u8Field(bytes: Uint8Array, name: string): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = dv.getUint32(96, true);
  const len = dv.getUint16(105, true);
  const n = Number(dv.getBigUint64(247, true));
  let at = REC;
  for (const d of descriptors(bytes)) {
    const nm = new TextDecoder().decode(d.subarray(4, 36)).replace(/\0.*$/s, '');
    if (d[2] === 1 && nm === name) return Array.from({ length: n }, (_, i) => bytes[start + i * len + at]);
    at += d[2] === 0 ? d[3] : [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8][d[2]];
  }
  throw new Error(`no ${name}`);
}

function u16Field(bytes: Uint8Array, at: number): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = dv.getUint32(96, true);
  const len = dv.getUint16(105, true);
  return Array.from({ length: Number(dv.getBigUint64(247, true)) }, (_, i) => dv.getUint16(start + i * len + REC + at, true));
}

describe('validity fields are read by their physical value', () => {
  for (const enc of ENCODINGS) {
    for (const pointSemantics of [false, true]) {
      it(`${enc.label} loads the same mask (point semantics ${pointSemantics ? 'on' : 'off'})`, async () => {
        const back = await open(buildLas(source(enc)), pointSemantics);
        expect(Array.from(back.attributeInvalid ?? [])).toEqual(MASK);
        // Point 2 holds a measured intensity of 0; point 1 is the missing one.
        expect(intensityExtent(back)).toEqual({ min: 0, max: 300 });
        // A GPS time of 0 is kept as valid at point 0 and as invalid at point 1.
        expect(Array.from(back.gpsTime!)).toEqual(GPS);
        expect(back.attributeInvalid![0] & T).toBe(0);
        expect(back.attributeInvalid![1] & T).toBe(T);
      });
    }

    it(`${enc.label}: a LAS 1.4 save keeps every stored byte and descriptor`, async () => {
      const src = buildLas(source(enc));
      const back = await open(src, true);
      const out = las14(back);
      const before = descriptors(new Uint8Array(src));
      const after = descriptors(out);
      expect(after.length).toBe(before.length);
      after.forEach((d, k) => expect(Array.from(d.subarray(0, 160))).toEqual(Array.from(before[k].subarray(0, 160))));
      expect(u8Field(out, 'intensity_valid')).toEqual(INTENSITY_FLAG.map(enc.raw));
      expect(u8Field(out, 'rgb_valid')).toEqual(RGB_FLAG.map(enc.raw));
      expect(u8Field(out, 'gps_time_valid')).toEqual(TIME_FLAG.map(enc.raw));
      expect(physical(out, 'intensity_valid', u8Field(out, 'intensity_valid'))).toEqual(INTENSITY_FLAG);
      // The unrelated fields are kept byte for byte.
      expect(u8Field(out, 'label')).toEqual([7, 8, 9, 250]);
      expect(u16Field(out, 0)).toEqual([500, 7, 9, 3]);
      const again = await open(out, true);
      expect(Array.from(again.attributeInvalid ?? [])).toEqual(MASK);
    });

    it(`${enc.label}: a changed flag is written in the field's own encoding`, async () => {
      const back = await open(buildLas(source(enc)), true);
      back.attributeInvalid![3] |= I;
      const out = las14(back);
      expect(physical(out, 'intensity_valid', u8Field(out, 'intensity_valid'))).toEqual([1, 0, 1, 0]);
      expect(physical(out, 'rgb_valid', u8Field(out, 'rgb_valid'))).toEqual(RGB_FLAG);
      const again = await open(out, true);
      expect(Array.from(again.attributeInvalid ?? [])).toEqual([0, I | T, C, I]);
    });
  }

  it('a save without point semantics writes plain fields from the mask', async () => {
    const back = await open(buildLas(source(INVERSE)), false);
    const out = las14(back, true);
    expect(readLas14(out).fields.get('intensity_valid')).toEqual(INTENSITY_FLAG);
    expect(readLas14(out).fields.get('gps_time_valid')).toEqual(TIME_FLAG);
    expect(Array.from((await open(out, true)).attributeInvalid ?? [])).toEqual(MASK);
  });

  it('a declared no-data value is not read as missing', async () => {
    const enc: Encoding = { label: 'no data 9', options: 1, noData: 9, raw: (f) => f };
    const col: Column = { name: 'intensity_valid', type: 1, enc, values: [1, 0, 9, 1] };
    const src = buildLas([col]);
    const back = await open(src, true);
    expect(Array.from(back.attributeInvalid ?? [])).toEqual([0, I, 0, 0]);
    // Saved unchanged, the no-data byte stays.
    expect(u8Field(las14(back), 'intensity_valid')).toEqual([1, 0, 9, 1]);
  });

  it('a field whose physical values are not only 0 and 1 is not a mask, and is kept', async () => {
    const col: Column = { name: 'intensity_valid', type: 1, enc: HALF, values: [2, 0, 1, 2] };
    for (const pointSemantics of [false, true]) {
      const back = await open(buildLas([col]), pointSemantics);
      expect(back.attributeInvalid).toBeUndefined();
      expect(intensityExtent(back)).toEqual({ min: 0, max: 300 });
    }
    const out = las14(await open(buildLas([col]), true));
    expect(u8Field(out, 'intensity_valid')).toEqual([2, 0, 1, 2]);
  });

  it('a same-name field of another type alone is not a mask, and is kept', async () => {
    const col: Column = { name: 'gps_time_valid', type: 3, values: [500, 7, 0, 1] };
    const back = await open(buildLas([col]), true);
    expect(back.attributeInvalid).toBeUndefined();
    expect(u16Field(las14(back), 0)).toEqual([500, 7, 0, 1]);
  });

  it('an all-valid file has no mask, and a save keeps its bytes', async () => {
    const all = [1, 1, 1, 1];
    const cols = [flagColumn('intensity_valid', INVERSE, all), flagColumn('rgb_valid', HALF, all)];
    const back = await open(buildLas(cols), true);
    expect(back.attributeInvalid).toBeUndefined();
    const out = las14(back);
    expect(u8Field(out, 'intensity_valid')).toEqual([0, 0, 0, 0]);
    expect(u8Field(out, 'rgb_valid')).toEqual([2, 2, 2, 2]);
  });

  it('points with stored flags and no mask keep their stored bytes', async () => {
    const back = await open(buildLas(source(PLAIN)), true);
    const unmasked = new PointCloud({
      positions: back.positions,
      intensity: back.intensity,
      colors: back.colors,
      gpsTime: back.gpsTime,
      extraBytes: back.extraBytes,
      extraBytesRecord: back.extraBytesRecord,
      origin: back.origin,
      sourceFormat: 'las',
      name: 'unmasked',
    });
    const out = las14(unmasked);
    expect(u8Field(out, 'intensity_valid')).toEqual(INTENSITY_FLAG);
    expect(u8Field(out, 'rgb_valid')).toEqual(RGB_FLAG);
    expect(u8Field(out, 'gps_time_valid')).toEqual(TIME_FLAG);
  });

  it('a flag no stored byte can hold is written as a plain field', async () => {
    // Offset +1 alone: every stored byte reads 1 or more, so 0 cannot be stored.
    const enc: Encoding = { label: 'offset +1', options: 16, offset: 1, raw: (f) => f - 1 };
    const src = buildLas([flagColumn('intensity_valid', enc, [1, 1, 1, 1])]);
    const back = await open(src, true);
    expect(back.attributeInvalid).toBeUndefined();
    const marked = new PointCloud({
      positions: back.positions,
      intensity: back.intensity,
      colors: back.colors,
      gpsTime: back.gpsTime,
      extraBytes: back.extraBytes,
      extraBytesRecord: back.extraBytesRecord,
      attributeInvalid: Uint8Array.from([0, 0, 0, I]),
      origin: back.origin,
      sourceFormat: 'las',
      name: 'marked',
    });
    const out = las14(marked);
    const d = descriptors(out)[0];
    expect(d[3] & (1 | 8 | 16)).toBe(0);
    expect(u8Field(out, 'intensity_valid')).toEqual([1, 1, 1, 0]);
    expect(Array.from((await open(out, true)).attributeInvalid ?? [])).toEqual([0, 0, 0, I]);
  });
});
