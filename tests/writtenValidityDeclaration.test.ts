/**
 * A LAS 1.4 export states the meaning of the validity fields it writes. The
 * statement is made for the Extra Bytes actually written, after the export
 * adds or rewrites a field from the mask, so it never describes a field other
 * than the one a reader resolves.
 *
 * The case that needs this: the points carry a `gps_time_valid` quality code
 * the source showed is not a flag, and the mask marks some times invalid. The
 * export writes the flags under `gps_time_valid` and keeps the code byte for
 * byte as `gps_time_valid_src`, so no two fields share a name (readers differ
 * on which one of a repeated name they take) and the reopened file keeps the
 * time mask.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { RENAMED_DESCRIPTION, extraBytesNames } from '../src/convert/intensityExtraBytes';
import { loadLas } from '../src/io/loadLas';
import { parseOlvDeclaration } from '../src/io/olvDeclaration';
import { ATTR_INTENSITY_INVALID, ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';

const T = ATTR_TIME_INVALID;
const N = 40;

function descriptor(name: string): Uint8Array {
  const d = new Uint8Array(192);
  d[2] = 1; // unsigned char
  d.set(new TextEncoder().encode(name), 4);
  return d;
}

interface Spec {
  /** One stored `gps_time_valid` byte per point, or none. */
  readonly stored?: readonly number[];
  readonly invalid: readonly number[];
  readonly notFlag?: boolean;
}

function cloud(s: Spec): PointCloud {
  const positions = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) positions.set([i, i * 2, i % 3], i * 3);
  return new PointCloud({
    positions,
    intensity: Uint16Array.from({ length: N }, (_, i) => 100 + i),
    gpsTime: Float64Array.from({ length: N }, (_, i) => 1000 + i),
    attributeInvalid: Uint8Array.from(s.invalid),
    ...(s.stored ? { extraBytes: Uint8Array.from(s.stored), extraBytesRecord: descriptor('gps_time_valid') } : {}),
    origin: [500000, 4100000, 10],
    sourceFormat: 'las',
    name: 'q',
    ...(s.notFlag ? { metadata: { spectral: { validityNotFlag: ['gps_time_valid'] } } } : {}),
  } as ConstructorParameters<typeof PointCloud>[0]);
}

function convert(pc: PointCloud): ReturnType<typeof convertCloud> {
  const out = convertCloud(pc, { format: 'las14' });
  expect(out.report.ok, JSON.stringify(out.report.log)).toBe(true);
  return out;
}

const write = (pc: PointCloud): Uint8Array => convert(pc).file!.bytes;

/** The Extra Bytes record (VLR LASF_Spec 4) of a written LAS 1.4 file. */
function extraBytesRecordOf(bytes: Uint8Array): Uint8Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = dv.getUint16(94, true);
  for (let v = dv.getUint32(100, true); v > 0; v--) {
    const user = new TextDecoder().decode(bytes.subarray(at + 2, at + 18)).replace(/\0+$/, '');
    const id = dv.getUint16(at + 18, true);
    const len = dv.getUint16(at + 20, true);
    if (user === 'LASF_Spec' && id === 4) return bytes.slice(at + 54, at + 54 + len);
    at += 54 + len;
  }
  throw new Error('no Extra Bytes record');
}

/** The Extra Bytes of point `i` as written, from the point record. */
function pointExtra(bytes: Uint8Array, i: number, width: number): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = dv.getUint32(96, true);
  const length = dv.getUint16(105, true);
  const start = offset + i * length + length - width;
  return Array.from(bytes.subarray(start, start + width));
}

const descriptionAt = (record: Uint8Array, k: number): string =>
  new TextDecoder().decode(record.subarray(k * 192 + 160, k * 192 + 192)).replace(/\0+$/, '');

const declarationOf = (bytes: Uint8Array): ReturnType<typeof parseOlvDeclaration> => {
  const line = /OpenLiDARViewer declaration v1:[^\n\0]*/.exec(new TextDecoder().decode(bytes));
  return line ? parseOlvDeclaration(line[0]) : null;
};

const reopen = (bytes: Uint8Array): Promise<PointCloud> =>
  loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'again.las', 1, undefined, true);

const timeMask = (pc: PointCloud): number[] => Array.from({ length: pc.pointCount }, (_, k) => ((pc.attributeInvalid?.[k] ?? 0) & T) !== 0 ? 1 : 0);

/** A quality code: 7 at some points, 0 and 1 elsewhere. */
const CODES = Array.from({ length: N }, (_, i) => (i % 10 === 3 ? 7 : i % 4 === 0 ? 0 : 1));
const INVALID = Array.from({ length: N }, (_, i) => (i % 6 === 1 ? T : 0));

