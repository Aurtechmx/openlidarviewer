/**
 * E57 per-point time (`timeStamp`, seconds since the scan's acquisitionStart,
 * and `isTimeStampInvalid`) reaches the exports: as adjusted standard GPS time
 * when every timed scan declares its start, as a `time_offset_s` Extra Bytes
 * field when one does not, and as a named loss where the output has no place
 * for it. Scan acquisition dates alone change nothing.
 */
import { describe, expect, it } from 'vitest';
import { loadE57 } from '../src/io/loadE57';
import { loadLas } from '../src/io/loadLas';
import { parseE57 } from '../src/io/e57/parseE57';
import { e57BytesPerRecord } from '../src/io/loadPlan';
import { preflightE57, e57FieldIsConsumedForScan } from '../src/io/e57/preflight';
import { convertCloud } from '../src/convert/convertCloud';
import { SPECTRAL_LOSS_OPT_IN, spectralLosses } from '../src/convert/spectralLoss';
import { exportClassFacts } from '../src/ui/ExportPanel';
import { ATTR_TIME_INVALID, type PointCloud } from '../src/model/PointCloud';
import { buildE57, type E57FieldSpec, type E57ScanSpec } from './helpers/e57Writer';

const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const cstr = (b: Uint8Array): string => text(b).replace(/\0.*$/s, '');

const STAMPS = [0, 0.125, 0.5, 1.25];
const START_A = 1400000000.25;
const START_B = 1400003600.5;

function scan(name: string, opts: { stamps?: number[]; invalid?: number[]; start?: number; end?: number; x0?: number }): E57ScanSpec {
  const n = opts.stamps?.length ?? 4;
  const x0 = opts.x0 ?? 0;
  const fields: E57FieldSpec[] = [
    { name: 'cartesianX', type: 'float', values: Array.from({ length: n }, (_, i) => x0 + i) },
    { name: 'cartesianY', type: 'float', values: Array.from({ length: n }, (_, i) => 10 + i) },
    { name: 'cartesianZ', type: 'float', values: Array.from({ length: n }, () => 5) },
  ];
  if (opts.stamps) fields.push({ name: 'timeStamp', type: 'float', values: opts.stamps });
  if (opts.invalid) fields.push({ name: 'isTimeStampInvalid', type: 'integer', minimum: 0, maximum: 1, values: opts.invalid });
  return {
    name,
    fields,
    ...(opts.start !== undefined ? { acquisitionStart: opts.start } : {}),
    ...(opts.end !== undefined ? { acquisitionEnd: opts.end } : {}),
  };
}

const load = (scans: E57ScanSpec[]): Promise<PointCloud> => loadE57(buildE57({ scans }), 'timed.e57');

function convert(pc: PointCloud, format: 'las' | 'las14' | 'asc' | 'xyz', allowSpectralLoss = false) {
  return convertCloud(pc, { format, allowSpectralLoss });
}

interface Descriptor { name: string; type: number; description: string }

/** Header facts, GPS times and Extra Bytes of a LAS file, read from its bytes alone. */
function parseLas(bytes: Uint8Array): {
  minor: number; format: number; globalEncoding: number; gps: number[] | null;
  descriptors: Descriptor[]; fields: Map<string, number[]>;
} {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const globalEncoding = dv.getUint16(6, true);
  const minor = bytes[25];
  const headerSize = dv.getUint16(94, true);
  const offset = dv.getUint32(96, true);
  const vlrs = dv.getUint32(100, true);
  const format = bytes[104];
  const recLen = dv.getUint16(105, true);
  const n = format >= 6 ? Number(dv.getBigUint64(247, true)) : dv.getUint32(107, true);
  const gpsAt = ({ 1: 20, 3: 20, 6: 22, 7: 22, 8: 22 } as Record<number, number>)[format];
  const coreLen = ({ 0: 20, 1: 28, 2: 26, 3: 34, 6: 30, 7: 36, 8: 38 } as Record<number, number>)[format]!;
  const gps = gpsAt === undefined ? null : Array.from({ length: n }, (_, i) => dv.getFloat64(offset + i * recLen + gpsAt, true));
  let p = headerSize;
  const descriptors: Descriptor[] = [];
  const fields = new Map<string, number[]>();
  for (let v = 0; v < vlrs; v++) {
    const size = dv.getUint16(p + 20, true);
    if (cstr(bytes.subarray(p + 2, p + 18)) === 'LASF_Spec' && dv.getUint16(p + 18, true) === 4) {
      let at = coreLen;
      for (let d = 0; d < size / 192; d++) {
        const o = p + 54 + d * 192;
        const type = bytes[o + 2];
        const name = cstr(bytes.subarray(o + 4, o + 36));
        descriptors.push({ name, type, description: cstr(bytes.subarray(o + 160, o + 192)) });
        const col = at;
        fields.set(name, Array.from({ length: n }, (_, i) =>
          type === 1 ? dv.getUint8(offset + i * recLen + col) : type === 10 ? dv.getFloat64(offset + i * recLen + col, true) : NaN));
        at += type === 0 ? bytes[o + 3] : [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8][type]!;
      }
    }
    p += 54 + size;
  }
  return { minor, format, globalEncoding, gps, descriptors, fields };
}