describe('a LAS 1.4 export over a gps_time_valid quality code', () => {
  it('writes the flags under gps_time_valid, keeps the code as gps_time_valid_src, and the reopened file keeps the time mask', async () => {
    const source = cloud({ stored: CODES, invalid: INVALID, notFlag: true });
    const { file, report } = convert(source);
    const bytes = file!.bytes;
    // Every name is written once, the renamed field first with its stored bytes.
    const record = extraBytesRecordOf(bytes);
    expect(extraBytesNames(record)).toEqual(['gps_time_valid_src', 'gps_time_valid']);
    expect(descriptionAt(record, 0)).toBe(RENAMED_DESCRIPTION);
    expect(RENAMED_DESCRIPTION.length).toBeLessThanOrEqual(32);
    for (let i = 0; i < N; i++) expect(pointExtra(bytes, i, 2)).toEqual([CODES[i], INVALID[i] ? 0 : 1]);
    // The declaration names the rename, and does not call the flags not a flag.
    const declared = declarationOf(bytes);
    expect(declared?.validityNotFlag).toBeUndefined();
    expect(declared?.validityRenamed).toEqual([{ from: 'gps_time_valid', to: 'gps_time_valid_src' }]);
    // The provenance text says the same.
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('field gps_time_valid is not a 0/1 flag, so it is kept as stored under the name gps_time_valid_src');
    expect(JSON.stringify(report)).toContain('gps_time_valid_src');
    const back = await reopen(bytes);
    expect(back.metadata?.spectral?.extraBytesFields).toEqual(['gps_time_valid_src', 'gps_time_valid']);
    expect(timeMask(back)).toEqual(timeMask(source));
    expect(back.metadata?.spectral?.validityNotFlag).toBeUndefined();
    // The renamed field is read back as plain Extra Bytes, the code as stored.
    const extra = back.extraBytes!;
    expect(Array.from({ length: N }, (_, i) => extra[i * 2])).toEqual(CODES);
    expect(Array.from({ length: N }, (_, i) => extra[i * 2 + 1])).toEqual(INVALID.map((b) => (b ? 0 : 1)));
    // A second save of the reopened file renames nothing again and keeps both fields, the mask and the rename.
    const second = write(back);
    expect(extraBytesNames(extraBytesRecordOf(second))).toEqual(['gps_time_valid_src', 'gps_time_valid']);
    expect(declarationOf(second)?.validityRenamed).toEqual([{ from: 'gps_time_valid', to: 'gps_time_valid_src' }]);
    for (let i = 0; i < N; i++) expect(pointExtra(second, i, 2)).toEqual([CODES[i], INVALID[i] ? 0 : 1]);
    const again = await reopen(second);
    expect(timeMask(again)).toEqual(timeMask(source));
    expect(again.metadata?.spectral?.extraBytesFields).toEqual(['gps_time_valid_src', 'gps_time_valid']);
  });

  it('picks another name when gps_time_valid_src is taken', () => {
    const two = new Uint8Array(384);
    two.set(descriptor('gps_time_valid_src'), 0);
    two.set(descriptor('gps_time_valid'), 192);
    const positions = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) positions.set([i, i * 2, i % 3], i * 3);
    const source = new PointCloud({
      positions,
      intensity: Uint16Array.from({ length: N }, (_, i) => 100 + i),
      gpsTime: Float64Array.from({ length: N }, (_, i) => 1000 + i),
      attributeInvalid: Uint8Array.from(INVALID),
      extraBytes: Uint8Array.from(CODES.flatMap((c) => [5, c])),
      extraBytesRecord: two,
      origin: [500000, 4100000, 10],
      sourceFormat: 'las',
      name: 'q',
    } as ConstructorParameters<typeof PointCloud>[0]);
    const bytes = write(source);
    const names = extraBytesNames(extraBytesRecordOf(bytes));
    expect(names).toEqual(['gps_time_valid_src', 'gps_time_valid_src2', 'gps_time_valid']);
    expect(new Set(names).size).toBe(names.length);
    expect(declarationOf(bytes)?.validityRenamed).toEqual([{ from: 'gps_time_valid', to: 'gps_time_valid_src2' }]);
  });

  it('control: with no time marked invalid the code is kept alone and still declared not a flag', async () => {
    const source = cloud({ stored: CODES, invalid: Array.from({ length: N }, (_, i) => (i === 2 ? ATTR_INTENSITY_INVALID : 0)), notFlag: true });
    const bytes = write(source);
    expect(declarationOf(bytes)?.validityNotFlag).toEqual(['gps_time_valid']);
    const back = await reopen(bytes);
    expect(back.metadata?.spectral?.extraBytesFields?.filter((f) => f === 'gps_time_valid')).toEqual(['gps_time_valid']);
    expect(timeMask(back).every((b) => b === 0)).toBe(true);
  });
});

describe('a LAS 1.4 export that writes a gps_time_valid field again as plain 0 and 1', () => {
  // Offset 1 and no-data raw 2: raw 0 is flag 1, raw 2 no data, and no byte stands for flag 0.
  function offsetDescriptor(): Uint8Array {
    const d = descriptor('gps_time_valid');
    const dv = new DataView(d.buffer);
    d[3] = 1 | 16;
    dv.setBigUint64(40, 2n, true);
    dv.setFloat64(136, 1, true);
    return d;
  }

  it('declares a written time of 0 measured by the flags the file holds, not by the codes it replaced', async () => {
    // Point 1 is marked invalid; every other point is flagged no-data. Every time is 0.
    const stored = Array.from({ length: N }, (_, i) => (i === 1 ? 0 : 2));
    const positions = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) positions.set([i, i * 2, i % 3], i * 3);
    const source = new PointCloud({
      positions,
      intensity: Uint16Array.from({ length: N }, (_, i) => 100 + i),
      gpsTime: new Float64Array(N),
      attributeInvalid: Uint8Array.from({ length: N }, (_, i) => (i === 1 ? T : 0)),
      extraBytes: Uint8Array.from(stored),
      extraBytesRecord: offsetDescriptor(),
      origin: [500000, 4100000, 10],
      sourceFormat: 'las',
      name: 'q',
      metadata: { spectral: { pointTime: true } },
    } as ConstructorParameters<typeof PointCloud>[0]);
    const bytes = write(source);
    const back = await reopen(bytes);
    // The field is written plain: 0 at the invalid point, 1 everywhere else.
    expect(Array.from(back.extraBytes!)).toEqual(stored.map((_, i) => (i === 1 ? 0 : 1)));
    // So the file holds measured times of 0, and says so.
    expect(declarationOf(bytes)?.gpsTimeMeasured).toBe(true);
    expect(timeMask(back)).toEqual(timeMask(source));
  });
});

describe('a LAS 1.4 export over a kept field of 0 and 1 not read as flags', () => {
  // The source showed the field is not a flag; the points kept here hold only 0 and 1.
  const KEPT = Array.from({ length: N }, (_, i) => (i % 4 === 0 ? 0 : 1));

  it('rewritten from the mask, it is not declared not a flag and the reload keeps the mask', async () => {
    // Every stored 0 is marked invalid, and so are points 1 and 5, stored 1.
    const invalid = KEPT.map((v, i) => (v === 0 || i === 1 || i === 5 ? T : 0));
    const source = cloud({ stored: KEPT, invalid, notFlag: true });
    const bytes = write(source);
    expect(declarationOf(bytes)?.validityNotFlag).toBeUndefined();
    const back = await reopen(bytes);
    expect(timeMask(back)).toEqual(timeMask(source));
  });

  it('control: kept as stored, it is still declared not a flag', async () => {
    const invalid = KEPT.map((v) => (v === 0 ? T : 0));
    const source = cloud({ stored: KEPT, invalid, notFlag: true });
    const bytes = write(source);
    expect(declarationOf(bytes)?.validityNotFlag).toEqual(['gps_time_valid']);
  });

  it('control: with no Extra Bytes kept, the added flags are read back', async () => {
    const source = cloud({ invalid: INVALID, notFlag: true });
    const bytes = write(source);
    expect(declarationOf(bytes)?.validityNotFlag).toBeUndefined();
    expect(timeMask(await reopen(bytes))).toEqual(timeMask(source));
  });
});

describe('the validity-renamed declaration key', () => {
  it('reads known validity names renamed to plain names, and ignores the rest', () => {
    const d = parseOlvDeclaration('OpenLiDARViewer declaration v1: validity-renamed=gps_time_valid>gps_time_valid_src, rgb_valid>rgb_valid, height>h, intensity_valid>bad name, intensity_valid>intensity_valid_src');
    expect(d?.validityRenamed).toEqual([
      { from: 'gps_time_valid', to: 'gps_time_valid_src' },
      { from: 'intensity_valid', to: 'intensity_valid_src' },
    ]);
    expect(parseOlvDeclaration('OpenLiDARViewer declaration v1: validity-renamed=rgb_valid>gps_time_valid')).toBeNull();
  });
});