const reopen = (bytes: Uint8Array): Promise<PointCloud> =>
  loadLas(bytes.slice().buffer as ArrayBuffer, 'las', 'timed.las', 1, undefined, true);

const expectedGps = (start: number, stamps: number[]): number[] => stamps.map((t) => start - 1e9 + t);

describe('E57 point time with a declared acquisitionStart', () => {
  it('is held as adjusted standard GPS time, float64, per point', async () => {
    const pc = await load([scan('a', { stamps: STAMPS, start: START_A, end: START_A + 2 })]);
    expect(Array.from(pc.gpsTime!)).toEqual(expectedGps(START_A, STAMPS));
    expect(pc.gpsTime).toBeInstanceOf(Float64Array);
    expect(pc.metadata?.gpsTimeType).toBe('adjusted-standard');
    expect(pc.attributeInvalid).toBeUndefined();
    expect(pc.extraBytes).toBeUndefined();
  });

  it('LAS 1.4 writes the GPS times exactly with global encoding bit 0 set and no Extra Bytes', async () => {
    const pc = await load([scan('a', { stamps: STAMPS, start: START_A, end: START_A + 2 })]);
    const { file, report } = convert(pc, 'las14');
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const las = parseLas(file!.bytes);
    expect(las.minor).toBe(4);
    expect(las.globalEncoding & 1).toBe(1);
    expect(las.gps).toEqual(expectedGps(START_A, STAMPS));
    expect(las.descriptors).toEqual([]);
    const back = await reopen(file!.bytes);
    expect(Array.from(back.gpsTime!)).toEqual(expectedGps(START_A, STAMPS));
    expect(back.metadata?.gpsTimeType).toBe('adjusted-standard');
  });

  it('LAS 1.2 writes them in a point format with GPS time and the same global encoding', async () => {
    const pc = await load([scan('a', { stamps: STAMPS, start: START_A })]);
    const { file, report } = convert(pc, 'las');
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const las = parseLas(file!.bytes);
    expect(las.minor).toBe(2);
    expect(las.format).toBe(1);
    expect(las.globalEncoding & 1).toBe(1);
    expect(las.gps).toEqual(expectedGps(START_A, STAMPS));
  });

  it('ASC and XYZ are refused without the reduced-copy tick and name the time in the copy', async () => {
    const pc = await load([scan('a', { stamps: STAMPS, start: START_A })]);
    for (const format of ['asc', 'xyz'] as const) {
      const refused = convert(pc, format);
      expect(refused.file, format).toBeNull();
      const why = JSON.stringify(refused.report.log);
      expect(why).toMatch(/per-point GPS time is not written/i);
      expect(why).toContain(SPECTRAL_LOSS_OPT_IN);
      const reduced = convert(pc, format, true);
      expect(reduced.report.ok, JSON.stringify(reduced.report.log)).toBe(true);
      expect(text(reduced.file!.bytes)).toMatch(/per-point GPS time is not written/i);
    }
    // The export panel names the same loss beside the box.
    expect(spectralLosses(exportClassFacts(pc).spectral, {}, 'asc').join(' ')).toMatch(/per-point GPS time is not written/i);
  });

  it('two stations with different starts each count from their own', async () => {
    const pc = await load([
      scan('a', { stamps: STAMPS, start: START_A }),
      scan('b', { stamps: [0.25, 3], start: START_B, x0: 100 }),
    ]);
    const want = [...expectedGps(START_A, STAMPS), ...expectedGps(START_B, [0.25, 3])];
    expect(Array.from(pc.gpsTime!)).toEqual(want);
    const las = parseLas(convert(pc, 'las14').file!.bytes);
    expect(las.gps).toEqual(want);
    expect(las.globalEncoding & 1).toBe(1);
  });
});

describe('E57 point time flagged invalid', () => {
  const flagged = () => load([scan('a', { stamps: STAMPS, invalid: [0, 1, 0, 0], start: START_A })]);
  const want = expectedGps(START_A, STAMPS).map((v, i) => (i === 1 ? 0 : v));

  it('is held as GPS time 0 with the time bit set in the mask', async () => {
    const pc = await flagged();
    expect(Array.from(pc.gpsTime!)).toEqual(want);
    expect(Array.from(pc.attributeInvalid!)).toEqual([0, ATTR_TIME_INVALID, 0, 0]);
    expect((pc.metadata?.loadWarnings ?? []).join('\n')).toContain('flags 1 point(s) with invalid time');
  });

  it('LAS 1.4 marks it in gps_time_valid, and reopening reads the mark back', async () => {
    const { file, report } = convert(await flagged(), 'las14');
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const las = parseLas(file!.bytes);
    expect(las.gps).toEqual(want);
    expect(las.descriptors).toEqual([{ name: 'gps_time_valid', type: 1, description: '1 valid, 0 invalid' }]);
    expect(las.fields.get('gps_time_valid')).toEqual([1, 0, 1, 1]);
    for (const pointSemantics of [false, true]) {
      const back = await loadLas(file!.bytes.slice().buffer as ArrayBuffer, 'las', 'timed.las', 1, undefined, pointSemantics);
      expect(Array.from(back.attributeInvalid!)).toEqual([0, ATTR_TIME_INVALID, 0, 0]);
      expect(Array.from(back.gpsTime!)).toEqual(want);
    }
    // Saved again, the field is declared once and keeps its values.
    const again = parseLas(convert(await reopen(file!.bytes), 'las14').file!.bytes);
    expect(again.descriptors.map((d) => d.name)).toEqual(['gps_time_valid']);
    expect(again.fields.get('gps_time_valid')).toEqual([1, 0, 1, 1]);
  });

  it('LAS 1.2 cannot mark it, so it needs the reduced-copy tick', async () => {
    const pc = await flagged();
    const refused = convert(pc, 'las');
    expect(refused.file).toBeNull();
    expect(JSON.stringify(refused.report.log)).toContain('1 point with no valid GPS time is written with the time value it holds, which LAS 1.2 cannot mark');
    const reduced = convert(pc, 'las', true);
    expect(reduced.report.ok).toBe(true);
    expect(parseLas(reduced.file!.bytes).gps).toEqual(want);
    expect(text(reduced.file!.bytes)).toContain('no valid GPS time');
    expect(spectralLosses(exportClassFacts(pc).spectral, {}, 'las').join(' ')).toContain('no valid GPS time');
  });
});

describe('E57 scan acquisition dates without point time', () => {
  it('stay metadata: no GPS time, no Extra Bytes, no gate', async () => {
    const pc = await load([scan('a', { start: START_A, end: START_A + 2 })]);
    expect(pc.gpsTime).toBeUndefined();
    expect(pc.extraBytes).toBeUndefined();
    expect(pc.attributeInvalid).toBeUndefined();
    expect(pc.metadata?.gpsTimeType).toBeUndefined();
    expect(pc.metadata?.spectral).toBeUndefined();
    expect(pc.metadata?.sourceMetadata?.standard.map((f) => f.name)).toEqual(expect.arrayContaining(['acquisitionStart', 'acquisitionEnd']));
    for (const format of ['las14', 'las', 'asc', 'xyz'] as const) {
      const { file, report } = convert(pc, format);
      expect(report.ok, format).toBe(true);
      expect(JSON.stringify(report.log), format).not.toContain('Reduced copy');
      if (format === 'las') expect(parseLas(file!.bytes).format).toBe(0);
      if (format === 'las14') expect(parseLas(file!.bytes).descriptors).toEqual([]);
    }
  });

  it('give the same LAS bytes as a file with no dates at all', async () => {
    const dated = await load([scan('a', { start: START_A, end: START_A + 2 })]);
    const plain = await load([scan('a', {})]);
    const opts = { format: 'las14' as const, createdAt: new Date(Date.UTC(2026, 0, 1)) };
    const a = convertCloud(dated, opts).file!.bytes;
    const b = convertCloud(plain, opts).file!.bytes;
    // The provenance names the source; compare the point records only.
    const dv = (x: Uint8Array) => new DataView(x.buffer, x.byteOffset);
    expect(a.subarray(dv(a).getUint32(96, true))).toEqual(b.subarray(dv(b).getUint32(96, true)));
  });
});

describe('E57 point time without an acquisitionStart', () => {
  const relative = () => load([scan('a', { stamps: STAMPS, invalid: [0, 0, 1, 0] })]);
  const offsets = [0, 0.125, NaN, 1.25];

  it('keeps the offsets as they are and invents no GPS time', async () => {
    const pc = await relative();
    expect(pc.gpsTime).toBeUndefined();
    expect(pc.metadata?.gpsTimeType).toBeUndefined();
    expect(pc.extraBytes!.length).toBe(32);
    expect((pc.metadata?.loadWarnings ?? []).join('\n')).toContain('not as GPS time');
  });

  it('LAS 1.4 writes time_offset_s as a double with GPS time 0', async () => {
    const { file, report } = convert(await relative(), 'las14');
    expect(report.ok, JSON.stringify(report.log)).toBe(true);
    const las = parseLas(file!.bytes);
    expect(las.gps).toEqual([0, 0, 0, 0]);
    expect(las.descriptors).toEqual([{ name: 'time_offset_s', type: 10, description: 'seconds since scan start' }]);
    expect(las.fields.get('time_offset_s')).toEqual(offsets);
    const back = await reopen(file!.bytes);
    expect(back.gpsTime).toBeDefined();
    expect(Array.from(back.gpsTime!)).toEqual([0, 0, 0, 0]);
    expect(parseLas(convert(back, 'las14').file!.bytes).fields.get('time_offset_s')).toEqual(offsets);
  });

  it('LAS 1.2, ASC and XYZ are refused without the tick and the reduced copy names time_offset_s', async () => {
    const pc = await relative();
    for (const format of ['las', 'asc', 'xyz'] as const) {
      const refused = convert(pc, format);
      expect(refused.file, format).toBeNull();
      expect(JSON.stringify(refused.report.log)).toContain('8 extra bytes per point (LASF_Spec record 4: time_offset_s');
      const reduced = convert(pc, format, true);
      expect(reduced.report.ok, format).toBe(true);
      expect(text(reduced.file!.bytes), format).toContain('time_offset_s');
    }
  });

  it('reserves the mixed time buffers used by the decoded cloud and its merge scratch', async () => {
    const bytes = buildE57({ scans: [
      scan('a', { stamps: STAMPS, start: START_A }),
      scan('b', { stamps: [0.25, 3], x0: 100 }),
    ] });
    const pre = preflightE57(bytes);
    const pc = await loadE57(bytes, 'mixed.e57');
    const retained = pc.gpsTime!.byteLength + pc.attributeInvalid!.byteLength + pc.pointSourceId!.byteLength + pc.extraBytes!.byteLength;
    expect(retained).toBe(19 * pre.recordCount);
    const mergeScratch = Float64Array.BYTES_PER_ELEMENT;
    expect(e57BytesPerRecord(pre.decodeBytesPerRecord, pre.attributes)).toBe(
      pre.decodeBytesPerRecord + 36 + retained / pre.recordCount + mergeScratch,
    );
  });

  it('two stations, one without a start: offsets for both, GPS time only where a start is declared', async () => {
    const pc = await load([
      scan('a', { stamps: STAMPS, start: START_A }),
      scan('b', { stamps: [0.25, 3], x0: 100 }),
    ]);
    expect(Array.from(pc.gpsTime!)).toEqual([...expectedGps(START_A, STAMPS), 0, 0]);
    const las = parseLas(convert(pc, 'las14').file!.bytes);
    expect(las.fields.get('time_offset_s')).toEqual([...STAMPS, 0.25, 3]);
    expect(las.fields.get('gps_time_valid')).toEqual([1, 1, 1, 1, 0, 0]);
    expect((pc.metadata?.loadWarnings ?? []).join('\n')).toContain('scan "b" declares no acquisitionStart');
  });
});

describe('E57 point time decode', () => {
  it('the strided display-sample read decodes timeStamp and its flag', () => {
    const buffer = buildE57({ scans: [scan('a', { stamps: STAMPS, invalid: [0, 1, 0, 0], start: START_A })] });
    const parsed = parseE57(buffer, { keepField: e57FieldIsConsumedForScan, stride: 2 });
    const cols = parsed.scans[0]!.columns;
    expect(cols.timeStamp).toBeDefined();
    expect(cols.isTimeStampInvalid).toBeDefined();
    expect(cols.timeStamp!.length).toBe(2);
    expect(parsed.scans[0]!.declaration?.acquisitionStart).toBe(START_A);
  });
});
